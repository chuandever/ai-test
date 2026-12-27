import fs from 'node:fs';
import path from 'node:path';

import YAML from 'yaml';
import { describe, expect, it } from 'vitest';

import { MockBrainAdapter } from '../../../src/brain/backends/mock.js';
import { defaultConfigV1 } from '../../../src/contracts/config.js';
import { V1Error } from '../../../src/contracts/errors.js';
import type {
  BrainAdapter,
  BrainRequest,
  BrainResponse,
  InputBundle,
  SystemModel,
  TestPlan,
} from '../../../src/contracts/types.js';
import {
  buildCapabilityTable,
  buildPlanContext,
  capabilityAvailability,
  computeAcceptanceCoverage,
  computeTestPointCoverage,
  deriveCoverageMap,
  mergeCoverageMaps,
  normalizeTestPlan,
  normalizeScope,
  runPlan,
  uncoveredTestPoints,
  validateTestPlan,
  type RunPlanInput,
} from '../../../src/plan/index.js';
import {
  RISK_FORMULA,
  buildCoverageTargets,
  clampRiskDimension,
  collectModelRisks,
  executionModeAllowsWrite,
  highRiskPoints,
  mergeCoverageTargets,
  priorityForRisk,
  riskScoreOf,
} from '../../../src/plan/risk.js';
import { buildPlanOutputSchema } from '../../../src/plan/planBuilder.js';

const NOW = new Date('2026-12-25T05:00:00.000Z');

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
  const parsed = YAML.parse(
    fs.readFileSync(path.join(process.cwd(), 'examples', 'test-plan.example.yaml'), 'utf8'),
  ) as TestPlan;
  parsed.model_hash = 'sha256:abc';
  return parsed;
}

function basePlanRaw(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schema: 'aitest/test-plan@1',
    plan_id: 'plan-1a2b3c4d',
    task_id: 'task-1',
    system_model_id: 'model-1',
    model_hash: 'sha256:abc',
    version: 1,
    created_at: '2026-12-25T05:00:00.000Z',
    objective: '覆盖验收标准',
    scope: { in_scope: ['登录'], out_of_scope: [] },
    strategy: {
      risk_formula: RISK_FORMULA,
      scale: '1-5',
      high_risk_threshold: 12,
      autonomy_level: 'L1',
      phases: [{ phase: 'readonly', test_point_ids: ['tp-1'] }],
    },
    coverage_targets: [
      {
        target_id: 'cov-1',
        dimension: 'acceptance_criterion',
        target_ref: 'AC-1',
        target: 1,
        rationale: '覆盖',
      },
    ],
    test_points: [
      {
        test_point_id: 'tp-1',
        title: '登录',
        description: '登录成功',
        kind: 'functional',
        method: 'equivalence_class',
        priority: 'P0',
        risk_score: 12,
        acceptance_criterion_ids: ['AC-1'],
        oracle: { expected_summary: '可见', evidence_types: ['dom'], source_refs: ['src-req-1'] },
        preconditions: [],
        needs_write: false,
        capability_requirements: [],
      },
    ],
    data_plan: { datasets: [], accounts: [] },
    capability_plan: { required: [] },
    budgets: {
      brain_calls: 2,
      tokens: 1000,
      cost_usd: 1,
      seconds: 120,
      pages: 5,
      writes: 0,
      cases: 5,
      retries_per_step: 1,
    },
    gates: {
      require_human_confirmation: true,
      require_write_authorization: false,
      evidence_policy: {
        expected_source_coverage: 1,
        expected_coverage: 1,
        evidence_completeness: 0.95,
        allow_manual_evidence: false,
      },
    },
    unknowns: [],
    questions: [],
    sources: [{ ref_id: 'src-1', kind: 'requirement', locator: 'req:REQ-1', trust: 'untrusted' }],
    ...overrides,
  };
}

function bundleWith(overrides: Partial<InputBundle['task']> = {}): InputBundle {
  const bundle = loadExampleBundle();
  bundle.task = { ...bundle.task, ...overrides };
  return bundle;
}

describe('plan context guidance', () => {
  it('能力指导只列出能力表内可用能力并声明引用口径', () => {
    const context = buildPlanContext({
      bundle: loadExampleBundle(),
      model: loadExampleModel(),
      config: defaultConfigV1(),
      taskId: 'task-1',
      now: NOW,
    });
    const guidance = context.capability_guidance as {
      rule: string;
      available_capabilities: string[];
    };
    expect(guidance.rule).toContain('capability_requirements');
    expect(guidance.rule).toContain('http_get');
    expect(guidance.available_capabilities).toEqual(
      expect.arrayContaining(['cell_series_read', 'icon_segment_read']),
    );
    expect(guidance.available_capabilities).not.toContain('api_data_assert');
    expect(guidance.available_capabilities).not.toContain('complex_interaction');
    const exec = context.execution_guidance as { execution_mode: string; write_allowed: boolean; rule: string };
    expect(context.execution_mode).toBe('readonly');
    expect(exec.write_allowed).toBe(false);
    expect(exec.rule).toContain('needs_write=true');
    expect(exec.rule).toContain('blocking=true');
    expect((context.output_guidance as { rule: string }).rule).toContain('source_refs');
    expect((context.output_guidance as { rule: string }).rule).not.toContain('验收标准 id');
  });
});

describe('plan risk & coverage helpers', () => {
  it('风险维度、评分、优先级与高风险筛选', () => {
    expect(clampRiskDimension(0)).toBe(1);
    expect(clampRiskDimension(9)).toBe(5);
    expect(clampRiskDimension('3')).toBe(1);
    expect(clampRiskDimension(2.6)).toBe(3);
    expect(riskScoreOf(3, 4)).toBe(12);
    expect(priorityForRisk(12, 12)).toBe('P0');
    expect(priorityForRisk(9, 12)).toBe('P1');
    expect(priorityForRisk(3, 12)).toBe('P2');

    const model = loadExampleModel();
    const risks = collectModelRisks(model);
    expect(risks.some((risk) => risk.risk_id === 'risk-auth-bypass')).toBe(true);
    expect(risks.find((risk) => risk.risk_id === 'risk-auth-bypass')?.score).toBe(15);
    expect(highRiskPoints(risks, 12).every((risk) => risk.score >= 12)).toBe(true);
    expect(collectModelRisks({ ...model, risks: [{ likelihood: 2 }, 'bad'] as never })).toEqual([
      expect.objectContaining({ title: 'risk-1', score: 2 }),
    ]);
    expect(collectModelRisks(undefined)).toEqual([]);
  });

  it('覆盖目标构建与合并', () => {
    const targets = buildCoverageTargets([
      { id: 'AC-1', text: '登录' },
      { id: 'AC-1', text: '重复' },
      { id: '', text: '空' },
    ]);
    expect(targets).toHaveLength(1);
    expect(targets[0]).toMatchObject({
      dimension: 'acceptance_criterion',
      target_ref: 'AC-1',
      target: 1,
    });

    const merged = mergeCoverageTargets(
      [
        { target_id: 'cov-custom', dimension: 'acceptance_criterion', target_ref: 'AC-1', target: 0.9, rationale: 'x' },
        { dimension: 'page', target_ref: 'pg-1', target: 2, rationale: '' },
        { dimension: 'unknown', target_ref: '' },
      ],
      [{ id: 'AC-1' }, { id: 'AC-2' }],
    );
    expect(merged.map((item) => item.target_ref)).toEqual(['AC-1', 'pg-1', 'AC-2']);
    expect(merged[1]?.target).toBe(1);

    expect(mergeCoverageTargets('bad', [{ id: 'AC-1' }])).toHaveLength(1);
    expect(mergeCoverageTargets([], [])).toEqual([]);
  });

  it('范围归一与写执行模式判断', () => {
    expect(
      normalizeScope(
        { in_scope: ['a'], out_of_scope: ['b', { item: 'c', reason: 'r' }, { reason: 'x' }] },
        { in_scope: ['fallback'], out_of_scope: ['z'] },
      ),
    ).toEqual({
      in_scope: ['a'],
      out_of_scope: [
        { item: 'b', reason: '不在本次测试范围' },
        { item: 'c', reason: 'r' },
      ],
    });
    expect(normalizeScope(undefined, { in_scope: ['f'], out_of_scope: ['z'] })).toEqual({
      in_scope: ['f'],
      out_of_scope: [{ item: 'z', reason: '不在本次测试范围' }],
    });
    expect(normalizeScope('bad', undefined)).toEqual({ in_scope: [], out_of_scope: [] });
    expect(executionModeAllowsWrite(bundleWith({ execution_mode: 'readonly' }))).toBe(false);
    expect(executionModeAllowsWrite(bundleWith({ execution_mode: 'readonly_then_write' }))).toBe(true);
    expect(executionModeAllowsWrite(bundleWith({ execution_mode: 'full' }))).toBe(true);
  });

  it('覆盖率计算与覆盖映射合并', () => {
    const criteria = [{ id: 'AC-1' }, { id: 'AC-2' }];
    const coverage = computeAcceptanceCoverage(
      [{ acceptance_criterion_ids: ['AC-1'] }, { acceptance_criterion_ids: ['AC-1'] }],
      criteria,
    );
    expect(coverage).toEqual({ total: 2, covered: ['AC-1'], uncovered: ['AC-2'], coverage: 0.5 });
    expect(computeAcceptanceCoverage([], []).coverage).toBe(1);

    const merged = mergeCoverageMaps([
      [{ test_point_id: 'tp-1', case_ids: ['tc-1'] }],
      [
        { test_point_id: 'tp-1', case_ids: ['tc-1', 'tc-2'] },
        { test_point_id: '', case_ids: ['x'] },
        { test_point_id: 'tp-2', case_ids: ['tc-3'] },
      ],
    ]);
    expect(merged).toEqual([
      { test_point_id: 'tp-1', case_ids: ['tc-1', 'tc-2'] },
      { test_point_id: 'tp-2', case_ids: ['tc-3'] },
    ]);

    const derived = deriveCoverageMap(
      [
        { id: 'tc-1', test_point_ids: ['tp-1'] },
        { id: 'tc-2', test_point_ids: ['tp-2'] },
      ],
      [{ test_point_id: 'tp-1', case_ids: ['tc-1'] }],
    );
    expect(derived).toEqual([
      { test_point_id: 'tp-1', case_ids: ['tc-1'] },
      { test_point_id: 'tp-2', case_ids: ['tc-2'] },
    ]);

    const plan = { test_points: [{ test_point_id: 'tp-1' }, { test_point_id: 'tp-2' }] } as unknown as TestPlan;
    const pointCoverage = computeTestPointCoverage(plan, [
      { id: 'tc-1', test_point_ids: ['tp-1'] },
    ]);
    expect(pointCoverage.uncovered).toEqual(['tp-2']);
    expect(pointCoverage.coverage).toBe(0.5);
    expect(uncoveredTestPoints(plan, [{ id: 'tc-1', test_point_ids: ['tp-1'] }])).toEqual(['tp-2']);
    expect(computeTestPointCoverage({ test_points: [] }, []).coverage).toBe(1);

    const withExcluded = {
      test_points: [
        { test_point_id: 'tp-1' },
        { test_point_id: 'tp-excluded', out_of_scope_reason: '本轮不做' },
      ],
    } as unknown as TestPlan;
    const excludedCoverage = computeTestPointCoverage(withExcluded, [
      { id: 'tc-1', test_point_ids: ['tp-1'] },
    ]);
    expect(excludedCoverage.uncovered).toEqual([]);
    expect(excludedCoverage.coverage).toBe(1);
    expect(uncoveredTestPoints(withExcluded, [{ id: 'tc-1', test_point_ids: ['tp-1'] }])).toEqual([]);
  });

  it('能力表以注册表为事实源且不虚报未登记能力', () => {
    const table = buildCapabilityTable(bundleWith({ execution_mode: 'readonly' }));
    expect(table.names).toContain('cell_series_read');
    expect(table.entries.find((item) => item.capability === 'cell_series_read')?.available).toBe(true);
    expect(capabilityAvailability('cell_series_read')).toBe(true);
    expect(capabilityAvailability('api_data_assert')).toBe(false);
    expect(capabilityAvailability('not-registered')).toBeUndefined();

    const bundle = loadExampleBundle();
    bundle.execution = { ...bundle.execution, capabilities_available: ['cell_series_read', 'custom.cap'] };
    const custom = buildCapabilityTable(bundle);
    expect(custom.entries.find((item) => item.capability === 'custom.cap')).toEqual({
      capability: 'custom.cap',
      available: false,
      summary: '未登记能力，当前版本不可用',
    });
  });
});

describe('planBuilder normalizeTestPlan', () => {
  function ctx(overrides: Partial<RunPlanInput> = {}) {
    const bundle = bundleWith();
    const model = loadExampleModel();
    return {
      bundle,
      model,
      taskId: 'task-1',
      config: defaultConfigV1(),
      now: NOW,
      ...overrides,
    };
  }

  it('最小计划补齐标识、阶段、覆盖目标、能力计划、预算与门禁', () => {
    const raw = {
      test_points: [
        {
          test_point_id: 'tp-1',
          title: '登录',
          description: '登录成功',
          kind: 'functional',
          method: 'equivalence_class',
          priority: 'P0',
          risk_score: 10,
          acceptance_criterion_ids: ['AC-1'],
          oracle: { expected_summary: '可见', evidence_types: ['dom'], source_refs: ['src-req-1'] },
          preconditions: [],
          needs_write: false,
          capability_requirements: ['cell_series_read'],
        },
        {
          test_point_id: 'tp-2',
          title: '写操作',
          description: '写',
          kind: 'functional',
          method: 'scenario',
          priority: 'P1',
          risk_score: 9,
          acceptance_criterion_ids: ['AC-2'],
          oracle: { expected_summary: '写生效', evidence_types: ['dom'], source_refs: ['src-req-1'] },
          preconditions: [],
          needs_write: true,
          capability_requirements: ['cell_series_read'],
        },
      ],
      coverage_targets: 'bad',
      strategy: {
        phases: [
          { phase: 'readonly', test_point_ids: ['tp-1', 'missing'] },
          { phase: 'bad-phase', test_point_ids: ['tp-2'] },
          'bad',
        ],
      },
      capability_plan: {
        required: [
          { capability: 'api_data_assert', available: true, fallback: 'skip', test_point_ids: ['tp-1'] },
          { capability: '', available: true },
          'bad',
        ],
      },
      budgets: {
        brain_calls: 999,
        tokens: 9999999,
        cost_usd: 99,
        seconds: 99999,
        pages: 999,
        writes: 999,
        cases: 999,
        retries_per_step: 9,
      },
      gates: 'bad',
      data_plan: { datasets: 'bad', accounts: [{ role: 'user', credential_ref: 'env:U', source: 'x' }] },
      questions: [
        { question_id: 'q-1', topic: 't', question: 'q', options: [], blocking: false, ask_at: 'task' },
      ],
      unknowns: [{ unknown_id: 'unk-1' }, 'bad'],
      sources: 'bad',
    };
    const plan = normalizeTestPlan(raw, {
      ...ctx(),
      topQuestions: [
        { question_id: 'q-1', topic: 't', question: 'q', options: [], blocking: false, ask_at: 'task' },
        { question_id: 'q-2', topic: 't', question: 'q2', options: [], blocking: true, ask_at: 'task' },
      ],
    });
    expect(plan.schema).toBe('aitest/test-plan@1');
    expect(plan.plan_id).toMatch(/^plan-[0-9a-f]{8}$/);
    expect(plan.task_id).toBe('task-1');
    expect(plan.system_model_id).toBe(plan.system_model_id);
    expect(plan.model_hash).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(plan.created_at).toBe(NOW.toISOString());
    expect(plan.objective).toBe(ctx().bundle.task.goal);
    expect(plan.strategy.autonomy_level).toBe('L1');
    expect(plan.strategy.high_risk_threshold).toBe(12);
    expect(plan.strategy.phases).toEqual([
      { phase: 'readonly', test_point_ids: ['tp-1'] },
      { phase: 'write_sandbox', test_point_ids: ['tp-2'] },
    ]);
    expect(plan.coverage_targets.map((item) => item.target_ref)).toEqual(['AC-1', 'AC-2']);
    expect(plan.capability_plan).toEqual({
      required: [
        {
          capability: 'api_data_assert',
          available: false,
          fallback: 'skip',
          test_point_ids: ['tp-1'],
        },
        {
          capability: 'cell_series_read',
          available: true,
          fallback: 'blocked',
          test_point_ids: ['tp-1', 'tp-2'],
        },
      ],
    });
    expect(plan.budgets).toMatchObject({
      brain_calls: 12,
      tokens: 200000,
      cost_usd: 5,
      seconds: 3600,
      pages: 50,
      writes: 10,
      cases: 50,
      retries_per_step: 1,
    });
    expect(plan.gates).toMatchObject({
      require_human_confirmation: true,
      require_write_authorization: true,
    });
    expect(plan.data_plan.datasets).toEqual([]);
    expect(plan.questions.map((item) => item.question_id)).toEqual(['q-1', 'q-2']);
    expect(plan.unknowns).toHaveLength(1);
    expect(plan.sources.map((item) => item.ref_id)).toEqual(
      expect.arrayContaining(['src-req-1', 'src-page-login']),
    );
    expect(validateTestPlan(plan, {
      taskId: 'task-1',
      bundle: ctx().bundle,
      model: ctx().model,
      config: defaultConfigV1(),
    }).errors.filter((error) => error.code === 'plan_write_out_of_phase')).toHaveLength(2);
  });

  it('被排除测试点不进入执行阶段，也不计入验收标准覆盖', () => {
    const raw = basePlanRaw({
      test_points: [
        ...(basePlanRaw().test_points as unknown[]),
        {
          test_point_id: 'tp-excluded',
          title: '被排除',
          description: '不在本次执行范围',
          kind: 'exploratory',
          method: 'scenario',
          priority: 'P2',
          risk_score: 5,
          acceptance_criterion_ids: ['AC-2'],
          oracle: { expected_summary: '排除', evidence_types: ['dom'], source_refs: ['src-req-1'] },
          preconditions: [],
          needs_write: true,
          capability_requirements: [],
          out_of_scope_reason: '本轮不做评论流程',
        },
      ],
      strategy: {
        risk_formula: RISK_FORMULA,
        scale: '1-5',
        high_risk_threshold: 12,
        autonomy_level: 'L1',
        phases: [],
      },
    });
    const plan = normalizeTestPlan(raw, ctx());
    expect(plan.strategy.phases).toEqual([{ phase: 'readonly', test_point_ids: ['tp-1'] }]);
    expect(plan.test_points.map((point) => point.test_point_id)).toEqual(['tp-1', 'tp-excluded']);

    const validation = validateTestPlan(plan, {
      taskId: 'task-1',
      bundle: ctx().bundle,
      model: ctx().model,
      config: defaultConfigV1(),
    });
    expect(validation.errors.some((error) => error.code === 'plan_uncovered_acceptance_criterion')).toBe(true);
    expect(validation.errors.some((error) => error.code === 'plan_write_out_of_phase')).toBe(false);
    expect(validation.errors.some((error) => error.code === 'plan_incomplete' && error.message.includes('tp-excluded'))).toBe(false);

    const inPhase = structuredClone(plan);
    inPhase.strategy.phases[0]!.test_point_ids.push('tp-excluded');
    expect(
      validateTestPlan(inPhase, {
        taskId: 'task-1',
        bundle: ctx().bundle,
        model: ctx().model,
        config: defaultConfigV1(),
      }).errors.some((error) => error.code === 'plan_invalid_ref'),
    ).toBe(true);
  });

  it('保留 Brain 给出的合法 plan_id/预算/门禁/来源/问题，且输出 schema 可校验', () => {
    const raw = basePlanRaw({
      plan_id: 'plan-keep',
      task_id: 'ignored',
      version: 2,
      created_at: '2026-12-24T00:00:00.000Z',
      objective: '自定义',
      strategy: {
        risk_formula: 'custom',
        scale: '1-5',
        high_risk_threshold: 99,
        autonomy_level: 'L3',
        phases: [
          { phase: 'readonly', test_point_ids: ['tp-1'] },
          { phase: 'readonly', test_point_ids: ['tp-1'] },
        ],
      },
      questions: [{ question_id: 'q-plan', topic: 't', question: 'q', options: [], blocking: false, ask_at: 'task' }],
      budgets: { brain_calls: 1, tokens: 100, cost_usd: 0.5, seconds: 10, pages: 1, writes: 0, cases: 1, retries_per_step: 0 },
      gates: {
        require_human_confirmation: false,
        require_write_authorization: false,
        evidence_policy: {
          expected_source_coverage: 2,
          expected_coverage: -1,
          evidence_completeness: 0.9,
          allow_manual_evidence: true,
        },
      },
    });
    const plan = normalizeTestPlan(raw, ctx());
    expect(plan.plan_id).toBe('plan-keep');
    expect(plan.version).toBe(2);
    expect(plan.created_at).toBe('2026-12-24T00:00:00.000Z');
    expect(plan.objective).toBe('自定义');
    expect(plan.strategy.risk_formula).toBe('custom');
    expect(plan.strategy.high_risk_threshold).toBe(25);
    expect(plan.strategy.phases).toEqual([{ phase: 'readonly', test_point_ids: ['tp-1'] }]);
    expect(plan.budgets).toMatchObject({ brain_calls: 1, tokens: 100, retries_per_step: 0 });
    expect(plan.gates.evidence_policy).toEqual({
      expected_source_coverage: 1,
      expected_coverage: 0,
      evidence_completeness: 0.9,
      allow_manual_evidence: true,
    });
    expect(plan.sources.some((item) => item.ref_id === 'src-1')).toBe(true);
    expect(plan.sources.some((item) => item.ref_id === 'src-req-1')).toBe(true);
    expect(plan.questions).toEqual(
      expect.arrayContaining([expect.objectContaining({ question_id: 'q-plan' })]),
    );

    const schema = buildPlanOutputSchema();
    expect(schema.schema_id).toBe('aitest/brain-response@1#plan');
    expect(schema.json_schema.$defs).toHaveProperty('gap');
  });
});

describe('planValidator validateTestPlan', () => {
  function context() {
    return {
      taskId: 'task-1',
      bundle: bundleWith(),
      model: loadExampleModel(),
    };
  }

  it('合法计划通过（含示例计划）', () => {
    const plan = normalizeTestPlan(basePlanRaw(), {
      ...context(),
      taskId: 'task-1',
      bundle: context().bundle,
      model: context().model,
      config: defaultConfigV1(),
      now: NOW,
    });
    plan.test_points[0]!.page_ids = ['pg-login-a1b2c3d4'];
    plan.test_points[0]!.field_ids = ['fld-login-username'];
    plan.test_points[0]!.rule_ids = ['rule-login-required'];
    plan.test_points[0]!.permission_ids = ['perm-read-articles'];
    plan.test_points[0]!.interface_ids = ['if-login'];
    plan.capability_plan = {
      required: [
        { capability: 'cell_series_read', available: true, fallback: 'blocked', test_point_ids: ['tp-1'] },
      ],
    };
    plan.test_points[0]!.capability_requirements = ['cell_series_read'];
    plan.scope.out_of_scope = [{ item: 'AC-2', reason: '范围外' }];
    expect(validateTestPlan(plan, { ...context(), config: defaultConfigV1() })).toEqual({
      valid: true,
      errors: [],
    });

    const example = loadExamplePlan();
    const result = validateTestPlan(example, {
      acceptanceCriteria: ['AC-1', 'AC-2'],
      config: defaultConfigV1(),
    });
    expect(result.errors.some((error) => error.code === 'plan_uncovered_acceptance_criterion')).toBe(false);
  });

  it('拦截标识、引用、覆盖、写阶段、能力、预算与 schema 问题', () => {
    const base = () => {
      const plan = normalizeTestPlan(basePlanRaw(), {
        ...context(),
        taskId: 'task-1',
        bundle: context().bundle,
        model: context().model,
        config: defaultConfigV1(),
        now: NOW,
      });
      plan.scope.out_of_scope = [{ item: 'AC-2', reason: '范围外' }];
      return plan;
    };
    const codes = (plan: TestPlan, overrides: Record<string, unknown> = {}) =>
      validateTestPlan(plan, { ...context(), config: defaultConfigV1(), ...overrides }).errors.map(
        (error) => error.code,
      );

    const badId = { ...base(), plan_id: 'bad-id' } as TestPlan;
    expect(codes(badId)).toContain('plan_incomplete');

    expect(codes(base(), { taskId: 'task-other' })).toContain('plan_incomplete');

    const model = loadExampleModel();
    const badModel = { ...base(), system_model_id: 'model-other', model_hash: 'sha256:bad' };
    expect(codes(badModel)).toEqual(expect.arrayContaining(['plan_invalid_ref']));

    const dup = structuredClone(base());
    dup.test_points.push(structuredClone(dup.test_points[0]!));
    expect(codes(dup)).toContain('plan_incomplete');

    const badScore = structuredClone(base());
    badScore.test_points[0]!.risk_score = 30;
    expect(codes(badScore)).toContain('plan_incomplete');

    const unknownAc = structuredClone(base());
    unknownAc.test_points[0]!.acceptance_criterion_ids = ['AC-UNKNOWN'];
    expect(codes(unknownAc)).toContain('plan_invalid_ref');

    const uncovered = structuredClone(base());
    uncovered.scope.out_of_scope = [];
    uncovered.test_points[0]!.acceptance_criterion_ids = ['AC-1'];
    expect(
      validateTestPlan(uncovered, {
        bundle: context().bundle,
        acceptanceCriteria: ['AC-1', 'AC-2'],
        model,
      }).errors.map((error) => error.code),
    ).toContain('plan_uncovered_acceptance_criterion');

    const excused = structuredClone(base());
    excused.scope.out_of_scope = [{ item: 'AC-2 不适用', reason: '范围外' }];
    expect(
      validateTestPlan(excused, {
        bundle: context().bundle,
        acceptanceCriteria: ['AC-1', 'AC-2'],
        model,
      }).errors.some((error) => error.code === 'plan_uncovered_acceptance_criterion'),
    ).toBe(false);

    const boundary = structuredClone(base());
    boundary.scope.out_of_scope = [
      { item: 'AC-1', reason: '理由提到 AC-10 仍待覆盖' },
    ];
    boundary.test_points[0]!.acceptance_criterion_ids = ['AC-1'];
    const boundaryErrors = validateTestPlan(boundary, {
      bundle: context().bundle,
      acceptanceCriteria: ['AC-1', 'AC-10'],
      model,
    }).errors;
    expect(
      boundaryErrors.some(
        (error) =>
          error.code === 'plan_uncovered_acceptance_criterion' &&
          error.message.includes('AC-10'),
      ),
    ).toBe(true);
    expect(
      boundaryErrors.some((error) => error.message.includes('未覆盖验收标准：AC-1')),
    ).toBe(false);

    const noOracle = structuredClone(base());
    noOracle.test_points[0]!.oracle.source_refs = [];
    expect(codes(noOracle)).toContain('plan_missing_oracle');

    const badOracleRef = structuredClone(base());
    badOracleRef.test_points[0]!.oracle.source_refs = ['src-missing'];
    expect(codes(badOracleRef)).toContain('plan_invalid_ref');

    const fabricatedSource = structuredClone(base());
    fabricatedSource.sources.push({ ref_id: 'src-fabricated', kind: 'doc', locator: 'x' });
    fabricatedSource.test_points[0]!.oracle.source_refs = ['src-fabricated'];
    expect(codes(fabricatedSource)).toContain('plan_invalid_ref');

    const badEntity = structuredClone(base());
    badEntity.test_points[0]!.page_ids = ['pg-missing'];
    badEntity.test_points[0]!.field_ids = ['fld-missing'];
    badEntity.test_points[0]!.rule_ids = ['rule-missing'];
    badEntity.test_points[0]!.permission_ids = ['perm-missing'];
    badEntity.test_points[0]!.interface_ids = ['if-missing'];
    expect(codes(badEntity).filter((code) => code === 'plan_invalid_ref')).toHaveLength(5);

    const writeOut = structuredClone(base());
    writeOut.test_points[0]!.needs_write = true;
    expect(codes(writeOut)).toContain('plan_write_out_of_phase');

    const readonlyBundle = bundleWith({ execution_mode: 'readonly' });
    const readonlyWrite = structuredClone(base());
    readonlyWrite.test_points[0]!.needs_write = true;
    readonlyWrite.strategy.phases = [{ phase: 'write_sandbox', test_point_ids: ['tp-1'] }];
    expect(
      validateTestPlan(readonlyWrite, {
        bundle: readonlyBundle,
        model,
        config: defaultConfigV1(),
        taskId: 'task-1',
      }).errors.filter((error) => error.code === 'plan_write_out_of_phase').length,
    ).toBeGreaterThanOrEqual(2);

    const noPhase = structuredClone(base());
    noPhase.strategy.phases = [];
    expect(codes(noPhase)).toContain('plan_incomplete');

    const phaseUnknown = structuredClone(base());
    phaseUnknown.strategy.phases = [{ phase: 'readonly', test_point_ids: ['tp-1', 'tp-missing'] }];
    expect(codes(phaseUnknown)).toContain('plan_invalid_ref');

    const badCapPlan = structuredClone(base());
    badCapPlan.capability_plan = {
      required: [
        { capability: 'api_data_assert', available: true, fallback: 'blocked', test_point_ids: ['tp-missing'] },
        'bad',
        { capability: '' },
        { capability: 'unknown-cap', available: false, fallback: 'manual', test_point_ids: [] },
      ],
    };
    expect(
      validateTestPlan(badCapPlan, {
        ...context(),
        config: defaultConfigV1(),
        capabilityTable: ['cell_series_read'],
      }).errors.map((error) => error.code),
    ).toEqual(expect.arrayContaining(['plan_incomplete', 'plan_invalid_ref']));

    const badCapReq = structuredClone(base());
    badCapReq.test_points[0]!.capability_requirements = ['unknown-cap'];
    expect(
      validateTestPlan(badCapReq, {
        ...context(),
        config: defaultConfigV1(),
        capabilityTable: ['cell_series_read'],
      }).errors.map((error) => error.code),
    ).toContain('plan_invalid_ref');

    const badTargets = structuredClone(base());
    badTargets.coverage_targets = [
      { target_id: 'c1', dimension: 'acceptance_criterion', target_ref: 'AC-MISSING', target: 1, rationale: 'x' },
    ];
    expect(codes(badTargets)).toEqual(
      expect.arrayContaining(['plan_invalid_ref', 'plan_incomplete']),
    );

    const lowTarget = structuredClone(base());
    lowTarget.coverage_targets[0]!.target = 0.1;
    expect(codes(lowTarget)).toContain('plan_incomplete');

    const defaultCapUnknown = structuredClone(base());
    defaultCapUnknown.test_points[0]!.capability_requirements = ['totally-unknown-cap'];
    expect(
      validateTestPlan(defaultCapUnknown, { ...context(), config: defaultConfigV1() }).errors.map(
        (error) => error.code,
      ),
    ).toContain('plan_invalid_ref');

    const overBudget = structuredClone(base());
    (overBudget.budgets as Record<string, unknown>).cases = 999;
    expect(codes(overBudget)).toContain('plan_incomplete');

    const invalidSchema = { plan_id: 1 } as unknown as TestPlan;
    expect(validateTestPlan(invalidSchema).errors[0]?.code).toBe('plan_incomplete');
  });
});

describe('runPlan', () => {
  function input(adapter: BrainAdapter, overrides: Partial<RunPlanInput> = {}): RunPlanInput {
    return {
      bundle: bundleWith(),
      model: loadExampleModel(),
      adapter,
      config: defaultConfigV1(),
      taskId: 'task-1',
      now: NOW,
      ...overrides,
    };
  }

  it('MockBrain 计划通过规范化与校验', async () => {
    const adapter = new MockBrainAdapter();
    const result = await runPlan(input(adapter, { options: { sleep: async () => {} } }));
    expect(result.attempts).toBe(1);
    expect(result.plan.schema).toBe('aitest/test-plan@1');
    expect(result.plan.test_points.length).toBe(2);
    expect(result.plan.strategy.phases).toEqual([
      { phase: 'readonly', test_point_ids: result.plan.test_points.map((point) => point.test_point_id) },
    ]);
    expect(result.questions).toEqual([]);
    expect(result.gaps).toEqual([]);
  });

  it('首次语义校验失败后重试成功', async () => {
    const valid = new MockBrainAdapter();
    const requests: BrainRequest[] = [];
    let calls = 0;
    const adapter = new MockBrainAdapter({
      sleep: async () => {},
      handler: async (request) => {
        calls += 1;
        requests.push(request);
        if (calls === 1) {
          const response = await valid.invokeSingleAttempt(request);
          const output = response.output as { test_plan: Record<string, unknown> };
          output.test_plan.test_points = [];
          output.test_plan.coverage_targets = [];
          return { response };
        }
        return { response: await valid.invokeSingleAttempt(request) };
      },
    });
    const result = await runPlan(input(adapter, { options: { sleep: async () => {} } }));
    expect(result.attempts).toBe(2);
    expect(requests[1]?.metadata.validation_errors?.length).toBeGreaterThan(0);
    expect(requests[1]?.metadata.retry_of).toBe(requests[0]?.request_id);
  });

  it('重试耗尽后以 brain_invalid_after_retries 阻塞', async () => {
    const valid = new MockBrainAdapter();
    const adapter = new MockBrainAdapter({
      handler: async (request) => {
        const response = await valid.invokeSingleAttempt(request);
        (response.output as { test_plan: { test_points: unknown[] } }).test_plan.test_points = [];
        return { response };
      },
    });
    const error = await runPlan(input(adapter, { options: { sleep: async () => {}, maxAttempts: 2 } })).catch(
      (err) => err,
    );
    expect(error).toBeInstanceOf(V1Error);
    expect((error as V1Error).code).toBe('BLOCKED');
    expect((error as V1Error).reasonCode).toBe('brain_invalid_after_retries');
    expect(((error as V1Error).details?.validation_errors as unknown[]).length).toBeGreaterThan(0);
  });

  it('输出缺少 test_plan 时重试并最终阻塞', async () => {
    let calls = 0;
    const stub: BrainAdapter = {
      backend: 'mock',
      describe: () => ({
        backend: 'mock',
        model: null,
        agent_id: null,
        prompt_version: 'brain.v1',
        contract_version: 'contract-v1',
      }),
      invoke: async () => {
        throw new Error('unused');
      },
      invokeSingleAttempt: async (request) => {
        calls += 1;
        return {
          schema: 'aitest/brain-response@1',
          request_id: request.request_id,
          task: 'plan',
          status: 'partial',
          output: { questions: [], gaps: [] },
          warnings: [],
          echo: {
            schema_id: request.output.schema_id,
            context_hash: request.metadata.context_hash,
          },
        } as unknown as BrainResponse;
      },
    };
    const error = await runPlan(input(stub, { options: { sleep: async () => {}, maxAttempts: 2 } })).catch(
      (err) => err,
    );
    expect(error).toBeInstanceOf(V1Error);
    expect((error as V1Error).code).toBe('BLOCKED');
    expect((error as V1Error).reasonCode).toBe('brain_invalid_after_retries');
    expect(calls).toBe(2);
  });

  it('非重试错误直接抛出；可重试网络错误按退避重试', async () => {
    const valid = new MockBrainAdapter();
    const authError = new MockBrainAdapter({
      handler: () => ({
        error: { code: 'BRAIN_AUTH_FAILED', reason_code: 'token_rejected', retryable: false },
      }),
    });
    await expect(runPlan(input(authError))).rejects.toMatchObject({ code: 'BRAIN_AUTH_FAILED' });

    let flakyCalls = 0;
    const flaky = new MockBrainAdapter({
      sleep: async () => {},
      handler: async (request) => {
        flakyCalls += 1;
        if (flakyCalls === 1) {
          return {
            error: {
              code: 'BRAIN_TIMEOUT',
              reason_code: 'request_timeout',
              retryable: true,
              retry_after_ms: 1,
            },
          };
        }
        return { response: await valid.invokeSingleAttempt(request) };
      },
    });
    const result = await runPlan(input(flaky, { options: { sleep: async () => {}, retryBaseDelayMs: 1 } }));
    expect(result.attempts).toBe(2);

    const alwaysTimeout = new MockBrainAdapter({
      sleep: async () => {},
      handler: () => ({
        error: {
          code: 'BRAIN_TIMEOUT',
          reason_code: 'request_timeout',
          retryable: true,
          retry_after_ms: 1,
        },
      }),
    });
    await expect(
      runPlan(input(alwaysTimeout, { options: { sleep: async () => {}, maxAttempts: 2 } })),
    ).rejects.toMatchObject({ code: 'BRAIN_TIMEOUT' });
  });
});


describe('planBuilder / planValidator 相位一致性', () => {
  const readPoint = {
    test_point_id: 'tp-read',
    title: '只读回读',
    description: '页面只读回读',
    kind: 'functional',
    method: 'scenario',
    priority: 'P1',
    risk_score: 8,
    acceptance_criterion_ids: ['AC-1'],
    oracle: { expected_summary: '可见', evidence_types: ['dom'], source_refs: ['src-req-1'] },
    preconditions: [],
    needs_write: false,
    capability_requirements: [],
  };
  const writePoint = {
    ...readPoint,
    test_point_id: 'tp-write',
    title: '写闭环',
    description: '创建并清理',
    priority: 'P0',
    risk_score: 15,
    needs_write: true,
  };

  function rawWith(phases: unknown[]): Record<string, unknown> {
    return basePlanRaw({
      test_points: [readPoint, writePoint],
      strategy: {
        risk_formula: RISK_FORMULA,
        scale: '1-5',
        high_risk_threshold: 12,
        autonomy_level: 'L1',
        phases,
      },
    });
  }

  it('写可执行模式：写测试点归入 write_sandbox，只读测试点误入 write_sandbox 移回 readonly', () => {
    const bundle = bundleWith({ execution_mode: 'readonly_then_write' });
    const plan = normalizeTestPlan(
      rawWith([
        { phase: 'readonly', test_point_ids: ['tp-read'] },
        { phase: 'api_data', test_point_ids: ['tp-write'] },
        { phase: 'write_sandbox', test_point_ids: ['tp-read'] },
      ]),
      { bundle, model: loadExampleModel(), taskId: 'task-1', config: defaultConfigV1(), now: NOW },
    );
    expect(plan.strategy.phases).toEqual([
      { phase: 'readonly', test_point_ids: ['tp-read'] },
      { phase: 'write_sandbox', test_point_ids: ['tp-write'] },
    ]);
    const validation = validateTestPlan(plan, {
      taskId: 'task-1',
      bundle,
      model: loadExampleModel(),
      config: defaultConfigV1(),
    });
    expect(validation.errors.some((error) => error.code === 'plan_write_out_of_phase')).toBe(false);
  });

  it('写可执行模式：非写阶段（visual_a11y 等）的 needs_write=true 均归一移入 write_sandbox', () => {
    const bundle = bundleWith({ execution_mode: 'full' });
    const plan = normalizeTestPlan(
      rawWith([{ phase: 'visual_a11y', test_point_ids: ['tp-write'] }]),
      { bundle, model: loadExampleModel(), taskId: 'task-1', config: defaultConfigV1(), now: NOW },
    );
    expect(plan.strategy.phases).toEqual([
      { phase: 'write_sandbox', test_point_ids: ['tp-write'] },
      { phase: 'readonly', test_point_ids: ['tp-read'] },
    ]);
  });

  it('只读模式：needs_write=true 不移动并由 plan_write_out_of_phase 拒绝', () => {
    const bundle = bundleWith({ execution_mode: 'readonly' });
    const plan = normalizeTestPlan(
      rawWith([
        { phase: 'readonly', test_point_ids: ['tp-read', 'tp-write'] },
      ]),
      { bundle, model: loadExampleModel(), taskId: 'task-1', config: defaultConfigV1(), now: NOW },
    );
    expect(plan.strategy.phases).toEqual([
      { phase: 'readonly', test_point_ids: ['tp-read', 'tp-write'] },
    ]);
    const errors = validateTestPlan(plan, {
      taskId: 'task-1',
      bundle,
      model: loadExampleModel(),
      config: defaultConfigV1(),
    }).errors.filter((error) => error.code === 'plan_write_out_of_phase');
    expect(errors.some((error) => error.message.includes('执行模式为只读'))).toBe(true);
  });

  it('planValidator 拒绝 needs_write=false 测试点出现在 write_sandbox', () => {
    const bundle = bundleWith({ execution_mode: 'readonly_then_write' });
    const plan = normalizeTestPlan(
      rawWith([{ phase: 'readonly', test_point_ids: ['tp-read', 'tp-write'] }]),
      { bundle, model: loadExampleModel(), taskId: 'task-1', config: defaultConfigV1(), now: NOW },
    );
    plan.strategy.phases = [{ phase: 'write_sandbox', test_point_ids: ['tp-read', 'tp-write'] }];
    const errors = validateTestPlan(plan, {
      taskId: 'task-1',
      bundle,
      model: loadExampleModel(),
      config: defaultConfigV1(),
    }).errors.filter((error) => error.code === 'plan_write_out_of_phase');
    expect(errors.some((error) => error.message.includes('只读测试点只能出现在非写阶段'))).toBe(true);
  });
});
