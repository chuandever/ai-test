import { describe, expect, it, vi } from 'vitest';

import { DEFAULT_READINESS, waitForPageReady } from '../../src/core/readiness.js';

function pageStub(overrides: Record<string, unknown> = {}) {
  return {
    url: vi.fn(() => 'http://demo.test/app'),
    waitForLoadState: vi.fn(async () => undefined),
    waitForSelector: vi.fn(async () => undefined),
    waitForTimeout: vi.fn(async () => undefined),
    ...overrides,
  };
}

describe('waitForPageReady', () => {
  it('auto 模式等待 DOM、网络空闲与静默期，且超时不失败', async () => {
    const page = pageStub({
      waitForLoadState: vi
        .fn()
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(new Error('Timeout')),
    });
    const outcome = await waitForPageReady(page, {
      mode: 'auto',
      timeout_ms: 1000,
      settle_ms: 50,
    });
    expect(outcome.mode).toBe('auto');
    expect(page.waitForLoadState).toHaveBeenNthCalledWith(1, 'domcontentloaded', { timeout: 1000 });
    expect(page.waitForLoadState).toHaveBeenNthCalledWith(2, 'networkidle', { timeout: 1000 });
    expect(page.waitForTimeout).toHaveBeenCalledWith(50);
  });

  it('selector 模式等待元素可见，成功时返回 selector 模式', async () => {
    const page = pageStub();
    const outcome = await waitForPageReady(page, {
      mode: 'selector',
      selector: 'nav button',
      timeout_ms: 200,
      settle_ms: 0,
    });
    expect(outcome.mode).toBe('selector');
    expect(page.waitForSelector).toHaveBeenCalledWith('nav button', {
      state: 'visible',
      timeout: 200,
    });
  });

  it('selector 模式缺少选择器或超时时给出未就绪原因', async () => {
    await expect(
      waitForPageReady(pageStub(), { mode: 'selector', timeout_ms: 10, settle_ms: 0 }),
    ).rejects.toMatchObject({ details: { reason: 'not_ready', mode: 'selector' } });

    const failing = pageStub({
      waitForSelector: vi.fn(async () => {
        throw new Error('Timeout 10ms exceeded');
      }),
    });
    await expect(
      waitForPageReady(failing, {
        mode: 'selector',
        selector: '#ready',
        timeout_ms: 10,
        settle_ms: 0,
      }),
    ).rejects.toMatchObject({ details: { reason: 'not_ready', selector: '#ready' } });
  });

  it('network 模式必须等到网络空闲', async () => {
    const ok = pageStub();
    await expect(
      waitForPageReady(ok, { mode: 'network', timeout_ms: 100, settle_ms: 0 }),
    ).resolves.toMatchObject({ mode: 'network' });
    expect(ok.waitForLoadState).toHaveBeenCalledWith('networkidle', { timeout: 100 });

    const failing = pageStub({
      waitForLoadState: vi.fn(async () => {
        throw new Error('Timeout');
      }),
    });
    await expect(
      waitForPageReady(failing, { mode: 'network', timeout_ms: 20, settle_ms: 0 }),
    ).rejects.toMatchObject({ details: { reason: 'not_ready', mode: 'network' } });
  });

  it('url 模式在地址稳定后返回，地址持续变化则超时', async () => {
    const stable = pageStub();
    await expect(
      waitForPageReady(stable, { mode: 'url', timeout_ms: 200, settle_ms: 10 }),
    ).resolves.toMatchObject({ mode: 'url', url_stable: true });

    let call = 0;
    const churn = pageStub({
      url: vi.fn(() => `http://demo.test/app/${call++}`),
    });
    await expect(
      waitForPageReady(churn, { mode: 'url', timeout_ms: 60, settle_ms: 20 }),
    ).rejects.toMatchObject({ details: { reason: 'not_ready', mode: 'url' } });
  });

  it('缺少驱动方法时说明未就绪而不是静默通过', async () => {
    await expect(
      waitForPageReady({}, { mode: 'selector', selector: '#a', timeout_ms: 10, settle_ms: 0 }),
    ).rejects.toMatchObject({ details: { reason: 'not_ready' } });
    await expect(
      waitForPageReady({}, { mode: 'network', timeout_ms: 10, settle_ms: 0 }),
    ).rejects.toMatchObject({ details: { reason: 'not_ready' } });
  });

  it('默认就绪参数为 auto / 10s / 300ms', () => {
    expect(DEFAULT_READINESS).toEqual({ mode: 'auto', timeout_ms: 10_000, settle_ms: 300 });
  });
});