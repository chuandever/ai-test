import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { BrainError, V1Error } from '../../../src/contracts/errors.js';
import type { BrainRequest } from '../../../src/contracts/types.js';
import { buildBrainRequest } from '../../../src/brain/contextBuilder.js';
import { MulticaAgentBridgeAdapter, resolveBridgeCommand } from '../../../src/brain/backends/multicaAgent.js';
import { validateBrainResponse } from '../../../src/brain/validator.js';

const BRIDGE_SCRIPT = path.join(process.cwd(), 'tests', 'fixtures', 'brain', 'fake-bridge.mjs');

const dirs: string[] = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aitest-bridge-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  while (dirs.length > 0) {
    fs.rmSync(dirs.pop() as string, { recursive: true, force: true });
  }
});

function makeRequest(): BrainRequest {
  return buildBrainRequest({
    task: 'understand',
    context: {},
    output: {
      schema_id: 'aitest/brain-response@1#understand',
      json_schema: {
        type: 'object',
        required: ['system_model', 'gaps', 'questions', 'navigation_recipes'],
      },
    },
    now: new Date('2026-12-25T05:00:00Z'),
    seed: 'bridge',
  });
}

function bridgeAdapter(
  extraArgs: string[],
  options: Partial<ConstructorParameters<typeof MulticaAgentBridgeAdapter>[0]> = {},
): MulticaAgentBridgeAdapter {
  return new MulticaAgentBridgeAdapter({
    agentId: 'agent-bridge-1',
    command: process.execPath,
    args: [BRIDGE_SCRIPT, ...extraArgs],
    maxAttempts: 1,
    retryBaseDelayMs: 0,
    ...options,
  });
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

describe('MulticaAgentBridgeAdapter 桥接边界', () => {
  it('通过 stdin/stdout 单 JSON 调用桥接命令并记录 agent_id', async () => {
    const logFile = path.join(tempDir(), 'requests.jsonl');
    const adapter = bridgeAdapter(['--mode', 'ok', '--log', logFile], { model: 'bridge-model' });
    expect(adapter.describe()).toEqual({
      backend: 'multica-agent',
      model: 'bridge-model',
      agent_id: 'agent-bridge-1',
      prompt_version: 'brain.v1',
      contract_version: 'contract-v1',
    });
    const request = makeRequest();
    const response = await adapter.invoke(request);
    expect(validateBrainResponse(response, request).errors).toEqual([]);
    expect(response.usage?.model).toBe('agent-bridge-1');
    const logged = fs
      .readFileSync(logFile, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as BrainRequest);
    expect(logged).toHaveLength(1);
    expect(logged[0]).toEqual(request);
  });

  it('命令支持数组形式，且未配置时按环境变量/默认命令解析', async () => {
    const adapter = new MulticaAgentBridgeAdapter({
      agentId: 'agent-1',
      command: [process.execPath, BRIDGE_SCRIPT, '--mode', 'ok'],
      maxAttempts: 1,
    });
    const request = makeRequest();
    expect((await adapter.invoke(request)).status).toBe('ok');
    expect(resolveBridgeCommand(['node', 'bridge.mjs'], ['--x'])).toEqual({
      command: 'node',
      args: ['bridge.mjs', '--x'],
    });
    const original = process.env.AITEST_BRAIN_BRIDGE_CMD;
    try {
      process.env.AITEST_BRAIN_BRIDGE_CMD = '/custom/bridge';
      expect(resolveBridgeCommand(undefined, undefined)).toEqual({ command: '/custom/bridge', args: [] });
      delete process.env.AITEST_BRAIN_BRIDGE_CMD;
      expect(resolveBridgeCommand(undefined, [])).toEqual({ command: 'multica', args: [] });
    } finally {
      if (original === undefined) {
        delete process.env.AITEST_BRAIN_BRIDGE_CMD;
      } else {
        process.env.AITEST_BRAIN_BRIDGE_CMD = original;
      }
    }
    expect(() => resolveBridgeCommand([], [])).toThrow(V1Error);
    expect(() => resolveBridgeCommand(['  '], [])).toThrow(V1Error);
    expect(() => resolveBridgeCommand('   ', [])).toThrow(V1Error);
  });

  it('缺少 agent_id 时拒绝构造', () => {
    for (const agentId of ['', '   ']) {
      try {
        new MulticaAgentBridgeAdapter({ agentId, command: process.execPath });
        throw new Error('expected');
      } catch (error) {
        expect(error).toBeInstanceOf(V1Error);
        expect((error as V1Error).code).toBe('CONFIG_MISSING_INPUT');
        expect((error as V1Error).reasonCode).toBe('brain_config_missing');
      }
    }
  });

  it('桥接错误 JSON 映射错误码、重试策略与脱敏消息', async () => {
    const logFile = path.join(tempDir(), 'flaky.jsonl');
    const delays: number[] = [];
    const retryAdapter = bridgeAdapter(['--mode', 'error', '--log', logFile], {
      maxAttempts: 2,
      retryBaseDelayMs: 30,
      sleep: async (ms) => {
        delays.push(ms);
      },
    });
    const rateError = await expectBrainError(retryAdapter.invoke(makeRequest()), 'BRAIN_RATE_LIMITED');
    expect(rateError.reasonCode).toBe('too_many_requests');
    expect(rateError.retryable).toBe(true);
    expect(rateError.message).not.toContain('secret-abc');
    expect(delays).toEqual([30]);
    expect(fs.readFileSync(logFile, 'utf8').trim().split('\n')).toHaveLength(2);

    const authAdapter = bridgeAdapter(['--mode', 'error-auth'], { maxAttempts: 3 });
    const authError = await expectBrainError(authAdapter.invoke(makeRequest()), 'BRAIN_AUTH_FAILED');
    expect(authError.retryable).toBe(false);
    expect(authError.message).not.toContain('secret-abc');

    const unknownAdapter = bridgeAdapter(['--mode', 'error-unknown-code'], { maxAttempts: 1 });
    const unknownError = await expectBrainError(unknownAdapter.invoke(makeRequest()), 'BRAIN_UNAVAILABLE');
    expect(unknownError.reasonCode).toBe('backend_unreachable');
    expect(unknownError.retryable).toBe(true);

    const plainAdapter = bridgeAdapter(['--mode', 'error-plain'], { maxAttempts: 1 });
    const plainError = await expectBrainError(plainAdapter.invoke(makeRequest()), 'BRAIN_UNAVAILABLE');
    expect(plainError.message).not.toContain('secret-abc');
    expect(plainError.retryable).toBe(true);

    const emptyAdapter = bridgeAdapter(['--mode', 'error-empty'], { maxAttempts: 1 });
    await expectBrainError(emptyAdapter.invoke(makeRequest()), 'BRAIN_UNAVAILABLE');

    const noErrorKey = bridgeAdapter(['--mode', 'error-no-error-key'], { maxAttempts: 1 });
    await expectBrainError(noErrorKey.invoke(makeRequest()), 'BRAIN_UNAVAILABLE');
  });

  it('非零退出但 stdout 非法、JSON 解析失败与重试后成功', async () => {
    const invalidAdapter = bridgeAdapter(['--mode', 'invalid-json'], { maxAttempts: 1 });
    const invalidError = await expectBrainError(invalidAdapter.invoke(makeRequest()), 'BRAIN_SCHEMA_INVALID');
    expect(invalidError.reasonCode).toBe('json_parse_failed');

    const dir = tempDir();
    const stateFile = path.join(dir, 'state');
    const logFile = path.join(dir, 'log.jsonl');
    const flakyAdapter = bridgeAdapter(
      ['--mode', 'flaky', '--state', stateFile, '--log', logFile],
      { maxAttempts: 2, retryBaseDelayMs: 0 },
    );
    const response = await flakyAdapter.invoke(makeRequest());
    expect(response.status).toBe('ok');
    const requests = fs
      .readFileSync(logFile, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as BrainRequest);
    expect(requests).toHaveLength(2);
    expect(requests[0].request_id).not.toBe(requests[1].request_id);
    expect(requests[1].metadata.retry_of).toBe(requests[0].request_id);
  });

  it('超时、外部取消与命令不可用', async () => {
    const timeoutAdapter = bridgeAdapter(['--mode', 'delay', '--delay', '200'], {
      maxAttempts: 2,
      retryBaseDelayMs: 0,
      timeoutMs: 25,
    });
    const timeoutError = await expectBrainError(timeoutAdapter.invoke(makeRequest()), 'BRAIN_TIMEOUT');
    expect(timeoutError.reasonCode).toBe('request_timeout');
    expect(timeoutError.retryable).toBe(true);

    const preAborted = new AbortController();
    preAborted.abort();
    const preAdapter = bridgeAdapter(['--mode', 'ok'], { maxAttempts: 1 });
    const preError = await expectBrainError(
      preAdapter.invoke(makeRequest(), { signal: preAborted.signal }),
      'BRAIN_TIMEOUT',
    );
    expect(preError.retryable).toBe(false);

    const controller = new AbortController();
    const abortAdapter = bridgeAdapter(['--mode', 'delay', '--delay', '200'], {
      maxAttempts: 2,
      retryBaseDelayMs: 0,
      timeoutMs: 1000,
    });
    const pending = abortAdapter.invoke(makeRequest(), { signal: controller.signal });
    setTimeout(() => controller.abort(), 15);
    const abortError = await expectBrainError(pending, 'BRAIN_TIMEOUT');
    expect(abortError.retryable).toBe(false);

    const missingAdapter = new MulticaAgentBridgeAdapter({
      agentId: 'a',
      command: '/definitely-not-a-real-binary-aitest',
      maxAttempts: 1,
      retryBaseDelayMs: 0,
    });
    const missingError = await expectBrainError(missingAdapter.invoke(makeRequest()), 'BRAIN_UNAVAILABLE');
    expect(missingError.reasonCode).toBe('backend_unreachable');
  });
});

describe('MulticaAgentBridgeAdapter invokeSingleAttempt', () => {
  it('只执行一次桥接调用，不触发内部重试', async () => {
    const okAdapter = bridgeAdapter(['--mode', 'ok'], { maxAttempts: 3 });
    const response = await okAdapter.invokeSingleAttempt(makeRequest());
    expect(response.status).toBe('ok');

    const dir = tempDir();
    const stateFile = path.join(dir, 'state');
    const logFile = path.join(dir, 'log.jsonl');
    const flaky = bridgeAdapter(
      ['--mode', 'flaky', '--state', stateFile, '--log', logFile],
      { maxAttempts: 3, retryBaseDelayMs: 0 },
    );
    const error = await expectBrainError(flaky.invokeSingleAttempt(makeRequest()), 'BRAIN_UNAVAILABLE');
    expect(error.retryable).toBe(true);
    const logged = fs.readFileSync(logFile, 'utf8').trim().split('\n').filter((line) => line.length > 0);
    expect(logged).toHaveLength(1);
  });
});
