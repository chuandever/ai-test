import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { V1Error } from '../../../src/contracts/errors.js';
import {
  taskConfirmationPath,
  verifyPlanApproval,
  verifyWriteApproval,
} from '../../../src/orchestrator/approvals.js';
import { CleanupLedger } from '../../../src/execute/cleanupLedger.js';
import { listCases } from '../../../src/core/caseWorkflow.js';
import { loadProject, saveProject } from '../../../src/core/project.js';
import {
  readTaskStatus,
  readTaskWithPaths,
  runTaskCancel,
  runTaskConfirm,
  runTaskResume,
  runTaskStart,
  type OrchestratorDeps,
} from '../../../src/orchestrator/index.js';
import type { TaskState } from '../../../src/orchestrator/stateMachine.js';
import type { OrchestratorStageHandlers } from '../../../src/orchestrator/stages.js';
import { cleanup, createTestProject, FakeCaseDriver, tempDir } from '../../helpers.js';
import {
  NOW,
  bundle,
  caseDef,
  failingDriver,
  model,
  plan,
  quickAdapter,
  stageHandlers,
  writeBundleFile,
  writeCaseDef,
  writePlan,
  ITEMS_VERIFY_CAPABILITY,
} from './helpers.js';

const roots: string[] = [];
afterEach(() => {
  while (roots.length > 0) {
    cleanup(roots.pop() as string);
  }
});

function project(options: { writeApproved?: boolean } = {}) {
  const created = createTestProject({ baseUrl: 'http://127.0.0.1:4173' });
  roots.push(path.dirname(path.dirname(created.dir)));
  if (options.writeApproved) {
    created.data.write_policy = {
      status: 'approved',
      allowed_ops: ['data.seed'],
      allowed_environments: ['local'],
      allowed_scopes: ['data'],
      approval_ref: 'ref-1',
      rollback: 'auto',
      forbidden_ops: [],
      max_writes_per_run: 10,
      allow_irreversible: false,
    };
    saveProject(created);
    const capDir = path.join(created.dir, 'capabilities');
    fs.mkdirSync(capDir, { recursive: true });
    fs.writeFileSync(
      path.join(capDir, 'items-create.yaml'),
      `id: items.create
title: 创建记录
effect: write
operation: data.seed
scope: data
inputs:
  name:
    type: string
    required: true
request:
  method: POST
  path: /api/items
  body:
    name: "\${input.name}"
readback:
  path: /api/items/\${result.id}
  json_path: name
  equals: "\${input.name}"
reversible: cleanup
cleanup:
  method: DELETE
  path: /api/items/\${result.id}
`,
      'utf8',
    );
    fs.writeFileSync(path.join(capDir, 'items-verify.yaml'), ITEMS_VERIFY_CAPABILITY, 'utf8');
  }
  return loadProject(created.dir);
}

function depsWith(
  handlers: Partial<OrchestratorStageHandlers>,
  extra: Partial<OrchestratorDeps> = {},
): OrchestratorDeps {
  return {
    stages: handlers,
    driver: new FakeCaseDriver({
      queries: { '#ok': { visible: true, text: 'ok', count: 1 } },
    }),
    adapter: quickAdapter(),
    now: () => NOW,
    ...extra,
  };
}

function expectV1(error: unknown): V1Error {
  expect(error).toBeInstanceOf(V1Error);
  return error as V1Error;
}

function craftState(projectDir: string, taskId: string, state: TaskState, lastSafe: TaskState): void {
  const { paths } = readTaskWithPaths(projectDir, taskId);
  const taskFile = path.join(paths.dir, 'task.json');
  const checkpointFile = path.join(paths.dir, 'checkpoint.json');
  const doc = JSON.parse(fs.readFileSync(taskFile, 'utf8')) as Record<string, unknown>;
  const checkpoint = JSON.parse(fs.readFileSync(checkpointFile, 'utf8')) as Record<string, unknown>;
  doc.state = state;
  if (doc.checkpoint && typeof doc.checkpoint === 'object') {
    (doc.checkpoint as Record<string, unknown>).last_safe_state = lastSafe;
  }
  checkpoint.last_safe_state = lastSafe;
  fs.writeFileSync(taskFile, JSON.stringify(doc, null, 2), 'utf8');
  fs.writeFileSync(checkpointFile, JSON.stringify(checkpoint, null, 2), 'utf8');
}

function l2Start(proj: ReturnType<typeof project>, taskId: string, extra: Partial<OrchestratorDeps> = {}, handlers = stageHandlers(), overrides: Record<string, unknown> = {}) {
  const file = writeBundleFile(
    proj.dir,
    bundle({}, { task_id: taskId, autonomy_level: 'L2', ...overrides }),
    `${taskId}.yaml`,
  );
  return runTaskStart({ project: proj, bundlePath: file }, depsWith(handlers, extra));
}

describe('orchestrator/engine resume from blocked/checkpoint', () => {
  it('BLOCKED 后可恢复到各安全状态并完成', async () => {
    const proj = project();
    const handlers = stageHandlers();
    const deps = depsWith(handlers);
    const taskId = 'task-resume-states';
    const first = await l2Start(proj, taskId);
    expect(first.state).toBe('COMPLETED');

    const states: TaskState[] = [
      'INTAKEN',
      'UNDERSTANDING',
      'MODEL_READY',
      'PLANNING',
      'PLAN_READY',
      'DESIGNING',
      'CASES_DRAFTED',
      'VALIDATING',
      'AWAITING_CONFIRMATION',
      'READY_TO_EXECUTE',
      'EXECUTING',
      'JUDGING',
      'DELIVERING',
    ];
    for (const lastSafe of states) {
      craftState(proj.dir, taskId, 'BLOCKED', lastSafe);
      const outcome = await runTaskResume({ project: proj, taskId }, deps);
      expect(outcome.state).toBe('COMPLETED');
    }

    // 直接以 CASES_DRAFTED/VALIDATING 状态进入 resume
    for (const state of ['CASES_DRAFTED', 'VALIDATING'] as const) {
      craftState(proj.dir, taskId, state, state);
      const outcome = await runTaskResume({ project: proj, taskId }, deps);
      expect(outcome.state).toBe('COMPLETED');
    }
    // 直接以 INTAKEN / MODEL_READY / PLANNING / DESIGNING / JUDGING / DELIVERING 进入
    for (const state of ['INTAKEN', 'UNDERSTANDING', 'MODEL_READY', 'PLANNING', 'DESIGNING', 'JUDGING', 'DELIVERING'] as const) {
      craftState(proj.dir, taskId, state, state);
      const outcome = await runTaskResume({ project: proj, taskId }, deps);
      expect(outcome.state).toBe('COMPLETED');
    }
    // 不可恢复的断点安全状态
    for (const badState of ['BLOCKED', 'COMPLETED', 'NOPE'] as TaskState[]) {
      craftState(proj.dir, taskId, 'BLOCKED', badState);
      const error = expectV1(await runTaskResume({ project: proj, taskId }, deps).catch((e) => e));
      expect(error.code).toBe('CONFIG');
      expect(error.reasonCode).toBe('schema_invalid');
    }
  });

  it('EXECUTING 断点续跑：跳过已完成用例并补跑剩余用例', async () => {
    const proj = project();
    const twoCases = [caseDef('tc-1'), caseDef('tc-2')];
    const taskId = 'task-exec-resume';
    const started = await l2Start(proj, taskId, {}, stageHandlers({ cases: twoCases }));
    expect(started.state).toBe('COMPLETED');

    const { paths } = readTaskWithPaths(proj.dir, taskId);
    const checkpointFile = path.join(paths.dir, 'checkpoint.json');
    const checkpoint = JSON.parse(fs.readFileSync(checkpointFile, 'utf8')) as {
      executed_cases: Array<{ case_id: string }>;
      last_safe_state: string;
    };
    expect(checkpoint.executed_cases).toHaveLength(2);
    checkpoint.executed_cases = checkpoint.executed_cases.filter((item) => item.case_id === 'tc-1');
    checkpoint.last_safe_state = 'EXECUTING';
    fs.writeFileSync(checkpointFile, JSON.stringify(checkpoint, null, 2), 'utf8');
    const taskFile = path.join(paths.dir, 'task.json');
    const doc = JSON.parse(fs.readFileSync(taskFile, 'utf8')) as {
      state: string;
      checkpoint: { last_safe_state: string };
    };
    doc.state = 'EXECUTING';
    doc.checkpoint.last_safe_state = 'EXECUTING';
    fs.writeFileSync(taskFile, JSON.stringify(doc, null, 2), 'utf8');

    const resumed = await runTaskResume(
      { project: proj, taskId },
      depsWith(stageHandlers({ cases: twoCases })),
    );
    expect(resumed.state).toBe('COMPLETED');
    const verdicts = fs
      .readdirSync(paths.verdicts)
      .filter((name) => name.endsWith('.json'));
    expect(verdicts.sort()).toEqual(['tc-1.json', 'tc-2.json']);
  });

  it('G1 阻塞任务从 CREATED 断点恢复仍按 CRC 校验与门禁执行', async () => {
    const proj = project();
    const file = writeBundleFile(
      proj.dir,
      bundle({}, { task_id: 'task-blocked-created', goal: '   ' }),
      'blank.yaml',
    );
    const deps = depsWith(stageHandlers());
    await runTaskStart({ project: proj, bundlePath: file }, deps).catch(() => undefined);
    expect(readTaskStatus(proj.dir, 'task-blocked-created').doc.state).toBe('BLOCKED');
    const error = expectV1(
      await runTaskResume({ project: proj, taskId: 'task-blocked-created' }, deps).catch((e) => e),
    );
    expect(error.code).toBe('CONFIG_MISSING_INPUT');
    expect(error.reasonCode).toBe('input_missing_goal');
  });

  it('终态、缺失任务与非法任务 ID 的恢复错误', async () => {
    const proj = project();
    const deps = depsWith(stageHandlers());
    const missing = expectV1(
      await runTaskResume({ project: proj, taskId: 'task-missing' }, deps).catch((e) => e),
    );
    expect(missing.code).toBe('NOT_FOUND');

    const taskId = 'task-cancelled';
    const file = writeBundleFile(proj.dir, bundle({}, { task_id: taskId }), 'cancelled.yaml');
    await runTaskStart({ project: proj, bundlePath: file, dryRun: true }, deps);
    await runTaskCancel({ project: proj, taskId }, deps);
    const cancelled = expectV1(
      await runTaskResume({ project: proj, taskId }, deps).catch((e) => e),
    );
    expect(cancelled.code).toBe('USAGE');
    expect(cancelled.reasonCode).toBe('invalid_argument');

    const invalidId = expectV1(
      await runTaskResume({ project: proj, taskId: '../bad' }, deps).catch((e) => e),
    );
    expect(invalidId.code).toBe('USAGE');
  });
});

describe('orchestrator/engine stage failures and rework', () => {
  it('understand 失败（错误/空模型/G2 门禁）留下 BLOCKED/FAILED 并可恢复', async () => {
    const proj = project();
    const blockedFile = writeBundleFile(
      proj.dir,
      bundle({}, { task_id: 'task-understand-error', autonomy_level: 'L2' }),
      'u1.yaml',
    );
    const blockedError = new V1Error('BLOCKED', '模型理解失败', {
      reasonCode: 'brain_invalid_after_retries',
      details: { category: 'tool' },
    });
    const blocked = expectV1(
      await runTaskStart(
        { project: proj, bundlePath: blockedFile },
        depsWith(stageHandlers({ understandError: blockedError })),
      ).catch((e) => e),
    );
    expect(blocked.code).toBe('BLOCKED');
    const blockedDoc = readTaskStatus(proj.dir, 'task-understand-error').doc;
    expect(blockedDoc.state).toBe('BLOCKED');
    expect(blockedDoc.blockers[0]?.reason_code).toBe('brain_invalid_after_retries');
    const recovered = await runTaskResume(
      { project: proj, taskId: 'task-understand-error' },
      depsWith(stageHandlers()),
    );
    expect(recovered.state).toBe('COMPLETED');

    const nullModelFile = writeBundleFile(
      proj.dir,
      bundle({}, { task_id: 'task-understand-null', autonomy_level: 'L2' }),
      'u2.yaml',
    );
    const nullHandlers = { ...stageHandlers(), understand: async () => ({ model: null as never }) };
    const nullError = expectV1(
      await runTaskStart({ project: proj, bundlePath: nullModelFile }, depsWith(nullHandlers)).catch(
        (e) => e,
      ),
    );
    expect(nullError.code).toBe('FAILED');
    expect(nullError.reasonCode).toBe('internal_error');
    expect(readTaskStatus(proj.dir, 'task-understand-null').doc.state).toBe('FAILED');

    const badModelFile = writeBundleFile(
      proj.dir,
      bundle({}, { task_id: 'task-understand-g2', autonomy_level: 'L2' }),
      'u3.yaml',
    );
    const badModel = structuredClone(model());
    badModel.roles = [];
    badModel.rules = [];
    const g2Error = expectV1(
      await runTaskStart(
        { project: proj, bundlePath: badModelFile },
        depsWith(stageHandlers({ model: badModel })),
      ).catch((e) => e),
    );
    expect(g2Error.code).toBe('BLOCKED');
    expect(g2Error.reasonCode).toBe('brain_invalid_after_retries');
    const afterG2 = await runTaskResume(
      { project: proj, taskId: 'task-understand-g2' },
      depsWith(stageHandlers()),
    );
    expect(afterG2.state).toBe('COMPLETED');
  });

  it('plan 阶段：门禁失败、阻塞问题与异常分别阻塞并可恢复', async () => {
    const proj = project();
    const badPlan = plan();
    badPlan.test_points[0]!.oracle.source_refs = [];
    const g3File = writeBundleFile(
      proj.dir,
      bundle({}, { task_id: 'task-plan-g3', autonomy_level: 'L2' }),
      'p1.yaml',
    );
    const g3Error = expectV1(
      await runTaskStart(
        { project: proj, bundlePath: g3File },
        depsWith(stageHandlers({ plan: badPlan })),
      ).catch((e) => e),
    );
    expect(g3Error.code).toBe('BLOCKED');
    expect(g3Error.reasonCode).toBe('plan_missing_oracle');
    const planDoc = readTaskStatus(proj.dir, 'task-plan-g3').doc;
    expect(planDoc.state).toBe('BLOCKED');
    expect(planDoc.gates.find((gate) => gate.gate_id === 'G3')?.status).toBe('failed');
    expect((await runTaskResume({ project: proj, taskId: 'task-plan-g3' }, depsWith(stageHandlers()))).state).toBe('COMPLETED');

    const blockingPlan = plan();
    blockingPlan.questions = [
      {
        question_id: 'q-1',
        topic: 'data',
        question: '是否有测试账号？',
        options: [],
        blocking: true,
        ask_at: 'task',
      },
    ];
    const blockingFile = writeBundleFile(
      proj.dir,
      bundle({}, { task_id: 'task-plan-blocking', autonomy_level: 'L2' }),
      'p2.yaml',
    );
    const blockingError = expectV1(
      await runTaskStart(
        { project: proj, bundlePath: blockingFile },
        depsWith(stageHandlers({ plan: blockingPlan })),
      ).catch((e) => e),
    );
    expect(blockingError.code).toBe('BLOCKED');
    expect(blockingError.reasonCode).toBe('confirmation_required');
    expect((await runTaskResume({ project: proj, taskId: 'task-plan-blocking' }, depsWith(stageHandlers()))).state).toBe('COMPLETED');

    const errorFile = writeBundleFile(
      proj.dir,
      bundle({}, { task_id: 'task-plan-error', autonomy_level: 'L2' }),
      'p3.yaml',
    );
    const planError = expectV1(
      await runTaskStart(
        { project: proj, bundlePath: errorFile },
        depsWith(
          stageHandlers({
            planError: new V1Error('FAILED', '计划模块异常', { reasonCode: 'internal_error' }),
          }),
        ),
      ).catch((e) => e),
    );
    expect(planError.code).toBe('FAILED');
    expect(readTaskStatus(proj.dir, 'task-plan-error').doc.state).toBe('FAILED');
  });

  it('design/validate：G4 一次返工后通过、两次失败阻塞后恢复、design 异常与 deliver 失败', async () => {
    const proj = project();
    const invalidCase = caseDef('tc-1', { steps: [{ id: 's1', action: 'goto', path: '/' }] });
    const designCalls: number[] = [];
    const reworked = await l2Start(
      proj,
      'task-rework',
      {},
      stageHandlers({
        designCalls,
        designOverride: (attempt) => (attempt === 1 ? [invalidCase] : [caseDef('tc-1')]),
      }),
    );
    expect(reworked.state).toBe('COMPLETED');
    expect(designCalls).toEqual([1, 2]);

    const alwaysInvalid = await l2Start(
      proj,
      'task-g4-block',
      {},
      stageHandlers({ designOverride: () => [invalidCase] }),
    ).catch((e) => e);
    expect(alwaysInvalid).toBeInstanceOf(V1Error);
    expect((alwaysInvalid as V1Error).code).toBe('BLOCKED');
    expect((alwaysInvalid as V1Error).reasonCode).toBe('case_static_invalid');
    const g4Doc = readTaskStatus(proj.dir, 'task-g4-block').doc;
    expect(g4Doc.state).toBe('BLOCKED');
    expect(g4Doc.gates.find((gate) => gate.gate_id === 'G4')?.status).toBe('failed');
    const g4Resume = await runTaskResume(
      { project: proj, taskId: 'task-g4-block' },
      depsWith(stageHandlers()),
    );
    expect(g4Resume.state).toBe('COMPLETED');

    const designError = new V1Error('BLOCKED', '设计超时', {
      reasonCode: 'brain_invalid_after_retries',
    });
    const designFail = expectV1(
      await l2Start(
        proj,
        'task-design-error',
        {},
        stageHandlers({ designError }),
      ).catch((e) => e),
    );
    expect(designFail.code).toBe('BLOCKED');
    const designFailResume = await runTaskResume(
      { project: proj, taskId: 'task-design-error' },
      depsWith(stageHandlers()),
    );
    expect(designFailResume.state).toBe('COMPLETED');

    const invalidDeliver = expectV1(
      await l2Start(
        proj,
        'task-deliver-invalid',
        {},
        stageHandlers({ deliverValid: false }),
      ).catch((e) => e),
    );
    expect(invalidDeliver.code).toBe('BLOCKED');
    expect(invalidDeliver.reasonCode).toBe('gate_failed');
    const deliverResume = await runTaskResume(
      { project: proj, taskId: 'task-deliver-invalid' },
      depsWith(stageHandlers()),
    );
    expect(deliverResume.state).toBe('COMPLETED');

    const deliverError = expectV1(
      await l2Start(
        proj,
        'task-deliver-error',
        {},
        stageHandlers({
          deliverError: new V1Error('FAILED', '交付写入失败', { reasonCode: 'internal_error' }),
        }),
      ).catch((e) => e),
    );
    expect(deliverError.code).toBe('FAILED');

    const relativeFiles = await l2Start(
      proj,
      'task-deliver-relative',
      {},
      stageHandlers({ deliverFiles: ['05-delivery-report/delivery-report.md', 'not-exists.json'] }),
    );
    expect(relativeFiles.state).toBe('COMPLETED');
  });

  it('默认阶段模块缺失时记录 FAILED/internal_error', async () => {
    const proj = project();
    const full = stageHandlers();
    const missingModuleLoader = async () => ({});
    const understandOnly = { understand: full.understand! };
    const planMissing = expectV1(
      await l2Start(proj, 'task-no-plan', { moduleLoader: missingModuleLoader }, understandOnly as never).catch((e) => e),
    );
    expect(planMissing.code).toBe('FAILED');
    expect(planMissing.reasonCode).toBe('internal_error');
    const state = readTaskStatus(proj.dir, 'task-no-plan').doc.state;
    expect(state).toBe('FAILED');

    const understandAndPlan = { understand: full.understand!, plan: full.plan! };
    const designMissing = expectV1(
      await l2Start(proj, 'task-no-design', { moduleLoader: missingModuleLoader }, understandAndPlan as never).catch((e) => e),
    );
    expect(designMissing.code).toBe('FAILED');

    const noDeliver = { understand: full.understand!, plan: full.plan!, design: full.design! };
    const deliverMissing = expectV1(
      await l2Start(proj, 'task-no-deliver', { moduleLoader: missingModuleLoader }, noDeliver as never).catch((e) => e),
    );
    expect(deliverMissing.code).toBe('FAILED');
    expect(deliverMissing.reasonCode).toBe('internal_error');
    expect(readTaskStatus(proj.dir, 'task-no-deliver').doc.state).toBe('FAILED');
  });

  it('默认真实 deliver 模块按契约生成五件套并完成交付', async () => {
    const proj = project();
    const full = stageHandlers();
    const noDeliver = { understand: full.understand!, plan: full.plan!, design: full.design! };
    const done = await l2Start(proj, 'task-real-deliver', {}, noDeliver as never);
    expect(done.state).toBe('COMPLETED');
    const { doc, paths } = readTaskWithPaths(proj.dir, 'task-real-deliver');
    for (const piece of [
      '01-test-plan',
      '02-cases',
      '03-run-results',
      '04-evidence-pack',
      '05-delivery-report',
    ]) {
      expect(fs.existsSync(path.join(paths.delivery, piece))).toBe(true);
    }
    expect(doc.artifacts.delivery_report).toBeTruthy();
    expect(doc.artifacts.evidence_pack).toBeTruthy();
    expect(doc.artifacts.metrics).toBeTruthy();
  });
});

describe('orchestrator/engine confirm/cancel edge cases', () => {
  it('confirm 参数与状态校验、自动确认被人工确认替换', async () => {
    const proj = project();
    const other = project();
    const done = await l2Start(other, 'task-done');
    expect(done.state).toBe('COMPLETED');
    const deps = depsWith(stageHandlers());

    const l1File = writeBundleFile(proj.dir, bundle({}, { task_id: 'task-confirm-err' }), 'c1.yaml');
    await runTaskStart({ project: proj, bundlePath: l1File }, deps);

    const badScope = expectV1(
      await runTaskConfirm(
        { project: proj, taskId: 'task-confirm-err', scope: 'nope' as never, by: 'reviewer' },
        deps,
      ).catch((e) => e),
    );
    expect(badScope.code).toBe('USAGE');
    const noBy = expectV1(
      await runTaskConfirm(
        { project: proj, taskId: 'task-confirm-err', scope: 'plan', by: '  ' },
        deps,
      ).catch((e) => e),
    );
    expect(noBy.code).toBe('USAGE');
    const notAwaiting = expectV1(
      await runTaskConfirm(
        { project: other, taskId: 'task-done', scope: 'plan', by: 'reviewer' },
        deps,
      ).catch((e) => e),
    );
    expect(notAwaiting.code).toBe('USAGE');
    const noSelection = expectV1(
      await runTaskConfirm(
        { project: proj, taskId: 'task-confirm-err', scope: 'cases', by: 'reviewer' },
        deps,
      ).catch((e) => e),
    );
    expect(noSelection.code).toBe('USAGE');
    const unknownCase = expectV1(
      await runTaskConfirm(
        { project: proj, taskId: 'task-confirm-err', scope: 'cases', caseIds: ['missing'], by: 'reviewer' },
        deps,
      ).catch((e) => e),
    );
    expect(unknownCase.code).toBe('USAGE');

    // 自动确认后改人工确认：替换为人工确认记录
    const autoProj = project();
    await l2Start(autoProj, 'task-auto-replace');
    const { paths } = readTaskWithPaths(autoProj.dir, 'task-auto-replace');
    const taskFile = path.join(paths.dir, 'task.json');
    const doc = JSON.parse(fs.readFileSync(taskFile, 'utf8')) as { state: string };
    doc.state = 'AWAITING_CONFIRMATION';
    fs.writeFileSync(taskFile, JSON.stringify(doc, null, 2), 'utf8');
    const human = await runTaskConfirm(
      { project: autoProj, taskId: 'task-auto-replace', scope: 'cases', all: true, by: 'reviewer' },
      deps,
    );
    expect(human.approval_type).toBe('cases');
    const confirmation = JSON.parse(
      fs.readFileSync(taskConfirmationPath(autoProj.dir, 'task-auto-replace', 'tc-1'), 'utf8'),
    ) as { auto?: boolean; confirmed_by: string };
    expect(confirmation.auto).toBeUndefined();
    expect(confirmation.confirmed_by).toBe('reviewer');
  });

  it('READY_TO_EXECUTE 恢复时重新校验确认；写策略变更触发哈希失效', async () => {
    const proj = project({ writeApproved: true });
    const handlers = stageHandlers({ plan: writePlan(), cases: [writeCaseDef()] });
    const deps = depsWith(handlers);
    const file = writeBundleFile(
      proj.dir,
      bundle({}, { task_id: 'task-ready-recheck', autonomy_level: 'L3', execution_mode: 'readonly_then_write' }),
      'ready.yaml',
    );
    const started = await runTaskStart({ project: proj, bundlePath: file }, deps);
    expect(started.state).toBe('AWAITING_CONFIRMATION');

    // 手工置为 READY_TO_EXECUTE：恢复时因缺少确认重新回到 AWAITING_CONFIRMATION
    const { paths } = readTaskWithPaths(proj.dir, 'task-ready-recheck');
    const taskFile = path.join(paths.dir, 'task.json');
    const doc = JSON.parse(fs.readFileSync(taskFile, 'utf8')) as { state: string };
    doc.state = 'READY_TO_EXECUTE';
    fs.writeFileSync(taskFile, JSON.stringify(doc, null, 2), 'utf8');
    const pendingOutcome = await runTaskResume({ project: proj, taskId: 'task-ready-recheck' }, deps);
    expect(pendingOutcome.state).toBe('AWAITING_CONFIRMATION');
    expect(pendingOutcome.pending_approvals).toEqual(['tc-write', 'write']);

    const writeConfirm = await runTaskConfirm(
      { project: proj, taskId: 'task-ready-recheck', scope: 'write', all: true, approvalRef: 'ref-1', by: 'operator' },
      deps,
    );
    expect(writeConfirm.state).toBe('AWAITING_CONFIRMATION');
    expect(writeConfirm.next_action).toBe('confirm');
    const repeatConfirm = await runTaskConfirm(
      { project: proj, taskId: 'task-ready-recheck', scope: 'write', all: true, approvalRef: 'ref-1', by: 'operator' },
      deps,
    );
    expect(repeatConfirm.state).toBe('AWAITING_CONFIRMATION');
    const casesConfirm = await runTaskConfirm(
      { project: proj, taskId: 'task-ready-recheck', scope: 'cases', caseIds: ['tc-write'], by: 'reviewer' },
      deps,
    );
    expect(casesConfirm.state).toBe('READY_TO_EXECUTE');

    const persisted = loadProject(proj.dir);
    persisted.data.write_policy = { ...persisted.data.write_policy, max_writes_per_run: 99 };
    saveProject(persisted);
    const mismatch = expectV1(
      await runTaskResume({ project: loadProject(proj.dir), taskId: 'task-ready-recheck' }, deps).catch((e) => e),
    );
    expect(mismatch.code).toBe('CONFIG');
    expect(mismatch.reasonCode).toBe('confirmation_hash_mismatch');
  });

  it('cancel：记录清理账本残留、审计与幂等；终态拒绝', async () => {
    const proj = project();
    const deps = depsWith(stageHandlers());
    const file = writeBundleFile(proj.dir, bundle({}, { task_id: 'task-cancel' }), 'cancel.yaml');
    await runTaskStart({ project: proj, bundlePath: file }, deps);
    const cancelled = await runTaskCancel(
      { project: proj, taskId: 'task-cancel', reason: '范围变更' },
      deps,
    );
    expect(cancelled.state).toBe('CANCELLED');
    expect(cancelled.cleanup).toEqual({ attempted: false, ok: true, residue: [] });
    const cancelledDoc = readTaskStatus(proj.dir, 'task-cancel').doc;
    expect(cancelledDoc.state).toBe('CANCELLED');
    expect(cancelledDoc.status_reason).toContain('范围变更');
    const auditEvents = fs
      .readFileSync(path.join(proj.dir, 'knowledge', 'audit', 'events.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { kind: string; action: string });
    expect(auditEvents.some((event) => event.kind === 'task' && event.action === 'cancel')).toBe(true);

    const again = await runTaskCancel({ project: proj, taskId: 'task-cancel' }, deps);
    expect(again.state).toBe('CANCELLED');

    const ledgerFile = path.join(readTaskWithPaths(proj.dir, 'task-cancel').paths.dir, 'cleanup-ledger.json');
    fs.writeFileSync(
      ledgerFile,
      JSON.stringify({
        entries: [
          {
            ledger_id: 'ldg-1',
            case_id: 'tc-1',
            operation: 'data.seed',
            before: null,
            readback: { passed: false },
            cleanup: { attempted: false, ok: false, kind: 'cleanup' },
            status: 'residue',
            residue: true,
            residue_reason: '清理失败',
            at: NOW.toISOString(),
          },
        ],
        residue: [
          { ledger_id: 'ldg-1', case_id: 'tc-1', operation: 'data.seed', reason: '清理失败' },
        ],
        totals: { writes: 1, cleaned: 0, restored: 0, applied: 1, aborted: 0, residue: 1 },
      }),
      'utf8',
    );
    const withResidue = await runTaskCancel({ project: proj, taskId: 'task-cancel' }, deps);
    expect(withResidue.cleanup.attempted).toBe(false);
    expect(withResidue.cleanup.ok).toBe(false);
    expect(withResidue.cleanup.residue).toEqual([
      { ledger_id: 'ldg-1', case_id: 'tc-1', operation: 'data.seed', reason: '清理失败' },
    ]);

    // 存在未清理的已应用写入：取消时尝试清理并按残留记录
    const pendingProj = project();
    const pendingFile = writeBundleFile(pendingProj.dir, bundle({}, { task_id: 'task-cancel-pending' }), 'cancel-pending.yaml');
    await runTaskStart({ project: pendingProj, bundlePath: pendingFile, dryRun: true }, deps);
    const pendingSnapshot = JSON.stringify({
      entries: [
        {
          ledger_id: 'ldg-2',
          case_id: 'tc-1',
          operation: 'data.seed',
          before: null,
          readback: { passed: true },
          cleanup: { attempted: false, ok: true, kind: 'cleanup', message: '无需清理/恢复' },
          status: 'applied',
          residue: false,
          at: NOW.toISOString(),
        },
      ],
      residue: [],
      totals: { writes: 1, cleaned: 0, restored: 0, applied: 1, aborted: 0, residue: 0 },
    });
    const pendingLedger = path.join(
      readTaskWithPaths(pendingProj.dir, 'task-cancel-pending').paths.dir,
      'cleanup-ledger.json',
    );
    fs.writeFileSync(pendingLedger, pendingSnapshot, 'utf8');
    const withPending = await runTaskCancel({ project: pendingProj, taskId: 'task-cancel-pending' }, deps);
    expect(withPending.cleanup.attempted).toBe(false);
    expect(withPending.cleanup.ok).toBe(false);
    expect(withPending.cleanup.residue).toEqual([
      expect.objectContaining({ ledger_id: 'ldg-2', case_id: 'tc-1' }),
    ]);
    // 提供清理执行器时可完成清理
    const pendingProj2 = project();
    const pendingFile2 = writeBundleFile(pendingProj2.dir, bundle({}, { task_id: 'task-cancel-clean' }), 'cancel-clean.yaml');
    await runTaskStart({ project: pendingProj2, bundlePath: pendingFile2, dryRun: true }, deps);
    const pendingLedger2 = path.join(
      readTaskWithPaths(pendingProj2.dir, 'task-cancel-clean').paths.dir,
      'cleanup-ledger.json',
    );
    fs.writeFileSync(pendingLedger2, pendingSnapshot, 'utf8');
    const cleaned = await runTaskCancel(
      { project: pendingProj2, taskId: 'task-cancel-clean' },
      { ...deps, cleanupPendingWrite: () => ({ ok: true, message: 'done' }) },
    );
    expect(cleaned.cleanup.attempted).toBe(true);
    expect(cleaned.cleanup.ok).toBe(true);

    const missing = expectV1(
      await runTaskCancel({ project: proj, taskId: 'task-missing' }, deps).catch((e) => e),
    );
    expect(missing.code).toBe('NOT_FOUND');
  });

  it('L1 用例确认失败时保持等待；无写步骤的失败用例可完成交付', async () => {
    const proj = project();
    const deps = depsWith(stageHandlers(), { driver: failingDriver() });
    const file = writeBundleFile(
      proj.dir,
      bundle({}, { task_id: 'task-l1-fail', autonomy_level: 'L2' }),
      'l1-fail.yaml',
    );
    const outcome = await runTaskStart({ project: proj, bundlePath: file }, deps);
    expect(outcome.state).toBe('COMPLETED');
    const verdict = JSON.parse(
      fs.readFileSync(path.join(readTaskWithPaths(proj.dir, 'task-l1-fail').paths.verdicts, 'tc-1.json'), 'utf8'),
    ) as { status: string; attribution: unknown; triage_source: string; warnings?: string[] };
    expect(verdict.status).toBe('fail');
    // stub adapter 触发 triage 降级：不阻塞判定，记 warning
    expect(verdict.attribution).toBeNull();
    expect(verdict.triage_source).toBe('none');
    expect(verdict.warnings ?? []).toContain('triage_failed');
  });
});

describe('orchestrator/engine crafted resume and approval edge cases', () => {
  function completeL1(proj: ReturnType<typeof project>, taskId: string) {
    const file = writeBundleFile(proj.dir, bundle({}, { task_id: taskId }), `${taskId}.yaml`);
    return runTaskStart({ project: proj, bundlePath: file }, depsWith(stageHandlers()));
  }

  async function finishL1(proj: ReturnType<typeof project>, taskId: string) {
    const deps = depsWith(stageHandlers());
    await runTaskConfirm({ project: proj, taskId, scope: 'plan', by: 'reviewer' }, deps);
    await runTaskResume({ project: proj, taskId }, deps);
    await runTaskConfirm({ project: proj, taskId, scope: 'cases', caseIds: ['tc-1'], by: 'reviewer' }, deps);
    const done = await runTaskResume({ project: proj, taskId }, deps);
    expect(done.state).toBe('COMPLETED');
    return deps;
  }

  it('L1 断点恢复：CREATED/MODEL_READY/PLAN_READY/DESIGNING 与待确认分支', async () => {
    const proj = project();
    const deps = depsWith(stageHandlers());
    const taskId = 'task-l1-craft';
    const started = await completeL1(proj, taskId);
    expect(started.state).toBe('AWAITING_CONFIRMATION');
    expect(readTaskStatus(proj.dir, taskId).doc.gates.find((gate) => gate.gate_id === 'G5')?.status).toBe('pending');

    // BLOCKED + PLAN_READY 且尚无计划审批 → 保持 AWAITING 等计划确认
    craftState(proj.dir, taskId, 'BLOCKED', 'PLAN_READY');
    const planPending = await runTaskResume({ project: proj, taskId }, deps);
    expect(planPending.state).toBe('AWAITING_CONFIRMATION');
    expect(planPending.pending_approvals).toEqual(['plan']);

    // 计划已确认后 BLOCKED + PLAN_READY → 重新设计并停在用例确认
    await runTaskConfirm({ project: proj, taskId, scope: 'plan', by: 'reviewer' }, deps);
    craftState(proj.dir, taskId, 'BLOCKED', 'PLAN_READY');
    const casesPending = await runTaskResume({ project: proj, taskId }, deps);
    expect(casesPending.state).toBe('AWAITING_CONFIRMATION');
    expect(casesPending.pending_approvals).toEqual(['tc-1']);

    // 用例确认完成并交付
    await finishL1(proj, taskId);

    // 直接以 PLAN_READY 恢复
    craftState(proj.dir, taskId, 'PLAN_READY', 'PLAN_READY');
    expect((await runTaskResume({ project: proj, taskId }, deps)).state).toBe('COMPLETED');

    // 直接以 MODEL_READY 恢复（L1 计划需人工确认）
    craftState(proj.dir, taskId, 'MODEL_READY', 'MODEL_READY');
    const modelResume = await runTaskResume({ project: proj, taskId }, deps);
    expect(modelResume.state).toBe('AWAITING_CONFIRMATION');
    expect(modelResume.pending_approvals).toEqual(['plan']);
    // 计划审批记录仍在：再次恢复继续到用例确认
    const afterPlanAgain = await runTaskResume({ project: proj, taskId }, deps);
    expect(afterPlanAgain.state).toBe('COMPLETED');

    // 直接以 CREATED 恢复（输入归一 → 计划审批门禁）
    craftState(proj.dir, taskId, 'CREATED', 'CREATED');
    const fromCreated = await runTaskResume({ project: proj, taskId }, deps);
    expect(fromCreated.state).toBe('AWAITING_CONFIRMATION');
    expect(fromCreated.pending_approvals).toEqual(['plan']);
    expect((await runTaskResume({ project: proj, taskId }, deps)).state).toBe('COMPLETED');

    // 删除用例确认后从 DESIGNING / CASES_DRAFTED 恢复 → 回到用例确认
    fs.rmSync(taskConfirmationPath(proj.dir, taskId, 'tc-1'), { force: true });
    craftState(proj.dir, taskId, 'BLOCKED', 'DESIGNING');
    const designingPending = await runTaskResume({ project: proj, taskId }, deps);
    expect(designingPending.pending_approvals).toEqual(['tc-1']);
    fs.rmSync(taskConfirmationPath(proj.dir, taskId, 'tc-1'), { force: true });
    craftState(proj.dir, taskId, 'BLOCKED', 'CASES_DRAFTED');
    const casesDraftPending = await runTaskResume({ project: proj, taskId }, deps);
    expect(casesDraftPending.pending_approvals).toEqual(['tc-1']);
  });

  it('L2 低风险计划 + 人工预期用例：MODEL_READY 恢复时用例待确认', async () => {
    const proj = project();
    const manualCase = caseDef('tc-1', {
      expected_items: [
        {
          id: 'ei-1',
          description: '人工确认视觉',
          criterion: 'manual',
          source: { kind: 'requirement', ref: 'AC-1' },
          evidence_type: ['manual'],
        },
      ],
    });
    const handlers = stageHandlers({ cases: [manualCase] });
    const deps = depsWith(handlers);
    const file = writeBundleFile(
      proj.dir,
      bundle({}, { task_id: 'task-l2-manual', autonomy_level: 'L2' }),
      'manual.yaml',
    );
    const start = await runTaskStart({ project: proj, bundlePath: file }, deps);
    expect(start.state).toBe('AWAITING_CONFIRMATION');
    expect(start.pending_approvals).toEqual(['tc-1']);
    await runTaskConfirm(
      { project: proj, taskId: 'task-l2-manual', scope: 'cases', all: true, by: 'reviewer' },
      deps,
    );
    const done = await runTaskResume({ project: proj, taskId: 'task-l2-manual' }, deps);
    expect(done.state).toBe('COMPLETED');

    fs.rmSync(taskConfirmationPath(proj.dir, 'task-l2-manual', 'tc-1'), { force: true });
    craftState(proj.dir, 'task-l2-manual', 'BLOCKED', 'MODEL_READY');
    const pending = await runTaskResume({ project: proj, taskId: 'task-l2-manual' }, deps);
    expect(pending.state).toBe('AWAITING_CONFIRMATION');
    expect(pending.pending_approvals).toEqual(['tc-1']);
  });

  it('adapter 初始化失败（http token 环境变量缺失）记录 G1 失败并阻塞', async () => {
    const proj = project();
    const configFile = path.join(proj.dir, 'http-config.yaml');
    fs.writeFileSync(
      configFile,
      'schema: aitest/config@1\nbrain:\n  backend: http\n  base_url: http://127.0.0.1:9999\n  token_ref: env:MISSING_BRAIN_TOKEN\n',
      'utf8',
    );
    const file = writeBundleFile(
      proj.dir,
      bundle({}, { task_id: 'task-adapter-fail', autonomy_level: 'L2' }),
      'adapter-fail.yaml',
    );
    const error = expectV1(
      await runTaskStart(
        { project: proj, bundlePath: file, configPath: configFile },
        {
          stages: stageHandlers(),
          driver: new FakeCaseDriver({ queries: { '#ok': { visible: true, text: 'ok', count: 1 } } }),
          now: () => NOW,
        },
      ).catch((e) => e),
    );
    expect(error.code).toBe('CONFIG_MISSING_INPUT');
    expect(error.reasonCode).toBe('credentials_missing');
    const doc = readTaskStatus(proj.dir, 'task-adapter-fail').doc;
    expect(doc.state).toBe('BLOCKED');
    expect(doc.gates.find((gate) => gate.gate_id === 'G1')?.status).toBe('failed');
  });

  it('多写用例：单用例写审批未覆盖全部写能力时保持待确认', async () => {
    const proj = project({ writeApproved: true });
    const capDir = path.join(proj.dir, 'capabilities');
    fs.writeFileSync(
      path.join(capDir, 'items-other.yaml'),
      `id: items.other
title: 更新记录
effect: write
operation: data.seed
scope: data
inputs:
  name:
    type: string
    required: true
request:
  method: POST
  path: /api/items
  body:
    name: "\${input.name}"
readback:
  path: /api/items/\${result.id}
  json_path: name
  equals: "\${input.name}"
reversible: cleanup
cleanup:
  method: DELETE
  path: /api/items/\${result.id}
`,
      'utf8',
    );
    const twoCapPlan = writePlan();
    twoCapPlan.test_points[0]!.capability_requirements = ['items.create', 'items.other'];
    const cases = [
      writeCaseDef('tc-w1', ['items.create']),
      writeCaseDef('tc-w2', ['items.other']),
    ];
    const deps = depsWith(stageHandlers({ plan: twoCapPlan, cases }));
    const file = writeBundleFile(
      proj.dir,
      bundle({}, { task_id: 'task-two-write', autonomy_level: 'L3', execution_mode: 'readonly_then_write' }),
      'two-write.yaml',
    );
    const start = await runTaskStart({ project: proj, bundlePath: file }, deps);
    expect(start.state).toBe('AWAITING_CONFIRMATION');
    await runTaskConfirm(
      { project: proj, taskId: 'task-two-write', scope: 'cases', all: true, by: 'reviewer' },
      deps,
    );
    const partial = await runTaskConfirm(
      { project: proj, taskId: 'task-two-write', scope: 'write', caseIds: ['tc-w1'], by: 'operator', approvalRef: 'ref-1' },
      deps,
    );
    expect(partial.state).toBe('AWAITING_CONFIRMATION');
    expect(partial.next_action).toBe('confirm');
    const full = await runTaskConfirm(
      { project: proj, taskId: 'task-two-write', scope: 'write', all: true, by: 'operator', approvalRef: 'ref-1' },
      deps,
    );
    expect(full.state).toBe('READY_TO_EXECUTE');
  });
});

describe('orchestrator/engine rework: isolation, paths, budgets, ledger, gates', () => {
  it('同项目多任务同 ID 用例确认与副本相互隔离，人工确认不删除其他任务记录', async () => {
    const proj = project();
    const startFor = (taskId: string, title: string) =>
      runTaskStart(
        {
          project: proj,
          bundlePath: writeBundleFile(
            proj.dir,
            bundle({}, { task_id: taskId, autonomy_level: 'L2' }),
            `${taskId}.yaml`,
          ),
        },
        depsWith(stageHandlers({ cases: [caseDef('tc-1', { title })] })),
      );
    const first = await startFor('task-iso-a', '用例 A');
    const second = await startFor('task-iso-b', '用例 B');
    expect(first.state).toBe('COMPLETED');
    expect(second.state).toBe('COMPLETED');

    const confirmA = taskConfirmationPath(proj.dir, 'task-iso-a', 'tc-1');
    const confirmB = taskConfirmationPath(proj.dir, 'task-iso-b', 'tc-1');
    expect(fs.existsSync(confirmA)).toBe(true);
    expect(fs.existsSync(confirmB)).toBe(true);
    const recordA = JSON.parse(fs.readFileSync(confirmA, 'utf8')) as { case_hash: string; auto?: boolean };
    const recordB = JSON.parse(fs.readFileSync(confirmB, 'utf8')) as { case_hash: string; auto?: boolean };
    expect(recordA.case_hash).not.toBe(recordB.case_hash);
    expect(recordA.auto).toBe(true);
    expect(recordB.auto).toBe(true);
    // 不写项目级确认记录/确认副本
    expect(fs.existsSync(path.join(proj.dir, 'cases', 'confirmations', 'tc-1.json'))).toBe(false);
    expect(fs.existsSync(path.join(proj.dir, 'cases', 'confirmed', 'tc-1.yaml'))).toBe(false);

    // 人工确认任务 A：仅替换任务 A 的确认记录，任务 B 保持自动确认
    const { paths } = readTaskWithPaths(proj.dir, 'task-iso-a');
    const taskFile = path.join(paths.dir, 'task.json');
    const doc = JSON.parse(fs.readFileSync(taskFile, 'utf8')) as { state: string };
    doc.state = 'AWAITING_CONFIRMATION';
    fs.writeFileSync(taskFile, JSON.stringify(doc, null, 2), 'utf8');
    const human = await runTaskConfirm(
      { project: proj, taskId: 'task-iso-a', scope: 'cases', all: true, by: 'reviewer' },
      depsWith(stageHandlers()),
    );
    expect(human.confirmation_refs[0]).toBe('cases/confirmations/task-iso-a__tc-1.json');
    expect(fs.existsSync(path.join(proj.dir, 'cases', 'confirmations', 'task-iso-b__tc-1.json'))).toBe(true);
    const humanRecord = JSON.parse(fs.readFileSync(confirmA, 'utf8')) as { auto?: boolean; confirmed_by: string };
    expect(humanRecord.auto).toBeUndefined();
    expect(humanRecord.confirmed_by).toBe('reviewer');
    const stillAuto = JSON.parse(fs.readFileSync(confirmB, 'utf8')) as { auto?: boolean; case_hash: string };
    expect(stillAuto.auto).toBe(true);
    expect(stillAuto.case_hash).toBe(recordB.case_hash);
  });

  it('--out 外部任务目录：审批、断点与产物路径均随任务目录且不含 ..', async () => {
    const proj = project();
    const external = tempDir('aitest-external-rework-');
    roots.push(external);
    const file = writeBundleFile(proj.dir, bundle({}, { task_id: 'task-out-rework' }), 'out-rework.yaml');
    const deps = depsWith(stageHandlers());
    const started = await runTaskStart(
      { project: proj, bundlePath: file, outDir: external },
      deps,
    );
    expect(started.state).toBe('AWAITING_CONFIRMATION');
    expect(started.task_dir).toBe(path.resolve(external));

    const { doc } = readTaskWithPaths(proj.dir, 'task-out-rework');
    expect(doc.checkpoint?.checkpoint_path).toBe('checkpoint.json');
    expect(doc.artifacts.input_bundle).toBe('input-bundle.yaml');
    expect(doc.input.bundle_path).toBe('input-bundle.yaml');
    expect(doc.artifacts.system_model).toBe('system-model.json');
    expect(doc.artifacts.test_plan).toBe('test-plan.yaml');
    expect(doc.artifacts.cases_dir).toBeUndefined();

    const confirmed = await runTaskConfirm(
      { project: proj, taskId: 'task-out-rework', scope: 'plan', by: 'reviewer' },
      deps,
    );
    expect(confirmed.confirmation_refs[0]).toMatch(/^approvals\/plan-[0-9a-f]{8}\.json$/);
    const approvalName = path.basename(confirmed.confirmation_refs[0]!);
    expect(fs.existsSync(path.join(external, 'approvals', approvalName))).toBe(true);
    expect(fs.existsSync(path.join(proj.dir, 'tasks', 'task-out-rework', 'approvals'))).toBe(false);
    const taskJsonText = fs.readFileSync(path.join(external, 'task.json'), 'utf8');
    expect(taskJsonText).not.toContain('..');
    const checkpointText = fs.readFileSync(path.join(external, 'checkpoint.json'), 'utf8');
    expect(checkpointText).not.toContain('..');

    const resumed = await runTaskResume({ project: proj, taskId: 'task-out-rework' }, deps);
    expect(resumed.state).toBe('AWAITING_CONFIRMATION');
    expect(resumed.pending_approvals).toEqual(['tc-1']);
    const afterDesign = readTaskStatus(proj.dir, 'task-out-rework').doc;
    expect(afterDesign.artifacts.cases_dir).toBe('cases/draft');

    // 外部目录任务完整走到 COMPLETED，路径保持任务相对且无 ..
    const caseConfirm = await runTaskConfirm(
      { project: proj, taskId: 'task-out-rework', scope: 'cases', caseIds: ['tc-1'], by: 'reviewer' },
      deps,
    );
    expect(caseConfirm.state).toBe('READY_TO_EXECUTE');
    const caseConfirmation = JSON.parse(
      fs.readFileSync(taskConfirmationPath(proj.dir, 'task-out-rework', 'tc-1'), 'utf8'),
    ) as { source_file?: string; case_file?: string };
    expect(caseConfirmation.source_file).toBe('cases/draft/tc-1.yaml');
    expect(caseConfirmation.source_file).not.toContain('..');
    expect(caseConfirmation.case_file).toBe('cases/confirmed/task-out-rework__tc-1.yaml');
    expect(listCases(proj)).toEqual([]);
    const completed = await runTaskResume({ project: proj, taskId: 'task-out-rework' }, deps);
    expect(completed.state).toBe('COMPLETED');
    const finalJson = fs.readFileSync(path.join(external, 'task.json'), 'utf8');
    expect(finalJson).not.toContain('..');
    const finalCheckpointText = fs.readFileSync(path.join(external, 'checkpoint.json'), 'utf8');
    expect(finalCheckpointText).not.toContain('..');
    const finalDoc = JSON.parse(finalJson) as { artifacts: Record<string, string> };
    expect(finalDoc.artifacts.delivery_report).toBe(
      'delivery/05-delivery-report/delivery-report.json',
    );
  });

  it('计划变化/写策略变化后可重新确认；自动计划审批可识别并可通过人工确认替换', async () => {
    const proj = project();
    const deps = depsWith(stageHandlers());
    const l2 = await l2Start(proj, 'task-auto-plan');
    expect(l2.state).toBe('COMPLETED');
    const { paths } = readTaskWithPaths(proj.dir, 'task-auto-plan');
    const parsedPlan = (await import('yaml')).default.parse(
      fs.readFileSync(paths.testPlan, 'utf8'),
    ) as Parameters<typeof verifyPlanApproval>[0]['plan'];
    const doc = readTaskStatus(proj.dir, 'task-auto-plan').doc;
    const autoVerify = verifyPlanApproval({
      projectDir: proj.dir,
      taskId: 'task-auto-plan',
      plan: parsedPlan,
      approvals: doc.approvals,
      requireHuman: false,
    });
    expect(autoVerify.ok).toBe(true);
    expect(autoVerify.approval?.approved_by).toBe('autonomy:L2');
    const humanRequired = verifyPlanApproval({
      projectDir: proj.dir,
      taskId: 'task-auto-plan',
      plan: parsedPlan,
      approvals: doc.approvals,
      requireHuman: true,
    });
    expect(humanRequired.ok).toBe(false);

    doc.state = 'AWAITING_CONFIRMATION';
    fs.writeFileSync(path.join(paths.dir, 'task.json'), JSON.stringify(doc, null, 2), 'utf8');
    const human = await runTaskConfirm(
      { project: proj, taskId: 'task-auto-plan', scope: 'plan', by: 'reviewer' },
      deps,
    );
    expect(human.next_action).toBe('continue');
    expect(fs.existsSync(path.join(proj.dir, human.confirmation_refs[0]!))).toBe(true);
    const again = await runTaskConfirm(
      { project: proj, taskId: 'task-auto-plan', scope: 'plan', by: 'reviewer' },
      deps,
    );
    expect(again.confirmation_refs).toEqual(human.confirmation_refs);
    const statusAfter = readTaskStatus(proj.dir, 'task-auto-plan').data;
    expect(statusAfter.state).toBe('READY_TO_EXECUTE');
    expect(statusAfter.next_action).toBe('continue');
    expect(statusAfter.pending_approvals).toBeUndefined();

    // 写策略变化后重新确认写审批
    const writeProj = project({ writeApproved: true });
    const writeHandlers = stageHandlers({ plan: writePlan(), cases: [writeCaseDef()] });
    const writeDeps = depsWith(writeHandlers);
    const writeFile = writeBundleFile(
      writeProj.dir,
      bundle({}, { task_id: 'task-write-reconfirm', autonomy_level: 'L3', execution_mode: 'readonly_then_write' }),
      'write-reconfirm.yaml',
    );
    const writeStart = await runTaskStart({ project: writeProj, bundlePath: writeFile }, writeDeps);
    expect(writeStart.pending_approvals).toEqual(['tc-write', 'write']);
    const firstWrite = await runTaskConfirm(
      { project: writeProj, taskId: 'task-write-reconfirm', scope: 'write', all: true, approvalRef: 'ref-1', by: 'operator' },
      writeDeps,
    );
    expect(firstWrite.state).toBe('AWAITING_CONFIRMATION');

    const persisted = loadProject(writeProj.dir);
    persisted.data.write_policy = { ...persisted.data.write_policy, max_writes_per_run: 99 };
    saveProject(persisted);
    const mismatch = expectV1(
      await runTaskResume({ project: loadProject(writeProj.dir), taskId: 'task-write-reconfirm' }, writeDeps).catch((e) => e),
    );
    expect(mismatch.code).toBe('CONFIG');
    expect(mismatch.reasonCode).toBe('confirmation_hash_mismatch');

    const secondWrite = await runTaskConfirm(
      { project: loadProject(writeProj.dir), taskId: 'task-write-reconfirm', scope: 'write', all: true, approvalRef: 'ref-1', by: 'operator' },
      writeDeps,
    );
    expect(secondWrite.confirmation_refs[0]).not.toBe(firstWrite.confirmation_refs[0]);
    expect(fs.existsSync(path.join(writeProj.dir, secondWrite.confirmation_refs[0]!))).toBe(true);
    const verified = verifyWriteApproval({
      project: loadProject(writeProj.dir),
      projectDir: writeProj.dir,
      taskId: 'task-write-reconfirm',
      approvals: readTaskStatus(writeProj.dir, 'task-write-reconfirm').doc.approvals,
    });
    expect(verified.ok).toBe(true);

    // 用例确认后进入 READY_TO_EXECUTE，策略再次变化时仍可在确认阶段重新签批
    const ready = await runTaskConfirm(
      { project: loadProject(writeProj.dir), taskId: 'task-write-reconfirm', scope: 'cases', all: true, by: 'reviewer' },
      writeDeps,
    );
    expect(ready.state).toBe('READY_TO_EXECUTE');
    const persistedAgain = loadProject(writeProj.dir);
    persistedAgain.data.write_policy = { ...persistedAgain.data.write_policy, max_writes_per_run: 7 };
    saveProject(persistedAgain);
    const readyReconfirm = await runTaskConfirm(
      { project: loadProject(writeProj.dir), taskId: 'task-write-reconfirm', scope: 'write', all: true, approvalRef: 'ref-1', by: 'operator' },
      writeDeps,
    );
    expect(readyReconfirm.state).toBe('READY_TO_EXECUTE');
    expect(readyReconfirm.confirmation_refs[0]).not.toBe(secondWrite.confirmation_refs[0]);
  });

  it('Brain 预算与重试计数落账并在 resume 时续算', async () => {
    const proj = project();
    fs.writeFileSync(
      path.join(proj.dir, 'aitest.yaml'),
      `schema: aitest/config@1
brain:
  max_attempts: 1
  budget:
    max_calls_per_task: 1
    max_tokens_per_task: 200000
    max_cost_usd_per_task: 5
    cost_per_1k_tokens_usd: 0.01
`,
      'utf8',
    );
    const file = writeBundleFile(
      proj.dir,
      bundle({}, { task_id: 'task-budget-cost', autonomy_level: 'L2' }),
      'budget-cost.yaml',
    );
    const stages = stageHandlers();
    const deps: OrchestratorDeps = {
      stages: { ...stages, understand: undefined },
      driver: new FakeCaseDriver({ queries: { '#ok': { visible: true, text: 'ok', count: 1 } } }),
      now: () => NOW,
      sleep: async () => undefined,
    };
    const failed = await runTaskStart({ project: proj, bundlePath: file }, deps).catch((e) => e);
    expect(failed).toBeInstanceOf(V1Error);
    const doc = readTaskStatus(proj.dir, 'task-budget-cost').doc;
    expect(doc.state).toBe('BLOCKED');
    expect(doc.budgets.brain_calls.used).toBe(1);
    expect(doc.budgets.tokens.used).toBeGreaterThan(0);
    expect(doc.budgets.cost_usd.used).toBeGreaterThan(0);
    expect(doc.retries.brain.used).toBe(0);

    // 预算跨 resume 续算：已用满 1 次，再次恢复时被预算拦截
    const limited = expectV1(
      await runTaskResume({ project: proj, taskId: 'task-budget-cost' }, deps).catch((e) => e),
    );
    expect(limited.reasonCode).toBe('brain_calls_exceeded');
    const afterResume = readTaskStatus(proj.dir, 'task-budget-cost').doc;
    expect(afterResume.budgets.brain_calls.used).toBe(1);
    expect(afterResume.blockers.some((item) => item.reason_code === 'brain_calls_exceeded')).toBe(true);

    // HTTP 后端 500 重试：2 次调用，重试计数 1
    const retryProj = project();
    const server = http.createServer((req, res) => {
      req.resume();
      res.statusCode = 500;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ error: { code: 'BRAIN_UNAVAILABLE', message: 'boom', retryable: true } }));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address() as { port: number };
    try {
      fs.writeFileSync(
        path.join(retryProj.dir, 'aitest.yaml'),
        `schema: aitest/config@1
brain:
  backend: http
  base_url: http://127.0.0.1:${address.port}
  token_ref: env:BRAIN_TEST_TOKEN
  max_attempts: 2
  timeout_ms: 5000
`,
        'utf8',
      );
      const retryFile = writeBundleFile(
        retryProj.dir,
        bundle({}, { task_id: 'task-budget-retry', autonomy_level: 'L2' }),
        'budget-retry.yaml',
      );
      const retryOutcome = await runTaskStart(
        { project: retryProj, bundlePath: retryFile },
        { ...deps, env: { ...process.env, BRAIN_TEST_TOKEN: 'test-token' } },
      ).catch((e) => e);
      expect(retryOutcome).toBeInstanceOf(V1Error);
      const retryDoc = readTaskStatus(retryProj.dir, 'task-budget-retry').doc;
      expect(retryDoc.state).toBe('BLOCKED');
      expect(retryDoc.budgets.brain_calls.used).toBe(2);
      expect(retryDoc.retries.brain.used).toBe(1);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('恢复时按账本清理未清理写入、记录游标；清理失败则阻塞', async () => {
    const proj = project();
    const deps = depsWith(stageHandlers());
    const taskId = 'task-ledger-recover';
    expect((await l2Start(proj, taskId)).state).toBe('COMPLETED');
    const { paths } = readTaskWithPaths(proj.dir, taskId);

    const pendingSnapshot = (id: string) => JSON.stringify({
      entries: [
        {
          ledger_id: id,
          case_id: 'tc-1',
          operation: 'data.seed',
          before: null,
          readback: { passed: true },
          cleanup: { attempted: false, ok: true, kind: 'cleanup' },
          status: 'applied',
          residue: false,
          at: NOW.toISOString(),
        },
      ],
      residue: [],
      totals: { writes: 1, cleaned: 0, restored: 0, applied: 1, aborted: 0, residue: 0 },
    });

    // 默认无清理执行器：遗留未清理写入记为残留并阻塞
    fs.writeFileSync(paths.cleanupLedger, pendingSnapshot('ldg-resume'), 'utf8');
    craftState(proj.dir, taskId, 'BLOCKED', 'EXECUTING');
    const failed = expectV1(
      await runTaskResume({ project: proj, taskId }, deps).catch((e) => e),
    );
    expect(failed.code).toBe('BLOCKED');
    expect(failed.reasonCode).toBe('blocked_irreversible');
    const blockedDoc = readTaskStatus(proj.dir, taskId).doc;
    expect(blockedDoc.state).toBe('BLOCKED');
    const checkpointAfterFail = JSON.parse(
      fs.readFileSync(path.join(paths.dir, 'checkpoint.json'), 'utf8'),
    ) as { write_ledger_cursor: number };
    expect(checkpointAfterFail.write_ledger_cursor).toBe(1);

    // 提供清理执行器并成功：恢复继续执行并保留账本条目，游标落盘
    const taskId2 = 'task-ledger-recover-ok';
    expect((await l2Start(proj, taskId2)).state).toBe('COMPLETED');
    const paths2 = readTaskWithPaths(proj.dir, taskId2).paths;
    fs.writeFileSync(paths2.cleanupLedger, pendingSnapshot('ldg-resume-ok'), 'utf8');
    craftState(proj.dir, taskId2, 'BLOCKED', 'EXECUTING');
    const recovered = await runTaskResume(
      { project: proj, taskId: taskId2 },
      { ...deps, cleanupPendingWrite: () => ({ ok: true, message: 'done' }) },
    );
    expect(recovered.state).toBe('COMPLETED');
    const ledgerAfter = CleanupLedger.load(paths2.cleanupLedger);
    expect(ledgerAfter?.list()[0]?.status).toBe('cleaned');
    const finalCheckpoint = JSON.parse(
      fs.readFileSync(path.join(paths2.dir, 'checkpoint.json'), 'utf8'),
    ) as { write_ledger_cursor: number };
    expect(finalCheckpoint.write_ledger_cursor).toBe(1);
  });

  it('aitest.yaml 惰性写入默认配置并透出未知字段警告', async () => {
    const proj = project();
    expect(fs.existsSync(path.join(proj.dir, 'aitest.yaml'))).toBe(false);
    const outcome = await l2Start(proj, 'task-lazy-config');
    expect(outcome.state).toBe('COMPLETED');
    expect(fs.existsSync(path.join(proj.dir, 'aitest.yaml'))).toBe(true);
    const written = fs.readFileSync(path.join(proj.dir, 'aitest.yaml'), 'utf8');
    expect(written).toContain('schema: aitest/config@1');
    expect(fs.existsSync(path.join(proj.dir, 'knowledge', 'v1', 'recipes'))).toBe(true);

    const configFile = path.join(proj.dir, 'warn.yaml');
    fs.writeFileSync(configFile, 'schema: aitest/config@1\nunknown_key: true\n', 'utf8');
    const warnFile = writeBundleFile(
      proj.dir,
      bundle({}, { task_id: 'task-config-warn' }),
      'warn-bundle.yaml',
    );
    const warned = await runTaskStart(
      { project: proj, bundlePath: warnFile, configPath: configFile, dryRun: true },
      depsWith(stageHandlers()),
    );
    expect(warned.warnings?.some((item) => item.includes('unknown_key'))).toBe(true);
  });

  it('P2 动作被 G4 拦截；确认阶段异常落到 BLOCKED 而非悬挂 VALIDATING', async () => {
    const proj = project();
    const p2Case = caseDef('tc-1');
    p2Case.steps = [{ id: 's1', action: 'assert_json', covers: ['ei-1'], timeout_ms: 0 }];
    const p2File = writeBundleFile(
      proj.dir,
      bundle({}, { task_id: 'task-p2-action', autonomy_level: 'L2' }),
      'p2.yaml',
    );
    const p2Error = expectV1(
      await runTaskStart(
        { project: proj, bundlePath: p2File },
        depsWith(stageHandlers({ cases: [p2Case] })),
      ).catch((e) => e),
    );
    expect(p2Error.code).toBe('BLOCKED');
    expect(p2Error.reasonCode).toBe('case_static_invalid');
    const p2Doc = readTaskStatus(proj.dir, 'task-p2-action').doc;
    expect(p2Doc.state).toBe('BLOCKED');
    expect(p2Doc.blockers.length).toBeGreaterThan(0);

    // 通过 G4 但在确认解析阶段失败的用例：确认异常转为 BLOCKED + blocker
    const badTimeout = caseDef('tc-1');
    badTimeout.steps = [
      { id: 's1', action: 'expect_visible', selector: '#ok', covers: ['ei-1'], data_precondition: 'bad' },
    ];
    const badFile = writeBundleFile(
      proj.dir,
      bundle({}, { task_id: 'task-confirm-fail', autonomy_level: 'L2' }),
      'confirm-fail.yaml',
    );
    const confirmError = expectV1(
      await runTaskStart(
        { project: proj, bundlePath: badFile },
        depsWith(stageHandlers({ cases: [badTimeout] })),
      ).catch((e) => e),
    );
    expect(confirmError.code).toBe('CONFIG');
    const badDoc = readTaskStatus(proj.dir, 'task-confirm-fail').doc;
    expect(badDoc.state).toBe('BLOCKED');
    expect(badDoc.blockers.length).toBeGreaterThan(0);
  });

  it('交付五件套缺失时拒绝 COMPLETED；产物路径回填', async () => {
    const proj = project();
    const missingPiece = expectV1(
      await l2Start(
        proj,
        'task-missing-piece',
        {},
        stageHandlers({ skipPieces: ['03-run-results'] }),
      ).catch((e) => e),
    );
    expect(missingPiece.code).toBe('BLOCKED');
    expect(missingPiece.reasonCode).toBe('gate_failed');
    const missingDoc = readTaskStatus(proj.dir, 'task-missing-piece').doc;
    expect(missingDoc.state).toBe('BLOCKED');
    expect(missingDoc.gates.find((gate) => gate.gate_id === 'G6')?.status).toBe('passed');

    const complete = await l2Start(proj, 'task-artifacts');
    expect(complete.state).toBe('COMPLETED');
    const doc = readTaskStatus(proj.dir, 'task-artifacts').doc;
    expect(doc.artifacts.system_model).toBe('tasks/task-artifacts/system-model.json');
    expect(doc.artifacts.test_plan).toBe('tasks/task-artifacts/test-plan.yaml');
    expect(doc.artifacts.cases_dir).toBe('tasks/task-artifacts/cases/draft');
  });
});

describe('orchestrator/engine 确认阶段门禁与迁移接受', () => {
  it('写审批不能绕过计划审批与设计阶段；READY_TO_EXECUTE 前置不满足时回到待确认/阻塞而非 0 用例 COMPLETED', async () => {
    const proj = project({ writeApproved: true });
    const handlers = stageHandlers({ plan: writePlan(), cases: [writeCaseDef()] });
    const deps = depsWith(handlers);
    const file = writeBundleFile(
      proj.dir,
      bundle({}, { task_id: 'task-gate-order', autonomy_level: 'L2', execution_mode: 'readonly_then_write' }),
      'gate-order.yaml',
    );
    const start = await runTaskStart({ project: proj, bundlePath: file }, deps);
    expect(start.state).toBe('AWAITING_CONFIRMATION');
    expect(start.pending_approvals).toEqual(['plan']);

    const earlyWrite = expectV1(
      await runTaskConfirm(
        { project: proj, taskId: 'task-gate-order', scope: 'write', all: true, approvalRef: 'ref-1', by: 'operator' },
        deps,
      ).catch((e) => e),
    );
    expect(earlyWrite.code).toBe('USAGE');
    const earlyCases = expectV1(
      await runTaskConfirm(
        { project: proj, taskId: 'task-gate-order', scope: 'cases', all: true, by: 'reviewer' },
        deps,
      ).catch((e) => e),
    );
    expect(earlyCases.code).toBe('USAGE');
    const stillEarly = readTaskStatus(proj.dir, 'task-gate-order').doc;
    expect(stillEarly.state).toBe('AWAITING_CONFIRMATION');
    expect(stillEarly.approvals.filter((item) => item.approval_type === 'write')).toHaveLength(0);

    // 手工将未完成设计的任务置为 READY_TO_EXECUTE：恢复必须回到待确认，不能 0 用例完成
    craftState(proj.dir, 'task-gate-order', 'READY_TO_EXECUTE', 'AWAITING_CONFIRMATION');
    const guarded = await runTaskResume({ project: proj, taskId: 'task-gate-order' }, deps);
    expect(guarded.state).toBe('AWAITING_CONFIRMATION');
    expect(guarded.pending_approvals).toEqual(['plan']);
    expect(readTaskStatus(proj.dir, 'task-gate-order').doc.state).not.toBe('COMPLETED');

    // 正常顺序：计划确认 → 设计校验 → 用例/写确认 → 执行
    const planConfirm = await runTaskConfirm(
      { project: proj, taskId: 'task-gate-order', scope: 'plan', by: 'reviewer' },
      deps,
    );
    expect(planConfirm.state).toBe('AWAITING_CONFIRMATION');
    expect(planConfirm.next_action).toBe('continue');
    const awaitingCases = await runTaskResume({ project: proj, taskId: 'task-gate-order' }, deps);
    expect(awaitingCases.state).toBe('AWAITING_CONFIRMATION');
    expect(awaitingCases.pending_approvals).toEqual(['tc-write', 'write']);

    // 此时先确认写审批：仍需等待用例人工确认，不能直接 READY
    const writeFirst = await runTaskConfirm(
      { project: proj, taskId: 'task-gate-order', scope: 'write', all: true, approvalRef: 'ref-1', by: 'operator' },
      deps,
    );
    expect(writeFirst.state).toBe('AWAITING_CONFIRMATION');
    expect(writeFirst.next_action).toBe('confirm');
    const casesConfirm = await runTaskConfirm(
      { project: proj, taskId: 'task-gate-order', scope: 'cases', all: true, by: 'reviewer' },
      deps,
    );
    expect(casesConfirm.state).toBe('READY_TO_EXECUTE');
    expect(casesConfirm.next_action).toBe('continue');
  });

  it('计划已确认但用例待确认时再次确认计划不会清空用例待确认项', async () => {
    const proj = project();
    const deps = depsWith(stageHandlers());
    const file = writeBundleFile(proj.dir, bundle({}, { task_id: 'task-plan-pending-cases' }), 'ppc.yaml');
    await runTaskStart({ project: proj, bundlePath: file }, deps);
    await runTaskConfirm({ project: proj, taskId: 'task-plan-pending-cases', scope: 'plan', by: 'reviewer' }, deps);
    const awaiting = await runTaskResume({ project: proj, taskId: 'task-plan-pending-cases' }, deps);
    expect(awaiting.pending_approvals).toEqual(['tc-1']);
    const again = await runTaskConfirm(
      { project: proj, taskId: 'task-plan-pending-cases', scope: 'plan', by: 'reviewer' },
      deps,
    );
    expect(again.state).toBe('AWAITING_CONFIRMATION');
    expect(again.next_action).toBe('confirm');
    const status = readTaskStatus(proj.dir, 'task-plan-pending-cases').data;
    expect(status.pending_approvals).toEqual(['tc-1']);
    expect(status.next_action).toBe('confirm');
  });

  it('迁移草稿在任务确认路径需要显式接受；自动确认不绕过迁移门禁', async () => {
    const proj = project();
    const migrated = caseDef('tc-mig') as unknown as Record<string, unknown>;
    migrated.migration = {
      schema: 'aitest/case-migration@1',
      status: 'draft',
      generated_at: NOW.toISOString(),
      generated_by: 'legacy-migrator',
      source_file: 'cases/legacy/tc-mig.yaml',
      source_sha256: 'a'.repeat(64),
    };
    const deps = depsWith(
      stageHandlers({ cases: [migrated as unknown as ReturnType<typeof caseDef>] }),
    );
    const file = writeBundleFile(
      proj.dir,
      bundle({}, { task_id: 'task-migration', autonomy_level: 'L2' }),
      'migration.yaml',
    );
    const started = await runTaskStart({ project: proj, bundlePath: file }, deps);
    // 迁移草稿不能自动确认，停在用例确认
    expect(started.state).toBe('AWAITING_CONFIRMATION');
    expect(started.pending_approvals).toEqual(['tc-mig']);

    const missingAccept = expectV1(
      await runTaskConfirm(
        { project: proj, taskId: 'task-migration', scope: 'cases', caseIds: ['tc-mig'], by: 'reviewer' },
        deps,
      ).catch((e) => e),
    );
    expect(missingAccept.code).toBe('CONFIG');
    expect(missingAccept.message).toContain('迁移草稿');

    const accepted = await runTaskConfirm(
      {
        project: proj,
        taskId: 'task-migration',
        scope: 'cases',
        caseIds: ['tc-mig'],
        by: 'reviewer',
        acceptMigration: true,
      },
      deps,
    );
    expect(accepted.state).toBe('READY_TO_EXECUTE');
    const confirmation = JSON.parse(
      fs.readFileSync(taskConfirmationPath(proj.dir, 'task-migration', 'tc-mig'), 'utf8'),
    ) as { migration?: { accepted_by: string } };
    expect(confirmation.migration?.accepted_by).toBe('reviewer');
  });

  it('destructive 写入不视为待清理；pendingEntries 仅包含真正待清理项', async () => {
    const { CleanupLedger } = await import('../../../src/execute/cleanupLedger.js');
    const ledger = new CleanupLedger();
    const run = {
      run_id: 'run-destructive',
      kind: 'apply',
      project: 'demo',
      started_at: NOW.toISOString(),
      finished_at: NOW.toISOString(),
      status: 'passed',
      summary: { total: 1, passed: 1, failed: 0, blocked: 0 },
      steps: [],
      blockers: [],
      evidence_dir: '',
      audit_file: '',
      write: {
        authorized: true,
        auth_ref: null,
        environment: 'local',
        scope: 'data',
        max_writes_per_run: 10,
        writes: 1,
        rollback_mode: 'auto',
        actions: [
          {
            step_id: 's1',
            operation: 'config.purge',
            scope: 'config',
            url: 'http://demo.test/api/purge',
            readback: { passed: true, values: {} },
            destructive: true,
            at: NOW.toISOString(),
          },
        ],
        cleanup: { ok: true, attempted: 0, records: [], residue: [] },
      },
    } as unknown as Parameters<typeof ledger.recordRunResult>[1];
    const entries = ledger.recordRunResult('tc-destructive', run);
    expect(entries).toHaveLength(1);
    expect(entries[0]?.cleanup_required).toBe(false);
    expect(entries[0]?.cleanup.message).toBe('不可逆操作无需清理');
    expect(ledger.pendingEntries()).toEqual([]);
    const result = await ledger.cleanupPending();
    expect(result).toEqual({ attempted: false, ok: true, residue: [] });
  });
});

describe('orchestrator/engine design plan mutation', () => {
  it('设计阶段向计划追加合成测试点时持久化计划并续签自动审批', async () => {
    const proj = project();
    const handlers = stageHandlers({ cases: [caseDef('tc-1')] });
    const baseDesign = handlers.design!;
    handlers.design = async (context) => {
      const result = await baseDesign(context);
      context.plan.test_points.push({
        ...context.plan.test_points[0]!,
        test_point_id: 'tp-legacy-added',
        title: '合成测试点',
        kind: 'exploratory',
        method: 'scenario',
        risk_score: 5,
        needs_write: false,
        capability_requirements: [],
      });
      context.plan.strategy.phases[0]!.test_point_ids.push('tp-legacy-added');
      return result;
    };
    const outcome = await l2Start(proj, 'task-plan-mutate', {}, handlers);
    expect(outcome.state).toBe('COMPLETED');
    const { paths } = readTaskWithPaths(proj.dir, 'task-plan-mutate');
    const planText = fs.readFileSync(path.join(paths.dir, 'test-plan.yaml'), 'utf8');
    expect(planText).toContain('tp-legacy-added');
    const doc = readTaskStatus(proj.dir, 'task-plan-mutate').doc;
    expect(doc.approvals.some((item) => item.approval_type === 'plan')).toBe(true);
  });

  it('人工计划审批在计划被设计阶段更新后失效并要求重新确认', async () => {
    const proj = project();
    const handlers = stageHandlers({ cases: [caseDef('tc-1')] });
    const baseDesign = handlers.design!;
    handlers.design = async (context) => {
      const result = await baseDesign(context);
      context.plan.test_points.push({
        ...context.plan.test_points[0]!,
        test_point_id: 'tp-legacy-human',
        title: '合成测试点',
        kind: 'exploratory',
        method: 'scenario',
        risk_score: 5,
        needs_write: false,
        capability_requirements: [],
      });
      context.plan.strategy.phases[0]!.test_point_ids.push('tp-legacy-human');
      return result;
    };
    const deps = depsWith(handlers);
    const file = writeBundleFile(
      proj.dir,
      bundle({}, { task_id: 'task-plan-mutate-l1', autonomy_level: 'L1' }),
      'plan-mutate-l1.yaml',
    );
    const started = await runTaskStart({ project: proj, bundlePath: file }, deps);
    expect(started.state).toBe('AWAITING_CONFIRMATION');
    expect(started.pending_approvals).toEqual(['plan']);

    await runTaskConfirm(
      { project: proj, taskId: 'task-plan-mutate-l1', scope: 'plan', by: 'reviewer' },
      deps,
    );
    const afterDesign = await runTaskResume({ project: proj, taskId: 'task-plan-mutate-l1' }, deps);
    expect(afterDesign.state).toBe('AWAITING_CONFIRMATION');
    expect(afterDesign.pending_approvals).toEqual(expect.arrayContaining(['plan', 'tc-1']));
    expect(
      fs.readFileSync(
        path.join(readTaskWithPaths(proj.dir, 'task-plan-mutate-l1').paths.dir, 'test-plan.yaml'),
        'utf8',
      ),
    ).toContain('tp-legacy-human');

    await runTaskConfirm(
      { project: proj, taskId: 'task-plan-mutate-l1', scope: 'plan', by: 'reviewer' },
      deps,
    );
    await runTaskConfirm(
      { project: proj, taskId: 'task-plan-mutate-l1', scope: 'cases', caseIds: ['tc-1'], by: 'reviewer' },
      deps,
    );
    const done = await runTaskResume({ project: proj, taskId: 'task-plan-mutate-l1' }, deps);
    expect(done.state).toBe('COMPLETED');
  });
});
