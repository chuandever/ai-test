import { describe, expect, it } from 'vitest';

import { buildBrainRequest } from '../../../src/brain/contextBuilder.js';
import { validateBrainResponse } from '../../../src/brain/validator.js';
import type { BrainRequest, BrainResponse, BrainTask } from '../../../src/contracts/types.js';

const OUTPUT_SPECS: Record<BrainTask, { schema_id: string; json_schema: Record<string, unknown> }> = {
  understand: {
    schema_id: 'aitest/brain-response@1#understand',
    json_schema: { type: 'object', required: ['system_model', 'gaps', 'questions', 'navigation_recipes'] },
  },
  plan: {
    schema_id: 'aitest/brain-response@1#plan',
    json_schema: { type: 'object', required: ['test_plan', 'questions', 'gaps'] },
  },
  design: {
    schema_id: 'aitest/brain-response@1#design',
    json_schema: { type: 'object', required: ['cases', 'coverage_map', 'questions', 'gaps'] },
  },
  triage: {
    schema_id: 'aitest/brain-response@1#triage',
    json_schema: { type: 'object', required: ['attributions', 'summary', 'questions', 'unknowns'] },
  },
};

function makeRequest(task: BrainTask, context: Record<string, unknown> = {}): BrainRequest {
  return buildBrainRequest({
    task,
    context,
    output: OUTPUT_SPECS[task],
    now: new Date('2026-12-25T05:00:00Z'),
    seed: `branches-${task}`,
  });
}

function makeResponse(
  request: BrainRequest,
  output: Record<string, unknown>,
): BrainResponse {
  return {
    schema: 'aitest/brain-response@1',
    request_id: request.request_id,
    task: request.task,
    status: 'ok',
    output,
    warnings: [],
    echo: { schema_id: request.output.schema_id, context_hash: request.metadata.context_hash },
  };
}

function codes(response: BrainResponse, request: BrainRequest): string[] {
  return validateBrainResponse(response, request).semantic_errors.map((error) => error.code);
}

function baseModel(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schema: 'aitest/system-model@1',
    model_id: 'model-1',
    built_at: '2026-12-25T05:00:00.000Z',
    language: 'zh-CN',
    system_name: '示例系统',
    roles: [],
    entries: [],
    pages: [],
    nav_graph: { nodes: [], edges: [], recipe_ids: [] },
    fields: [],
    interfaces: [],
    permissions: [],
    states: [],
    rules: [],
    risks: [],
    conflicts: [],
    unknowns: [],
    gaps: [],
    sources: [],
    coverage: { material_ids_used: [], material_ids_unmodeled: [] },
    ...overrides,
  };
}

function understandOutput(model: Record<string, unknown>, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { system_model: model, gaps: [], questions: [], navigation_recipes: [], ...extra };
}

function validCase(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schema: 'aitest/case@1',
    id: 'tc-1',
    title: '用例一',
    read_only: true,
    plan_id: 'plan-1',
    test_point_ids: ['tp-1'],
    source: { kind: 'generated' },
    expected_items: [
      {
        id: 'ei-1',
        description: '预期',
        criterion: 'machine',
        source: { kind: 'requirement', ref: 'AC-1' },
        evidence_type: ['dom'],
        step_ids: ['check-1'],
      },
    ],
    evidence_plan: {
      items: [{ evidence_id: 'ev-1', type: 'dom', step_id: 'check-1', expected_item_ids: ['ei-1'], purpose: 'p', required: true }],
    },
    steps: [{ id: 'check-1', action: 'expect_visible', selector: '#x', covers: ['ei-1'] }],
    ...overrides,
  };
}

function designContext(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    test_plan: { plan_id: 'plan-1', test_points: [{ test_point_id: 'tp-1', needs_write: false }] },
    selected_test_points: ['tp-1'],
    ...overrides,
  };
}

describe('validator 边界分支', () => {
  it('understand：nav_graph/冲突/实体缺少来源等边界', () => {
    const request = makeRequest('understand');
    const badNav = baseModel({
      nav_graph: { nodes: [1, { label: 'no-id' }], edges: [1], recipe_ids: [] },
      sources: [{ ref_id: 'src-1', kind: 'requirement', locator: 'req:1' }],
      conflicts: [
        {
          conflict_id: 'conf-1',
          topic: 't',
          claims: [{ statement: 'missing-source' }, { source_ref: 'src-missing', statement: 'b' }],
          resolution: 'unresolved',
        },
      ],
      pages: [
        {
          page_id: 'pg-1',
          source_refs: 'not-array',
        },
      ],
    });
    const result = validateBrainResponse(makeResponse(request, understandOutput(badNav)), request);
    expect(result.semantic_errors.map((error) => error.code)).toEqual(
      expect.arrayContaining(['model_invalid', 'missing_source', 'unknown_ref']),
    );

    const emptyNav = baseModel({ nav_graph: {} });
    const navCodes = codes(makeResponse(request, understandOutput(emptyNav)), request);
    expect(navCodes.filter((code) => code === 'model_missing_required_section').length).toBeGreaterThanOrEqual(2);

    const sectionNotArray = baseModel({ conflicts: 'bad', unknowns: 1, gaps: true, sources: {} });
    const sectionCodes = codes(makeResponse(request, understandOutput(sectionNotArray)), request);
    expect(sectionCodes.filter((code) => code === 'model_missing_required_section').length).toBeGreaterThanOrEqual(4);

    const badSourcesAndFields = baseModel({
      sources: [{ ref_id: 'src-1', kind: 'requirement', locator: 'req:1' }],
      pages: [
        {
          page_id: 'pg-1',
          source_refs: ['src-1'],
          field_ids: [1],
          interface_ids: ['if-1'],
          rule_ids: ['rule-1'],
          nav_node_ids: ['n-1'],
          state_id: 'state-1',
          identity_card: { page_id: 'pg-1' },
        },
      ],
      fields: [1],
      rules: [1],
      permissions: [1],
      states: [1],
      interfaces: [1],
      roles: [1],
      entries: [1],
    });
    const listCodes = codes(makeResponse(request, understandOutput(badSourcesAndFields)), request);
    expect(listCodes.filter((code) => code === 'model_invalid').length).toBeGreaterThanOrEqual(6);
  });

  it('plan：能力表多种形态、范围文本、非对象条目与策略形态', () => {
    const plan = {
      test_plan: {
        schema: 'aitest/test-plan@1',
        plan_id: 'plan-1',
        task_id: 'task-1',
        system_model_id: 'model-1',
        model_hash: 'sha256:abc',
        version: 1,
        created_at: '2026-12-25T05:00:00.000Z',
        objective: 'o',
        scope: { in_scope: [], out_of_scope: ['AC-2 不测'] },
        strategy: {
          risk_formula: 'f',
          scale: '1-5',
          high_risk_threshold: 12,
          autonomy_level: 'L1',
          phases: ['bad-phase', { phase: 'readonly', test_point_ids: ['tp-1'] }],
        },
        coverage_targets: [],
        test_points: [
          1,
          { title: 'missing-id' },
          {
            test_point_id: 'tp-1',
            title: 't',
            description: 'd',
            kind: 'functional',
            method: 'equivalence_class',
            priority: 'P0',
            risk_score: 10,
            acceptance_criterion_ids: ['AC-1'],
            capability_requirements: ['cap-string', 'dom_read', 'mapped-key'],
            oracle: { expected_summary: 's', evidence_types: ['dom'], source_refs: ['src-1'] },
            preconditions: [],
            needs_write: false,
          },
        ],
        data_plan: {},
        capability_plan: {},
        budgets: {},
        gates: {},
        unknowns: [],
        questions: [],
        sources: [{ ref_id: 'src-1', kind: 'requirement', locator: 'req:1' }],
      },
      questions: [],
      gaps: [],
    };
    const request = makeRequest('plan', {
      acceptance_criteria: 'not-array',
      capability_table: ['cap-string', { name: 'dom_read' }, 1, { other: true }],
    });
    expect(codes(makeResponse(request, plan), request)).toEqual(
      expect.arrayContaining(['plan_incomplete']),
    );

    const recordCaps = makeRequest('plan', {
      acceptance_criteria: [],
      capability_table: { mapped: 'mapped-key', dom_read: { available: true } },
    });
    const planSingle = {
      ...plan,
      test_plan: {
        ...plan.test_plan,
        scope: { in_scope: [], out_of_scope: [] },
        strategy: { ...plan.test_plan.strategy, phases: [{ phase: 'readonly', test_point_ids: ['tp-1'] }] },
        test_points: [
          {
            test_point_id: 'tp-1',
            title: 't',
            description: 'd',
            kind: 'functional',
            method: 'equivalence_class',
            priority: 'P0',
            risk_score: 10,
            acceptance_criterion_ids: ['AC-1'],
            capability_requirements: ['mapped-key', 'dom_read'],
            oracle: { expected_summary: 's', evidence_types: ['dom'], source_refs: ['src-1'] },
            preconditions: [],
            needs_write: false,
          },
        ],
      },
    };
    // 缺少 acceptance_criteria 时无法校验 AC，按上下文缺失跳过。
    const recordResult = validateBrainResponse(makeResponse(recordCaps, planSingle), recordCaps);
    expect(recordResult.semantic_errors.filter((error) => error.code === 'plan_invalid_ref')).toEqual([]);

    const badStrategy = {
      ...planSingle,
      test_plan: {
        ...planSingle.test_plan,
        strategy: 'not-object',
        test_points: 'not-array',
      },
    };
    expect(codes(makeResponse(recordCaps, badStrategy), recordCaps)).toContain('plan_incomplete');

    const badOracleModel = makeRequest('plan', {
      acceptance_criteria: [{ id: 'AC-1' }],
      system_model: baseModel({ sources: [] }),
    });
    const noSourcesPlan = {
      ...planSingle,
      test_plan: {
        ...planSingle.test_plan,
        sources: [{ ref_id: 'src-other', kind: 'requirement', locator: 'req:2' }],
        test_points: [
          {
            ...((planSingle.test_plan.test_points as Array<Record<string, unknown>>)[0]),
            oracle: { expected_summary: 's', evidence_types: ['dom'], source_refs: ['src-1'] },
          },
        ],
      },
    };
    expect(codes(makeResponse(badOracleModel, noSourcesPlan), badOracleModel)).toContain('plan_invalid_ref');
  });

  it('design：缺少 selected_test_points、嵌套条目与覆盖映射边界', () => {
    const request = makeRequest('design', {
      test_plan: { plan_id: 'plan-1', test_points: [{ test_point_id: 'tp-1', needs_write: false }] },
    });
    const ok = makeResponse(request, {
      cases: [validCase()],
      coverage_map: [{ test_point_id: 'tp-1', case_ids: ['tc-1'] }],
      questions: [],
      gaps: [],
    });
    expect(validateBrainResponse(ok, request).errors).toEqual([]);

    const nestedBad = makeResponse(request, {
      cases: [
        {
          schema: 'aitest/case@1',
          id: 'tc-x',
          title: 't',
          read_only: true,
          plan_id: 'plan-1',
          test_point_ids: ['tp-1'],
          source: { kind: 'manual' },
          expected_items: [1],
          evidence_plan: { items: [1] },
          steps: [1],
          capability_claims: [1],
        },
      ],
      coverage_map: [{ test_point_id: 'tp-1', case_ids: [] }],
      questions: [],
      gaps: [],
    });
    const nestedCodes = codes(nestedBad, request);
    expect(nestedCodes).toEqual(
      expect.arrayContaining(['case_schema_invalid', 'case_expected_item_uncovered']),
    );

    const missingFields = makeResponse(request, {
      cases: [{ id: 'tc-missing' }, validCase(), validCase()],
      coverage_map: [],
      questions: [],
      gaps: [],
    });
    const missingCodes = codes(missingFields, request);
    expect(missingCodes).toEqual(expect.arrayContaining(['case_schema_invalid']));
    expect(missingCodes.filter((code) => code === 'case_schema_invalid').length).toBeGreaterThanOrEqual(5);

    const badCapContext = makeRequest('design', {
      test_plan: { plan_id: 'plan-1', test_points: [{ test_point_id: 'tp-1', needs_write: false }] },
      capability_table: ['dom_read'],
      constraints: { write_allowed: false },
    });
    const writeCase = makeResponse(badCapContext, {
      cases: [
        validCase({
          write: true,
          read_only: false,
          capability_claims: [{ capability: 'missing-cap', available_at_design_time: true, fallback: 'skip' }],
          cleanup: { steps: [], always_run: false },
        }),
      ],
      coverage_map: [{ test_point_id: 'tp-1', case_ids: ['tc-1'] }],
      questions: [],
      gaps: [],
    });
    const writeCodes = codes(writeCase, badCapContext);
    expect(writeCodes).toEqual(
      expect.arrayContaining(['case_write_not_allowed', 'case_capability_unknown', 'case_schema_invalid']),
    );
  });

  it('design：用例缺少 plan_id/test_point_ids/evidence_plan 与非法 expected 项', () => {
    const request = makeRequest('design', designContext());
    const broken = makeResponse(request, {
      cases: [
        {
          id: 'tc-b',
          title: 't',
          read_only: 'yes',
          plan_id: 'plan-1',
          test_point_ids: ['tp-1'],
          source: { kind: 'generated' },
          expected_items: [
            { id: 'ei-1', description: 'd', criterion: 'bad', source: { kind: 'bad', ref: ' ' }, evidence_type: ['bogus', 'manual'] },
            { id: 'ei-1', description: 'dup', criterion: 'machine', source: { kind: 'requirement', ref: 'AC' }, evidence_type: ['dom'] },
            { id: 'ei-2', description: 'd2', criterion: 'machine', source: { kind: 'requirement', ref: 'AC' }, evidence_type: ['dom'] },
          ],
          evidence_plan: { items: [{ evidence_id: 'ev', type: 'dom', step_id: 'missing-step', expected_item_ids: ['missing-item'], purpose: 'p', required: true }] },
          steps: [
            { id: 's-1', action: 'goto', covers: ['ei-1'] },
            { id: 's-1', action: 'goto' },
            { id: 's-2', action: 'goto', covers: ['ei-2'] },
          ],
        },
      ],
      coverage_map: [],
      questions: [],
      gaps: [],
    });
    const result = codes(broken, request);
    expect(result).toEqual(
      expect.arrayContaining([
        'case_schema_invalid',
        'case_expected_item_without_source',
        'case_empty_assertion',
        'case_expected_item_uncovered',
        'unknown_ref',
      ]),
    );
  });
});
