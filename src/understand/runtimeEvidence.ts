import { KnowledgeStore } from '../core/kb.js';
import { nowIso } from '../core/fsx.js';
import { redactUrl } from '../core/redact.js';
import { sanitizeMaterialContent } from '../brain/contextBuilder.js';
import { shortHash8 } from '../contracts/loader.js';
import type { Gap, SourceRef } from '../contracts/types.js';
import type { CapturedRequest, KnowledgeEntry, LoadedProject, RunResult } from '../types.js';
import type { ExploreCollection } from '../core/explore.js';
import type { GapLike } from '../intake/types.js';
import { makeGap } from '../intake/gaps.js';

export interface RuntimeFormField {
  label?: string;
  name?: string;
  html_name?: string;
  selector: string;
  control?: 'input' | 'textarea' | 'select' | 'checkbox' | 'radio' | 'file' | 'button' | 'other';
  role?: 'field' | 'filter' | 'search' | 'submit' | 'other';
  data_type?: string;
  required?: boolean | null;
  sensitive?: boolean;
}

export interface RuntimeNavItem {
  label: string;
  href?: string;
  page_url?: string;
  menu_path?: string[];
  selectors?: string[];
  parent_label?: string;
  hover_parent?: boolean;
  requires_role?: string;
  reachable_by?: 'url' | 'menu_click' | 'recipe';
  verified?: boolean;
}

export interface RuntimeNavEdge {
  from_url: string;
  to_url: string;
  action: 'click' | 'hover' | 'goto' | 'recipe';
  label?: string;
  selector?: string;
  verified?: boolean;
}

export interface RuntimePageObservation {
  url: string;
  title?: string;
  headings?: string[];
  breadcrumbs?: string[];
  menu_path?: string[];
  form_fields?: RuntimeFormField[];
  tables?: Array<{ headers: string[]; rowCount: number }>;
  links?: Array<{ text: string; href: string }>;
  requests?: CapturedRequest[];
  state?: 'view' | 'edit' | 'unknown';
  verified?: boolean;
  depth?: number;
}

export interface RuntimeLimits {
  maxPages?: number;
  maxFieldsPerPage?: number;
  maxRequestsPerPage?: number;
}

export interface RuntimeObservation {
  base_url?: string;
  pages: RuntimePageObservation[];
  nav_items?: RuntimeNavItem[];
  nav_edges?: RuntimeNavEdge[];
  gaps?: GapLike[];
  blockers?: Array<{ code: string; message: string; hint?: string }>;
  limits?: {
    max_pages?: number;
    budget_ms?: number;
    reached_max_pages?: boolean;
    budget_exhausted?: boolean;
    depth_limited?: boolean;
    truncated?: boolean;
  };
}

export interface RuntimeEvidenceResult {
  observation: RuntimeObservation;
  gaps: GapLike[];
  sources: SourceRef[];
}

export interface ExploreEvidenceInput {
  entries?: KnowledgeEntry[];
  run?: RunResult;
  collection?: ExploreCollection;
  baseUrl?: string;
  limits?: RuntimeLimits;
  now?: Date;
}

export type RuntimeEvidenceSource =
  | RuntimeObservation
  | {
      kind: 'observation';
      observation: RuntimeObservation;
      baseUrl?: string;
    }
  | {
      kind: 'explore';
      entries?: KnowledgeEntry[];
      run?: RunResult;
      collection?: ExploreCollection;
      baseUrl?: string;
    }
  | {
      kind: 'project';
      project: LoadedProject;
      entries?: KnowledgeEntry[];
      run?: RunResult;
      collection?: ExploreCollection;
      baseUrl?: string;
    };

export interface RuntimeContextOptions {
  maxPages?: number;
  maxFields?: number;
  maxRequests?: number;
}

export interface RuntimeContextPage {
  url: string;
  title: string;
  headings: string[];
  breadcrumbs: string[];
  menu_path: string[];
  form_fields: Array<{ label: string; selector: string; control: string; name?: string }>;
  tables: Array<{ headers: string[]; row_count: number }>;
  links: Array<{ text: string; href: string }>;
  verified: boolean;
}

export interface RuntimeObservationContext {
  pages: RuntimeContextPage[];
  nav_items: Array<{ label: string; href?: string; menu_path: string[]; parent?: string; verified: boolean }>;
  form_fields: Array<{ page_url: string; label: string; selector: string; control: string; name?: string }>;
  captured_requests: Array<{ method: string; url: string; status?: number }>;
}

export interface RuntimeContextResult {
  context: RuntimeObservationContext;
  gaps: GapLike[];
  pagesIncluded: number;
  fieldsIncluded: number;
  requestsIncluded: number;
}

export function runtimePageSourceId(url: string): string {
  return `src-runtime-${shortHash8(url)}`;
}

export function runtimePageLocator(url: string): string {
  return `page:${redactUrl(url)}`;
}

export function runtimeSourcesForPages(pages: readonly RuntimePageObservation[], now: Date): SourceRef[] {
  const seen = new Set<string>();
  const sources: SourceRef[] = [];
  for (const page of pages) {
    const refId = runtimePageSourceId(page.url);
    if (seen.has(refId)) {
      continue;
    }
    seen.add(refId);
    sources.push({
      ref_id: refId,
      kind: 'runtime',
      locator: runtimePageLocator(page.url),
      captured_at: now.toISOString(),
      trust: 'verified',
    });
  }
  return sources;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((item): item is string => typeof item === 'string');
}

function escapeAttr(value: string): string {
  return value.replace(/["\\]/g, '\\$&');
}

function formFieldsFromNames(names: readonly string[]): RuntimeFormField[] {
  const fields: RuntimeFormField[] = [];
  const seen = new Set<string>();
  for (const raw of names) {
    const name = raw.trim();
    if (name.length === 0 || seen.has(name)) {
      continue;
    }
    seen.add(name);
    fields.push({
      label: name,
      name,
      html_name: name,
      selector: `[name="${escapeAttr(name)}"]`,
      control: 'input',
      role: 'field',
      data_type: 'unknown',
    });
  }
  return fields;
}

function requestsFromDetails(details: Record<string, unknown>, capturedAt: string): CapturedRequest[] {
  const raw = details.requests;
  if (!Array.isArray(raw)) {
    return [];
  }
  const requests: CapturedRequest[] = [];
  for (const item of raw) {
    if (!isRecord(item) || typeof item.method !== 'string' || typeof item.url !== 'string') {
      continue;
    }
    requests.push({
      method: item.method.toUpperCase(),
      url: redactUrl(item.url),
      resource_type: typeof item.resource_type === 'string' ? item.resource_type : 'xhr',
      ...(typeof item.status === 'number' ? { status: item.status } : {}),
      at: capturedAt,
    });
  }
  return requests;
}

function pageEntryToObservation(
  entry: KnowledgeEntry,
  entityEntries: readonly KnowledgeEntry[],
  capturedAt: string,
): RuntimePageObservation | undefined {
  const details = isRecord(entry.details) ? entry.details : {};
  const url = typeof details.url === 'string' ? details.url : (entry.sources[0]?.locator ?? '');
  if (url.trim().length === 0) {
    return undefined;
  }
  const forms = Array.isArray(details.forms) ? details.forms : [];
  const fieldNames: string[] = [];
  for (const form of forms) {
    if (isRecord(form) && Array.isArray(form.fields)) {
      fieldNames.push(...asStringArray(form.fields));
    }
  }
  const tables: Array<{ headers: string[]; rowCount: number }> = [];
  if (Array.isArray(details.tables)) {
    for (const table of details.tables) {
      if (isRecord(table) && Array.isArray(table.headers)) {
        tables.push({
          headers: asStringArray(table.headers),
          rowCount: typeof table.rowCount === 'number' ? table.rowCount : 0,
        });
      }
    }
  }
  if (tables.length === 0) {
    for (const entity of entityEntries) {
      const entityDetails = isRecord(entity.details) ? entity.details : {};
      if (entityDetails.page_id === entry.id && Array.isArray(entityDetails.headers)) {
        tables.push({
          headers: asStringArray(entityDetails.headers),
          rowCount: typeof entityDetails.row_count === 'number' ? entityDetails.row_count : 0,
        });
      }
    }
  }
  const tags = Array.isArray(entry.tags) ? entry.tags : [];
  const menuTag = tags.find((tag) => typeof tag === 'string' && tag !== 'gap' && tag.length > 0);
  const depth = typeof details.depth === 'number' ? details.depth : 0;
  const links: Array<{ text: string; href: string }> = [];
  if (Array.isArray(details.links)) {
    for (const link of details.links) {
      if (isRecord(link) && typeof link.text === 'string' && typeof link.href === 'string') {
        links.push({ text: link.text, href: link.href });
      }
    }
  }
  return {
    url,
    title: entry.title,
    headings: asStringArray(details.headings),
    breadcrumbs: [],
    menu_path: menuTag !== undefined && depth > 0 ? [menuTag] : [],
    form_fields: formFieldsFromNames(fieldNames),
    tables,
    links,
    requests: requestsFromDetails(details, capturedAt),
    state: 'unknown',
    verified: true,
    depth,
  };
}

function gapSeverityForExploreGap(title: string, blocking: boolean): Gap['severity'] {
  if (blocking) {
    return 'blocking';
  }
  if (/上限|预算|跳过|无法|失败|异常|超时|未|不完整/.test(title)) {
    return 'degrading';
  }
  return 'info';
}

function gapDraftFromExploreGap(
  gap: { id?: string; title: string; blocking: boolean },
  summaries: ReadonlyMap<string, string>,
): GapLike {
  const summary = gap.id !== undefined ? summaries.get(gap.id) : undefined;
  const blocking = gap.blocking;
  return makeGap(
    blocking ? 'exploration_blocked' : 'exploration_gap',
    gapSeverityForExploreGap(gap.title, blocking),
    'environment',
    summary !== undefined ? `${gap.title}：${summary}` : gap.title,
    blocking
      ? '探索被阻断，部分页面与字段缺失，模型仅能基于已有证据推断'
      : '探索未覆盖全部页面，模型质量受限于已观察范围',
    { needed_from: '环境/任务方' },
  );
}

export function runtimeFromExplore(input: ExploreEvidenceInput): RuntimeEvidenceResult {
  const limits = input.limits ?? {};
  const maxPages = limits.maxPages ?? 100;
  const maxFieldsPerPage = limits.maxFieldsPerPage ?? 50;
  const maxRequestsPerPage = limits.maxRequestsPerPage ?? 50;
  const gaps: GapLike[] = [];
  const entries = input.entries ?? [];
  const pageEntriesById = new Map<string, KnowledgeEntry>();
  const entityEntries: KnowledgeEntry[] = [];
  const gapSummaries = new Map<string, string>();
  for (const entry of entries) {
    if (entry.type === 'page') {
      pageEntriesById.set(entry.id, entry);
    } else if (entry.type === 'entity') {
      entityEntries.push(entry);
    } else if (entry.type === 'gap') {
      gapSummaries.set(entry.id, entry.summary);
    }
  }
  const order = input.run?.explore?.pages.map((page) => page.knowledge_id);
  let pageEntries: KnowledgeEntry[];
  if (order !== undefined && order.length > 0) {
    pageEntries = order
      .map((id) => pageEntriesById.get(id))
      .filter((entry): entry is KnowledgeEntry => entry !== undefined);
  } else {
    pageEntries = Array.from(pageEntriesById.values());
  }
  if (pageEntries.length > maxPages) {
    gaps.push(
      makeGap(
        'exploration_truncated',
        'degrading',
        'environment',
        `运行时观察页面数 ${pageEntries.length} 超过上限 ${maxPages}，仅保留前 ${maxPages} 个`,
        '未纳入的页面不会进入模型，需提高页面预算后重跑',
      ),
    );
    pageEntries = pageEntries.slice(0, maxPages);
  }
  const capturedAt = nowIso(input.now ?? new Date());
  const pages: RuntimePageObservation[] = [];
  for (const entry of pageEntries) {
    const page = pageEntryToObservation(entry, entityEntries, capturedAt);
    if (page === undefined) {
      continue;
    }
    const formFields = page.form_fields ?? [];
    if (formFields.length > maxFieldsPerPage) {
      page.form_fields = formFields.slice(0, maxFieldsPerPage);
      gaps.push(
        makeGap(
          'fields_truncated',
          'degrading',
          'environment',
          `页面 ${page.url} 的字段数 ${formFields.length} 超过上限 ${maxFieldsPerPage}`,
          '部分表单字段不会进入模型',
        ),
      );
    }
    const requests = page.requests ?? [];
    if (requests.length > maxRequestsPerPage) {
      page.requests = requests.slice(0, maxRequestsPerPage);
      gaps.push(
        makeGap(
          'requests_truncated',
          'degrading',
          'environment',
          `页面 ${page.url} 的请求捕获数 ${requests.length} 超过上限 ${maxRequestsPerPage}`,
          '部分接口请求不会进入模型',
        ),
      );
    }
    pages.push(page);
  }

  const navItems: RuntimeNavItem[] = [];
  const navEdges: RuntimeNavEdge[] = [];
  for (const page of pages) {
    const href = page.url;
    const pathname = (() => {
      try {
        return new URL(href).pathname || '/';
      } catch {
        return href;
      }
    })();
    const label = page.menu_path?.[0] ?? page.title ?? pathname;
    const reachableBy = (page.depth ?? 0) === 0 || (page.menu_path ?? []).length === 0 ? 'url' : 'menu_click';
    navItems.push({
      label,
      href,
      page_url: page.url,
      menu_path: page.menu_path ?? [],
      selectors: [`a[href="${escapeAttr(pathname)}"]`],
      reachable_by: reachableBy,
      verified: page.verified !== false,
    });
  }
  for (const entry of pageEntries) {
    const details = isRecord(entry.details) ? entry.details : {};
    const from = typeof details.discovered_from === 'string' ? details.discovered_from : undefined;
    const to = typeof details.url === 'string' ? details.url : entry.sources[0]?.locator;
    if (from === undefined || to === undefined || from === to) {
      continue;
    }
    if (!pages.some((page) => page.url === from || page.url === to)) {
      continue;
    }
    const pathname = (() => {
      try {
        return new URL(to).pathname || '/';
      } catch {
        return to;
      }
    })();
    navEdges.push({
      from_url: from,
      to_url: to,
      action: 'click',
      label: entry.title,
      selector: `a[href="${escapeAttr(pathname)}"]`,
      verified: true,
    });
  }

  const collectionGaps: Array<{ id?: string; title: string; blocking: boolean }> = [];
  if (input.collection !== undefined) {
    collectionGaps.push(...input.collection.gaps);
  } else if (input.run?.explore !== undefined) {
    collectionGaps.push(...input.run.explore.gaps);
  }
  for (const collectionGap of collectionGaps) {
    gaps.push(gapDraftFromExploreGap(collectionGap, gapSummaries));
  }
  if (input.collection === undefined && input.run?.explore === undefined) {
    for (const [id, summary] of gapSummaries) {
      gaps.push(
        makeGap('exploration_gap', 'info', 'environment', summary || `探索缺口 ${id}`, '探索过程记录了未覆盖项'),
      );
    }
  }
  const blockers = [...(input.collection?.blockers ?? [])];
  for (const blocker of blockers) {
    gaps.push(
      makeGap(
        'exploration_blocked',
        'degrading',
        'environment',
        blocker.message,
        '探索受阻，模型只能依赖已有页面与静态证据',
      ),
    );
  }
  if (input.run?.status === 'blocked' && blockers.length === 0) {
    gaps.push(
      makeGap(
        'exploration_blocked',
        'degrading',
        'environment',
        '运行时探索处于 blocked 状态',
        '模型只能依赖已有页面与静态证据',
      ),
    );
  }
  const observation: RuntimeObservation = {
    ...(input.baseUrl !== undefined ? { base_url: input.baseUrl } : {}),
    pages,
    nav_items: navItems,
    nav_edges: navEdges,
    ...(blockers.length > 0 ? { blockers } : {}),
  };
  if (pages.length === 0) {
    gaps.push(
      makeGap(
        'exploration_unavailable',
        'degrading',
        'environment',
        '运行时探索未产生任何页面',
        '页面与字段只能依赖需求/代码推断，选择器置信度降低',
        { needed_from: '环境/任务方' },
      ),
    );
  }
  return {
    observation,
    gaps,
    sources: runtimeSourcesForPages(pages, input.now ?? new Date()),
  };
}

function normalizeObservationPage(page: RuntimePageObservation): RuntimePageObservation | undefined {
  if (!isRecord(page) || typeof page.url !== 'string' || page.url.trim().length === 0) {
    return undefined;
  }
  const fields = Array.isArray(page.form_fields) ? page.form_fields : [];
  const tables = Array.isArray(page.tables) ? page.tables : [];
  const requests = Array.isArray(page.requests) ? page.requests : [];
  return {
    ...page,
    url: page.url.trim(),
    headings: asStringArray(page.headings),
    breadcrumbs: asStringArray(page.breadcrumbs),
    menu_path: asStringArray(page.menu_path),
    form_fields: fields.filter((field) => isRecord(field) && typeof field.selector === 'string'),
    tables: tables.filter((table) => isRecord(table) && Array.isArray(table.headers)),
    links: Array.isArray(page.links) ? page.links : [],
    requests: requests.filter((request) => isRecord(request) && typeof request.url === 'string'),
    verified: page.verified !== false,
  };
}

function emptyRuntimeResult(gaps: GapLike[]): RuntimeEvidenceResult {
  return {
    observation: { pages: [], nav_items: [], nav_edges: [] },
    gaps,
    sources: [],
  };
}

function normalizeObservationSource(
  raw: Partial<RuntimeObservation> | undefined,
  options: { baseUrl?: string; limits?: RuntimeLimits; now: Date },
): RuntimeEvidenceResult {
  const limits = options.limits ?? {};
  const maxPages = limits.maxPages ?? 100;
  const gaps: GapLike[] = [];
  const rawPages = Array.isArray(raw?.pages) ? raw.pages : [];
  const pages: RuntimePageObservation[] = [];
  for (const page of rawPages) {
    const normalized = normalizeObservationPage(page);
    if (normalized !== undefined) {
      pages.push(normalized);
    }
  }
  let kept = pages;
  if (kept.length > maxPages) {
    kept = kept.slice(0, maxPages);
    gaps.push(
      makeGap(
        'exploration_truncated',
        'degrading',
        'environment',
        `运行时观察页面数 ${pages.length} 超过上限 ${maxPages}`,
        '未纳入的页面不会进入模型',
      ),
    );
  }
  if (raw?.limits?.reached_max_pages === true || raw?.limits?.budget_exhausted === true || raw?.limits?.truncated === true) {
    const reasons: string[] = [];
    if (raw.limits.reached_max_pages === true) reasons.push('达到页面数上限');
    if (raw.limits.budget_exhausted === true) reasons.push('达到时间预算');
    if (raw.limits.truncated === true) reasons.push('探索结果被截断');
    gaps.push(
      makeGap(
        'exploration_incomplete',
        'degrading',
        'environment',
        `探索提前结束：${reasons.join('、')}`,
        '模型覆盖的页面可能不完整',
      ),
    );
  }
  for (const incoming of raw?.gaps ?? []) {
    if (isRecord(incoming)) {
      gaps.push(incoming);
    }
  }
  const blockers = Array.isArray(raw?.blockers) ? raw.blockers : [];
  for (const blocker of blockers) {
    if (isRecord(blocker) && typeof blocker.message === 'string') {
      gaps.push(
        makeGap('exploration_blocked', 'degrading', 'environment', blocker.message, '探索受阻，模型依赖已有证据'),
      );
    }
  }
  if (kept.length === 0) {
    gaps.push(
      makeGap(
        'exploration_unavailable',
        'degrading',
        'environment',
        '运行时观察结果为空',
        '页面与字段只能依赖需求/代码推断',
        { needed_from: '环境/任务方' },
      ),
    );
  }
  const observation: RuntimeObservation = {
    ...(raw?.base_url ?? options.baseUrl ? { base_url: raw?.base_url ?? options.baseUrl } : {}),
    pages: kept,
    nav_items: Array.isArray(raw?.nav_items) ? raw.nav_items : [],
    nav_edges: Array.isArray(raw?.nav_edges) ? raw.nav_edges : [],
    ...(blockers.length > 0 ? { blockers } : {}),
    ...(raw?.limits !== undefined ? { limits: raw.limits } : {}),
  };
  return {
    observation,
    gaps,
    sources: runtimeSourcesForPages(kept, options.now),
  };
}

function entriesFromProject(project: LoadedProject): KnowledgeEntry[] {
  const store = new KnowledgeStore(project);
  return [
    ...store.list({ type: 'page', limit: 500 }),
    ...store.list({ type: 'entity', limit: 500 }),
    ...store.list({ type: 'gap', limit: 500 }),
  ];
}

function isObservationLike(source: RuntimeEvidenceSource): source is RuntimeObservation {
  return !('kind' in source) && Array.isArray((source as RuntimeObservation).pages);
}

export function collectRuntimeEvidence(
  source: RuntimeEvidenceSource | undefined,
  options: { baseUrl?: string; limits?: RuntimeLimits; now?: Date } = {},
): RuntimeEvidenceResult {
  const now = options.now ?? new Date();
  if (source === undefined) {
    return emptyRuntimeResult(
      [
        makeGap(
          'exploration_unavailable',
          'degrading',
          'environment',
          '未提供运行时探索结果',
          '模型仅依赖输入材料与源码索引，页面与字段置信度降低',
          { needed_from: '环境/任务方' },
        ),
      ],
    );
  }
  if (isObservationLike(source)) {
    return normalizeObservationSource(source, { baseUrl: options.baseUrl, limits: options.limits, now });
  }
  if (source.kind === 'observation') {
    return normalizeObservationSource(source.observation, {
      baseUrl: source.baseUrl ?? options.baseUrl,
      limits: options.limits,
      now,
    });
  }
  if (source.kind === 'project') {
    const entries = source.entries ?? entriesFromProject(source.project);
    const baseUrl =
      source.baseUrl ?? source.project.data.environments[0]?.base_url ?? options.baseUrl;
    if (entries.length === 0) {
      return emptyRuntimeResult(
        [
          makeGap(
            'exploration_unavailable',
            'degrading',
            'environment',
            '项目知识库中没有运行时探索页面',
            '请先执行只读探索，模型将先依赖输入材料与源码索引',
            { needed_from: '环境/任务方' },
          ),
        ],
      );
    }
    return runtimeFromExplore({
      entries,
      run: source.run,
      collection: source.collection,
      baseUrl,
      limits: options.limits,
      now,
    });
  }
  return runtimeFromExplore({
    entries: source.entries,
    run: source.run,
    collection: source.collection,
    baseUrl: source.baseUrl ?? options.baseUrl,
    limits: options.limits,
    now,
  });
}

export function buildRuntimeContext(
  observation: RuntimeObservation,
  options: RuntimeContextOptions = {},
): RuntimeContextResult {
  const maxPages = options.maxPages ?? 50;
  const maxFields = options.maxFields ?? 200;
  const maxRequests = options.maxRequests ?? 100;
  const gaps: GapLike[] = [];
  const pages: RuntimeContextPage[] = [];
  const navItems: RuntimeObservationContext['nav_items'] = [];
  const formFields: RuntimeObservationContext['form_fields'] = [];
  const capturedRequests: RuntimeObservationContext['captured_requests'] = [];
  const seenRequests = new Set<string>();
  const pageList = observation.pages.slice(0, maxPages);
  if (observation.pages.length > maxPages) {
    gaps.push(
      makeGap(
        'runtime_context_truncated',
        'degrading',
        'environment',
        `注入 Brain 的页面数超过上限 ${maxPages}（共 ${observation.pages.length} 个）`,
        'Brain 仅看到前若干页面的观察摘要',
      ),
    );
  }
  let fieldsTruncated = false;
  let requestsTruncated = false;
  for (const page of pageList) {
    const fields: RuntimeContextPage['form_fields'] = [];
    for (const field of page.form_fields ?? []) {
      if (formFields.length >= maxFields) {
        fieldsTruncated = true;
        break;
      }
      const label = sanitizeMaterialContent(field.label ?? field.name ?? field.selector);
      const item = {
        label,
        selector: sanitizeMaterialContent(field.selector),
        control: field.control ?? 'input',
        ...(field.name !== undefined ? { name: sanitizeMaterialContent(field.name) } : {}),
      };
      fields.push(item);
      formFields.push({ page_url: redactUrl(page.url), ...item });
    }
    const contextPage: RuntimeContextPage = {
      url: redactUrl(page.url),
      title: sanitizeMaterialContent(page.title ?? ''),
      headings: (page.headings ?? []).slice(0, 8).map((heading) => sanitizeMaterialContent(heading)),
      breadcrumbs: (page.breadcrumbs ?? []).slice(0, 6).map((item) => sanitizeMaterialContent(item)),
      menu_path: (page.menu_path ?? []).slice(0, 6).map((item) => sanitizeMaterialContent(item)),
      form_fields: fields,
      tables: (page.tables ?? []).slice(0, 10).map((table) => ({
        headers: table.headers.slice(0, 12).map((header) => sanitizeMaterialContent(header)),
        row_count: table.rowCount,
      })),
      links: (page.links ?? []).slice(0, 10).map((link) => ({
        text: sanitizeMaterialContent(link.text),
        href: redactUrl(link.href),
      })),
      verified: page.verified !== false,
    };
    pages.push(contextPage);
    const navForPage = (observation.nav_items ?? []).filter(
      (item) => item.page_url === undefined || item.page_url === page.url || item.href === page.url,
    );
    for (const nav of navForPage) {
      navItems.push({
        label: sanitizeMaterialContent(nav.label),
        ...(nav.href !== undefined ? { href: redactUrl(nav.href) } : {}),
        menu_path: (nav.menu_path ?? []).slice(0, 6).map((item) => sanitizeMaterialContent(item)),
        ...(nav.parent_label !== undefined ? { parent: sanitizeMaterialContent(nav.parent_label) } : {}),
        verified: nav.verified !== false,
      });
    }
    for (const request of page.requests ?? []) {
      const url = redactUrl(request.url);
      const key = `${request.method} ${url}`;
      if (seenRequests.has(key)) {
        continue;
      }
      if (capturedRequests.length >= maxRequests) {
        requestsTruncated = true;
        break;
      }
      seenRequests.add(key);
      capturedRequests.push({
        method: request.method,
        url,
        ...(request.status !== undefined ? { status: request.status } : {}),
      });
    }
  }
  if (fieldsTruncated) {
    gaps.push(
      makeGap(
        'runtime_context_truncated',
        'degrading',
        'environment',
        `注入 Brain 的表单字段数超过上限 ${maxFields}`,
        '部分字段未进入 Brain 上下文',
      ),
    );
  }
  if (requestsTruncated) {
    gaps.push(
      makeGap(
        'runtime_context_truncated',
        'degrading',
        'environment',
        `注入 Brain 的接口请求数超过上限 ${maxRequests}`,
        '部分捕获请求未进入 Brain 上下文',
      ),
    );
  }
  return {
    context: { pages, nav_items: navItems, form_fields: formFields, captured_requests: capturedRequests },
    gaps,
    pagesIncluded: pages.length,
    fieldsIncluded: formFields.length,
    requestsIncluded: capturedRequests.length,
  };
}
