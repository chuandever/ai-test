import fs from 'node:fs';
import path from 'node:path';

import YAML from 'yaml';
import { describe, expect, it } from 'vitest';

import type { InputBundle, SystemModel, TestCaseV1, TestPlan } from '../../../src/contracts/types.js';
import {
  allowedDesignActions,
  validateCasesStatic,
  type StaticValidateOptions,
} from '../../../src/design/staticValidate.js';
import { buildTraceabilityIndex } from '../../../src/design/traceability.js';

const NOW = new Date('2026-12-25T05:00:00.000Z');

function examplePlan(): TestPlan {
  return YAML.parse(
    fs.readFileSync(path.join(process.cwd(), 'examples', 'test-plan.example.yaml'), 'utf8'),
  ) as TestPlan;
}

function exampleCase(): TestCaseV1 {
  return YAML.parse(
    fs.readFileSync(path.join(process.cwd(), 'examples', 'test-case.example.yaml'), 'utf8'),
  ) as TestCaseV1;
}

function exampleBundle(): InputBundle {
  return YAML.parse(
    fs.readFileSync(path.join(process.cwd(), 'examples', 'input-bundle.example.yaml'), 'utf8'),
  ) as InputBundle;
}

function exampleModel(): SystemModel {
  return JSON.parse(
    fs.readFileSync(path.join(process.cwd(), 'examples', 'system-model.example.json'), 'utf8'),
  ) as SystemModel;
}

function writePlan(): TestPlan {
  const plan = examplePlan();
  const point = plan.test_points.find((item) => item.test_point_id === 'tp-auth-guard')!;
  point.needs_write = true;
  point.capability_requirements = ['items.create'];
  plan.strategy.phases.push({ phase: 'write_sandbox', test_point_ids: ['tp-auth-guard'] });
  return plan;
}

function capabilityEntries(): NonNullable<StaticValidateOptions['capabilityTableEntries']> {
  return [
    {
      capability: 'items.create',
      available: true,
      summary: '创建记录',
      effect: 'write',
      reversible: 'cleanup',
      scope: 'data',
      inputs: { name: { type: 'string', required: true } },
      readback: { declared: true, path: '/api/items/1', json_path: 'name' },
      cleanup: { declared: true, method: 'DELETE', path: '/api/items/1', readback: true },
      restore: { declared: false, readback: false },
    },
    {
      capability: 'items.restore',
      available: true,
      summary: '编辑记录（恢复）',
      effect: 'write',
      reversible: 'restore',
      scope: 'data',
      inputs: {},
      readback: { declared: true, path: '/api/items/1', json_path: 'name' },
      cleanup: { declared: false, readback: false },
      restore: { declared: true, method: 'PUT', path: '/api/items/1', readback: true },
    },
    {
      capability: 'items.irreversible',
      available: true,
      summary: '不可逆删除',
      effect: 'destructive',
      reversible: 'none',
      scope: 'data',
      inputs: {},
      readback: { declared: true, path: '/api/items/1' },
      cleanup: { declared: false, readback: false },
      restore: { declared: false, readback: false },
    },
    {
      capability: 'items.get',
      available: true,
      summary: '读取记录',
      effect: 'read',
      reversible: 'none',
      scope: 'data',
      inputs: { id: { type: 'string', required: true } },
      readback: { declared: true, json_path: 'name' },
      cleanup: { declared: false, readback: false },
      restore: { declared: false, readback: false },
    },
    {
      capability: 'items.list',
      available: true,
      summary: '列表查询',
      effect: 'read',
      reversible: 'none',
      scope: 'data',
      inputs: { tag: { type: 'string', required: false } },
      readback: { declared: true, json_path: 'count' },
      cleanup: { declared: false, readback: false },
      restore: { declared: false, readback: false },
    },
    {
      capability: 'items.noreadback',
      available: true,
      summary: '无 readback 的只读能力',
      effect: 'read',
      reversible: 'none',
      scope: 'data',
      inputs: { id: { type: 'string', required: true } },
      readback: { declared: false },
      cleanup: { declared: false, readback: false },
      restore: { declared: false, readback: false },
    },
    {
      capability: 'items.broken',
      available: false,
      summary: '定义有问题的能力',
      effect: 'write',
      reversible: 'cleanup',
      scope: 'data',
      inputs: {},
      readback: { declared: false },
      cleanup: { declared: false, readback: false },
      restore: { declared: false, readback: false },
    },
  ];
}

function options(overrides: Partial<StaticValidateOptions> = {}): StaticValidateOptions {
  const plan = writePlan();
  const traceability = buildTraceabilityIndex({
    bundle: exampleBundle(),
    model: exampleModel(),
    plan,
    now: NOW,
  });
  return {
    capabilityTable: capabilityEntries().map((entry) => entry.capability),
    capabilityTableEntries: capabilityEntries(),
    traceability,
    now: NOW,
    ...overrides,
  };
}

function writeCase(mutate?: (candidate: TestCaseV1) => void): TestCaseV1 {
  const candidate = structuredClone(exampleCase());
  candidate.id = 'tc-write-v2';
  candidate.title = '写用例：创建并清理记录';
  candidate.read_only = false;
  candidate.write = true;
  candidate.phase = 2;
  candidate.test_point_ids = ['tp-auth-guard'];
  delete candidate.requires;
  candidate.capability_claims = [
    { capability: 'items.create', available_at_design_time: true, fallback: 'blocked' },
  ];
  candidate.expected_items = [
    {
      id: 'ei-w1',
      description: '创建后回读标题一致',
      criterion: 'machine',
      source: { kind: 'requirement', ref: 'AC-1' },
      evidence_type: ['data', 'api'],
      step_ids: ['s-create'],
      acceptance_criterion_ids: ['AC-1'],
    },
    {
      id: 'ei-w2',
      description: '清理后回读不存在',
      criterion: 'machine',
      source: { kind: 'requirement', ref: 'AC-1' },
      evidence_type: ['data'],
      step_ids: ['q-after-clean'],
      acceptance_criterion_ids: ['AC-1'],
    },
  ];
  candidate.evidence_plan = {
    items: [
      {
        evidence_id: 'ev-1',
        type: 'data',
        step_id: 's-create',
        expected_item_ids: ['ei-w1'],
        purpose: '写后回读',
        required: true,
      },
      {
        evidence_id: 'ev-2',
        type: 'api',
        step_id: 's-create',
        expected_item_ids: ['ei-w1'],
        purpose: '写请求响应',
        required: true,
      },
      {
        evidence_id: 'ev-3',
        type: 'data',
        step_id: 'q-after-clean',
        expected_item_ids: ['ei-w2'],
        purpose: '清理后无残留回读',
        required: true,
      },
    ],
    min_completeness: 0.95,
  };
  candidate.steps = [
    {
      id: 's-create',
      action: 'seed_data',
      capability: 'items.create',
      handle: 'record',
      input: { name: '写用例-${run.short}' },
      covers: ['ei-w1'],
      evidence: { types: ['data', 'api'], on: 'always' },
    },
    {
      id: 's-read',
      action: 'seed_data',
      capability: 'items.get',
      input: { id: '${record.result.id}' },
      expect: { status: 200 },
      covers: ['ei-w1'],
    },
  ];
  candidate.cleanup = {
    steps: [
      { id: 'c-delete', action: 'cleanup_data', handle: 'record', capability: 'items.create' },
      {
        id: 'q-after-clean',
        action: 'seed_data',
        capability: 'items.get',
        input: { id: '${record.result.id}' },
        expect: { status: 404 },
        covers: ['ei-w2'],
      },
      {
        id: 'q-list',
        action: 'seed_data',
        capability: 'items.list',
        input: { tag: '${run.short}' },
        expect: { json_path: 'count', equals: 0 },
      },
    ],
    always_run: true,
  };
  mutate?.(candidate);
  return candidate;
}

function errorsOf(
  cases: TestCaseV1[],
  opts: StaticValidateOptions = options(),
  plan: TestPlan = writePlan(),
): Array<{ code: string; path: string; message: string }> {
  return validateCasesStatic(cases, plan, opts).errors;
}

function primaryStep(candidate: TestCaseV1): Record<string, unknown> {
  return candidate.steps[0] as unknown as Record<string, unknown>;
}

function cleanupStep(candidate: TestCaseV1, index = 0): Record<string, unknown> {
  return candidate.cleanup!.steps[index] as unknown as Record<string, unknown>;
}

describe('design/staticValidate G4 写用例（contract-v2）', () => {
  it('合法写用例通过：能力步骤、claim、句柄、清理回读覆盖与证据绑定', () => {
    const result = validateCasesStatic([writeCase()], writePlan(), options());
    expect(result).toEqual({ passed: true, errors: [] });
  });

  it('只读用例包含写动作时按 case_write_not_allowed 拒绝', () => {
    const readonlyWithSeed = structuredClone(exampleCase());
    readonlyWithSeed.steps.push({
      id: 'seed',
      action: 'seed_data',
      capability: 'items.create',
      handle: 'record',
      covers: ['ei-1'],
    });
    expect(errorsOf([readonlyWithSeed]).some((error) => error.code === 'case_write_not_allowed')).toBe(true);

    const readonlyWithCleanupAction = structuredClone(exampleCase());
    readonlyWithCleanupAction.cleanup = {
      steps: [{ id: 'c1', action: 'cleanup_data', handle: 'record' }],
      always_run: true,
    };
    expect(
      errorsOf([readonlyWithCleanupAction]).some((error) => error.code === 'case_write_not_allowed'),
    ).toBe(true);
  });

  it('写用例 steps 只允许 seed_data，cleanup 只允许 cleanup_data 或只读 seed_data', () => {
    const badStep = writeCase((item) => {
      item.steps = [
        { id: 's1', action: 'goto', path: '/', covers: ['ei-w1'] },
        { id: 's2', action: 'expect_visible', selector: '#ok', covers: ['ei-w1'] },
      ];
    });
    const badStepErrors = errorsOf([badStep]);
    expect(badStepErrors.filter((error) => error.code === 'case_static_invalid').length).toBeGreaterThanOrEqual(2);

    const badCleanupAction = writeCase((item) => {
      item.cleanup = {
        steps: [{ id: 'c1', action: 'goto', path: '/' }],
        always_run: true,
      };
    });
    expect(errorsOf([badCleanupAction]).some((error) => error.code === 'case_static_invalid')).toBe(true);

    const writeInCleanup = writeCase((item) => {
      item.cleanup = {
        steps: [
          { id: 'c1', action: 'cleanup_data', handle: 'record' },
          { id: 'q1', action: 'seed_data', capability: 'items.create', input: { name: 'x' } },
        ],
        always_run: true,
      };
    });
    expect(
      errorsOf([writeInCleanup]).some((error) => error.message.includes('cleanup 中不得发起写')),
    ).toBe(true);

    const readMissingCapability = writeCase((item) => {
      item.cleanup = {
        steps: [
          { id: 'c1', action: 'cleanup_data', handle: 'record' },
          { id: 'q1', action: 'seed_data', input: { id: 'x' } },
        ],
        always_run: true,
      };
    });
    expect(errorsOf([readMissingCapability]).some((error) => error.code === 'case_static_invalid')).toBe(true);
  });

  it('能力步骤校验能力存在性与可用性，并限制 requires 只含内置 6 项', () => {
    const missingCapability = writeCase((item) => {
      delete primaryStep(item).capability;
    });
    expect(errorsOf([missingCapability]).some((error) => error.message.includes('缺少 capability'))).toBe(true);

    const unknown = writeCase((item) => {
      primaryStep(item).capability = 'items.unknown';
    });
    expect(errorsOf([unknown]).some((error) => error.code === 'case_capability_unknown')).toBe(true);

    const unavailable = writeCase((item) => {
      primaryStep(item).capability = 'items.broken';
      item.capability_claims = [
        { capability: 'items.broken', available_at_design_time: false, fallback: 'blocked' },
      ];
    });
    expect(errorsOf([unavailable]).some((error) => error.code === 'case_capability_unknown')).toBe(true);

    const requiresProjectCap = writeCase((item) => {
      item.requires = ['items.create'];
    });
    expect(errorsOf([requiresProjectCap]).some((error) => error.code === 'case_capability_unknown')).toBe(true);

    const requiresActionGate = writeCase((item) => {
      item.requires = ['data_prepare_cleanup'];
    });
    expect(errorsOf([requiresActionGate]).some((error) => error.code === 'case_capability_unknown')).toBe(true);
  });

  it('能力 claim 覆盖写能力、与能力表真值一致且不允许声明动作门控', () => {
    const missingClaim = writeCase((item) => {
      delete item.capability_claims;
    });
    expect(
      errorsOf([missingClaim]).some((error) => error.message.includes('capability_claims 未覆盖写能力')),
    ).toBe(true);

    const mismatch = writeCase((item) => {
      item.capability_claims = [
        { capability: 'items.create', available_at_design_time: false, fallback: 'blocked' },
      ];
    });
    expect(errorsOf([mismatch]).some((error) => error.code === 'case_static_invalid')).toBe(true);

    const unknownClaim = writeCase((item) => {
      item.capability_claims = [
        ...item.capability_claims!,
        { capability: 'items.unknown', available_at_design_time: true, fallback: 'blocked' },
      ];
    });
    expect(errorsOf([unknownClaim]).some((error) => error.code === 'case_capability_unknown')).toBe(true);

    const actionGateClaim = writeCase((item) => {
      item.capability_claims = [
        ...item.capability_claims!,
        { capability: 'data_prepare_cleanup', available_at_design_time: true, fallback: 'blocked' },
      ];
    });
    expect(
      errorsOf([actionGateClaim]).some((error) => error.message.includes('动作门控')),
    ).toBe(true);

    const readOnlyCapNoClaim = writeCase((item) => {
      item.capability_claims = [];
    });
    expect(
      errorsOf([readOnlyCapNoClaim]).some((error) => error.message.includes('capability_claims 未覆盖写能力')),
    ).toBe(true);
  });

  it('句柄规则：reversible!=none 必填、保留字/格式/重复/只读禁声明', () => {
    const missingHandle = writeCase((item) => {
      delete primaryStep(item).handle;
    });
    expect(errorsOf([missingHandle]).some((error) => error.message.includes('必须声明 handle'))).toBe(true);

    const reserved = writeCase((item) => {
      primaryStep(item).handle = 'input';
    });
    expect(errorsOf([reserved]).some((error) => error.message.includes('保留字'))).toBe(true);

    const badFormat = writeCase((item) => {
      primaryStep(item).handle = '1bad-handle';
    });
    expect(errorsOf([badFormat]).some((error) => error.message.includes('handle 不合法'))).toBe(true);

    const duplicate = writeCase((item) => {
      item.steps.push({
        id: 's-dup',
        action: 'seed_data',
        capability: 'items.create',
        handle: 'record',
        input: { name: 'x' },
        covers: ['ei-w1'],
      });
    });
    expect(errorsOf([duplicate]).some((error) => error.message.includes('句柄重复声明'))).toBe(true);

    const readHandle = writeCase((item) => {
      (item.steps[1] as unknown as Record<string, unknown>).handle = 'h-read';
    });
    expect(errorsOf([readHandle]).some((error) => error.code === 'case_static_invalid')).toBe(true);

    const noReversible = writeCase((item) => {
      item.capability_claims = [
        { capability: 'items.irreversible', available_at_design_time: true, fallback: 'blocked' },
      ];
      item.steps = [
        {
          id: 's-create',
          action: 'seed_data',
          capability: 'items.irreversible',
          covers: ['ei-w1'],
        },
      ];
      item.evidence_plan.items = [
        {
          evidence_id: 'ev-1',
          type: 'data',
          step_id: 's-create',
          expected_item_ids: ['ei-w1'],
          purpose: '写后回读',
          required: true,
        },
      ];
      item.cleanup = { steps: [{ id: 'c-noop', action: 'seed_data', capability: 'items.get' }], always_run: true };
      item.expected_items = [item.expected_items[0]!];
    });
    const noReversibleErrors = errorsOf([noReversible]);
    expect(noReversibleErrors.some((error) => error.message.includes('必须声明 handle'))).toBe(false);
  });

  it('expect_rejection 规则：仅写能力步骤可用，status 400-499 且 body_contains 非空', () => {
    const valid = writeCase((item) => {
      primaryStep(item).expect_rejection = { status: [400, 409], body_contains: 'duplicate' };
    });
    expect(validateCasesStatic([valid], writePlan(), options()).passed).toBe(true);

    const emptyStatus = writeCase((item) => {
      primaryStep(item).expect_rejection = { status: [] };
    });
    expect(errorsOf([emptyStatus]).some((error) => error.message.includes('400–499'))).toBe(true);

    for (const status of [[200], [500], ['400'], [400.5]]) {
      const bad = writeCase((item) => {
        primaryStep(item).expect_rejection = { status };
      });
      expect(errorsOf([bad]).some((error) => error.message.includes('400–499'))).toBe(true);
    }

    const badBody = writeCase((item) => {
      primaryStep(item).expect_rejection = { status: [400], body_contains: '' };
    });
    expect(errorsOf([badBody]).some((error) => error.message.includes('body_contains'))).toBe(true);

    const badShape = writeCase((item) => {
      primaryStep(item).expect_rejection = 'bad';
    });
    expect(errorsOf([badShape]).some((error) => error.message.includes('必须是对象'))).toBe(true);

    const onRead = writeCase((item) => {
      (item.steps[1] as unknown as Record<string, unknown>).expect_rejection = { status: [400] };
    });
    expect(errorsOf([onRead]).some((error) => error.message.includes('仅写能力步骤可用'))).toBe(true);

    const onCleanup = writeCase((item) => {
      cleanupStep(item, 0).expect_rejection = { status: [400] };
    });
    expect(errorsOf([onCleanup]).some((error) => error.message.includes('清理阶段步骤'))).toBe(true);

    const expectOnWrite = writeCase((item) => {
      primaryStep(item).expect = { status: 200 };
    });
    expect(errorsOf([expectOnWrite]).some((error) => error.message.includes('不得声明 expect'))).toBe(true);

    const expectOnCleanup = writeCase((item) => {
      cleanupStep(item, 0).expect = { status: 200 };
    });
    expect(errorsOf([expectOnCleanup]).some((error) => error.message.includes('不得声明 expect'))).toBe(true);
  });

  it('cleanup_data 必须引用已声明句柄、能力一致、同句柄只清理一次', () => {
    const missingHandle = writeCase((item) => {
      delete cleanupStep(item, 0).handle;
    });
    expect(errorsOf([missingHandle]).some((error) => error.message.includes('必须声明 handle'))).toBe(true);

    const undeclared = writeCase((item) => {
      cleanupStep(item, 0).handle = 'other';
    });
    expect(errorsOf([undeclared]).some((error) => error.message.includes('未声明句柄'))).toBe(true);

    const mismatch = writeCase((item) => {
      cleanupStep(item, 0).capability = 'items.restore';
    });
    expect(errorsOf([mismatch]).some((error) => error.message.includes('必须等于被清理句柄的能力'))).toBe(true);

    const unknownCapability = writeCase((item) => {
      cleanupStep(item, 0).capability = 'items.unknown';
    });
    expect(errorsOf([unknownCapability]).some((error) => error.code === 'case_capability_unknown')).toBe(true);

    const emptyCapability = writeCase((item) => {
      cleanupStep(item, 0).capability = '';
    });
    expect(errorsOf([emptyCapability]).some((error) => error.code === 'case_static_invalid')).toBe(true);

    const duplicateCleanup = writeCase((item) => {
      item.cleanup!.steps.push({ id: 'c-dup', action: 'cleanup_data', handle: 'record' });
    });
    expect(errorsOf([duplicateCleanup]).some((error) => error.message.includes('只允许声明一次'))).toBe(true);

    const conditionalHandle = writeCase((item) => {
      primaryStep(item).expect_rejection = { status: [409] };
      item.expected_items = [item.expected_items[0]!];
      item.evidence_plan.items = [
        {
          evidence_id: 'ev-1',
          type: 'data',
          step_id: 's-create',
          expected_item_ids: ['ei-w1'],
          purpose: '写后回读',
          required: true,
        },
      ];
      item.cleanup = {
        steps: [
          { id: 'c-delete', action: 'cleanup_data', handle: 'record' },
          {
            id: 'q-list',
            action: 'seed_data',
            capability: 'items.list',
            input: { tag: '${run.short}' },
            expect: { json_path: 'count', equals: 0 },
          },
        ],
        always_run: true,
      };
    });
    expect(validateCasesStatic([conditionalHandle], writePlan(), options()).passed).toBe(true);
  });

  it('写用例预期项覆盖、machine 约束与步骤 ID 全局唯一', () => {
    const noMachine = writeCase((item) => {
      item.expected_items = [
        {
          id: 'ei-manual',
          description: '人工确认',
          criterion: 'manual',
          source: { kind: 'requirement', ref: 'AC-1' },
          evidence_type: ['manual'],
        },
      ];
      item.evidence_plan.items = [];
    });
    expect(errorsOf([noMachine]).some((error) => error.message.includes('至少需要 1 个 machine'))).toBe(true);

    const uncovered = writeCase((item) => {
      item.expected_items[1]!.step_ids = [];
      item.cleanup!.steps[1]!.covers = [];
    });
    const uncoveredErrors = errorsOf([uncovered]);
    expect(uncoveredErrors.some((error) => error.code === 'case_expected_item_uncovered')).toBe(true);

    const emptyAssertion = writeCase((item) => {
      item.expected_items[1]!.step_ids = ['q-after-clean'];
      (item.cleanup!.steps[1] as unknown as Record<string, unknown>).action = 'goto';
    });
    expect(errorsOf([emptyAssertion]).some((error) => error.code === 'case_empty_assertion')).toBe(true);

    const duplicateId = writeCase((item) => {
      cleanupStep(item, 0).id = 's-create';
    });
    expect(errorsOf([duplicateId]).some((error) => error.message.includes('步骤 ID 重复'))).toBe(true);

    const badCovers = writeCase((item) => {
      cleanupStep(item, 0).covers = ['ei-missing'];
    });
    expect(errorsOf([badCovers]).some((error) => error.message.includes('covers 引用了不存在的预期项'))).toBe(true);

    const badInput = writeCase((item) => {
      primaryStep(item).input = 'not-object';
    });
    expect(errorsOf([badInput]).some((error) => error.message.includes('input 必须是对象'))).toBe(true);

    const badEvidenceTypes = writeCase((item) => {
      primaryStep(item).evidence = { types: ['dom'], on: 'always' };
    });
    expect(errorsOf([badEvidenceTypes]).some((error) => error.message.includes('evidence.types 只允许'))).toBe(true);
  });

  it('证据类型：写用例只允许 data/api/screenshot/manual，禁止 dom/file 绑定能力步骤', () => {
    for (const type of ['dom', 'file'] as const) {
      const itemDom = writeCase((item) => {
        item.expected_items[0]!.evidence_type = [type];
      });
      expect(errorsOf([itemDom]).some((error) => error.message.includes('只允许 data/api/screenshot/manual'))).toBe(true);

      const evidenceDom = writeCase((item) => {
        item.evidence_plan.items = [
          {
            evidence_id: 'ev-bad',
            type,
            step_id: 's-create',
            expected_item_ids: ['ei-w1'],
            purpose: '非法类型',
            required: true,
          },
        ];
      });
      expect(errorsOf([evidenceDom]).some((error) => error.message.includes(`不允许 ${type}`))).toBe(true);
    }

    const manualOnMachine = writeCase((item) => {
      item.evidence_plan.items = [
        ...item.evidence_plan.items,
        {
          evidence_id: 'ev-manual',
          type: 'manual',
          step_id: 's-create',
          expected_item_ids: ['ei-w1'],
          purpose: '人工证据',
          required: false,
        },
      ];
    });
    expect(errorsOf([manualOnMachine]).some((error) => error.message.includes('manual 证据只能绑定 manual 预期项'))).toBe(true);

    const screenshotManual = writeCase((item) => {
      item.expected_items.push({
        id: 'ei-manual',
        description: '人工确认',
        criterion: 'manual',
        source: { kind: 'requirement', ref: 'AC-1' },
        evidence_type: ['manual'],
      });
      item.cleanup!.steps.push({
        id: 'q-manual',
        action: 'seed_data',
        capability: 'items.get',
        input: { id: 'x' },
        expect: { status: 200 },
      });
      item.evidence_plan.items.push({
        evidence_id: 'ev-manual',
        type: 'manual',
        step_id: 'q-manual',
        expected_item_ids: ['ei-manual'],
        purpose: '人工确认',
        required: false,
      });
    });
    expect(validateCasesStatic([screenshotManual], writePlan(), options()).passed).toBe(true);
  });

  it('清理回读步骤可作为 machine 预期项的覆盖与证据绑定步骤', () => {
    const onlyCleanupCoverage = writeCase((item) => {
      item.steps = [item.steps[0]!];
      item.expected_items = [
        {
          id: 'ei-w1',
          description: '创建后回读',
          criterion: 'machine',
          source: { kind: 'requirement', ref: 'AC-1' },
          evidence_type: ['data'],
          step_ids: ['s-create'],
          acceptance_criterion_ids: ['AC-1'],
        },
        {
          id: 'ei-w2',
          description: '清理后不存在',
          criterion: 'machine',
          source: { kind: 'requirement', ref: 'AC-1' },
          evidence_type: ['data'],
          step_ids: ['q-after-clean'],
          acceptance_criterion_ids: ['AC-1'],
        },
      ];
      item.evidence_plan.items = [
        {
          evidence_id: 'ev-1',
          type: 'data',
          step_id: 's-create',
          expected_item_ids: ['ei-w1'],
          purpose: '写后回读',
          required: true,
        },
        {
          evidence_id: 'ev-3',
          type: 'data',
          step_id: 'q-after-clean',
          expected_item_ids: ['ei-w2'],
          purpose: '清理后回读',
          required: true,
        },
      ];
    });
    expect(validateCasesStatic([onlyCleanupCoverage], writePlan(), options()).passed).toBe(true);
  });

  it('只读能力步骤省略 expect 时要求能力声明 readback，否则报空断言', () => {
    const implicitReadback = writeCase((item) => {
      delete (item.steps[1] as unknown as Record<string, unknown>).expect;
      delete (item.cleanup!.steps[1] as unknown as Record<string, unknown>).expect;
    });
    expect(validateCasesStatic([implicitReadback], writePlan(), options()).passed).toBe(true);

    const mainWithoutAssertion = writeCase((item) => {
      const readStep = item.steps[1] as unknown as Record<string, unknown>;
      readStep.capability = 'items.noreadback';
      delete readStep.expect;
    });
    const mainErrors = errorsOf([mainWithoutAssertion]);
    expect(
      mainErrors.some(
        (error) =>
          error.code === 'case_empty_assertion' &&
          error.path.includes('steps[1].expect'),
      ),
    ).toBe(true);

    const cleanupWithoutAssertion = writeCase((item) => {
      const readStep = item.cleanup!.steps[1] as unknown as Record<string, unknown>;
      readStep.capability = 'items.noreadback';
      delete readStep.expect;
    });
    const cleanupErrors = errorsOf([cleanupWithoutAssertion]);
    expect(
      cleanupErrors.some(
        (error) =>
          error.code === 'case_empty_assertion' &&
          error.path.includes('cleanup.steps[1].expect'),
      ),
    ).toBe(true);
  });

  it('cleanup_data 不作为 machine 预期项的断言/回读覆盖步骤', () => {
    const cleanupDataOnly = writeCase((item) => {
      item.expected_items[1]!.step_ids = ['c-delete'];
      item.cleanup!.steps[1]!.covers = [];
    });
    expect(
      errorsOf([cleanupDataOnly]).some(
        (error) =>
          error.code === 'case_empty_assertion' &&
          error.message.includes('machine 预期项缺少断言/回读步骤'),
      ),
    ).toBe(true);
  });

  it('写批次与只读批次的允许动作集分开', () => {
    const readonlyActions = allowedDesignActions();
    expect(readonlyActions).toContain('goto');
    expect(readonlyActions).not.toContain('seed_data');
    expect(readonlyActions).not.toContain('cleanup_data');
    expect(allowedDesignActions('write_sandbox')).toEqual(['seed_data', 'cleanup_data']);
    expect(allowedDesignActions('readonly')).toEqual(readonlyActions);
  });
});


describe('design/staticValidate G4 写用例能力步骤边界', () => {
  it('能力输入键白名单与必填输入：未声明输入 limit/tagList 被拒绝', () => {
    const extraReadInput = writeCase((item) => {
      (item.steps[1] as unknown as Record<string, unknown>).input = {
        id: '${record.result.id}',
        limit: 100,
      };
    });
    const readErrors = errorsOf([extraReadInput]);
    expect(
      readErrors.some(
        (error) =>
          error.code === 'case_static_invalid' &&
          error.path.includes('steps[1].input.limit') &&
          error.message.includes('未声明输入：limit'),
      ),
    ).toBe(true);

    const extraWriteInput = writeCase((item) => {
      primaryStep(item).input = { name: 'x', tagList: ['e2e'] };
    });
    expect(
      errorsOf([extraWriteInput]).some(
        (error) => error.message.includes('未声明输入：tagList'),
      ),
    ).toBe(true);

    const missingRequired = writeCase((item) => {
      primaryStep(item).input = { name: '' };
    });
    expect(
      errorsOf([missingRequired]).some((error) => error.message.includes('缺少必填输入：name')),
    ).toBe(true);
  });

  it('只读能力步骤 expect 仅允许单个对象与允许键：json 数组/assertions/未知键一律拒绝', () => {
    const jsonArray = writeCase((item) => {
      (item.steps[1] as unknown as Record<string, unknown>).expect = {
        json: [{ json_path: 'title', equals: 'x' }],
      };
    });
    expect(
      errorsOf([jsonArray]).some(
        (error) => error.code === 'case_static_invalid' && error.message.includes('json 数组'),
      ),
    ).toBe(true);

    const assertionsArray = writeCase((item) => {
      (item.steps[1] as unknown as Record<string, unknown>).expect = {
        assertions: [{ status: 200 }],
      };
    });
    expect(
      errorsOf([assertionsArray]).some(
        (error) => error.code === 'case_static_invalid' && error.message.includes('assertions 数组'),
      ),
    ).toBe(true);

    const unknownKey = writeCase((item) => {
      (item.steps[1] as unknown as Record<string, unknown>).expect = {
        status: 200,
        'article.title': 'x',
      };
    });
    expect(
      errorsOf([unknownKey]).some(
        (error) => error.code === 'case_static_invalid' && error.message.includes('article.title'),
      ),
    ).toBe(true);

    const validAllowed = writeCase((item) => {
      (item.steps[1] as unknown as Record<string, unknown>).expect = {
        status: 200,
        json_path: 'name',
        equals: 'x',
      };
    });
    expect(validateCasesStatic([validAllowed], writePlan(), options()).passed).toBe(true);
  });

  it('模板引用仅允许已声明句柄且必须是 ${<handle>.result.<路径>} 规范写法', () => {
    const shorthand = writeCase((item) => {
      (item.steps[1] as unknown as Record<string, unknown>).input = { id: '${record.id}' };
    });
    const shorthandErrors = errorsOf([shorthand]);
    expect(
      shorthandErrors.some(
        (error) =>
          error.code === 'case_static_invalid' &&
          error.message.includes('句柄模板唯一写法为') &&
          error.message.includes('${<handle>.result.<JSON 字段路径>}'),
      ),
    ).toBe(true);

    const shorthandInExpect = writeCase((item) => {
      (item.steps[1] as unknown as Record<string, unknown>).expect = {
        json_path: 'name',
        equals: '${record.id}',
      };
    });
    expect(errorsOf([shorthandInExpect]).some((error) => error.message.includes('句柄模板唯一写法为'))).toBe(true);

    const undeclared = writeCase((item) => {
      (item.steps[1] as unknown as Record<string, unknown>).input = { id: '${ghost.result.id}' };
    });
    expect(errorsOf([undeclared]).some((error) => error.message.includes('未声明句柄或未知作用域'))).toBe(true);

    const secret = writeCase((item) => {
      (item.steps[1] as unknown as Record<string, unknown>).input = { id: '${secret:env:ITEMS_TOKEN}' };
    });
    expect(errorsOf([secret]).some((error) => error.message.includes('不得包含 ${secret:...}'))).toBe(true);

    const resultOnly = writeCase((item) => {
      (item.steps[1] as unknown as Record<string, unknown>).input = { id: '${record.result}' };
    });
    expect(errorsOf([resultOnly]).some((error) => error.message.includes('句柄模板唯一写法为'))).toBe(true);
  });

  it('清理回读步骤同样校验输入键与 idempotency_key', () => {
    const cleanupExtraInput = writeCase((item) => {
      (item.cleanup!.steps[1] as unknown as Record<string, unknown>).input = {
        id: '${record.result.id}',
        limit: 1,
      };
    });
    expect(
      errorsOf([cleanupExtraInput]).some(
        (error) =>
          error.path.includes('cleanup.steps[1].input.limit') &&
          error.message.includes('未声明输入：limit'),
      ),
    ).toBe(true);

    const cleanupEmptyKey = writeCase((item) => {
      (item.cleanup!.steps[1] as unknown as Record<string, unknown>).idempotency_key = '';
    });
    expect(
      errorsOf([cleanupEmptyKey]).some((error) => error.message.includes('idempotency_key 必须是非空字符串')),
    ).toBe(true);

    const cleanupIdempotencyOnCleanup = writeCase((item) => {
      cleanupStep(item, 0).idempotency_key = '${run.id}';
    });
    expect(
      errorsOf([cleanupIdempotencyOnCleanup]).some((error) => error.message.includes('cleanup_data 步骤不得声明 idempotency_key')),
    ).toBe(true);

    const unknownCapabilityNonObjectInput = writeCase((item) => {
      primaryStep(item).capability = 'items.unknown';
      primaryStep(item).input = 'bad';
    });
    expect(
      errorsOf([unknownCapabilityNonObjectInput]).some(
        (error) => error.code === 'case_static_invalid' && error.message.includes('能力步骤 input 必须是对象'),
      ),
    ).toBe(true);
  });

  it('错误条目均含 path/code/message 定位', () => {
    const bad = writeCase((item) => {
      (item.steps[1] as unknown as Record<string, unknown>).input = { id: '${record.id}', limit: 1 };
      (item.steps[1] as unknown as Record<string, unknown>).expect = { json: [] };
    });
    const errors = errorsOf([bad]);
    expect(errors.length).toBeGreaterThan(0);
    for (const error of errors) {
      expect(typeof error.path).toBe('string');
      expect(error.path.length).toBeGreaterThan(0);
      expect(typeof error.code).toBe('string');
      expect(error.code.length).toBeGreaterThan(0);
      expect(typeof error.message).toBe('string');
      expect(error.message.length).toBeGreaterThan(0);
    }
  });
});

describe('design/staticValidate G4 写用例证据放置与清理回读（rev 8）', () => {
  it('expect_rejection 步骤之后的主步骤不得被证据项绑定（required=true/false 均禁止）', () => {
    for (const required of [true, false]) {
      const boundAfter = writeCase((item) => {
        primaryStep(item).expect_rejection = { status: [409] };
        item.evidence_plan.items.push({
          evidence_id: 'ev-after',
          type: 'data',
          step_id: 's-read',
          expected_item_ids: ['ei-w1'],
          purpose: '绑定 expect_rejection 之后主步骤',
          required,
        });
      });
      const errors = errorsOf([boundAfter]);
      expect(
        errors.some(
          (error) =>
            error.code === 'case_static_invalid' &&
            error.path.includes('evidence_plan.items[3].step_id') &&
            error.message.includes('expect_rejection 步骤之后'),
        ),
      ).toBe(true);
    }
  });

  it('允许绑定 expect_rejection 步骤自身、之前主步骤与 cleanup.steps 步骤', () => {
    const boundToRejection = writeCase((item) => {
      primaryStep(item).expect_rejection = { status: [409] };
      item.evidence_plan.items.push({
        evidence_id: 'ev-rejection',
        type: 'api',
        step_id: 's-create',
        expected_item_ids: ['ei-w1'],
        purpose: '预期拒绝响应',
        required: true,
      });
    });
    expect(validateCasesStatic([boundToRejection], writePlan(), options())).toEqual({
      passed: true,
      errors: [],
    });

    const expectBefore = writeCase((item) => {
      item.steps.push({
        id: 's-reject',
        action: 'seed_data',
        capability: 'items.create',
        handle: 'rejected',
        input: { name: 'bad' },
        expect_rejection: { status: [409] },
      } as never);
    });
    expect(validateCasesStatic([expectBefore], writePlan(), options())).toEqual({
      passed: true,
      errors: [],
    });

    const noExpectRejection = writeCase((item) => {
      item.evidence_plan.items.push({
        evidence_id: 'ev-read',
        type: 'data',
        step_id: 's-read',
        expected_item_ids: ['ei-w1'],
        purpose: '无 expect_rejection 时不受影响',
        required: true,
      });
    });
    expect(validateCasesStatic([noExpectRejection], writePlan(), options())).toEqual({
      passed: true,
      errors: [],
    });
  });

  it('多个 expect_rejection：仅首个 expect_rejection 步骤自身可绑定，后续 expect_rejection 与中间主步骤均禁止', () => {
    const twoRejections = writeCase((item) => {
      primaryStep(item).expect_rejection = { status: [409] };
      item.steps.push({
        id: 's-reject-2',
        action: 'seed_data',
        capability: 'items.create',
        handle: 'rejected2',
        input: { name: 'bad-2' },
        expect_rejection: { status: [400] },
      } as never);
      item.evidence_plan.items.push(
        {
          evidence_id: 'ev-second-rejection',
          type: 'api',
          step_id: 's-reject-2',
          expected_item_ids: ['ei-w1'],
          purpose: '绑定第二个 expect_rejection',
          required: true,
        },
        {
          evidence_id: 'ev-middle-step',
          type: 'data',
          step_id: 's-read',
          expected_item_ids: ['ei-w1'],
          purpose: '绑定首个 expect_rejection 之后的主步骤',
          required: true,
        },
      );
    });
    const errors = errorsOf([twoRejections]);
    expect(
      errors.some(
        (error) =>
          error.code === 'case_static_invalid' &&
          error.path.includes('evidence_plan.items[3].step_id') &&
          error.message.includes('expect_rejection 步骤之后'),
      ),
    ).toBe(true);
    expect(
      errors.some(
        (error) =>
          error.code === 'case_static_invalid' &&
          error.path.includes('evidence_plan.items[4].step_id') &&
          error.message.includes('expect_rejection 步骤之后'),
      ),
    ).toBe(true);
  });

  it('cleanup.steps 至少 1 个只读能力回读步骤，缺失报 case_static_invalid', () => {
    const onlyCleanupData = writeCase((item) => {
      item.expected_items = [item.expected_items[0]!];
      item.evidence_plan.items = item.evidence_plan.items.filter((entry) => entry.step_id !== 'q-after-clean');
      item.cleanup = {
        steps: [{ id: 'c-delete', action: 'cleanup_data', handle: 'record', capability: 'items.create' }],
        always_run: true,
      };
    });
    const errors = errorsOf([onlyCleanupData]);
    expect(
      errors.some(
        (error) =>
          error.code === 'case_static_invalid' &&
          error.path.endsWith('cleanup.steps') &&
          error.message.includes('只读能力回读'),
      ),
    ).toBe(true);
  });

  it('仅依赖 expect_rejection 条件句柄的清理回读不计入有效回读；独立回读可通过', () => {
    const conditionalOnly = writeCase((item) => {
      item.steps = [
        {
          id: 's-reject',
          action: 'seed_data',
          capability: 'items.create',
          handle: 'rejected',
          input: { name: 'bad' },
          expect_rejection: { status: [400] },
          covers: ['ei-w1'],
          evidence: { types: ['api'], on: 'always' },
        },
      ];
      item.expected_items = [
        {
          id: 'ei-w1',
          description: '预期拒绝',
          criterion: 'machine',
          source: { kind: 'requirement', ref: 'AC-1' },
          evidence_type: ['api'],
          step_ids: ['s-reject'],
          acceptance_criterion_ids: ['AC-1'],
        },
      ];
      item.evidence_plan = {
        items: [
          {
            evidence_id: 'ev-reject',
            type: 'api',
            step_id: 's-reject',
            expected_item_ids: ['ei-w1'],
            purpose: '预期拒绝响应',
            required: true,
          },
        ],
        min_completeness: 0.95,
      };
      item.cleanup = {
        steps: [
          { id: 'c-delete', action: 'cleanup_data', handle: 'rejected', capability: 'items.create' },
          {
            id: 'q-conditional',
            action: 'seed_data',
            capability: 'items.get',
            input: { id: '${rejected.result.id}' },
            expect: { status: 404 },
          },
        ],
        always_run: true,
      };
    });
    expect(
      errorsOf([conditionalOnly]).some(
        (error) =>
          error.code === 'case_static_invalid' &&
          error.path.endsWith('cleanup.steps') &&
          error.message.includes('只读能力回读'),
      ),
    ).toBe(true);

    const independentReadback = structuredClone(conditionalOnly);
    independentReadback.cleanup!.steps.push({
      id: 'q-list',
      action: 'seed_data',
      capability: 'items.list',
      input: { tag: '${run.short}' },
      expect: { json_path: 'count', equals: 0 },
    } as never);
    expect(validateCasesStatic([independentReadback], writePlan(), options())).toEqual({
      passed: true,
      errors: [],
    });
  });

  it('零账本 expect_rejection 合法形态与 b1/b5 清理回读形态不被误伤', () => {
    const zeroLedger = writeCase((item) => {
      item.steps = [
        {
          id: 's-reject',
          action: 'seed_data',
          capability: 'items.create',
          handle: 'rejected',
          input: { name: 'bad' },
          expect_rejection: { status: [400, 422] },
          covers: ['ei-w1'],
          evidence: { types: ['api'], on: 'always' },
        },
      ];
      item.expected_items = [
        {
          id: 'ei-w1',
          description: '空白标题被拒绝',
          criterion: 'machine',
          source: { kind: 'requirement', ref: 'AC-1' },
          evidence_type: ['api'],
          step_ids: ['s-reject'],
          acceptance_criterion_ids: ['AC-1'],
        },
      ];
      item.evidence_plan = {
        items: [
          {
            evidence_id: 'ev-reject',
            type: 'api',
            step_id: 's-reject',
            expected_item_ids: ['ei-w1'],
            purpose: '预期拒绝响应',
            required: true,
          },
        ],
        min_completeness: 0.95,
      };
      item.cleanup = {
        steps: [
          { id: 'c-delete', action: 'cleanup_data', handle: 'rejected', capability: 'items.create' },
          {
            id: 'q-list',
            action: 'seed_data',
            capability: 'items.list',
            input: { tag: '${run.short}' },
            expect: { json_path: 'count', equals: 0 },
            covers: ['ei-w1'],
          },
        ],
        always_run: true,
      };
    });
    expect(validateCasesStatic([zeroLedger], writePlan(), options())).toEqual({
      passed: true,
      errors: [],
    });

    const b1Shape = writeCase((item) => {
      item.steps = [
        {
          id: 's1',
          action: 'seed_data',
          capability: 'items.create',
          handle: 'record',
          input: { name: 'e2e-${run.short}' },
          covers: ['ei-w1'],
          evidence: { types: ['data'], on: 'always' },
        },
        {
          id: 's5',
          action: 'seed_data',
          capability: 'items.create',
          handle: 'rejected',
          input: { name: 'bad-${run.short}' },
          expect_rejection: { status: [400, 422], body_contains: 'title' },
          covers: ['ei-w2'],
          evidence: { types: ['api'], on: 'always' },
        },
      ];
      item.expected_items = [
        {
          id: 'ei-w1',
          description: '创建后回读',
          criterion: 'machine',
          source: { kind: 'requirement', ref: 'AC-1' },
          evidence_type: ['data'],
          step_ids: ['s1'],
          acceptance_criterion_ids: ['AC-1'],
        },
        {
          id: 'ei-w2',
          description: '预期拒绝',
          criterion: 'machine',
          source: { kind: 'requirement', ref: 'AC-1' },
          evidence_type: ['api'],
          step_ids: ['s5'],
          acceptance_criterion_ids: ['AC-1'],
        },
      ];
      item.evidence_plan = {
        items: [
          {
            evidence_id: 'ev-1',
            type: 'data',
            step_id: 's1',
            expected_item_ids: ['ei-w1'],
            purpose: '写后回读',
            required: true,
          },
          {
            evidence_id: 'ev-2',
            type: 'api',
            step_id: 's5',
            expected_item_ids: ['ei-w2'],
            purpose: '预期拒绝响应',
            required: true,
          },
        ],
        min_completeness: 0.95,
      };
      item.cleanup = {
        steps: [
          { id: 'c1', action: 'cleanup_data', handle: 'record', capability: 'items.create' },
          { id: 'c2', action: 'cleanup_data', handle: 'rejected', capability: 'items.create' },
          {
            id: 'qc1',
            action: 'seed_data',
            capability: 'items.list',
            input: { tag: '${run.short}' },
            expect: { json_path: 'count', equals: 0 },
            covers: ['ei-w2'],
          },
        ],
        always_run: true,
      };
    });
    expect(validateCasesStatic([b1Shape], writePlan(), options())).toEqual({
      passed: true,
      errors: [],
    });
  });
});
