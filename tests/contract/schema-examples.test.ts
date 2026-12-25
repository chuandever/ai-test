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
  ['config.example.yaml', 'config'],
  ['evaluation-fixture.example.yaml', 'evaluation-fixture'],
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
  it('20 个 Schema 文件可解析且 schema 标识完整唯一', () => {
    expect(SCHEMA_FILES).toHaveLength(20);
    const all = loadAllSchemas();
    expect(Object.keys(all)).toHaveLength(20);
    for (const [name, schema] of Object.entries(all)) {
      expect(schema.$schema, name).toBe('https://json-schema.org/draft/2020-12/schema');
      expect(typeof schema.$id, name).toBe('string');
      expect(typeof schema.title, name).toBe('string');
    }
    const infos = listSchemaInfo();
    const ids = infos.map((info) => info.schemaId);
    expect(new Set(ids).size).toBe(20);
    for (const id of ids) {
      expect(id).toMatch(/^aitest\/[a-z-]+@1$/);
    }
    expect(new Set(Object.values(SCHEMA_IDS))).toEqual(new Set(ids));
  });

  it('17 个示例文件全部通过对应 Schema 校验', () => {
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

  it('示例目录覆盖 17 个契约示例文件', () => {
    const files = fs
      .readdirSync(path.join(process.cwd(), 'examples'))
      .filter((name) =>
        /^(?:brain-|config\.|evaluation-|input-bundle|knowledge-|plan-approval|system-model|task-state|test-case|test-plan|verdict|write-approval)/.test(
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
});
