import { describe, expect, it } from 'vitest';

import { parseCaseDefinition } from '../../src/core/caseRunner.js';
import { caseDefinitionHash } from '../../src/core/caseWorkflow.js';
import type { CaseDefinition } from '../../src/types.js';

const GOLDEN_LEGACY_HASH = '3c2adcbaf78b63585de2c884648a089eebaf857f6714a3ea8bff558a2a06d13a';

function goldenLegacyRaw(): Record<string, unknown> {
  return {
    id: 'golden-legacy',
    title: '旧用例',
    description: '旧格式',
    read_only: true,
    requirement_ids: ['R-1'],
    expected_items: [
      { id: 'ei-1', description: '可见', criterion: 'machine', step_ids: ['s1'] },
    ],
    steps: [
      { id: 's1', action: 'goto', path: '/login' },
      { id: 's2', action: 'expect_visible', selector: '#ok', covers: ['ei-1'] },
    ],
  };
}

function v1Raw(): Record<string, unknown> {
  return {
    schema: 'aitest/case@1',
    id: 'tc-v1',
    title: 'v1 用例',
    read_only: true,
    plan_id: 'plan-1a2b3c4d',
    test_point_ids: ['tp-1'],
    risk_refs: ['risk-1'],
    requirement_ids: ['AC-1'],
    knowledge_refs: ['profile:profile-1'],
    requires: ['cell_series_read'],
    source: {
      kind: 'generated',
      generator: 'aitest-brain',
      prompt_version: 'brain.v1',
      model: 'mock',
      generated_at: '2026-12-25T05:00:00.000Z',
    },
    preconditions: [{ id: 'pre-1', description: '已登录', data_ref: 'ds-1' }],
    capability_claims: [
      { capability: 'cell_series_read', available_at_design_time: true, fallback: 'blocked' },
    ],
    expected_items: [
      {
        id: 'ei-1',
        description: 'URL 跳转',
        criterion: 'machine',
        source: { kind: 'requirement', ref: 'AC-1', locator: 'req:REQ-1', quote: '未登录跳转' },
        evidence_type: ['dom', 'api'],
        acceptance_criterion_ids: ['AC-1'],
        step_ids: ['s1'],
      },
    ],
    evidence_plan: {
      items: [
        {
          evidence_id: 'ev-1',
          type: 'dom',
          step_id: 's1',
          expected_item_ids: ['ei-1'],
          purpose: '证明跳转',
          required: true,
        },
      ],
      min_completeness: 0.95,
    },
    metadata: { created_at: '2026-12-25T05:00:00.000Z', tags: ['smoke'], version: 1 },
    steps: [{ id: 's1', action: 'expect_url', contains: '/login', covers: ['ei-1'] }],
  };
}

function parsed(raw: Record<string, unknown>): CaseDefinition {
  const validation = parseCaseDefinition(raw);
  expect(validation.errors).toEqual([]);
  expect(validation.definition).toBeDefined();
  return validation.definition as CaseDefinition;
}

describe('caseRunner v1 additive parsing', () => {
  it('旧用例解析结果与哈希与 v0.6.0 完全一致', () => {
    const definition = parsed(goldenLegacyRaw());
    expect(definition).toEqual({
      id: 'golden-legacy',
      title: '旧用例',
      description: '旧格式',
      read_only: true,
      requirement_ids: ['R-1'],
      expected_items: [
        { id: 'ei-1', description: '可见', criterion: 'machine', step_ids: ['s1'] },
      ],
      steps: [
        { id: 's1', action: 'goto', path: '/login' },
        { id: 's2', action: 'expect_visible', selector: '#ok', covers: ['ei-1'] },
      ],
    });
    expect(caseDefinitionHash(definition)).toBe(GOLDEN_LEGACY_HASH);
  });

  it('保留顶层 v1 字段与预期项嵌套字段', () => {
    const definition = parsed(v1Raw());
    expect(definition.plan_id).toBe('plan-1a2b3c4d');
    expect(definition.test_point_ids).toEqual(['tp-1']);
    expect(definition.risk_refs).toEqual(['risk-1']);
    expect(definition.source).toMatchObject({ kind: 'generated', generator: 'aitest-brain' });
    expect(definition.preconditions).toEqual([
      { id: 'pre-1', description: '已登录', data_ref: 'ds-1' },
    ]);
    expect(definition.capability_claims).toHaveLength(1);
    expect(definition.evidence_plan?.items).toHaveLength(1);
    expect(definition.evidence_plan?.min_completeness).toBe(0.95);
    expect(definition.metadata).toEqual({
      created_at: '2026-12-25T05:00:00.000Z',
      tags: ['smoke'],
      version: 1,
    });
    const item = definition.expected_items?.[0];
    expect(item?.source).toEqual({
      kind: 'requirement',
      ref: 'AC-1',
      locator: 'req:REQ-1',
      quote: '未登录跳转',
    });
    expect(item?.evidence_type).toEqual(['dom', 'api']);
    expect(item?.acceptance_criterion_ids).toEqual(['AC-1']);
  });

  it('v1 字段变化会改变 caseDefinitionHash', () => {
    const base = parsed(v1Raw());
    const baseHash = caseDefinitionHash(base);

    const variants: Array<(raw: Record<string, unknown>) => void> = [
      (raw) => {
        raw.plan_id = 'plan-other';
      },
      (raw) => {
        (raw.test_point_ids as string[]).push('tp-2');
      },
      (raw) => {
        (raw.risk_refs as string[]).push('risk-2');
      },
      (raw) => {
        ((raw.source as Record<string, unknown>) as Record<string, unknown>).model = 'other-model';
      },
      (raw) => {
        (raw.preconditions as Array<Record<string, unknown>>)[0]!.description = '已退出';
      },
      (raw) => {
        (raw.capability_claims as Array<Record<string, unknown>>)[0]!.fallback = 'manual';
      },
      (raw) => {
        const plan = raw.evidence_plan as { items: Array<Record<string, unknown>> };
        plan.items[0]!.required = false;
      },
      (raw) => {
        (raw.metadata as Record<string, unknown>).tags = ['smoke', 'extra'];
      },
      (raw) => {
        const items = (raw.expected_items as Array<Record<string, unknown>>);
        (items[0]!.source as Record<string, unknown>).ref = 'AC-2';
      },
      (raw) => {
        const items = (raw.expected_items as Array<Record<string, unknown>>);
        items[0]!.evidence_type = ['dom'];
      },
      (raw) => {
        const items = (raw.expected_items as Array<Record<string, unknown>>);
        items[0]!.acceptance_criterion_ids = ['AC-2'];
      },
    ];
    for (const mutate of variants) {
      const raw = v1Raw();
      mutate(raw);
      expect(caseDefinitionHash(parsed(raw))).not.toBe(baseHash);
    }
  });

  it('保留写用例 cleanup 字段并拒绝 case@2', () => {
    const writeRaw = v1Raw();
    writeRaw.read_only = false;
    writeRaw.write = true;
    writeRaw.phase = 2;
    writeRaw.cleanup = {
      steps: [{ id: 'cleanup-1', action: 'cleanup_data' }],
      always_run: true,
    };
    const writeDef = parsed(writeRaw);
    expect(writeDef.write).toBe(true);
    expect(writeDef.phase).toBe(2);
    expect(writeDef.cleanup).toEqual({
      steps: [{ id: 'cleanup-1', action: 'cleanup_data' }],
      always_run: true,
    });

    const case2 = parseCaseDefinition({ ...v1Raw(), schema: 'aitest/case@2' });
    expect(case2.errors).toContain('schema 必须为 aitest/case@1（或省略）');
  });

  it('报告 v1 字段结构错误', () => {
    const planIdEmpty = parseCaseDefinition({ ...v1Raw(), plan_id: '' });
    expect(planIdEmpty.errors).toContain('用例的 plan_id 必须是非空字符串');

    const badPoints = parseCaseDefinition({ ...v1Raw(), test_point_ids: 'tp-1' });
    expect(badPoints.errors).toContain('用例 的 test_point_ids 必须是字符串数组');

    const badSource = parseCaseDefinition({ ...v1Raw(), source: 'generated' });
    expect(badSource.errors).toContain('用例 的 source 必须是对象');

    const badKind = parseCaseDefinition({
      ...v1Raw(),
      source: { kind: 'unknown-kind' },
    });
    expect(badKind.errors).toContain('用例的 source.kind 只能是 generated、legacy_import 或 manual');

    const badPreconditions = parseCaseDefinition({
      ...v1Raw(),
      preconditions: 'pre-1',
    });
    expect(badPreconditions.errors).toContain('用例 的 preconditions 必须是对象数组');

    const badPreconditionItem = parseCaseDefinition({
      ...v1Raw(),
      preconditions: ['bad'],
    });
    expect(badPreconditionItem.errors).toContain('用例 的 preconditions[0] 必须是对象');

    const badEvidencePlan = parseCaseDefinition({
      ...v1Raw(),
      evidence_plan: [],
    });
    expect(badEvidencePlan.errors).toContain('用例 的 evidence_plan 必须是对象');

    const badExpected = v1Raw();
    (badExpected.expected_items as Array<Record<string, unknown>>)[0]!.source = {
      kind: 'requirement',
      ref: '',
    };
    expect(parseCaseDefinition(badExpected).errors).toContain(
      '预期项 ei-1 的 source 需要非空的 kind 与 ref',
    );

    const badExpectedShape = v1Raw();
    (badExpectedShape.expected_items as Array<Record<string, unknown>>)[0]!.source = 'bad';
    expect(parseCaseDefinition(badExpectedShape).errors).toContain(
      '预期项 ei-1 的 source 必须是对象',
    );

    const badEvidenceType = v1Raw();
    (badEvidenceType.expected_items as Array<Record<string, unknown>>)[0]!.evidence_type = [
      'dom',
      'unknown',
    ];
    expect(parseCaseDefinition(badEvidenceType).errors).toContain(
      '预期项 ei-1 的 evidence_type 含不支持的类型：unknown',
    );
  });
});
