import { AitestError, errorMessage } from '../core/errors.js';
import {
  defaultReasonCodeForErrorCode,
  exitCodeForErrorCode,
  isErrorCode,
  isReasonCode,
} from './errorRegistry.js';
import type { ErrorCodeV1, ReasonCode } from './errorRegistry.js';

export interface V1ErrorOptions {
  reasonCode?: ReasonCode | null;
  hint?: string;
  details?: Record<string, unknown>;
  retryable?: boolean;
}

/** 契约 v1 错误：带错误码、稳定原因码与退出码映射。 */
export class V1Error extends Error {
  readonly code: ErrorCodeV1;
  readonly reasonCode: ReasonCode | null;
  readonly hint?: string;
  readonly details?: Record<string, unknown>;
  readonly retryable: boolean;

  constructor(code: ErrorCodeV1, message: string, options: V1ErrorOptions = {}) {
    super(message);
    this.name = 'V1Error';
    this.code = code;
    this.reasonCode = options.reasonCode ?? defaultReasonCodeForErrorCode(code) ?? null;
    this.hint = options.hint;
    this.details = options.details;
    this.retryable = options.retryable ?? false;
  }
}

export class BrainError extends V1Error {
  constructor(code: ErrorCodeV1, message: string, options: V1ErrorOptions = {}) {
    super(code, message, options);
    this.name = 'BrainError';
  }
}

export function isV1Error(value: unknown): value is V1Error {
  return value instanceof V1Error;
}

export function exitCodeForV1Error(error: V1Error): number {
  return exitCodeForErrorCode(error.code);
}

/** 将 v0.6.0 错误适配到 v1 错误体系，保留稳定原因码。 */
export function fromAitestError(error: AitestError): V1Error {
  const rawReason = error.details?.reason_code;
  const reasonCode = isReasonCode(rawReason) ? rawReason : null;
  const code: ErrorCodeV1 = isErrorCode(error.code) ? error.code : 'FAILED';
  return new V1Error(code, error.message, {
    reasonCode,
    hint: error.hint,
    details: error.details,
  });
}

export function toV1Error(error: unknown): V1Error {
  if (error instanceof V1Error) {
    return error;
  }
  if (error instanceof AitestError) {
    return fromAitestError(error);
  }
  return new V1Error('FAILED', errorMessage(error), {
    reasonCode: 'internal_error',
    details: { cause: errorMessage(error) },
  });
}
