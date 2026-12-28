import { AitestError } from '../core/errors.js';
import type { CaseDriver } from '../core/caseRunner.js';
import type { RunResult, StepResult } from '../types.js';

export interface RetryPolicy {
  step_retries: number;
  case_retries: number;
  cleanup_retries: number;
}

export const DEFAULT_RETRY_POLICY: RetryPolicy = {
  step_retries: 1,
  case_retries: 0,
  cleanup_retries: 2,
};

/** 只读步骤中属于瞬态抖动的错误原因；断言失败与确定性的阻塞不在此列。 */
export const TRANSIENT_STEP_REASONS = [
  'timeout',
  'navigation_timeout',
  'navigation_failed',
  'page_unavailable',
  'page_ready_timeout',
  'request_timeout',
] as const;

export interface CaseLike {
  read_only?: boolean;
  write?: boolean;
  phase?: 1 | 2;
  steps?: Array<Record<string, unknown>>;
}

function retryCount(value: number | undefined, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return fallback;
  }
  return Math.floor(value);
}

export function normalizeRetryPolicy(input?: Partial<RetryPolicy>): RetryPolicy {
  return {
    step_retries: retryCount(input?.step_retries, DEFAULT_RETRY_POLICY.step_retries),
    case_retries: retryCount(input?.case_retries, DEFAULT_RETRY_POLICY.case_retries),
    cleanup_retries: retryCount(input?.cleanup_retries, DEFAULT_RETRY_POLICY.cleanup_retries),
  };
}

export interface RetryResult<T> {
  value: T;
  attempts: number;
  retried: boolean;
}

/**
 * 按结果重试：attempt 抛出异常时直接上抛，不进入结果判定。
 * retries 表示额外重试次数，attempt 编号从 1 开始。
 */
export async function runWithRetries<T>(
  attempt: (attemptNumber: number) => Promise<T>,
  options: {
    retries: number;
    shouldRetry: (value: T) => boolean;
    onRetry?: (value: T, nextAttempt: number) => void;
  },
): Promise<RetryResult<T>> {
  const retries = Math.max(0, Math.floor(options.retries));
  let attemptNumber = 1;
  for (;;) {
    const value = await attempt(attemptNumber);
    if (attemptNumber <= retries && options.shouldRetry(value)) {
      options.onRetry?.(value, attemptNumber + 1);
      attemptNumber += 1;
      continue;
    }
    return { value, attempts: attemptNumber, retried: attemptNumber > 1 };
  }
}

export interface CleanupRetryResult<T> {
  ok: boolean;
  value?: T;
  error?: unknown;
  attempts: number;
}

/**
 * 清理/恢复重试：异常与结果失败都允许重试，耗尽后返回最后一次结果或错误；
 * 调用方据此记录残留，不得把清理失败吞成成功。
 */
export async function runCleanupWithRetries<T>(
  attempt: (attemptNumber: number) => Promise<T>,
  options: {
    retries: number;
    isSuccess: (value: T) => boolean;
    onRetry?: (outcome: { attempt: number; value?: T; error?: unknown }) => void;
  },
): Promise<CleanupRetryResult<T>> {
  const retries = Math.max(0, Math.floor(options.retries));
  let attemptNumber = 1;
  for (;;) {
    let lastValue: T | undefined;
    let lastError: unknown;
    try {
      const value = await attempt(attemptNumber);
      lastValue = value;
      if (options.isSuccess(value)) {
        return { ok: true, value, attempts: attemptNumber };
      }
    } catch (error) {
      lastError = error;
    }
    if (attemptNumber > retries) {
      return {
        ok: false,
        ...(lastValue !== undefined ? { value: lastValue } : {}),
        ...(lastError !== undefined ? { error: lastError } : {}),
        attempts: attemptNumber,
      };
    }
    options.onRetry?.({
      attempt: attemptNumber,
      ...(lastValue !== undefined ? { value: lastValue } : {}),
      ...(lastError !== undefined ? { error: lastError } : {}),
    });
    attemptNumber += 1;
  }
}

export function isReadonlyCase(definition: CaseLike): boolean {
  if (definition.write === true || definition.phase === 2 || definition.read_only === false) {
    return false;
  }
  return !(definition.steps ?? []).some((step) => step.write === true);

}

export function isTransientStepFailure(
  step: Pick<StepResult, 'status' | 'error' | 'action'> & { write?: boolean },
): boolean {
  if (step.status !== 'failed' && step.status !== 'blocked') {
    return false;
  }
  if (step.write === true) {
    return false;
  }
  const error = step.error;
  if (!error) {
    return false;
  }
  if (error.category === 'irreversible') {
    return false;
  }
  const haystack = `${error.reason_code ?? ''} ${error.code ?? ''}`.toLowerCase();
  return TRANSIENT_STEP_REASONS.some((reason) => haystack.includes(reason));
}

const TRANSIENT_ERROR_MESSAGE_PATTERN =
  /(timeout|timed out|navigation failed|navigation timeout|net::err_|page unavailable)/i;

/** 驱动方法抛出的瞬态错误：按原因码与错误消息识别，供步骤级重试使用。 */
export function isTransientStepError(error: unknown): boolean {
  if (error instanceof AitestError) {
    if (error.details?.category === 'irreversible') {
      return false;
    }
    const reason = typeof error.details?.reason_code === 'string' ? error.details.reason_code : '';
    const haystack = `${reason} ${error.code} ${error.message}`.toLowerCase();
    return (
      TRANSIENT_STEP_REASONS.some((candidate) => haystack.includes(candidate)) ||
      TRANSIENT_ERROR_MESSAGE_PATTERN.test(error.message)
    );
  }
  if (error instanceof Error) {
    return TRANSIENT_ERROR_MESSAGE_PATTERN.test(error.message);
  }
  return false;
}

const SKIP_STEP_RETRY_METHODS = new Set([
  'currentUrl',
  'responseMark',
  'requestCount',
  'lastResponse',
  'consoleErrors',
]);

export interface StepRetryHooks {
  onRetry?: (method: string, attempt: number, error: unknown) => void;
}

/**
 * 为只读用例的驱动调用增加步骤级重试：仅对瞬态错误重试至多 retries 次，
 * 断言失败由用例执行器判定，不在此路径重试；写用例不经过此包装。
 */
export function createRetryingCaseDriver(
  driver: CaseDriver,
  retries: number,
  hooks: StepRetryHooks = {},
): CaseDriver {
  const maxRetries = Math.max(0, Math.floor(retries));
  if (maxRetries === 0) {
    return driver;
  }
  return new Proxy(driver, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver) as unknown;
      if (typeof value !== 'function' || typeof property !== 'string') {
        return value;
      }
      if (SKIP_STEP_RETRY_METHODS.has(property)) {
        return value.bind(target);
      }
      const method = property;
      const source = value as (...args: unknown[]) => unknown;
      return (...args: unknown[]) => {
        let attempt = 0;
        const invoke = (): unknown => {
          attempt += 1;
          try {
            const result = source.apply(target, args);
            if (result && typeof (result as Promise<unknown>).then === 'function') {
              return (result as Promise<unknown>).catch((error: unknown) => {
                if (attempt <= maxRetries && isTransientStepError(error)) {
                  hooks.onRetry?.(method, attempt, error);
                  return invoke();
                }
                throw error;
              });
            }
            return result;
          } catch (error) {
            if (attempt <= maxRetries && isTransientStepError(error)) {
              hooks.onRetry?.(method, attempt, error);
              return invoke();
            }
            throw error;
          }
        };
        return invoke();
      };
    },
  });
}

export function shouldRetryCase(
  run: RunResult,
  definition: CaseLike,
  policy: RetryPolicy,
): boolean {
  if (policy.case_retries <= 0 || run.status === 'passed') {
    return false;
  }
  if (!isReadonlyCase(definition)) {
    return false;
  }
  const failedAssertion = (run.steps ?? []).some(
    (step) => step.status === 'failed' && (step.assertions ?? []).some((assertion) => !assertion.passed),
  );
  if (failedAssertion) {
    return false;
  }
  const abnormalSteps = (run.steps ?? []).filter(
    (step) => step.status === 'failed' || step.status === 'blocked',
  );
  if (abnormalSteps.length === 0) {
    return false;
  }
  return abnormalSteps.every((step) => isTransientStepFailure(step));
}
