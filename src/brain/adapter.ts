import { BrainError, V1Error, toV1Error } from '../contracts/errors.js';
import type { V1ErrorOptions } from '../contracts/errors.js';
import type { ErrorCodeV1, ReasonCode } from '../contracts/errorRegistry.js';
import { nowIso } from '../core/fsx.js';
import type {
  BrainBackend,
  BrainBackendInfo,
  BrainInvokeOptions,
  BrainRequest,
  BrainResponse,
  BrainUsage,
} from '../contracts/types.js';
import { BrainBudget } from './budget.js';
import { nextAttemptRequest } from './contextBuilder.js';
import { loadBrainPrompt, type LoadedBrainPrompt } from './prompt.js';
import type { BrainCallErrorMeta, BrainCallRecorder } from './recorder.js';
import {
  BrainTransportError,
  computeRetryDelayMs,
  isRetryableBrainError,
  retryAfterMsOf,
} from './retry.js';
import {
  semanticReasonCode,
  validateBrainRequest,
  validateBrainResponse,
  type BrainValidationError,
} from './validator.js';

export const DEFAULT_TIMEOUT_MS = 120_000;
export const DEFAULT_MAX_ATTEMPTS = 3;

export interface BrainTransportContext {
  attempt: number;
  timeoutMs: number;
  signal: AbortSignal;
  idempotencyKey: string | undefined;
}

export interface BrainTransportResult {
  rawText: string;
  httpStatus?: number;
  retryAfterMs?: number;
  usage?: BrainUsage | null;
}

export type BrainTransport = (
  request: BrainRequest,
  context: BrainTransportContext,
) => Promise<BrainTransportResult>;

export interface BrainEngineOptions {
  timeoutMs?: number;
  maxAttempts?: number;
  budget?: BrainBudget;
  recorder?: BrainCallRecorder;
  sleep?: (ms: number) => Promise<void>;
  retryBaseDelayMs?: number;
  now?: () => Date;
  prompt?: LoadedBrainPrompt;
}

export interface BrainEngineConfig extends BrainEngineOptions {
  backend: BrainBackend;
  info: BrainBackendInfo;
  transport: BrainTransport;
  promptVersion: string;
  model: string | null;
  agentId: string | null;
}

export interface BrainInvoker {
  invoke(request: BrainRequest, options?: BrainInvokeOptions): Promise<BrainResponse>;
  /** 只执行一次传输与校验，不触发内部重试；由调用方统一管理重试预算。 */
  invokeOnce(request: BrainRequest, options?: BrainInvokeOptions): Promise<BrainResponse>;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asUsage(value: unknown): BrainUsage | null {
  if (!isRecord(value)) {
    return null;
  }
  const usage: BrainUsage = {};
  if (typeof value.input_tokens === 'number') usage.input_tokens = value.input_tokens;
  if (typeof value.output_tokens === 'number') usage.output_tokens = value.output_tokens;
  if (typeof value.total_tokens === 'number') usage.total_tokens = value.total_tokens;
  if (typeof value.latency_ms === 'number') usage.latency_ms = value.latency_ms;
  if (typeof value.model === 'string') usage.model = value.model;
  if (typeof value.prompt_version === 'string') usage.prompt_version = value.prompt_version;
  if (value.backend === 'multica-agent' || value.backend === 'http' || value.backend === 'mock') {
    usage.backend = value.backend;
  }
  return usage;
}

function responseUsage(parsed: unknown): BrainUsage | null {
  if (isRecord(parsed)) {
    return asUsage(parsed.usage);
  }
  return null;
}

function responseStatus(parsed: unknown): string | null {
  if (isRecord(parsed) && typeof parsed.status === 'string') {
    return parsed.status;
  }
  return null;
}

function extractTokenCount(
  usage: BrainUsage | null,
  request: BrainRequest,
  rawText: string,
): { tokens: number; estimated: boolean } {
  if (usage) {
    if (typeof usage.total_tokens === 'number') {
      return { tokens: usage.total_tokens, estimated: false };
    }
    if (typeof usage.input_tokens === 'number' && typeof usage.output_tokens === 'number') {
      return { tokens: usage.input_tokens + usage.output_tokens, estimated: false };
    }
    if (typeof usage.input_tokens === 'number' || typeof usage.output_tokens === 'number') {
      return {
        tokens: (usage.input_tokens ?? 0) + (usage.output_tokens ?? 0),
        estimated: false,
      };
    }
  }
  const chars = JSON.stringify(request).length + rawText.length;
  return { tokens: Math.ceil(chars / 4), estimated: true };
}

function toBrainError(error: unknown): BrainError {
  if (error instanceof BrainError) {
    return error;
  }
  if (error instanceof V1Error) {
    const options: V1ErrorOptions = {
      reasonCode: error.reasonCode,
      hint: error.hint,
      details: error.details,
      retryable: error.retryable,
    };
    return new BrainError(error.code, error.message, options);
  }
  const converted = toV1Error(error);
  return new BrainError(converted.code, converted.message, {
    reasonCode: converted.reasonCode,
    hint: converted.hint,
    details: converted.details,
    retryable: converted.retryable,
  });
}

async function runTransportWithTimeout(
  transport: BrainTransport,
  request: BrainRequest,
  attempt: number,
  timeoutMs: number,
  idempotencyKey: string | undefined,
  externalSignal: AbortSignal | undefined,
): Promise<BrainTransportResult> {
  if (externalSignal?.aborted) {
    throw new BrainTransportError('BRAIN_TIMEOUT', 'Brain 调用已取消', {
      reasonCode: 'request_timeout',
      retryable: false,
    });
  }
  const controller = new AbortController();
  let timedOut = false;
  let callerAborted = false;
  let rejectAbort: ((reason: unknown) => void) | undefined;
  const abortPromise = new Promise<never>((_, reject) => {
    rejectAbort = reject;
  });
  const abortWith = (cancelled: boolean): void => {
    if (controller.signal.aborted) {
      return;
    }
    controller.abort();
    const error = new BrainTransportError(
      'BRAIN_TIMEOUT',
      cancelled ? 'Brain 调用已取消' : `Brain 调用超时（${timeoutMs}ms）`,
      { reasonCode: 'request_timeout', retryable: !cancelled },
    );
    rejectAbort?.(error);
  };
  const timer = setTimeout(() => {
    timedOut = true;
    abortWith(false);
  }, Math.max(1, timeoutMs));
  const onExternalAbort = (): void => {
    callerAborted = true;
    abortWith(true);
  };
  externalSignal?.addEventListener('abort', onExternalAbort, { once: true });
  try {
    const result = await Promise.race([
      transport(request, {
        attempt,
        timeoutMs,
        signal: controller.signal,
        idempotencyKey,
      }),
      abortPromise,
    ]);
    return result;
  } catch (error) {
    if (timedOut) {
      throw new BrainTransportError('BRAIN_TIMEOUT', `Brain 调用超时（${timeoutMs}ms）`, {
        reasonCode: 'request_timeout',
        retryable: true,
      });
    }
    if (callerAborted) {
      throw new BrainTransportError('BRAIN_TIMEOUT', 'Brain 调用已取消', {
        reasonCode: 'request_timeout',
        retryable: false,
      });
    }
    throw error;
  } finally {
    clearTimeout(timer);
    externalSignal?.removeEventListener('abort', onExternalAbort);
  }
}

export function createEngine(options: BrainEngineConfig): BrainInvoker {
  const prompt = options.prompt ?? loadBrainPrompt(options.promptVersion);
  const maxAttempts = Math.max(1, options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS);
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const sleep = options.sleep ?? defaultSleep;
  const now = options.now ?? (() => new Date());
  const baseDelayMs = options.retryBaseDelayMs ?? 500;
  const budget = options.budget;
  const recorder = options.recorder;

  const recordAttempt = (entry: {
    request: BrainRequest;
    response: unknown;
    rawText: string | null;
    attempt: number;
    latencyMs: number;
    tokens: number | null;
    tokensEstimated: boolean;
    usage: BrainUsage | null;
    validation: { passed: boolean; errors: BrainValidationError[] };
    status: string | null;
    error: BrainCallErrorMeta | null;
    httpStatus: number | null;
    idempotencyKey: string | undefined;
  }): void => {
    if (!recorder) {
      return;
    }
    recorder.record({
      request: entry.request,
      response: entry.response,
      raw_text: entry.rawText,
      meta: {
        request_id: entry.request.request_id,
        task: entry.request.task,
        backend: options.backend,
        model: entry.usage?.model ?? options.model,
        agent_id: options.agentId,
        prompt_version: options.promptVersion,
        prompt_sha256: prompt.sha256,
        attempt: entry.attempt,
        latency_ms: entry.latencyMs,
        tokens: entry.tokens,
        tokens_estimated: entry.tokensEstimated,
        usage: entry.usage as Record<string, unknown> | null,
        validation: entry.validation,
        status: entry.status,
        error: entry.error,
        http_status: entry.httpStatus,
        correlation_id: entry.request.metadata.correlation_id ?? null,
        idempotency_key: entry.idempotencyKey ?? null,
        recorded_at: nowIso(now()),
      },
    });
  };

  const accountUsage = (
    request: BrainRequest,
    rawText: string,
    parsed: unknown,
  ): { usage: BrainUsage | null; tokens: number; estimated: boolean } => {
    const usage = responseUsage(parsed);
    const counted = extractTokenCount(usage, request, rawText);
    budget?.recordTokens(counted.tokens, counted.estimated);
    return { usage, tokens: counted.tokens, estimated: counted.estimated };
  };

  const invokeWithLimit = async (
    initialRequest: BrainRequest,
    invokeOptions: BrainInvokeOptions = {},
    attemptLimit: number,
  ): Promise<BrainResponse> => {
    const requestErrors = validateBrainRequest(initialRequest);
    if (requestErrors.length > 0) {
      throw new BrainError('BRAIN_REQUEST_INVALID', 'BrainRequest 不符合 aitest/brain-request@1 约束', {
        reasonCode: 'invalid_request',
        retryable: false,
        details: { validation_errors: requestErrors },
      });
    }
    const effectiveTimeout = invokeOptions.timeout_ms ?? timeoutMs;
    const idempotencyKey = invokeOptions.idempotency_key ?? initialRequest.request_id;
    let currentRequest = initialRequest;
    let attempt = 1;

    for (;;) {
      budget?.beginCall();
      const startedAt = Date.now();
      let result: BrainTransportResult;
      try {
        result = await runTransportWithTimeout(
          options.transport,
          currentRequest,
          attempt,
          effectiveTimeout,
          idempotencyKey,
          invokeOptions.signal,
        );
      } catch (error) {
        const transportError = toBrainError(error);
        const latencyMs = Date.now() - startedAt;
        recordAttempt({
          request: currentRequest,
          response: null,
          rawText: null,
          attempt,
          latencyMs,
          tokens: null,
          tokensEstimated: false,
          usage: null,
          validation: { passed: false, errors: [] },
          status: null,
          error: {
            code: transportError.code,
            reason_code: transportError.reasonCode,
            message: transportError.message,
            retryable: transportError.retryable,
          },
          httpStatus:
            error instanceof BrainTransportError && error.httpStatus !== undefined
              ? error.httpStatus
              : null,
          idempotencyKey,
        });
        if (isRetryableBrainError(transportError) && attempt < attemptLimit) {
          const delay = computeRetryDelayMs(attempt, retryAfterMsOf(error), baseDelayMs);
          if (delay > 0) {
            await sleep(delay);
          }
          currentRequest = nextAttemptRequest(currentRequest, {
            attempt: attempt + 1,
            now: now(),
            budget_remaining: budget?.remaining(),
          });
          attempt += 1;
          continue;
        }
        throw transportError;
      }

      const latencyMs = Date.now() - startedAt;
      let parsed: unknown;
      let parseError: BrainValidationError | null = null;
      try {
        parsed = JSON.parse(result.rawText);
      } catch {
        parseError = {
          path: '$',
          code: 'json_parse_failed',
          message: 'Brain 输出不是合法 JSON',
        };
      }
      if (parseError) {
        const accounted = accountUsage(currentRequest, result.rawText, null);
        recordAttempt({
          request: currentRequest,
          response: null,
          rawText: result.rawText,
          attempt,
          latencyMs,
          tokens: accounted.tokens,
          tokensEstimated: accounted.estimated,
          usage: accounted.usage,
          validation: { passed: false, errors: [parseError] },
          status: null,
          error: {
            code: 'BRAIN_SCHEMA_INVALID',
            reason_code: 'json_parse_failed',
            message: parseError.message,
            retryable: true,
          },
          httpStatus: result.httpStatus ?? null,
          idempotencyKey,
        });
        if (attempt < attemptLimit) {
          const delay = computeRetryDelayMs(attempt, undefined, baseDelayMs);
          if (delay > 0) {
            await sleep(delay);
          }
          currentRequest = nextAttemptRequest(currentRequest, {
            attempt: attempt + 1,
            now: now(),
            validation_errors: [parseError],
            budget_remaining: budget?.remaining(),
          });
          attempt += 1;
          continue;
        }
        throw new BrainError('BRAIN_SCHEMA_INVALID', 'Brain 输出不是合法 JSON（重试后）', {
          reasonCode: 'json_parse_failed',
          retryable: true,
          details: { validation_errors: [parseError] },
        });
      }

      const validation = validateBrainResponse(parsed, currentRequest);
      const accounted = accountUsage(currentRequest, result.rawText, parsed);
      if (!validation.valid) {
        const isSchema = validation.schema_errors.length > 0;
        const code: ErrorCodeV1 = isSchema ? 'BRAIN_SCHEMA_INVALID' : 'BRAIN_SEMANTIC_INVALID';
        const reasonCode: ReasonCode = isSchema
          ? 'schema_violation'
          : semanticReasonCode(validation.semantic_errors);
        const message = isSchema
          ? 'Brain 输出不符合 JSON Schema（重试后）'
          : 'Brain 输出违反语义不变量（重试后）';
        recordAttempt({
          request: currentRequest,
          response: parsed,
          rawText: null,
          attempt,
          latencyMs,
          tokens: accounted.tokens,
          tokensEstimated: accounted.estimated,
          usage: accounted.usage,
          validation: { passed: false, errors: validation.errors },
          status: responseStatus(parsed),
          error: {
            code,
            reason_code: reasonCode,
            message,
            retryable: true,
          },
          httpStatus: result.httpStatus ?? null,
          idempotencyKey,
        });
        if (attempt < attemptLimit) {
          const delay = computeRetryDelayMs(attempt, undefined, baseDelayMs);
          if (delay > 0) {
            await sleep(delay);
          }
          currentRequest = nextAttemptRequest(currentRequest, {
            attempt: attempt + 1,
            now: now(),
            validation_errors: validation.errors.map((item) => ({
              path: item.path,
              code: item.code,
              message: item.message,
            })),
            budget_remaining: budget?.remaining(),
          });
          attempt += 1;
          continue;
        }
        throw new BrainError(code, message, {
          reasonCode,
          retryable: true,
          details: { validation_errors: validation.errors },
        });
      }

      const typed = parsed as BrainResponse;
      const refused =
        typed.status === 'rejected'
          ? new BrainError('BRAIN_REFUSED', 'Brain 明确拒绝执行', {
              reasonCode: 'refused',
              retryable: false,
              details: { warnings: typed.warnings },
            })
          : null;
      recordAttempt({
        request: currentRequest,
        response: parsed,
        rawText: null,
        attempt,
        latencyMs,
        tokens: accounted.tokens,
        tokensEstimated: accounted.estimated,
        usage: accounted.usage,
        validation: { passed: true, errors: [] },
        status: typed.status,
        error: refused
          ? {
              code: refused.code,
              reason_code: refused.reasonCode,
              message: refused.message,
              retryable: refused.retryable,
            }
          : null,
        httpStatus: result.httpStatus ?? null,
        idempotencyKey,
      });
      if (refused) {
        throw refused;
      }
      return typed;
    }
  };

  return {
    invoke: (request, invokeOptions) => invokeWithLimit(request, invokeOptions, maxAttempts),
    invokeOnce: (request, invokeOptions) => invokeWithLimit(request, invokeOptions, 1),
  };
}

export { BrainError, V1Error, BrainTransportError };
export type {
  BrainAdapter,
  BrainBackend,
  BrainBackendInfo,
  BrainInvokeOptions,
  BrainRequest,
  BrainResponse,
  BrainTask,
  BrainUsage,
} from '../contracts/types.js';
