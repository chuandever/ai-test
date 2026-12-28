import fs from 'node:fs';
import path from 'node:path';

import YAML from 'yaml';
import { describe, expect, it } from 'vitest';

import { SCHEMA_FILES, SCHEMA_IDS } from '../../src/contracts/constants.js';
import {
  listSchemaInfo,
  loadAllSchemas,
  loadSchema,
  validateWithSchema,
} from '../../src/contracts/loader.js';

const EXAMPLE_SCHEMAS: Array<[string, string]> = [
  ['brain-request-understand.json', 'brain-request'],
  ['brain-response-understand.json', 'brain-response'],
  ['cancel-request.example.json', 'cancel-request'],
  ['cleanup-ledger.example.json', 'cleanup-ledger'],
  ['config.example.yaml', 'config'],
  ['evaluation-fixture.example.yaml', 'evaluation-fixture'],
  ['evaluation-fixture-write.example.yaml', 'evaluation-fixture'],
  ['evaluation-report.example.json', 'evaluation-report'],
  ['input-bundle.example.yaml', 'input-bundle'],
  ['knowledge-lessons.example.jsonl', 'knowledge-lesson'],
  ['knowledge-map.example.json', 'knowledge-map'],
  ['knowledge-profile.example.yaml', 'knowledge-profile'],
  ['knowledge-recipe.example.yaml', 'knowledge-recipe'],
  ['plan-approval.example.json', 'plan-approval'],
  ['system-model.example.json', 'system-model'],
  ['task-state.example.json', 'task-state'],
  ['test-case.example.yaml', 'test-case-v1'],
  ['test-plan.example.yaml', 'test-plan'],
  ['verdict.example.json', 'verdict'],
  ['write-approval.example.json', 'write-approval'],
  ['write-case.example.yaml', 'test-case-v1'],
  ['write-closure.example.json', 'write-closure'],
  ['write-plans.example.json', 'write-plans'],
];

function parseExample(file: string): unknown[] {
  const text = fs.readFileSync(path.join(process.cwd(), 'examples', file), 'utf8');
  if (file.endsWith('.jsonl')) {
    return text
      .split('\n')
      .filter((line) => line.trim().length > 0)
      .map((line) => JSON.parse(line) as unknown);
  }
  if (file.endsWith('.json')) {
    return [JSON.parse(text) as unknown];
  }
  return [YAML.parse(text) as unknown];
}

describe('contract schemas and examples', () => {
  it('24 个 Schema 文件可解析且 schema 标识完整唯一', () => {
    expect(SCHEMA_FILES).toHaveLength(24);
    const all = loadAllSchemas();
    expect(Object.keys(all)).toHaveLength(24);
    for (const [name, schema] of Object.entries(all)) {
      expect(schema.$schema, name).toBe('https://json-schema.org/draft/2020-12/schema');
      expect(typeof schema.$id, name).toBe('string');
      expect(typeof schema.title, name).toBe('string');
    }
    const infos = listSchemaInfo();
    const ids = infos.map((info) => info.schemaId);
    expect(new Set(ids).size).toBe(24);
    for (const id of ids) {
      expect(id).toMatch(/^aitest\/[a-z-]+@1$/);
    }
    expect(new Set(Object.values(SCHEMA_IDS))).toEqual(new Set(ids));
  });

  it('23 个示例文件全部通过对应 Schema 校验', () => {
    const examplesDir = path.join(process.cwd(), 'examples');
    expect(fs.existsSync(examplesDir)).toBe(true);
    for (const [file, schemaName] of EXAMPLE_SCHEMAS) {
      expect(fs.existsSync(path.join(examplesDir, file)), file).toBe(true);
      const docs = parseExample(file);
      expect(docs.length, file).toBeGreaterThan(0);
      for (const doc of docs) {
        const result = validateWithSchema(schemaName, doc);
        expect(result.errors, `${file} -> ${schemaName}`).toEqual([]);
        expect(result.valid, file).toBe(true);
      }
    }
  });

  it('示例目录覆盖 23 个契约示例文件', () => {
    const files = fs
      .readdirSync(path.join(process.cwd(), 'examples'))
      .filter((name) =>
        /^(?:brain-|cancel-request|cleanup-ledger|config\.|evaluation-|input-bundle|knowledge-|plan-approval|system-model|task-state|test-case|test-plan|verdict|write-)/.test(
          name,
        ),
      )
      .sort();
    expect(files).toEqual(EXAMPLE_SCHEMAS.map(([file]) => file).sort());
  });

  it('脑响应封装层严格拒绝未声明字段并校验 rejected 约束', () => {
    const example = parseExample('brain-response-understand.json')[0] as Record<string, unknown>;
    expect(validateWithSchema('brain-response', { ...example, extra: true }).valid).toBe(false);
    expect(
      validateWithSchema('brain-response', {
        ...example,
        status: 'rejected',
        output: null,
        warnings: [],
      }).valid,
    ).toBe(false);
    expect(
      validateWithSchema('brain-response', {
        ...example,
        status: 'rejected',
        output: null,
        warnings: [{ code: 'refused', message: '拒绝执行' }],
      }).valid,
    ).toBe(true);
  });

  it('用例 Schema 仍拒绝 aitest/case@2，且 v1 写用例必须提供 cleanup', () => {
    const example = parseExample('test-case.example.yaml')[0] as Record<string, unknown>;
    expect(validateWithSchema('test-case-v1', { ...example, schema: 'aitest/case@2' }).valid).toBe(
      false,
    );
    expect(
      validateWithSchema('test-case-v1', { ...example, write: true, read_only: false }).valid,
    ).toBe(false);
    expect(
      validateWithSchema('test-case-v1', {
        ...example,
        write: true,
        read_only: false,
        cleanup: { steps: [{ id: 'cleanup-1', action: 'goto', path: '/' }], always_run: true },
      }).valid,
    ).toBe(true);
  });

  it('配置 Schema 校验后端条件约束与凭据引用', () => {
    const example = parseExample('config.example.yaml')[0] as Record<string, unknown>;
    expect(validateWithSchema('config', example).valid).toBe(true);
    const brain = example.brain as Record<string, unknown>;
    expect(
      validateWithSchema('config', {
        ...example,
        brain: { ...brain, backend: 'multica-agent', agent_id: null },
      }).valid,
    ).toBe(false);
    expect(
      validateWithSchema('config', {
        ...example,
        brain: { ...brain, backend: 'http', base_url: 'http://127.0.0.1:8080', token_ref: 'plain-token' },
      }).valid,
    ).toBe(false);
    expect(
      validateWithSchema('config', {
        ...example,
        brain: {
          ...brain,
          backend: 'http',
          base_url: 'http://127.0.0.1:8080',
          token_ref: 'env:AITEST_BRAIN_TOKEN',
        },
      }).valid,
    ).toBe(true);
  });

  it('BrainRequest Schema 约束 request_id、schema_id 模式与材料字段', () => {
    const request = parseExample('brain-request-understand.json')[0] as Record<string, unknown>;
    expect(loadSchema('brain-request').title).toContain('BrainRequest');
    expect(
      validateWithSchema('brain-request', { ...request, request_id: 'bad-id' }).valid,
    ).toBe(false);
    expect(
      validateWithSchema('brain-request', { ...request, task: 'other' }).valid,
    ).toBe(false);
    expect(
      validateWithSchema('brain-request', {
        ...request,
        metadata: { ...(request.metadata as Record<string, unknown>), context_hash: 'sha256:short' },
      }).valid,
    ).toBe(false);
  });

  it('写审批 capability_hashes 为可选字段且校验能力哈希格式', () => {
    const example = parseExample('write-approval.example.json')[0] as Record<string, unknown>;
    expect(validateWithSchema('write-approval', example).valid).toBe(true);
    const legacy = { ...example };
    delete legacy.capability_hashes;
    expect(validateWithSchema('write-approval', legacy).valid).toBe(true);
    expect(
      validateWithSchema('write-approval', {
        ...example,
        capability_hashes: [{ capability_id: 'article.create', sha256: 'short' }],
      }).valid,
    ).toBe(false);
    expect(
      validateWithSchema('write-approval', {
        ...example,
        capability_hashes: [{ capability_id: '', sha256: 'a'.repeat(64) }],
      }).valid,
    ).toBe(false);
    expect(
      validateWithSchema('write-approval', {
        ...example,
        capability_hashes: [{ capability_id: 'article.create', sha256: 'a'.repeat(64), extra: true }],
      }).valid,
    ).toBe(false);
  });

  it('评估夹具写字段受约束且旧夹具保持合法', () => {
    const legacy = parseExample('evaluation-fixture.example.yaml')[0] as Record<string, unknown>;
    expect(validateWithSchema('evaluation-fixture', legacy).valid).toBe(true);
    const write = parseExample('evaluation-fixture-write.example.yaml')[0] as Record<string, unknown>;
    expect(validateWithSchema('evaluation-fixture', write).valid).toBe(true);
    expect(
      validateWithSchema('evaluation-fixture', { ...write, execution_mode: 'invalid' }).valid,
    ).toBe(false);
    expect(
      validateWithSchema('evaluation-fixture', {
        ...write,
        write_approval: { approval_ref: 'CR-2026-001' },
      }).valid,
    ).toBe(false);
    expect(
      validateWithSchema('evaluation-fixture', {
        ...write,
        write_approval: { approved_by: '', approval_ref: 'CR-2026-001' },
      }).valid,
    ).toBe(false);
    expect(
      validateWithSchema('evaluation-fixture', {
        ...write,
        write_approval: { approved_by: 'operator', extra: true },
      }).valid,
    ).toBe(false);
  });

  it('任务状态 Schema 兼容 contract-v1 并支持 contract-v2 写阶段可选字段', () => {
    const example = parseExample('task-state.example.json')[0] as Record<string, unknown>;
    expect(validateWithSchema('task-state', example).valid).toBe(true);
    const version = example.version as Record<string, unknown>;
    expect(
      validateWithSchema('task-state', {
        ...example,
        version: { ...version, contract_version: 'contract-v2' },
      }).valid,
    ).toBe(true);
    expect(
      validateWithSchema('task-state', {
        ...example,
        version: { ...version, contract_version: 'contract-v3' },
      }).valid,
    ).toBe(false);
    const cleanup = {
      attempted: 1,
      ok: 1,
      residue: 0,
      pending: 0,
      residue_items: [],
      readback: { entries_total: 1, entries_passed: 1, post_cleanup_total: 1, post_cleanup_passed: 1 },
      ledger_ref: 'tasks/task-20261225-1a2b3c4d/cleanup-ledger.json',
      at: '2026-12-26T10:05:00.000Z',
    };
    const cancellation = {
      requested_at: '2026-12-26T10:01:00.000Z',
      mode: 'resumable',
      reason: '写阶段取消',
      resolved_at: '2026-12-26T10:02:00.000Z',
      outcome: 'resumable_stop',
    };
    expect(
      validateWithSchema('task-state', {
        ...example,
        version: { ...version, contract_version: 'contract-v2' },
        artifacts: {
          ...(example.artifacts as Record<string, unknown>),
          write_plans_dir: 'tasks/task-20261225-1a2b3c4d/write-plans',
          write_closure: 'tasks/task-20261225-1a2b3c4d/write-closure.json',
        },
        cleanup,
        cancellation,
      }).valid,
    ).toBe(true);
    expect(
      validateWithSchema('task-state', {
        ...example,
        cancellation: { requested_at: '2026-12-26T10:01:00.000Z', mode: 'stop' },
      }).valid,
    ).toBe(false);
    expect(
      validateWithSchema('task-state', {
        ...example,
        cleanup: { ...cleanup, pending: -1 },
      }).valid,
    ).toBe(false);
  });

  it('用例 Schema 接受能力步骤字段并校验 expect_rejection 状态范围', () => {
    const readonly = parseExample('test-case.example.yaml')[0] as Record<string, unknown>;
    expect(validateWithSchema('test-case-v1', readonly).valid).toBe(true);
    const writeCase = parseExample('write-case.example.yaml')[0] as Record<string, unknown>;
    expect(validateWithSchema('test-case-v1', writeCase).valid).toBe(true);
    const steps = writeCase.steps as Array<Record<string, unknown>>;
    expect(
      validateWithSchema('test-case-v1', {
        ...writeCase,
        steps: [{ ...steps[0], expect_rejection: { status: [500], body_contains: 'err' } }],
      }).valid,
    ).toBe(false);
    expect(
      validateWithSchema('test-case-v1', {
        ...writeCase,
        steps: [{ ...steps[0], expect_rejection: { status: [] } }],
      }).valid,
    ).toBe(false);
    expect(
      validateWithSchema('test-case-v1', {
        ...writeCase,
        steps: [{ ...steps[0], expect_rejection: { status: [422], body_contains: '' } }],
      }).valid,
    ).toBe(false);
    expect(
      validateWithSchema('test-case-v1', {
        ...writeCase,
        steps: [{ ...steps[0], handle: 'bad-handle' }],
      }).valid,
    ).toBe(false);
  });

  it('清理账本 Schema 兼容缺省 schema 的旧账本并约束条目字段', () => {
    const example = parseExample('cleanup-ledger.example.json')[0] as Record<string, unknown>;
    expect(validateWithSchema('cleanup-ledger', example).valid).toBe(true);
    const legacy = { ...example };
    delete legacy.schema;
    expect(validateWithSchema('cleanup-ledger', legacy).valid).toBe(true);
    const entries = example.entries as Array<Record<string, unknown>>;
    expect(
      validateWithSchema('cleanup-ledger', {
        ...example,
        entries: [{ ...entries[0], status: 'unknown' }],
      }).valid,
    ).toBe(false);
    expect(
      validateWithSchema('cleanup-ledger', {
        ...example,
        entries: [{ ...entries[0], cleanup: { attempted: true, ok: true, kind: 'cleanup', status: 204, readback: { passed: true } } }],
      }).valid,
    ).toBe(true);
    const withoutTotals = { ...example };
    delete withoutTotals.totals;
    expect(validateWithSchema('cleanup-ledger', withoutTotals).valid).toBe(false);
  });

  it('写闭环与写计划清单 Schema 校验必填聚合字段与哈希格式', () => {
    const closure = parseExample('write-closure.example.json')[0] as Record<string, unknown>;
    expect(validateWithSchema('write-closure', closure).valid).toBe(true);
    const closureWithoutCleanup = { ...closure };
    delete closureWithoutCleanup.cleanup;
    expect(validateWithSchema('write-closure', closureWithoutCleanup).valid).toBe(false);
    expect(
      validateWithSchema('write-closure', {
        ...closure,
        cleanup: { attempted: 0, ok: 0, residue: 0, pending: 0, extra: 1 },
      }).valid,
    ).toBe(false);
    expect(
      validateWithSchema('write-closure', {
        ...closure,
        readback: { entries_total: 0, entries_passed: 0, post_cleanup_total: 0, post_cleanup_passed: 0 },
      }).valid,
    ).toBe(true);
    const plans = parseExample('write-plans.example.json')[0] as Record<string, unknown>;
    expect(validateWithSchema('write-plans', plans).valid).toBe(true);
    const entries = plans.plans as Array<Record<string, unknown>>;
    expect(
      validateWithSchema('write-plans', {
        ...plans,
        plans: [{ ...entries[0], sha256: 'not-a-sha' }],
      }).valid,
    ).toBe(false);
    const cancel = parseExample('cancel-request.example.json')[0] as Record<string, unknown>;
    expect(validateWithSchema('cancel-request', cancel).valid).toBe(true);
    expect(validateWithSchema('cancel-request', { ...cancel, mode: 'stop' }).valid).toBe(false);
  });
});

describe('工具构建来源字段（tool_build）', () => {
  it('评估报告环境与任务版本允许可选 tool_build，并校验字段与来源枚举', () => {
    const report = parseExample('evaluation-report.example.json')[0] as Record<string, unknown>;
    expect(validateWithSchema('evaluation-report', report).valid).toBe(true);
    const env = report.environment as Record<string, unknown>;
    expect(env.tool_build).toMatchObject({ source: 'git' });
    expect(
      validateWithSchema('evaluation-report', {
        ...report,
        environment: { ...env, tool_build: { git_commit: 'abc', artifact_sha256: 'unknown', source: 'git' } },
      }).valid,
    ).toBe(true);
    expect(
      validateWithSchema('evaluation-report', {
        ...report,
        environment: { ...env, tool_build: { git_commit: 'abc', artifact_sha256: 'unknown', source: 'invalid' } },
      }).valid,
    ).toBe(false);
    expect(
      validateWithSchema('evaluation-report', {
        ...report,
        environment: { ...env, tool_build: { git_commit: 'abc', source: 'git' } },
      }).valid,
    ).toBe(false);
    expect(
      validateWithSchema('evaluation-report', {
        ...report,
        environment: { ...env, tool_build: { git_commit: 'abc', artifact_sha256: 'unknown', source: 'git', extra: 1 } },
      }).valid,
    ).toBe(false);
    const legacy = { ...report, environment: { ...env } };
    delete (legacy.environment as Record<string, unknown>).tool_build;
    expect(validateWithSchema('evaluation-report', legacy).valid).toBe(true);

    const state = parseExample('task-state.example.json')[0] as Record<string, unknown>;
    const version = state.version as Record<string, unknown>;
    expect(validateWithSchema('task-state', state).valid).toBe(true);
    expect(version.tool_build).toMatchObject({ source: 'git' });
    expect(
      validateWithSchema('task-state', {
        ...state,
        version: { ...version, tool_build: { git_commit: 'abc', artifact_sha256: 'unknown', source: 'none' } },
      }).valid,
    ).toBe(true);
    expect(
      validateWithSchema('task-state', {
        ...state,
        version: { ...version, tool_build: { git_commit: 'abc', artifact_sha256: 'unknown', source: 'bogus' } },
      }).valid,
    ).toBe(false);
    const legacyVersion = { ...version };
    delete legacyVersion.tool_build;
    expect(validateWithSchema('task-state', { ...state, version: legacyVersion }).valid).toBe(true);
  });
});
