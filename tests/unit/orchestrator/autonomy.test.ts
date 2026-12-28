import { describe, expect, it } from 'vitest';

import { V1Error } from '../../../src/contracts/errors.js';
import type { QuestionV1, TestCaseV1, TestPlan } from '../../../src/contracts/types.js';
import {
  AUTONOMY_LEVELS,
  blockingQuestions,
  decideCaseConfirmation,
  decidePlanApproval,
  isAutonomyLevel,
  isWriteCase,
  planHasHighRisk,
  planHasWritePhase,
  requiresIrreversibleApproval,
  requiresWriteApproval,
  resolveAutonomyLevel,
} from '../../../src/orchestrator/autonomy.js';

function plan(overrides: Partial<TestPlan> = {}): TestPlan {
  return {
    schema: 'aitest/test-plan@1',
    plan_id: 'plan-1',
    task_id: 'task-1',
    system_model_id: 'model-1',
    model_hash: 'sha256:abc',
    version: 1,
    created_at: '2026-12-25T05:00:00.000Z',
    objective: 'demo',
    scope: { in_scope: ['x'], out_of_scope: [] },
    strategy: {
      risk_formula: 'likelihood * impact',
      scale: '1-5',
      high_risk_threshold: 12,
      autonomy_level: 'L2',
      phases: [{ phase: 'readonly', test_point_ids: ['tp-1'] }],
    },
    coverage_targets: [],
    test_points: [
      {
        test_point_id: 'tp-1',
        title: 'tp',
        description: 'tp',
        kind: 'functional',
        method: 'equivalence_class',
        priority: 'P0',
        risk_score: 5,
        acceptance_criterion_ids: ['AC-1'],
        oracle: { expected_summary: 'ok', evidence_types: ['dom'], source_refs: ['src-1'] },
        preconditions: [],
        needs_write: false,
        capability_requirements: [],
      },
    ],
    data_plan: {},
    capability_plan: {},
    budgets: {},
    gates: {},
    unknowns: [],
    questions: [],
    sources: [],
    ...overrides,
  };
}

function caseDef(overrides: Partial<TestCaseV1> = {}): TestCaseV1 {
  return {
    schema: 'aitest/case@1',
    id: 'tc-1',
    title: 'tc',
    read_only: true,
    plan_id: 'plan-1',
    test_point_ids: ['tp-1'],
    source: { kind: 'generated', generator: 'aitest-brain' },
    expected_items: [
      {
        id: 'ei-1',
        description: 'ok',
        criterion: 'machine',
        source: { kind: 'requirement', ref: 'AC-1' },
        evidence_type: ['dom'],
      },
    ],
    evidence_plan: { items: [] },
    steps: [],
    ...overrides,
  };
}

describe('orchestrator/autonomy', () => {
  it('自主级别覆盖只能收紧', () => {
    expect(isAutonomyLevel('L2')).toBe(true);
    expect(isAutonomyLevel('L4')).toBe(false);
    expect(AUTONOMY_LEVELS).toEqual(['L1', 'L2', 'L3']);
    expect(resolveAutonomyLevel('L2')).toBe('L2');
    expect(resolveAutonomyLevel('L2', 'L1')).toBe('L1');
    expect(resolveAutonomyLevel('L2', 'L2')).toBe('L2');
    expect(() => resolveAutonomyLevel('L1', 'L3')).toThrow(V1Error);
    try {
      resolveAutonomyLevel('L1', 'L2');
    } catch (error) {
      const v1 = error as V1Error;
      expect(v1.code).toBe('USAGE');
      expect(v1.reasonCode).toBe('invalid_argument');
    }
  });

  it('计划确认门禁按 L1/L2/L3 与风险/写/阻塞问题决策', () => {
    const low = plan();
    expect(planHasWritePhase(low)).toBe(false);
    expect(planHasHighRisk(low)).toBe(false);
    expect(decidePlanApproval('L1', low)).toMatchObject({ required: true, auto: false });
    expect(decidePlanApproval('L2', low)).toMatchObject({ required: false, auto: true });
    expect(decidePlanApproval('L3', low)).toMatchObject({ required: false, auto: true });

    const high = plan();
    high.test_points[0]!.risk_score = 15;
    expect(planHasHighRisk(high)).toBe(true);
    expect(decidePlanApproval('L2', high)).toMatchObject({ required: true, auto: false });

    const write = plan();
    write.strategy.phases = [{ phase: 'write_sandbox', test_point_ids: ['tp-1'] }];
    expect(planHasWritePhase(write)).toBe(true);
    expect(decidePlanApproval('L2', write)).toMatchObject({ required: true, auto: false });
    expect(decidePlanApproval('L3', write)).toMatchObject({ required: false, auto: true });

    const needsWrite = plan();
    needsWrite.test_points[0]!.needs_write = true;
    expect(planHasWritePhase(needsWrite)).toBe(true);

    const blocking = plan();
    blocking.questions = [
      {
        question_id: 'q-1',
        topic: 't',
        question: 'q',
        options: [],
        blocking: true,
        ask_at: 'task',
      },
    ];
    expect(decidePlanApproval('L2', blocking)).toMatchObject({ required: true, auto: false });
  });

  it('用例确认门禁覆盖 L1/L2/L3、风险、人工预期、未知测试点与写用例', () => {
    const basePlan = plan();
    const readonly = caseDef();
    expect(isWriteCase(readonly)).toBe(false);
    expect(decideCaseConfirmation('L1', readonly, basePlan)).toMatchObject({
      required: true,
      auto: false,
    });
    expect(decideCaseConfirmation('L2', readonly, basePlan)).toMatchObject({
      required: false,
      auto: true,
    });
    expect(decideCaseConfirmation('L3', readonly, basePlan)).toMatchObject({
      required: false,
      auto: true,
    });

    const highPlan = plan();
    highPlan.test_points[0]!.risk_score = 20;
    expect(decideCaseConfirmation('L2', readonly, highPlan)).toMatchObject({
      required: true,
      auto: false,
      high_risk: true,
    });
    expect(decideCaseConfirmation('L3', readonly, highPlan)).toMatchObject({
      required: false,
      auto: true,
      high_risk: true,
    });

    const manual = caseDef();
    manual.expected_items[0]!.criterion = 'manual';
    expect(decideCaseConfirmation('L2', manual, basePlan)).toMatchObject({
      required: true,
      manual_expected: true,
    });

    const unknown = caseDef({ test_point_ids: ['tp-missing'] });
    expect(decideCaseConfirmation('L2', unknown, basePlan)).toMatchObject({
      required: true,
      unresolved_test_points: ['tp-missing'],
    });

    const writeCase = caseDef({ read_only: false, write: true, phase: 2 });
    expect(isWriteCase(writeCase)).toBe(true);
    for (const level of ['L1', 'L2', 'L3'] as const) {
      expect(decideCaseConfirmation(level, writeCase, basePlan)).toMatchObject({
        required: true,
        auto: false,
        write: true,
      });
    }
    expect(requiresWriteApproval('L3')).toBe(true);
    expect(requiresIrreversibleApproval('L3')).toBe(true);
  });

  it('blockingQuestions 只返回未回答的阻塞问题', () => {
    const questions: QuestionV1[] = [
      {
        question_id: 'q-1',
        topic: 't',
        question: 'q1',
        options: [],
        blocking: true,
        ask_at: 'task',
      },
      {
        question_id: 'q-2',
        topic: 't',
        question: 'q2',
        options: [],
        blocking: true,
        ask_at: 'task',
        answer: '已确认',
      },
      {
        question_id: 'q-3',
        topic: 't',
        question: 'q3',
        options: [],
        blocking: false,
        ask_at: 'task',
      },
    ];
    expect(blockingQuestions(plan({ questions })).map((item) => item.question_id)).toEqual(['q-1']);
  });
});
