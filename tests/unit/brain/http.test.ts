import http from 'node:http';
import type { AddressInfo } from 'node:net';

import { afterEach, describe, expect, it } from 'vitest';

import { BrainError, V1Error } from '../../../src/contracts/errors.js';
import type { BrainRequest } from '../../../src/contracts/types.js';
import { BrainBudget } from '../../../src/brain/budget.js';
import { buildBrainRequest } from '../../../src/brain/contextBuilder.js';
import { MemoryBrainCallRecorder } from '../../../src/brain/recorder.js';
import { buildMockBrainResponse } from '../../../src/brain/backends/mock.js';
import {
  HttpBrainAdapter,
  buildInvokeUrl,
  postJson,
} from '../../../src/brain/backends/http.js';
import { validateBrainResponse } from '../../../src/brain/validator.js';

interface CapturedRequest {
  method: string | undefined;
  url: string | undefined;
  headers: http.IncomingHttpHeaders;
  body: string;
}

interface TestServer {
  url: string;
  requests: CapturedRequest[];
  close: () => Promise<void>;
}

const servers: TestServer[] = [];

function startServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse, body: string) => void,
): Promise<TestServer> {
  const requests: CapturedRequest[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      requests.push({
        method: req.method,
        url: req.url,
        headers: req.headers,
        body,
      });
      handler(req, res, body);
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address() as AddressInfo;
      const testServer: TestServer = {
        url: `http://127.0.0.1:${address.port}`,
        requests,
        close: () =>
          new Promise((closeResolve) => {
            server.closeAllConnections?.();
            server.close(() => closeResolve());
          }),
      };
      servers.push(testServer);
      resolve(testServer);
    });
  });
}

afterEach(async () => {
  while (servers.length > 0) {
    await servers.pop()?.close();
  }
});

function makeRequest(context: Record<string, unknown> = {}): BrainRequest {
  return buildBrainRequest({
    task: 'understand',
    context,
    output: {
      schema_id: 'aitest/brain-response@1#understand',
      json_schema: {
        type: 'object',
        required: ['system_model', 'gaps', 'questions', 'navigation_recipes'],
      },
    },
    now: new Date('2026-12-25T05:00:00Z'),
    seed: 'http',
  });
}

function okResponse(request: BrainRequest): Record<string, unknown> {
  return buildMockBrainResponse(request, { model: 'server-model' }) as unknown as Record<string, unknown>;
}

async function expectBrainError(promise: Promise<unknown>, code: string): Promise<BrainError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(BrainError);
    expect((error as BrainError).code).toBe(code);
    return error as BrainError;
  }
  throw new Error(`预期抛出 ${code}`);
}

describe('HttpBrainAdapter 契约请求与响应', () => {
  it('发送 POST /v1/brain/invoke，带鉴权与契约头，并返回合法响应', async () => {
    const server = await startServer((_req, res, body) => {
      const request = JSON.parse(body) as BrainRequest;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(okResponse(request)));
    });
    const adapter = new HttpBrainAdapter({
      baseUrl: `${server.url}/api/`,
      token: 'secret-token',
      model: 'configured-model',
    });
    expect(adapter.describe()).toEqual({
      backend: 'http',
      model: 'configured-model',
      agent_id: null,
      prompt_version: 'brain.v1',
      contract_version: 'contract-v1',
    });
    const request = makeRequest({ goal: 'x' });
    const response = await adapter.invoke(request);
    expect(validateBrainResponse(response, request).errors).toEqual([]);
    expect(server.requests).toHaveLength(1);
    const captured = server.requests[0];
    expect(captured.method).toBe('POST');
    expect(captured.url).toBe('/api/v1/brain/invoke');
    expect(captured.headers['content-type']).toBe('application/json');
    expect(captured.headers.authorization).toBe('Bearer secret-token');
    expect(captured.headers['x-aitest-contract']).toBe('contract-v1');
    expect(JSON.parse(captured.body)).toEqual(request);
    const second = await adapter.invoke(request);
    expect(second.status).toBe('ok');
    expect(server.requests).toHaveLength(2);
  });

  it('URL 与令牌配置错误直接抛出 v1 错误', async () => {
    expect(() => buildInvokeUrl('not a url')).toThrow(V1Error);
    expect(() => buildInvokeUrl('ftp://127.0.0.1/x')).toThrow(V1Error);
    expect(() => new HttpBrainAdapter({ baseUrl: 'http://127.0.0.1:1', token: '' })).toThrow(V1Error);
    try {
      new HttpBrainAdapter({ baseUrl: 'http://127.0.0.1:1', token: '   ' });
    } catch (error) {
      expect((error as V1Error).code).toBe('CONFIG_MISSING_INPUT');
      expect((error as V1Error).reasonCode).toBe('credentials_missing');
    }
    expect(buildInvokeUrl('http://127.0.0.1:8080').toString()).toBe('http://127.0.0.1:8080/v1/brain/invoke');
  });

  it.each([
    [400, 'BRAIN_REQUEST_INVALID', 'invalid_request', false],
    [401, 'BRAIN_AUTH_FAILED', 'token_rejected', false],
    [403, 'BRAIN_AUTH_FAILED', 'token_rejected', false],
    [404, 'BRAIN_UNAVAILABLE', 'backend_unreachable', false],
    [408, 'BRAIN_TIMEOUT', 'request_timeout', true],
    [500, 'BRAIN_UNAVAILABLE', 'backend_unreachable', true],
    [502, 'BRAIN_UNAVAILABLE', 'backend_unreachable', true],
    [503, 'BRAIN_UNAVAILABLE', 'backend_unreachable', true],
    [504, 'BRAIN_UNAVAILABLE', 'backend_unreachable', true],
    [418, 'BRAIN_UNAVAILABLE', 'backend_unreachable', false],
    [501, 'BRAIN_UNAVAILABLE', 'backend_unreachable', false],
  ] as const)('HTTP %i 映射为 %s/%s (retryable=%s)', async (status, code, reason, retryable) => {
    const server = await startServer((_req, res) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { code, message: 'error detail', retryable } }));
    });
    const adapter = new HttpBrainAdapter({
      baseUrl: server.url,
      token: 't',
      maxAttempts: 1,
      retryBaseDelayMs: 0,
    });
    const error = await expectBrainError(adapter.invoke(makeRequest()), code);
    expect(error.reasonCode).toBe(reason);
    expect(error.retryable).toBe(retryable);
    expect(error.details?.http_status).toBe(status);
    expect(error.message).toContain('HTTP');
  });

  it('429 遵守 Retry-After，500 使用指数退避后重试成功', async () => {
    let rateCalls = 0;
    const rateServer = await startServer((_req, res, body) => {
      rateCalls += 1;
      if (rateCalls === 1) {
        res.writeHead(429, { 'content-type': 'application/json', 'retry-after': '3' });
        res.end(JSON.stringify({ error: { code: 'BRAIN_RATE_LIMITED', message: 'slow', retryable: true } }));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(okResponse(JSON.parse(body) as BrainRequest)));
    });
    const delays: number[] = [];
    const rateAdapter = new HttpBrainAdapter({
      baseUrl: rateServer.url,
      token: 't',
      maxAttempts: 2,
      retryBaseDelayMs: 10,
      sleep: async (ms) => {
        delays.push(ms);
      },
    });
    const request = makeRequest();
    expect((await rateAdapter.invoke(request)).status).toBe('ok');
    expect(delays).toEqual([3000]);
    expect(rateServer.requests).toHaveLength(2);
    const retryRequest = JSON.parse(rateServer.requests[1].body) as BrainRequest;
    expect(retryRequest.metadata.retry_of).toBe(request.request_id);
    expect(retryRequest.request_id).not.toBe(request.request_id);

    let errorCalls = 0;
    const errorServer = await startServer((_req, res, body) => {
      errorCalls += 1;
      if (errorCalls === 1) {
        res.writeHead(503, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { code: 'BRAIN_UNAVAILABLE', message: 'temporary', retryable: true } }));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(okResponse(JSON.parse(body) as BrainRequest)));
    });
    const errorDelays: number[] = [];
    const errorAdapter = new HttpBrainAdapter({
      baseUrl: errorServer.url,
      token: 't',
      maxAttempts: 2,
      retryBaseDelayMs: 10,
      sleep: async (ms) => {
        errorDelays.push(ms);
      },
    });
    expect((await errorAdapter.invoke(request)).status).toBe('ok');
    expect(errorDelays).toEqual([10]);
  });

  it('错误消息对令牌脱敏且非 JSON 错误体不透传原文', async () => {
    const server = await startServer((_req, res) => {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { code: 'BRAIN_REQUEST_INVALID', message: 'bad token=secret-xyz', retryable: false } }));
    });
    const adapter = new HttpBrainAdapter({ baseUrl: server.url, token: 'secret-xyz', maxAttempts: 1 });
    const error = await expectBrainError(adapter.invoke(makeRequest()), 'BRAIN_REQUEST_INVALID');
    expect(error.message).not.toContain('secret-xyz');
    expect(error.message).toContain('token=***');

    const plainServer = await startServer((_req, res) => {
      res.writeHead(500, { 'content-type': 'text/plain' });
      res.end('raw secret token=secret-xyz');
    });
    const plainAdapter = new HttpBrainAdapter({ baseUrl: plainServer.url, token: 'secret-xyz', maxAttempts: 1 });
    const plainError = await expectBrainError(plainAdapter.invoke(makeRequest()), 'BRAIN_UNAVAILABLE');
    expect(plainError.message).not.toContain('secret-xyz');
    const emptyServer = await startServer((_req, res) => {
      res.writeHead(404);
      res.end();
    });
    const emptyAdapter = new HttpBrainAdapter({ baseUrl: emptyServer.url, token: 't', maxAttempts: 1 });
    const emptyError = await expectBrainError(emptyAdapter.invoke(makeRequest()), 'BRAIN_UNAVAILABLE');
    expect(emptyError.message).toContain('HTTP 404');
    const malformedBodyServer = await startServer((_req, res) => {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'not-object' }));
    });
    const malformedAdapter = new HttpBrainAdapter({ baseUrl: malformedBodyServer.url, token: 't', maxAttempts: 1 });
    expect((await expectBrainError(malformedAdapter.invoke(makeRequest()), 'BRAIN_REQUEST_INVALID')).message).toBeTruthy();
  });

  it('200 返回非法 JSON 时按可重试 Schema 错误处理，耗尽后抛 json_parse_failed', async () => {
    let calls = 0;
    const server = await startServer((_req, res, body) => {
      calls += 1;
      res.writeHead(200, { 'content-type': 'application/json' });
      if (calls === 1) {
        res.end('not-json');
        return;
      }
      res.end(JSON.stringify(okResponse(JSON.parse(body) as BrainRequest)));
    });
    const recorder = new MemoryBrainCallRecorder();
    const recordingAdapter = new HttpBrainAdapter({
      baseUrl: server.url,
      token: 't',
      maxAttempts: 2,
      retryBaseDelayMs: 0,
      recorder,
    });
    expect((await recordingAdapter.invoke(makeRequest())).status).toBe('ok');
    expect(recorder.records[0].meta.validation.passed).toBe(false);
    expect(recorder.records[0].meta.validation.errors[0].code).toBe('json_parse_failed');

    const alwaysBad = await startServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('not-json');
    });
    const badAdapter = new HttpBrainAdapter({
      baseUrl: alwaysBad.url,
      token: 't',
      maxAttempts: 2,
      retryBaseDelayMs: 0,
    });
    const error = await expectBrainError(badAdapter.invoke(makeRequest()), 'BRAIN_SCHEMA_INVALID');
    expect(error.reasonCode).toBe('json_parse_failed');
    expect(alwaysBad.requests).toHaveLength(2);
  });

  it('超时、外部取消与连接失败', async () => {
    const slowServer = await startServer((_req, res, body) => {
      setTimeout(() => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(okResponse(JSON.parse(body) as BrainRequest)));
      }, 120);
    });
    const timeoutAdapter = new HttpBrainAdapter({
      baseUrl: slowServer.url,
      token: 't',
      timeoutMs: 25,
      maxAttempts: 2,
      retryBaseDelayMs: 0,
    });
    const timeoutError = await expectBrainError(timeoutAdapter.invoke(makeRequest()), 'BRAIN_TIMEOUT');
    expect(timeoutError.reasonCode).toBe('request_timeout');
    expect(timeoutError.retryable).toBe(true);
    expect(slowServer.requests.length).toBeGreaterThanOrEqual(2);

    const preAborted = new AbortController();
    preAborted.abort();
    const preAdapter = new HttpBrainAdapter({ baseUrl: slowServer.url, token: 't', maxAttempts: 1 });
    const preError = await expectBrainError(
      preAdapter.invoke(makeRequest(), { signal: preAborted.signal }),
      'BRAIN_TIMEOUT',
    );
    expect(preError.retryable).toBe(false);

    const abortController = new AbortController();
    const abortAdapter = new HttpBrainAdapter({
      baseUrl: slowServer.url,
      token: 't',
      timeoutMs: 1000,
      maxAttempts: 2,
      retryBaseDelayMs: 0,
    });
    const pending = abortAdapter.invoke(makeRequest(), { signal: abortController.signal });
    setTimeout(() => abortController.abort(), 10);
    const abortError = await expectBrainError(pending, 'BRAIN_TIMEOUT');
    expect(abortError.retryable).toBe(false);

    const closed = await startServer((_req, res) => res.end());
    const deadUrl = closed.url;
    await closed.close();
    servers.splice(servers.indexOf(closed), 1);
    const deadAdapter = new HttpBrainAdapter({
      baseUrl: deadUrl,
      token: 't',
      maxAttempts: 1,
      retryBaseDelayMs: 0,
      connectTimeoutMs: 50,
    });
    const deadError = await expectBrainError(deadAdapter.invoke(makeRequest()), 'BRAIN_UNAVAILABLE');
    expect(deadError.reasonCode).toBe('backend_unreachable');
  });

  it('postJson 直接调用覆盖预取消与自身超时定时器', async () => {
    const server = await startServer((_req, res) => {
      setTimeout(() => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{}');
      }, 120);
    });
    const url = new URL(`${server.url}/v1/brain/invoke`);
    const preAborted = new AbortController();
    preAborted.abort();
    try {
      await postJson(url, '{}', {}, { timeoutMs: 50, connectTimeoutMs: 50, signal: preAborted.signal });
      throw new Error('expected');
    } catch (error) {
      expect(error).toBeInstanceOf(BrainError);
      expect((error as BrainError).code).toBe('BRAIN_TIMEOUT');
      expect((error as BrainError).retryable).toBe(false);
    }
    try {
      await postJson(url, '{}', {}, { timeoutMs: 20, connectTimeoutMs: 50, signal: new AbortController().signal });
      throw new Error('expected');
    } catch (error) {
      expect(error).toBeInstanceOf(BrainError);
      expect((error as BrainError).code).toBe('BRAIN_TIMEOUT');
      expect((error as BrainError).retryable).toBe(true);
    }
  });

  it('响应缺少 usage 时估算 Token 并写入预算与记录', async () => {
    const server = await startServer((_req, res, body) => {
      const request = JSON.parse(body) as BrainRequest;
      const base = okResponse(request);
      delete base.usage;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(base));
    });
    const budget = new BrainBudget({ maxCalls: 5, maxTokens: 100000 });
    const recorder = new MemoryBrainCallRecorder();
    const adapter = new HttpBrainAdapter({
      baseUrl: server.url,
      token: 't',
      budget,
      recorder,
    });
    const response = await adapter.invoke(makeRequest(), { timeout_ms: 5000 });
    expect(response.usage).toBeUndefined();
    expect(budget.snapshot().estimated).toBe(true);
    expect(recorder.records[0].meta.tokens_estimated).toBe(true);
    expect(recorder.records[0].meta.http_status).toBe(200);
  });
});

describe('HttpBrainAdapter invokeSingleAttempt', () => {
  it('成功请求只发送一次；可重试错误不触发内部重试', async () => {
    const server = await startServer((_req, res, body) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(okResponse(JSON.parse(body) as BrainRequest)));
    });
    const adapter = new HttpBrainAdapter({
      baseUrl: server.url,
      token: 't',
      maxAttempts: 3,
      retryBaseDelayMs: 0,
    });
    const ok = await adapter.invokeSingleAttempt(makeRequest());
    expect(ok.status).toBe('ok');
    expect(server.requests).toHaveLength(1);

    let calls = 0;
    const failing = await startServer((_req, res) => {
      calls += 1;
      res.writeHead(503, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { code: 'BRAIN_UNAVAILABLE', message: 'down', retryable: true } }));
    });
    const failingAdapter = new HttpBrainAdapter({
      baseUrl: failing.url,
      token: 't',
      maxAttempts: 3,
      retryBaseDelayMs: 0,
    });
    const error = await expectBrainError(failingAdapter.invokeSingleAttempt(makeRequest()), 'BRAIN_UNAVAILABLE');
    expect(error.retryable).toBe(true);
    expect(calls).toBe(1);
  });
});
