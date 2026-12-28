import fs from 'node:fs';
import path from 'node:path';

import YAML from 'yaml';
import { describe, expect, it } from 'vitest';

import { validateWithSchema } from '../../../src/contracts/loader.js';
import type { TestPlan } from '../../../src/contracts/types.js';
import { adaptLegacyCase, inferEvidenceTypes } from '../../../src/design/legacyAdapter.js';
import { validateCasesStatic } from '../../../src/design/staticValidate.js';
import { buildCapabilityTable } from '../../../src/plan/capability.js';

function examplePlan(): TestPlan {
  return YAML.parse(
    fs.readFileSync(path.join(process.cwd(), 'examples', 'test-plan.example.yaml'), 'utf8'),
  ) as TestPlan;
}

function legacyCase(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schema: 'aitest/case@1',
    id: 'legacy-1',
    title: '旧用例',
    description: '旧格式用例',
    read_only: true,
    expected_items: [
      { id: 'ei-1', description: '页面可见', criterion: 'machine', step_ids: ['s1'] },
      { id: 'ei-2', description: '接口返回', criterion: 'machine', step_ids: ['s2'] },
      { id: 'ei-3', description: '文件存在', criterion: 'machine', step_ids: ['s3'] },
      { id: 'ei-4', description: '人工确认', criterion: 'manual', step_ids: ['s4'] },
    ],
    steps: [
      { id: 's1', action: 'expect_visible', selector: '#ok' },
      { id: 's2', action: 'expect_response', url_contains: '/api/items' },
      { id: 's3', action: 'expect_file', path: 'out.csv' },
      { id: 's4', action: 'screenshot' },
    ],
    ...overrides,
  };
}

describe('legacyAdapter adaptLegacyCase', () => {
  it('规范化旧用例：合成测试点、来源、证据类型与证据计划，并通过 Schema 与 G4', () => {
    const plan = examplePlan();
    const result = adaptLegacyCase(legacyCase(), {
      plan,
      sourceFile: 'legacy/case-1.yaml',
      sourceSha256: 'a'.repeat(64),
      now: new Date('2026-12-25T05:00:00.000Z'),
    });
    expect(result.ok).toBe(true);
    expect(result.syntheticTestPoint).toBe(true);
    expect(result.errors).toEqual([]);
    const adapted = result.case!;
    expect(adapted.plan_id).toBe(plan.plan_id);
    expect(adapted.test_point_ids).toEqual(['tp-legacy-legacy-1']);
    expect(adapted.source).toEqual({
      kind: 'legacy_import',
      source_file: 'legacy/case-1.yaml',
      source_sha256: 'a'.repeat(64),
    });
    expect(adapted.expected_items.map((item) => item.source)).toEqual([
      { kind: 'legacy_case', ref: 'legacy_case:legacy-1#ei-1' },
      { kind: 'legacy_case', ref: 'legacy_case:legacy-1#ei-2' },
      { kind: 'legacy_case', ref: 'legacy_case:legacy-1#ei-3' },
      { kind: 'legacy_case', ref: 'legacy_case:legacy-1#ei-4' },
    ]);
    expect(adapted.expected_items.map((item) => item.evidence_type)).toEqual([
      ['dom'],
      ['api'],
      ['file'],
      ['manual'],
    ]);
    expect(adapted.evidence_plan.items).toEqual([
      {
        evidence_id: 'ev-1',
        type: 'dom',
        step_id: 's1',
        expected_item_ids: ['ei-1'],
        purpose: expect.stringContaining('ei-1'),
        required: true,
      },
      {
        evidence_id: 'ev-2',
        type: 'api',
        step_id: 's2',
        expected_item_ids: ['ei-2'],
        purpose: expect.stringContaining('ei-2'),
        required: true,
      },
      {
        evidence_id: 'ev-3',
        type: 'file',
        step_id: 's3',
        expected_item_ids: ['ei-3'],
        purpose: expect.stringContaining('ei-3'),
        required: true,
      },
      {
        evidence_id: 'ev-screenshot',
        type: 'screenshot',
        step_id: 's1',
        expected_item_ids: ['ei-1'],
        purpose: '失败/阻塞时页面截图取证',
        required: false,
      },
    ]);
    expect(adapted.evidence_plan.min_completeness).toBe(0.95);
    expect(result.testPoint).toMatchObject({
      test_point_id: 'tp-legacy-legacy-1',
      kind: 'exploratory',
      method: 'scenario',
      priority: 'P1',
      risk_score: 6,
      needs_write: false,
      oracle: {
        evidence_types: ['dom', 'api', 'file', 'manual'],
        source_refs: ['legacy_case:legacy-1'],
      },
    });
    expect(result.testPoint?.title).toBe('旧用例');

    expect(validateWithSchema('test-case-v1', adapted).valid).toBe(true);
    const gate = validateCasesStatic([adapted], plan, {
      capabilityTable: buildCapabilityTable().names,
      traceability: {
        acceptanceCriteria: new Set(),
        requirementRefs: new Set(),
        ruleRefs: new Set(),
        permissionRefs: new Set(),
        stateRefs: new Set(),
        interfaceRefs: new Set(),
        pageRefs: new Set(),
        sourceRefs: new Set(),
        legacyCaseRefs: new Set(),
        knowledgeStore: null,
        now: new Date('2026-12-25T05:00:00.000Z'),
      },
    });
    expect(gate.errors).toEqual([]);
    expect(gate.passed).toBe(true);
  });

  it('保留已有来源/证据计划/来源摘要与计划内测试点', () => {
    const plan = examplePlan();
    plan.test_points.push({
      ...plan.test_points[0]!,
      test_point_id: 'tp-legacy-legacy-2',
    });
    const raw = legacyCase({
      id: 'legacy-2',
      source: {
        kind: 'legacy_import',
        source_file: 'source/from-intake.yaml',
        source_sha256: 'b'.repeat(64),
      },
      evidence_plan: {
        items: [
          {
            evidence_id: 'ev-custom',
            type: 'dom',
            step_id: 's1',
            expected_item_ids: ['ei-1'],
            purpose: '自定义',
            required: true,
          },
        ],
      },
      expected_items: [
        {
          id: 'ei-1',
          description: '已有来源',
          criterion: 'machine',
          source: { kind: 'rule', ref: 'rule-login-required' },
          evidence_type: ['dom'],
          step_ids: ['s1'],
          acceptance_criterion_ids: ['AC-1'],
        },
      ],
      write: true,
      read_only: false,
      phase: 2,
      cleanup: { steps: [{ id: 'c1', action: 'cleanup_data' }], always_run: true },
      risk_refs: ['risk-1'],
      requirement_ids: ['AC-1'],
      knowledge_refs: ['profile:profile-1'],
      requires: ['cell_series_read'],
      capability_claims: [
        { capability: 'cell_series_read', available_at_design_time: true, fallback: 'blocked' },
      ],
      preconditions: [{ id: 'pre-1', description: '已登录' }],
      metadata: { created_at: '2026-12-25T05:00:00.000Z', tags: ['legacy'], version: 1 },
    });
    const result = adaptLegacyCase(raw, { plan });
    expect(result.ok).toBe(true);
    expect(result.syntheticTestPoint).toBe(false);
    expect(result.testPoint).toBeUndefined();
    const adapted = result.case!;
    expect(adapted.source).toEqual({
      kind: 'legacy_import',
      source_file: 'source/from-intake.yaml',
      source_sha256: 'b'.repeat(64),
    });
    expect(adapted.expected_items[0]?.source).toEqual({ kind: 'rule', ref: 'rule-login-required' });
    expect(adapted.expected_items[0]?.acceptance_criterion_ids).toEqual(['AC-1']);
    expect(adapted.evidence_plan.items).toHaveLength(1);
    expect(adapted.evidence_plan.min_completeness).toBe(0.95);
    expect(adapted.write).toBe(true);
    expect(adapted.read_only).toBe(false);
    expect(adapted.phase).toBe(2);
    expect(adapted.cleanup).toEqual({
      steps: [{ id: 'c1', action: 'cleanup_data' }],
      always_run: true,
    });
    expect(adapted.risk_refs).toEqual(['risk-1']);
    expect(adapted.requirement_ids).toEqual(['AC-1']);
    expect(adapted.knowledge_refs).toEqual(['profile:profile-1']);
    expect(adapted.requires).toEqual(['cell_series_read']);
    expect(adapted.capability_claims).toHaveLength(1);
    expect(adapted.preconditions).toEqual([{ id: 'pre-1', description: '已登录' }]);
    expect(adapted.metadata).toEqual({
      created_at: '2026-12-25T05:00:00.000Z',
      tags: ['legacy'],
      version: 1,
    });
  });

  it('无计划时使用 plan-legacy，缺失 source 字段时回退默认来源标识', () => {
    const result = adaptLegacyCase(legacyCase(), { now: new Date('2026-12-25T05:00:00.000Z') });
    expect(result.ok).toBe(true);
    expect(result.case?.plan_id).toBe('plan-legacy');
    expect(result.case?.source.source_file).toBe('legacy_case:legacy-1');
    expect(result.case?.source.source_sha256).toBe('');
    expect(result.testPoint?.needs_write).toBe(false);
  });

  it('写旧用例的合成测试点标记 needs_write 且预期摘要来自原预期项', () => {
    const result = adaptLegacyCase(
      legacyCase({
        read_only: false,
        write: true,
        phase: 2,
        cleanup: { steps: [{ id: 'c1', action: 'cleanup_data' }], always_run: true },
        expected_items: [
          { id: 'ei-1', description: '页面可见', criterion: 'machine', step_ids: ['s1'] },
        ],
        steps: [{ id: 's1', action: 'expect_visible', selector: '#ok' }],
      }),
      { planId: 'plan-custom' },
    );
    expect(result.case?.plan_id).toBe('plan-custom');
    expect(result.testPoint?.needs_write).toBe(true);
    expect(result.testPoint?.oracle.expected_summary).toContain('页面可见');
  });

  it('拒绝非法输入：非对象、case@2、字段错误、缺 expected_items', () => {
    expect(adaptLegacyCase(null).ok).toBe(false);
    expect(adaptLegacyCase(null).errors[0]?.code).toBe('case_schema_invalid');

    const unsupported = adaptLegacyCase({ ...legacyCase(), schema: 'aitest/case@2' });
    expect(unsupported.ok).toBe(false);
    expect(unsupported.errors[0]?.message).toContain('不支持的用例 schema');

    const invalid = adaptLegacyCase({ id: 'bad/id', title: 'x', steps: [] });
    expect(invalid.ok).toBe(false);
    expect(invalid.errors.length).toBeGreaterThan(0);

    const noExpected = adaptLegacyCase({ ...legacyCase(), expected_items: [] });
    expect(noExpected.ok).toBe(false);
    expect(noExpected.errors[0]?.code).toBe('case_expected_item_without_source');
  });

  it('按步骤动作与 readback 推导证据类型并处理无覆盖步骤回退', () => {
    expect(
      inferEvidenceTypes(
        { id: 'ei-1', criterion: 'machine' },
        [
          { id: 's1', action: 'http_get' },
          { id: 's2', action: 'wait_for_response' },
          { id: 's3', action: 'expect_document' },
          { id: 's4', action: 'screenshot' },
          { id: 's5', action: 'expect_text', selector: '#a' },
          { id: 's6', action: 'goto', readback: { url_contains: '/x' } },
        ],
      ),
    ).toEqual(['api', 'file', 'screenshot', 'dom']);

    expect(
      inferEvidenceTypes({ id: 'ei-1', criterion: 'machine' }, [{ id: 's1', action: 'goto' }]),
    ).toEqual(['dom']);
    expect(
      inferEvidenceTypes(
        { id: 'ei-1', criterion: 'machine', step_ids: ['s1'] },
        [
          { id: 's1', action: 'expect_visible', selector: '#a' },
          { id: 's2', action: 'http_get' },
        ],
      ),
    ).toEqual(['dom']);
    expect(inferEvidenceTypes({ id: 'ei-1', criterion: 'manual' }, [])).toEqual(['manual']);
    expect(
      inferEvidenceTypes(
        { id: 'ei-1', criterion: 'machine', step_ids: ['s1'] },
        [
          { id: 's1', action: 'assert_series_order', selector: 'table tbody' },
          { id: 's2', action: 'assert_json', interface: 'api' },
          { id: 's3', action: 'assert_data_distinct', selector: 'ul li' },
        ],
      ),
    ).toEqual(['data']);
    expect(
      inferEvidenceTypes(
        { id: 'ei-1', criterion: 'machine', step_ids: ['s1'] },
        [{ id: 's1', action: 'custom_action', readback: { url: '/x' } }],
      ),
    ).toEqual(['dom']);
    expect(
      inferEvidenceTypes(
        { id: 'ei-1', criterion: 'machine', step_ids: ['s1'] },
        [{ id: 's1', action: 'custom_action' }],
      ),
    ).toEqual(['dom']);
  });

  it('规范化真实旧用例夹具并通过 G4', () => {
    const raw = YAML.parse(
      fs.readFileSync(
        path.join(process.cwd(), 'examples', 'r3-cases', 'cases', 'confirmed', 'tc-01-aging-sort.yaml'),
        'utf8',
      ),
    ) as Record<string, unknown>;
    const plan = examplePlan();
    const result = adaptLegacyCase(raw, { plan, sourceFile: 'r3/tc-01.yaml', sourceSha256: 'c'.repeat(64) });
    expect(result.ok).toBe(true);
    expect(result.case?.expected_items.every((item) => item.source.kind === 'legacy_case')).toBe(true);
    expect(result.case?.expected_items.every((item) => item.evidence_type.includes('data'))).toBe(true);
    const gate = validateCasesStatic([result.case!], plan, {
      capabilityTable: buildCapabilityTable().names,
    });
    expect(gate.passed).toBe(true);
    expect(
      gate.errors.some(
        (error) =>
          error.code === 'case_static_invalid' &&
          error.message.includes('data') &&
          error.message.includes('assert_series_order'),
      ),
    ).toBe(false);

    const domBound = structuredClone(result.case!);
    domBound.evidence_plan.items = domBound.evidence_plan.items.map((item) =>
      item.type === 'data' ? { ...item, type: 'dom' as const } : item,
    );
    const domGate = validateCasesStatic([domBound], plan, {
      capabilityTable: buildCapabilityTable().names,
    });
    expect(domGate.passed).toBe(false);
    expect(
      domGate.errors.some(
        (error) =>
          error.code === 'case_static_invalid' &&
          error.message.includes('dom') &&
          error.message.includes('assert_series_order'),
      ),
    ).toBe(true);
  });
});
