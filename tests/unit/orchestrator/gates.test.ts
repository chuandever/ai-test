import fs from 'node:fs';
import path from 'node:path';

import YAML from 'yaml';
import { describe, expect, it } from 'vitest';

import { defaultConfigV1 } from '../../../src/contracts/config.js';
import { V1Error } from '../../../src/contracts/errors.js';
import type {
  InputBundle,
  SystemModel,
  TestCaseV1,
  TestPlan,
  Verdict,
} from '../../../src/contracts/types.js';
import {
  GATE_DEFS,
  evaluateCaseStaticGate,
  evaluateModelGate,
  evaluatePlanGate,
  evaluateVerdictGate,
  gateFailureError,
  summarizeGateErrors,
  validateInputReady,
} from '../../../src/orchestrator/gates.js';
import { cleanup, tempDir } from '../../helpers.js';

function readExample<T>(name: string): T {
  const text = fs.readFileSync(path.join(process.cwd(), 'examples', name), 'utf8');
  if (name.endsWith('.json')) {
    return JSON.parse(text) as T;
  }
  return YAML.parse(text) as T;
}

const EXAMPLE_PLAN = readExample<TestPlan>('test-plan.example.yaml');
const EXAMPLE_CASE = readExample<TestCaseV1>('test-case.example.yaml');
const EXAMPLE_MODEL = readExample<SystemModel>('system-model.example.json');
const EXAMPLE_VERDICT = readExample<Verdict>('verdict.example.json');

function bundle(overrides: Partial<InputBundle> = {}, taskOverrides: Record<string, unknown> = {}): InputBundle {
  const baseTask: InputBundle['task'] = {
    goal: '验证登录',
    scope: { in_scope: ['登录'], out_of_scope: [] },
    acceptance_criteria: [{ id: 'AC-1', text: '登录成功' }],
    autonomy_level: 'L1',
    delivery: { formats: ['json'], language: 'zh-CN', include_evidence: true },
  };
  const base: InputBundle = {
    schema: 'aitest/input-bundle@1',
    bundle_id: 'bundle-1a2b3c4d',
    created_at: '2026-12-25T05:00:00.000Z',
    project: { language: 'zh-CN' },
    task: baseTask,
    target: {
      environments: [
        {
          id: 'local',
          base_url: 'http://127.0.0.1:4173',
          allowed_hosts: ['127.0.0.1'],
          auth: { enabled: false },
        },
      ],
    },
    materials: [],
    execution: { write_policy: { status: 'denied' }, capabilities_available: [] },
    gaps: [],
    assumptions: [],
    provenance: { built_by: 'aitest', tool_version: '1.0.0', source_hashes: [] },
  };
  return {
    ...base,
    ...overrides,
    task: {
      ...baseTask,
      ...(overrides.task ?? {}),
      ...taskOverrides,
    } as InputBundle['task'],
  };
}

function expectInputError(fn: () => unknown, reasonCode: string): V1Error {
  try {
    fn();
    throw new Error('expected V1Error');
  } catch (error) {
    expect(error).toBeInstanceOf(V1Error);
    const v1 = error as V1Error;
    expect(v1.code).toBe('CONFIG_MISSING_INPUT');
    expect(v1.reasonCode).toBe(reasonCode);
    return v1;
  }
}

describe('orchestrator/gates G1 InputReady', () => {
  it('合法输入通过；缺失目标/目标/自主级别/凭据分别报错', () => {
    const validEnv = { DEMO_USER: 'demo' };
    expect(() => validateInputReady(bundle(), { env: validEnv })).not.toThrow();

    expectInputError(
      () => validateInputReady(bundle({}, { goal: '   ' })),
      'input_missing_goal',
    );
    expectInputError(
      () =>
        validateInputReady(
          bundle({ target: { environments: [] } }),
        ),
      'input_missing_target',
    );
    expectInputError(
      () =>
        validateInputReady(
          bundle({
            target: {
              environments: [
                { id: 'local', base_url: 'not-a-url', allowed_hosts: [] },
              ],
            },
          }),
        ),
      'input_missing_target',
    );
    try {
      validateInputReady(bundle({}, { autonomy_level: 'L9' }));
      throw new Error('expected autonomy failure');
    } catch (error) {
      expect(error).toBeInstanceOf(V1Error);
      expect((error as V1Error).code).toBe('CONFIG');
      expect((error as V1Error).reasonCode).toBe('validation_failed');
    }

    expectInputError(
      () =>
        validateInputReady(
          bundle({
            target: {
              environments: [
                {
                  id: 'local',
                  base_url: 'http://127.0.0.1:4173',
                  allowed_hosts: [],
                  auth: {
                    enabled: true,
                    credential_refs: { username: 'plain-user', password: 'env:DEMO_PASSWORD' },
                  },
                },
              ],
            },
          }),
          { env: validEnv },
        ),
      'credentials_missing',
    );
    expectInputError(
      () =>
        validateInputReady(
          bundle({
            target: {
              environments: [
                {
                  id: 'local',
                  base_url: 'http://127.0.0.1:4173',
                  allowed_hosts: [],
                  auth: {
                    enabled: true,
                    credential_refs: { username: 'env:DEMO_USER', password: 'env:DEMO_PASSWORD' },
                  },
                },
              ],
            },
          }),
          { env: validEnv },
        ),
      'credentials_missing',
    );
    expect(() =>
      validateInputReady(
        bundle({
          target: {
            environments: [
              {
                id: 'local',
                base_url: 'http://127.0.0.1:4173',
                allowed_hosts: [],
                auth: {
                  enabled: true,
                  credential_refs: { username: 'env:DEMO_USER', password: 'env:DEMO_PASSWORD' },
                },
              },
            ],
          },
        }),
        { env: { DEMO_USER: 'u', DEMO_PASSWORD: 'p' } },
      ),
    ).not.toThrow();

    const dir = tempDir('aitest-gates-');
    try {
      const secretFile = path.join(dir, 'secret.txt');
      fs.writeFileSync(secretFile, JSON.stringify({ k: 'value' }), 'utf8');
      expect(() =>
        validateInputReady(
          bundle({
            target: {
              environments: [
                {
                  id: 'local',
                  base_url: 'http://127.0.0.1:4173',
                  allowed_hosts: [],
                  auth: {
                    enabled: true,
                    credential_refs: { username: `file:${secretFile}#k`, password: `file:${secretFile}#k` },
                  },
                },
              ],
            },
          }),
          { env: {}, baseDir: dir },
        ),
      ).not.toThrow();
    } finally {
      cleanup(dir);
    }
  });
});

describe('orchestrator/gates G2 ModelGate', () => {
  it('复用模型校验并映射错误', () => {
    const model = structuredClone(EXAMPLE_MODEL);
    const loginPage = model.pages.find((page) => page.page_id === 'pg-login-a1b2c3d4')!;
    loginPage.nav_node_ids = ['nav-login'];
    const articlesPage = model.pages.find((page) => page.page_id === 'pg-articles-a1b2c3d4')!;
    articlesPage.rule_ids = [...articlesPage.rule_ids, 'rule-login-required'];
    const passed = evaluateModelGate(model);
    expect(passed.errors).toEqual([]);
    expect(passed.passed).toBe(true);

    const invalid = evaluateModelGate({ ...model, roles: [], rules: [] });
    expect(invalid.passed).toBe(false);
    expect(invalid.errors.some((error) => error.code === 'model_missing_required_section')).toBe(true);
  });
});

describe('orchestrator/gates G3 PlanGate', () => {
  it('示例计划通过；未覆盖验收标准、缺 oracle、越界风险分、写阶段与预算异常被拦截', () => {
    const config = defaultConfigV1();
    const valid = evaluatePlanGate(EXAMPLE_PLAN, {
      acceptanceCriteria: ['AC-1', 'AC-2'],
      config,
    });
    expect(valid.passed).toBe(true);

    const uncovered = evaluatePlanGate(EXAMPLE_PLAN, {
      acceptanceCriteria: ['AC-1', 'AC-MISSING'],
    });
    expect(uncovered.errors.some((e) => e.code === 'plan_uncovered_acceptance_criterion')).toBe(true);

    const excused = evaluatePlanGate(
      {
        ...EXAMPLE_PLAN,
        scope: {
          in_scope: EXAMPLE_PLAN.scope.in_scope,
          out_of_scope: [{ item: 'AC-MISSING 不适用', reason: '已说明' }],
        },
      },
      { acceptanceCriteria: ['AC-MISSING'] },
    );
    expect(excused.passed).toBe(true);

    const noOracle = structuredClone(EXAMPLE_PLAN);
    noOracle.test_points[0]!.oracle.source_refs = [];
    expect(evaluatePlanGate(noOracle).errors.some((e) => e.code === 'plan_missing_oracle')).toBe(true);

    const badScore = structuredClone(EXAMPLE_PLAN);
    badScore.test_points[0]!.risk_score = 30;
    expect(evaluatePlanGate(badScore).errors.some((e) => e.code === 'plan_incomplete')).toBe(true);

    const writeOutOfPhase = structuredClone(EXAMPLE_PLAN);
    writeOutOfPhase.test_points[0]!.needs_write = true;
    expect(
      evaluatePlanGate(writeOutOfPhase).errors.some((e) => e.code === 'plan_write_out_of_phase'),
    ).toBe(true);

    const unknownCapability = structuredClone(EXAMPLE_PLAN);
    unknownCapability.test_points[0]!.capability_requirements = ['cap-unknown'];
    expect(
      evaluatePlanGate(unknownCapability, { capabilityTable: ['cap-known'] }).errors.some(
        (e) => e.code === 'plan_invalid_ref',
      ),
    ).toBe(true);

    const overBudget = structuredClone(EXAMPLE_PLAN);
    (overBudget.budgets as Record<string, unknown>).cases = 999;
    expect(evaluatePlanGate(overBudget, { config }).errors.some((e) => e.code === 'plan_incomplete')).toBe(true);

    const invalidSchema = evaluatePlanGate({ ...EXAMPLE_PLAN, plan_id: 123 } as unknown as TestPlan);
    expect(invalidSchema.passed).toBe(false);
  });
});

describe('orchestrator/gates G4 CaseStaticGate', () => {
  it('示例用例通过；空集合、重复 ID、未知测试点、非法动作、空断言、预期问题与写限制被拦截', () => {
    const valid = evaluateCaseStaticGate([EXAMPLE_CASE], EXAMPLE_PLAN);
    expect(valid.passed).toBe(true);

    expect(evaluateCaseStaticGate([], EXAMPLE_PLAN).errors[0]?.code).toBe('case_static_invalid');

    const duplicate = structuredClone([EXAMPLE_CASE, EXAMPLE_CASE]);
    expect(evaluateCaseStaticGate(duplicate, EXAMPLE_PLAN).errors.some((e) => e.code === 'case_static_invalid')).toBe(true);

    const unknownPoint = structuredClone(EXAMPLE_CASE);
    unknownPoint.test_point_ids = ['tp-missing'];
    expect(evaluateCaseStaticGate([unknownPoint], EXAMPLE_PLAN).errors.some((e) => e.code === 'case_unknown_test_point')).toBe(true);

    const noPoints = structuredClone(EXAMPLE_CASE);
    noPoints.test_point_ids = [];
    expect(evaluateCaseStaticGate([noPoints], EXAMPLE_PLAN).errors.some((e) => e.code === 'case_unknown_test_point')).toBe(true);

    const badAction = structuredClone(EXAMPLE_CASE);
    badAction.steps = [{ id: 's1', action: 'hack', covers: ['ei-1'] }];
    expect(evaluateCaseStaticGate([badAction], EXAMPLE_PLAN).errors.some((e) => e.code === 'case_action_unsupported')).toBe(true);

    const badSteps = structuredClone(EXAMPLE_CASE);
    badSteps.steps = [
      { id: '', action: 'expect_visible' },
      { id: 'dup', action: 'expect_visible' },
      { id: 'dup', action: 'goto' },
    ];
    const badStepGate = evaluateCaseStaticGate([badSteps], EXAMPLE_PLAN);
    expect(badStepGate.errors.filter((e) => e.code === 'case_static_invalid').length).toBeGreaterThanOrEqual(2);

    const emptyAssertion = structuredClone(EXAMPLE_CASE);
    emptyAssertion.steps = [{ id: 'open', action: 'goto', path: '/' }];
    expect(evaluateCaseStaticGate([emptyAssertion], EXAMPLE_PLAN).errors.some((e) => e.code === 'case_empty_assertion')).toBe(true);

    const noExpected = structuredClone(EXAMPLE_CASE);
    noExpected.expected_items = [];
    expect(
      evaluateCaseStaticGate([noExpected], EXAMPLE_PLAN).errors.some(
        (e) => e.code === 'case_expected_item_without_source',
      ),
    ).toBe(true);

    const badExpected = structuredClone(EXAMPLE_CASE);
    badExpected.expected_items = [
      {
        id: 'ei-1',
        description: 'x',
        criterion: 'machine',
        source: { kind: 'requirement', ref: '' },
        evidence_type: [],
        step_ids: [],
      },
      {
        id: 'ei-2',
        description: 'y',
        criterion: 'machine',
        source: { kind: 'requirement', ref: 'AC-1' },
        evidence_type: ['manual'],
      },
      {
        id: 'ei-3',
        description: 'z',
        criterion: 'machine',
        source: { kind: 'requirement', ref: 'AC-1' },
        evidence_type: ['dom'],
      },
    ];
    const badExpectedGate = evaluateCaseStaticGate([badExpected], EXAMPLE_PLAN);
    expect(badExpectedGate.errors.some((e) => e.code === 'case_expected_item_without_source')).toBe(true);
    expect(badExpectedGate.errors.some((e) => e.code === 'case_expected_item_uncovered')).toBe(true);
    expect(badExpectedGate.errors.some((e) => e.code === 'case_static_invalid')).toBe(true);

    const writeCase = structuredClone(EXAMPLE_CASE) as unknown as Record<string, unknown>;
    writeCase.id = 'tc-write';
    writeCase.read_only = false;
    writeCase.write = true;
    writeCase.phase = 2;
    const writeGate = evaluateCaseStaticGate([writeCase as unknown as TestCaseV1], EXAMPLE_PLAN);
    expect(writeGate.errors.some((e) => e.code === 'case_write_not_allowed')).toBe(true);
    expect(writeGate.errors.some((e) => e.code === 'case_static_invalid')).toBe(true);

    const planWithWrite = structuredClone(EXAMPLE_PLAN);
    planWithWrite.test_points[0]!.needs_write = true;
    planWithWrite.strategy.phases.push({ phase: 'write_sandbox', test_point_ids: ['tp-auth-guard'] });
    const writeNoCleanup = evaluateCaseStaticGate([writeCase as unknown as TestCaseV1], planWithWrite);
    expect(writeNoCleanup.errors.some((e) => e.code === 'case_write_not_allowed')).toBe(false);
    expect(writeNoCleanup.errors.some((e) => e.code === 'case_static_invalid')).toBe(true);

    (writeCase as Record<string, unknown>).cleanup = {
      steps: [{ id: 'cleanup', action: 'cleanup_data' }],
      always_run: true,
    };
    (writeCase as Record<string, unknown>).requires = ['cap-missing'];
    const withCap = evaluateCaseStaticGate([writeCase as unknown as TestCaseV1], planWithWrite, {
      capabilityTable: ['cap-known'],
    });
    expect(withCap.errors.some((e) => e.code === 'case_capability_unknown')).toBe(true);
    expect(withCap.errors.some((e) => e.code === 'case_write_not_allowed')).toBe(false);

    const invalidSchema = structuredClone(EXAMPLE_CASE) as unknown as Record<string, unknown>;
    invalidSchema.schema = 'aitest/case@2';
    expect(
      evaluateCaseStaticGate([invalidSchema as unknown as TestCaseV1], EXAMPLE_PLAN).errors.some(
        (e) => e.code === 'case_schema_invalid',
      ),
    ).toBe(true);
  });
});

describe('orchestrator/gates G6 VerdictGate', () => {
  it('示例判定通过；统计/门禁/归因/证据不足异常被拦截', () => {
    expect(evaluateVerdictGate([EXAMPLE_VERDICT]).passed).toBe(true);

    const badSummary = structuredClone(EXAMPLE_VERDICT);
    badSummary.summary.total = 99;
    expect(evaluateVerdictGate([badSummary]).errors.some((e) => e.code === 'gate_failed')).toBe(true);

    const badFormula = structuredClone(EXAMPLE_VERDICT);
    (badFormula.evidence_gate as unknown as Record<string, unknown>).formula_version = 'v0';
    expect(evaluateVerdictGate([badFormula]).errors.some((e) => e.code === 'gate_failed')).toBe(true);

    const badCompleteness = structuredClone(EXAMPLE_VERDICT);
    badCompleteness.evidence_gate.completeness = 0.1;
    expect(evaluateVerdictGate([badCompleteness]).errors.some((e) => e.code === 'gate_failed')).toBe(true);

    const badPresent = structuredClone(EXAMPLE_VERDICT);
    badPresent.evidence_gate.present = 9;
    expect(evaluateVerdictGate([badPresent]).errors.some((e) => e.code === 'gate_failed')).toBe(true);

    const passNoEvidence = structuredClone(EXAMPLE_VERDICT);
    passNoEvidence.status = 'pass';
    passNoEvidence.reason_code = 'all_expected_items_verified';
    passNoEvidence.expected_items = [
      { ...passNoEvidence.expected_items[0]!, status: 'verified' },
    ];
    passNoEvidence.summary = { total: 1, verified: 1, failed: 0, unverified: 0 };
    passNoEvidence.attribution = null;
    passNoEvidence.triage_source = 'none';
    passNoEvidence.evidence_gate = {
      formula_version: 'evidence_gate@1',
      required: 1,
      present: 1,
      completeness: 1,
      passed: true,
      gaps: [],
    };
    expect(evaluateVerdictGate([passNoEvidence]).passed).toBe(true);

    const passAttribution = structuredClone(passNoEvidence);
    passAttribution.attribution = EXAMPLE_VERDICT.attribution;
    expect(evaluateVerdictGate([passAttribution]).errors.some((e) => e.code === 'gate_failed')).toBe(true);

    const passGateFail = structuredClone(passNoEvidence);
    passGateFail.evidence_gate.passed = false;
    expect(
      evaluateVerdictGate([passGateFail]).errors.some((e) => e.code === 'evidence_insufficient'),
    ).toBe(true);

    const waived = structuredClone(passGateFail);
    waived.overridden_by = { by: 'reviewer', at: '2026-12-25T05:00:00.000Z', reason: '人工豁免：已线下确认' };
    expect(evaluateVerdictGate([waived]).passed).toBe(true);

    const belowThreshold = structuredClone(passNoEvidence);
    belowThreshold.evidence_gate.present = 1;
    belowThreshold.evidence_gate.required = 10;
    belowThreshold.evidence_gate.completeness = 0.1;
    expect(
      evaluateVerdictGate([belowThreshold], { minCompleteness: 0.95 }).errors.some(
        (e) => e.code === 'evidence_insufficient',
      ),
    ).toBe(true);

    const unverifiedAttribution = structuredClone(EXAMPLE_VERDICT);
    unverifiedAttribution.status = 'unverified';
    expect(evaluateVerdictGate([unverifiedAttribution]).errors.some((e) => e.code === 'gate_failed')).toBe(true);

    const schemaInvalid = { ...EXAMPLE_VERDICT, verdict_id: 123 } as unknown as Verdict;
    expect(evaluateVerdictGate([schemaInvalid]).errors.some((e) => e.code === 'gate_failed')).toBe(true);
  });

  it('门禁错误摘要与失败错误构造', () => {
    expect(summarizeGateErrors([{ path: '$', code: 'c1', message: 'm1' }])).toBe('c1: m1');
    const error = gateFailureError(
      'G4',
      [
        { path: '$', code: 'c1', message: 'm1' },
        { path: '$', code: 'c2', message: 'm2' },
      ],
      'case_static_invalid',
      { cases: 1 },
    );
    expect(error).toBeInstanceOf(V1Error);
    expect(error.code).toBe('BLOCKED');
    expect(error.reasonCode).toBe('case_static_invalid');
    expect((error.details as Record<string, unknown>).gate_id).toBe(GATE_DEFS.G4.gate_id);
  });
});

describe('orchestrator/gates G4/G6 rework rules', () => {
  it('G4 拒绝未登记的 P2 动作，仅允许 v0.6.0 只读动作全集', () => {
    const p2Case = structuredClone(EXAMPLE_CASE);
    p2Case.steps = [
      {
        id: 's1',
        action: 'assert_json',
        covers: ['ei-1'],
        evidence: { types: ['dom'], on: 'always' },
      },
    ];
    const gate = evaluateCaseStaticGate([p2Case], EXAMPLE_PLAN);
    expect(gate.passed).toBe(false);
    expect(gate.errors.some((e) => e.code === 'case_action_unsupported')).toBe(true);
  });

  function passVerdict(): Verdict {
    return {
      schema: 'aitest/verdict@1',
      verdict_id: 'vrd-1',
      task_id: 'task-1',
      case_id: 'tc-1',
      run_id: 'run-1',
      decided_at: '2026-12-25T05:00:00.000Z',
      decided_by: 'deterministic_judge',
      status: 'pass',
      reason_code: 'all_expected_items_verified',
      expected_items: [
        {
          expected_item_id: 'ei-1',
          status: 'verified',
          criterion: 'machine',
          step_ids: ['s1'],
          assertions: [{ passed: true }],
          evidence_refs: ['ev-1'],
        },
      ],
      evidence_gate: {
        formula_version: 'evidence_gate@1',
        required: 1,
        present: 1,
        completeness: 1,
        passed: true,
        gaps: [],
      },
      summary: { total: 1, verified: 1, failed: 0, unverified: 0 },
      attribution: null,
      triage_source: 'none',
    };
  }

  it('G6 校验四态规则：pass 必须全部预期项 verified 且原因码一致', () => {
    expect(evaluateVerdictGate([passVerdict()]).passed).toBe(true);

    const failedItem = passVerdict();
    failedItem.expected_items = [
      {
        expected_item_id: 'ei-1',
        status: 'failed',
        criterion: 'machine',
        step_ids: ['s1'],
        assertions: [{ passed: false }],
        evidence_refs: [],
      },
    ];
    failedItem.summary = { total: 1, verified: 0, failed: 1, unverified: 0 };
    const failedResult = evaluateVerdictGate([failedItem]);
    expect(failedResult.errors.some((e) => e.code === 'evidence_insufficient')).toBe(true);

    const wrongReason = passVerdict();
    wrongReason.reason_code = 'human_override';
    wrongReason.overridden_by = { by: 'human', at: '2026-12-25T05:00:00.000Z', reason: 'override' };
    expect(evaluateVerdictGate([wrongReason]).passed).toBe(true);

    const wrongReasonNoOverride = passVerdict();
    wrongReasonNoOverride.reason_code = 'human_override';
    expect(evaluateVerdictGate([wrongReasonNoOverride]).errors.some((e) => e.code === 'gate_failed')).toBe(true);

    const waived = passVerdict();
    waived.expected_items = failedItem.expected_items;
    waived.summary = failedItem.summary;
    waived.evidence_gate.passed = false;
    waived.overridden_by = { by: 'human', at: '2026-12-25T05:00:00.000Z', reason: '人工豁免' };
    expect(evaluateVerdictGate([waived]).passed).toBe(true);
  });

  it('G6 校验 fail/blocked/unverified 与原因码及证据门禁的对应关系', () => {
    const failNoEvidence = passVerdict();
    failNoEvidence.status = 'fail';
    failNoEvidence.reason_code = 'assertion_failed';
    const failGate = evaluateVerdictGate([failNoEvidence]);
    expect(failGate.errors.some((e) => e.message.includes('失败预期项') || e.message.includes('失败断言'))).toBe(true);

    const failWrongReason = passVerdict();
    failWrongReason.status = 'fail';
    failWrongReason.reason_code = 'blocked_environment';
    failWrongReason.expected_items = [
      {
        expected_item_id: 'ei-1',
        status: 'failed',
        criterion: 'machine',
        step_ids: ['s1'],
        assertions: [{ passed: false }],
        evidence_refs: [],
      },
    ];
    failWrongReason.summary = { total: 1, verified: 0, failed: 1, unverified: 0 };
    expect(evaluateVerdictGate([failWrongReason]).errors.some((e) => e.path.endsWith('reason_code'))).toBe(true);

    const stepFailed = passVerdict();
    stepFailed.status = 'fail';
    stepFailed.reason_code = 'step_failed';
    const failedRun = {
      run_id: 'run-1',
      kind: 'case' as const,
      project: 'demo',
      started_at: '2026-12-25T05:00:00.000Z',
      finished_at: '2026-12-25T05:00:01.000Z',
      status: 'failed' as const,
      summary: { total: 1, passed: 0, failed: 1, blocked: 0 },
      steps: [],
      blockers: [],
      evidence_dir: '',
      audit_file: '',
    };
    expect(evaluateVerdictGate([stepFailed], { runs: [failedRun] }).passed).toBe(true);
    // step_failed 原因码本身不足以支撑 fail：运行通过且无失败项应被拦截
    expect(evaluateVerdictGate([stepFailed]).passed).toBe(false);

    const blockedWrong = passVerdict();
    blockedWrong.status = 'blocked';
    blockedWrong.reason_code = 'assertion_failed';
    expect(evaluateVerdictGate([blockedWrong]).errors.some((e) => e.path.endsWith('reason_code'))).toBe(true);

    const blockedNoRunEvidence = passVerdict();
    blockedNoRunEvidence.status = 'blocked';
    blockedNoRunEvidence.reason_code = 'blocked_tool';
    const passedRun = {
      run_id: 'run-1',
      kind: 'case' as const,
      project: 'demo',
      started_at: '2026-12-25T05:00:00.000Z',
      finished_at: '2026-12-25T05:00:01.000Z',
      status: 'passed' as const,
      summary: { total: 1, passed: 1, failed: 0, blocked: 0 },
      steps: [],
      blockers: [],
      evidence_dir: '',
      audit_file: '',
    };
    expect(evaluateVerdictGate([blockedNoRunEvidence]).passed).toBe(true);
    expect(
      evaluateVerdictGate([blockedNoRunEvidence], { runs: [passedRun] }).errors.some((e) =>
        e.message.includes('无阻塞却判定为 blocked'),
      ),
    ).toBe(true);
    const blockedWithBlocker = evaluateVerdictGate([blockedNoRunEvidence], {
      runs: [
        {
          ...passedRun,
          status: 'blocked' as const,
          blockers: [{ code: 'blocked:tool', message: 'blocked' } as never],
        },
      ],
    });
    expect(blockedWithBlocker.passed).toBe(true);

    const conflictOk = passVerdict();
    conflictOk.status = 'blocked';
    conflictOk.reason_code = 'dual_channel_conflict';
    conflictOk.contradictions = [{ channel_a: 'dom', channel_b: 'vision', detail: '不一致' }];
    expect(evaluateVerdictGate([conflictOk]).passed).toBe(true);

    const conflictPass = passVerdict();
    conflictPass.contradictions = [{ channel_a: 'dom', channel_b: 'vision', detail: '不一致' }];
    const conflictGate = evaluateVerdictGate([conflictPass]);
    expect(conflictGate.errors.some((e) => e.path.endsWith('contradictions'))).toBe(true);
    expect(conflictGate.errors.some((e) => e.path.endsWith('status'))).toBe(true);

    const unverifiedNoCause = passVerdict();
    unverifiedNoCause.status = 'unverified';
    unverifiedNoCause.reason_code = 'evidence_insufficient';
    const unverifiedGate = evaluateVerdictGate([unverifiedNoCause]);
    expect(unverifiedGate.errors.length).toBeGreaterThanOrEqual(2);

    const unverifiedOk = passVerdict();
    unverifiedOk.status = 'unverified';
    unverifiedOk.reason_code = 'expected_item_uncovered';
    unverifiedOk.expected_items = [
      {
        expected_item_id: 'ei-1',
        status: 'unverified',
        criterion: 'machine',
        step_ids: ['s1'],
        assertions: [],
        evidence_refs: [],
      },
    ];
    unverifiedOk.summary = { total: 1, verified: 0, failed: 0, unverified: 1 };
    unverifiedOk.evidence_gate.passed = false;
    expect(evaluateVerdictGate([unverifiedOk]).passed).toBe(true);

    const manualMissingWithoutManual = passVerdict();
    manualMissingWithoutManual.status = 'unverified';
    manualMissingWithoutManual.reason_code = 'expected_item_manual_missing';
    manualMissingWithoutManual.expected_items = [
      {
        expected_item_id: 'ei-1',
        status: 'unverified',
        criterion: 'machine',
        step_ids: ['s1'],
        assertions: [],
        evidence_refs: [],
      },
    ];
    manualMissingWithoutManual.summary = { total: 1, verified: 0, failed: 0, unverified: 1 };
    manualMissingWithoutManual.evidence_gate.passed = false;
    expect(
      evaluateVerdictGate([manualMissingWithoutManual]).errors.some((e) =>
        e.message.includes('人工预期项'),
      ),
    ).toBe(true);

    const unverifiedWrongReason = passVerdict();
    unverifiedWrongReason.status = 'unverified';
    unverifiedWrongReason.reason_code = 'assertion_failed';
    expect(
      evaluateVerdictGate([unverifiedWrongReason]).errors.some((e) => e.path.endsWith('reason_code')),
    ).toBe(true);
  });
});

describe('orchestrator/gates G6 与 RunResult 交叉校验', () => {
  it('核对 pass/fail/unverified 与运行状态及 blocked_by_category 统计自洽', () => {
    const baseRun = {
      run_id: 'run-1',
      kind: 'case' as const,
      project: 'demo',
      started_at: '2026-12-25T05:00:00.000Z',
      finished_at: '2026-12-25T05:00:01.000Z',
      status: 'passed' as const,
      summary: { total: 1, passed: 1, failed: 0, blocked: 0 },
      steps: [],
      blockers: [],
      evidence_dir: '',
      audit_file: '',
    };
    const passVerdict: Verdict = {
      schema: 'aitest/verdict@1',
      verdict_id: 'vrd-1',
      task_id: 'task-1',
      case_id: 'tc-1',
      run_id: 'run-1',
      decided_at: '2026-12-25T05:00:00.000Z',
      decided_by: 'deterministic_judge',
      status: 'pass',
      reason_code: 'all_expected_items_verified',
      expected_items: [
        {
          expected_item_id: 'ei-1',
          status: 'verified',
          criterion: 'machine',
          step_ids: ['s1'],
          assertions: [{ passed: true }],
          evidence_refs: [],
        },
      ],
      evidence_gate: {
        formula_version: 'evidence_gate@1',
        required: 1,
        present: 1,
        completeness: 1,
        passed: true,
        gaps: [],
      },
      summary: { total: 1, verified: 1, failed: 0, unverified: 0 },
      attribution: null,
      triage_source: 'none',
    };
    expect(evaluateVerdictGate([passVerdict], { runs: [baseRun] }).passed).toBe(true);

    const passButBlockedRun = evaluateVerdictGate([passVerdict], {
      runs: [{ ...baseRun, status: 'blocked' as const }],
    });
    expect(passButBlockedRun.errors.some((e) => e.message.includes('RunResult.status=blocked'))).toBe(true);

    const unverifiedButFailedRun = structuredClone(passVerdict);
    unverifiedButFailedRun.status = 'unverified';
    unverifiedButFailedRun.reason_code = 'expected_item_uncovered';
    unverifiedButFailedRun.expected_items[0]!.status = 'unverified';
    unverifiedButFailedRun.summary = { total: 1, verified: 0, failed: 0, unverified: 1 };
    const unverifiedRunFail = evaluateVerdictGate([unverifiedButFailedRun], {
      runs: [{ ...baseRun, status: 'failed' as const }],
    });
    expect(unverifiedRunFail.errors.some((e) => e.message.includes('RunResult.status=failed'))).toBe(true);

    const failWithFailedRun = structuredClone(passVerdict);
    failWithFailedRun.status = 'fail';
    failWithFailedRun.reason_code = 'step_failed';
    expect(
      evaluateVerdictGate([failWithFailedRun], {
        runs: [{ ...baseRun, status: 'failed' as const, steps: [{ id: 's1', status: 'failed' } as never] }],
      }).passed,
    ).toBe(true);

    const badCounts = evaluateVerdictGate([passVerdict], {
      runs: [
        {
          ...baseRun,
          status: 'blocked' as const,
          summary: { total: 1, passed: 0, failed: 0, blocked: 1, blocked_by_category: { tool: 2 } },
        },
      ],
    });
    expect(badCounts.errors.some((e) => e.message.includes('blocked_by_category'))).toBe(true);
  });
});
