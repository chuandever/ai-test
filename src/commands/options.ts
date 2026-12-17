import { usageError } from '../core/errors.js';

export function optionalPositiveInt(value: unknown, flag: string): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== 'string' || !/^\d+$/.test(value.trim())) {
    throw usageError(`${flag} 需要正整数`, `示例：${flag} 5`);
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw usageError(`${flag} 需要正整数`, `示例：${flag} 5`);
  }
  return parsed;
}

export function optionalPositiveNumber(value: unknown, flag: string): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== 'string' || value.trim() === '') {
    throw usageError(`${flag} 需要正数`, `示例：${flag} 30`);
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw usageError(`${flag} 需要正数`, `示例：${flag} 30`);
  }
  return parsed;
}

export function optionalEnum<T extends string>(
  value: unknown,
  allowed: readonly T[],
  flag: string,
): T | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) {
    throw usageError(`${flag} 取值不合法：${String(value)}`, `可选：${allowed.join(' / ')}`);
  }
  return value as T;
}