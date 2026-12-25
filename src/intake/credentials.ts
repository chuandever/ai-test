import { isSensitiveUrlKey, redactDeep, redactUrl } from '../core/redact.js';
import { V1Error } from '../contracts/errors.js';

const SECRET_REF_PATTERN = /^(?:env:[A-Za-z_][A-Za-z0-9_]*|file:[^#]+#[^#]+)$/;

export function isBundleSecretRef(value: unknown): value is string {
  return typeof value === 'string' && SECRET_REF_PATTERN.test(value);
}

/** 校验凭据只能以 env:/file: 引用出现，明文或非法引用直接拒绝。 */
export function assertCredentialRef(value: unknown, field: string): string {
  if (!isBundleSecretRef(value)) {
    throw new V1Error('INPUT_INVALID', `凭据引用不合法（${field}）：只允许 env:变量名 或 file:路径#键名`, {
      reasonCode: 'validation_failed',
      hint: '不要在输入中写入明文密码或令牌；改用 env: 或 file: 引用',
      details: { field },
    });
  }
  return value;
}

export function validateCredentialRefs(
  refs: { username?: unknown; password?: unknown } | undefined,
  baseField: string,
): void {
  if (refs === undefined) {
    return;
  }
  if (typeof refs !== 'object' || refs === null || Array.isArray(refs)) {
    throw new V1Error('INPUT_INVALID', `凭据引用块格式不正确（${baseField}）`, {
      reasonCode: 'validation_failed',
      details: { field: baseField },
    });
  }
  if (refs.username !== undefined && refs.username !== null) {
    assertCredentialRef(refs.username, `${baseField}.username`);
  }
  if (refs.password !== undefined && refs.password !== null) {
    assertCredentialRef(refs.password, `${baseField}.password`);
  }
}

export type UnsafeUrlReason = 'userinfo' | 'query';

/** 检测 URL 中明文凭据：userinfo 或敏感查询参数。解析失败返回 undefined。 */
export function unsafeUrlReason(raw: string, base?: string): UnsafeUrlReason | undefined {
  try {
    const url = base === undefined ? new URL(raw) : new URL(raw, base);
    if (url.username !== '' || url.password !== '') {
      return 'userinfo';
    }
    for (const key of url.searchParams.keys()) {
      if (isSensitiveUrlKey(key)) {
        return 'query';
      }
    }
  } catch {
    return undefined;
  }
  return undefined;
}

/** 材料定位符落盘前脱敏：移除 URL userinfo，并遮蔽敏感查询参数。 */
export function sanitizeLocator(locator: string): string {
  const trimmed = locator.trim();
  if (/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(trimmed)) {
    try {
      const url = new URL(trimmed);
      if (url.username !== '' || url.password !== '') {
        url.username = '';
        url.password = '';
        return redactUrl(url.toString());
      }
    } catch {
      return redactUrl(trimmed);
    }
    return redactUrl(trimmed);
  }
  return trimmed;
}

function hasSensitiveKeyValuePattern(text: string): boolean {
  for (const match of text.matchAll(/(?:^|[?&#\s;,])([^=&#\s;,"']+)=/g)) {
    const key = match[1];
    if (key !== undefined && isSensitiveUrlKey(key)) {
      return true;
    }
  }
  return false;
}

/** 校验端点类字段（登录路径、成功标记、重置脚本引用等）不得携带明文凭据。 */
export function assertSafeEndpointValue(value: unknown, field: string): void {
  if (typeof value !== 'string') {
    return;
  }
  const reason = unsafeUrlReason(value, 'http://placeholder.local') ??
    (hasSensitiveKeyValuePattern(value) ? 'query' : undefined);
  if (reason !== undefined) {
    throw new V1Error('INPUT_INVALID', `${field} 不得包含凭据（${reason}）`, {
      reasonCode: 'validation_failed',
      details: { field },
    });
  }
}

/** 文本字段落盘/入模前脱敏：移除 URL userinfo，并遮蔽查询参数与敏感 JSON 字段。 */
export function sanitizeText(text: string): string {
  const stripped = text.replace(/[A-Za-z][A-Za-z0-9+.-]*:\/\/[^\s)"'`<>|]+/g, (match) => sanitizeLocator(match));
  return redactDeep(stripped);
}
