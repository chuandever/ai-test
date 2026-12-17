export interface PollOptions {
  timeoutMs: number;
  intervalMs: number;
}

export interface PollOutcome<T> {
  value: T;
  attempts: number;
  elapsedMs: number;
  passed: boolean;
}

export interface PollDeps {
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
}

/**
 * 反复执行断言直到通过或超时。
 *
 * 页面渲染通常是异步的（列表在接口返回后才出现），单次取值会产生假失败；
 * 这里第一次立即取值，之后按 poll_interval 重试，直到 timeout_ms 结束。
 * 返回最后一次观测值与尝试次数，供失败信息说明“等了多久、看了几次”。
 */
export async function pollUntil<T>(
  check: () => Promise<{ passed: boolean; value: T }>,
  options: PollOptions,
  deps: PollDeps = {},
): Promise<PollOutcome<T>> {
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? defaultSleep;
  const interval = Math.max(1, Math.round(options.intervalMs));
  const timeout = Math.max(0, Math.round(options.timeoutMs));
  const started = now();
  let attempts = 0;
  for (;;) {
    attempts += 1;
    const outcome = await check();
    if (outcome.passed) {
      return {
        value: outcome.value,
        attempts,
        elapsedMs: now() - started,
        passed: true,
      };
    }
    const elapsed = now() - started;
    if (elapsed >= timeout) {
      return {
        value: outcome.value,
        attempts,
        elapsedMs: elapsed,
        passed: false,
      };
    }
    await sleep(Math.min(interval, Math.max(0, timeout - elapsed)));
  }
}