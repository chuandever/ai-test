import fs from 'node:fs';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { V1Error } from '../../../src/contracts/errors.js';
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
import { cleanup, createTestProject, FakeCaseDriver } from '../../helpers.js';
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
    for (const state of ['INTAKEN', 'MODEL_READY', 'PLANNING', 'DESIGNING', 'JUDGING', 'DELIVERING'] as const) {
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
    const understandOnly = { understand: full.understand! };
    const planMissing = expectV1(
      await l2Start(proj, 'task-no-plan', {}, understandOnly as never).catch((e) => e),
    );
    expect(planMissing.code).toBe('FAILED');
    expect(planMissing.reasonCode).toBe('internal_error');
    const state = readTaskStatus(proj.dir, 'task-no-plan').doc.state;
    expect(state).toBe('FAILED');

    const understandAndPlan = { understand: full.understand!, plan: full.plan! };
    const designMissing = expectV1(
      await l2Start(proj, 'task-no-design', {}, understandAndPlan as never).catch((e) => e),
    );
    expect(designMissing.code).toBe('FAILED');

    const noDeliver = { understand: full.understand!, plan: full.plan!, design: full.design! };
    const deliverMissing = expectV1(
      await l2Start(proj, 'task-no-deliver', {}, noDeliver as never).catch((e) => e),
    );
    expect(deliverMissing.code).toBe('FAILED');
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
      fs.readFileSync(path.join(autoProj.dir, 'cases', 'confirmations', 'tc-1.json'), 'utf8'),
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
    expect(withResidue.cleanup).toEqual({
      attempted: true,
      ok: false,
      residue: [{ ledger_id: 'ldg-1', case_id: 'tc-1', operation: 'data.seed', reason: '清理失败' }],
    });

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
    fs.rmSync(path.join(proj.dir, 'cases', 'confirmations', 'tc-1.json'), { force: true });
    craftState(proj.dir, taskId, 'BLOCKED', 'DESIGNING');
    const designingPending = await runTaskResume({ project: proj, taskId }, deps);
    expect(designingPending.pending_approvals).toEqual(['tc-1']);
    fs.rmSync(path.join(proj.dir, 'cases', 'confirmations', 'tc-1.json'), { force: true });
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

    fs.rmSync(path.join(proj.dir, 'cases', 'confirmations', 'tc-1.json'), { force: true });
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
