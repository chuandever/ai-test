import { describe, expect, it } from 'vitest';

import { pollUntil } from '../../src/core/poll.js';

function clockDeps() {
  let clock = 0;
  return {
    deps: {
      now: () => clock,
      sleep: async (ms: number) => {
        clock += ms;
      },
    },
    advance: (ms: number) => {
      clock += ms;
    },
    current: () => clock,
  };
}

describe('pollUntil', () => {
  it('首次取值即通过时不额外等待', async () => {
    const { deps, current } = clockDeps();
    const outcome = await pollUntil(
      async () => ({ passed: true, value: 9 }),
      { timeoutMs: 5000, intervalMs: 100 },
      deps,
    );
    expect(outcome).toEqual({ value: 9, attempts: 1, elapsedMs: 0, passed: true });
    expect(current()).toBe(0);
  });

  it('多次轮询后通过，返回尝试次数与最后一次观测值', async () => {
    const { deps } = clockDeps();
    let calls = 0;
    const outcome = await pollUntil(
      async () => {
        calls += 1;
        return { passed: calls >= 3, value: calls };
      },
      { timeoutMs: 5000, intervalMs: 100 },
      deps,
    );
    expect(outcome.passed).toBe(true);
    expect(outcome.attempts).toBe(3);
    expect(outcome.value).toBe(3);
    expect(outcome.elapsedMs).toBe(200);
    expect(calls).toBe(3);
  });

  it('超时返回最后一次失败的观测值', async () => {
    const { deps } = clockDeps();
    const outcome = await pollUntil(
      async () => ({ passed: false, value: 0 }),
      { timeoutMs: 250, intervalMs: 100 },
      deps,
    );
    expect(outcome.passed).toBe(false);
    expect(outcome.value).toBe(0);
    expect(outcome.elapsedMs).toBe(250);
    expect(outcome.attempts).toBe(4);
  });

  it('timeout 为 0 时只取值一次', async () => {
    const { deps } = clockDeps();
    let calls = 0;
    const outcome = await pollUntil(
      async () => {
        calls += 1;
        return { passed: false, value: 'x' };
      },
      { timeoutMs: 0, intervalMs: 100 },
      deps,
    );
    expect(calls).toBe(1);
    expect(outcome.attempts).toBe(1);
    expect(outcome.passed).toBe(false);
  });
});