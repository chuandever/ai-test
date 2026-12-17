import type { CapabilityRequestSpec, HttpMethod } from '../types.js';

export const HTTP_METHODS: HttpMethod[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];

/** 只读/校验请求允许的方法：check 类请求不得携带写方法。 */
export const READ_ONLY_METHODS: HttpMethod[] = ['GET', 'HEAD', 'OPTIONS'];

export type RawRecord = Record<string, unknown>;

export function asRecord(value: unknown): RawRecord {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as RawRecord)
    : {};
}

export function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

export function asStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    : [];
}

export function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

export function asBoolean(value: unknown, fallback = false): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

export function parseMethod(
  value: unknown,
  errors: string[],
  context: string,
  fallback?: HttpMethod,
): HttpMethod | undefined {
  if (value === undefined && fallback) {
    return fallback;
  }
  if (typeof value !== 'string' || !(HTTP_METHODS as string[]).includes(value.toUpperCase())) {
    errors.push(`${context} 的 method 必须是 ${HTTP_METHODS.join('/')}`);
    return undefined;
  }
  return value.toUpperCase() as HttpMethod;
}

export function parseStringMap(
  value: unknown,
  errors: string[],
  context: string,
): Record<string, string> | undefined {
  if (value === undefined) {
    return undefined;
  }
  const record = asRecord(value);
  const result: Record<string, string> = {};
  for (const [key, item] of Object.entries(record)) {
    if (typeof item !== 'string') {
      errors.push(`${context}.${key} 必须是字符串`);
      continue;
    }
    result[key] = item;
  }
  return result;
}

export function parseRequest(
  value: unknown,
  errors: string[],
  context: string,
  options: { defaultMethod?: HttpMethod; readOnly?: boolean } = {},
): CapabilityRequestSpec | undefined {
  if (value === undefined) {
    return undefined;
  }
  const record = asRecord(value);
  const rawPath = asString(record.path);
  if (!rawPath) {
    errors.push(`${context} 需要 path`);
  }
  const method = parseMethod(record.method, errors, context, options.defaultMethod ?? 'GET');
  if (method && options.readOnly && !READ_ONLY_METHODS.includes(method)) {
    errors.push(
      `${context} 只允许只读方法 ${READ_ONLY_METHODS.join('/')}，实际 ${method}；校验类请求不得执行写操作`,
    );
  }
  if (!rawPath || !method) {
    return undefined;
  }
  return {
    method,
    path: rawPath,
    headers: parseStringMap(record.headers, errors, `${context}.headers`),
    body: record.body,
    query: parseStringMap(record.query, errors, `${context}.query`),
  };
}