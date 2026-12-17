import path from 'node:path';

import { AuditLog, createRunDirectory } from './audit.js';
import {
  isLoginLandingPage,
  isLoginPageUrl,
  openSession,
  performLogin,
  storageStatePath,
} from './browser.js';
import { PlaywrightExploreDriver } from './exploreDriver.js';
import type { ExploreDriver, MenuItem, PageSnapshot } from './exploreDriver.js';
import { AitestError, errorMessage } from './errors.js';
import {
  exists,
  isoMonth,
  nowIso,
  relativePosix,
  shortHash,
  slugify,
  timestampId,
} from './fsx.js';
import { KnowledgeStore } from './kb.js';
import { loadNavigationRecipe, runNavigationRecipe } from './navigationRecipe.js';
import { redactUrl } from './redact.js';
import {
  checkLink,
  effectiveDeclarations,
  isBlockedActionText,
  normalizeUrlKey,
  urlPathKey,
} from './policy.js';
import { allowedHosts, requireEnvironment, saveProject } from './project.js';
import { writeRunArtifacts } from './report.js';
import { computeResourceHash, versionMeta } from './runMeta.js';
import { evaluateStateRule } from './stateRule.js';
import type {
  Blocker,
  CapturedRequest,
  EvidenceRef,
  GuardViolation,
  LoadedProject,
  PolicySpec,
  ReadinessSpec,
  RunResult,
  RunStateInfo,
  RunStatus,
  StateRule,
  StepResult,
} from '../types.js';

export interface ExploreSettings {
  baseUrl: string;
  allowedHosts: string[];
  policy: PolicySpec;
  menuSelector: string;
  menuSelectors?: string[];
  /** 通用按钮父项的悬停探测上限；模块同名前缀与结构选择器父项不受此限。 */
  hoverProbeLimit?: number;
  readiness: ReadinessSpec;
  startUrl?: string;
  maxPages: number;
  depth: number;
  budgetMs: number;
  screenshots: boolean;
  allowContentButtons: boolean;
  modules: string[];
  environmentId: string;
  stateRule?: StateRule;
  now: () => number;
}

export interface ExploreQueueItem {
  kind: 'url' | 'click';
  url?: string;
  text?: string;
  index?: number;
  depth: number;
  tag: string;
  from?: string;
  /** 菜单项稳定键（文案 + 结构路径哈希），用于重渲染后重新定位。 */
  menuKey?: string;
  /** 子菜单项需要先悬停父项才能出现，点击前按此恢复展开状态。 */
  via?: {
    text?: string;
    index?: number;
    key?: string;
    /** 更上层的父项文案，从顶层向下排列；用于多级菜单的归属判断。 */
    chain?: string[];
  };
}

export interface ExploreCollection {
  pages: NonNullable<RunResult['explore']>['pages'];
  gaps: NonNullable<RunResult['explore']>['gaps'];
  steps: StepResult[];
  blockers: Blocker[];
  created: number;
  updated: number;
  violations: GuardViolation[];
  state?: RunStateInfo;
  hashParts?: unknown[];
  skippedWriteButtons: string[];
  /** 命中 `--module` 指定模块的页面地址（按页面去重）。 */
  modulePages: string[];
}

function buildSettings(project: LoadedProject, options: ExploreProjectOptions): ExploreSettings {
  const environment = requireEnvironment(project);
  const modules = options.modules;
  const baseDepth =
    options.depth ?? project.data.explore.depth ?? 1;
  const depth = modules.length > 0 ? Math.max(2, baseDepth) : baseDepth;
  return {
    baseUrl: environment.base_url,
    allowedHosts: allowedHosts(project),
    policy: project.data.policy,
    menuSelector: project.data.explore.menu_selector,
    menuSelectors: project.data.explore.menu_selectors,
    hoverProbeLimit: project.data.explore.hover_probe_limit,
    readiness: project.data.explore.readiness,
    startUrl: undefined,
    maxPages: Math.max(1, options.maxPages ?? project.data.explore.max_pages),
    depth,
    budgetMs: Math.max(1000, options.budgetMs ?? project.data.explore.budget_ms),
    screenshots: options.screenshots ?? project.data.explore.screenshots,
    allowContentButtons: project.data.explore.allow_content_buttons,
    modules,
    environmentId: environment.id,
    stateRule: project.data.explore.state_rule,
    now: () => Date.now(),
  };
}

function normalizeKey(url: string): string {
  return normalizeUrlKey(url);
}

function filterLinks(
  links: Array<{ text: string; href: string }>,
  settings: ExploreSettings,
): ExploreQueueItem[] {
  const results: ExploreQueueItem[] = [];
  const seen = new Set<string>();
  for (const link of links) {
    const safety = checkLink({
      href: link.href,
      baseUrl: settings.baseUrl,
      allowedHosts: settings.allowedHosts,
      text: link.text,
      policy: settings.policy,
    });
    if (!safety.allowed || !safety.url) {
      continue;
    }
    const key = normalizeKey(safety.url);
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    results.push({ kind: 'url', url: safety.url, depth: 1, tag: link.text.slice(0, 60) });
  }
  return results;
}

const MAX_CONSECUTIVE_CLICK_FAILURES = 3;

/** 悬停探测的父项上限与单次等待：折叠菜单只需短暂悬停即可展开，避免逐项等满默认超时。 */
const HOVER_PROBE_LIMIT = 8;
const HOVER_PROBE_WAIT_MS = 600;

const FAILURE_REASON_LABELS: Record<string, string> = {
  not_found: '未找到',
  not_ready: '未就绪',
  no_change: '无变化',
  timeout: '超时',
  blocked: '被拦截',
  not_visible: '不可见',
  not_hovered: '未悬停父项',
  not_expanded: '未展开子菜单',
  disabled: '已禁用',
  covered: '被遮挡',
  zero_size: '无尺寸',
};

/** 从驱动错误里取出稳定的原因分类，供缺口标题与详情使用。 */
export function failureReason(error: unknown): string | undefined {
  if (error instanceof AitestError && error.details) {
    const reason = error.details.reason;
    return typeof reason === 'string' ? reason : undefined;
  }
  return undefined;
}

function reasonLabel(reason: string | undefined): string | undefined {
  return reason ? FAILURE_REASON_LABELS[reason] : undefined;
}

/**
 * 统一菜单项来源：快照优先返回带稳定键的 menuItems；旧格式只有 menuLinks/menuButtons 时
 * 退化为等价条目（无稳定键，不参与悬停探测）。
 */
/**
 * 悬停子项只在父项仍存在时才值得重新悬停：
 * 浮层关闭会让子项不在快照里，但父项还在；父项消失（例如跨状态重建）才需要丢弃。
 */
export function isHoverParentPresent(
  via: NonNullable<ExploreQueueItem['via']>,
  snapshot: PageSnapshot,
): boolean {
  if (via.key && snapshot.menuItems.some((entry) => entry.key === via.key)) {
    return true;
  }
  const text = (via.text ?? '').trim();
  return text.length > 0 && snapshot.menuItems.some((entry) => entry.text.trim() === text);
}

function menuItemsOf(snapshot: PageSnapshot, includePortal = false): MenuItem[] {
  const fallback: MenuItem[] = [
    ...snapshot.menuLinks.map((link) => ({
      text: link.text,
      kind: 'link' as const,
      href: link.href,
      index: 0,
      key: '',
      disabled: false,
      in_nav: true,
    })),
    ...snapshot.menuButtons.map((button) => ({
      text: button.text,
      kind: 'button' as const,
      index: button.index,
      key: button.key ?? '',
      disabled: false,
      in_nav: true,
    })),
  ];
  const items = snapshot.menuItems.length > 0 ? snapshot.menuItems : fallback;
  // portal/overlay 项只在悬停发现阶段使用，避免浮层与常驻操作条混入普通跳转/点击队列；
  // 它们仍然保留在快照的链接、按钮与写入口统计中。
  return includePortal
    ? items
    : items.filter((item) => !item.portal && !item.overlay);
}

/** 点击候选的去重键：同一页面 + 稳定键（无稳定键时用序号与文案）。 */
function clickCandidateKey(
  from: string,
  key: string | undefined,
  index: number | undefined,
  text: string,
): string {
  return `click:${normalizeKey(from)}:${key ?? `${index}:${text}`}`;
}

/** 到达路径上的父项文案列表：多级菜单按层级展开，从顶层向下排列。 */
export function viaChainOf(via: ExploreQueueItem['via'] | undefined): string[] {
  if (!via) {
    return [];
  }
  return [...(via.chain ?? []), via.text ?? ''].filter((part) => part.length > 0);
}

/** 到达路径上的父项文案：多级菜单按层级拼接，供页面归属判断使用。 */
export function viaPathText(via: ExploreQueueItem['via'] | undefined): string {
  return viaChainOf(via).join(' ');
}

/**
 * 模块命中面：页面标题、地址、入口文案、到达路径上的父项文案、面包屑与一级小标题。
 * 父项与面包屑只描述“这一页从哪来/在哪个模块下”，仍不并入全局导航全文，
 * 避免同名菜单把任意页面算作模块页。
 */
function moduleMatchText(snapshot: PageSnapshot, item: ExploreQueueItem): string {
  return [
    snapshot.title,
    snapshot.url,
    item.tag,
    item.text ?? '',
    viaPathText(item.via),
    ...snapshot.breadcrumbs,
    ...snapshot.headings,
  ]
    .filter((text) => text.length > 0)
    .join(' ');
}

function matchesModule(modules: string[], text: string): boolean {
  if (modules.length === 0) {
    return false;
  }
  const lowered = text.toLowerCase();
  return modules.some((module) => lowered.includes(module.toLowerCase()));
}

function dedupeRequests(requests: CapturedRequest[]): Array<{ method: string; url: string; status?: number }> {
  const seen = new Set<string>();
  const results: Array<{ method: string; url: string; status?: number }> = [];
  for (const request of requests) {
    const key = `${request.method} ${normalizeUrlKey(request.url)}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    results.push({ method: request.method, url: redactUrl(request.url), status: request.status });
    if (results.length >= 40) {
      break;
    }
  }
  return results;
}

interface RecordPageInput {
  item: ExploreQueueItem;
  snapshot: PageSnapshot;
  status: number | null;
  requests: CapturedRequest[];
  startedAt: number;
}

interface RecordPageOutput {
  step: StepResult;
  page: NonNullable<RunResult['explore']>['pages'][number];
  created: boolean;
  state: RunStateInfo;
}

export class ExploreCollector {
  private readonly driver: ExploreDriver;
  private readonly kb: KnowledgeStore;
  private readonly audit: AuditLog;
  private readonly settings: ExploreSettings;
  private readonly collection: ExploreCollection = {
    pages: [],
    gaps: [],
    steps: [],
    blockers: [],
    created: 0,
    updated: 0,
    violations: [],
    state: { value: 'unknown', source: 'unknown' },
    hashParts: [],
    skippedWriteButtons: [],
    modulePages: [],
  };
  private readonly gapKeys = new Set<string>();
  private consecutiveClickFailures = 0;
  /** 最近一次可判定的页面状态；用于识别跨状态切换并重置旧候选。 */
  private lastKnownState?: string;

  constructor(
    driver: ExploreDriver,
    kb: KnowledgeStore,
    audit: AuditLog,
    settings: ExploreSettings,
  ) {
    this.driver = driver;
    this.kb = kb;
    this.audit = audit;
    this.settings = settings;
  }

  result(): ExploreCollection {
    return this.collection;
  }

  private addGap(
    keySeed: string,
    title: string,
    summary: string,
    details: Record<string, unknown>,
    blocking: boolean,
    pageUrl: string,
  ): void {
    const key = `${keySeed}|${title}`;
    if (this.gapKeys.has(key)) {
      return;
    }
    this.gapKeys.add(key);
    const entry = this.kb.upsert({
      id: `gap-${shortHash(key)}`,
      type: 'gap',
      title,
      summary,
      details,
      status: 'inferred',
      confidence: 'medium',
      sources: [{ kind: 'runtime', locator: pageUrl, captured_at: nowIso() }],
      tags: ['gap'],
      version_ref: this.settings.environmentId,
    });
    this.collection.gaps.push({ id: entry.entry.id, title, blocking });
    if (blocking) {
      this.collection.blockers.push({
        code: 'explore_gap',
        message: `${title}：${summary}`,
        hint: typeof details.hint === 'string' ? details.hint : undefined,
      });
    }
  }

  private async recordPage(input: RecordPageInput): Promise<RecordPageOutput> {
    const { item, snapshot, status, requests } = input;
    const id = `page-${shortHash(normalizeKey(snapshot.url || item.url || ''))}`;
    const title = snapshot.title || urlPathKey(snapshot.url) || item.url || item.text || 'page';
    const route = urlPathKey(snapshot.url);
    const writeButtons = snapshot.buttons.filter((button) =>
      isBlockedActionText(button.text, this.settings.policy),
    );
    for (const button of writeButtons) {
      if (this.collection.skippedWriteButtons.length < 50 &&
          !this.collection.skippedWriteButtons.includes(button.text)) {
        this.collection.skippedWriteButtons.push(button.text);
      }
    }
    const postForms = snapshot.forms.filter((form) => form.method !== 'GET');
    const tags = [item.tag];
    if (item.depth === 0) {
      tags.push('home');
    }
    const summaryParts = snapshot.headings.slice(0, 3).join(' / ');
    const summary = `${route}${summaryParts ? `：${summaryParts}` : ''}${
      writeButtons.length > 0 ? `（页面含 ${writeButtons.length} 个写操作入口，未点击）` : ''
    }`;
    const details: Record<string, unknown> = {
      url: snapshot.url,
      route,
      title,
      headings: snapshot.headings,
      text: snapshot.text,
      buttons: snapshot.buttons.slice(0, 40),
      write_buttons: writeButtons.map((button) => button.text),
      forms: snapshot.forms,
      tables: snapshot.tables,
      links: snapshot.pageLinks.slice(0, 40),
      requests: dedupeRequests(requests),
      depth: item.depth,
      discovered_from: item.from,
      http_status: status,
    };

    const stateText = this.settings.stateRule?.selector
      ? await this.driver.readText(this.settings.stateRule.selector).catch(() => '')
      : snapshot.text;
    const stateInfo = evaluateStateRule(this.settings.stateRule, {
      url: snapshot.url,
      text: stateText,
    });
    if (
      stateInfo.value !== 'unknown' &&
      (!this.collection.state || this.collection.state.value === 'unknown')
    ) {
      this.collection.state = stateInfo;
    }
    this.collection.hashParts?.push({
      url: snapshot.url,
      title,
      headings: snapshot.headings,
      tables: snapshot.tables,
      requests: dedupeRequests(requests),
    });

    let evidence: EvidenceRef | undefined;
    if (this.settings.screenshots) {
      const name = `${String(this.collection.pages.length + 1).padStart(3, '0')}-${slugify(title)}`;
      evidence = await this.driver.screenshot(name).catch(() => undefined);
    }

    const upsert = this.kb.upsert({
      id,
      type: 'page',
      title,
      summary,
      details,
      status: 'inferred',
      confidence: 'medium',
      sources: [
        {
          kind: 'runtime',
          locator: snapshot.url,
          captured_at: nowIso(),
        },
      ],
      evidence: evidence ? [evidence] : [],
      tags,
      version_ref: this.settings.environmentId,
    });
    this.collection.created += upsert.created ? 1 : 0;
    this.collection.updated += upsert.created ? 0 : 1;

    for (const table of snapshot.tables) {
      if (table.headers.length === 0) {
        continue;
      }
      this.kb.upsert({
        id: `entity-${shortHash(`${normalizeKey(snapshot.url)}|${table.headers.join(',')}`)}`,
        type: 'entity',
        title: `${title} - 列表字段`,
        summary: `字段：${table.headers.join(', ')}（${table.rowCount} 行）`,
        details: { page_id: id, headers: table.headers, row_count: table.rowCount },
        status: 'inferred',
        confidence: 'medium',
        sources: [{ kind: 'runtime', locator: snapshot.url, captured_at: nowIso() }],
        evidence: evidence ? [evidence] : [],
        relations: [id],
        tags: tags.length > 0 ? [tags[0] as string] : [],
        version_ref: this.settings.environmentId,
      });
    }

    if (writeButtons.length > 0) {
      this.addGap(
        id,
        `页面存在写操作入口：${title}`,
        `发现 ${writeButtons.length} 个疑似写操作按钮（${writeButtons
          .map((button) => button.text)
          .slice(0, 6)
          .join(', ')}）。默认只读，未点击。`,
        {
          page_id: id,
          page_url: snapshot.url,
          buttons: writeButtons.map((button) => button.text),
          hint: '确认这些入口是否需要在后续阶段纳入测试范围；当前阶段不执行写操作。',
        },
        false,
        snapshot.url,
      );
    }
    if (postForms.length > 0) {
      this.addGap(
        id,
        `页面存在表单提交入口：${title}`,
        `发现 ${postForms.length} 个提交型表单（${postForms
          .map((form) => `${form.method} ${form.action}`)
          .join(', ')}）。默认只读，未提交。`,
        {
          page_id: id,
          page_url: snapshot.url,
          forms: postForms,
          hint: '表单提交属于写操作，需在写能力阶段单独授权。',
        },
        false,
        snapshot.url,
      );
    }
    if (status !== null && status >= 400) {
      const blocking = status === 401 || status === 403;
      this.addGap(
        id,
        `页面返回异常状态 ${status}：${title}`,
        blocking
          ? '页面需要登录或权限不足，后续页面无法探索。'
          : '页面返回异常状态，内容可能不完整。',
        {
          page_id: id,
          page_url: snapshot.url,
          status,
          hint: blocking ? '配置登录凭据后执行 aitest login，再重新探索。' : '检查页面路由与服务状态。',
        },
        blocking,
        snapshot.url,
      );
    }

    const step: StepResult = {
      index: this.collection.steps.length + 1,
      id: `page-${this.collection.pages.length + 1}`,
      action: 'explore_page',
      status: status !== null && status >= 400 ? 'failed' : 'passed',
      started_at: new Date(input.startedAt).toISOString(),
      duration_ms: this.settings.now() - input.startedAt,
      target: snapshot.url,
      assertions: [
        {
          kind: 'httpStatus',
          expected: '小于 400',
          actual: status === null ? '未知' : String(status),
          passed: status === null || status < 400,
        },
      ],
      readback: { url: snapshot.url, title, http_status: status },
      evidence: evidence ? [evidence] : [],
    };
    if (step.status === 'failed') {
      step.error = {
        code: 'HTTP_STATUS',
        message: `页面返回状态 ${status}`,
        hint: '检查登录状态、权限与页面路由。',
      };
    }

    this.audit.record({
      kind: 'explore',
      action: 'page.visit',
      effect: 'read',
      decision: 'allow',
      url: snapshot.url,
      status: status ?? undefined,
    });

    const page = {
      id,
      title,
      url: snapshot.url,
      knowledge_id: upsert.entry.id,
      depth: item.depth,
      tags,
    };
    this.collection.pages.push(page);
    this.collection.steps.push(step);
    return { step, page, created: upsert.created, state: stateInfo };
  }

  private enqueue(
    links: Array<{ text: string; href: string }>,
    depth: number,
    tag: string,
    from: string,
    via?: ExploreQueueItem['via'],
  ): void {
    const candidates = filterLinks(links, this.settings)
      .filter((candidate) => {
        const key = normalizeKey(candidate.url ?? '');
        return !this.queued.has(key) && !this.visited.has(key);
      })
      .slice(0, 30);
    for (const candidate of candidates) {
      this.queue.push({ ...candidate, depth, tag, from, via });
      this.queued.add(normalizeKey(candidate.url ?? ''));
    }
  }

  private enqueueButtons(
    buttons: Array<{ text: string; index: number; key?: string }>,
    depth: number,
    tag: string,
    from: string,
    via?: ExploreQueueItem['via'],
  ): void {
    for (const button of buttons) {
      if (isBlockedActionText(button.text, this.settings.policy)) {
        continue;
      }
      const key = clickCandidateKey(from, button.key, button.index, button.text);
      if (this.queued.has(key) || this.visited.has(key)) {
        continue;
      }
      this.queue.push({
        kind: 'click',
        text: button.text,
        index: button.index,
        menuKey: button.key,
        depth,
        tag,
        from,
        via,
      });
      this.queued.add(key);
    }
  }

  /** 把一组菜单项按链接/按钮分别入队，写操作文案不入队。 */
  private enqueueMenuItems(
    items: MenuItem[],
    depth: number,
    tag: string,
    from: string,
    via?: ExploreQueueItem['via'],
  ): void {
    if (depth > this.settings.depth) {
      return;
    }
    this.enqueue(
      items
        .filter(
          (item): item is MenuItem & { kind: 'link'; href: string } =>
            item.kind === 'link' && Boolean(item.href) && !isBlockedActionText(item.text, this.settings.policy),
        )
        .map((item) => ({ text: item.text, href: item.href })),
      depth,
      tag,
      from,
      via,
    );
    this.enqueueButtons(
      items
        .filter(
          (item) =>
            item.kind === 'button' &&
            !isBlockedActionText(item.text, this.settings.policy) &&
            (item.in_nav || this.settings.allowContentButtons),
        )
        .map((item) => ({ text: item.text, index: item.index, key: item.key || undefined })),
      depth,
      tag,
      from,
      via,
    );
  }

  /**
   * 页面状态由项目规则判定且发生变化时，返回切换前后的取值。
   * 仅比较两侧都可判定的状态，避免选择器暂时缺失时误清空队列。
   */
  private detectStateSwitch(state: RunStateInfo): { from: string; to: string } | undefined {
    if (!state || state.value === 'unknown') {
      return undefined;
    }
    const previous = this.lastKnownState;
    this.lastKnownState = state.value;
    return previous && previous !== state.value ? { from: previous, to: state.value } : undefined;
  }

  /**
   * 折叠菜单只有在悬停父项后才渲染二级项，且跨状态切换后旧键与可见性都会失效。
   * 这里对当前快照中的非链接菜单项逐个短暂悬停，把新出现的可见项按父项关系入队；
   * 父项悬停失败按“未悬停父项”记录，子项未出现按“未展开子菜单”在点击阶段记录。
   */
  private async discoverHoverChildren(
    snapshot: PageSnapshot,
    menuDepth: number,
    tag: string,
    from: string,
    startedAt: number,
    ancestorVia?: ExploreQueueItem['via'],
  ): Promise<{ probed: number; discovered: number }> {
    if (menuDepth > this.settings.depth) {
      return { probed: 0, discovered: 0 };
    }
    const items = menuItemsOf(snapshot, true);
    const known = new Set(items.map((item) => item.key).filter(Boolean));
    const candidates = items.filter(
      (item) =>
        item.kind !== 'link' &&
        Boolean(item.key) &&
        !item.portal &&
        !item.overlay &&
        !isBlockedActionText(item.text, this.settings.policy) &&
        (item.in_nav || this.settings.allowContentButtons),
    );
    // 模块同名前缀与结构选择器识别的父项优先探测且不占通用上限；
    // 通用按钮父项按可配置上限截断，避免父项多时第 9 个之后被静默丢弃。
    const moduleHit = (text: string): boolean => {
      const lowered = text.toLowerCase();
      return this.settings.modules.some((module) => {
        const name = module.toLowerCase();
        return lowered === name || lowered.startsWith(name) || name.startsWith(lowered);
      });
    };
    const limit = Math.max(
      1,
      Math.floor(this.settings.hoverProbeLimit ?? HOVER_PROBE_LIMIT),
    );
    const parents: MenuItem[] = [];
    const selected = new Set<string>();
    for (const item of candidates) {
      if (moduleHit(item.text) || item.hover_parent === true) {
        if (!selected.has(item.key)) {
          selected.add(item.key);
          parents.push(item);
        }
      }
    }
    let genericAdded = 0;
    const skipped: MenuItem[] = [];
    for (const item of candidates) {
      if (selected.has(item.key)) {
        continue;
      }
      if (genericAdded >= limit) {
        skipped.push(item);
        continue;
      }
      selected.add(item.key);
      parents.push(item);
      genericAdded += 1;
    }
    if (skipped.length > 0) {
      const skippedTexts = skipped.map((item) => item.text).slice(0, 10);
      this.addGap(
        `hover-limit-${normalizeKey(from)}`,
        '悬停父项达到上限，部分父项未探测',
        `通用父项上限 ${limit}，本次跳过 ${skipped.length} 个父项：${skippedTexts.join('、')}`,
        {
          limit,
          skipped: skipped.length,
          parents: skippedTexts,
          hint: '可用 explore.hover_probe_limit 调整上限；模块同名/前缀与结构父项不受此限。',
        },
        false,
        from,
      );
    }
    if (parents.length === 0) {
      return { probed: 0, discovered: 0 };
    }
    let probed = 0;
    let discovered = 0;
    for (const parent of parents) {
      if (this.settings.now() - startedAt > this.settings.budgetMs) {
        break;
      }
      const itemStart = this.settings.now();
      try {
        await this.driver.hoverMenu(
          { key: parent.key, text: parent.text },
          this.settings.menuSelector,
          { requireChange: false, changeTimeoutMs: HOVER_PROBE_WAIT_MS },
        );
        probed += 1;
        const after = await this.driver.snapshot(this.settings.menuSelector);
        // 探测结束立即移开指针，避免后续点击从“已展开”状态开始而误判为无变化。
        await this.driver.movePointerAway();
        const fresh = after.menuItems.filter(
          (entry) =>
            Boolean(entry.key) &&
            !known.has(entry.key) &&
            !isBlockedActionText(entry.text, this.settings.policy),
        );
        if (fresh.length > 0) {
          for (const entry of fresh) {
            known.add(entry.key);
          }
          const via = {
            text: parent.text,
            index: parent.index,
            key: parent.key,
            chain: viaChainOf(ancestorVia),
          };
          this.enqueueMenuItems(fresh, menuDepth, tag, from, via);
          discovered += fresh.length;
        }
      } catch (error) {
        const reason = failureReason(error) ?? 'not_hovered';
        const label = reasonLabel(reason);
        this.collection.steps.push({
          index: this.collection.steps.length + 1,
          id: `menu-hover-${this.collection.steps.length + 1}`,
          action: 'explore_menu',
          status: 'failed',
          started_at: new Date(itemStart).toISOString(),
          duration_ms: this.settings.now() - itemStart,
          target: parent.text,
          assertions: [],
          evidence: [],
          error: {
            code: 'MENU_HOVER_FAILED',
            message: errorMessage(error),
            hint: '父项可能不可见、被遮挡或页面仍在重渲染；可缩小 explore.menu_selectors 或用导航配方声明入口。',
          },
        });
        this.addGap(
          `hover-${normalizeKey(from)}-${parent.key}`,
          `菜单父项未能悬停${label ? `（${label}）` : ''}：${parent.text}`,
          errorMessage(error),
          {
            page_url: from,
            reason,
            parent: parent.text,
            hint: '确认折叠菜单需要悬停展开；必要时在导航配方中声明 hover 步骤。',
          },
          false,
          from,
        );
      }
    }
    return { probed, discovered };
  }

  /**
   * 菜单点击激活了页面内状态（展开子菜单、切换页签面板）但没有换页时，
   * 把新出现的菜单项排到下一层并留下步骤证据，不重复入库为页面。
   */
  private async recordMenuState(
    item: ExploreQueueItem,
    startedAt: number,
    changed?: string,
  ): Promise<void> {
    const opened = await this.driver.snapshot(this.settings.menuSelector);
    const current = this.driver.currentUrl() || item.from || this.settings.baseUrl;
    const links = opened.menuItems
      .filter((entry) => entry.kind === 'link' && Boolean(entry.href) && !entry.portal && !entry.overlay)
      .map((entry) => ({ text: entry.text, href: entry.href as string }));
    const buttons = opened.menuItems
      .filter((entry) => entry.kind === 'button' && !entry.portal && !entry.overlay)
      .map((entry) => ({ text: entry.text, index: entry.index, key: entry.key }));
    if (item.depth < this.settings.depth) {
      const via = {
        text: item.text,
        index: item.index,
        key: item.menuKey,
        chain: viaChainOf(item.via),
      };
      this.enqueue(links, item.depth + 1, item.tag, current, via);
      this.enqueueButtons(buttons, item.depth + 1, item.tag, current, via);
    }
    this.collection.steps.push({
      index: this.collection.steps.length + 1,
      id: `menu-${this.collection.steps.length + 1}`,
      action: 'explore_menu',
      status: 'passed',
      started_at: new Date(startedAt).toISOString(),
      duration_ms: this.settings.now() - startedAt,
      target: item.text ?? current,
      assertions: [],
      readback: {
        submenu: links.length + buttons.length > 0,
        url: current,
        changed,
        discovered: links.length + buttons.length,
        depth: item.depth,
      },
      evidence: [],
    });
  }

  private queue: ExploreQueueItem[] = [];

  private readonly queued = new Set<string>();

  private readonly visited = new Set<string>();

  /**
   * 回到某个页面后重新快照，按稳定键丢弃已经不存在或无法重定位的旧候选；
   * 页面/SPA 导航后不沿用上一页的候选队列。
   */
  /**
   * 按 via 重新悬停子菜单父项，恢复被页面重建关闭的浮层。
   * 父项本身不可用时返回 false，调用方跳过该子项；浮层只是关闭则悬停后即可继续点击。
   */
  private async hoverViaParent(
    item: ExploreQueueItem,
    via: NonNullable<ExploreQueueItem['via']>,
    startedAt: number,
    fallbackUrl: string,
  ): Promise<boolean> {
    try {
      await this.driver.hoverMenu(
        { key: via.key, text: via.text ?? '' },
        this.settings.menuSelector,
        { requireChange: false, changeTimeoutMs: HOVER_PROBE_WAIT_MS },
      );
      return true;
    } catch (error) {
      const reason = failureReason(error) ?? 'not_hovered';
      const label = reasonLabel(reason);
      this.collection.steps.push({
        index: this.collection.steps.length + 1,
        id: `menu-hover-${this.collection.steps.length + 1}`,
        action: 'explore_menu',
        status: 'failed',
        started_at: new Date(startedAt).toISOString(),
        duration_ms: this.settings.now() - startedAt,
        target: via.text ?? item.text ?? '',
        assertions: [],
        evidence: [],
        error: {
          code: 'MENU_HOVER_FAILED',
          message: errorMessage(error),
          hint: '父项未能悬停展开；确认其可见性与页面状态，或用导航配方声明 hover 步骤。',
        },
      });
      this.addGap(
        `via-${normalizeKey(item.from ?? '')}-${via.key ?? via.text}`,
        `菜单父项未能悬停${label ? `（${label}）` : ''}：${via.text ?? ''}`,
        errorMessage(error),
        {
          page_url: item.from,
          reason,
          parent: via.text,
          target: item.text,
          hint: '子菜单项依赖父项悬停展开；确认折叠菜单规则后再重试。',
        },
        false,
        item.from ?? fallbackUrl,
      );
      return false;
    }
  }

  private async rebuildPendingFrom(item: ExploreQueueItem): Promise<boolean> {
    const from = item.from as string;
    const snapshot = await this.driver.snapshot(this.settings.menuSelector);
    const alive = new Set(snapshot.menuItems.map((entry) => entry.key));
    const before = this.queue.length;
    const droppedItems = this.queue.filter((queued) => {
      if (queued.kind !== 'click' || queued.from !== from || !queued.menuKey) {
        return false;
      }
      // 悬停子项在浮层关闭时本来就不在快照里，不能按“当前不可见”判定失效；
      // 只有父项也不存在时才丢弃。
      const via = queued.via;
      if (via?.text || via?.key) {
        return !isHoverParentPresent(via, snapshot);
      }
      return !alive.has(queued.menuKey as string);
    });
    this.queue = this.queue.filter((queued) => !droppedItems.includes(queued));
    // 同步清理去重键，否则同键候选在页面恢复后会被误判为“已入队”而无法重新加入。
    for (const queued of droppedItems) {
      this.queued.delete(
        clickCandidateKey(from, queued.menuKey, queued.index, queued.text ?? ''),
      );
    }
    const dropped = before - this.queue.length;
    if (dropped > 0) {
      this.addGap(
        `stale-${normalizeKey(from)}`,
        '页面导航后丢弃失效候选',
        `重新快照后 ${dropped} 个同页候选已不存在或无法按稳定键重定位，未再点击。`,
        {
          page_url: from,
          dropped,
          hint: '缩小 explore.menu_selectors 或改用项目级导航配方，避免依赖已失效的页面状态。',
        },
        false,
        from,
      );
    }
    if (item.via?.text || item.via?.key) {
      // 子项依赖父项展开：浮层关闭属于正常状态，点击前会按 via 重新悬停恢复；
      // 父项确实不存在时由悬停失败分支记录并跳过，不在这里按可见性丢弃。
      return true;
    }
    if (item.menuKey && !alive.has(item.menuKey)) {
      this.addGap(
        `stale-current-${normalizeKey(item.menuKey)}`,
        `候选在当前页面已失效：${item.text ?? ''}`,
        '按稳定键重新快照后目标已不存在，已丢弃该候选，不再点击。',
        { page_url: from, key: item.menuKey, text: item.text },
        false,
        from,
      );
      return false;
    }
    return true;
  }

  /** 记录命中模块的页面；按归一化地址去重，避免同页 hash 变体重复计数。 */
  private addModulePage(url: string): void {
    const key = normalizeUrlKey(url);
    if (!this.collection.modulePages.some((entry) => normalizeUrlKey(entry) === key)) {
      this.collection.modulePages.push(url);
    }
  }

  /** 熔断后丢弃同一页面上尚未执行的点击候选。 */
  private dropQueuedClicks(from: string | undefined): number {
    const before = this.queue.length;
    this.queue = this.queue.filter(
      (queued) => queued.kind !== 'click' || (from !== undefined && queued.from !== from),
    );
    return before - this.queue.length;
  }

  async run(): Promise<ExploreCollection> {
    const startedAt = this.settings.now();
    const landingUrl = this.settings.startUrl ?? this.settings.baseUrl;
    this.visited.add(normalizeKey(landingUrl));
    const landingCursor = this.driver.networkCount();
    let landingSnapshot: PageSnapshot;
    try {
      const gotoResult = await this.driver.goto(landingUrl);
      landingSnapshot = await this.driver.snapshot(this.settings.menuSelector);
      this.visited.add(normalizeKey(landingSnapshot.url || gotoResult.url));
      const requests = this.driver.networkFrom(landingCursor);
      const landingRecorded = await this.recordPage({
        item: { kind: 'url', url: landingUrl, depth: 0, tag: 'home' },
        snapshot: { ...landingSnapshot, url: landingSnapshot.url || gotoResult.url },
        status: gotoResult.status,
        requests,
        startedAt,
      });
      // 起始页的状态作为后续跨状态比较的基准。
      this.detectStateSwitch(landingRecorded.state);
      // 起始页本身可能就是目标模块页（base_url 或导航配方直接落到模块页），需与队列页面同一口径计数。
      const landingHitsModule = matchesModule(
        this.settings.modules,
        moduleMatchText(landingSnapshot, {
          kind: 'url',
          url: landingUrl,
          depth: 0,
          tag: 'home',
        }),
      );
      if (landingHitsModule) {
        this.addModulePage(landingSnapshot.url || landingUrl);
      }
    } catch (error) {
      this.collection.steps.push({
        index: 1,
        id: 'page-1',
        action: 'explore_page',
        status: 'blocked',
        started_at: new Date(startedAt).toISOString(),
        duration_ms: this.settings.now() - startedAt,
        target: landingUrl,
        assertions: [],
        evidence: [],
        error: {
          code:
            error instanceof AitestError && error.code === 'BLOCKED'
              ? 'NAVIGATION_BLOCKED'
              : 'NAVIGATION_FAILED',
          message: `无法打开起始地址：${errorMessage(error)}`,
          hint: '确认环境地址可访问、登录态有效，且地址在 allowed_hosts 内。',
        },
      });
      this.collection.blockers.push({
        code: 'navigation_failed',
        message: `无法打开起始地址：${errorMessage(error)}`,
        hint: '确认环境地址可访问、登录态有效。',
      });
      return this.collection;
    }

    const menuItems = menuItemsOf(landingSnapshot);
    const menuLinks = filterLinks(
      menuItems
        .filter(
          (item): item is MenuItem & { kind: 'link'; href: string } =>
            item.kind === 'link' && Boolean(item.href),
        )
        .map((item) => ({ text: item.text, href: item.href })),
      this.settings,
    );
    const blockedMenuButtons = menuItems.filter(
      (item) => item.kind === 'button' && isBlockedActionText(item.text, this.settings.policy),
    );
    const clickableMenuButtons = menuItems.filter(
      (item) =>
        item.kind === 'button' &&
        !isBlockedActionText(item.text, this.settings.policy) &&
        (item.in_nav || this.settings.allowContentButtons),
    );
    if (blockedMenuButtons.length > 0) {
      this.addGap(
        'menu-write',
        '菜单中存在写操作入口',
        `发现 ${blockedMenuButtons.length} 个疑似写操作的菜单项（${blockedMenuButtons
          .map((button) => button.text)
          .slice(0, 6)
          .join(', ')}），未点击。`,
        { buttons: blockedMenuButtons.map((button) => button.text) },
        false,
        landingSnapshot.url,
      );
    }
    if (menuLinks.length === 0 && clickableMenuButtons.length === 0) {
      this.addGap(
        'landing',
        '未识别到菜单链接或菜单按钮',
        '首页没有找到符合菜单选择器的链接/按钮，无法按菜单浅逛。',
        {
          page_url: landingSnapshot.url,
          menu_selector: this.settings.menuSelector,
          hint: '确认页面菜单结构，或在 project.yaml 中调整 explore.menu_selector（支持 button / role=menuitem）。',
        },
        true,
        landingSnapshot.url,
      );
    } else {
      this.enqueueMenuItems(menuItems, 1, 'menu', landingSnapshot.url);
      const landingProbe = await this.discoverHoverChildren(
        landingSnapshot,
        1,
        'menu',
        landingSnapshot.url,
        startedAt,
      );
      if (landingProbe.discovered > 0) {
        this.collection.steps.push({
          index: this.collection.steps.length + 1,
          id: `menu-${this.collection.steps.length + 1}`,
          action: 'explore_menu',
          status: 'passed',
          started_at: new Date(startedAt).toISOString(),
          duration_ms: this.settings.now() - startedAt,
          target: landingSnapshot.url,
          assertions: [],
          readback: {
            hovered: landingProbe.probed,
            discovered: landingProbe.discovered,
            depth: 1,
          },
          evidence: [],
        });
      }
    }

    // 记录循环因边界（页数上限/时间预算）提前结束的原因，供模块可达性归因使用。
    let stoppedEarly: 'max_pages' | 'budget' | undefined;
    while (this.queue.length > 0) {
      if (this.collection.pages.length >= this.settings.maxPages) {
        stoppedEarly = 'max_pages';
        this.addGap(
          'limit',
          '探索达到页面数量上限',
          `已探索 ${this.collection.pages.length} 个页面，达到上限 ${this.settings.maxPages}。`,
          { limit: this.settings.maxPages, hint: '可用 --max-pages 提高上限，或用 --module 聚焦指定模块。' },
          false,
          landingSnapshot.url,
        );
        break;
      }
      if (this.settings.now() - startedAt > this.settings.budgetMs) {
        stoppedEarly = 'budget';
        this.addGap(
          'budget',
          '探索达到时间预算',
          `探索已超过 ${this.settings.budgetMs} ms 的时间预算，提前停止。`,
          { budget_ms: this.settings.budgetMs, hint: '可用 --budget-seconds 调整单次探索时间。' },
          false,
          landingSnapshot.url,
        );
        break;
      }
      const item = this.queue.shift();
      if (!item) {
        break;
      }
      if (item.kind === 'url') {
        const key = normalizeKey(item.url ?? '');
        if (this.visited.has(key)) {
          continue;
        }
        this.visited.add(key);
      }
      const pageStart = this.settings.now();
      const cursor = this.driver.networkCount();
      try {
        let gotoResult;
        if (item.kind === 'click') {
          const via = item.via;
          const hoverVia = Boolean(via?.text || via?.key);
          let viaHovered = false;
          if (item.from && this.driver.currentUrl() !== item.from) {
            await this.driver.goto(item.from);
            // 浮层随页面重建关闭：先按 via 重新悬停父项，再做失效判定，避免子项被误丢弃。
            if (via && hoverVia) {
              if (!(await this.hoverViaParent(item, via, pageStart, landingSnapshot.url))) {
                continue;
              }
              viaHovered = true;
            }
            if (!(await this.rebuildPendingFrom(item))) {
              continue;
            }
          }
          if (via && hoverVia && !viaHovered) {
            if (!(await this.hoverViaParent(item, via, pageStart, landingSnapshot.url))) {
              continue;
            }
          }
          gotoResult = await this.driver.clickMenu(
            { key: item.menuKey, text: item.text ?? '' },
            this.settings.menuSelector,
          );
          if (gotoResult.submenu) {
            await this.recordMenuState(item, pageStart, gotoResult.changed);
            continue;
          }
          const clickedKey = normalizeKey(gotoResult.url);
          if (this.visited.has(clickedKey)) {
            // 未换页但确实激活了页面内状态（子菜单/页签/面板），仍算一次有效激活。
            await this.recordMenuState(item, pageStart, gotoResult.changed);
            continue;
          }
          this.visited.add(clickedKey);
        } else {
          gotoResult = await this.driver.goto(item.url ?? this.settings.baseUrl);
        }
        const snapshot = await this.driver.snapshot(this.settings.menuSelector);
        const requests = this.driver.networkFrom(cursor);
        const recorded = await this.recordPage({
          item,
          snapshot: { ...snapshot, url: snapshot.url || gotoResult.url },
          status: gotoResult.status,
          requests,
          startedAt: pageStart,
        });

        // 状态切换后旧候选的稳定键与可见性都已失效：丢弃队列，按新快照重新入队并重新悬停父项。
        const stateSwitch = this.detectStateSwitch(recorded.state);
        let dropped = 0;
        if (stateSwitch) {
          dropped = this.queue.length;
          this.queue = [];
          this.queued.clear();
          this.consecutiveClickFailures = 0;
        }
        const menuDepth = item.depth + 1;
        // 换页后按当前快照把新页面的菜单项入队一次（已在队列中的按页面与稳定键去重），
        // 否则进入新页面后其一级图标按钮永远不会成为候选。
        this.enqueueMenuItems(menuItemsOf(snapshot), menuDepth, item.tag, snapshot.url);
        const hoverProbe = await this.discoverHoverChildren(
          snapshot,
          menuDepth,
          item.tag,
          snapshot.url,
          startedAt,
          item.via,
        );
        if (stateSwitch) {
          this.collection.steps.push({
            index: this.collection.steps.length + 1,
            id: `state-${this.collection.steps.length + 1}`,
            action: 'explore_state_switch',
            status: 'passed',
            started_at: new Date(pageStart).toISOString(),
            duration_ms: this.settings.now() - pageStart,
            target: snapshot.url,
            assertions: [],
            readback: {
              from: stateSwitch.from,
              to: stateSwitch.to,
              dropped,
              hovered: hoverProbe.probed,
              discovered: hoverProbe.discovered,
              depth: menuDepth,
            },
            evidence: [],
          });
        } else if (hoverProbe.discovered > 0) {
          this.collection.steps.push({
            index: this.collection.steps.length + 1,
            id: `menu-${this.collection.steps.length + 1}`,
            action: 'explore_menu',
            status: 'passed',
            started_at: new Date(pageStart).toISOString(),
            duration_ms: this.settings.now() - pageStart,
            target: snapshot.url,
            assertions: [],
            readback: {
              hovered: hoverProbe.probed,
              discovered: hoverProbe.discovered,
              depth: menuDepth,
            },
            evidence: [],
          });
        }
        const moduleMatch = matchesModule(
          this.settings.modules,
          moduleMatchText(snapshot, item),
        );
        const moduleUrl = snapshot.url || item.url || item.from || '';
        if (moduleMatch && moduleUrl) {
          this.addModulePage(moduleUrl);
        }
        if (moduleMatch && item.depth < this.settings.depth) {
          this.enqueue(snapshot.pageLinks, item.depth + 1, item.tag, snapshot.url);
        }
        this.consecutiveClickFailures = 0;
      } catch (error) {
        const blocked = error instanceof AitestError && error.code === 'BLOCKED';
        const rawReason = failureReason(error);
        // 悬停过父项仍找不到子项，说明二级菜单没有展开，而不是单纯“未找到”。
        const reason =
          item.kind === 'click' && item.via && rawReason === 'not_found'
            ? 'not_expanded'
            : rawReason;
        this.collection.steps.push({
          index: this.collection.steps.length + 1,
          id: `page-${this.collection.pages.length + 1}`,
          action: 'explore_page',
          status: blocked ? 'blocked' : 'failed',
          started_at: new Date(pageStart).toISOString(),
          duration_ms: this.settings.now() - pageStart,
          target: item.url ?? item.text ?? item.from,
          assertions: [],
          evidence: [],
          error: {
            code: blocked
              ? 'NAVIGATION_BLOCKED'
              : reason === 'timeout'
                ? 'NAVIGATION_TIMEOUT'
                : reason === 'not_ready'
                  ? 'NAVIGATION_NOT_READY'
                  : 'NAVIGATION_FAILED',
            message: errorMessage(error),
            hint: blocked
              ? '把需要的域名显式加入 project.yaml 的 environments[].allowed_hosts 后重试。'
              : '检查链接是否可访问、是否需要登录。',
          },
        });
        if (blocked) {
          this.collection.blockers.push({
            code: 'navigation_blocked',
            message: errorMessage(error),
            hint: '导航已终止；本次运行不继续探索后续页面。',
          });
          break;
        }
        if (item.kind === 'click') {
          const label = reasonLabel(reason);
          this.addGap(
            `menu-${normalizeKey(item.from ?? '')}-${item.index ?? 0}-${item.text ?? ''}`,
            `菜单项未能激活${label ? `（${label}）` : ''}：${item.text ?? ''}`,
            errorMessage(error),
            {
              page_url: item.from,
              reason,
              stage: error instanceof AitestError ? error.details?.stage : undefined,
              hint: '菜单按钮需产生 URL、标题或主内容变化；可使用 recipes/navigation.yaml 声明显式导航步骤。',
            },
            false,
            item.from ?? landingSnapshot.url,
          );
          if (reason === 'timeout' || reason === 'not_ready') {
            this.consecutiveClickFailures += 1;
          } else {
            this.consecutiveClickFailures = 0;
          }
          if (this.consecutiveClickFailures >= MAX_CONSECUTIVE_CLICK_FAILURES) {
            const dropped = this.dropQueuedClicks(item.from);
            this.addGap(
              `circuit-${normalizeKey(item.from ?? '')}`,
              '连续同类超时熔断',
              `同一页面连续 ${this.consecutiveClickFailures} 次点击/就绪失败，已跳过该页剩余 ${dropped} 个候选。`,
              {
                page_url: item.from,
                threshold: MAX_CONSECUTIVE_CLICK_FAILURES,
                dropped,
                hint: '缩小 explore.menu_selectors、改用项目级导航配方，或检查页面是否持续重渲染/被遮挡。',
              },
              false,
              item.from ?? landingSnapshot.url,
            );
            this.consecutiveClickFailures = 0;
          }
        } else {
          this.addGap(
            `nav-${normalizeKey(item.url ?? '')}`,
            `页面无法访问：${item.url ?? ''}`,
            errorMessage(error),
            {
              page_url: item.url ?? item.from,
              hint: '检查该入口是否需要额外权限或已下线。',
            },
            false,
            item.url ?? item.from ?? landingSnapshot.url,
          );
        }
      }
    }

    if (this.settings.modules.length > 0 && this.collection.modulePages.length === 0) {
      const names = this.settings.modules.join('、');
      // 达到页数上限/时间预算而提前停止时，只能说明本次未覆盖到，不能断言模块不可达。
      const truncatedReason =
        stoppedEarly === 'max_pages'
          ? `探索因达到页面数量上限（${this.settings.maxPages}）提前停止`
          : stoppedEarly === 'budget'
            ? `探索因达到时间预算（${this.settings.budgetMs} ms）提前停止`
            : '';
      const stepMessage = truncatedReason
        ? `指定模块在本次探索范围内未覆盖到：${names}（module_pages=0；${truncatedReason}）`
        : `指定模块未产出模块页：${names}（module_pages=0）`;
      const stepHint = truncatedReason
        ? '本次探索未走完，不代表模块不可达；可提高 --max-pages 或 --budget-seconds 后重试。'
        : '确认模块名称与入口文案/页面标题一致；可提高 --depth，或用 recipes/navigation.yaml 声明进入路径。';
      this.collection.steps.push({
        index: this.collection.steps.length + 1,
        id: `module-${this.collection.steps.length + 1}`,
        action: 'explore_module',
        status: 'blocked',
        started_at: new Date(startedAt).toISOString(),
        duration_ms: this.settings.now() - startedAt,
        target: names,
        assertions: [],
        evidence: [],
        error: {
          code: 'MODULE_UNREACHABLE',
          message: stepMessage,
          hint: stepHint,
        },
      });
      this.collection.blockers.push({
        code: 'module_unreachable',
        message: truncatedReason
          ? `指定模块本次未覆盖到：${names}（module_pages=0；${truncatedReason}）`
          : `指定模块不可达：${names}（module_pages=0）`,
        hint:
          stoppedEarly === 'max_pages'
            ? '本次探索因达到页面数量上限提前停止，不能判定模块不可达；可用 --max-pages 提高上限后重试。'
            : stoppedEarly === 'budget'
              ? '本次探索因达到时间预算提前停止，不能判定模块不可达；可用 --budget-seconds 增加预算后重试。'
              : '确认模块名称、菜单入口与探索深度；必要时用导航配方声明进入路径。',
      });
    }

    const violations = await this.driver.guardViolations().catch(() => []);
    this.collection.violations.push(...violations);
    if (violations.length > 0) {
      this.addGap(
        'guard',
        '探索期间触发了只读守卫',
        `页面自动触发了 ${violations.length} 次被拦截的动作，相关请求未发送。`,
        {
          violations: violations.slice(0, 10),
          hint: '检查页面加载时的自动提交行为，或确认策略配置是否过宽。',
        },
        false,
        landingSnapshot.url,
      );
    }
    return this.collection;
  }
}

export interface ExploreProjectOptions {
  modules: string[];
  relogin?: boolean;
  maxPages?: number;
  depth?: number;
  budgetMs?: number;
  screenshots?: boolean;
  headed?: boolean;
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
}

export interface ExploreProjectOutcome {
  result: RunResult;
  runDir: string;
  collection: ExploreCollection;
}

export interface TimeoutCounts {
  click: number;
  ready: number;
}

/** 分别统计点击超时与页面就绪超时，避免两类问题被合并后难以定位。 */
export function timeoutCounts(steps: StepResult[]): TimeoutCounts {
  let click = 0;
  let ready = 0;
  for (const step of steps) {
    if (step.error?.code === 'NAVIGATION_TIMEOUT') {
      click += 1;
    } else if (step.error?.code === 'NAVIGATION_NOT_READY') {
      ready += 1;
    }
  }
  return { click, ready };
}

export function countTimeoutSteps(steps: StepResult[]): number {
  const counts = timeoutCounts(steps);
  return counts.click + counts.ready;
}

function summarizeSteps(steps: StepResult[]): RunResult['summary'] {
  return {
    total: steps.length,
    passed: steps.filter((step) => step.status === 'passed').length,
    failed: steps.filter((step) => step.status === 'failed').length,
    blocked: steps.filter((step) => step.status === 'blocked').length,
    skipped: steps.filter((step) => step.status === 'skipped').length,
  };
}

export async function exploreProject(
  project: LoadedProject,
  options: ExploreProjectOptions,
): Promise<ExploreProjectOutcome> {
  const settings = buildSettings(project, options);
  const startedAt = nowIso();
  const runId = timestampId('explore', new Date(startedAt));
  const { runDir, evidenceDir } = createRunDirectory(project, isoMonth(new Date(startedAt)), runId);
  const audit = new AuditLog(project, runId, runDir);
  const session = await openSession(project, {
    headed: options.headed,
    runId,
    audit,
    evidenceDir,
    env: options.env,
    timeoutMs: options.timeoutMs,
    // --relogin 需要回到登录表单，不能沿用旧登录态。
    ignoreStorageState: options.relogin === true,
  });

  const steps: StepResult[] = [];
  let collection: ExploreCollection;
  let loginBlocker: Blocker | undefined;
  try {
    const loginStep = async (): Promise<void> => {
      const loginStart = Date.now();
      try {
        await performLogin(session, project, audit, options.env ?? process.env);
        steps.push({
          index: 1,
          id: 'login',
          action: 'login',
          status: 'passed',
          started_at: new Date(loginStart).toISOString(),
          duration_ms: Date.now() - loginStart,
          target: new URL(project.data.auth.login_path, settings.baseUrl).toString(),
          assertions: [],
          readback: { url: session.page.url() },
          evidence: [],
        });
      } catch (error) {
        steps.push({
          index: 1,
          id: 'login',
          action: 'login',
          status: 'blocked',
          started_at: new Date(loginStart).toISOString(),
          duration_ms: Date.now() - loginStart,
          target: new URL(project.data.auth.login_path, settings.baseUrl).toString(),
          assertions: [],
          evidence: [],
          error: { code: 'LOGIN_FAILED', message: errorMessage(error) },
        });
        loginBlocker = {
          code: 'login_failed',
          message: `登录失败：${errorMessage(error)}`,
          hint: '检查 aitest auth set 的凭据引用与登录选择器；账号密码错误不会自动重试。',
        };
      }
    };

    const host = new URL(settings.baseUrl).hostname;
    const statePath = project.data.auth.enabled ? storageStatePath(project, host) : undefined;
    const hasState = statePath ? exists(statePath) : false;
    let loginAttempted = false;
    if (project.data.auth.enabled && (options.relogin === true || !hasState)) {
      loginAttempted = true;
      await loginStep();
    }

    if (loginBlocker) {
      collection = {
        pages: [],
        gaps: [],
        steps: [],
        blockers: [loginBlocker],
        created: 0,
        updated: 0,
        violations: [],
        state: { value: 'unknown', source: 'unknown' },
        hashParts: [],
        skippedWriteButtons: [],
        modulePages: [],
      };
    } else {
      const driver = new PlaywrightExploreDriver(session, project, settings.readiness);
      if (project.data.auth.enabled && !loginAttempted) {
        try {
          const probe = await driver.goto(settings.baseUrl);
          if (await isLoginLandingPage(project, session.page)) {
            await loginStep();
          } else {
            steps.push({
              index: 1,
              id: 'login',
              action: 'login',
              status: 'skipped',
              started_at: new Date().toISOString(),
              duration_ms: 0,
              target: new URL(project.data.auth.login_path, settings.baseUrl).toString(),
              assertions: [],
              readback: { url: probe.url, reused: true },
              evidence: [],
            });
          }
        } catch {
          // 探测失败交给正式探索处理，避免重复记录导航错误。
        }
      }

      let recipeBlocker: Blocker | undefined;
      if (!loginBlocker) {
        try {
          const recipe = loadNavigationRecipe(project);
          if (recipe) {
            const recipeStart = Date.now();
            try {
              const startUrl = await runNavigationRecipe(driver, recipe, settings.baseUrl);
              settings.startUrl = startUrl;
              steps.push({
                index: 1,
                id: 'navigation',
                action: 'navigation_recipe',
                status: 'passed',
                started_at: new Date(recipeStart).toISOString(),
                duration_ms: Date.now() - recipeStart,
                target: startUrl,
                assertions: [],
                readback: { url: startUrl },
                evidence: [],
              });
            } catch (error) {
              const blocked = error instanceof AitestError && error.code === 'BLOCKED';
              steps.push({
                index: 1,
                id: 'navigation',
                action: 'navigation_recipe',
                status: blocked ? 'blocked' : 'failed',
                started_at: new Date(recipeStart).toISOString(),
                duration_ms: Date.now() - recipeStart,
                target: 'recipes/navigation.yaml',
                assertions: [],
                evidence: [],
                error: {
                  code: blocked ? 'NAVIGATION_RECIPE_BLOCKED' : 'NAVIGATION_RECIPE_FAILED',
                  message: errorMessage(error),
                },
              });
              recipeBlocker = {
                code: 'navigation_recipe_failed',
                message: `导航配方执行失败：${errorMessage(error)}`,
                hint: '检查 recipes/navigation.yaml 的步骤、文本/选择器与目标状态入口。',
              };
            }
          }
        } catch (error) {
          recipeBlocker = {
            code: 'navigation_recipe_invalid',
            message: `导航配方不可用：${errorMessage(error)}`,
            hint: '修正 recipes/navigation.yaml 后重试。',
          };
        }
      }

      if (loginBlocker || recipeBlocker) {
        collection = {
          pages: [],
          gaps: [],
          steps: [],
          blockers: [loginBlocker ?? recipeBlocker].filter(
            (item): item is Blocker => Boolean(item),
          ),
          created: 0,
          updated: 0,
          violations: [],
          skippedWriteButtons: [],
          modulePages: [],
        };
      } else {
        const kb = new KnowledgeStore(project);
        const collector = new ExploreCollector(driver, kb, audit, settings);
        collection = await collector.run();
      }
    }

    // 只落到登录页说明会话无效或登录被跳过：不能把登录页当作探索结果判为通过。
    const loginOnly =
      collection.pages.length > 0 &&
      collection.pages.every(
        (page) =>
          isLoginPageUrl(project, page.url) ||
          (collection.pages.length === 1 && /^(sso|login|sign[ -]?in|登录)/i.test(page.title.trim())),
      );
    if (loginOnly) {
      collection.blockers.push({
        code: 'login_required',
        message: '探索仅停留在登录页，未进入业务系统。',
        hint: '执行 aitest login --relogin 后重试；若仍失败，检查登录选择器与成功判定 success_url_contains。',
      });
    }

    const allSteps = [...steps, ...collection.steps].map((step, index) => ({
      ...step,
      index: index + 1,
    }));
    const failedCount = allSteps.filter((step) => step.status === 'failed').length;
    const blockedCount = allSteps.filter((step) => step.status === 'blocked').length;
    const status: RunStatus =
      loginOnly || blockedCount > 0 || collection.pages.length === 0
        ? 'blocked'
        : failedCount > 0 || collection.blockers.length > 0
          ? 'failed'
          : 'passed';
    const summary = summarizeSteps(allSteps);
    summary.pages = collection.pages.length;
    summary.module_pages = collection.modulePages.length;
    summary.knowledge_created = collection.created;
    summary.knowledge_updated = collection.updated;
    summary.gaps = collection.gaps.length;
    summary.requests_read = audit.count('read', 'allow');
    summary.requests_blocked = audit.count('write', 'deny');
    summary.ui_blocked = collection.violations.length;
    const timeouts = timeoutCounts(allSteps);
    summary.timeouts = timeouts.click + timeouts.ready;
    summary.timeouts_click = timeouts.click;
    summary.timeouts_ready = timeouts.ready;

    const result: RunResult = {
      run_id: runId,
      kind: 'explore',
      project: project.data.identity.name,
      started_at: startedAt,
      finished_at: nowIso(),
      status,
      state: collection.state ?? { value: 'unknown', source: 'unknown' },
      policy: effectiveDeclarations(project.data.policy),
      environment: { id: settings.environmentId, base_url: settings.baseUrl },
      version: versionMeta(project),
      tool_version: versionMeta(project).tool,
      resource_hash: computeResourceHash({
        environment: settings.baseUrl,
        pages: collection.hashParts ?? [],
      }),
      summary,
      explore: {
        modules: options.modules,
        base_url: settings.baseUrl,
        pages: collection.pages,
        gaps: collection.gaps,
        skipped_write_buttons: collection.skippedWriteButtons,
      },
      steps: allSteps,
      blockers: collection.blockers,
      evidence_dir: relativePosix(project.dir, evidenceDir),
      audit_file: relativePosix(project.dir, path.join(runDir, 'audit.jsonl')),
    };
    writeRunArtifacts(project, runDir, result);

    const kb = new KnowledgeStore(project);
    kb.refreshProjectCounts();
    if (status === 'passed' || status === 'failed') {
      project.data.status = 'ready_readonly';
    }
    saveProject(project);
    return { result, runDir, collection };
  } finally {
    await session.close();
  }
}