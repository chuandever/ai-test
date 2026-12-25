import { sha256Hex, shortHash8 } from '../contracts/loader.js';
import { slugify } from '../core/fsx.js';
import type { PageIdentityCard } from '../contracts/types.js';

export interface KeySelector {
  selector: string;
  role: string;
  note?: string;
}

export interface PageFieldLike {
  label?: string;
  name?: string;
  html_name?: string;
  selector?: string;
  control?: string;
  required?: boolean | null;
}

export type RouteKind = 'static' | 'list' | 'detail' | 'form' | 'dashboard' | 'other';

export interface PageIdentityInput {
  url?: string;
  urlPattern?: string;
  baseUrl?: string;
  title?: string;
  headings?: string[];
  menuPath?: string[];
  breadcrumbs?: string[];
  keySelectors?: KeySelector[];
  fields?: PageFieldLike[];
  tables?: Array<{ headers: string[]; rowCount: number }>;
  state?: 'view' | 'edit' | 'unknown';
  disambiguator?: string;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function normalizeSegment(segment: string): string {
  if (segment.startsWith(':')) {
    const name = segment.slice(1).replace(/[^A-Za-z0-9_]/g, '');
    return `:${name.length > 0 ? name : 'id'}`;
  }
  if (/^\d+$/.test(segment) || UUID_PATTERN.test(segment) || /^[0-9a-f]{16,}$/i.test(segment)) {
    return ':id';
  }
  return segment;
}

/** 把具体 URL 归约为稳定模式：去掉 origin/query/hash，把数字与 UUID 路径段替换为 :id。 */
export function normalizeUrlPattern(rawUrl: string, baseUrl?: string): string {
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0) {
    return '/';
  }
  let pathname: string;
  if (/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(trimmed)) {
    try {
      pathname = new URL(trimmed).pathname;
    } catch {
      pathname = trimmed;
    }
  } else if (baseUrl !== undefined) {
    try {
      pathname = new URL(trimmed, baseUrl).pathname;
    } catch {
      pathname = trimmed.split(/[?#]/)[0] ?? trimmed;
    }
  } else {
    pathname = trimmed.split(/[?#]/)[0] ?? trimmed;
  }
  const segments = pathname
    .split('/')
    .filter((segment) => segment.length > 0)
    .map(normalizeSegment);
  return segments.length === 0 ? '/' : `/${segments.join('/')}`;
}

function originOf(rawUrl: string | undefined, baseUrl: string | undefined): string {
  const candidate = rawUrl !== undefined && rawUrl.trim().length > 0 ? rawUrl.trim() : baseUrl;
  if (candidate === undefined || candidate.trim().length === 0) {
    return '';
  }
  try {
    return new URL(candidate, baseUrl).origin;
  } catch {
    return '';
  }
}

export function menuPathSignature(menuPath: readonly string[] | undefined): string {
  return (menuPath ?? [])
    .map((item) => item.trim())
    .filter((item) => item.length > 0)
    .join('>');
}

export function breadcrumbSignature(breadcrumbs: readonly string[] | undefined): string {
  return (breadcrumbs ?? [])
    .map((item) => item.trim())
    .filter((item) => item.length > 0)
    .join('>');
}

/** 字段指纹对字段顺序不敏感；空字段集得到空串哈希的前 12 位。 */
export function fieldSignatureHash(fields: readonly PageFieldLike[] | undefined): string {
  if (fields === undefined || fields.length === 0) {
    return sha256Hex('').slice(0, 12);
  }
  const entries = fields
    .map((field) =>
      [
        field.label ?? '',
        field.name ?? field.html_name ?? '',
        field.control ?? '',
        field.required === true ? '1' : field.required === false ? '0' : '?',
        field.selector ?? '',
      ].join('|'),
    )
    .sort();
  return sha256Hex(entries.join('\n')).slice(0, 12);
}

function lastStaticSegment(urlPattern: string): string {
  const segments = urlPattern.split('/').filter((segment) => segment.length > 0 && !segment.startsWith(':'));
  const last = segments[segments.length - 1];
  return last === undefined || last.length === 0 ? 'root' : last;
}

/** 页面 ID 只由 origin、URL 模式与菜单路径签名决定，标题或字段变化不会改变 ID。 */
export function computePageId(input: {
  url?: string;
  urlPattern?: string;
  baseUrl?: string;
  menuPath?: string[];
}): string {
  const urlPattern = input.urlPattern ?? normalizeUrlPattern(input.url ?? '/', input.baseUrl);
  const origin = originOf(input.url, input.baseUrl);
  const slug = slugify(lastStaticSegment(urlPattern), 'page').slice(0, 24);
  const seed = `${origin}|${urlPattern}|${menuPathSignature(input.menuPath)}`;
  return `pg-${slug}-${shortHash8(seed)}`;
}

export function resolveKeySelectors(
  keySelectors: readonly KeySelector[] | undefined,
  fields: readonly PageFieldLike[] | undefined,
): KeySelector[] {
  const result: KeySelector[] = [];
  const seen = new Set<string>();
  const push = (item: KeySelector): void => {
    const selector = item.selector.trim();
    if (selector.length === 0 || seen.has(selector)) {
      return;
    }
    seen.add(selector);
    const role = item.role.trim().length > 0 ? item.role.trim() : 'element';
    result.push({
      selector,
      role,
      ...(item.note !== undefined && item.note.trim().length > 0 ? { note: item.note.trim() } : {}),
    });
  };
  for (const item of keySelectors ?? []) {
    push(item);
  }
  if (result.length === 0) {
    for (const field of fields ?? []) {
      if (field.selector === undefined) {
        continue;
      }
      push({
        selector: field.selector,
        role: 'field',
        ...(field.label !== undefined && field.label.trim().length > 0 ? { note: field.label.trim() } : {}),
      });
    }
  }
  return result.slice(0, 20);
}

export function inferRouteKind(input: PageIdentityInput): RouteKind {
  const urlPattern = input.urlPattern ?? normalizeUrlPattern(input.url ?? '/', input.baseUrl);
  const text = `${input.title ?? ''} ${(input.headings ?? []).join(' ')}`.toLowerCase();
  const fieldCount = input.fields?.length ?? 0;
  if (
    input.state === 'edit' ||
    /(?:^|\/)(?:login|signin|register|settings)(?:\/|$)/.test(urlPattern) ||
    /登录|注册|编辑|新建|设置|创建|login|signin|register|edit|create|settings|form/.test(text)
  ) {
    if (fieldCount > 0 || /登录|login|form|设置|settings|注册|register/.test(`${text} ${urlPattern}`)) {
      return 'form';
    }
  }
  if (/(?:^|\/):id(?:\/|$)/.test(urlPattern) || /详情|detail/.test(text)) {
    if (fieldCount > 0 || input.state === 'edit') {
      return 'form';
    }
    return 'detail';
  }
  if ((input.tables?.length ?? 0) > 0 || /列表|list/.test(text) || /(?:^|\/)(?:list|items|users|articles)$/.test(urlPattern)) {
    return 'list';
  }
  if (fieldCount > 0) {
    return 'form';
  }
  if (urlPattern === '/' || urlPattern === '/app' || /dashboard|overview|home|首页|总览/.test(`${text} ${urlPattern}`)) {
    return 'dashboard';
  }
  return 'other';
}

/** 同名/同模式页面用菜单路径、面包屑、主标题与关键选择器指纹构造消歧说明。 */
export function buildDisambiguator(input: PageIdentityInput): string {
  const urlPattern = input.urlPattern ?? normalizeUrlPattern(input.url ?? '/', input.baseUrl);
  const menuPath = (input.menuPath ?? []).map((item) => item.trim()).filter((item) => item.length > 0);
  const breadcrumbs = (input.breadcrumbs ?? []).map((item) => item.trim()).filter((item) => item.length > 0);
  const title = (input.title ?? input.headings?.[0] ?? urlPattern).trim() || urlPattern;
  const selectors = resolveKeySelectors(input.keySelectors, input.fields).map((item) => item.selector);
  const parts: string[] = [];
  if (menuPath.length > 0) {
    parts.push(`菜单路径「${menuPath.join('>')}」`);
  }
  if (breadcrumbs.length > 0) {
    parts.push(`面包屑「${breadcrumbs.join('>')}」`);
  }
  parts.push(`标题「${title}」`);
  if (selectors.length > 0) {
    parts.push(`选择器指纹 ${shortHash8(selectors.join('|'))}`);
  } else {
    parts.push(`字段指纹 ${fieldSignatureHash(input.fields).slice(0, 8)}`);
  }
  return parts.join(' + ');
}

export function buildPageIdentityCard(input: PageIdentityInput): PageIdentityCard {
  const urlPattern = input.urlPattern ?? normalizeUrlPattern(input.url ?? '/', input.baseUrl);
  const menuPath = (input.menuPath ?? []).map((item) => item.trim()).filter((item) => item.length > 0);
  const breadcrumbs = (input.breadcrumbs ?? []).map((item) => item.trim()).filter((item) => item.length > 0);
  const title = (input.title ?? input.headings?.[0] ?? urlPattern).trim() || urlPattern;
  const card: PageIdentityCard = {
    page_id: computePageId({ url: input.url, urlPattern, baseUrl: input.baseUrl, menuPath }),
    url_pattern: urlPattern,
    title,
    breadcrumb_signature: breadcrumbSignature(breadcrumbs),
    menu_path_signature: menuPathSignature(menuPath),
    key_selectors: resolveKeySelectors(input.keySelectors, input.fields),
    field_signature_hash: fieldSignatureHash(input.fields),
    state: input.state ?? 'unknown',
  };
  if (input.disambiguator !== undefined && input.disambiguator.trim().length > 0) {
    card.disambiguator = input.disambiguator.trim();
  }
  return card;
}

/**
 * 为一批页面生成身份证；共享标题或 URL 模式时自动补 disambiguator，
 * 互不冲突的页面保留调用方显式提供的消歧说明（如有）。
 */
export function assignPageIdentityCards(pages: readonly PageIdentityInput[]): PageIdentityCard[] {
  const cards = pages.map((page) => buildPageIdentityCard(page));
  const titleCounts = new Map<string, number>();
  const patternCounts = new Map<string, number>();
  for (const card of cards) {
    const titleKey = card.title.trim().toLowerCase();
    titleCounts.set(titleKey, (titleCounts.get(titleKey) ?? 0) + 1);
    patternCounts.set(card.url_pattern, (patternCounts.get(card.url_pattern) ?? 0) + 1);
  }
  return cards.map((card, index) => {
    const page = pages[index];
    if (page === undefined) {
      return card;
    }
    const titleKey = card.title.trim().toLowerCase();
    const collision = (titleCounts.get(titleKey) ?? 0) > 1 || (patternCounts.get(card.url_pattern) ?? 0) > 1;
    if (collision && card.disambiguator === undefined) {
      return { ...card, disambiguator: buildDisambiguator(page) };
    }
    return card;
  });
}
