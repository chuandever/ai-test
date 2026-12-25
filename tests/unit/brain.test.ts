import fs from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { AitestError } from '../../src/core/errors.js';
import {
  BRAIN_TASKS,
  DEFAULT_ANTHROPIC_VERSION,
  DEFAULT_BRAIN_MAX_TOKENS,
  DEFAULT_BRAIN_TIMEOUT_MS,
  HttpBrainClient,
  assertBrainRequest,
  loadAgentProfile,
  parseAgentProfile,
  type BrainRequest,
  type HttpBrainClientOptions,
} from '../../src/core/brain.js';
import { cleanup, tempDir } from '../helpers.js';

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['answer'],
  properties: { answer: { type: 'string' } },
};

const REQUEST: BrainRequest = {
  task: 'understand',
  schema: SCHEMA,
  context: { language: 'zh-CN', requirement: '列表至少展示 3 条记录' },
};

interface FetchCall {
  url: string;
  init?: RequestInit;
}

function mockFetch(
  handler: (url: string, init?: RequestInit) => Promise<Response>,
): { fetchImpl: typeof fetch; calls: FetchCall[] } {
  const calls: FetchCall[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    calls.push({ url, init });
    return handler(url, init);
  }) as typeof fetch;
  return { fetchImpl, calls };
}

function bodyOf(init?: RequestInit): Record<string, unknown> {
  return JSON.parse(String(init?.body)) as Record<string, unknown>;
}

function apiResponse(
  text: string,
  options: {
    status?: number;
    model?: string | null;
    usage?: unknown;
    blocks?: unknown[];
    stopReason?: string;
  } = {},
): Response {
  const payload: Record<string, unknown> = {
    stop_reason: options.stopReason ?? 'end_turn',
    content: options.blocks ?? [
      { type: 'thinking', thinking: '先读 schema 再作答' },
      { type: 'text', text },
    ],
  };
  if (options.model !== null) {
    payload.model = options.model ?? 'endpoint-model';
  }
  if ('usage' in options) {
    payload.usage = options.usage;
  } else {
    payload.usage = { input_tokens: 12, output_tokens: 8 };
  }
  return new Response(JSON.stringify(payload), {
    status: options.status ?? 200,
    headers: { 'content-type': 'application/json' },
  });
}

function baseOptions(overrides: Partial<HttpBrainClientOptions> = {}): HttpBrainClientOptions {
  const { fetchImpl } = mockFetch(async () => apiResponse('{"answer":"ok"}'));
  return {
    endpoint: 'https://brain.test/api/',
    apiKey: 'test-secret-key',
    model: 'test-model',
    instructions: '只输出 JSON。',
    timeoutMs: 100,
    maxRetries: 0,
    retryDelayMs: 0,
    fetchImpl,
    sleep: async () => {},
    now: () => 1000,
    ...overrides,
  };
}

async function captureBrainError(promise: Promise<unknown>): Promise<AitestError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(AitestError);
    return error as AitestError;
  }
  throw new Error('预期调用失败，但实际成功返回');
}

describe('brain / BrainRequest 契约与请求校验', () => {
  it('任务枚举固定为四类', () => {
    expect([...BRAIN_TASKS]).toEqual(['understand', 'plan', 'design', 'triage']);
  });

  it('接受四类任务与任意合法上下文', () => {
    for (const task of BRAIN_TASKS) {
      expect(() => assertBrainRequest({ task, schema: SCHEMA, context: null })).not.toThrow();
      expect(() => assertBrainRequest({ task, schema: SCHEMA, context: {} })).not.toThrow();
    }
  });

  it('拒绝非法请求并给出稳定错误码', async () => {
    const cases: Array<[unknown, string]> = [
      [null, 'JSON 对象'],
      [[], 'JSON 对象'],
      [{ task: 'unknown', schema: SCHEMA, context: {} }, '不支持的 Brain 任务'],
      [{ schema: SCHEMA, context: {} }, '不支持的 Brain 任务'],
      [{ task: 'understand', schema: [], context: {} }, '非空 JSON Schema'],
      [{ task: 'understand', schema: {}, context: {} }, '非空 JSON Schema'],
      [{ task: 'understand', schema: SCHEMA }, 'context 不能为空'],
      [{ task: 'understand', schema: SCHEMA, context: undefined }, 'context 不能为空'],
    ];
    for (const [request, message] of cases) {
      let captured: AitestError | undefined;
      try {
        assertBrainRequest(request);
      } catch (error) {
        captured = error as AitestError;
      }
      expect(captured).toBeInstanceOf(AitestError);
      expect(captured?.code).toBe('USAGE');
      expect(captured?.message).toContain(message);
      expect(captured?.details?.brain_code).toBe('INVALID_REQUEST');
      expect(captured?.details?.category).toBe('brain');
      expect(captured?.details?.retryable).toBe(false);
      expect(captured?.details?.attempts).toBe(0);
      expect(captured?.hint).toBeTruthy();
    }
  });
});

describe('brain / agent 档案解析', () => {
  it('解析导出的 agent 档案并保留可选字段', () => {
    expect(
      parseAgentProfile({
        id: ' agent-1 ',
        name: ' brain ',
        model: ' model-x ',
        instructions: '只输出 JSON。',
        runtime_id: 'ignored',
      }),
    ).toEqual({ agentId: 'agent-1', name: 'brain', model: 'model-x', instructions: '只输出 JSON。' });
    expect(
      parseAgentProfile({ agent_id: 'agent-2', model: 'm', instructions: 'i' }),
    ).toEqual({ agentId: 'agent-2', model: 'm', instructions: 'i' });
    expect(parseAgentProfile({ model: 'm', instructions: 'i' })).toEqual({
      model: 'm',
      instructions: 'i',
    });
  });

  it('缺失或非法的 model / instructions 抛出 CONFIG', () => {
    const badInputs: unknown[] = [
      null,
      'text',
      { instructions: 'i' },
      { model: '  ', instructions: 'i' },
      { model: 'm' },
      { model: 'm', instructions: '   ' },
    ];
    for (const input of badInputs) {
      let captured: AitestError | undefined;
      try {
        parseAgentProfile(input);
      } catch (error) {
        captured = error as AitestError;
      }
      expect(captured).toBeInstanceOf(AitestError);
      expect(captured?.code).toBe('CONFIG');
      expect(captured?.details?.brain_code).toBe('CONFIG');
    }
  });

  it('loadAgentProfile 读取文件并区分缺失/坏 JSON', () => {
    const dir = tempDir('aitest-brain-profile-');
    try {
      const validPath = path.join(dir, 'profile.json');
      fs.writeFileSync(validPath, JSON.stringify({ model: 'm', instructions: 'i' }));
      expect(loadAgentProfile(validPath)).toEqual({ model: 'm', instructions: 'i' });

      const invalidPath = path.join(dir, 'broken.json');
      fs.writeFileSync(invalidPath, '{');
      expect(() => loadAgentProfile(invalidPath)).toThrow(/不是合法 JSON/);

      expect(() => loadAgentProfile(path.join(dir, 'missing.json'))).toThrow(/无法读取/);
    } finally {
      cleanup(dir);
    }
  });
});

describe('brain / HttpBrainClient 配置校验', () => {
  it('校验 endpoint、凭据、提示词、超时与重试参数', () => {
    const badOptions: Array<[Partial<HttpBrainClientOptions>, RegExp]> = [
      [{ endpoint: 'not-a-url' }, /endpoint 不是合法 URL/],
      [{ endpoint: 'ftp://brain.test' }, /协议不受支持/],
      [{ apiKey: '   ' }, /apiKey 不能为空/],
      [{ model: '' }, /model 不能为空/],
      [{ instructions: ' ' }, /instructions 不能为空/],
      [{ timeoutMs: 0 }, /timeoutMs 必须是正整数/],
      [{ timeoutMs: 1.5 }, /timeoutMs 必须是正整数/],
      [{ maxRetries: -1 }, /maxRetries 必须是非负整数/],
      [{ maxRetries: 0.5 }, /maxRetries 必须是非负整数/],
      [{ retryDelayMs: -1 }, /retryDelayMs 必须是非负整数/],
      [{ maxTokens: 0 }, /maxTokens 必须是正整数/],
      [{ anthropicVersion: '' }, /anthropicVersion 不能为空/],
      [{ fetchImpl: 'not-a-function' as unknown as typeof fetch }, /没有可用的 fetch/],
    ];
    for (const [override, pattern] of badOptions) {
      let captured: AitestError | undefined;
      try {
        const options = baseOptions(override);
        // 触发构造校验；若构造成功则显式失败
        new HttpBrainClient(options);
      } catch (error) {
        captured = error as AitestError;
      }
      expect(captured, `期望匹配 ${pattern}`).toBeInstanceOf(AitestError);
      expect(captured?.code).toBe('CONFIG');
      expect(captured?.message).toMatch(pattern);
      expect(captured?.details?.brain_code).toBe('CONFIG');
    }
  });

  it('使用默认参数并向端点发送合并后的请求', async () => {
    const { fetchImpl, calls } = mockFetch(async () => apiResponse('{"answer":"ok"}'));
    const client = new HttpBrainClient({
      endpoint: 'https://brain.test/apps/anthropic///',
      apiKey: ' test-secret-key ',
      model: ' model-x ',
      instructions: '只输出 JSON。',
      fetchImpl,
    });
    const result = await client.call<{ answer: string }>(REQUEST);
    expect(result.output).toEqual({ answer: 'ok' });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://brain.test/apps/anthropic/v1/messages');
    expect(calls[0].init?.method).toBe('POST');
    const headers = calls[0].init?.headers as Record<string, string>;
    expect(headers['content-type']).toBe('application/json');
    expect(headers['x-api-key']).toBe('test-secret-key');
    expect(headers['anthropic-version']).toBe(DEFAULT_ANTHROPIC_VERSION);
    expect(calls[0].init?.signal).toBeInstanceOf(AbortSignal);
    const body = bodyOf(calls[0].init);
    expect(body.model).toBe('model-x');
    expect(body.max_tokens).toBe(DEFAULT_BRAIN_MAX_TOKENS);
    expect(body.system).toBe('只输出 JSON。');
    expect(body.messages).toEqual([
      {
        role: 'user',
        content: JSON.stringify({ task: REQUEST.task, schema: REQUEST.schema, context: REQUEST.context }, null, 2),
      },
    ]);
    expect(DEFAULT_BRAIN_TIMEOUT_MS).toBe(120_000);
  });

  it('透传自定义 maxTokens 与 anthropicVersion，缺失 usage/model 时保持稳健', async () => {
    const { fetchImpl, calls } = mockFetch(async () =>
      apiResponse('{"answer":"ok"}', { model: null, usage: { input_tokens: 'x' } }),
    );
    const client = new HttpBrainClient(
      baseOptions({ fetchImpl, maxTokens: 128, anthropicVersion: '2024-01-01' }),
    );
    const result = await client.call(REQUEST);
    expect(result.model).toBe('test-model');
    expect(result.usage).toBeUndefined();
    expect(result.durationMs).toBe(0);
    expect(bodyOf(calls[0].init).max_tokens).toBe(128);
    expect((calls[0].init?.headers as Record<string, string>)['anthropic-version']).toBe('2024-01-01');
  });

  it('响应模型名、usage、多个文本块与代码围栏都能正确解析', async () => {
    let clock = 1000;
    const { fetchImpl } = mockFetch(async () =>
      apiResponse('```json\n{"answer":"ok"}\n```', {
        model: 'actual-model',
        blocks: [
          { type: 'thinking', thinking: '跳过' },
          { type: 'text', text: '```json\n' },
          { type: 'text', text: '{"answer":"ok"}\n```' },
          null,
          { type: 'text', text: 123 },
        ],
        usage: { input_tokens: 20, output_tokens: 10 },
      }),
    );
    const client = new HttpBrainClient(
      baseOptions({
        fetchImpl,
        now: () => {
          clock += 15;
          return clock;
        },
      }),
    );
    const result = await client.call<{ answer: string }>(REQUEST);
    expect(result).toMatchObject({
      task: 'understand',
      output: { answer: 'ok' },
      rawText: '{"answer":"ok"}',
      model: 'actual-model',
      attempts: 1,
      durationMs: 15,
      usage: { input_tokens: 20, output_tokens: 10 },
    });
  });

  it('每次调用只注入当次上下文，不携带上一轮消息', async () => {
    const { fetchImpl, calls } = mockFetch(async () => apiResponse('{"answer":"ok"}'));
    const client = new HttpBrainClient(baseOptions({ fetchImpl }));
    await client.call({
      task: 'understand',
      schema: SCHEMA,
      context: { marker: 'first-call-context' },
    });
    await client.call({
      task: 'design',
      schema: SCHEMA,
      context: { marker: 'second-call-context' },
    });
    expect(calls).toHaveLength(2);
    const secondBody = bodyOf(calls[1].init);
    const messages = secondBody.messages as Array<{ role: string; content: string }>;
    expect(messages).toHaveLength(1);
    expect(messages[0].role).toBe('user');
    expect(messages[0].content).toContain('second-call-context');
    expect(messages[0].content).not.toContain('first-call-context');
    expect(JSON.stringify(secondBody)).not.toContain('first-call-context');
  });
});

describe('brain / HttpBrainClient 错误处理与重试', () => {
  it('网络异常与超时都会重试，耗尽后抛出稳定错误', async () => {
    let networkCalls = 0;
    const networkClient = new HttpBrainClient(
      baseOptions({
        maxRetries: 1,
        retryDelayMs: 25,
        sleep: async () => {},
        fetchImpl: (async () => {
          networkCalls += 1;
          throw new Error('connect refused');
        }) as typeof fetch,
      }),
    );
    const networkError = await captureBrainError(networkClient.call(REQUEST));
    expect(networkCalls).toBe(2);
    expect(networkError.code).toBe('FAILED');
    expect(networkError.details?.brain_code).toBe('NETWORK');
    expect(networkError.details?.attempts).toBe(2);
    expect(networkError.details?.retryable).toBe(true);
    expect(networkError.message).toContain('connect refused');

    const timeoutClient = new HttpBrainClient(
      baseOptions({
        timeoutMs: 10,
        maxRetries: 0,
        fetchImpl: (async (_input: RequestInfo | URL, init?: RequestInit) => {
          return new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              const error = new Error('aborted');
              error.name = 'AbortError';
              reject(error);
            });
          });
        }) as typeof fetch,
      }),
    );
    const timeoutError = await captureBrainError(timeoutClient.call(REQUEST));
    expect(timeoutError.details?.brain_code).toBe('TIMEOUT');
    expect(timeoutError.details?.retryable).toBe(true);
    expect(timeoutError.message).toContain('10ms');
  });

  it('底层请求忽略 AbortSignal 时，超时仍能按时返回', async () => {
    const client = new HttpBrainClient(
      baseOptions({
        timeoutMs: 10,
        maxRetries: 0,
        fetchImpl: (() => new Promise<Response>(() => {})) as typeof fetch,
      }),
    );
    const error = await captureBrainError(client.call(REQUEST));
    expect(error.details?.brain_code).toBe('TIMEOUT');
  });

  it('读取响应体失败按网络错误处理', async () => {
    const client = new HttpBrainClient(
      baseOptions({
        maxRetries: 0,
        fetchImpl: (async () => ({
          ok: true,
          status: 200,
          text: async () => {
            throw new Error('stream closed');
          },
        })) as unknown as typeof fetch,
      }),
    );
    const error = await captureBrainError(client.call(REQUEST));
    expect(error.details?.brain_code).toBe('NETWORK');
    expect(error.message).toContain('stream closed');
  });

  it('可重试 HTTP 状态按指数退避重试并最终成功', async () => {
    for (const status of [408, 409, 429, 500, 503]) {
      const delays: number[] = [];
      let count = 0;
      const retryFetch = mockFetch(async () => {
        count += 1;
        return count === 1 ? new Response('busy', { status }) : apiResponse('{"answer":"ok"}');
      });
      const client = new HttpBrainClient(
        baseOptions({
          fetchImpl: retryFetch.fetchImpl,
          maxRetries: 2,
          retryDelayMs: 10,
          sleep: async (ms) => {
            delays.push(ms);
          },
        }),
      );
      const result = await client.call<{ answer: string }>(REQUEST);
      expect(result.attempts).toBe(2);
      expect(delays).toEqual([10]);
      expect(retryFetch.calls).toHaveLength(2);
    }
  });

  it('重试耗尽后保留最后一次错误与指数退避序列', async () => {
    const delays: number[] = [];
    const { fetchImpl, calls } = mockFetch(async () =>
      new Response(JSON.stringify({ error: { message: 'service down' } }), { status: 503 }),
    );
    const client = new HttpBrainClient(
      baseOptions({
        fetchImpl,
        maxRetries: 2,
        retryDelayMs: 10,
        sleep: async (ms) => {
          delays.push(ms);
        },
      }),
    );
    const error = await captureBrainError(client.call(REQUEST));
    expect(calls).toHaveLength(3);
    expect(delays).toEqual([10, 20]);
    expect(error.details).toMatchObject({
      brain_code: 'HTTP',
      retryable: true,
      attempts: 3,
      status: 503,
    });
    expect(error.message).toBe('大脑接口返回 HTTP 503：service down');
  });

  it('不可重试 HTTP 状态立即失败且不回显凭据', async () => {
    const { fetchImpl, calls } = mockFetch(async () =>
      new Response(
        JSON.stringify({ error: { message: 'invalid key test-secret-key' } }),
        { status: 401 },
      ),
    );
    const client = new HttpBrainClient(
      baseOptions({ fetchImpl, maxRetries: 2, retryDelayMs: 10 }),
    );
    const error = await captureBrainError(client.call(REQUEST));
    expect(calls).toHaveLength(1);
    expect(error.details).toMatchObject({
      brain_code: 'HTTP',
      retryable: false,
      attempts: 1,
      status: 401,
    });
    expect(error.message).toContain('<redacted>');
    expect(error.message).not.toContain('test-secret-key');
    expect(JSON.stringify(error.details)).not.toContain('test-secret-key');
    expect(error.hint).toContain('凭据');
  });

  it('网络错误文案同样脱敏；HTTP 错误体支持多种形态', async () => {
    const leaked = new HttpBrainClient(
      baseOptions({
        maxRetries: 0,
        fetchImpl: (async () => {
          throw new Error('bad key test-secret-key');
        }) as typeof fetch,
      }),
    );
    const networkError = await captureBrainError(leaked.call(REQUEST));
    expect(networkError.message).toContain('<redacted>');
    expect(networkError.message).not.toContain('test-secret-key');

    const bodies: Array<[string, string]> = [
      [JSON.stringify({ error: 'plain error' }), 'plain error'],
      [JSON.stringify({ message: 'top message' }), 'top message'],
      ['<html>gateway down</html>', '<html>gateway down</html>'],
      ['', '大脑接口返回 HTTP 400'],
      [`${'x'.repeat(300)}`, `${'x'.repeat(200)}…`],
    ];
    for (const [body, expected] of bodies) {
      const { fetchImpl } = mockFetch(async () => new Response(body, { status: 400 }));
      const client = new HttpBrainClient(baseOptions({ fetchImpl, maxRetries: 0 }));
      const error = await captureBrainError(client.call(REQUEST));
      expect(error.details?.brain_code).toBe('HTTP');
      expect(error.message).toContain(expected);
    }
  });

  it('接口响应包不是 JSON 或缺少 content 时按 HTTP 错误处理', async () => {
    for (const [body, expected] of [
      ['not-json', '非 JSON 响应'],
      ['{"foo":1}', '缺少 content 数组'],
      ['{"content":"x"}', '缺少 content 数组'],
    ] as Array<[string, string]>) {
      const { fetchImpl } = mockFetch(async () => new Response(body, { status: 200 }));
      const client = new HttpBrainClient(baseOptions({ fetchImpl, maxRetries: 1, retryDelayMs: 0 }));
      const error = await captureBrainError(client.call(REQUEST));
      expect(error.details).toMatchObject({ brain_code: 'HTTP', attempts: 2, retryable: true });
      expect(error.message).toContain(expected);
    }
  });

  it('空文本 / 非法 JSON / 单行围栏都会失败并重试', async () => {
    for (const [text, code, expected] of [
      ['   ', 'EMPTY_RESPONSE', '文本内容为空'],
      ['not json', 'INVALID_JSON', '不是合法 JSON'],
      ['```{"answer":"ok"}```', 'INVALID_JSON', '不是合法 JSON'],
    ] as Array<[string, string, string]>) {
      const { fetchImpl } = mockFetch(async () => apiResponse(text));
      const client = new HttpBrainClient(baseOptions({ fetchImpl, maxRetries: 1, retryDelayMs: 0 }));
      const error = await captureBrainError(client.call(REQUEST));
      expect(error.details).toMatchObject({ brain_code: code, attempts: 2, retryable: true });
      expect(error.message).toContain(expected);
    }

    const { fetchImpl } = mockFetch(async () =>
      apiResponse('', { blocks: [{ type: 'thinking', thinking: '没有文本' }] }),
    );
    const client = new HttpBrainClient(baseOptions({ fetchImpl, maxRetries: 0 }));
    const error = await captureBrainError(client.call(REQUEST));
    expect(error.details?.brain_code).toBe('EMPTY_RESPONSE');
  });

  it('输出被 max_tokens 截断时明确失败且不重试', async () => {
    const { fetchImpl, calls } = mockFetch(async () =>
      apiResponse('{"answer":"partial"}', { stopReason: 'max_tokens' }),
    );
    const client = new HttpBrainClient(
      baseOptions({ fetchImpl, maxRetries: 2, retryDelayMs: 10 }),
    );
    const error = await captureBrainError(client.call(REQUEST));
    expect(calls).toHaveLength(1);
    expect(error.details).toMatchObject({
      brain_code: 'TRUNCATED',
      retryable: false,
      attempts: 1,
      status: 200,
    });
    expect(error.message).toContain('max_tokens');
    expect(error.hint).toContain('maxTokens');
  });

  it('schema 校验失败会重试，重试成功返回合法结果', async () => {
    let count = 0;
    const { fetchImpl, calls } = mockFetch(async () => {
      count += 1;
      return count === 1
        ? apiResponse('{"wrong":1}')
        : apiResponse('{"answer":"ok"}');
    });
    const client = new HttpBrainClient(
      baseOptions({ fetchImpl, maxRetries: 1, retryDelayMs: 0 }),
    );
    const result = await client.call<{ answer: string }>(REQUEST);
    expect(calls).toHaveLength(2);
    expect(result.attempts).toBe(2);
    expect(result.output).toEqual({ answer: 'ok' });
  });

  it('schema 校验持续失败时返回结构化 schema_errors', async () => {
    const { fetchImpl } = mockFetch(async () => apiResponse('{"wrong":1}'));
    const client = new HttpBrainClient(
      baseOptions({ fetchImpl, maxRetries: 1, retryDelayMs: 0 }),
    );
    const error = await captureBrainError(client.call(REQUEST));
    expect(error.code).toBe('FAILED');
    expect(error.details?.brain_code).toBe('SCHEMA_INVALID');
    expect(error.details?.attempts).toBe(2);
    expect(error.details?.schema_errors).toEqual([
      { path: '$.answer', keyword: 'required', message: '缺少必填字段' },
      { path: '$.wrong', keyword: 'additionalProperties', message: '不允许额外字段' },
    ]);
    expect(error.hint).toContain('JSON Schema');
  });
});
