import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { AitestError, blockedError, failedError } from '../src/core/errors.js';
import { initProject } from '../src/core/scaffold.js';
import type { ExploreDriver, PageSnapshot } from '../src/core/exploreDriver.js';
import type { WriteToken } from '../src/core/writeDriver.js';
import type {
  CaseDriver,
  HttpResponse,
  PageQuery,
  ResponseMatcher,
  RowPatternOutcome,
  SelectOptionInput,
  SeriesReadOutcome,
} from '../src/core/caseRunner.js';
import type {
  CapturedRequest,
  ConsoleEntry,
  EvidenceRef,
  ExchangeEvidence,
  GuardViolation,
  LoadedProject,
  ProjectData,
} from '../src/types.js';

export function tempDir(prefix = 'aitest-test-'): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export function cleanup(target: string): void {
  fs.rmSync(target, { recursive: true, force: true });
}

export function createTestProject(
  options: {
    name?: string;
    baseUrl?: string;
    readPostPatterns?: string[];
    mutate?: (data: ProjectData) => void;
  } = {},
): LoadedProject {
  const root = tempDir('aitest-project-');
  const home = path.join(root, 'home');
  const cwd = path.join(root, 'work');
  fs.mkdirSync(cwd, { recursive: true });
  const result = initProject({
    name: options.name ?? 'demo',
    cwd,
    home,
    baseUrl: options.baseUrl ?? 'http://demo.test',
    readPostPatterns: options.readPostPatterns,
  });
  options.mutate?.(result.project.data);
  return result.project;
}

export function emptySnapshot(url: string, overrides: Partial<PageSnapshot> = {}): PageSnapshot {
  return {
    url,
    title: '',
    breadcrumbs: [],
    headings: [],
    text: '',
    menuLinks: [],
    menuButtons: [],
    menuItems: [],
    pageLinks: [],
    buttons: [],
    forms: [],
    tables: [],
    ...overrides,
  };
}

export interface FakeExploreOptions {
  pages: Record<string, PageSnapshot>;
  errors?: Record<string, string>;
  blockedErrors?: Record<string, string>;
  menuClicks?: Record<string, string>;
  queries?: Record<string, { visible: boolean; text: string; count: number }>;
  network?: CapturedRequest[];
  screenshots?: Record<string, string>;
  violations?: GuardViolation[];
  clickFailures?: Record<string, { message: string; reason: string }>;
  snapshotFor?: (call: number, url: string) => PageSnapshot | undefined;
  /** 悬停后一次性返回的快照（按稳定键或文案），用于模拟折叠菜单展开。 */
  hoverViews?: Record<string, PageSnapshot>;
  /** 悬停失败（按稳定键或文案）。 */
  hoverFailures?: Record<string, { message: string; reason: string }>;
  /** 悬停成功若干次后才开始失败，用于覆盖“先探测发现、后续恢复展开失败”。 */
  hoverFailuresAfter?: Record<string, { after: number; message: string; reason: string }>;
  /** 按选择器与当前地址返回读取到的文本，用于模拟状态标签随页面变化。 */
  readTextFor?: (selector: string, url: string) => string | undefined;
}

export class FakeExploreDriver implements ExploreDriver {
  readonly pages: Record<string, PageSnapshot>;
  readonly errors: Record<string, string>;
  readonly blockedErrors: Record<string, string>;
  readonly gotoLog: string[] = [];
  readonly screenshotLog: string[] = [];
  readonly network: CapturedRequest[];
  readonly violations: GuardViolation[];
  readonly screenshots: Record<string, string>;
  private readonly menuClicks: Record<string, string>;
  private readonly clickFailures: Record<string, { message: string; reason: string }>;
  private readonly snapshotFor?: (call: number, url: string) => PageSnapshot | undefined;
  private readonly hoverViews: Record<string, PageSnapshot>;
  private readonly hoverFailures: Record<string, { message: string; reason: string }>;
  private readonly hoverFailuresAfter: Record<
    string,
    { after: number; message: string; reason: string }
  >;
  private readonly hoverCounts = new Map<string, number>();
  private readonly readTextFor?: (selector: string, url: string) => string | undefined;
  private snapshotCalls = 0;
  private pendingHoverView?: PageSnapshot;
  private readonly queries: Record<string, { visible: boolean; text: string; count: number }>;
  private current = '';

  constructor(options: FakeExploreOptions) {
    this.pages = options.pages;
    this.errors = options.errors ?? {};
    this.blockedErrors = options.blockedErrors ?? {};
    this.network = options.network ?? [];
    this.violations = options.violations ?? [];
    this.screenshots = options.screenshots ?? {};
    this.menuClicks = options.menuClicks ?? {};
    this.clickFailures = options.clickFailures ?? {};
    this.snapshotFor = options.snapshotFor;
    this.hoverViews = options.hoverViews ?? {};
    this.hoverFailures = options.hoverFailures ?? {};
    this.hoverFailuresAfter = options.hoverFailuresAfter ?? {};
    this.readTextFor = options.readTextFor;
    this.queries = options.queries ?? {};
  }

  async goto(url: string): Promise<{ status: number | null; url: string }> {
    this.pendingHoverView = undefined;
    this.gotoLog.push(url);
    const blocked = this.blockedErrors[url];
    if (blocked) {
      throw blockedError(blocked);
    }
    const error = this.errors[url];
    if (error) {
      throw new Error(error);
    }
    this.current = url;
    return { status: this.pages[url]?.url ? 200 : 200, url };
  }

  async hoverMenu(
    target: { key?: string; text: string },
    _menuSelector?: string,
    _options?: { requireChange?: boolean; changeTimeoutMs?: number },
  ): Promise<{ status: number | null; url: string; changed?: 'url' | 'title' | 'content' | 'dom' | 'none' }> {
    this.gotoLog.push(`hover:${target.key ?? ''}:${target.text}`);
    const blocked = this.blockedErrors[`hover:${target.text}`];
    if (blocked) {
      throw blockedError(blocked);
    }
    const failure =
      this.hoverFailures[target.key ?? ''] ?? this.hoverFailures[target.text];
    if (failure) {
      throw new AitestError('FAILED', failure.message, { details: { reason: failure.reason } });
    }
    const counterKey = target.key ?? target.text;
    const calls = (this.hoverCounts.get(counterKey) ?? 0) + 1;
    this.hoverCounts.set(counterKey, calls);
    const lateFailure =
      this.hoverFailuresAfter[counterKey] ?? this.hoverFailuresAfter[target.text];
    if (lateFailure && calls > lateFailure.after) {
      throw new AitestError('FAILED', lateFailure.message, {
        details: { reason: lateFailure.reason },
      });
    }
    const view = this.hoverViews[target.key ?? ''] ?? this.hoverViews[target.text];
    this.pendingHoverView = view;
    return { status: null, url: this.current, changed: view ? 'dom' : 'none' };
  }

  async clickMenu(target: { key?: string; text: string }): Promise<{
    status: number | null;
    url: string;
  }> {
    this.pendingHoverView = undefined;
    this.gotoLog.push(`click:${target.key ?? ''}:${target.text}`);
    const blocked = this.blockedErrors[`click:${target.text}`];
    if (blocked) {
      throw blockedError(blocked);
    }
    const failure = this.clickFailures[`click:${target.text}`];
    if (failure) {
      throw new AitestError('FAILED', failure.message, { details: { reason: failure.reason } });
    }
    const url =
      (target.key ? this.menuClicks[target.key] : undefined) ?? this.menuClicks[target.text];
    if (!url) {
      throw failedError(`点击菜单后页面未发生变化："${target.text}"`);
    }
    this.current = url;
    return { status: null, url };
  }

  async activateText(
    target: { text?: string; selector?: string },
    action: 'click' | 'hover',
  ): Promise<{ status: number | null; url: string }> {
    this.pendingHoverView = undefined;
    const label = target.text ?? target.selector ?? '';
    const key = `${action}:${label}`;
    this.gotoLog.push(key);
    const blocked = this.blockedErrors[key];
    if (blocked) {
      throw blockedError(blocked);
    }
    const url = this.menuClicks[key];
    if (!url) {
      throw failedError(`导航步骤未产生变化：${label}`);
    }
    this.current = url;
    return { status: null, url };
  }

  async movePointerAway(): Promise<void> {
    this.gotoLog.push('pointer:away');
  }

  async waitForVisible(selector: string): Promise<void> {
    this.gotoLog.push(`wait:${selector}`);
    const missing = this.errors[`wait:${selector}`];
    if (missing) {
      throw failedError(missing);
    }
  }

  async readText(selector: string): Promise<string> {
    return this.readTextFor?.(selector, this.current) ?? this.queries?.[selector]?.text ?? '';
  }

  async snapshot(): Promise<PageSnapshot> {
    const override = this.snapshotFor?.(this.snapshotCalls, this.current);
    this.snapshotCalls += 1;
    const hoverView = this.pendingHoverView;
    this.pendingHoverView = undefined;
    return hoverView ?? override ?? this.pages[this.current] ?? emptySnapshot(this.current);
  }

  async screenshot(name: string): Promise<EvidenceRef | undefined> {
    this.screenshotLog.push(name);
    const file = this.screenshots[name];
    if (!file) {
      return undefined;
    }
    return { kind: 'screenshot', path: file, captured_at: '2026-01-01T00:00:00.000Z' };
  }

  networkFrom(index: number): CapturedRequest[] {
    return this.network.slice(index);
  }

  networkCount(): number {
    return this.network.length;
  }

  async guardViolations(): Promise<GuardViolation[]> {
    const result = [...this.violations];
    this.violations.length = 0;
    return result;
  }

  currentUrl(): string {
    return this.current;
  }
}

export interface FakeWriteResponse {
  status: number;
  body: unknown;
}

export type FakeWriteHandler = (
  request: {
    method: string;
    url: string;
    headers?: Record<string, string>;
    body?: unknown;
  },
  index: number,
) => FakeWriteResponse | Promise<FakeWriteResponse>;

export class FakeWriteDriver {
  url = 'http://demo.test/app';
  readonly requests: Array<{
    method: string;
    url: string;
    headers?: Record<string, string>;
    body?: unknown;
    reason: string;
  }> = [];
  readonly screenshots: string[] = [];
  readonly uiQueries: Record<string, { visible: boolean; text: string; count: number }>;
  private readonly handler: FakeWriteHandler;
  private readonly gotoPages: Record<string, string>;

  constructor(
    handler: FakeWriteHandler,
    options: {
      uiQueries?: Record<string, { visible: boolean; text: string; count: number }>;
      gotoPages?: Record<string, string>;
    } = {},
  ) {
    this.handler = handler;
    this.uiQueries = options.uiQueries ?? {};
    this.gotoPages = options.gotoPages ?? {};
  }

  async goto(url: string): Promise<string> {
    this.url = this.gotoPages[url] ?? new URL(url, 'http://demo.test').toString();
    return this.url;
  }

  async login(): Promise<string> {
    this.url = 'http://demo.test/app';
    return this.url;
  }

  authorize(
    request: { method: string; url: string },
    permit: { reason: string; op?: string; stepId?: string; authRef?: string; scope?: string },
  ): WriteToken {
    const parsed = new URL(request.url, 'http://demo.test');
    return {
      id: `token-${this.requests.length + 1}`,
      method: request.method as WriteToken['method'],
      host: parsed.host,
      pathname: parsed.pathname,
      permit,
      consumed: false,
      release: () => undefined,
    };
  }

  async request(
    request: { method: string; url: string; headers?: Record<string, string>; body?: unknown },
    token?: WriteToken,
  ): Promise<{
    status: number;
    body: unknown;
    raw: string;
    contentType: string;
    url: string;
  }> {
    const readOnly = ['GET', 'HEAD', 'OPTIONS'].includes(request.method);
    if (!readOnly) {
      if (!token) {
        throw blockedError('写请求缺少一次性授权令牌');
      }
      if (token.consumed) {
        throw blockedError('写令牌已被使用');
      }
      const parsed = new URL(request.url, 'http://demo.test');
      if (token.method !== request.method || token.pathname !== parsed.pathname) {
        throw blockedError('写令牌与请求不匹配');
      }
      token.consumed = true;
    }
    this.requests.push({ ...request, reason: token?.permit.reason ?? 'read' });
    const response = await this.handler(request, this.requests.length - 1);
    return {
      status: response.status,
      body: response.body,
      raw: typeof response.body === 'string' ? response.body : JSON.stringify(response.body),
      contentType: 'application/json',
      url: request.url,
    };
  }

  revoke(): void {
    return undefined;
  }

  async queryUi(selector: string): Promise<{ visible: boolean; text: string; count: number }> {
    return this.uiQueries[selector] ?? { visible: false, text: '', count: 0 };
  }

  async screenshot(name: string): Promise<EvidenceRef | undefined> {
    this.screenshots.push(name);
    return { kind: 'screenshot', path: `evidence/${name}.png`, captured_at: '2026-01-01T00:00:00.000Z' };
  }

  currentUrl(): string {
    return this.url;
  }
}

export interface FakeCaseOptions {
  baseUrl?: string;
  queries?: Record<string, PageQuery>;
  /** 按调用顺序返回的查询结果，用于模拟异步渲染；序列耗尽后复用最后一个值。 */
  querySequence?: Record<string, PageQuery[]>;
  http?: Record<string, HttpResponse>;
  clickTargets?: Record<string, string>;
  guard?: GuardViolation[][];
  gotoError?: string | Error;
  missingLink?: boolean;
  fillError?: string;
  httpError?: string;
  loginUrl?: string;
  loginError?: Error;
  screenshotError?: boolean;
  texts?: Record<string, string[]>;
  textsSequence?: Record<string, Array<string[] | Error>>;
  /** 元素属性读数；键为选择器，如 aria-sort。 */
  attributes?: Record<string, string | null>;
  responses?: ExchangeEvidence[];
  console?: ConsoleEntry[];
  /** 序列读取结果；只用于 assert_series_order 类用例。 */
  series?: SeriesReadOutcome;
  /** 按调用顺序返回的序列读取结果，用于验证多次状态比较。 */
  seriesSequence?: SeriesReadOutcome[];
  /** 行内图标格数读取结果；只用于 assert_row_pattern。 */
  rowPatterns?: RowPatternOutcome;
  /** 交互窗口内的匹配请求数；只用于 expect_no_request；null 表示未开启响应捕获。 */
  requestCount?: number | null;
  /** 读取序列时抛错，用于模拟能力不可读。 */
  seriesError?: string;
  /** 读取行内图标时抛错。 */
  rowPatternsError?: string;
}

export class FakeCaseDriver implements CaseDriver {
  url = 'http://demo.test/login';
  readonly actions: string[] = [];
  readonly screenshots: string[] = [];
  readonly fills: Array<{ selector: string; value: string }> = [];
  readonly clicks: Array<{ selector: string; text?: string; force?: boolean }> = [];
  readonly selections: SelectOptionInput[] = [];
  private readonly queries: Record<string, PageQuery>;
  private readonly querySequence: Record<string, PageQuery[]>;
  private readonly http: Record<string, HttpResponse>;
  private readonly clickTargets: Record<string, string>;
  private readonly guardQueue: GuardViolation[][];
  private readonly textsBySelector: Record<string, string[]>;
  private readonly textsSequence: Record<string, Array<string[] | Error>>;
  private readonly attributeValues: Record<string, string | null | undefined>;
  private readonly consumedResponses = new Set<string>();
  private readonly responses: ExchangeEvidence[];
  private readonly consoleEntries: ConsoleEntry[];
  private readonly options: FakeCaseOptions;
  private readonly baseUrl: string;

  constructor(options: FakeCaseOptions = {}) {
    this.options = options;
    this.baseUrl = options.baseUrl ?? 'http://demo.test';
    this.queries = options.queries ?? {};
    this.querySequence = options.querySequence ?? {};
    this.http = options.http ?? {};
    this.clickTargets = options.clickTargets ?? {};
    this.guardQueue = options.guard ?? [];
    this.textsBySelector = options.texts ?? {};
    this.textsSequence = options.textsSequence ?? {};
    this.attributeValues = options.attributes ?? {};
    this.responses = options.responses ?? [];
    this.consoleEntries = options.console ?? [];
  }

  async goto(url: string): Promise<string> {
    this.actions.push(`goto:${url}`);
    if (this.options.gotoError) {
      const error = this.options.gotoError;
      throw typeof error === 'string' ? failedError(error) : error;
    }
    this.url = new URL(url, this.baseUrl).toString();
    return this.url;
  }

  async login(): Promise<string> {
    this.actions.push('login');
    if (this.options.loginError) {
      throw this.options.loginError;
    }
    if (this.options.missingLink === true) {
      throw new Error('login failed');
    }
    this.url = this.options.loginUrl ?? new URL('/app', this.baseUrl).toString();
    return this.url;
  }

  async click(selector: string, text?: string, options?: { force?: boolean }): Promise<string> {
    this.actions.push(`click:${selector}`);
    this.clicks.push({ selector, text, ...(options?.force ? { force: true } : {}) });
    if (this.options.missingLink === true) {
      throw failedError(`未找到可点击元素：${selector}`);
    }
    return this.url;
  }

  async select(input: SelectOptionInput): Promise<string[] | void> {
    this.actions.push(`select:${input.selector}`);
    this.selections.push(input);
    if (this.options.fillError) {
      throw failedError(this.options.fillError);
    }
    return undefined;
  }

  async clickLink(text: string): Promise<string> {
    this.actions.push(`click:${text}`);
    if (this.options.missingLink === true) {
      throw failedError(`未找到链接："${text}"`);
    }
    this.url = this.clickTargets[text] ?? new URL('/app/next', this.baseUrl).toString();
    return this.url;
  }

  async fill(selector: string, value: string): Promise<void> {
    this.actions.push(`fill:${selector}`);
    if (this.options.fillError) {
      throw failedError(this.options.fillError);
    }
    this.fills.push({ selector, value });
  }

  async query(selector: string): Promise<PageQuery> {
    const sequence = this.querySequence[selector];
    if (sequence && sequence.length > 0) {
      return sequence.length > 1 ? (sequence.shift() as PageQuery) : sequence[0];
    }
    return this.queries[selector] ?? { visible: false, text: '', count: 0 };
  }

  async attribute(selector: string, name: string): Promise<string | null> {
    const keyed = this.attributeValues[`${selector}::${name}`];
    if (keyed !== undefined) {
      return keyed;
    }
    return this.attributeValues[selector] ?? null;
  }

  async httpGet(url: string): Promise<HttpResponse> {
    if (this.options.httpError) {
      throw failedError(this.options.httpError);
    }
    return this.http[url] ?? { status: 200, body: {}, raw: '{}' };
  }

  async readSeries(): Promise<SeriesReadOutcome> {
    if (this.options.seriesError) {
      throw failedError(this.options.seriesError);
    }
    const sequence = this.options.seriesSequence;
    if (sequence && sequence.length > 0) {
      return sequence.length > 1 ? (sequence.shift() as SeriesReadOutcome) : sequence[0];
    }
    return (
      this.options.series ?? {
        rows: [],
        pages: 0,
        rows_per_page: [],
      }
    );
  }

  async readRowPatterns(): Promise<RowPatternOutcome> {
    if (this.options.rowPatternsError) {
      throw failedError(this.options.rowPatternsError);
    }
    return this.options.rowPatterns ?? { rows: [] };
  }

  requestCount(): number | undefined {
    return this.options.requestCount === null ? undefined : (this.options.requestCount ?? 0);
  }

  async texts(selector: string): Promise<string[]> {
    this.actions.push(`texts:${selector}`);
    const sequence = this.textsSequence[selector];
    if (sequence && sequence.length > 0) {
      const next = sequence.length > 1 ? (sequence.shift() as string[] | Error) : sequence[0];
      if (next instanceof Error) {
        throw next;
      }
      return next ?? [];
    }
    return this.textsBySelector[selector] ?? [];
  }

  private matchResponse(
    matcher: ResponseMatcher,
    window: { sinceIndex?: number; consume?: boolean } = {},
  ): ExchangeEvidence | undefined {
    const since = Math.max(0, window.sinceIndex ?? 0);
    const indexes = window.consume
      ? Array.from({ length: this.responses.length - since }, (_, offset) => since + offset)
      : Array.from({ length: this.responses.length - since }, (_, offset) => this.responses.length - 1 - offset);
    for (const index of indexes) {
      const exchange = this.responses[index];
      if (!exchange) {
        continue;
      }
      if (window.consume && this.consumedResponses.has(exchange.id)) {
        continue;
      }
      if (matcher.interfaceId && !exchange.interfaces.includes(matcher.interfaceId)) {
        continue;
      }
      if (matcher.method && exchange.method !== matcher.method.toUpperCase()) {
        continue;
      }
      if (matcher.url_contains && !exchange.url.includes(matcher.url_contains)) {
        continue;
      }
      if (window.consume) {
        this.consumedResponses.add(exchange.id);
      }
      return exchange;
    }
    return undefined;
  }

  responseMark(): number {
    return this.responses.length;
  }

  async waitForResponse(
    matcher: ResponseMatcher,
    window?: { sinceIndex?: number; consume?: boolean },
  ): Promise<ExchangeEvidence | undefined> {
    this.actions.push(`wait:${matcher.interfaceId ?? matcher.url_contains ?? matcher.url_regex ?? ''}`);
    return this.matchResponse(matcher, window);
  }

  lastResponse(
    matcher: ResponseMatcher,
    window?: { sinceIndex?: number; consume?: boolean },
  ): ExchangeEvidence | undefined {
    return this.matchResponse(matcher, window);
  }

  consoleErrors(): ConsoleEntry[] {
    return this.consoleEntries;
  }

  async screenshot(name: string): Promise<EvidenceRef | undefined> {
    if (this.options.screenshotError) {
      return undefined;
    }
    this.screenshots.push(name);
    return {
      kind: 'screenshot',
      path: `iterations/run/screenshots/${name}.png`,
      captured_at: '2026-01-01T00:00:00.000Z',
    };
  }

  async guardViolations(): Promise<GuardViolation[]> {
    return this.guardQueue.shift() ?? [];
  }

  currentUrl(): string {
    return this.url;
  }
}