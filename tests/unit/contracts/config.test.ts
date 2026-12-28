import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  defaultConfigV1,
  loadConfigV1,
  parseConfigV1,
} from '../../../src/contracts/config.js';
import { V1Error } from '../../../src/contracts/errors.js';
import type { ConfigV1 } from '../../../src/contracts/types.js';

const dirs: string[] = [];

function tempProject(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aitest-config-'));
  dirs.push(dir);
  return dir;
}

function writeConfig(dir: string, content: string): void {
  fs.writeFileSync(path.join(dir, 'aitest.yaml'), content, 'utf8');
}

afterEach(() => {
  while (dirs.length > 0) {
    fs.rmSync(dirs.pop() as string, { recursive: true, force: true });
  }
});

function expectV1Error(fn: () => unknown, code: string, reasonCode?: string): V1Error {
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
  throw new Error('预期抛出 V1Error');
}

describe('aitest.yaml 配置加载', () => {
  it('缺省文件使用离线安全默认配置且不固化具体 agent id/模型', () => {
    const dir = tempProject();
    const loaded = loadConfigV1(dir);
    expect(loaded.defaultsApplied).toBe(true);
    expect(loaded.path).toBeNull();
    expect(loaded.warnings).toEqual([]);
    expect(loaded.config.brain.backend).toBe('mock');
    expect(loaded.config.brain.agent_id).toBeNull();
    expect(loaded.config.brain.model).toBeNull();
    expect(loaded.config.brain.prompt_version).toBe('brain.v1');
    expect(loaded.config.brain.timeout_ms).toBe(120000);
    expect(loaded.config.brain.max_attempts).toBe(3);
    expect(loaded.config.brain.budget.max_calls_per_task).toBe(12);
    expect(loaded.config.delivery).toEqual({ formats: ['json', 'markdown'], language: 'zh-CN' });
    expect(defaultConfigV1()).not.toBe(loaded.config);
    expect(defaultConfigV1()).toEqual(loaded.config);
  });

  it('部分配置与默认值合并，未知字段产生警告', () => {
    const dir = tempProject();
    writeConfig(
      dir,
      [
        'schema: aitest/config@1',
        'brain:',
        '  backend: mock',
        '  timeout_ms: 5000',
        '  future_field: true',
        'unexpected_top: 1',
        'orchestrator:',
        '  retry:',
        '    brain_attempts: 2',
        '  budgets:',
        '    max_writes: 3',
      ].join('\n'),
    );
    const loaded = loadConfigV1(dir);
    expect(loaded.defaultsApplied).toBe(false);
    expect(loaded.config.brain.timeout_ms).toBe(5000);
    expect(loaded.config.brain.max_attempts).toBe(3);
    expect(loaded.config.orchestrator.retry.brain_attempts).toBe(2);
    expect(loaded.config.orchestrator.retry.step_retries).toBe(1);
    expect(loaded.config.orchestrator.budgets.max_writes).toBe(3);
    expect(loaded.config.knowledge.dir).toBe('knowledge/v1');
    expect(loaded.warnings).toContain('未知字段已忽略：brain.future_field');
    expect(loaded.warnings).toContain('未知字段已忽略：unexpected_top');
    // 未提供 brain.agent_id 时其余字段补默认值。
    expect(loaded.config.brain.agent_id).toBeNull();
  });

  it('完整示例配置可通过校验', () => {
    const dir = tempProject();
    const example = fs.readFileSync(
      path.join(process.cwd(), 'examples', 'config.example.yaml'),
      'utf8',
    );
    writeConfig(dir, example);
    const loaded = loadConfigV1(dir);
    expect(loaded.warnings).toEqual([]);
    expect(loaded.config.brain.backend).toBe('mock');
    expect(loaded.config.orchestrator.gates.evidence_completeness).toBe(0.95);
  });

  it('multica-agent 缺少 agent_id 返回 CONFIG_MISSING_INPUT/brain_config_missing', () => {
    expectV1Error(
      () => parseConfigV1({ schema: 'aitest/config@1', brain: { backend: 'multica-agent', agent_id: null } }),
      'CONFIG_MISSING_INPUT',
      'brain_config_missing',
    );
    expectV1Error(
      () => parseConfigV1({ schema: 'aitest/config@1', brain: { backend: 'multica-agent', agent_id: '   ' } }),
      'CONFIG_MISSING_INPUT',
      'brain_config_missing',
    );
    expectV1Error(
      () => parseConfigV1({ schema: 'aitest/config@1', brain: { backend: 'multica-agent' } }),
      'CONFIG_MISSING_INPUT',
      'brain_config_missing',
    );
    const ok = parseConfigV1({
      schema: 'aitest/config@1',
      brain: { backend: 'multica-agent', agent_id: 'agent-x' },
    });
    expect(ok.config.brain.agent_id).toBe('agent-x');
  });

  it('http 缺少 base_url/token_ref 返回 CONFIG_MISSING_INPUT/brain_config_missing', () => {
    expectV1Error(
      () => parseConfigV1({ schema: 'aitest/config@1', brain: { backend: 'http', token_ref: 'env:X' } }),
      'CONFIG_MISSING_INPUT',
      'brain_config_missing',
    );
    expectV1Error(
      () => parseConfigV1({ schema: 'aitest/config@1', brain: { backend: 'http', base_url: '   ' } }),
      'CONFIG_MISSING_INPUT',
      'brain_config_missing',
    );
    expectV1Error(
      () =>
        parseConfigV1({
          schema: 'aitest/config@1',
          brain: { backend: 'http', base_url: 'http://127.0.0.1:8080', token_ref: null },
        }),
      'CONFIG_MISSING_INPUT',
      'brain_config_missing',
    );
    const ok = parseConfigV1({
      schema: 'aitest/config@1',
      brain: {
        backend: 'http',
        base_url: 'http://127.0.0.1:8080',
        token_ref: 'env:AITEST_BRAIN_TOKEN',
      },
    });
    expect(ok.config.brain.base_url).toBe('http://127.0.0.1:8080');
  });

  it('明文 token_ref 与非合法字段被拒绝', () => {
    expectV1Error(
      () =>
        parseConfigV1({
          schema: 'aitest/config@1',
          brain: { backend: 'http', base_url: 'http://127.0.0.1:8080', token_ref: 'plain-token' },
        }),
      'CONFIG',
      'validation_failed',
    );
    expectV1Error(
      () => parseConfigV1({ schema: 'aitest/config@2', brain: { backend: 'mock' } }),
      'CONFIG',
      'schema_invalid',
    );
    expectV1Error(
      () => parseConfigV1({ schema: 'aitest/config@1', brain: { backend: 'unknown' } }),
      'CONFIG',
      'schema_invalid',
    );
    expectV1Error(
      () => parseConfigV1({ schema: 'aitest/config@1', brain: { backend: 'mock', timeout_ms: 0 } }),
      'CONFIG',
      'schema_invalid',
    );
    expectV1Error(
      () => parseConfigV1({ schema: 'aitest/config@1', brain: { backend: 'mock', max_attempts: 99 } }),
      'CONFIG',
      'schema_invalid',
    );
    expectV1Error(
      () => parseConfigV1({ schema: 'aitest/config@1', brain: null }),
      'CONFIG',
      'schema_invalid',
    );
  });

  it('同一路径的重复校验错误被去重（backend=http 非法 base_url）', () => {
    const error = expectV1Error(
      () =>
        parseConfigV1({
          schema: 'aitest/config@1',
          brain: { backend: 'http', base_url: 'not a url', token_ref: 'env:AITEST_BRAIN_TOKEN' },
        }),
      'CONFIG',
      'schema_invalid',
    );
    const errors = (error.details?.errors as Array<{ path: string; code: string }>) ?? [];
    expect(errors.filter((item) => item.path === '$.brain.base_url' && item.code === 'format_invalid')).toHaveLength(1);
  });

  it('文件级错误：空内容、非对象、非法 YAML、不可读', () => {
    expectV1Error(() => parseConfigV1(null), 'CONFIG', 'validation_failed');
    expectV1Error(() => parseConfigV1(undefined), 'CONFIG', 'validation_failed');
    expectV1Error(() => parseConfigV1('text'), 'CONFIG', 'validation_failed');
    expectV1Error(() => parseConfigV1([1, 2]), 'CONFIG', 'validation_failed');

    const yamlDir = tempProject();
    writeConfig(yamlDir, 'brain: [unclosed');
    expectV1Error(() => loadConfigV1(yamlDir), 'CONFIG', 'validation_failed');

    const emptyDir = tempProject();
    writeConfig(emptyDir, '');
    expectV1Error(() => loadConfigV1(emptyDir), 'CONFIG', 'validation_failed');

    const arrayDir = tempProject();
    writeConfig(arrayDir, '- a\n- b\n');
    expectV1Error(() => loadConfigV1(arrayDir), 'CONFIG', 'validation_failed');

    const dirAsFile = tempProject();
    fs.mkdirSync(path.join(dirAsFile, 'aitest.yaml'));
    expectV1Error(() => loadConfigV1(dirAsFile), 'CONFIG', 'validation_failed');
  });

  it('未知嵌套配置字段（orchestrator/knowledge/delivery）产生警告', () => {
    const raw = {
      schema: 'aitest/config@1',
      brain: { backend: 'mock', budget: { max_calls_per_task: 4, extra_budget: 1 } },
      orchestrator: { extra_orch: 1, retry: { extra_retry: 1 } },
      knowledge: { extra_knowledge: 1 },
      delivery: { extra_delivery: 1 },
    } as unknown as ConfigV1;
    const { config, warnings } = parseConfigV1(raw);
    expect(config.brain.budget.max_calls_per_task).toBe(4);
    expect(warnings).toEqual(
      expect.arrayContaining([
        '未知字段已忽略：brain.budget.extra_budget',
        '未知字段已忽略：orchestrator.extra_orch',
        '未知字段已忽略：orchestrator.retry.extra_retry',
        '未知字段已忽略：knowledge.extra_knowledge',
        '未知字段已忽略：delivery.extra_delivery',
      ]),
    );
  });
});
