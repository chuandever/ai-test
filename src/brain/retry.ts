import { BrainError } from '../contracts/errors.js';
import type { V1ErrorOptions } from '../contracts/errors.js';
import type { ErrorCodeV1 } from '../contracts/errorRegistry.js';

export const RETRYABLE_BRAIN_CODES: ReadonlySet<ErrorCodeV1> = new Set<ErrorCodeV1>([
  'BRAIN_TIMEOUT',
  'BRAIN_RATE_LIMITED',
  'BRAIN_UNAVAILABLE',
  'BRAIN_SCHEMA_INVALID',
  'BRAIN_SEMANTIC_INVALID',
]);

export function isRetryableBrainError(error: unknown): boolean {
  return error instanceof BrainError && error.retryable && RETRYABLE_BRAIN_CODES.has(error.code);
}

export const RETRY_BASE_DELAY_MS = 500;
export const RETRY_MAX_DELAY_MS = 30_000;

/**
 * 重试等待时间：网络/限流按 500ms × 2^(attempt-1) 递增，并遵守 Retry-After（上限 30s）。
 */
export function computeRetryDelayMs(
  attempt: number,
  retryAfterMs?: number,
  baseDelayMs: number = RETRY_BASE_DELAY_MS,
  maxDelayMs: number = RETRY_MAX_DELAY_MS,
): number {
  const exponential = baseDelayMs * 2 ** Math.max(0, attempt - 1);
  if (retryAfterMs === undefined || retryAfterMs === null || Number.isNaN(retryAfterMs)) {
    return Math.min(exponential, maxDelayMs);
  }
  const honored = Math.min(Math.max(0, retryAfterMs), maxDelayMs);
  return Math.min(Math.max(exponential, honored), maxDelayMs);
}

export function parseRetryAfter(value: string | null | undefined, nowMs: number = Date.now()): number | undefined {
  if (value === null || value === undefined) {
    return undefined;
  }
  const trimmed = value.trim();
  if (trimmed === '') {
    return undefined;
  }
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    return Math.round(Number(trimmed) * 1000);
  }
  const timestamp = Date.parse(trimmed);
  if (Number.isNaN(timestamp)) {
    return undefined;
  }
  return Math.max(0, timestamp - nowMs);
}

export interface BrainTransportErrorOptions extends V1ErrorOptions {
  retryAfterMs?: number;
  httpStatus?: number;
}

/** 传输层错误：可附带 Retry-After 与 HTTP 状态码，供重试策略使用。 */
export class BrainTransportError extends BrainError {
  readonly retryAfterMs?: number;
  readonly httpStatus?: number;

  constructor(code: ErrorCodeV1, message: string, options: BrainTransportErrorOptions = {}) {
    const details = { ...(options.details ?? {}) };
    if (options.httpStatus !== undefined) {
      details.http_status = options.httpStatus;
    }
    super(code, message, { ...options, details });
    this.name = 'BrainTransportError';
    this.retryAfterMs = options.retryAfterMs;
    this.httpStatus = options.httpStatus;
  }
}

export function retryAfterMsOf(error: unknown): number | undefined {
  return error instanceof BrainTransportError ? error.retryAfterMs : undefined;
}
