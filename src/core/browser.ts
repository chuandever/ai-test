import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import type { Browser, BrowserContext, Page, Request, Response, Route } from 'playwright';

import { blockedEnvironmentError, envError } from './errors.js';
import { appendJsonLine, ensureDir, exists, nowIso, relativePosix, safeSegment } from './fsx.js';
import { NetworkRecorder } from './networkCapture.js';
import { classifyRequest, isSameSite, pathnameOf } from './policy.js';
import { allowedHosts, requireEnvironment } from './project.js';
import { previewSafe, redactUrl } from './redact.js';
import { resolveSecretRef } from './secrets.js';
import type { AuditLog } from './audit.js';
import type {
  CapturedRequest,
  CaseCaptureSpec,
  ConsoleEntry,
  EvidenceRef,
  GuardViolation,
  LoadedProject,
  ScreenshotOptions,
  ScreenshotOutcome,
} from '../types.js';

declare global {
  interface Window {
    __aitest_guard?: Array<{ type: string; text: string; at: string }>;
    __aitest_login_active?: boolean;
    __aitest_login_form?: Element | null;
  }
}

/**
 * 登录流程标记存放在 sessionStorage 中：登录常伴随整页跳转（例如转到 SSO 页面后
 * 由页面脚本提交表单），新文档的 window 状态会丢失，而同源 sessionStorage 会随
 * 标签页保留，使注入脚本在新文档加载时仍能识别“登录进行中”。
 */
export const LOGIN_STATE_KEY = 'aitest:login-active';

export interface OpenSessionOptions {
  headed?: boolean;
  runId: string;
  audit: AuditLog;
  evidenceDir?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  /** 强制重新登录时忽略已保存的登录态，使用全新、无状态的浏览器上下文。 */
  ignoreStorageState?: boolean;
  /** 本次用例的响应捕获范围；缺省时不写响应体证据。 */
  capture?: CaseCaptureSpec;
  /** 运行目录；提供时写入 network.jsonl 与 console.jsonl。 */
  runDir?: string;
}

export interface NavigationBlock {
  requested: string;
  location: string;
  at: string;
}

/**
 * 单次写请求许可。只有与 method 和 pathname 完全匹配的请求会被放行一次；
 * 许可由调用方在请求结束后立即释放，页面后续自动发出的写请求仍会被拦截。
 */
export interface WritePermit {
  method: string;
  pathname: string;
  reason: string;
  op?: string;
  stepId?: string;
  authRef?: string;
  scope?: string;
}

interface ActivePermit extends WritePermit {
  remaining: number;
}

export interface BrowserSession {
  browser: Browser;
  context: BrowserContext;
  page: Page;
  requests: CapturedRequest[];
  violations: GuardViolation[];
  channel: string;
  audit: AuditLog;
  network?: NetworkRecorder;
  consoleErrors: ConsoleEntry[];
  navigationBlock?: NavigationBlock;
  /** 本次运行的证据目录；下载动作写入该目录。 */
  evidenceDir?: string;
  screenshot: (project: LoadedProject, name: string) => Promise<EvidenceRef | undefined>;
  /** 带模式/元素定位的截图；报告需要记录截图模式与元素边界。 */
  screenshotWithOptions?: (
    project: LoadedProject,
    name: string,
    options: ScreenshotOptions,
  ) => Promise<ScreenshotOutcome | undefined>;
  guardViolations: () => Promise<GuardViolation[]>;
  saveStorageState: () => Promise<string | undefined>;
  grantWrite: (permit: WritePermit) => () => void;
  revokeWrites: () => void;
  close: () => Promise<void>;
}

export function storageStatePath(project: LoadedProject, host: string): string {
  const dir = path.resolve(project.dir, project.data.auth.storage_state_dir || 'knowledge/state');
  return path.join(dir, `${safeSegment(host)}.json`);
}

const LAUNCH_RETRY_ATTEMPTS = 5;
const LAUNCH_RETRY_BASE_DELAY_MS = 500;
const LAUNCH_RETRY_MAX_DELAY_MS = 4000;
const LAUNCH_ATTEMPT_TIMEOUT_MS = 15_000;
const BROWSER_CLOSE_TIMEOUT_MS = 3_000;

type BrowserChannel = 'msedge' | 'chrome' | 'chromium';

const CHANNEL_LABELS: Record<BrowserChannel, string> = {
  msedge: 'Edge',
  chrome: 'Chrome',
  chromium: '内置 Chromium',
};

export interface BrowserLaunchDeps {
  launch: (options: {
    headless: boolean;
    channel?: BrowserChannel;
    args: string[];
    timeout: number;
  }) => Promise<Browser>;
  sleep: (ms: number) => Promise<void>;
  close: (browser: Browser) => Promise<void>;
  /** 单次尝试（启动 + 首会话准备）的总时限。 */
  attemptTimeoutMs?: number;
  /** 清理已启动浏览器时的等待上限。 */
  closeTimeoutMs?: number;
}

const defaultLaunchDeps: BrowserLaunchDeps = {
  launch: (options) => chromium.launch(options),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  close: (browser) => browser.close(),
};

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label}超时（${timeoutMs}ms）`)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
}

/** 未安装浏览器属于确定性失败，继续重试只会无谓等待。 */
export function isPermanentBrowserError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /is not found at|Executable doesn't exist|playwright install|Please run the following command|spawn .*ENOENT|Socket path too long/i.test(
    message,
  );
}

/**
 * 共享主机上进程/线程配额被占满时，浏览器会在启动或首个页面创建阶段瞬态失败
 * （Target crashed、进程被关闭、spawn EAGAIN、超时等）；短暂退避后重试可恢复。
 */
export function isTransientBrowserError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /Target crashed|Target page, context or browser has been closed|Page crashed|browser has been closed|spawn .*EAGAIN|Resource temporarily unavailable|fork: retry|Cannot allocate memory|Timeout \d+ms exceeded|timed out|超时/i.test(
    message,
  );
}

function firstErrorMessage(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).split('\n')[0];
}

async function closeBrowserQuietly(
  browser: Browser,
  deps: BrowserLaunchDeps,
  closeTimeoutMs: number,
): Promise<void> {
  await withTimeout(deps.close(browser), closeTimeoutMs, '关闭浏览器').catch(() => undefined);
}

/**
 * 启动浏览器并完成首轮会话准备；启动或准备阶段遇到瞬态资源竞争时有界重试。
 * 单次尝试（启动 + 准备）有统一时间上界，超时按瞬态失败处理并关闭已启动浏览器。
 * 已确认安装的浏览器候选不会重复尝试；准备阶段非瞬态错误保持原样抛出，不改变错误语义。
 */
export async function launchBrowser<T>(
  project: LoadedProject,
  headed: boolean,
  prepare: (browser: Browser) => Promise<T>,
  deps: BrowserLaunchDeps = defaultLaunchDeps,
): Promise<{ browser: Browser; channel: BrowserChannel; prepared: T }> {
  const preference = project.data.browser.channel;
  let candidates: BrowserChannel[] =
    preference === 'auto' ? ['msedge', 'chrome', 'chromium'] : [preference];
  const attemptTimeoutMs = deps.attemptTimeoutMs ?? LAUNCH_ATTEMPT_TIMEOUT_MS;
  const closeTimeoutMs = deps.closeTimeoutMs ?? BROWSER_CLOSE_TIMEOUT_MS;
  const attempted: BrowserChannel[] = [];
  const failures: string[] = [];
  for (let attempt = 1; attempt <= LAUNCH_RETRY_ATTEMPTS; attempt += 1) {
    const retryable: BrowserChannel[] = [];
    for (const candidate of candidates) {
      attempted.push(candidate);
      let browser: Browser | undefined;
      try {
        const attemptDeadline = Date.now() + attemptTimeoutMs;
        browser = await deps.launch({
          headless: !headed,
          channel: candidate === 'chromium' ? undefined : candidate,
          args: ['--disable-dev-shm-usage'],
          timeout: attemptTimeoutMs,
        });
        const remaining = Math.max(1, attemptDeadline - Date.now());
        const prepared = await withTimeout(prepare(browser), remaining, '浏览器会话准备');
        return { browser, channel: candidate, prepared };
      } catch (error) {
        if (browser) {
          await closeBrowserQuietly(browser, deps, closeTimeoutMs);
        }
        failures.push(`${candidate}（第 ${attempt} 次）: ${firstErrorMessage(error)}`);
        if (!browser) {
          if (isPermanentBrowserError(error)) {
            continue;
          }
          retryable.push(candidate);
        } else if (isTransientBrowserError(error)) {
          retryable.push(candidate);
        } else {
          throw error;
        }
      }
    }
    candidates = retryable;
    if (candidates.length === 0) {
      break;
    }
    if (attempt < LAUNCH_RETRY_ATTEMPTS) {
      const delay = Math.min(
        LAUNCH_RETRY_MAX_DELAY_MS,
        LAUNCH_RETRY_BASE_DELAY_MS * 2 ** (attempt - 1),
      );
      await deps.sleep(delay);
    }
  }
  const attemptedLabels = [...new Set(attempted)]
    .map((candidate) => CHANNEL_LABELS[candidate])
    .join(' / ');
  throw envError(
    `无法启动浏览器（已依次尝试 ${attemptedLabels}）`,
    `请安装 Microsoft Edge 或 Google Chrome；若使用内置 Chromium，先执行 npx playwright install chromium。启动失败详情：${failures.join(' | ')}`,
  );
}

export type RouteAction = 'fulfill' | 'abort' | 'continue';

export interface RouteSettler {
  isSettled: () => boolean;
  settle: (action: RouteAction, value?: unknown) => Promise<void>;
}

/**
 * 每个 route 只能结算一次：导航竞态或页面关闭后再次 fulfill 会抛
 * “Route is already handled!”。重复结算被忽略并记为元数据，不当作安全拦截。
 */
export function createRouteSettler(
  route: Route,
  audit: AuditLog,
  method: string,
  url: string,
): RouteSettler {
  let settled = false;
  return {
    isSettled: () => settled,
    settle: async (action: RouteAction, value?: unknown): Promise<void> => {
      if (settled) {
        return;
      }
      settled = true;
      try {
        if (action === 'fulfill') {
          await route.fulfill(value as Parameters<Route['fulfill']>[0]);
        } else if (action === 'abort') {
          await route.abort(value as Parameters<Route['abort']>[0]);
        } else {
          await route.continue();
        }
      } catch (error) {
        audit.record({
          kind: 'explore',
          action: 'route',
          effect: 'metadata',
          decision: 'allow',
          category: 'internal_error',
          method,
          url,
          reason: `请求结算被跳过：${error instanceof Error ? error.message : String(error)}`,
        });
      }
    },
  };
}

export async function openSession(
  project: LoadedProject,
  options: OpenSessionOptions,
): Promise<BrowserSession> {
  const environment = requireEnvironment(project);
  const hosts = allowedHosts(project);
  const timeoutMs = options.timeoutMs ?? 30_000;
  const statePath = storageStatePath(project, new URL(environment.base_url).hostname);
  const { browser, channel, prepared } = await launchBrowser(
    project,
    options.headed ?? false,
    async (launched) => {
      const context = await launched.newContext({
        viewport: { width: 1440, height: 900 },
        ignoreHTTPSErrors: environment.tls === 'ignore',
        ...(exists(statePath) && !options.ignoreStorageState ? { storageState: statePath } : {}),
      });
      context.setDefaultTimeout(timeoutMs);
      context.setDefaultNavigationTimeout(timeoutMs);
      const page = await context.newPage();
      return { context, page };
    },
  );
  const { context, page } = prepared;
  const requests: CapturedRequest[] = [];
  const violations: GuardViolation[] = [];
  const activePermits: ActivePermit[] = [];

  const network = options.capture
    ? new NetworkRecorder({
        project,
        capture: options.capture,
        runDir: options.runDir,
        audit: options.audit,
      })
    : undefined;
  const consoleErrors: ConsoleEntry[] = [];

  const sessionRef: { navigationBlock?: NavigationBlock } = {};

  await context.route('**/*', async (route) => {
    const request = route.request();
    const url = request.url();
    if (!/^https?:/i.test(url)) {
      await route.continue();
      return;
    }
    const method = request.method();
    const settler = createRouteSettler(route, options.audit, method, url);
    const finishRoute = settler.settle;
    if (!isSameSite(url, hosts)) {
      if (request.isNavigationRequest()) {
        sessionRef.navigationBlock = { requested: url, location: url, at: nowIso() };
      }
      violations.push({
        type: 'network',
        detail: '域名不在白名单内，已拦截',
        method,
        url,
        at: nowIso(),
      });
      options.audit.record({
        kind: 'explore',
        action: 'http',
        effect: 'write',
        decision: 'deny',
        category: 'denied_by_policy',
        method,
        url,
        reason: '域名不在白名单内',
      });
      await finishRoute('abort', 'blockedbyclient');
      return;
    }
    const classification = classifyRequest({
      method,
      url,
      policy: project.data.policy,
      loginPath: project.data.auth.enabled ? project.data.auth.login_path : undefined,
    });
    if (classification.effect === 'write') {
      const pathname = pathnameOf(url);
      const permitIndex = activePermits.findIndex(
        (permit) => permit.method === method && permit.pathname === pathname,
      );
      const permit = permitIndex >= 0 ? activePermits[permitIndex] : undefined;
      if (permit) {
        permit.remaining -= 1;
        if (permit.remaining <= 0) {
          activePermits.splice(permitIndex, 1);
        }
        options.audit.record({
          kind: 'apply',
          action: 'http',
          effect: 'write',
          decision: 'allow',
          method,
          url,
          reason: permit.reason,
          op: permit.op,
          step_id: permit.stepId,
          auth_ref: permit.authRef,
          scope: permit.scope,
        });
        await finishRoute('continue');
        return;
      }
    }
    options.audit.record({
      kind: 'explore',
      action: 'http',
      effect: classification.effect,
      decision: classification.effect === 'write' ? 'deny' : 'allow',
      category: classification.effect === 'write' ? 'denied_by_policy' : undefined,
      method,
      url,
      reason: classification.reason,
      ...(classification.background ? { background: true } : {}),
      ...(classification.pattern ? { pattern: classification.pattern } : {}),
    });
    if (classification.effect === 'write') {
      const hint =
        method === 'POST'
          ? '；如为登录接口，请用 aitest auth set --auth-post <path> 声明'
          : '';
      violations.push({
        type: 'network',
        detail: `${classification.reason}${hint}`,
        method,
        url,
        at: nowIso(),
      });
      await finishRoute('abort', 'blockedbyclient');
      return;
    }

    if (
      ['GET', 'HEAD'].includes(method) ||
      (request.isNavigationRequest() && method === 'POST')
    ) {
      const blockNavigation = async (target: string, reason: string): Promise<void> => {
        if (settler.isSettled()) {
          return;
        }
        if (request.isNavigationRequest()) {
          sessionRef.navigationBlock = { requested: url, location: target, at: nowIso() };
        }
        violations.push({
          type: 'network',
          detail: reason,
          method,
          url: target,
          at: nowIso(),
        });
        options.audit.record({
          kind: 'explore',
          action: 'navigation',
          effect: 'read',
          decision: 'deny',
          category: 'denied_by_policy',
          method,
          url: target,
          reason,
        });
        await finishRoute('fulfill', {
          status: 403,
          contentType: 'text/html; charset=utf-8',
          body: '<!doctype html><title>Blocked</title><p>重定向目标不在允许访问的域名列表内，导航已终止。</p>',
        });
      };

      try {
        let response = await route.fetch({ maxRedirects: 0 });
        const firstResponse = response;
        let currentUrl = url;
        let currentMethod = method;
        let currentPostData = request.postData() ?? undefined;
        let redirected = false;
        for (let hop = 0; hop < 5; hop += 1) {
          const status = response.status();
          const location = response.headers()['location'];
          if (!(status >= 300 && status < 400 && location)) {
            break;
          }
          redirected = true;
          const nextUrl = new URL(location, currentUrl).toString();
          if (!isSameSite(nextUrl, hosts)) {
            await blockNavigation(nextUrl, '重定向目标不在白名单内');
            return;
          }
          if (hop === 4) {
            await blockNavigation(nextUrl, '重定向次数超过上限');
            return;
          }
          const nextMethod =
            status === 303 || ((status === 301 || status === 302) && currentMethod === 'POST')
              ? 'GET'
              : currentMethod;
          currentUrl = nextUrl;
          currentMethod = nextMethod;
          currentPostData = nextMethod === 'GET' ? undefined : currentPostData;
          response = await route.fetch({
            maxRedirects: 0,
            url: currentUrl,
            method: currentMethod,
            postData: currentPostData,
          });
        }
        if (request.isNavigationRequest() && redirected) {
          // 重定向链已逐跳校验；把首跳响应交还浏览器，保留真实最终地址。
          await finishRoute('fulfill', { response: firstResponse });
        } else {
          await finishRoute('fulfill', { response });
        }
        return;
      } catch (error) {
        if (!settler.isSettled()) {
          options.audit.record({
            kind: 'explore',
            action: 'navigation',
            effect: 'metadata',
            decision: 'allow',
            category: 'internal_error',
            method,
            url,
            reason: `导航请求未能完成校验，已跳过处理：${error instanceof Error ? error.message : String(error)}`,
          });
          await finishRoute('abort', 'failed');
        }
        return;
      }
    }
    await finishRoute('continue');
  });

  const pending = new Map<Request, CapturedRequest>();
  context.on('request', (request) => {
    if (!/^https?:/i.test(request.url())) {
      return;
    }
    const record: CapturedRequest = {
      method: request.method(),
      url: request.url(),
      resource_type: request.resourceType(),
      at: nowIso(),
    };
    pending.set(request, record);
    requests.push(record);
    network?.registerRequest(request);
  });
  context.on('response', (response: Response) => {
    const record = pending.get(response.request());
    if (record) {
      record.status = response.status();
    }
    if (network) {
      void network.recordResponse(response).catch(() => undefined);
    }
  });

  await context.addInitScript(
    /* v8 ignore start -- 注入脚本在浏览器页面上下文执行，Node 端覆盖率无法采集 */
    (config: {
      blocked: string[];
      excluded: string[];
      loginSelector: string;
      loginEnabled: boolean;
      authPostPatterns: string[];
      successUrlContains: string;
      loginStateKey: string;
    }) => {
      // 与语义层同一口径：NFKC → 小写 → 删除全部空白（含 NBSP 与全角空格）。
      const normalize = (value: string): string =>
        (value || '').normalize('NFKC').toLowerCase().replace(/[\s\u00a0\u3000]+/g, '');
      const blocked = config.blocked.map(normalize).filter(Boolean);
      const excluded = config.excluded.map(normalize).filter(Boolean);
      const record = (type: string, text: string): void => {
        if (!window.__aitest_guard) {
          window.__aitest_guard = [];
        }
        window.__aitest_guard.push({ type, text, at: new Date().toISOString() });
      };
      const loginActive = (): boolean => {
        if (window.__aitest_login_active === true) {
          return true;
        }
        try {
          return window.sessionStorage.getItem(config.loginStateKey) === '1';
        } catch {
          return false;
        }
      };
      const atSuccessUrl = (): boolean =>
        Boolean(config.successUrlContains) &&
        window.location.href.includes(config.successUrlContains);
      // 只有“登录进行中且尚未到达成功页”的文档才享有登录豁免；
      // 登录结束或进入业务页面后，submit/click 一律回到只读守卫。
      const inLoginFlow = (): boolean =>
        config.loginEnabled && loginActive() && !atSuccessUrl();
      const matchesLoginSelector = (element: Element | null): boolean => {
        if (!element || !config.loginSelector || !loginActive()) {
          return false;
        }
        try {
          return element.matches(config.loginSelector);
        } catch {
          return false;
        }
      };
      const labelOf = (element: Element | null): string => {
        if (!element) {
          return '';
        }
        if (element instanceof HTMLInputElement) {
          return element.value || element.getAttribute('aria-label') || '';
        }
        return (
          (element.textContent || '').trim() ||
          element.getAttribute('aria-label') ||
          element.getAttribute('title') ||
          ''
        );
      };
      const shouldBlock = (text: string): boolean => {
        const normalized = normalize(text);
        if (!normalized) {
          return false;
        }
        return (
          blocked.some((item) => normalized.includes(item)) ||
          excluded.some((item) => normalized.includes(item))
        );
      };
      // 与网络层同一口径：三类 POST 声明只按 pathname 精确/路径段前缀匹配，
      // 宽泛写法（通配、正则、站点根）不命中任何地址。
      const pathDeclarationMatches = (value: string, pattern: string): boolean => {
        const trimmed = pattern.trim();
        if (!trimmed.startsWith('/') || /[\s*?[\]{}()^$|\\#]/u.test(trimmed) || trimmed.includes('//')) {
          return false;
        }
        const declaration = trimmed.replace(/\/+$/, '');
        if (!declaration) {
          return false;
        }
        let pathname = '';
        try {
          pathname = new URL(value, window.location.href).pathname;
        } catch {
          pathname = value;
        }
        const actual = pathname.replace(/\/+$/, '') || '/';
        return actual === declaration || actual.startsWith(`${declaration}/`);
      };
      const formActionUrl = (form: HTMLFormElement | null): string => {
        if (!form) {
          return '';
        }
        const action = form.getAttribute('action') || '';
        try {
          return new URL(action || window.location.href, window.location.href).toString();
        } catch {
          return action;
        }
      };
      // 表单 action 命中项目声明的认证接口时，该提交属于会话建立而非业务写入；
      // 与网络层把 auth_post_patterns 归为 session 的判定保持一致。
      const formActionIsAuthPost = (form: HTMLFormElement | null): boolean => {
        if (!form || config.authPostPatterns.length === 0) {
          return false;
        }
        const absolute = formActionUrl(form);
        if (!absolute) {
          return false;
        }
        let pathname = '';
        try {
          pathname = new URL(absolute).pathname;
        } catch {
          pathname = '';
        }
        return config.authPostPatterns.some(
          (pattern) =>
            pathDeclarationMatches(absolute, pattern) ||
            (pathname.length > 0 && pathDeclarationMatches(pathname, pattern)),
        );
      };
      const insideMarkedLoginForm = (
        element: Element | null,
        form: HTMLFormElement | null,
      ): boolean => {
        const marked = window.__aitest_login_form;
        if (!marked) {
          return false;
        }
        if (form && form === marked) {
          return true;
        }
        return Boolean(element && marked.contains(element));
      };
      const isLoginFlowAction = (element: Element | null, form: HTMLFormElement | null): boolean => {
        if (!inLoginFlow()) {
          return false;
        }
        return (
          matchesLoginSelector(element) ||
          insideMarkedLoginForm(element, form) ||
          formActionIsAuthPost(form)
        );
      };

      document.addEventListener(
        'click',
        (event) => {
          const target = event.target;
          if (!(target instanceof Element)) {
            return;
          }
          const actionable = target.closest(
            'a,button,[role="button"],input[type="submit"],input[type="button"]',
          );
          if (!actionable) {
            return;
          }
          const form =
            actionable instanceof HTMLButtonElement ||
            actionable instanceof HTMLInputElement
              ? actionable.form
              : actionable.closest('form');
          if (matchesLoginSelector(actionable) && form) {
            window.__aitest_login_form = form;
          }
          if (isLoginFlowAction(actionable, form)) {
            return;
          }
          const text = labelOf(actionable);
          if (shouldBlock(text)) {
            event.preventDefault();
            event.stopImmediatePropagation();
            record('ui', text);
          }
        },
        true,
      );
      document.addEventListener(
        'submit',
        (event) => {
          const submitEvent = event as SubmitEvent;
          const form = event.target instanceof HTMLFormElement ? event.target : null;
          const submitter =
            submitEvent.submitter ??
            (form
              ? form.querySelector('button[type="submit"],input[type="submit"],button')
              : null);
          if (isLoginFlowAction(submitter, form)) {
            return;
          }
          const text = labelOf(submitter);
          if (shouldBlock(text)) {
            event.preventDefault();
            event.stopImmediatePropagation();
            record('ui', text);
          }
        },
        true,
      );
    },
    /* v8 ignore stop */
    {
      blocked: project.data.policy.blocked_action_texts,
      excluded: project.data.policy.exclude_link_texts,
      loginSelector: project.data.auth.enabled ? project.data.auth.selectors.submit : '',
      loginEnabled: project.data.auth.enabled,
      authPostPatterns: project.data.policy.auth_post_patterns,
      successUrlContains: project.data.auth.success_url_contains ?? '',
      loginStateKey: LOGIN_STATE_KEY,
    },
  );

  const consoleFile = options.runDir ? path.join(options.runDir, 'console.jsonl') : undefined;
  if (consoleFile && options.runDir) {
    ensureDir(options.runDir);
    // 无错误时保留空文件，避免把未采集误判为无错误。
    fs.writeFileSync(consoleFile, '');
  }
  const recordConsole = (text: string, url?: string): void => {
    if (consoleErrors.length >= 200) {
      return;
    }
    const entry: ConsoleEntry = {
      level: 'error',
      text: previewSafe(text, 2000),
      ...(url ? { url: redactUrl(url) } : {}),
      at: nowIso(),
    };
    consoleErrors.push(entry);
    if (consoleFile) {
      appendJsonLine(consoleFile, entry);
    }
  };
  page.on('console', (message) => {
    if (message.type() === 'error') {
      recordConsole(message.text(), message.location()?.url);
    }
  });
  page.on('pageerror', (error) => {
    recordConsole(error.message, page.url());
  });

  const capture = async (
    targetProject: LoadedProject,
    name: string,
    screenshotOptions: ScreenshotOptions = {},
  ): Promise<ScreenshotOutcome | undefined> => {
    if (!options.evidenceDir) {
      return undefined;
    }
    ensureDir(options.evidenceDir);
    const fileName = `${safeSegment(name)}.png`;
    const file = path.join(options.evidenceDir, fileName);
    const mode = screenshotOptions.mode ?? 'full';
    const evidence: EvidenceRef = {
      kind: 'screenshot',
      path: relativePosix(targetProject.dir, file),
      captured_at: nowIso(),
    };
    if (mode === 'element') {
      const selector = screenshotOptions.selector ?? '';
      const locator = page.locator(selector).first();
      await locator.waitFor({ state: 'visible', timeout: 5000 });
      await locator.scrollIntoViewIfNeeded().catch(() => undefined);
      // animations: disabled 让淡入动画直接落到终态，避免抓到半透明中间帧。
      await locator.screenshot({ path: file, animations: 'disabled' });
      const box = await locator.boundingBox();
      return {
        evidence,
        mode,
        selector,
        ...(box
          ? {
              bounding_box: {
                x: box.x,
                y: box.y,
                width: box.width,
                height: box.height,
              },
            }
          : {}),
      };
    }
    await page.screenshot({
      path: file,
      animations: 'disabled',
      ...(mode === 'full' ? { fullPage: true } : {}),
    });
    return { evidence, mode };
  };

  const screenshot = async (
    targetProject: LoadedProject,
    name: string,
  ): Promise<EvidenceRef | undefined> => (await capture(targetProject, name))?.evidence;

  const guardViolations = async (): Promise<GuardViolation[]> => {
    const uiEvents = await page.evaluate(() => window.__aitest_guard ?? []);
    if (uiEvents.length === 0) {
      return [];
    }
    await page.evaluate(() => {
      window.__aitest_guard = [];
    });
    return uiEvents.map((event) => ({
      type: 'ui' as const,
      detail: '页面动作被只读守卫拦截',
      text: event.text,
      at: event.at,
    }));
  };

  const saveStorageState = async (): Promise<string | undefined> => {
    if (!project.data.auth.enabled) {
      return undefined;
    }
    ensureDir(path.dirname(statePath));
    await context.storageState({ path: statePath });
    if (process.platform !== 'win32') {
      fs.chmodSync(path.dirname(statePath), 0o700);
      fs.chmodSync(statePath, 0o600);
    }
    options.audit.record({
      kind: 'auth',
      action: 'storageState.save',
      effect: 'session',
      decision: 'allow',
      detail: statePath,
    });
    return statePath;
  };

  const session: BrowserSession = {
    browser,
    context,
    page,
    requests,
    violations,
    channel,
    audit: options.audit,
    ...(network ? { network } : {}),
    consoleErrors,
    evidenceDir: options.evidenceDir,
    get navigationBlock() {
      return sessionRef.navigationBlock;
    },
    screenshot,
    screenshotWithOptions: capture,
    guardViolations,
    saveStorageState,
    grantWrite: (permit: WritePermit) => {
      const active: ActivePermit = { ...permit, remaining: 1 };
      activePermits.push(active);
      return () => {
        const index = activePermits.indexOf(active);
        if (index >= 0) {
          activePermits.splice(index, 1);
        }
      };
    },
    revokeWrites: () => {
      activePermits.length = 0;
    },
    close: async () => {
      await context.close().catch(() => undefined);
      await browser.close().catch(() => undefined);
    },
  };
  return session;
}

export function assertNavigationAllowed(
  session: BrowserSession,
  project: LoadedProject,
  url: string,
): void {
  const block = session.navigationBlock;
  if (block) {
    throw blockedEnvironmentError(
      'navigation_blocked',
      `导航被拦截：重定向目标不在白名单内（${redactUrl(block.location)}）`,
      '把需要的域名显式加入 project.yaml 的 environments[].allowed_hosts 后重试；默认策略不会自动放宽。',
    );
  }
  if (!isSameSite(url, allowedHosts(project))) {
    session.violations.push({
      type: 'network',
      detail: '最终地址不在白名单内，已拦截',
      url,
      at: nowIso(),
    });
    session.audit.record({
      kind: 'explore',
      action: 'navigation',
      effect: 'read',
      decision: 'deny',
      category: 'denied_by_policy',
      url,
      reason: '最终地址不在白名单内',
    });
    throw blockedEnvironmentError(
      'navigation_blocked',
      `导航最终地址不在白名单内：${redactUrl(url)}`,
      '把需要的域名显式加入 project.yaml 的 environments[].allowed_hosts 后重试。',
    );
  }
}

async function setLoginFlowState(page: Page, active: boolean): Promise<void> {
  /* v8 ignore start -- 回调在浏览器页面上下文执行，Node 端覆盖率无法采集 */
  await page
    .evaluate(
      (input: { active: boolean; key: string }) => {
        window.__aitest_login_active = input.active;
        window.__aitest_login_form = null;
        try {
          if (input.active) {
            window.sessionStorage.setItem(input.key, '1');
          } else {
            window.sessionStorage.removeItem(input.key);
          }
        } catch {
          // 存储被禁用时仅依赖当前文档的 window 标志。
        }
      },
      { active, key: LOGIN_STATE_KEY },
    )
    .catch(() => undefined);
  /* v8 ignore stop */
}

/**
 * 登录页上的常见拒绝提示（英文/中文），只用于把“账号口令被拒绝”与“登录能力不可用”区分开。
 * 不绑定框架类名，只读提示元素与可见文本。
 */
const CREDENTIAL_REJECTION_PATTERN =
  /(?:invalid|incorrect|wrong)\s+(?:user\s*name|username|password|credentials)|invalid credentials|authentication failed|login failed|bad credentials|用户名或密码|账号或密码|密码错误|用户不存在|登录失败|认证失败/i;

export async function detectCredentialRejection(page: Page): Promise<string | undefined> {
  if (typeof page.locator !== 'function') {
    return undefined;
  }
  for (const selector of ['[role="alert"]', '[aria-live="assertive"]', '[aria-live="polite"]']) {
    const locator = page.locator(selector);
    const count = await locator.count().catch(() => 0);
    for (let index = 0; index < Math.min(count, 5); index += 1) {
      const item = locator.nth(index);
      if (!(await item.isVisible().catch(() => false))) {
        continue;
      }
      const text = (await item.innerText().catch(() => '')).trim();
      if (text && CREDENTIAL_REJECTION_PATTERN.test(text)) {
        return text.slice(0, 200);
      }
    }
  }
  const bodyText = await page
    .locator('body')
    .innerText()
    .catch(() => '');
  for (const line of bodyText.split('\n')) {
    const trimmed = line.trim();
    if (trimmed && trimmed.length <= 200 && CREDENTIAL_REJECTION_PATTERN.test(trimmed)) {
      return trimmed;
    }
  }
  return undefined;
}

export async function performLogin(
  session: BrowserSession,
  project: LoadedProject,
  audit: AuditLog,
  env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  const auth = project.data.auth;
  if (!auth.enabled) {
    return;
  }
  if (!auth.username_ref || !auth.password_ref) {
    throw blockedEnvironmentError(
      'credentials_missing',
      '登录已启用，但缺少账号或口令引用',
      '执行 aitest auth set --username-ref env:变量名 --password-ref env:变量名（只保存引用，不保存明文）',
    );
  }
  const username = resolveSecretRef(auth.username_ref, { env, baseDir: project.dir });
  const password = resolveSecretRef(auth.password_ref, { env, baseDir: project.dir });
  const environment = requireEnvironment(project);
  const loginUrl = new URL(auth.login_path, environment.base_url).toString();
  if (!isSameSite(loginUrl, allowedHosts(project))) {
    throw blockedEnvironmentError(
      'host_not_allowed',
      `登录地址不在白名单内：${loginUrl}`,
      '把登录域名显式加入 project.yaml 的 environments[].allowed_hosts；默认策略不会自动放宽。',
    );
  }
  const page = session.page;

  audit.record({
    kind: 'login',
    action: 'login.start',
    effect: 'session',
    decision: 'allow',
    url: loginUrl,
    detail: `账号引用 ${auth.username_ref}（明文不写日志）`,
  });

  try {
    try {
      await page.goto(loginUrl, { waitUntil: 'domcontentloaded' });
    } catch (error) {
      throw blockedEnvironmentError(
        'login_unavailable',
        `登录页无法打开：${(error as Error).message.split('\n')[0]}`,
        '确认登录地址可访问，并检查站点可用性与网络策略。',
      );
    }
    assertNavigationAllowed(session, project, page.url());
    await setLoginFlowState(page, true);
    try {
      await page.fill(auth.selectors.username, username);
      await page.fill(auth.selectors.password, password);
    } catch (error) {
      throw blockedEnvironmentError(
        'login_unavailable',
        `登录表单不可填写：${(error as Error).message.split('\n')[0]}`,
        '若已保存的登录态让站点直接进入系统，请执行 aitest login --relogin 使用全新会话；否则核对登录选择器与登录路径。',
      );
    }
    try {
      await page.click(auth.selectors.submit);
    } catch (error) {
      throw blockedEnvironmentError(
        'login_unavailable',
        `登录提交失败：${(error as Error).message}`,
        '如登录使用 SSO POST，请用 aitest auth set --auth-post <path> 声明登录接口，并确认登录域名在 allowed_hosts 内。',
      );
    }
    await page.waitForLoadState('domcontentloaded', { timeout: 5000 }).catch(() => undefined);
    const blockedPost = session.violations.find(
      (violation) =>
        violation.type === 'network' &&
        violation.method === 'POST' &&
        violation.detail.includes('auth-post'),
    );
    if (blockedPost) {
      throw blockedEnvironmentError(
        'login_unavailable',
        '登录提交的 POST 被只读策略拦截',
        '用 aitest auth set --auth-post <path> 声明登录接口；声明之外的写 POST 仍会被拒绝。',
      );
    }
    assertNavigationAllowed(session, project, page.url());
    try {
      await page.waitForURL(
        (url) =>
          auth.success_url_contains
            ? url.href.includes(auth.success_url_contains)
            : url.href !== loginUrl,
        { timeout: 20_000 },
      );
    } catch {
      assertNavigationAllowed(session, project, page.url());
      const rejected = await detectCredentialRejection(page);
      if (rejected) {
        throw blockedEnvironmentError(
          'credentials_invalid',
          `登录被拒绝：${rejected}（当前地址：${page.url()}）`,
          '核对账号引用与授权状态；账号锁定前先确认凭据来源，不要在项目文件中写明文。',
        );
      }
      throw blockedEnvironmentError(
        'login_unavailable',
        `登录未成功：无法确认登录状态（当前地址：${page.url()}）`,
        '检查站点可用性、登录选择器、账号引用与成功判定 success_url_contains；账号密码错误时不要在项目文件中写明文。',
      );
    }
    assertNavigationAllowed(session, project, page.url());
    const uiViolations = await session.guardViolations();
    if (uiViolations.length > 0) {
      throw blockedEnvironmentError(
        'login_unavailable',
        `登录过程被只读守卫拦截：${uiViolations.map((item) => item.text).join(', ')}`,
        '如果登录按钮文案在 blocked_action_texts 中，请调整项目策略或登录选择器',
      );
    }
    await session.saveStorageState();
    audit.record({
      kind: 'login',
      action: 'login.success',
      effect: 'session',
      decision: 'allow',
      url: page.url(),
    });
  } finally {
    await setLoginFlowState(page, false);
  }
}

/**
 * 登录页地址模式：`/sso/login`、`/login`、`/signin` 等，含带查询串的跳转地址。
 * SSO 会先跳转到带 SAMLRequest 的登录地址，仅按配置的 login_path 比较识别不了。
 * 只按完整路径段匹配，避免把 `/report/login-help` 之类业务页误判为登录页。
 */
const LOGIN_URL_PATTERN = /(^|\/)(login|sign-?in)(\/|$)/i;

/** 路径段序列匹配：`/en/login` 命中 `/login`，`/report/login-help` 不命中。 */
function pathContainsSegments(targetPath: string, loginPath: string): boolean {
  const target = targetPath.split('/').filter((segment) => segment.length > 0);
  const login = loginPath.split('/').filter((segment) => segment.length > 0);
  for (let start = 0; login.length > 0 && start + login.length <= target.length; start += 1) {
    if (login.every((segment, offset) => target[start + offset] === segment)) {
      return true;
    }
  }
  return false;
}

export function isLoginPageUrl(project: LoadedProject, url: string): boolean {
  const environment = project.data.environments[0];
  if (!environment?.base_url) {
    return false;
  }
  try {
    const login = new URL(project.data.auth.login_path, environment.base_url);
    const target = new URL(url);
    const success = project.data.auth.success_url_contains;
    if (success && target.href.includes(success)) {
      return false;
    }
    const normalize = (value: string): string => value.replace(/\/+$/, '') || '/';
    const loginPath = normalize(login.pathname);
    const targetPath = normalize(target.pathname);
    if (loginPath !== '/' && pathContainsSegments(targetPath, loginPath)) {
      return true;
    }
    // login_path 为根路径时，站点通常跳转到 SSO 登录地址；按路径模式识别，避免把业务页当登录页。
    return LOGIN_URL_PATTERN.test(target.pathname);
  } catch {
    return false;
  }
}

/**
 * 综合判断当前落地页是否仍是登录页：除 URL 模式外，还检查可见口令框。
 * 会话过期时站点可能把业务地址重定向到登录表单，但地址不一定保留 login 字样。
 */
export async function isLoginLandingPage(project: LoadedProject, page: Page): Promise<boolean> {
  const url = page.url();
  if (isLoginPageUrl(project, url)) {
    return true;
  }
  const environment = project.data.environments[0];
  if (!environment?.base_url) {
    return false;
  }
  const success = project.data.auth.success_url_contains;
  if (success && url.includes(success)) {
    return false;
  }
  const passwords = page.locator('input[type="password"]');
  const count = await passwords.count().catch(() => 0);
  for (let index = 0; index < Math.min(count, 5); index += 1) {
    if (await passwords.nth(index).isVisible().catch(() => false)) {
      return true;
    }
  }
  return false;
}

export function loginStatePath(project: LoadedProject): string | undefined {
  const environment = project.data.environments[0];
  if (!environment?.base_url) {
    return undefined;
  }
  try {
    return storageStatePath(project, new URL(environment.base_url).hostname);
  } catch {
    return undefined;
  }
}