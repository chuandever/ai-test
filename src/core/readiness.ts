import { AitestError } from './errors.js';
import type { ReadinessSpec } from '../types.js';

export const DEFAULT_READINESS: ReadinessSpec = {
  mode: 'auto',
  timeout_ms: 10_000,
  settle_ms: 300,
};

export type LoadState = 'load' | 'domcontentloaded' | 'networkidle';
export type WaitSelectorState = 'attached' | 'visible';

/** 就绪判定只依赖 Playwright Page 的这几个方法，便于用轻量替身测试。 */
export interface ReadinessPage {
  url?: () => string;
  waitForLoadState?: (state: LoadState, options?: { timeout?: number }) => Promise<unknown>;
  waitForSelector?: (
    selector: string,
    options?: { state?: WaitSelectorState; timeout?: number },
  ) => Promise<unknown>;
  waitForTimeout?: (ms: number) => Promise<void>;
}

export interface ReadyOutcome {
  mode: ReadinessSpec['mode'];
  waited_ms: number;
  url_stable: boolean;
}

function notReady(
  message: string,
  hint: string,
  mode: string,
  extra: Record<string, unknown> = {},
): AitestError {
  return new AitestError('FAILED', `页面未就绪：${message}`, {
    hint,
    details: { reason: 'not_ready', stage: 'readiness', mode, ...extra },
  });
}

async function sleep(ms: number): Promise<void> {
  if (ms <= 0) {
    return;
  }
  await new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function waitForUrlStable(
  page: ReadinessPage,
  timeout: number,
  settle: number,
  started: number,
): Promise<ReadyOutcome> {
  const readUrl = (): string => page.url?.() ?? '';
  let last = readUrl();
  let stableSince = Date.now();
  const budget = Math.max(timeout, settle + 100);
  for (;;) {
    await sleep(Math.min(100, Math.max(10, settle)));
    const current = readUrl();
    if (current !== last) {
      last = current;
      stableSince = Date.now();
    } else if (Date.now() - stableSince >= settle) {
      return { mode: 'url', waited_ms: Date.now() - started, url_stable: true };
    }
    if (Date.now() - started >= budget) {
      throw notReady(
        `URL 在 ${budget}ms 内持续变化，未稳定`,
        '页面可能仍在重定向或轮询刷新；可用 explore.readiness 调整超时，或改用 selector 模式等待具体元素。',
        'url',
      );
    }
  }
}

/**
 * 在点击或读取之前等待页面进入可交互状态。
 *
 * - auto：domcontentloaded + 网络空闲（最多 5s）+ 短暂静默，尽力而为，不因超时失败；
 * - network：必须等到网络空闲；
 * - selector：必须等到指定元素可见；
 * - url：URL 需在 settle_ms 内保持不变。
 */
export async function waitForPageReady(
  page: ReadinessPage,
  spec: ReadinessSpec = DEFAULT_READINESS,
): Promise<ReadyOutcome> {
  const started = Date.now();
  const timeout = Math.max(0, spec.timeout_ms);
  const settle = Math.max(0, spec.settle_ms);
  const settleWait = async (): Promise<void> => {
    if (settle > 0 && page.waitForTimeout) {
      await page.waitForTimeout(settle);
    }
  };

  if (spec.mode === 'selector') {
    const selector = spec.selector?.trim();
    if (!selector) {
      throw notReady(
        '就绪模式为 selector，但未配置 explore.readiness.selector',
        '在 project.yaml 的 explore.readiness.selector 填写等待可见的元素选择器。',
        'selector',
      );
    }
    if (!page.waitForSelector) {
      throw notReady('当前浏览器驱动不支持选择器就绪等待', '改用 auto 或 network 模式。', 'selector');
    }
    try {
      await page.waitForSelector(selector, { state: 'visible', timeout });
    } catch {
      throw notReady(
        `选择器 ${selector} 在 ${timeout}ms 内未可见`,
        '确认选择器与页面加载顺序；元素延迟渲染时可延长 explore.readiness.timeout_ms。',
        'selector',
        { selector },
      );
    }
    await settleWait();
    return { mode: 'selector', waited_ms: Date.now() - started, url_stable: true };
  }

  if (spec.mode === 'network') {
    if (!page.waitForLoadState) {
      throw notReady('当前浏览器驱动不支持网络就绪等待', '改用 auto 模式。', 'network');
    }
    try {
      await page.waitForLoadState('networkidle', { timeout });
    } catch {
      throw notReady(
        `网络在 ${timeout}ms 内未空闲`,
        '页面可能持续轮询；可延长 explore.readiness.timeout_ms，或改用 selector / url 模式。',
        'network',
      );
    }
    await settleWait();
    return { mode: 'network', waited_ms: Date.now() - started, url_stable: true };
  }

  if (spec.mode === 'url') {
    return waitForUrlStable(page, timeout, settle, started);
  }

  await page.waitForLoadState?.('domcontentloaded', { timeout }).catch(() => undefined);
  await page
    .waitForLoadState?.('networkidle', { timeout: Math.min(timeout, 5000) })
    .catch(() => undefined);
  await settleWait();
  return { mode: 'auto', waited_ms: Date.now() - started, url_stable: true };
}
