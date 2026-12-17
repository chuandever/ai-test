import { describe, expect, it } from 'vitest';

import { AuditLog } from '../../src/core/audit.js';
import { writeReasonCode } from '../../src/core/writeAuth.js';
import { PlaywrightWriteDriver } from '../../src/core/writeDriver.js';
import { createTestProject } from '../helpers.js';
import type { BrowserSession, WritePermit } from '../../src/core/browser.js';
import type { LoadedProject } from '../../src/types.js';

interface FakePage {
  evaluate: (fn: unknown, input: Record<string, unknown>) => Promise<unknown>;
  goto: (url: string) => Promise<void>;
  waitForLoadState: () => Promise<void>;
  url: () => string;
  locator: (selector: string) => {
    count: () => Promise<number>;
    first: () => {
      isVisible: () => Promise<boolean>;
      innerText: () => Promise<string>;
    };
  };
}

function fakeSession(
  project: LoadedProject,
  handler: (input: Record<string, unknown>) => unknown,
): {
  session: BrowserSession;
  permits: WritePermit[];
} {
  const permits: WritePermit[] = [];
  const page: FakePage = {
    evaluate: async (_fn, input) => handler(input),
    goto: async () => undefined,
    waitForLoadState: async () => undefined,
    url: () => 'http://demo.test/app',
    locator: (selector) => ({
      count: async () => (selector === '#missing' ? 0 : 1),
      first: () => ({
        isVisible: async () => true,
        innerText: async () => '文本',
      }),
    }),
  };
  const session = {
    page,
    violations: [],
    navigationBlock: undefined,
    grantWrite: (permit: WritePermit) => {
      permits.push(permit);
      return () => undefined;
    },
    screenshot: async () => ({
      kind: 'screenshot',
      path: 'evidence/x.png',
      captured_at: '2026-01-01T00:00:00Z',
    }),
  } as unknown as BrowserSession;
  return { session, permits };
}

function setup(handler: (input: Record<string, unknown>) => unknown) {
  const project = createTestProject({ baseUrl: 'http://demo.test' });
  const audit = new AuditLog(project, 'apply-test');
  const fake = fakeSession(project, handler);
  const driver = new PlaywrightWriteDriver(fake.session, project, 'http://demo.test', audit);
  return { project, audit, driver, ...fake };
}

function write(
  driver: PlaywrightWriteDriver,
  request: { method: 'POST' | 'PUT' | 'PATCH' | 'DELETE'; url: string; headers?: Record<string, string>; body?: unknown },
  permit: { reason: string; op?: string; stepId?: string; authRef?: string; scope?: string } = { reason: 'r' },
) {
  const token = driver.authorize(request, permit);
  return driver.request(request, token);
}

describe('写请求驱动', () => {
  it('POST 默认 JSON、发送授权许可并解析响应', async () => {
    const { driver, permits, audit } = setup(() => ({
      ok: true,
      status: 201,
      text: '{"id":1}',
      contentType: 'application/json',
    }));
    const result = await write(
      driver,
      { method: 'POST', url: '/api/items', body: { name: 'x' } },
      { reason: 'items.create:write', op: 'data.seed', stepId: 'seed' },
    );
    expect(result.status).toBe(201);
    expect(result.body).toEqual({ id: 1 });
    expect(permits).toHaveLength(1);
    expect(permits[0]).toMatchObject({ method: 'POST', pathname: '/api/items', op: 'data.seed' });
    expect(audit.events.some((event) => event.effect === 'write' && event.decision === 'allow')).toBe(true);
  });

  it('保留自定义请求头、支持字符串 body 与空响应', async () => {
    const captured: Record<string, unknown>[] = [];
    const { driver } = setup((input) => {
      captured.push(input);
      return { ok: true, status: 204, text: '', contentType: '' };
    });
    const result = await write(driver, {
      method: 'PUT',
      url: '/api/items/1',
      headers: { 'Content-Type': 'text/plain', 'X-Trace': 't' },
      body: 'raw',
    });
    expect(result.status).toBe(204);
    expect(result.body).toBe('');
    expect(captured[0]?.headers).toEqual({ 'Content-Type': 'text/plain', 'X-Trace': 't' });
    expect(captured[0]?.body).toBe('raw');
  });

  it('网络失败或请求被拦截时返回 blocked', async () => {
    const { driver } = setup(() => ({ ok: false, error: 'blocked' }));
    try {
      await write(driver, { method: 'DELETE', url: '/api/items/1' }, { reason: 'cleanup' });
      throw new Error('应当失败');
    } catch (error) {
      expect((error as { code?: string }).code).toBe('BLOCKED');
    }
  });

  it('拒绝白名单外地址与非 http 协议', async () => {
    const { driver } = setup(() => ({ ok: true, status: 200, text: '{}', contentType: 'application/json' }));
    expect(writeReasonCode(await rejection(driver, 'http://other.invalid/x'))).toBeUndefined();
    await expect(driver.request({ method: 'GET', url: 'http://other.invalid/x' })).rejects.toThrow(
      /白名单/,
    );
    await expect(driver.request({ method: 'GET', url: 'file:///etc/passwd' })).rejects.toThrow(
      /http\/https/,
    );
  });

  it('渲染查询参数与地址解析失败', async () => {
    const { driver } = setup(() => ({ ok: true, status: 200, text: '{"a":1}', contentType: 'application/json' }));
    const result = await driver.request({ method: 'GET', url: '/api/items?x=1' });
    expect(result.url).toBe('http://demo.test/api/items?x=1');
    await expect(driver.request({ method: 'GET', url: 'http://[bad' })).rejects.toThrow(
      /无法解析地址/,
    );
  });

  it('写请求缺少令牌、令牌重复使用或与请求不匹配时拒绝', async () => {
    const { driver } = setup(() => ({ ok: true, status: 200, text: '{}', contentType: 'application/json' }));
    await expect(driver.request({ method: 'POST', url: '/api/items' })).rejects.toThrow(/令牌/);

    const token = driver.authorize(
      { method: 'POST', url: '/api/items' },
      { reason: 'items.create:write' },
    );
    expect(token.pathname).toBe('/api/items');
    await expect(
      driver.request({ method: 'DELETE', url: '/api/items' }, token),
    ).rejects.toThrow(/不匹配/);
    await expect(
      driver.request({ method: 'POST', url: '/api/items/2' }, token),
    ).rejects.toThrow(/不匹配/);

    await driver.request({ method: 'POST', url: '/api/items' }, token);
    await expect(
      driver.request({ method: 'POST', url: '/api/items' }, token),
    ).rejects.toThrow(/已被使用/);
  });

  it('只读请求无需令牌', async () => {
    const { driver, audit } = setup(() => ({ ok: true, status: 200, text: '{}', contentType: 'application/json' }));
    const result = await driver.request({ method: 'GET', url: '/api/items' });
    expect(result.status).toBe(200);
    expect(audit.events.some((event) => event.effect === 'read' && event.decision === 'allow')).toBe(true);
  });

  it('页面跳转、UI 查询与截图', async () => {
    const { driver } = setup(() => ({ ok: true, status: 200, text: '{}', contentType: 'application/json' }));
    expect(await driver.goto('/app')).toBe('http://demo.test/app');
    expect(await driver.currentUrl()).toBe('http://demo.test/app');
    expect(await driver.queryUi('#x')).toEqual({ visible: true, text: '文本', count: 1 });
    expect(await driver.queryUi('#missing')).toEqual({ visible: false, text: '', count: 0 });
    expect((await driver.screenshot('a'))?.path).toBe('evidence/x.png');
  });
});

async function rejection(
  driver: PlaywrightWriteDriver,
  url: string,
): Promise<unknown> {
  try {
    await driver.request({ method: 'GET', url });
    return undefined;
  } catch (error) {
    return error;
  }
}