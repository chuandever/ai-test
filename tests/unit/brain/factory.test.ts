import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { defaultConfigV1 } from '../../../src/contracts/config.js';
import { V1Error } from '../../../src/contracts/errors.js';
import type { BrainConfigV1 } from '../../../src/contracts/types.js';
import { MemoryBrainCallRecorder } from '../../../src/brain/recorder.js';
import {
  brainBackendOf,
  createBrainAdapter,
  resolveHttpToken,
} from '../../../src/brain/factory.js';
import { buildBrainRequest } from '../../../src/brain/contextBuilder.js';

const BRIDGE_SCRIPT = path.join(process.cwd(), 'tests', 'fixtures', 'brain', 'fake-bridge.mjs');
const dirs: string[] = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aitest-factory-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  while (dirs.length > 0) {
    fs.rmSync(dirs.pop() as string, { recursive: true, force: true });
  }
});

function makeRequest() {
  return buildBrainRequest({
    task: 'understand',
    context: {},
    output: {
      schema_id: 'aitest/brain-response@1#understand',
      json_schema: { type: 'object', required: ['system_model', 'gaps', 'questions', 'navigation_recipes'] },
    },
    now: new Date('2026-12-25T05:00:00Z'),
    seed: 'factory',
  });
}

function expectV1(fn: () => unknown, code: string, reasonCode?: string): V1Error {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(V1Error);
    const v1 = error as V1Error;
    expect(v1.code).toBe(code);
    if (reasonCode) {
      expect(v1.reasonCode).toBe(reasonCode);
    }
    return v1;
  }
  throw new Error('expected V1Error');
}

describe('createBrainAdapter', () => {
  it('默认配置创建 mock 适配器，透传预算/记录器', async () => {
    const config = defaultConfigV1().brain;
    expect(brainBackendOf(config)).toBe('mock');
    const recorder = new MemoryBrainCallRecorder();
    const adapter = createBrainAdapter(config, {
      recorder,
      retryBaseDelayMs: 0,
      now: () => new Date('2026-12-25T05:00:00Z'),
      sleep: async () => {},
    });
    expect(adapter.backend).toBe('mock');
    expect(adapter.describe()).toEqual({
      backend: 'mock',
      model: 'mock',
      agent_id: null,
      prompt_version: 'brain.v1',
      contract_version: 'contract-v1',
    });
    const response = await adapter.invoke(makeRequest());
    expect(response.status).toBe('ok');
    expect(recorder.records).toHaveLength(1);
  });

  it('http 配置解析 env:/file: 令牌引用并在缺失时报 CONFIG_MISSING_INPUT', () => {
    const baseDir = tempDir();
    const tokenFile = path.join(baseDir, 'token.json');
    fs.writeFileSync(tokenFile, JSON.stringify({ key: 'file-token' }), 'utf8');
    const base: BrainConfigV1 = {
      ...defaultConfigV1().brain,
      backend: 'http',
      base_url: 'http://127.0.0.1:8080',
      token_ref: 'env:AITEST_TEST_BRAIN_TOKEN',
    };
    const adapter = createBrainAdapter(base, {
      baseDir,
      env: { ...process.env, AITEST_TEST_BRAIN_TOKEN: 'env-token' },
    });
    expect(adapter.backend).toBe('http');
    expect(adapter.describe().backend).toBe('http');
    expect(adapter.describe().model).toBeNull();
    expect(resolveHttpToken('file:token.json#key', { baseDir, env: {} })).toBe('file-token');
    expect(resolveHttpToken('env:AITEST_TEST_BRAIN_TOKEN', { baseDir, env: { AITEST_TEST_BRAIN_TOKEN: 'x' } })).toBe('x');

    expectV1(
      () => createBrainAdapter(base, { baseDir, env: {} }),
      'CONFIG_MISSING_INPUT',
      'credentials_missing',
    );
    expectV1(
      () => createBrainAdapter({ ...base, token_ref: 'env:UNSET_TOKEN' }, { baseDir, env: {} }),
      'CONFIG_MISSING_INPUT',
      'credentials_missing',
    );
    expectV1(
      () => createBrainAdapter({ ...base, token_ref: 'file:missing.json#key' }, { baseDir, env: {} }),
      'CONFIG',
      'validation_failed',
    );
    expectV1(
      () => resolveHttpToken('plain-token', { baseDir, env: {} }),
      'CONFIG',
      'validation_failed',
    );
    expectV1(
      () => createBrainAdapter({ ...base, base_url: null }, { baseDir, env: {} }),
      'CONFIG_MISSING_INPUT',
      'brain_config_missing',
    );
    expectV1(
      () => createBrainAdapter({ ...base, token_ref: null }, { baseDir, env: {} }),
      'CONFIG_MISSING_INPUT',
      'brain_config_missing',
    );
    expectV1(
      () => resolveHttpToken('env:EMPTY_TOKEN', { baseDir, env: { EMPTY_TOKEN: '   ' } }),
      'CONFIG_MISSING_INPUT',
      'credentials_missing',
    );
    expectV1(
      () => createBrainAdapter({ ...base, token_ref: 'env:EMPTY_TOKEN' }, { baseDir, env: { EMPTY_TOKEN: '   ' } }),
      'CONFIG_MISSING_INPUT',
      'credentials_missing',
    );
    const fileNoKey = path.join(baseDir, 'raw-token.txt');
    fs.writeFileSync(fileNoKey, 'raw', 'utf8');
    expectV1(
      () => createBrainAdapter({ ...base, token_ref: 'file:raw-token.txt#missing' }, { baseDir, env: {} }),
      'CONFIG',
      'validation_failed',
    );
  });

  it('multica-agent 配置要求 agent_id 并透传桥接命令', async () => {
    const base: BrainConfigV1 = {
      ...defaultConfigV1().brain,
      backend: 'multica-agent',
      agent_id: 'agent-factory',
    };
    expectV1(
      () => createBrainAdapter({ ...base, agent_id: null }),
      'CONFIG_MISSING_INPUT',
      'brain_config_missing',
    );
    expectV1(
      () => createBrainAdapter({ ...base, agent_id: '  ' }),
      'CONFIG_MISSING_INPUT',
      'brain_config_missing',
    );
    const adapter = createBrainAdapter(base, {
      bridge: {
        command: process.execPath,
        args: [BRIDGE_SCRIPT, '--mode', 'ok'],
      },
    });
    expect(adapter.backend).toBe('multica-agent');
    expect(adapter.describe().agent_id).toBe('agent-factory');
    const response = await adapter.invoke(makeRequest());
    expect(response.usage?.model).toBe('agent-factory');
  });

  it('prompt_version 缺失与未知后端报错', () => {
    const config = defaultConfigV1().brain;
    expectV1(
      () => createBrainAdapter({ ...config, prompt_version: 'brain.v999' }),
      'CONFIG',
      'brain_config_missing',
    );
    expectV1(
      () => createBrainAdapter({ ...config, backend: 'other' as BrainConfigV1['backend'] }),
      'CONFIG',
      'validation_failed',
    );
    expectV1(
      () => createBrainAdapter({ ...config, prompt_version: '../evil' }),
      'CONFIG',
      'validation_failed',
    );
  });
});
