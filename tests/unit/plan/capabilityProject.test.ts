import fs from 'node:fs';
import path from 'node:path';

import YAML from 'yaml';
import { afterEach, describe, expect, it } from 'vitest';

import { defaultConfigV1 } from '../../../src/contracts/config.js';
import type { InputBundle, SystemModel, TestPlan } from '../../../src/contracts/types.js';
import {
  buildCapabilityTable,
  buildPlanContext,
  capabilityAvailability,
  findCapabilityEntry,
  computeModelHash,
  loadProjectCapabilityEntries,
  normalizeTestPlan,
  validateTestPlan,
} from '../../../src/plan/index.js';
import type { LoadedProject } from '../../../src/types.js';
import { cleanup, tempDir } from '../../helpers.js';

const NOW = new Date('2026-12-25T05:00:00.000Z');
const dirs: string[] = [];

afterEach(() => {
  while (dirs.length > 0) {
    cleanup(dirs.pop() as string);
  }
});

const VALID_WRITE = `id: items.create
title: 创建记录
effect: write
operation: data.seed
scope: data
description: 写入一条记录
inputs:
  name:
    type: string
    required: true
request:
  method: POST
  path: /api/items
readback:
  path: /api/items/\${result.id}
  json_path: name
  equals: "\${input.name}"
reversible: cleanup
cleanup:
  method: DELETE
  path: /api/items/\${result.id}
`;

const VALID_READ = `id: items.get
title: 读取记录
effect: read
operation: data.query
scope: data
request:
  method: GET
  path: /api/items/\${input.id}
readback:
  json_path: id
  exists: true
`;

const BROKEN_WRITE = `id: items.broken
title: 缺回读
effect: write
operation: data.seed
scope: data
request:
  method: POST
  path: /api/items
reversible: cleanup
cleanup:
  method: DELETE
  path: /api/items/1
`;

const BUILTIN_CONFLICT = `id: data_prepare_cleanup
title: 与内置能力重名
effect: write
operation: data.seed
scope: data
request:
  method: POST
  path: /api/items
readback:
  path: /api/items/1
  json_path: name
  equals: x
reversible: cleanup
cleanup:
  method: DELETE
  path: /api/items/1
`;

function projectWith(files: Record<string, string>): LoadedProject {
  const dir = tempDir('aitest-project-caps-');
  dirs.push(dir);
  const capDir = path.join(dir, 'capabilities');
  fs.mkdirSync(capDir, { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    fs.writeFileSync(path.join(capDir, name), content, 'utf8');
  }
  return { dir, file: path.join(dir, 'project.yaml'), data: {} as never };
}

function loadExampleBundle(): InputBundle {
  return YAML.parse(
    fs.readFileSync(path.join(process.cwd(), 'examples', 'input-bundle.example.yaml'), 'utf8'),
  ) as InputBundle;
}

function loadExampleModel(): SystemModel {
  return JSON.parse(
    fs.readFileSync(path.join(process.cwd(), 'examples', 'system-model.example.json'), 'utf8'),
  ) as SystemModel;
}

function loadExamplePlan(): TestPlan {
  return YAML.parse(
    fs.readFileSync(path.join(process.cwd(), 'examples', 'test-plan.example.yaml'), 'utf8'),
  ) as TestPlan;
}

describe('plan 项目能力表合并', () => {
  it('项目能力并入能力表并标记可用性，重名与定义有问题的能力不入表', () => {
    const project = projectWith({
      'items-create.yaml': VALID_WRITE,
      'items-get.yaml': VALID_READ,
      'items-broken.yaml': BROKEN_WRITE,
      'builtin-conflict.yaml': BUILTIN_CONFLICT,
      'items-create-copy.yaml': VALID_WRITE,
    });
    const entries = loadProjectCapabilityEntries(project);
    expect(entries.map((entry) => entry.capability)).toEqual([
      'items.broken',
      'items.create',
      'items.get',
    ]);
    expect(entries.find((entry) => entry.capability === 'items.create')).toEqual({
      capability: 'items.create',
      available: true,
      summary: '创建记录：写入一条记录',
      effect: 'write',
      reversible: 'cleanup',
      scope: 'data',
      inputs: { name: { type: 'string', required: true } },
      readback: { declared: true, path: '/api/items/${result.id}', json_path: 'name' },
      cleanup: { declared: true, method: 'DELETE', path: '/api/items/${result.id}', readback: false },
      restore: { declared: false, readback: false },
    });
    expect(entries.find((entry) => entry.capability === 'items.get')).toMatchObject({
      capability: 'items.get',
      available: true,
      summary: '读取记录',
      effect: 'read',
      reversible: 'none',
      scope: 'data',
      inputs: {},
      readback: { declared: true, json_path: 'id' },
      cleanup: { declared: false, readback: false },
      restore: { declared: false, readback: false },
    });
    expect(entries.find((entry) => entry.capability === 'items.broken')).toMatchObject({
      available: false,
      inputs: {},
      readback: { declared: false },
      cleanup: { declared: true, method: 'DELETE', path: '/api/items/1', readback: false },
    });
    expect(entries.some((entry) => entry.capability === 'data_prepare_cleanup')).toBe(false);

    const bundle = loadExampleBundle();
    bundle.execution = { ...bundle.execution, capabilities_available: ['items.create', 'custom.cap'] };
    const table = buildCapabilityTable(bundle, project);
    const names = table.names;
    expect(names.indexOf('cell_series_read')).toBeLessThan(names.indexOf('items.create'));
    expect(names.filter((name) => name === 'items.create')).toHaveLength(1);
    expect(names).toContain('items.get');
    expect(names).toContain('custom.cap');
    expect(findCapabilityEntry(table, 'items.create')).toMatchObject({
      available: true,
      effect: 'write',
      reversible: 'cleanup',
      scope: 'data',
    });
    expect(findCapabilityEntry(table, 'missing.cap')).toBeUndefined();
    expect(capabilityAvailability('items.create', table)).toBe(true);
    expect(capabilityAvailability('items.broken', table)).toBe(false);
    expect(capabilityAvailability('items.create')).toBeUndefined();
    expect(table.entries.find((entry) => entry.capability === 'custom.cap')).toEqual({
      capability: 'custom.cap',
      available: false,
      summary: '未登记能力，当前版本不可用',
    });
  });

  it('plan 上下文包含项目写能力及写规划指导', () => {
    const project = projectWith({ 'items-create.yaml': VALID_WRITE, 'items-get.yaml': VALID_READ });
    const bundle = loadExampleBundle();
    bundle.task = { ...bundle.task, execution_mode: 'readonly_then_write' };
    const table = buildCapabilityTable(bundle, project);
    const context = buildPlanContext({
      bundle,
      model: loadExampleModel(),
      config: defaultConfigV1(),
      taskId: 'task-1',
      now: NOW,
      capabilityTable: table,
    });
    const capabilityTable = context.capability_table as Array<Record<string, unknown>>;
    expect(capabilityTable.find((entry) => entry.capability === 'items.create')).toMatchObject({
      available: true,
      effect: 'write',
      reversible: 'cleanup',
      scope: 'data',
      inputs: { name: { type: 'string', required: true } },
      readback: { declared: true, path: '/api/items/${result.id}', json_path: 'name' },
      cleanup: { declared: true, method: 'DELETE', path: '/api/items/${result.id}', readback: false },
      restore: { declared: false, readback: false },
    });
    const guidance = context.capability_guidance as {
      rule: string;
      available_capabilities: string[];
    };
    expect(guidance.available_capabilities).toEqual(
      expect.arrayContaining(['items.create', 'items.get', 'cell_series_read']),
    );
    expect(guidance.available_capabilities).not.toContain('items.broken');
    expect(guidance.rule).toContain('项目写能力');
    expect(guidance.rule).toContain('write_sandbox');
    expect(guidance.rule).toContain('data_prepare_cleanup');

    const readonlyContext = buildPlanContext({
      bundle: loadExampleBundle(),
      model: loadExampleModel(),
      config: defaultConfigV1(),
      taskId: 'task-1',
      now: NOW,
      capabilityTable: table,
    });
    expect((readonlyContext.capability_guidance as { rule: string }).rule).toContain(
      '不得规划 needs_write=true',
    );
  });

  it('normalizeTestPlan 按合并能力表写入 available，覆盖 Brain 声明', () => {
    const project = projectWith({ 'items-create.yaml': VALID_WRITE, 'items-broken.yaml': BROKEN_WRITE });
    const bundle = loadExampleBundle();
    bundle.task = { ...bundle.task, execution_mode: 'readonly_then_write' };
    const table = buildCapabilityTable(bundle, project);
    const raw = YAML.parse(
      fs.readFileSync(path.join(process.cwd(), 'examples', 'test-plan.example.yaml'), 'utf8'),
    ) as Record<string, unknown>;
    raw.capability_plan = {
      required: [
        { capability: 'items.create', available: false, fallback: 'blocked', test_point_ids: ['tp-auth-guard'] },
        { capability: 'items.broken', available: true, fallback: 'blocked', test_point_ids: [] },
        { capability: 'unknown.cap', available: true, fallback: 'blocked', test_point_ids: [] },
      ],
    };
    const plan = normalizeTestPlan(raw, {
      bundle,
      model: loadExampleModel(),
      taskId: 'task-1',
      config: defaultConfigV1(),
      now: NOW,
      capabilityTable: table,
    });
    const required = (plan.capability_plan as { required: Array<Record<string, unknown>> }).required;
    expect(required.map((entry) => [entry.capability, entry.available])).toEqual([
      ['items.create', true],
      ['items.broken', false],
      ['unknown.cap', false],
    ]);
  });
});

describe('planValidator 合并能力表校验', () => {
  function writePlan(): TestPlan {
    const plan = loadExamplePlan();
    const model = loadExampleModel();
    plan.model_hash = computeModelHash(model);
    plan.system_model_id = model.model_id;
    const point = plan.test_points.find((item) => item.test_point_id === 'tp-auth-guard')!;
    point.needs_write = true;
    point.capability_requirements = ['items.create'];
    plan.strategy.phases = plan.strategy.phases
      .map((phase) => ({
        ...phase,
        test_point_ids: phase.test_point_ids.filter((id) => id !== 'tp-auth-guard'),
      }))
      .filter((phase) => phase.test_point_ids.length > 0);
    plan.strategy.phases.push({ phase: 'write_sandbox', test_point_ids: ['tp-auth-guard'] });
    return plan;
  }

  function context(bundle: InputBundle, project: LoadedProject) {
    const table = buildCapabilityTable(bundle, project);
    return {
      bundle,
      model: loadExampleModel(),
      config: defaultConfigV1(),
      acceptanceCriteria: (bundle.task.acceptance_criteria ?? []).map((item) => item.id),
      capabilityTable: table.names,
      capabilityTableEntries: table.entries,
    };
  }

  it('接受项目写能力并拒绝不可用/未登记能力与可用性不一致', () => {
    const project = projectWith({ 'items-create.yaml': VALID_WRITE, 'items-broken.yaml': BROKEN_WRITE });
    const bundle = loadExampleBundle();
    bundle.task = { ...bundle.task, execution_mode: 'readonly_then_write' };
    const opts = context(bundle, project);
    const plan = writePlan();
    plan.capability_plan = {
      required: [{ capability: 'items.create', available: true, fallback: 'blocked', test_point_ids: ['tp-auth-guard'] }],
    };
    expect(validateTestPlan(plan, opts)).toEqual({ valid: true, errors: [] });

    const broken = structuredClone(plan);
    broken.test_points.find((item) => item.test_point_id === 'tp-auth-guard')!.capability_requirements = [
      'items.broken',
    ];
    expect(
      validateTestPlan(broken, opts).errors.some(
        (error) =>
          error.path.includes('capability_requirements') &&
          error.message.includes('items.broken'),
      ),
    ).toBe(true);

    const mismatch = structuredClone(plan);
    mismatch.capability_plan = {
      required: [{ capability: 'items.create', available: false, fallback: 'blocked', test_point_ids: ['tp-auth-guard'] }],
    };
    expect(validateTestPlan(mismatch, opts).errors.some((error) => error.message.includes('不一致'))).toBe(true);

    const unknown = structuredClone(plan);
    unknown.test_points.find((item) => item.test_point_id === 'tp-auth-guard')!.capability_requirements = [
      'items.missing',
    ];
    expect(validateTestPlan(unknown, opts).errors.some((error) => error.code === 'plan_invalid_ref')).toBe(true);

    const readonlyBundle = loadExampleBundle();
    const readonlyPlan = writePlan();
    readonlyPlan.capability_plan = { required: [] };
    expect(
      validateTestPlan(readonlyPlan, context(readonlyBundle, project)).errors.some(
        (error) => error.code === 'plan_write_out_of_phase',
      ),
    ).toBe(true);
  });
});


describe('plan 能力上下文结构化与规则注入', () => {
  const VALID_RESTORE = `id: items.update
title: 更新记录
effect: write
operation: data.update
scope: data
description: 记录原值并恢复
inputs:
  id:
    type: string
    required: true
  name:
    type: string
    required: true
    description: 新名称
before:
  path: /api/items/\${input.id}
  json_path: name
request:
  method: PUT
  path: /api/items/\${input.id}
readback:
  path: /api/items/\${input.id}
  json_path: name
  equals: "\${input.name}"
reversible: restore
restore:
  method: PUT
  path: /api/items/\${input.id}
  readback:
    path: /api/items/\${input.id}
    json_path: name
    exists: true
`;

  it('项目能力条目结构化输出 inputs/readback/cleanup/restore 摘要', () => {
    const project = projectWith({ 'items-update.yaml': VALID_RESTORE });
    const entries = loadProjectCapabilityEntries(project);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      capability: 'items.update',
      available: true,
      inputs: {
        id: { type: 'string', required: true },
        name: { type: 'string', required: true, description: '新名称' },
      },
      readback: { declared: true, path: '/api/items/${input.id}', json_path: 'name' },
      cleanup: { declared: false, readback: false },
      restore: { declared: true, method: 'PUT', path: '/api/items/${input.id}', readback: true },
    });
  });

  it('plan 上下文 capability_guidance 与 execution_guidance 承载能力步骤契约和相位规则', () => {
    const project = projectWith({ 'items-update.yaml': VALID_RESTORE });
    const bundle = loadExampleBundle();
    bundle.task = { ...bundle.task, execution_mode: 'readonly_then_write' };
    const table = buildCapabilityTable(bundle, project);
    const context = buildPlanContext({
      bundle,
      model: loadExampleModel(),
      config: defaultConfigV1(),
      taskId: 'task-1',
      now: NOW,
      capabilityTable: table,
    });
    const guidance = context.capability_guidance as { rule: string; capability_step_rule: string };
    for (const fragment of [
      'status/path/request/json_path/equals/exists/contains/ui/same_as',
      '不支持 json 数组或 assertions 数组',
      '写能力步骤不得声明 expect',
      '${<handle>.result.<JSON 字段路径>}',
      'cleanup_data 只能引用已声明句柄',
    ]) {
      expect(guidance.rule).toContain(fragment);
      expect(guidance.capability_step_rule).toContain(fragment);
    }
    expect(guidance.rule).toContain('write_sandbox 阶段仅包含 needs_write=true');
    const exec = context.execution_guidance as { rule: string };
    expect(exec.rule).toContain('非写阶段（readonly/api_data/visual_a11y）仅包含 needs_write=false');
    expect(exec.rule).toContain('写能力步骤不得声明 expect');
    expect(exec.rule).toContain('${<handle>.result.<JSON 字段路径>}');
  });
});

describe('plan 只读批次能力表达引导', () => {
  it('capability_requirements 含读能力时上下文声明不改写只读批次', () => {
    const project = projectWith({ 'items-get.yaml': VALID_READ });
    const bundle = loadExampleBundle();
    const table = buildCapabilityTable(bundle, project);
    const context = buildPlanContext({
      bundle,
      model: loadExampleModel(),
      config: defaultConfigV1(),
      taskId: 'task-1',
      now: NOW,
      capabilityTable: table,
    });
    const guidance = context.capability_guidance as { rule: string; capability_step_rule: string };
    for (const fragment of [
      'capability_requirements 含项目读能力',
      '不改写只读批次',
      '非写批次（readonly/api_data/visual_a11y）',
      '不得给只读动作附加 capability/input/handle/expect_rejection/idempotency_key',
    ]) {
      expect(guidance.rule).toContain(fragment);
    }
    expect(guidance.capability_step_rule).toContain('能力步骤契约仅适用于写批次');
    expect(guidance.capability_step_rule).toContain('不得生成 seed_data/cleanup_data 能力步骤');
    const exec = context.execution_guidance as { rule: string };
    expect(exec.rule).toContain('能力步骤契约仅适用于写批次');
  });
});
