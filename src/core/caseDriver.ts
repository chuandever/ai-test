import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  AitestError,
  blockedEnvironmentError,
  blockedToolError,
  failedError,
  needsInputError,
} from './errors.js';
import {
  assertNavigationAllowed,
  isLoginLandingPage,
  loginStatePath,
  performLogin,
} from './browser.js';
import type { BrowserSession } from './browser.js';
import { ensureDir, exists, relativePosix, safeSegment, sha256File } from './fsx.js';
import { redactUrl } from './redact.js';
import { allowedHosts } from './project.js';
import { isBlockedActionText, isSameSite } from './policy.js';
import { waitForPageReady } from './readiness.js';
import type { APIResponse, Download, Locator, Response } from 'playwright';
import type { AuditLog } from './audit.js';
import type {
  AuthPromptInput,
  AuthPromptOutcome,
  CaseDriver,
  DownloadInput,
  DownloadOutcome,
  FieldValue,
  HttpResponse,
  PageQuery,
  ResponseMatcher,
  ResponseWindow,
  RowPatternInput,
  RowPatternOutcome,
  SelectOptionInput,
  SeriesReadInput,
  SeriesReadOutcome,
} from './caseRunner.js';
import type {
  ConsoleEntry,
  EvidenceRef,
  ExchangeEvidence,
  GuardViolation,
  LoadedProject,
  ScreenshotOptions,
  ScreenshotOutcome,
} from '../types.js';

const MIME_BY_EXTENSION: Record<string, string> = {
  '.csv': 'text/csv',
  '.json': 'application/json',
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.pdf': 'application/pdf',
};

/** 声明地址下载允许跟随的最大重定向跳数。 */
const MAX_DOWNLOAD_REDIRECTS = 5;

function inferMime(filename: string): string | undefined {
  return MIME_BY_EXTENSION[path.extname(filename).toLowerCase()];
}

function lookupHeaderType(headers: Map<string, string>, url: string): string | undefined {
  const exact = headers.get(url);
  if (exact) {
    return exact;
  }
  try {
    const pathname = new URL(url).pathname;
    for (const [key, value] of headers) {
      try {
        if (new URL(key).pathname === pathname) {
          return value;
        }
      } catch {
        continue;
      }
    }
  } catch {
    return undefined;
  }
  return undefined;
}

/** Office 文档同样以 zip 容器存储，按扩展名还原具体类型。 */
const ZIP_BASED_MIME: Record<string, string> = {
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

/** 按文件头嗅探类型；只认少数稳定魔数，认不出时交给扩展名兜底。 */
function sniffMime(file: string, filename: string): string | undefined {
  let head: Buffer;
  try {
    const fd = fs.openSync(file, 'r');
    try {
      const buffer = Buffer.alloc(512);
      const read = fs.readSync(fd, buffer, 0, buffer.length, 0);
      head = buffer.subarray(0, read);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return undefined;
  }
  if (head.length === 0) {
    return undefined;
  }
  const prefix = head.subarray(0, 5).toString('latin1');
  if (prefix === '%PDF-') {
    return 'application/pdf';
  }
  if (head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47) {
    return 'image/png';
  }
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) {
    return 'image/jpeg';
  }
  if (head.subarray(0, 4).toString('latin1') === 'GIF8') {
    return 'image/gif';
  }
  if (head.subarray(0, 2).toString('latin1') === 'PK') {
    // Office 文档也是 zip，按扩展名还原成具体类型，避免把 docx 判成 application/zip。
    return ZIP_BASED_MIME[path.extname(filename).toLowerCase()] ?? 'application/zip';
  }
  const text = head.toString('utf8').replace(/^\uFEFF/u, '').trimStart().toLowerCase();
  if (
    text.startsWith('<!doctype html') ||
    text.startsWith('<html') ||
    text.startsWith('<head') ||
    text.startsWith('<body')
  ) {
    return 'text/html';
  }
  if (text.startsWith('<?xml')) {
    return 'application/xml';
  }
  return undefined;
}

/**
 * MIME 取值优先级：响应头 > 文件魔数 > 扩展名。
 * 只按扩展名推断会让 `.csv` 之类的断言对着自己成立，等于没有校验。
 */
function resolveMime(
  file: string,
  filename: string,
  headerType?: string,
): { contentType?: string; mimeSource?: 'header' | 'sniffed' | 'inferred' } {
  if (headerType) {
    return { contentType: headerType, mimeSource: 'header' };
  }
  const sniffed = sniffMime(file, filename);
  if (sniffed) {
    return { contentType: sniffed, mimeSource: 'sniffed' };
  }
  const inferred = inferMime(filename);
  if (inferred) {
    return { contentType: inferred, mimeSource: 'inferred' };
  }
  return {};
}

function filenameFromUrl(url: string, contentType?: string): string {
  try {
    const pathname = new URL(url).pathname;
    const base = path.basename(pathname);
    if (base && base !== '/') {
      const decoded = decodeURIComponent(base);
      if (path.extname(decoded)) {
        return decoded;
      }
    }
  } catch {
    // 地址不可解析时回落到默认文件名。
  }
  if (contentType?.includes('json')) {
    return 'download.json';
  }
  if (contentType?.includes('csv')) {
    return 'download.csv';
  }
  return 'download.bin';
}

/** 同名文件追加序号，避免同一运行内多次下载互相覆盖。 */
function uniqueFile(dir: string, filename: string): string {
  const safe = safeSegment(filename);
  let candidate = path.join(dir, safe);
  let counter = 2;
  while (fs.existsSync(candidate)) {
    const extension = path.extname(safe);
    const stem = path.basename(safe, extension);
    candidate = path.join(dir, `${stem}-${counter}${extension}`);
    counter += 1;
  }
  return candidate;
}

function wrapError(error: unknown, context: string): never {
  if (error instanceof AitestError) {
    throw error;
  }
  throw failedError(`${context}：${error instanceof Error ? error.message : String(error)}`);
}

/**
 * 只读守卫拒绝写类动作时统一归到 tool / write_guard。
 * 退化成通用 blocked 会让“误拦/正确拦截”不可区分，判定侧无法按类别追溯。
 */
function writeGuardError(message: string): AitestError {
  return blockedToolError('write_guard', message);
}

export class PlaywrightCaseDriver implements CaseDriver {
  private readonly session: BrowserSession;
  private readonly project: LoadedProject;
  private readonly baseUrl: string;
  private readonly audit: AuditLog;
  private readonly env: NodeJS.ProcessEnv;

  constructor(
    session: BrowserSession,
    project: LoadedProject,
    baseUrl: string,
    audit: AuditLog,
    env: NodeJS.ProcessEnv = process.env,
  ) {
    this.session = session;
    this.project = project;
    this.baseUrl = baseUrl;
    this.audit = audit;
    this.env = env;
  }

  private absolute(url: string): string {
    try {
      return new URL(url, this.baseUrl).toString();
    } catch (error) {
      throw failedError(`无法解析地址：${url}`, (error as Error).message);
    }
  }

  async goto(url: string): Promise<string> {
    const target = this.absolute(url);
    try {
      await this.session.page.goto(target, { waitUntil: 'domcontentloaded' });
      await this.session.page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => undefined);
      assertNavigationAllowed(this.session, this.project, this.session.page.url());
      this.audit.record({
        kind: 'case',
        action: 'goto',
        effect: 'read',
        decision: 'allow',
        url: target,
      });
      return this.session.page.url();
    } catch (error) {
      // 导航被白名单拦截时保留其原始分类；其余导航失败一律按环境不可用归类，
      // 否则“打不开页面”会被当成用例失败或工具限制，R3 无法按四类判定。
      if (error instanceof AitestError && error.code === 'BLOCKED') {
        throw error;
      }
      if (this.session.navigationBlock) {
        throw blockedEnvironmentError(
          'navigation_blocked',
          `导航被拦截：目标不在白名单内（${redactUrl(this.session.navigationBlock.location)}）`,
          '把需要的域名显式加入 project.yaml 的 environments[].allowed_hosts；默认策略不会自动放宽。',
        );
      }
      throw blockedEnvironmentError(
        'navigation_failed',
        `打开页面失败：${target}：${error instanceof Error ? error.message : String(error)}`,
        '确认站点可访问、地址与登录状态有效；页面打不开不是用例失败。',
      );
    }
  }

  async login(): Promise<string> {
    if (await this.tryReuseSession()) {
      this.audit.record({
        kind: 'case',
        action: 'login.reuse',
        effect: 'session',
        decision: 'allow',
        url: this.session.page.url(),
        detail: '复用已保存的登录态',
      });
      return this.session.page.url();
    }
    const auth = this.project.data.auth;
    if (auth.enabled && (!auth.username_ref || !auth.password_ref)) {
      throw needsInputError(
        '登录已启用，但缺少账号或口令引用',
        '执行 aitest auth set --username-ref env:变量名 --password-ref env:变量名（只保存引用，不保存明文）',
      );
    }
    await performLogin(this.session, this.project, this.audit, this.env);
    return this.session.page.url();
  }

  /**
   * 已保存登录态仍有效时直接复用，不再填写登录表单。
   * 判据与 `aitest login` / `explore` 一致：打开落地页后若未被带回登录页，即视为会话有效。
   */
  private async tryReuseSession(): Promise<boolean> {
    if (!this.project.data.auth.enabled) {
      return false;
    }
    const statePath = loginStatePath(this.project);
    if (!statePath || !exists(statePath)) {
      return false;
    }
    const page = this.session.page;
    try {
      await page.goto(this.baseUrl, { waitUntil: 'domcontentloaded' });
      await waitForPageReady(page, this.project.data.explore.readiness);
      assertNavigationAllowed(this.session, this.project, page.url());
      const valid = !(await isLoginLandingPage(this.project, page));
      if (!valid) {
        // 已保存的登录态过期：明确记录后回退到正式登录，而不是直接判失败。
        this.audit.record({
          kind: 'case',
          action: 'login.reuse_invalid',
          effect: 'session',
          decision: 'allow',
          url: page.url(),
          detail: '已保存的登录态已失效，回退到重新登录',
        });
      }
      return valid;
    } catch {
      // 探测失败（网络、白名单或就绪超时）按登录态不可用处理，回落到正式登录。
      this.audit.record({
        kind: 'case',
        action: 'login.reuse_probe_failed',
        effect: 'session',
        decision: 'allow',
        detail: '登录态探测失败，回退到重新登录',
      });
      return false;
    }
  }

  private assertNoNewBlockedRequests(before: number): void {
    const added = this.session.violations.slice(before);
    if (added.length > 0) {
      throw new AitestError(
        'BLOCKED',
        `动作触发了被拦截的写请求：${added
          .map((violation) => `${violation.method ?? ''} ${violation.url ?? ''} ${violation.detail}`)
          .join('; ')}`,
        {
          hint: '只读用例不能触发写请求；如为查询接口，请在项目策略中声明为只读。',
          details: { category: 'tool', reason_code: 'write_guard' },
        },
      );
    }
  }

  async click(selector: string, text?: string, options?: { force?: boolean }): Promise<string> {
    const page = this.session.page;
    try {
      const baseLocator = page.locator(selector);
      const locator = text ? baseLocator.filter({ hasText: text }) : baseLocator;
      const count = await locator.count();
      if (count === 0) {
        throw failedError(`未找到可点击元素：${selector}${text ? `（文本 ${text}）` : ''}`);
      }
      const target = locator.first();
      const label = (await target.innerText().catch(() => '')).trim();
      if (isBlockedActionText(label, this.project.data.policy)) {
        throw writeGuardError(`元素文案属于写操作，已拒绝点击："${label}"`);
      }
      const before = this.session.violations.length;
      await target.click({ force: options?.force === true });
      await page.waitForLoadState('domcontentloaded', { timeout: 5000 }).catch(() => undefined);
      await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => undefined);
      assertNavigationAllowed(this.session, this.project, page.url());
      const violations = await this.session.guardViolations().catch(() => []);
      if (violations.length > 0) {
        throw writeGuardError(
          `点击被只读守卫拦截：${violations.map((item) => item.text ?? item.detail).join(', ')}`,
        );
      }
      this.assertNoNewBlockedRequests(before);
      this.audit.record({
        kind: 'case',
        action: 'click',
        effect: 'read',
        decision: 'allow',
        url: page.url(),
        detail: selector,
      });
      return page.url();
    } catch (error) {
      wrapError(error, `点击失败：${selector}`);
    }
  }

  async select(input: SelectOptionInput): Promise<string[]> {
    const page = this.session.page;
    try {
      const trigger = page.locator(input.selector).first();
      if ((await trigger.count()) === 0) {
        throw failedError(`未找到下拉或选项容器：${input.selector}`);
      }
      const targets = input.values?.map((item) => item.trim()).filter(Boolean) ??
        [input.text ?? input.value ?? ''];
      if (targets.length === 0 || targets.some((item) => !item)) {
        throw failedError('下拉选择缺少目标选项');
      }
      const optional = targets.join(' / ');
      const isNative = await trigger.evaluate((element) => element.tagName === 'SELECT');
      const before = this.session.violations.length;
      const selected: string[] = [];
      if (isNative) {
        for (const target of targets) {
          /* v8 ignore start -- 回调在浏览器页面上下文执行，Node 端覆盖率无法采集 */
          const label = await trigger.evaluate(
            (element, value) => {
              const select = element as HTMLSelectElement;
              const option = Array.from(select.options).find(
                (item) => item.textContent?.trim() === value || item.value === value,
              );
              return option?.textContent?.trim() ?? '';
            },
            target,
          );
          /* v8 ignore stop */
          if (label && isBlockedActionText(label, this.project.data.policy)) {
            throw writeGuardError(`下拉选项属于写操作，已拒绝："${label}"`);
          }
        }
        if (input.values) {
          await page.selectOption(
            input.selector,
            input.values.map((label) => ({ label })),
          );
        } else {
          await page.selectOption(
            input.selector,
            input.text ? { label: input.text } : { value: input.value as string },
          );
        }
        selected.push(...targets);
      } else {
        const triggerLabel = (await trigger.innerText().catch(() => '')).trim();
        if (isBlockedActionText(triggerLabel, this.project.data.policy)) {
          throw writeGuardError(`下拉入口文案属于写操作，已拒绝："${triggerLabel}"`);
        }
        for (const target of targets) {
          const options = await this.openDropdown(trigger, input);
          const option = await this.findOption(options, target);
          const optionLabel = (await option.innerText().catch(() => '')).trim();
          if (isBlockedActionText(optionLabel, this.project.data.policy)) {
            throw writeGuardError(`下拉选项属于写操作，已拒绝："${optionLabel}"`);
          }
          const disabled =
            (await option.getAttribute('aria-disabled')) === 'true' ||
            (await option.isDisabled().catch(() => false));
          if (disabled) {
            throw failedError(`下拉选项不可用：${target}`);
          }
          await option.scrollIntoViewIfNeeded().catch(() => undefined);
          const checkbox = option.locator('input[type="checkbox"]').first();
          if ((await checkbox.count()) > 0) {
            const checked = await checkbox.isChecked().catch(() => false);
            if (!checked) {
              await checkbox.check({ force: true }).catch(async () => {
                await option.click();
              });
            }
          } else {
            const beforeSelected = await option.getAttribute('aria-selected');
            await option.click();
            if (beforeSelected === 'false') {
              await page.waitForTimeout(100);
              const afterSelected = await option
                .getAttribute('aria-selected', { timeout: 1000 })
                .catch(() => null);
              if (afterSelected === 'false') {
                await option.click();
              }
            }
          }
          selected.push(optionLabel || target);
        }
        // 关闭仍然展开的浮层，避免下一次下拉复用旧选项。
        await page.keyboard.press('Escape').catch(() => undefined);
      }
      await page.waitForLoadState('domcontentloaded', { timeout: 5000 }).catch(() => undefined);
      await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => undefined);
      assertNavigationAllowed(this.session, this.project, page.url());
      const violations = await this.session.guardViolations().catch(() => []);
      if (violations.length > 0) {
        throw writeGuardError(
          `下拉选择被只读守卫拦截：${violations.map((item) => item.text ?? item.detail).join(', ')}`,
        );
      }
      this.assertNoNewBlockedRequests(before);
      this.audit.record({
        kind: 'case',
        action: 'select',
        effect: 'read',
        decision: 'allow',
        url: page.url(),
        detail: `${input.selector} => ${optional}`,
      });
      return selected;
    } catch (error) {
      wrapError(error, `下拉选择失败：${input.selector}`);
    }
  }

  /**
   * 打开下拉并返回“当前触发器”的可见选项，最多重试一次。
   * 先按 Escape 关闭上一个浮层，再优先使用 aria-controls/aria-owns 限定的容器，
   * 避免级联筛选时把上一个下拉残留的选项当成当前选项。
   */
  private async openDropdown(
    trigger: Locator,
    input: SelectOptionInput,
  ): Promise<Locator> {
    const page = this.session.page;
    const timeout = input.option_timeout_ms ?? 5000;
    const optionSelector =
      input.option_selector ?? '[role="option"],[role="menuitem"],li,option';
    let lastError: Error | undefined;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await page.keyboard.press('Escape').catch(() => undefined);
      await page.waitForTimeout(attempt === 0 ? 50 : 250);
      await trigger.click();
      /* v8 ignore start -- 回调在浏览器页面上下文执行，Node 端覆盖率无法采集 */
      const controls = await trigger.evaluate((element) => {
        const own = element.getAttribute('aria-controls') ?? element.getAttribute('aria-owns');
        if (own) {
          return own;
        }
        const owner = element.closest('[aria-controls],[aria-owns]');
        return owner?.getAttribute('aria-controls') ?? owner?.getAttribute('aria-owns') ?? '';
      });
      /* v8 ignore stop */
      const scope = controls
        ? page.locator(`[id="${controls.replace(/"/g, '\\"')}"]`)
        : undefined;
      const options = (scope ?? page).locator(
        optionSelector
          .split(',')
          .map((item) => `${item.trim()}:visible`)
          .join(','),
      );
      try {
        await options.first().waitFor({ state: 'visible', timeout });
        return options;
      } catch (error) {
        lastError = error as Error;
      }
    }
    throw failedError(
      `下拉选项未展开：${input.selector}`,
      lastError?.message?.split('\n')[0],
    );
  }

  private async findOption(options: Locator, target: string): Promise<Locator> {
    if ((await options.count()) === 0) {
      throw failedError(`未找到下拉选项：${target}`);
    }
    const byText = options.filter({ hasText: target }).first();
    if ((await byText.count()) > 0) {
      return byText;
    }
    /* v8 ignore start -- 回调在浏览器页面上下文执行，Node 端覆盖率无法采集 */
    const index = await options.evaluateAll(
      (elements, value) =>
        elements.findIndex(
          (element) =>
            element.getAttribute('data-value') === value ||
            (element as HTMLInputElement).value === value ||
            (element.textContent ?? '').trim() === value,
        ),
      target,
    );
    /* v8 ignore stop */
    if (index < 0) {
      throw failedError(`未找到下拉选项：${target}`);
    }
    return options.nth(index);
  }

  async clickLink(text: string): Promise<string> {
    if (isBlockedActionText(text, this.project.data.policy)) {
      throw writeGuardError(`链接文案属于写操作，已拒绝点击："${text}"`);
    }
    const locator = this.session.page.locator('a', { hasText: text });
    let count = 0;
    try {
      count = await locator.count();
    } catch (error) {
      wrapError(error, `查找链接失败："${text}"`);
    }
    if (count === 0) {
      throw failedError(
        `未找到链接："${text}"`,
        '检查页面上的链接文案；只读用例只支持点击 a 标签链接。',
      );
    }
    try {
      await locator.first().click();
      await this.session.page.waitForLoadState('domcontentloaded', { timeout: 5000 }).catch(() => undefined);
      await this.session.page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => undefined);
      assertNavigationAllowed(this.session, this.project, this.session.page.url());
      this.audit.record({
        kind: 'case',
        action: 'click_link',
        effect: 'read',
        decision: 'allow',
        url: this.session.page.url(),
        detail: text,
      });
      return this.session.page.url();
    } catch (error) {
      wrapError(error, `点击链接失败："${text}"`);
    }
  }

  async fill(selector: string, value: string): Promise<void> {
    try {
      await this.session.page.fill(selector, value);
      this.audit.record({
        kind: 'case',
        action: 'fill',
        effect: 'read',
        decision: 'allow',
        detail: selector,
      });
    } catch (error) {
      wrapError(error, `填写输入框失败：${selector}`);
    }
  }

  /**
   * 声明地址下载：逐跳校验 host 白名单后再发下一跳，避免 3xx 把请求带到白名单之外。
   * 只跟随重定向上限内的跳数，超过上限同样按环境阻断处理。
   */
  private async fetchDownloadWithHostCheck(
    target: string,
    timeout: number,
  ): Promise<APIResponse> {
    const hosts = allowedHosts(this.project);
    let current = target;
    let redirects = 0;
    for (;;) {
      if (!isSameSite(current, hosts)) {
        throw blockedEnvironmentError(
          'host_not_allowed',
          `下载地址不在白名单内：${current}`,
          '把下载域名显式加入 allowed_hosts；默认策略不会放宽。',
        );
      }
      const response = await this.session.context.request.get(current, {
        timeout,
        maxRedirects: 0,
      });
      const status = response.status();
      const location = response.headers()['location'];
      if (status >= 300 && status < 400 && location) {
        if (redirects >= MAX_DOWNLOAD_REDIRECTS) {
          throw blockedEnvironmentError(
            'host_not_allowed',
            `下载重定向超过 ${MAX_DOWNLOAD_REDIRECTS} 跳，已终止：${target}`,
            '确认下载地址稳定；不允许无界跟随重定向。',
          );
        }
        redirects += 1;
        current = new URL(location, current).toString();
        continue;
      }
      return response;
    }
  }

  async download(input: DownloadInput): Promise<DownloadOutcome> {
    const page = this.session.page;
    const baseDir = this.session.evidenceDir ?? path.join(this.project.dir, 'runs', 'downloads');
    const dir = path.join(baseDir, 'downloads');
    ensureDir(dir);
    const maxBytes = input.max_bytes ?? 20 * 1024 * 1024;
    const timeout = input.timeout_ms ?? 20_000;
    try {
      let file: string;
      let filename: string;
      let headerType: string | undefined;
      let sourceUrl: string;
      if (input.url ?? input.path) {
        const target = this.absolute((input.url ?? input.path) as string);
        const response = await this.fetchDownloadWithHostCheck(target, timeout);
        if (!response.ok()) {
          throw failedError(`下载失败：HTTP ${response.status()}`);
        }
        const body = await response.body();
        if (body.length === 0) {
          throw failedError(
            `下载文件为空：${response.url()}`,
            '下载已触发但响应体是 0 字节；空文件不能当作下载成功。',
          );
        }
        if (body.length > maxBytes) {
          throw failedError(
            `下载文件超过上限：${body.length} 字节 > ${maxBytes} 字节`,
            '必要时用 max_bytes 显式放宽上限。',
          );
        }
        sourceUrl = response.url();
        headerType = response.headers()['content-type'];
        filename = input.name ?? filenameFromUrl(sourceUrl, headerType);
        file = uniqueFile(dir, filename);
        filename = path.basename(file);
        fs.writeFileSync(file, body);
      } else {
        const trigger = input.selector
          ? page.locator(input.selector).first()
          : page.getByText(input.text as string).first();
        if ((await trigger.count()) === 0) {
          throw failedError(
            `未找到下载触发元素：${input.selector ?? input.text ?? ''}`,
          );
        }
        // 点击触发下载没有直接的响应对象，先旁路记录同批响应头，供后续 MIME 判定使用。
        const headerTypes = new Map<string, string>();
        const captureHeaders = (response: Response): void => {
          const type = response.headers()['content-type'];
          if (!type) {
            return;
          }
          try {
            headerTypes.set(response.url(), type);
          } catch {
            // 个别响应地址不可解析时忽略，不影响下载本身。
          }
        };
        const canListen = typeof (page as unknown as { on?: unknown }).on === 'function';
        if (canListen) {
          page.on('response', captureHeaders);
        }
        let download: Download;
        try {
          // 下载事件没出现说明触发元素没有发起下载，属于工具能力受阻，不是用例失败；
          // 事件出现后文件缺失/为空/哈希不符才是真实失败，两者不能合并。
          const downloadEvent = page
            .waitForEvent('download', { timeout })
            .catch((error: unknown) => {
              throw blockedToolError(
                'download_failed',
                `下载动作未发生：${error instanceof Error ? error.message : String(error)}`,
                '确认触发元素会发起下载；超时内没有下载事件时按能力受阻处理。',
              );
            });
          [download] = await Promise.all([downloadEvent, trigger.click()]);
        } finally {
          if (canListen) {
            page.off('response', captureHeaders);
          }
        }
        sourceUrl = download.url();
        if (sourceUrl && !isSameSite(sourceUrl, allowedHosts(this.project))) {
          throw blockedEnvironmentError(
            'host_not_allowed',
            `下载地址不在白名单内：${sourceUrl}`,
            '把下载域名显式加入 allowed_hosts；默认策略不会放宽。',
          );
        }
        headerType = lookupHeaderType(headerTypes, sourceUrl);
        filename = input.name ?? download.suggestedFilename() ?? 'download.bin';
        // 先落临时目录，校验大小通过后再移入证据目录；超限文件不会出现在证据目录里。
        const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aitest-download-'));
        try {
          const tempFile = path.join(tempDir, safeSegment(filename));
          await download.saveAs(tempFile);
          const downloaded = fs.statSync(tempFile).size;
          if (downloaded === 0) {
            throw failedError(
              `下载文件为空：${filename}`,
              '下载已触发但文件是 0 字节；检查导出内容或服务端返回，空文件不能当作下载成功。',
            );
          }
          if (downloaded > maxBytes) {
            throw failedError(
              `下载文件超过上限：${downloaded} 字节 > ${maxBytes} 字节`,
              '必要时用 max_bytes 显式放宽上限。',
            );
          }
          file = uniqueFile(dir, filename);
          filename = path.basename(file);
          try {
            fs.copyFileSync(tempFile, file);
          } catch (error) {
            fs.rmSync(file, { force: true });
            throw error;
          }
        } finally {
          fs.rmSync(tempDir, { recursive: true, force: true });
        }
      }
      const size = fs.statSync(file).size;
      if (size > maxBytes) {
        fs.rmSync(file, { force: true });
        throw failedError(
          `下载文件超过上限：${size} 字节 > ${maxBytes} 字节`,
          '必要时用 max_bytes 显式放宽上限。',
        );
      }
      const { contentType, mimeSource } = resolveMime(file, filename, headerType);
      const digest = sha256File(file);
      this.audit.record({
        kind: 'case',
        action: 'download',
        effect: 'read',
        decision: 'allow',
        method: 'GET',
        url: sourceUrl,
        status: 200,
        detail: filename,
      });
      return {
        record: {
          filename,
          ...(contentType ? { content_type: contentType } : {}),
          ...(mimeSource ? { mime_source: mimeSource } : {}),
          size,
          sha256: digest,
          evidence_path: relativePosix(this.project.dir, file),
        },
        file,
        evidence: {
          kind: 'file',
          path: relativePosix(this.project.dir, file),
          captured_at: new Date().toISOString(),
          note: filename,
        },
      };
    } catch (error) {
      wrapError(error, '下载失败');
    }
  }

  async hover(selector: string, options?: { timeout_ms?: number }): Promise<void> {
    const page = this.session.page;
    try {
      const locator = page.locator(selector).first();
      if ((await locator.count()) === 0) {
        throw failedError(`未找到悬停目标：${selector}`);
      }
      await locator
        .waitFor({ state: 'visible', timeout: options?.timeout_ms ?? 5000 })
        .catch(() => undefined);
      await locator.scrollIntoViewIfNeeded().catch(() => undefined);
      await locator.hover({ timeout: options?.timeout_ms ?? 5000 });
      // 给浮层/子菜单留出展开时间，后续观测步骤才能读到内容。
      await page.waitForTimeout(150);
      const violations = await this.session.guardViolations().catch(() => []);
      if (violations.length > 0) {
        throw writeGuardError(
          `悬停被只读守卫拦截：${violations.map((item) => item.text ?? item.detail).join(', ')}`,
        );
      }
      this.audit.record({
        kind: 'case',
        action: 'hover',
        effect: 'read',
        decision: 'allow',
        url: page.url(),
        detail: selector,
      });
    } catch (error) {
      wrapError(error, `悬停失败：${selector}`);
    }
  }

  async value(selector: string): Promise<FieldValue> {
    try {
      const locator = this.session.page.locator(selector).first();
      const count = await this.session.page.locator(selector).count();
      if (count === 0) {
        return { value: '', tag: '', count: 0, visible: false };
      }
      const visible = await locator.isVisible().catch(() => false);
      /* v8 ignore start -- 回调在浏览器页面上下文执行，Node 端覆盖率无法采集 */
      const read = await locator.evaluate((element) => {
        const tag = element.tagName.toLowerCase();
        if (tag === 'input' || tag === 'textarea' || tag === 'select') {
          return {
            tag,
            value: (element as HTMLInputElement).value ?? '',
          };
        }
        return { tag, value: (element.textContent ?? '').trim() };
      });
      /* v8 ignore stop */
      return { value: read.value, tag: read.tag, count, visible };
    } catch (error) {
      wrapError(error, `读取输入值失败：${selector}`);
    }
  }

  async press(key: string, selector?: string): Promise<void> {
    const page = this.session.page;
    try {
      const before = this.session.violations.length;
      if (selector) {
        const locator = page.locator(selector).first();
        if ((await locator.count()) === 0) {
          throw failedError(`未找到按键目标：${selector}`);
        }
        await locator.press(key);
      } else {
        await page.keyboard.press(key);
      }
      await page.waitForLoadState('domcontentloaded', { timeout: 5000 }).catch(() => undefined);
      await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => undefined);
      assertNavigationAllowed(this.session, this.project, page.url());
      const violations = await this.session.guardViolations().catch(() => []);
      if (violations.length > 0) {
        throw writeGuardError(
          `按键被只读守卫拦截：${violations.map((item) => item.text ?? item.detail).join(', ')}`,
        );
      }
      this.assertNoNewBlockedRequests(before);
      this.audit.record({
        kind: 'case',
        action: 'press',
        effect: 'read',
        decision: 'allow',
        url: page.url(),
        detail: `${key}${selector ? ` @ ${selector}` : ''}`,
      });
    } catch (error) {
      wrapError(error, `按键失败：${key}`);
    }
  }

  async authPrompt(input: AuthPromptInput): Promise<AuthPromptOutcome> {
    const page = this.session.page;
    try {
      const container = input.container ? page.locator(input.container).first() : undefined;
      if (container && (await container.count()) === 0) {
        throw failedError(`未找到认证弹窗：${input.container}`);
      }
      const scope = container ?? page;
      const usernameField = scope.locator(input.username_selector).first();
      const passwordField = scope.locator(input.password_selector).first();
      const submit = scope.locator(input.submit_selector).first();
      if ((await usernameField.count()) === 0 || (await passwordField.count()) === 0) {
        throw failedError('认证弹窗中未找到账号或口令输入框');
      }
      const before = this.session.violations.length;
      await usernameField.fill(input.username);
      await passwordField.fill(input.password);
      await submit.click();
      await page.waitForLoadState('domcontentloaded', { timeout: 5000 }).catch(() => undefined);
      assertNavigationAllowed(this.session, this.project, page.url());
      const timeout = input.timeout_ms ?? 10_000;
      const deadline = Date.now() + timeout;
      let success: boolean | undefined;
      let failure: boolean | undefined;
      let message: string | undefined;
      while (Date.now() < deadline) {
        if (input.failure_selector) {
          const failed = page.locator(input.failure_selector).first();
          if ((await failed.count()) > 0 && (await failed.isVisible().catch(() => false))) {
            failure = true;
            message = (await failed.innerText().catch(() => '')).trim();
            break;
          }
        }
        if (input.success_selector) {
          const passed = page.locator(input.success_selector).first();
          if ((await passed.count()) > 0 && (await passed.isVisible().catch(() => false))) {
            success = true;
            break;
          }
        }
        if (!input.success_selector && !input.failure_selector) {
          break;
        }
        await page.waitForTimeout(200);
      }
      if (input.success_selector) {
        success = success ?? false;
      }
      if (input.failure_selector) {
        failure = failure ?? false;
      }
      const violations = await this.session.guardViolations().catch(() => []);
      if (violations.length > 0) {
        throw writeGuardError(
          `认证弹窗操作被只读守卫拦截：${violations.map((item) => item.text ?? item.detail).join(', ')}`,
        );
      }
      this.assertNoNewBlockedRequests(before);
      this.audit.record({
        kind: 'case',
        action: 'auth_prompt',
        effect: 'session',
        decision: 'allow',
        url: page.url(),
        detail: '页面内二次认证（凭据来自引用，未写入审计）',
      });
      return {
        submitted: true,
        ...(success !== undefined ? { success } : {}),
        ...(failure !== undefined ? { failure } : {}),
        ...(message ? { message } : {}),
        url: page.url(),
      };
    } catch (error) {
      wrapError(error, '页面内二次认证失败');
    }
  }

  async query(selector: string): Promise<PageQuery> {
    try {
      const locator = this.session.page.locator(selector);
      const count = await locator.count();
      if (count === 0) {
        return { visible: false, text: '', count: 0 };
      }
      const first = locator.first();
      const visible = await first.isVisible().catch(() => false);
      const text = await first.innerText().catch(() => '');
      return { visible, text: text.trim(), count };
    } catch (error) {
      wrapError(error, `查询选择器失败：${selector}`);
    }
  }

  async texts(selector: string): Promise<string[]> {
    try {
      return await this.session.page.locator(selector).allInnerTexts();
    } catch (error) {
      wrapError(error, `批量读取文本失败：${selector}`);
    }
  }

  async attribute(selector: string, name: string): Promise<string | null> {
    try {
      const locator = this.session.page.locator(selector).first();
      if ((await locator.count()) === 0) {
        return null;
      }
      return await locator.getAttribute(name).catch(() => null);
    } catch {
      return null;
    }
  }

  /**
   * 通用逐页采集：按页收集元素并在翻页后确认读数变化。
   * 翻页控件缺失、点击无变化、达到页数上限、空页或返回首页失败都会标记完整性异常，
   * 由调用方写入读数并拒绝判通过。
   */
  private async collectPages<T>(options: {
    collect: () => Promise<T[]>;
    signature: (items: T[]) => string;
    next_selector?: string;
    prev_selector?: string;
    total_selector?: string;
    page_size?: number;
    max_pages?: number;
  }): Promise<{
    pagesData: T[][];
    pages: number;
    rows_per_page: number[];
    total_observed?: number;
    total_mismatch?: boolean;
    pagination_incomplete?: boolean;
    pagination_stop_reason?: string;
    page_size_mismatch?: boolean;
  }> {
    const page = this.session.page;
    const readTotal = async (): Promise<number | undefined> => {
      if (!options.total_selector) {
        return undefined;
      }
      const text = await page
        .locator(options.total_selector)
        .first()
        .innerText()
        .catch(() => '');
      const digits = text.replace(/[^\d]/g, '');
      if (!digits) {
        return undefined;
      }
      const total = Number(digits);
      return Number.isFinite(total) ? total : undefined;
    };
    const waitForChange = async (before: string): Promise<boolean> => {
      for (let attempt = 0; attempt < 40; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        if (options.signature(await options.collect()) !== before) {
          return true;
        }
      }
      return false;
    };
    const maxPages = options.max_pages ?? 50;
    const pagesData: T[][] = [];
    const rowsPerPage: number[] = [];
    let pages = 0;
    let paginationIncomplete: boolean | undefined;
    let stopReason: string | undefined;
    let totalObserved = await readTotal();
    const paginate = Boolean(options.next_selector && options.page_size);
    const totalRead = (): number => pagesData.reduce((sum, items) => sum + items.length, 0);
    for (;;) {
      const collected = await options.collect();
      rowsPerPage.push(collected.length);
      pagesData.push(collected);
      pages += 1;
      if (!paginate) {
        break;
      }
      const next = page.locator(options.next_selector as string).first();
      if ((await next.count()) === 0) {
        stopReason = 'next_missing';
        if (totalObserved !== undefined && totalObserved === totalRead()) {
          break;
        }
        paginationIncomplete = true;
        break;
      }
      const disabled = await next
        .evaluate((element) => {
          /* v8 ignore start -- 回调在浏览器页面上下文执行，Node 端覆盖率无法采集 */
          const node = element as HTMLButtonElement;
          return (
            node.disabled === true ||
            element.getAttribute('aria-disabled') === 'true' ||
            element.classList.contains('disabled') ||
            element.classList.contains('ant4-pagination-disabled')
          );
          /* v8 ignore stop */
        })
        .catch(() => false);
      if (disabled) {
        stopReason = 'done';
        break;
      }
      if (pages >= maxPages) {
        stopReason = 'max_pages';
        paginationIncomplete = true;
        break;
      }
      if (collected.length === 0) {
        stopReason = 'empty';
        if (totalObserved === undefined || totalObserved !== totalRead()) {
          paginationIncomplete = true;
        }
        break;
      }
      const before = options.signature(collected);
      await next.click({ timeout: 3_000 }).catch(() => undefined);
      if (!(await waitForChange(before))) {
        stopReason = 'no_change';
        paginationIncomplete = true;
        break;
      }
    }
    if (paginate && pages > 1 && options.prev_selector && !paginationIncomplete) {
      const prev = page.locator(options.prev_selector).first();
      let restored = true;
      for (let back = 1; back < pages; back += 1) {
        if ((await prev.count()) === 0) {
          restored = false;
          break;
        }
        const before = options.signature(await options.collect());
        await prev.click({ timeout: 3_000 }).catch(() => undefined);
        if (!(await waitForChange(before))) {
          restored = false;
          break;
        }
      }
      if (!restored) {
        stopReason = 'restore_failed';
        paginationIncomplete = true;
      }
    }
    if (totalObserved === undefined && options.total_selector) {
      totalObserved = await readTotal();
    }
    const totalMismatch =
      totalObserved !== undefined && totalObserved !== totalRead() ? true : undefined;
    let pageSizeMismatch: boolean | undefined;
    if (options.page_size && rowsPerPage.length > 0) {
      const first = rowsPerPage[0] ?? 0;
      if (first > options.page_size) {
        pageSizeMismatch = true;
      } else if (
        rowsPerPage.length > 1 &&
        rowsPerPage.slice(0, -1).some((count) => count !== options.page_size)
      ) {
        pageSizeMismatch = true;
      }
    }
    return {
      pagesData,
      pages,
      rows_per_page: rowsPerPage,
      ...(totalObserved !== undefined ? { total_observed: totalObserved } : {}),
      ...(totalMismatch ? { total_mismatch: true } : {}),
      ...(paginationIncomplete ? { pagination_incomplete: true } : {}),
      ...(stopReason ? { pagination_stop_reason: stopReason } : {}),
      ...(pageSizeMismatch ? { page_size_mismatch: true } : {}),
    };
  }

  /** 读取整列序列；声明 page_size 与 next_selector 时逐页读取并合并。 */
  async readSeries(input: SeriesReadInput): Promise<SeriesReadOutcome> {
    const page = this.session.page;
    const outcome = await this.collectPages<string>({
      collect: async () => page.locator(input.selector).allInnerTexts(),
      signature: (texts) => texts.join('\u0001'),
      ...(input.next_selector ? { next_selector: input.next_selector } : {}),
      ...(input.prev_selector ? { prev_selector: input.prev_selector } : {}),
      ...(input.total_selector ? { total_selector: input.total_selector } : {}),
      ...(input.page_size !== undefined ? { page_size: input.page_size } : {}),
      ...(input.max_pages !== undefined ? { max_pages: input.max_pages } : {}),
    });
    const rows: SeriesReadOutcome['rows'] = [];
    outcome.pagesData.forEach((texts, pageOffset) => {
      for (const raw of texts) {
        rows.push({ index: rows.length + 1, page: pageOffset + 1, raw });
      }
    });
    return {
      rows,
      pages: outcome.pages,
      rows_per_page: outcome.rows_per_page,
      ...(input.page_size !== undefined ? { page_size: input.page_size } : {}),
      ...(outcome.total_observed !== undefined ? { total_observed: outcome.total_observed } : {}),
      ...(outcome.total_mismatch ? { total_mismatch: true } : {}),
      ...(outcome.pagination_incomplete ? { pagination_incomplete: true } : {}),
      ...(outcome.pagination_stop_reason
        ? { pagination_stop_reason: outcome.pagination_stop_reason }
        : {}),
      ...(outcome.page_size_mismatch ? { page_size_mismatch: true } : {}),
    };
  }

  /** 按行读取图标格数；格数在行作用域内计数，避免跨行合并。 */
  async readRowPatterns(input: RowPatternInput): Promise<RowPatternOutcome> {
    const page = this.session.page;
    const collect = async (): Promise<RowPatternOutcome['rows']> => {
      const rows = page.locator(input.row_selector);
      const count = await rows.count();
      const collected: RowPatternOutcome['rows'] = [];
      for (let index = 0; index < count; index += 1) {
        const row = rows.nth(index);
        const segments = await row.locator(input.cell_selector).count();
        const label = input.label_selector
          ? await row
              .locator(input.label_selector)
              .first()
              .innerText()
              .catch(() => '')
          : '';
        collected.push({ index: index + 1, label: label.trim(), segments });
      }
      return collected;
    };
    const outcome = await this.collectPages<RowPatternOutcome['rows'][number]>({
      collect,
      signature: (items) => items.map((row) => `${row.label}|${row.segments}`).join('\u0001'),
      ...(input.next_selector ? { next_selector: input.next_selector } : {}),
      ...(input.prev_selector ? { prev_selector: input.prev_selector } : {}),
      ...(input.total_selector ? { total_selector: input.total_selector } : {}),
      ...(input.page_size !== undefined ? { page_size: input.page_size } : {}),
      ...(input.max_pages !== undefined ? { max_pages: input.max_pages } : {}),
    });
    const result: RowPatternOutcome['rows'] = [];
    outcome.pagesData.forEach((items, pageOffset) => {
      for (const row of items) {
        result.push({ ...row, index: result.length + 1, page: pageOffset + 1 });
      }
    });
    return {
      rows: result,
      pages: outcome.pages,
      rows_per_page: outcome.rows_per_page,
      ...(input.page_size !== undefined ? { page_size: input.page_size } : {}),
      ...(outcome.total_observed !== undefined ? { total_observed: outcome.total_observed } : {}),
      ...(outcome.total_mismatch ? { total_mismatch: true } : {}),
      ...(outcome.pagination_incomplete ? { pagination_incomplete: true } : {}),
      ...(outcome.pagination_stop_reason
        ? { pagination_stop_reason: outcome.pagination_stop_reason }
        : {}),
      ...(outcome.page_size_mismatch ? { page_size_mismatch: true } : {}),
    };
  }

  requestCount(matcher: ResponseMatcher, window?: ResponseWindow): number | undefined {
    return this.session.network?.count(matcher, window);
  }

  responseMark(): number {
    return this.session.network?.mark() ?? 0;
  }

  waitForResponse(
    matcher: ResponseMatcher,
    window?: ResponseWindow,
  ): Promise<ExchangeEvidence | undefined> {
    return this.session.network
      ? this.session.network.waitFor(matcher, window)
      : Promise.resolve(undefined);
  }

  lastResponse(
    matcher: ResponseMatcher,
    window?: ResponseWindow,
  ): ExchangeEvidence | undefined {
    return this.session.network?.last(matcher, window);
  }

  consoleErrors(): ConsoleEntry[] {
    return this.session.consoleErrors;
  }

  async httpGet(url: string): Promise<HttpResponse> {
    const target = this.absolute(url);
    try {
      /* v8 ignore start -- 回调在浏览器页面上下文执行，Node 端覆盖率无法采集 */
      const raw = await this.session.page.evaluate(async (requestUrl: string) => {
        const response = await fetch(requestUrl, {
          credentials: 'include',
          headers: { Accept: 'application/json' },
        });
        const text = await response.text();
        return {
          status: response.status,
          text,
          contentType: response.headers.get('content-type') ?? '',
        };
      }, target);
      /* v8 ignore stop */
      this.audit.record({
        kind: 'case',
        action: 'http_get',
        effect: 'read',
        decision: 'allow',
        method: 'GET',
        url: target,
        status: raw.status,
      });
      let body: unknown = raw.text;
      if (raw.contentType.includes('json') || /^\s*[[{]/.test(raw.text)) {
        try {
          body = JSON.parse(raw.text) as unknown;
        } catch {
          body = raw.text;
        }
      }
      return { status: raw.status, body, raw: raw.text };
    } catch (error) {
      wrapError(error, `请求失败：${target}`);
    }
  }

  screenshot(name: string): Promise<EvidenceRef | undefined> {
    return this.session.screenshot(this.project, name);
  }

  screenshotWithOptions(
    name: string,
    options: ScreenshotOptions,
  ): Promise<ScreenshotOutcome | undefined> {
    if (!this.session.screenshotWithOptions) {
      return Promise.resolve(undefined);
    }
    return this.session.screenshotWithOptions(this.project, name, options);
  }

  guardViolations(): Promise<GuardViolation[]> {
    return this.session.guardViolations();
  }

  currentUrl(): string {
    return this.session.page.url();
  }
}