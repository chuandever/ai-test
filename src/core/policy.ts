import { configError } from './errors.js';
import type { PolicySpec } from '../types.js';

export type RequestEffect = 'read' | 'write' | 'session';

export interface ClassifyInput {
  method: string;
  url: string;
  policy: PolicySpec;
  loginPath?: string;
}

export interface ClassifyResult {
  effect: RequestEffect;
  reason: string;
  /** 是否命中项目声明的会话/背景请求（长连接握手等）。 */
  background?: boolean;
  /** 命中的项目声明原文；只有声明命中时才写入，供审计追溯。 */
  pattern?: string;
}

/** 只对 POST 生效的三类声明；其余策略字段是文案匹配，不走路径规则。 */
export const POST_DECLARATION_FIELDS = [
  'session_patterns',
  'auth_post_patterns',
  'read_post_patterns',
] as const;

const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export function normalizeText(text: string): string {
  return text.trim().toLowerCase().replace(/\s+/g, ' ');
}

/**
 * 动作文案专用归一化：NFKC + 小写 + 删除全部空白。
 * 页面按钮常见「启 用」以及全角空格变体，不能依赖共享 normalizeText（URL/模式匹配仍要求保留单空格）。
 */
export function normalizeActionText(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\u3000\u00a0]+/gu, '');
}

/**
 * 通用模式匹配：非正则写法按整串子串比较，只适用于文案/说明类匹配。
 * 三类 POST 放行声明必须走 matchPostDeclaration，不接受子串或正则。
 */
export function matchesPattern(value: string, pattern: string): boolean {
  const trimmed = pattern.trim();
  if (!trimmed) {
    return false;
  }
  if (trimmed.length > 2 && trimmed.startsWith('/') && trimmed.endsWith('/')) {
    try {
      return new RegExp(trimmed.slice(1, -1), 'i').test(value);
    } catch {
      return false;
    }
  }
  return normalizeText(value).includes(normalizeText(trimmed));
}

export function matchAny(value: string, patterns: string[]): string | undefined {
  return patterns.find((pattern) => matchesPattern(value, pattern));
}

/**
 * 三类 POST 声明只接受明确的绝对路径：以 / 开头，精确匹配或按路径段前缀匹配。
 * 空串、通配、正则、查询串和站点根一律视为无效——它们会把声明放大成“所有 POST 都放行”，
 * 直接抵消默认只读承诺。
 */
export function normalizePostDeclaration(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('/')) {
    return null;
  }
  if (/[\s*?[\]{}()^$|\\#]/u.test(trimmed)) {
    return null;
  }
  if (trimmed.includes('//')) {
    return null;
  }
  const normalized = trimmed.replace(/\/+$/, '');
  return normalized === '' ? null : normalized;
}

/** 加载期校验：声明非法时直接给出配置错误，不允许静默退化成放行。 */
export function validatePostDeclarations(policy: PolicySpec): void {
  for (const field of POST_DECLARATION_FIELDS) {
    const patterns = policy[field] ?? [];
    for (const pattern of patterns) {
      if (normalizePostDeclaration(pattern) === null) {
        throw configError(
          `policy.${field} 中的声明无效："${pattern}"`,
          '三类 POST 声明只接受明确的绝对路径（如 /api/session/negotiate），支持精确匹配与路径段前缀；不允许空串、通配符、正则、查询串或站点根 /。',
        );
      }
    }
  }
}

function matchesNormalizedPath(pathname: string, declaration: string): boolean {
  const actual = pathname.replace(/\/+$/, '') || '/';
  return actual === declaration || actual.startsWith(`${declaration}/`);
}

/** 按 pathname 做精确/路径段前缀匹配；非法声明不命中任何地址。 */
export function matchesPostDeclaration(value: string, pattern: string): boolean {
  const normalized = normalizePostDeclaration(pattern);
  if (!normalized) {
    return false;
  }
  return matchesNormalizedPath(pathnameOf(value), normalized);
}

export function matchPostDeclaration(value: string, patterns: string[]): string | undefined {
  return patterns.find((pattern) => matchesPostDeclaration(value, pattern));
}

export function pathnameOf(url: string): string {
  try {
    return new URL(url, 'http://placeholder.invalid').pathname;
  } catch {
    return url;
  }
}

export function classifyRequest(input: ClassifyInput): ClassifyResult {
  const method = input.method.toUpperCase();
  if (READ_METHODS.has(method)) {
    return { effect: 'read', reason: `${method} 属于读取方法` };
  }
  const pathname = pathnameOf(input.url);
  if (input.loginPath && method === 'POST' && pathname === input.loginPath) {
    return { effect: 'session', reason: '登录动作期间的会话请求' };
  }
  // 认证/只读声明仅对 POST 生效：路径命中不能替代方法门禁，
  // 否则同一路径上的 PUT/PATCH/DELETE 会被误判为读取并放行。
  if (method === 'POST') {
    const auth = matchPostDeclaration(input.url, input.policy.auth_post_patterns);
    if (auth) {
      return { effect: 'session', reason: '项目声明的认证接口', pattern: auth };
    }
    const session = matchPostDeclaration(input.url, input.policy.session_patterns ?? []);
    if (session) {
      return {
        effect: 'session',
        reason: '项目声明的会话/背景请求',
        background: true,
        pattern: session,
      };
    }
    const read = matchPostDeclaration(input.url, input.policy.read_post_patterns);
    if (read) {
      return { effect: 'read', reason: '项目声明的只读 POST 接口', pattern: read };
    }
    return { effect: 'write', reason: `${method} 可能修改数据，未声明为只读` };
  }
  const declared =
    matchPostDeclaration(input.url, input.policy.auth_post_patterns) ??
    matchPostDeclaration(input.url, input.policy.read_post_patterns);
  return {
    effect: 'write',
    reason: declared
      ? `${method} 不属于读取方法，项目声明仅对 POST 生效`
      : `${method} 可能修改数据，未声明为只读`,
  };
}

export function isSameSite(url: string, allowedHosts: string[]): boolean {
  if (allowedHosts.length === 0) {
    return false;
  }
  try {
    const hostname = new URL(url).hostname.toLowerCase();
    return allowedHosts.some((host) => host.toLowerCase() === hostname);
  } catch {
    return false;
  }
}

export function isBlockedActionText(text: string, policy: PolicySpec): boolean {
  if (!text.trim()) {
    return false;
  }
  const normalized = normalizeActionText(text);
  return policy.blocked_action_texts.some((blocked) =>
    normalized.includes(normalizeActionText(blocked)),
  );
}

export function isExcludedLinkText(text: string, policy: PolicySpec): boolean {
  if (!text.trim()) {
    return false;
  }
  const normalized = normalizeText(text);
  return policy.exclude_link_texts.some((excluded) => normalized.includes(normalizeText(excluded)));
}

export interface LinkSafetyInput {
  href: string;
  baseUrl: string;
  allowedHosts: string[];
  text: string;
  policy: PolicySpec;
}

export interface LinkSafetyResult {
  allowed: boolean;
  url?: string;
  reason?: string;
}

export function checkLink(input: LinkSafetyInput): LinkSafetyResult {
  const trimmed = input.href.trim();
  if (!trimmed || trimmed.startsWith('#')) {
    return { allowed: false, reason: '空链接或页内锚点' };
  }
  const lowered = trimmed.toLowerCase();
  if (lowered.startsWith('javascript:') || lowered.startsWith('mailto:') || lowered.startsWith('tel:')) {
    return { allowed: false, reason: '非页面链接' };
  }
  let absolute: URL;
  try {
    absolute = new URL(trimmed, input.baseUrl);
  } catch {
    return { allowed: false, reason: '无法解析链接' };
  }
  if (absolute.protocol !== 'http:' && absolute.protocol !== 'https:') {
    return { allowed: false, reason: '非 http/https 链接' };
  }
  if (!isSameSite(absolute.toString(), input.allowedHosts)) {
    return { allowed: false, reason: '域名不在白名单内' };
  }
  if (isExcludedLinkText(input.text, input.policy)) {
    return { allowed: false, reason: '链接文案属于排除项（如退出登录）' };
  }
  if (isBlockedActionText(input.text, input.policy)) {
    return { allowed: false, reason: '链接文案属于写操作' };
  }
  absolute.hash = '';
  return { allowed: true, url: absolute.toString() };
}

export function normalizeUrlKey(url: string): string {
  try {
    const parsed = new URL(url);
    parsed.hash = '';
    const pathname = parsed.pathname.replace(/\/+$/, '') || '/';
    const search = parsed.search ? parsed.search : '';
    return `${parsed.hostname}${pathname}${search}`;
  } catch {
    return url.replace(/#.*$/, '').replace(/\/+$/, '');
  }
}

export function urlPathKey(url: string): string {
  return pathnameOf(url).replace(/\/+$/, '') || '/';
}

/** 本次运行实际生效的 POST 声明快照，写入结果供报告与追溯使用。 */
export function effectiveDeclarations(policy: PolicySpec): {
  session_patterns: string[];
  auth_post_patterns: string[];
  read_post_patterns: string[];
} {
  return {
    session_patterns: [...(policy.session_patterns ?? [])],
    auth_post_patterns: [...policy.auth_post_patterns],
    read_post_patterns: [...policy.read_post_patterns],
  };
}