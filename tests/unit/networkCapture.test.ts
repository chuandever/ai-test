import path from 'node:path';
import type { Request, Response } from 'playwright';
import { afterEach, describe, expect, it } from 'vitest';

import { AuditLog } from '../../src/core/audit.js';
import { readJsonLines } from '../../src/core/fsx.js';
import {
  NetworkRecorder,
  decodeTunnelRequest,
  isTunnelRequest,
} from '../../src/core/networkCapture.js';
import type { CaseCaptureSpec } from '../../src/types.js';
import { cleanup, createTestProject, tempDir } from '../helpers.js';

const dirs: string[] = [];

function setup(options: { capture?: Partial<CaseCaptureSpec>; tunnel?: boolean } = {}) {
  const project = createTestProject();
  dirs.push(path.dirname(path.dirname(project.dir)));
  if (options.tunnel !== false) {
    project.data.network.tunnel = {
      path_pattern: '/proxy',
      body_json_path: 'origin_req_path',
      method_json_path: 'origin_method',
      params_json_path: 'origin_params',
    };
  }
  const capture: CaseCaptureSpec = {
    response: 'declared',
    max_body_bytes: 1024,
    interfaces: [
      { id: 'items', url_contains: '/api/items' },
      { id: 'exact', url_equals: '/api/exact', method: 'POST' },
      { id: 'pattern', url_regex: '/api/pat/[0-9]+' },
    ],
    ...options.capture,
  };
  return { project, capture };
}

function fakeResponse(input: {
  url: string;
  method?: string;
  postData?: string;
  status?: number;
  contentType?: string;
  body?: string | Buffer | Error;
}): Response {
  const request = {
    method: () => input.method ?? 'GET',
    url: () => input.url,
    postData: () => input.postData,
  } as unknown as Request;
  return {
    request: () => request,
    headers: () => ({ 'content-type': input.contentType ?? 'application/json' }),
    status: () => input.status ?? 200,
    body: async () => {
      if (input.body instanceof Error) {
        throw input.body;
      }
      if (Buffer.isBuffer(input.body)) {
        return input.body;
      }
      return Buffer.from(input.body ?? '{}', 'utf8');
    },
  } as unknown as Response;
}

afterEach(() => {
  while (dirs.length > 0) {
    cleanup(dirs.pop() as string);
  }
});

describe('隧道解包', () => {
  it('按项目声明识别隧道并还原逻辑路径与方法', () => {
    const project = setup().project;
    const tunnel = project.data.network.tunnel;
    expect(isTunnelRequest(tunnel, 'http://demo.test/proxy')).toBe(true);
    expect(isTunnelRequest(tunnel, 'http://demo.test/api/items')).toBe(false);
    expect(isTunnelRequest(undefined, 'http://demo.test/proxy')).toBe(false);
    const decoded = decodeTunnelRequest(
      tunnel,
      'http://demo.test/proxy',
      'POST',
      JSON.stringify({ origin_req_path: '/api/items?page=1', origin_method: 'put' }),
    );
    expect(decoded).toEqual({ logical_path: '/api/items?page=1', logical_method: 'PUT' });
    expect(
      decodeTunnelRequest(
        tunnel,
        'http://demo.test/proxy',
        'POST',
        JSON.stringify({ origin_req_path: 'https://demo.test/api/items' }),
      ),
    ).toEqual({ logical_path: '/api/items', logical_method: 'POST' });
    expect(
      decodeTunnelRequest(tunnel, 'http://demo.test/proxy', 'POST', 'not-json'),
    ).toBeUndefined();
    expect(
      decodeTunnelRequest(tunnel, 'http://demo.test/proxy', 'POST', '{"origin_req_path":1}'),
    ).toBeUndefined();
    expect(
      decodeTunnelRequest(tunnel, 'http://demo.test/proxy', 'POST', '{"origin_req_path":"/a"}'),
    ).toEqual({ logical_path: '/a', logical_method: 'POST' });
    expect(
      decodeTunnelRequest(
        { path_pattern: '/proxy', body_json_path: 'origin_req_path' },
        'http://demo.test/proxy',
        'POST',
        '{"origin_req_path":"/a","origin_method":"DELETE"}',
      ),
    ).toEqual({ logical_path: '/a', logical_method: 'POST' });
  });

  it('支持正则路径模式，非法正则不匹配', () => {
    expect(
      isTunnelRequest(
        { path_pattern: '/\\/proxy\\//', body_json_path: 'p' },
        'http://demo.test/x/proxy/y',
      ),
    ).toBe(true);
    expect(
      isTunnelRequest(
        { path_pattern: '/[/', body_json_path: 'p' },
        'http://demo.test/proxy',
      ),
    ).toBe(false);
    expect(
      isTunnelRequest({ path_pattern: '  ', body_json_path: 'p' }, 'http://demo.test/proxy'),
    ).toBe(false);
  });
});

describe('捕获范围', () => {
  it('默认只捕获声明接口，all 才全量，none 关闭', () => {
    const declared = setup().capture;
    const recorder = new NetworkRecorder({
      project: setup().project,
      capture: declared,
    });
    expect(recorder.shouldCapture('GET', 'http://demo.test/api/items', undefined)?.interfaces).toEqual([
      'items',
    ]);
    expect(recorder.shouldCapture('GET', 'http://demo.test/api/other', undefined)).toBeUndefined();
    expect(recorder.shouldCapture('POST', 'http://demo.test/api/exact', undefined)?.interfaces).toEqual([
      'exact',
    ]);
    expect(recorder.shouldCapture('GET', 'http://demo.test/api/exact', undefined)).toBeUndefined();
    expect(recorder.shouldCapture('GET', 'http://demo.test/api/pat/12', undefined)?.interfaces).toEqual([
      'pattern',
    ]);
    expect(recorder.shouldCapture('GET', 'http://demo.test/api/pat/xx', undefined)).toBeUndefined();

    const all = new NetworkRecorder({
      project: setup().project,
      capture: { response: 'all', max_body_bytes: 1024, interfaces: [] },
    });
    expect(all.shouldCapture('GET', 'http://demo.test/api/other', undefined)).toMatchObject({
      interfaces: [],
    });

    const none = new NetworkRecorder({
      project: setup().project,
      capture: { response: 'none', max_body_bytes: 1024, interfaces: [] },
    });
    expect(none.shouldCapture('GET', 'http://demo.test/api/items', undefined)).toBeUndefined();
  });

  it('隧道请求按逻辑路径匹配声明接口', () => {
    const { project, capture } = setup();
    const recorder = new NetworkRecorder({ project, capture });
    const matched = recorder.shouldCapture(
      'POST',
      'http://demo.test/proxy',
      JSON.stringify({ origin_req_path: '/api/items', origin_method: 'GET' }),
    );
    expect(matched).toMatchObject({
      interfaces: ['items'],
      logical_path: '/api/items',
      logical_method: 'GET',
    });
  });

  it('非法 url_regex 不匹配', () => {
    const recorder = new NetworkRecorder({
      project: setup().project,
      capture: {
        response: 'declared',
        max_body_bytes: 1024,
        interfaces: [{ id: 'bad', url_regex: '[' }],
      },
    });
    expect(recorder.shouldCapture('GET', 'http://demo.test/a', undefined)).toBeUndefined();
  });
});

describe('响应落盘与脱敏', () => {
  it('记录 JSON 响应、脱敏响应体与请求体，并写 network.jsonl', async () => {
    const { project, capture } = setup();
    const runDir = tempDir('aitest-run-');
    dirs.push(runDir);
    const audit = new AuditLog(project, 'run-1', runDir);
    const recorder = new NetworkRecorder({ project, capture, runDir, audit });
    const request = {
      method: () => 'POST',
      url: () => 'http://demo.test/proxy',
      postData: () => JSON.stringify({ origin_req_path: '/api/items', token: 'secret-token' }),
    } as unknown as Request;
    recorder.registerRequest(request);
    const response = {
      request: () => request,
      headers: () => ({ 'content-type': 'application/json; charset=utf-8' }),
      status: () => 200,
      body: async () =>
        Buffer.from(
          JSON.stringify({ items: [1, 2], password: 'p@ss', username: 'sample.user' }),
          'utf8',
        ),
    } as unknown as Response;
    await recorder.recordResponse(response);
    expect(recorder.captured).toBe(1);
    const record = recorder.last({ interfaceId: 'items' });
    expect(record).toMatchObject({ status: 200, logical_path: '/api/items' });
    expect(record?.body).toMatchObject({ password: '***' });
    expect(record?.body_preview).not.toContain('p@ss');
    expect(record?.request_body).toMatchObject({ token: '***' });
    expect(record?.body_sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(record?.request_body_sha256).toMatch(/^[0-9a-f]{64}$/);
    const lines = readJsonLines<Record<string, unknown>>(path.join(runDir, 'network.jsonl'));
    expect(lines).toHaveLength(1);
    expect(JSON.stringify(lines[0])).not.toContain('p@ss');
    expect(
      audit.events.some((event) => event.action === 'network.capture' && event.detail?.includes('/api/items')),
    ).toBe(true);
  });

  it('超过上限只记录截断标记与哈希', async () => {
    const { project } = setup();
    const recorder = new NetworkRecorder({
      project,
      capture: { response: 'all', max_body_bytes: 8, interfaces: [] },
    });
    const response = fakeResponse({
      url: 'http://demo.test/api/big',
      body: '{"value":"0123456789"}',
    });
    await recorder.recordResponse(response);
    const record = recorder.last({ url_contains: '/api/big' });
    expect(record).toMatchObject({ truncated: true, body_omitted: 'over_limit' });
    expect(record?.body).toBeUndefined();
    expect(record?.body_sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(record?.body_preview).toBeDefined();
  });

  it('非 JSON、读取失败与空响应分别标记', async () => {
    const { project } = setup();
    const recorder = new NetworkRecorder({
      project,
      capture: { response: 'all', max_body_bytes: 1024, interfaces: [] },
    });
    await recorder.recordResponse(
      fakeResponse({ url: 'http://demo.test/a', contentType: 'text/plain', body: 'hello' }),
    );
    await recorder.recordResponse(
      fakeResponse({ url: 'http://demo.test/b', body: new Error('body gone') }),
    );
    await recorder.recordResponse(
      fakeResponse({ url: 'http://demo.test/c', contentType: 'application/json', body: '{bad' }),
    );
    expect(recorder.last({ url_contains: '/a' })?.body_omitted).toBe('non_json');
    expect(recorder.last({ url_contains: '/b' })?.body_omitted).toBe('unavailable');
    expect(recorder.last({ url_contains: '/c' })?.body_omitted).toBe('non_json');
    expect(recorder.captured).toBe(3);
  });

  it('未匹配的响应不落盘', async () => {
    const { project, capture } = setup();
    const recorder = new NetworkRecorder({ project, capture });
    await recorder.recordResponse(fakeResponse({ url: 'http://demo.test/api/other' }));
    expect(recorder.captured).toBe(0);
  });

  it('请求体超过上限时只记录截断哈希', async () => {
    const { project } = setup({ capture: { max_body_bytes: 4 } });
    const recorder = new NetworkRecorder({ project, capture: {
      response: 'all',
      max_body_bytes: 4,
      interfaces: [],
    } });
    const request = {
      method: () => 'POST',
      url: () => 'http://demo.test/api/items',
      postData: () => JSON.stringify({ a: '0123456789' }),
    } as unknown as Request;
    recorder.registerRequest(request);
    await recorder.recordResponse({
      request: () => request,
      headers: () => ({ 'content-type': 'application/json' }),
      status: () => 200,
      body: async () => Buffer.from('{}'),
    } as unknown as Response);
    expect(recorder.last({})?.request_body).toMatchObject({ truncated: true });
  });
});

describe('响应匹配与等待', () => {
  it('按接口、方法、地址与正则匹配，最后一条优先', async () => {
    const { project } = setup();
    const recorder = new NetworkRecorder({
      project,
      capture: { response: 'all', max_body_bytes: 1024, interfaces: [] },
    });
    await recorder.recordResponse(
      fakeResponse({ url: 'http://demo.test/api/items', method: 'GET', body: '{"n":1}' }),
    );
    await recorder.recordResponse(
      fakeResponse({ url: 'http://demo.test/api/items', method: 'POST', body: '{"n":2}' }),
    );
    expect(recorder.last({ url_contains: '/api/items' })?.body).toEqual({ n: 2 });
    expect(recorder.last({ method: 'GET' })?.body).toEqual({ n: 1 });
    expect(recorder.last({ url_equals: '/api/items' })?.body).toEqual({ n: 2 });
    expect(recorder.last({ url_regex: '/items$' })?.body).toEqual({ n: 2 });
    expect(recorder.last({ url_regex: '[' })).toBeUndefined();
    await expect(
      recorder.waitFor({ interfaceId: 'nope', timeout_ms: 5 }),
    ).resolves.toBeUndefined();
  });

  it('没有完成的响应不计入匹配', () => {
    const { project } = setup();
    const recorder = new NetworkRecorder({
      project,
      capture: { response: 'all', max_body_bytes: 1024, interfaces: [] },
    });
    expect(recorder.last({})).toBeUndefined();
  });
});
describe('响应窗口与消费', () => {
  it('mark/sinceIndex 限定窗口，consume 按先后顺序消费', async () => {
    const { project } = setup();
    const recorder = new NetworkRecorder({
      project,
      capture: { response: 'all', max_body_bytes: 1024, interfaces: [] },
    });
    for (const value of [1, 2, 3]) {
      await recorder.recordResponse(
        fakeResponse({ url: 'http://demo.test/api/items', body: `{"v":${value}}` }),
      );
    }
    expect(recorder.mark()).toBe(3);
    expect(recorder.last({ url_contains: '/api/items' }, { sinceIndex: 2 })?.body).toEqual({ v: 3 });
    expect(
      recorder.last({ url_contains: '/api/items' }, { sinceIndex: 3 }),
    ).toBeUndefined();
    expect(recorder.last({}, { consume: true, sinceIndex: 0 })?.body).toEqual({ v: 1 });
    expect(recorder.last({}, { consume: true, sinceIndex: 0 })?.body).toEqual({ v: 2 });
    expect(recorder.last({}, { consume: true, sinceIndex: 0 })?.body).toEqual({ v: 3 });
    expect(recorder.last({}, { consume: true, sinceIndex: 0 })).toBeUndefined();
    // 非消费模式仍可取最新一条。
    expect(recorder.last({})?.body).toEqual({ v: 3 });
  });
});
