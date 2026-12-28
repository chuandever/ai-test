import { describe, expect, it } from 'vitest';

import { defaultConfigV1 } from '../../../src/contracts/config.js';
import { V1Error } from '../../../src/contracts/errors.js';
import type { TestCaseV1, TestPlan, Verdict } from '../../../src/contracts/types.js';
import {
  defaultDeliverStage,
  defaultDesignStage,
  defaultOptionalModuleLoader,
  defaultPlanStage,
  requireOptionalExport,
  type DeliverStageContext,
  type DesignStageContext,
  type PlanStageContext,
} from '../../../src/orchestrator/stages.js';

const NOW = new Date('2026-12-25T05:00:00.000Z');

function plan(): TestPlan {
  return {
    schema: 'aitest/test-plan@1',
    plan_id: 'plan-1',
    task_id: 'task-1',
    system_model_id: 'model-1',
    model_hash: 'sha256:abc',
    version: 1,
    created_at: NOW.toISOString(),
    objective: 'demo',
    scope: { in_scope: ['x'], out_of_scope: [] },
    strategy: {
      risk_formula: 'r',
      scale: '1-5',
      high_risk_threshold: 12,
      autonomy_level: 'L1',
      phases: [],
    },
    coverage_targets: [],
    test_points: [],
    data_plan: {},
    capability_plan: {},
    budgets: {},
    gates: {},
    unknowns: [],
    questions: [],
    sources: [],
  };
}

function testCase(id: string): TestCaseV1 {
  return {
    schema: 'aitest/case@1',
    id,
    title: id,
    read_only: true,
    plan_id: 'plan-1',
    test_point_ids: ['tp-1'],
    source: { kind: 'generated', generator: 'aitest-brain' },
    expected_items: [
      {
        id: 'ei-1',
        description: 'x',
        criterion: 'machine',
        source: { kind: 'requirement', ref: 'AC-1' },
        evidence_type: ['dom'],
      },
    ],
    evidence_plan: { items: [] },
    steps: [],
  };
}

function verdict(caseId: string): Verdict {
  return {
    schema: 'aitest/verdict@1',
    verdict_id: `vrd-${caseId}`,
    task_id: 'task-1',
    case_id: caseId,
    run_id: 'run-1',
    decided_at: NOW.toISOString(),
    decided_by: 'deterministic_judge',
    status: 'pass',
    reason_code: 'all_expected_items_verified',
    expected_items: [],
    evidence_gate: {
      formula_version: 'evidence_gate@1',
      required: 0,
      present: 0,
      completeness: 1,
      passed: true,
      gaps: [],
    },
    summary: { total: 0, verified: 0, failed: 0, unverified: 0 },
    attribution: null,
    triage_source: 'none',
  };
}

async function expectFailed(promise: Promise<unknown>, messagePart: string): Promise<V1Error> {
  try {
    await promise;
    throw new Error('expected failure');
  } catch (error) {
    expect(error).toBeInstanceOf(V1Error);
    const v1 = error as V1Error;
    expect(v1.code).toBe('FAILED');
    expect(v1.reasonCode).toBe('internal_error');
    expect(v1.message).toContain(messagePart);
    return v1;
  }
}

describe('orchestrator/stages optional module loading', () => {
  it('requireOptionalExport 处理加载失败、缺少导出与成功', async () => {
    const failed = await expectFailed(
      requireOptionalExport(async () => {
        throw new Error('not found');
      }, '../missing.js', 'runPlan'),
      '尚未接入或加载失败',
    );
    expect((failed.details as Record<string, unknown>).module).toBe('../missing.js');

    await expectFailed(requireOptionalExport(async () => ({ other: 1 }), '../x.js', 'runPlan'), '缺少导出 runPlan');

    const fn = () => 'ok';
    const loaded = await requireOptionalExport(async () => ({ runPlan: fn }), '../x.js', 'runPlan');
    expect(loaded()).toBe('ok');

    const real = await defaultOptionalModuleLoader('./lock.js');
    expect(typeof real.acquireTaskLock).toBe('function');
  });
});

describe('orchestrator/stages default plan/design', () => {
  function planContext(): PlanStageContext {
    return {
      bundle: { task: { delivery: { language: 'zh-CN' } } } as never,
      model: { model_id: 'model-1' } as never,
      adapter: {} as never,
      config: defaultConfigV1(),
      taskId: 'task-1',
      taskDir: '/tmp/task',
      now: NOW,
    };
  }

  it('defaultPlanStage 调用 runPlan 并整理可选字段', async () => {
    const calls: unknown[] = [];
    const result = await defaultPlanStage(planContext(), async () => ({
      runPlan: (params: unknown) => {
        calls.push(params);
        return { plan: plan(), questions: [{ id: 'q' }], gaps: [{ id: 'g' }] };
      },
    }));
    expect(result.plan.plan_id).toBe('plan-1');
    expect(result.questions).toHaveLength(1);
    expect(result.gaps).toHaveLength(1);
    expect((calls[0] as Record<string, unknown>).taskId).toBe('task-1');

    const capabilityTable = {
      entries: [{ capability: 'items.create', available: true, summary: '创建' }],
      names: ['items.create'],
    };
    const withTableCalls: unknown[] = [];
    await defaultPlanStage({ ...planContext(), capabilityTable }, async () => ({
      runPlan: (params: unknown) => {
        withTableCalls.push(params);
        return { plan: plan() };
      },
    }));
    expect((withTableCalls[0] as { options?: { capabilityTable?: unknown } }).options?.capabilityTable).toBe(
      capabilityTable,
    );

    const minimal = await defaultPlanStage(planContext(), async () => ({
      runPlan: () => ({ plan: plan() }),
    }));
    expect(minimal.questions).toBeUndefined();
    expect(minimal.gaps).toBeUndefined();

    await expectFailed(
      defaultPlanStage(planContext(), async () => ({ runPlan: () => null })),
      '非对象结果',
    );
    await expectFailed(
      defaultPlanStage(planContext(), async () => ({ runPlan: () => ({ questions: [] }) })),
      '未返回 test_plan',
    );
  });

  it('defaultDesignStage 调用 runDesign 并整理结果', async () => {
    const context: DesignStageContext = {
      bundle: {} as never,
      model: {} as never,
      plan: plan(),
      adapter: {} as never,
      config: defaultConfigV1(),
      taskId: 'task-1',
      taskDir: '/tmp/task',
      now: NOW,
      attempt: 1,
    };
    const result = await defaultDesignStage(context, async () => ({
      runDesign: () => ({
        cases: [testCase('tc-1')],
        coverage_map: [{ test_point_id: 'tp-1', case_ids: ['tc-1'] }],
        questions: [],
        gaps: [],
      }),
    }));
    expect(result.cases).toHaveLength(1);
    expect(result.coverage_map).toEqual([{ test_point_id: 'tp-1', case_ids: ['tc-1'] }]);
    expect(result.questions).toEqual([]);

    const capabilityTable = {
      entries: [{ capability: 'items.create', available: true, summary: '创建' }],
      names: ['items.create'],
    };
    const withTableCalls: unknown[] = [];
    await defaultDesignStage({ ...context, capabilityTable }, async () => ({
      runDesign: (params: unknown) => {
        withTableCalls.push(params);
        return { cases: [] };
      },
    }));
    expect((withTableCalls[0] as { options?: { capabilityTable?: unknown } }).options?.capabilityTable).toBe(
      capabilityTable,
    );

    const minimal = await defaultDesignStage(context, async () => ({
      runDesign: () => ({ cases: [] }),
    }));
    expect(minimal.coverage_map).toBeUndefined();

    await expectFailed(
      defaultDesignStage(context, async () => ({ runDesign: () => 'bad' })),
      '非对象结果',
    );
    await expectFailed(
      defaultDesignStage(context, async () => ({ runDesign: () => ({ cases: null }) })),
      '未返回用例数组',
    );
  });
});

describe('orchestrator/stages default deliver', () => {
  function deliverContext(): DeliverStageContext {
    const targetPlan = plan();
    targetPlan.questions = [
      {
        question_id: 'q-1',
        topic: 'topic',
        question: '是否继续？',
        options: [],
        blocking: true,
        ask_at: 'task',
      },
    ];
    const record = {
      case_id: 'tc-1',
      case_file: 'tasks/task-1/cases/draft/tc-1.yaml',
      case_definition: testCase('tc-1') as never,
      run_id: 'run-1',
      run: {
        run_id: 'run-1',
        kind: 'case',
        project: 'demo',
        started_at: NOW.toISOString(),
        finished_at: NOW.toISOString(),
        status: 'passed',
        summary: { total: 0, passed: 0, failed: 0, blocked: 0 },
        steps: [],
        blockers: [],
        evidence_dir: '',
        audit_file: '',
      },
      run_dir: '/tmp/run-1',
      run_dir_relative: 'tasks/task-1/runs/run-1',
      attempts: 1,
      retried: false,
      step_retries_used: 0,
      capability_missing: [],
      route: 'readonly' as const,
      ledger_entries: [],
    };
    const recordWithoutVerdict = { ...record, case_id: 'tc-2', run_id: 'run-2' };
    return {
      project: { dir: '/tmp/project' } as never,
      projectDir: '/tmp/project',
      taskId: 'task-1',
      taskDir: '/tmp/project/tasks/task-1',
      deliveryDir: '/tmp/project/tasks/task-1/delivery',
      bundle: { gaps: [{ gap_id: 'gap-1' }] } as never,
      plan: targetPlan,
      cases: [testCase('tc-1')],
      caseFiles: { 'tc-1': 'tasks/task-1/cases/draft/tc-1.yaml' },
      records: [record, recordWithoutVerdict] as never,
      verdicts: [verdict('tc-1')],
      config: defaultConfigV1(),
      now: NOW,
      language: 'zh-CN',
    };
  }

  it('defaultDeliverStage 构造 DeliveryInput 并透传校验结果', async () => {
    let captured: Record<string, unknown> | undefined;
    const result = await defaultDeliverStage(deliverContext(), async () => ({
      writeDelivery: (input: Record<string, unknown>) => {
        captured = input;
        return {
          delivery_dir: '/tmp/delivery',
          files: ['01-test-plan/test-plan.yaml'],
          validation: { valid: true, errors: [] },
        };
      },
    }));
    expect(result).toEqual({
      delivery_dir: '/tmp/delivery',
      files: ['01-test-plan/test-plan.yaml'],
      valid: true,
      errors: [],
    });
    expect(captured?.task_id).toBe('task-1');
    expect((captured?.cases as unknown[]).length).toBe(1);
    expect((captured?.runs as unknown[]).length).toBe(1);
    expect((captured?.evidence as { runs: string[] }).runs).toEqual(['/tmp/run-1']);
    expect((captured?.open_questions as unknown[]).length).toBe(1);
    expect((captured?.material_gaps as unknown[]).length).toBe(1);
    expect((captured?.plan as Record<string, unknown>).plan_id).toBe('plan-1');

    const minimal = await defaultDeliverStage(deliverContext(), async () => ({
      writeDelivery: () => ({}),
    }));
    expect(minimal.delivery_dir).toBe('/tmp/project/tasks/task-1/delivery');
    expect(minimal.files).toEqual([]);
    expect(minimal.valid).toBeUndefined();
    expect(minimal.errors).toBeUndefined();

    const invalid = await defaultDeliverStage(deliverContext(), async () => ({
      writeDelivery: () => ({ validation: { valid: false, errors: ['missing piece'] } }),
    }));
    expect(invalid.valid).toBe(false);
    expect(invalid.errors).toEqual(['missing piece']);

    await expectFailed(
      defaultDeliverStage(deliverContext(), async () => ({ writeDelivery: () => null })),
      '非对象结果',
    );
  });
});
