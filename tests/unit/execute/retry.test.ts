import { describe, expect, it } from 'vitest';

import { AitestError, blockedEnvironmentError } from '../../../src/core/errors.js';
import {
  DEFAULT_RETRY_POLICY,
  createRetryingCaseDriver,
  isReadonlyCase,
  isTransientStepError,
  isTransientStepFailure,
  normalizeRetryPolicy,
  runCleanupWithRetries,
  runWithRetries,
  shouldRetryCase,
} from '../../../src/execute/retry.js';
import { FakeCaseDriver } from '../../helpers.js';
import { makeRunResult, makeStepResult } from '../../helpers-v1.js';

describe('重试策略归一', () => {
  it('缺省值、覆盖与非法值处理', () => {
    expect(normalizeRetryPolicy()).toEqual(DEFAULT_RETRY_POLICY);
    expect(normalizeRetryPolicy({ step_retries: 2, case_retries: 1, cleanup_retries: 0 })).toEqual({
      step_retries: 2,
      case_retries: 1,
      cleanup_retries: 0,
    });
    expect(
      normalizeRetryPolicy({ step_retries: -1, case_retries: Number.NaN, cleanup_retries: 2.9 }),
    ).toEqual({ step_retries: 1, case_retries: 0, cleanup_retries: 2 });
  });
});

describe('按结果重试', () => {
  it('首次成功不重试；失败按次数重试并在成功后返回尝试次数', async () => {
    const attempts: number[] = [];
    const retried: number[] = [];
    const first = await runWithRetries(
      async (attempt) => {
        attempts.push(attempt);
        return { ok: true };
      },
      { retries: 2, shouldRetry: (value) => !value.ok },
    );
    expect(first).toEqual({ value: { ok: true }, attempts: 1, retried: false });
    expect(attempts).toEqual([1]);

    const secondAttempts: number[] = [];
    const second = await runWithRetries(
      async (attempt) => {
        secondAttempts.push(attempt);
        return { ok: attempt === 3 };
      },
      {
        retries: 3,
        shouldRetry: (value) => !value.ok,
        onRetry: (value, next) => retried.push(next),
      },
    );
    expect(second).toEqual({ value: { ok: true }, attempts: 3, retried: true });
    expect(secondAttempts).toEqual([1, 2, 3]);
    expect(retried).toEqual([2, 3]);
  });

  it('重试耗尽返回最后一次结果；attempt 抛错立即上抛', async () => {
    const exhausted = await runWithRetries(async () => ({ ok: false }), {
      retries: 1,
      shouldRetry: () => true,
    });
    expect(exhausted).toEqual({ value: { ok: false }, attempts: 2, retried: true });

    let calls = 0;
    await expect(
      runWithRetries(
        async () => {
          calls += 1;
          throw new Error('boom');
        },
        { retries: 3, shouldRetry: () => true },
      ),
    ).rejects.toThrow('boom');
    expect(calls).toBe(1);

    const zeroRetry = await runWithRetries(async () => 'x', { retries: -1, shouldRetry: () => true });
    expect(zeroRetry).toEqual({ value: 'x', attempts: 1, retried: false });
  });
});

describe('清理重试', () => {
  it('成功直接返回；失败与异常均重试至成功', async () => {
    const success = await runCleanupWithRetries(async () => ({ ok: true }), {
      retries: 2,
      isSuccess: (value) => value.ok,
    });
    expect(success).toEqual({ ok: true, value: { ok: true }, attempts: 1 });

    const onRetry: Array<{ attempt: number; value?: unknown; error?: unknown }> = [];
    let calls = 0;
    const recovered = await runCleanupWithRetries(
      async (attempt) => {
        calls += 1;
        if (attempt === 1) {
          return { ok: false, message: 'first' };
        }
        if (attempt === 2) {
          throw new Error('second');
        }
        return { ok: true, message: 'third' };
      },
      {
        retries: 2,
        isSuccess: (value) => value.ok,
        onRetry: (outcome) => onRetry.push(outcome),
      },
    );
    expect(calls).toBe(3);
    expect(recovered).toEqual({ ok: true, value: { ok: true, message: 'third' }, attempts: 3 });
    expect(onRetry[0]?.value).toEqual({ ok: false, message: 'first' });
    expect((onRetry[1]?.error as Error).message).toBe('second');
  });

  it('耗尽后返回最后一次失败结果或错误', async () => {
    const failed = await runCleanupWithRetries(async () => ({ ok: false, message: 'still' }), {
      retries: 1,
      isSuccess: (value) => value.ok,
    });
    expect(failed).toEqual({
      ok: false,
      value: { ok: false, message: 'still' },
      attempts: 2,
    });

    const errored = await runCleanupWithRetries(
      async () => {
        throw new Error('down');
      },
      { retries: 0, isSuccess: () => false },
    );
    expect(errored.ok).toBe(false);
    expect((errored.error as Error).message).toBe('down');
    expect(errored.attempts).toBe(1);
  });
});

describe('只读判定与瞬态分类', () => {
  it('isReadonlyCase 识别写声明', () => {
    expect(isReadonlyCase({})).toBe(true);
    expect(isReadonlyCase({ read_only: true })).toBe(true);
    expect(isReadonlyCase({ write: true })).toBe(false);
    expect(isReadonlyCase({ phase: 2, read_only: false })).toBe(false);
    expect(isReadonlyCase({ read_only: false })).toBe(false);
    expect(isReadonlyCase({ steps: [{ write: true }] })).toBe(false);
    expect(isReadonlyCase({ steps: [{ write: false }] })).toBe(true);
  });

  it('isTransientStepFailure 仅识别只读瞬态错误', () => {
    expect(
      isTransientStepFailure(
        makeStepResult({
          id: 's1',
          action: 'goto',
          status: 'blocked',
          error: { code: 'BLOCKED', reason_code: 'navigation_timeout', message: '超时' },
        }),
      ),
    ).toBe(true);
    expect(
      isTransientStepFailure(
        makeStepResult({
          id: 's1',
          action: 'goto',
          status: 'failed',
          error: { code: 'NAVIGATION_FAILED', message: '导航失败' },
        }),
      ),
    ).toBe(true);
    expect(
      isTransientStepFailure(
        makeStepResult({
          id: 's1',
          action: 'goto',
          status: 'failed',
          error: { code: 'TIMEOUT', message: '超时' },
        }),
      ),
    ).toBe(true);
    expect(isTransientStepFailure(makeStepResult({ id: 's1', action: 'goto', status: 'passed' }))).toBe(false);
    expect(
      isTransientStepFailure({
        ...makeStepResult({
          id: 's1',
          action: 'fill',
          status: 'failed',
          error: { code: 'TIMEOUT', message: '写超时' },
        }),
        write: true,
      }),
    ).toBe(false);
    expect(
      isTransientStepFailure(
        makeStepResult({
          id: 's1',
          action: 'goto',
          status: 'failed',
          error: { code: 'BLOCKED', category: 'irreversible', reason_code: 'timeout', message: '不可逆' },
        }),
      ),
    ).toBe(false);
    expect(
      isTransientStepFailure(
        makeStepResult({ id: 's1', action: 'goto', status: 'failed', error: { code: 'FAILED', message: '断言失败' } }),
      ),
    ).toBe(false);
    expect(
      isTransientStepFailure(
        makeStepResult({ id: 's1', action: 'goto', status: 'failed' }),
      ),
    ).toBe(false);
  });

  it('isTransientStepError 识别驱动瞬态错误且排除不可逆与非瞬态错误', () => {
    expect(isTransientStepError(blockedEnvironmentError('navigation_timeout', '导航超时'))).toBe(true);
    expect(
      isTransientStepError(
        new AitestError('BLOCKED', 'timeout', { details: { category: 'irreversible', reason_code: 'timeout' } }),
      ),
    ).toBe(false);
    expect(isTransientStepError(new Error('request timeout while navigating'))).toBe(true);
    expect(isTransientStepError(new Error('net::ERR_TIMED_OUT'))).toBe(true);
    expect(isTransientStepError(new Error('boom'))).toBe(false);
    expect(isTransientStepError('timeout')).toBe(false);
  });

  it('createRetryingCaseDriver 对只读瞬态调用重试至上限，非瞬态不重试，retries=0 原样返回', async () => {
    class FlakyDriver extends FakeCaseDriver {
      gotoCalls = 0;
      constructor(private readonly failures: number) {
        super({ queries: { '#ok': { visible: true, text: 'ok', count: 1 } } });
      }
      override async goto(url: string): Promise<string> {
        this.gotoCalls += 1;
        if (this.gotoCalls <= this.failures) {
          throw blockedEnvironmentError('navigation_timeout', '导航超时');
        }
        return super.goto(url);
      }
    }
    const retries: Array<{ method: string; attempt: number }> = [];
    const flaky = new FlakyDriver(1);
    const wrapped = createRetryingCaseDriver(flaky, 2, {
      onRetry: (method, attempt) => retries.push({ method, attempt }),
    });
    const url = await wrapped.goto('http://demo.test/app');
    expect(url).toBe('http://demo.test/app');
    expect(flaky.gotoCalls).toBe(2);
    expect(retries).toEqual([{ method: 'goto', attempt: 1 }]);
    expect(wrapped.currentUrl()).toBe('http://demo.test/app');

    const alwaysFails = new FlakyDriver(99);
    const wrappedFail = createRetryingCaseDriver(alwaysFails, 2);
    await expect(wrappedFail.goto('http://demo.test/app')).rejects.toThrow('导航超时');
    expect(alwaysFails.gotoCalls).toBe(3);

    const plain = new FlakyDriver(0);
    const same = createRetryingCaseDriver(plain, 0);
    expect(same).toBe(plain);

    let syncCalls = 0;
    const syncDriver = Object.assign(new FakeCaseDriver(), {
      fill: () => {
        syncCalls += 1;
        if (syncCalls === 1) {
          throw blockedEnvironmentError('navigation_timeout', '同步瞬态');
        }
        return undefined;
      },
    });
    const wrappedSync = createRetryingCaseDriver(syncDriver, 1);
    expect(wrappedSync.fill('#name', 'v')).toBeUndefined();
    expect(syncCalls).toBe(2);
  });

  it('shouldRetryCase 只对只读且全为瞬态失败的用例重试', () => {
    const policy = normalizeRetryPolicy({ case_retries: 1 });
    const transientStep = makeStepResult({
      id: 's1',
      action: 'goto',
      status: 'blocked',
      error: { code: 'BLOCKED', reason_code: 'navigation_timeout', message: '超时' },
    });
    const transientRun = makeRunResult({ status: 'blocked', steps: [transientStep] });
    expect(shouldRetryCase(transientRun, { read_only: true }, policy)).toBe(true);
    expect(shouldRetryCase(transientRun, { read_only: false }, policy)).toBe(false);
    expect(shouldRetryCase(transientRun, { read_only: true }, normalizeRetryPolicy({ case_retries: 0 }))).toBe(false);
    expect(shouldRetryCase(makeRunResult({ status: 'passed', steps: [] }), { read_only: true }, policy)).toBe(false);

    const assertionFailed = makeRunResult({
      status: 'failed',
      steps: [
        makeStepResult({
          id: 's1',
          action: 'expect_visible',
          status: 'failed',
          assertions: [{ kind: 'visible', expected: 'true', actual: 'false', passed: false }],
        }),
      ],
    });
    expect(shouldRetryCase(assertionFailed, { read_only: true }, policy)).toBe(false);

    const nonTransient = makeRunResult({
      status: 'blocked',
      steps: [
        makeStepResult({
          id: 's1',
          action: 'goto',
          status: 'blocked',
          error: { code: 'HOST_NOT_ALLOWED', reason_code: 'host_not_allowed', message: '域名不在白名单' },
        }),
      ],
    });
    expect(shouldRetryCase(nonTransient, { read_only: true }, policy)).toBe(false);

    const noAbnormalSteps = makeRunResult({ status: 'failed', steps: [makeStepResult({ id: 's1', action: 'goto' })] });
    expect(shouldRetryCase(noAbnormalSteps, { read_only: true }, policy)).toBe(false);
  });
});
