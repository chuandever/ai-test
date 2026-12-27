import fs from 'node:fs';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { V1Error } from '../../../src/contracts/errors.js';
import { loadCapabilities } from '../../../src/core/capability.js';
import { loadProject, saveProject } from '../../../src/core/project.js';
import type { OrchestratorDeps } from '../../../src/orchestrator/engine.js';
import {
  readTaskStatus,
  readTaskWithPaths,
  runTaskCancel,
  runTaskConfirm,
  runTaskResume,
  runTaskStart,
} from '../../../src/orchestrator/index.js';
import { acquireTaskLock } from '../../../src/orchestrator/lock.js';
import { writeCancelRequest } from '../../../src/orchestrator/cancelRequest.js';
import type { LoadedProject, WritePlan, WritePlanStep } from '../../../src/types.js';
import { cleanup, createTestProject, FakeCaseDriver, FakeWriteDriver } from '../../helpers.js';
import {
  bundle,
  caseDef,
  quickAdapter,
  stageHandlers,
  writeBundleFile,
  writeCaseDef,
  writePlan,
  ITEMS_VERIFY_CAPABILITY,
} from './helpers.js';

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length > 0) {
    cleanup(dirs.pop() as string);
  }
});

function writableProject(): LoadedProject {
  const project = createTestProject({ baseUrl: 'http://127.0.0.1:4173' });
  dirs.push(path.dirname(path.dirname(project.dir)));
  project.data.write_policy = {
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
  saveProject(project);
  const capDir = path.join(project.dir, 'capabilities');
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
  readback:
    path: /api/items/\${result.id}
    exists: false
`,
    'utf8',
  );
  fs.writeFileSync(path.join(capDir, 'items-verify.yaml'), ITEMS_VERIFY_CAPABILITY, 'utf8');
  return loadProject(project.dir);
}

function memoryDriver(options: { failCleanup?: boolean; onRequest?: () => void } = {}): FakeWriteDriver {
  const items = new Map<number, { id: number; name: string }>();
  return new FakeWriteDriver((request) => {
    options.onRequest?.();
    const url = new URL(request.url, 'http://demo.test');
    if (url.pathname === '/api/items' && request.method === 'POST') {
      const body = (request.body ?? {}) as Record<string, unknown>;
      const item = { id: 1, name: String(body.name ?? '') };
      items.set(item.id, item);
      return { status: 201, body: item };
    }
    if (url.pathname === '/api/items/1') {
      if (request.method === 'GET') {
        const item = items.get(1);
        return { status: item ? 200 : 404, body: item ?? {} };
      }
      if (request.method === 'DELETE') {
        if (options.failCleanup === true) {
          return { status: 500, body: { error: 'failed' } };
        }
        items.delete(1);
        return { status: 204, body: '' };
      }
    }
    return { status: 404, body: {} };
  });
}

function planExecution(project: LoadedProject, driver: FakeWriteDriver) {
  const steps: WritePlanStep[] = [
    {
      id: 'create-1',
      action: 'seed',
      capability: 'items.create',
      input: { name: '新项' },
      handle: 'h1',
    },
  ];
  const plan: WritePlan = {
    id: 'write-plan-tc-write',
    title: '写计划',
    read_only: false,
    environment: 'local',
    scope: 'data',
    approval_ref: 'ref-1',
    steps,
  };
  return {
    plan,
    planFile: 'plans/write.yaml',
    capabilities: loadCapabilities(project),
    driver,
    environment: project.data.environments[0]!,
  };
}

function twoStepPlanExecution(project: LoadedProject, driver: FakeWriteDriver) {
  const steps: WritePlanStep[] = [
    {
      id: 'create-1',
      action: 'seed',
      capability: 'items.create',
      input: { name: '新项一' },
      handle: 'h1',
    },
    {
      id: 'create-2',
      action: 'seed',
      capability: 'items.create',
      input: { name: '新项二' },
      handle: 'h2',
    },
  ];
  const plan: WritePlan = {
    id: 'write-plan-tc-write',
    title: '两步写计划',
    read_only: false,
    environment: 'local',
    scope: 'data',
    approval_ref: 'ref-1',
    steps,
  };
  return {
    plan,
    planFile: 'plans/write-two-step.yaml',
    capabilities: loadCapabilities(project),
    driver,
    environment: project.data.environments[0]!,
  };
}

function baseDeps(): OrchestratorDeps {
  return {
    stages: stageHandlers({ plan: writePlan(), cases: [writeCaseDef()] }),
    driver: new FakeCaseDriver({
      queries: { '#ok': { visible: true, text: 'ok', count: 1 } },
    }),
    adapter: quickAdapter(),
  };
}

async function prepareWriteTask(project: LoadedProject, taskId: string): Promise<void> {
  const deps = baseDeps();
  const file = writeBundleFile(
    project.dir,
    bundle({}, { task_id: taskId, autonomy_level: 'L2', execution_mode: 'readonly_then_write' }),
    `${taskId}.yaml`,
  );
  const started = await runTaskStart({ project, bundlePath: file }, deps);
  expect(started.pending_approvals).toEqual(['plan']);
  await runTaskConfirm({ project, taskId, scope: 'plan', by: 'reviewer' }, deps);
  const awaiting = await runTaskResume({ project, taskId }, deps);
  expect(awaiting.pending_approvals).toEqual(['tc-write', 'write']);
  await runTaskConfirm(
    { project, taskId, scope: 'write', all: true, approvalRef: 'ref-1', by: 'operator' },
    deps,
  );
  const ready = await runTaskConfirm(
    { project, taskId, scope: 'cases', all: true, by: 'reviewer' },
    deps,
  );
  expect(ready.state).toBe('READY_TO_EXECUTE');
}

function craftExecuting(project: LoadedProject, taskId: string): void {
  const { paths } = readTaskWithPaths(project.dir, taskId);
  const taskFile = path.join(paths.dir, 'task.json');
  const doc = JSON.parse(fs.readFileSync(taskFile, 'utf8')) as {
    state: string;
    stages: Record<string, { status: string }>;
    checkpoint?: { last_safe_state: string; checkpoint_path: string; artifact_hashes: unknown[] };
  };
  doc.state = 'EXECUTING';
  doc.stages.execute = { ...(doc.stages.execute as Record<string, unknown>), status: 'running' } as never;
  if (doc.checkpoint) {
    doc.checkpoint.last_safe_state = 'EXECUTING';
  }
  fs.writeFileSync(taskFile, JSON.stringify(doc, null, 2), 'utf8');
  const checkpointFile = path.join(paths.dir, 'checkpoint.json');
  const checkpoint = JSON.parse(fs.readFileSync(checkpointFile, 'utf8')) as {
    last_safe_state: string;
  };
  checkpoint.last_safe_state = 'EXECUTING';
  fs.writeFileSync(checkpointFile, JSON.stringify(checkpoint, null, 2), 'utf8');
}

function residueLedgerFile(project: LoadedProject, taskId: string): string {
  const { paths } = readTaskWithPaths(project.dir, taskId);
  fs.writeFileSync(
    paths.cleanupLedger,
    JSON.stringify(
      {
        schema: 'aitest/cleanup-ledger@1',
        entries: [
          {
            ledger_id: 'ldg-residue',
            case_id: 'tc-write',
            operation: 'data.seed',
            before: null,
            readback: { passed: true },
            cleanup: { attempted: true, ok: false, kind: 'cleanup', message: '清理失败' },
            status: 'residue',
            residue: true,
            residue_reason: '清理失败',
            at: new Date().toISOString(),
          },
        ],
        residue: [
          {
            ledger_id: 'ldg-residue',
            case_id: 'tc-write',
            operation: 'data.seed',
            reason: '清理失败',
          },
        ],
        totals: { writes: 1, cleaned: 0, restored: 0, applied: 1, aborted: 0, residue: 1 },
      },
      null,
      2,
    ),
    'utf8',
  );
  return paths.cleanupLedger;
}

function expectV1(error: unknown): V1Error {
  expect(error).toBeInstanceOf(V1Error);
  return error as V1Error;
}

describe('orchestrator 写阶段取消与恢复协议', () => {

  it('写任务正常完成：生成 write-closure 与 task.json.cleanup，无取消时不含 cancellation', async () => {
    const project = writableProject();
    const taskId = 'task-write-complete';
    await prepareWriteTask(project, taskId);
    const resumed = await runTaskResume(
      { project, taskId },
      { ...baseDeps(), writePlanFor: () => planExecution(project, memoryDriver()) },
    );
    expect(resumed.state).toBe('COMPLETED');
    const { doc, paths } = readTaskWithPaths(project.dir, taskId);
    expect(doc.state).toBe('COMPLETED');
    expect(doc.cancellation).toBeUndefined();
    expect(doc.cleanup).toMatchObject({
      attempted: 1,
      ok: 1,
      residue: 0,
      pending: 0,
      residue_items: [],
      readback: {
        entries_total: 1,
        entries_passed: 1,
        post_cleanup_total: 0,
        post_cleanup_passed: 0,
      },
      ledger_ref: `tasks/${taskId}/cleanup-ledger.json`,
    });
    expect(doc.artifacts.write_closure).toBe(`tasks/${taskId}/write-closure.json`);
    const closure = JSON.parse(
      fs.readFileSync(path.join(paths.dir, 'write-closure.json'), 'utf8'),
    ) as {
      cases: Array<{ case_id: string; completed: boolean; status: string }>;
      cleanup: { attempted: number; ok: number; residue: number; pending: number };
      readback: { entries_total: number; entries_passed: number };
      cancel?: unknown;
      resume?: unknown;
    };
    expect(closure.cases).toEqual([
      expect.objectContaining({ case_id: 'tc-write', completed: true, status: 'passed' }),
    ]);
    expect(closure.cleanup).toEqual({ attempted: 1, ok: 1, residue: 0, pending: 0 });
    expect(closure.readback).toMatchObject({ entries_total: 1, entries_passed: 1 });
    expect(closure.cancel).toBeUndefined();
    expect(closure.resume).toBeUndefined();
  });

  it('默认取消（无活动执行器）无残留：CANCELLED，写 cancellation/cleanup 与空 closure', async () => {
    const project = writableProject();
    const taskId = 'task-idle-cancel';
    await prepareWriteTask(project, taskId);
    const deps = baseDeps();
    const outcome = await runTaskCancel({ project, taskId, reason: '范围调整' }, deps);
    expect(outcome.state).toBe('CANCELLED');
    expect(outcome.cleanup).toEqual({ attempted: false, ok: true, residue: [] });
    expect(outcome.cancellation).toEqual({ requested: true, mode: 'cancel' });
    expect(outcome.cleanup_summary).toMatchObject({
      attempted: 0,
      ok: 0,
      residue: 0,
      pending: 0,
      residue_items: [],
      readback: {
        entries_total: 0,
        entries_passed: 0,
        post_cleanup_total: 0,
        post_cleanup_passed: 0,
      },
    });
    const { doc, paths } = readTaskWithPaths(project.dir, taskId);
    expect(doc.state).toBe('CANCELLED');
    expect(doc.status_reason).toContain('范围调整');
    expect(doc.cancellation).toMatchObject({
      mode: 'cancel',
      reason: '范围调整',
      outcome: 'cancelled',
    });
    expect(doc.cancellation?.requested_at).toBe(doc.cancellation?.resolved_at);
    expect(doc.cleanup).toEqual(outcome.cleanup_summary);
    expect(doc.artifacts.write_closure).toBe(`tasks/${taskId}/write-closure.json`);
    const closure = JSON.parse(fs.readFileSync(path.join(paths.dir, 'write-closure.json'), 'utf8')) as {
      cases: unknown[];
      cancel: { mode: string; reason: string };
      cleanup: { attempted: number };
      readback: { post_cleanup_total: number };
    };
    expect(closure.cases).toEqual([]);
    expect(closure.cancel).toMatchObject({ mode: 'cancel', reason: '范围调整' });
    expect(closure.cleanup.attempted).toBe(0);
    expect(closure.readback.post_cleanup_total).toBe(0);

    // 终态任务重复默认取消幂等；--resumable 拒绝
    const again = await runTaskCancel({ project, taskId }, deps);
    expect(again.state).toBe('CANCELLED');
    const resumable = expectV1(
      await runTaskCancel({ project, taskId, resumable: true }, deps).catch((error) => error),
    );
    expect(resumable.code).toBe('USAGE');
    expect(resumable.reasonCode).toBe('invalid_argument');
    const resume = expectV1(
      await runTaskResume({ project, taskId }, deps).catch((error) => error),
    );
    expect(resume.code).toBe('USAGE');
  });

  it('默认取消（无活动执行器）有残留：BLOCKED + blocked_irreversible 且 cancellation.outcome=residue', async () => {
    const project = writableProject();
    const taskId = 'task-idle-residue';
    await prepareWriteTask(project, taskId);
    residueLedgerFile(project, taskId);
    const outcome = await runTaskCancel({ project, taskId }, baseDeps());
    expect(outcome.state).toBe('BLOCKED');
    expect(outcome.cleanup.ok).toBe(false);
    expect(outcome.cleanup.residue).toEqual([
      expect.objectContaining({ ledger_id: 'ldg-residue', reason: '清理失败' }),
    ]);
    expect(outcome.cleanup_summary).toMatchObject({
      residue: 1,
      pending: 0,
      residue_items: [expect.objectContaining({ ledger_id: 'ldg-residue' })],
    });
    const { doc, paths } = readTaskWithPaths(project.dir, taskId);
    expect(doc.state).toBe('BLOCKED');
    expect(doc.blockers).toEqual([
      expect.objectContaining({
        code: 'blocked:irreversible',
        category: 'irreversible',
        reason_code: 'blocked_irreversible',
      }),
    ]);
    expect(doc.cancellation).toMatchObject({ mode: 'cancel', outcome: 'residue' });
    expect(doc.cleanup).toEqual(outcome.cleanup_summary);
    const closure = JSON.parse(fs.readFileSync(path.join(paths.dir, 'write-closure.json'), 'utf8')) as {
      residue: unknown[];
      cleanup: { residue: number };
      cancel: { mode: string };
    };
    expect(closure.residue).toHaveLength(1);
    expect(closure.cleanup.residue).toBe(1);
    expect(closure.cancel.mode).toBe('cancel');
  });

  it('--resumable 前置：只读任务、未进入执行阶段与终态一律 USAGE/invalid_argument', async () => {
    const readonlyProject = createTestProject({ baseUrl: 'http://127.0.0.1:4173' });
    dirs.push(path.dirname(path.dirname(readonlyProject.dir)));
    const readonlyDeps: OrchestratorDeps = {
      stages: stageHandlers(),
      driver: new FakeCaseDriver({ queries: { '#ok': { visible: true, text: 'ok', count: 1 } } }),
      adapter: quickAdapter(),
    };
    const readonlyFile = writeBundleFile(
      readonlyProject.dir,
      bundle({}, { task_id: 'task-ro', autonomy_level: 'L2' }),
      'ro.yaml',
    );
    await runTaskStart({ project: readonlyProject, bundlePath: readonlyFile }, readonlyDeps);
    const noWrite = expectV1(
      await runTaskCancel(
        { project: readonlyProject, taskId: 'task-ro', resumable: true },
        readonlyDeps,
      ).catch((error) => error),
    );
    expect(noWrite.code).toBe('USAGE');
    expect(noWrite.reasonCode).toBe('invalid_argument');

    const project = writableProject();
    const taskId = 'task-pre-exec';
    const file = writeBundleFile(
      project.dir,
      bundle({}, { task_id: taskId, autonomy_level: 'L2', execution_mode: 'readonly_then_write' }),
      `${taskId}.yaml`,
    );
    await runTaskStart({ project, bundlePath: file }, baseDeps());
    const awaiting = await runTaskConfirm({ project, taskId, scope: 'plan', by: 'reviewer' }, baseDeps());
    expect(awaiting.state).toBe('AWAITING_CONFIRMATION');
    const notStarted = expectV1(
      await runTaskCancel({ project, taskId, resumable: true }, baseDeps()).catch((error) => error),
    );
    expect(notStarted.code).toBe('USAGE');
    expect(notStarted.reasonCode).toBe('invalid_argument');
    expect(notStarted.details).toMatchObject({ execute_stage: 'pending' });

    // 只读任务完成后默认取消与 --resumable 均拒绝
    const { paths } = readTaskWithPaths(readonlyProject.dir, 'task-ro');
    const taskFile = path.join(paths.dir, 'task.json');
    const completed = JSON.parse(fs.readFileSync(taskFile, 'utf8')) as { state: string };
    expect(completed.state).toBe('COMPLETED');
    const cancelled = expectV1(
      await runTaskCancel({ project: readonlyProject, taskId: 'task-ro' }, readonlyDeps).catch(
        (error) => error,
      ),
    );
    expect(cancelled.code).toBe('USAGE');
    const resumableCompleted = expectV1(
      await runTaskCancel(
        { project: readonlyProject, taskId: 'task-ro', resumable: true },
        readonlyDeps,
      ).catch((error) => error),
    );
    expect(resumableCompleted.code).toBe('USAGE');
    expect(resumableCompleted.reasonCode).toBe('invalid_argument');
    // FAILED 终态同拒绝
    fs.writeFileSync(taskFile, JSON.stringify({ ...completed, state: 'FAILED' }, null, 2), 'utf8');
    const failedTerminal = expectV1(
      await runTaskCancel(
        { project: readonlyProject, taskId: 'task-ro', resumable: true },
        readonlyDeps,
      ).catch((error) => error),
    );
    expect(failedTerminal.code).toBe('USAGE');
  });

  it('--resumable（无活动执行器）无残留：BLOCKED + blocked:tool，resume 后可恢复并刷新 closure.resume', async () => {
    const project = writableProject();
    const taskId = 'task-resume-idle';
    await prepareWriteTask(project, taskId);
    craftExecuting(project, taskId);
    const deps = baseDeps();
    const stopped = await runTaskCancel({ project, taskId, resumable: true }, deps);
    expect(stopped.state).toBe('BLOCKED');
    expect(stopped.cleanup).toEqual({ attempted: false, ok: true, residue: [] });
    expect(stopped.cancellation).toEqual({ requested: true, mode: 'resumable' });
    const { doc, paths } = readTaskWithPaths(project.dir, taskId);
    expect(doc.state).toBe('BLOCKED');
    expect(doc.blockers).toEqual([
      { code: 'blocked:tool', category: 'tool', message: '写阶段已取消（可恢复）' },
    ]);
    expect(doc.cancellation).toMatchObject({
      mode: 'resumable',
      outcome: 'resumable_stop',
    });
    expect(doc.status_reason).toContain('写阶段取消（可恢复）');
    expect(doc.cleanup).toEqual(stopped.cleanup_summary);
    expect(doc.checkpoint?.last_safe_state).toBe('EXECUTING');

    const resumed = await runTaskResume(
      { project, taskId },
      { ...deps, writePlanFor: () => planExecution(project, memoryDriver()) },
    );
    expect(resumed.state).toBe('COMPLETED');
    const after = readTaskStatus(project.dir, taskId).doc;
    expect(after.state).toBe('COMPLETED');
    expect(after.cleanup).toMatchObject({ residue: 0, pending: 0, attempted: 1, ok: 1 });
    const closure = JSON.parse(
      fs.readFileSync(path.join(paths.dir, 'write-closure.json'), 'utf8'),
    ) as {
      cases: Array<{ case_id: string; completed: boolean; status: string }>;
      resume: { final_state: string; completed_before: number; remaining_cases: string[] };
      cleanup: { attempted: number; ok: number; residue: number; pending: number };
      readback: { entries_total: number; entries_passed: number };
      cancel: { mode: string };
    };
    expect(closure.cases).toEqual([
      expect.objectContaining({ case_id: 'tc-write', completed: true, status: 'passed' }),
    ]);
    expect(closure.resume).toMatchObject({
      final_state: 'COMPLETED',
      completed_before: 0,
      remaining_cases: ['tc-write'],
    });
    expect(closure.cancel.mode).toBe('resumable');
    expect(closure.cleanup).toEqual({ attempted: 1, ok: 1, residue: 0, pending: 0 });
    expect(closure.readback).toMatchObject({ entries_total: 1, entries_passed: 1 });
  });

  it('活动执行器：默认取消写 cancel.request.json 返回 CANCEL_REQUESTED，执行器收口为 CANCELLED', async () => {
    const project = writableProject();
    const taskId = 'task-active-cancel';
    await prepareWriteTask(project, taskId);
    const { paths } = readTaskWithPaths(project.dir, taskId);
    const lock = acquireTaskLock(paths.dir, taskId);
    try {
      const requested = await runTaskCancel({ project, taskId, reason: '外部要求' }, baseDeps());
      expect(requested.state).toBe('CANCEL_REQUESTED');
      expect(requested.cancellation).toEqual({
        requested: true,
        mode: 'cancel',
        request_ref: `tasks/${taskId}/cancel.request.json`,
      });
      const requestFile = path.join(paths.dir, 'cancel.request.json');
      expect(fs.existsSync(requestFile)).toBe(true);
      const request = JSON.parse(fs.readFileSync(requestFile, 'utf8')) as {
        schema: string;
        mode: string;
        reason: string;
      };
      expect(request).toMatchObject({
        schema: 'aitest/cancel-request@1',
        mode: 'cancel',
        reason: '外部要求',
      });
      expect(readTaskStatus(project.dir, taskId).doc.state).toBe('READY_TO_EXECUTE');
    } finally {
      lock.release();
    }
    const deps = baseDeps();
    const settled = await runTaskResume(
      { project, taskId },
      { ...deps, writePlanFor: () => planExecution(project, memoryDriver()) },
    );
    expect(settled.state).toBe('CANCELLED');
    expect(fs.existsSync(path.join(paths.dir, 'cancel.request.json'))).toBe(false);
    const doc = readTaskStatus(project.dir, taskId).doc;
    expect(doc.state).toBe('CANCELLED');
    expect(doc.cancellation).toMatchObject({ mode: 'cancel', outcome: 'cancelled', reason: '外部要求' });
    const closure = JSON.parse(
      fs.readFileSync(path.join(paths.dir, 'write-closure.json'), 'utf8'),
    ) as {
      cases: Array<{ completed: boolean; status: string }>;
      cancel: { requested_at: string; mode: string; reason: string };
    };
    expect(closure.cases).toHaveLength(1);
    expect(closure.cases[0]?.completed).toBe(false);
    expect(closure.cases[0]?.status).toBe('blocked');
    expect(closure.cancel).toMatchObject({ mode: 'cancel', reason: '外部要求' });
  });

  it('活动执行器 --resumable：CANCEL_REQUESTED 后执行器收口 BLOCKED，resume 重跑并保留两条 cases（失败一次+完成一次）', async () => {
    const project = writableProject();
    const taskId = 'task-active-resumable';
    await prepareWriteTask(project, taskId);
    craftExecuting(project, taskId);
    const { paths } = readTaskWithPaths(project.dir, taskId);
    const lock = acquireTaskLock(paths.dir, taskId);
    try {
      const requested = await runTaskCancel(
        { project, taskId, resumable: true, reason: '可恢复停止' },
        baseDeps(),
      );
      expect(requested.state).toBe('CANCEL_REQUESTED');
      expect(requested.cancellation).toEqual({
        requested: true,
        mode: 'resumable',
        request_ref: `tasks/${taskId}/cancel.request.json`,
      });
      const request = JSON.parse(
        fs.readFileSync(path.join(paths.dir, 'cancel.request.json'), 'utf8'),
      ) as { mode: string; requested_at: string };
      expect(request.mode).toBe('resumable');
    } finally {
      lock.release();
    }
    const deps = baseDeps();
    const stopped = expectV1(
      await runTaskResume(
        { project, taskId },
        { ...deps, writePlanFor: () => planExecution(project, memoryDriver()) },
      ).catch((error) => error),
    );
    expect(stopped.code).toBe('BLOCKED');
    expect(stopped.reasonCode).toBe('blocked_tool');
    const blocked = readTaskStatus(project.dir, taskId).doc;
    expect(blocked.state).toBe('BLOCKED');
    expect(blocked.blockers).toEqual([
      { code: 'blocked:tool', category: 'tool', message: '写阶段已取消（可恢复）' },
    ]);
    expect(blocked.cancellation).toMatchObject({ mode: 'resumable', outcome: 'resumable_stop' });
    expect(blocked.checkpoint?.last_safe_state).toBe('EXECUTING');
    expect(fs.existsSync(path.join(paths.dir, 'cancel.request.json'))).toBe(false);
    const closureAfterStop = JSON.parse(
      fs.readFileSync(path.join(paths.dir, 'write-closure.json'), 'utf8'),
    ) as {
      cases: Array<{ case_id: string; completed: boolean; status: string }>;
      cancel: { requested_at: string; mode: string; reason: string };
    };
    expect(closureAfterStop.cases).toEqual([
      expect.objectContaining({ case_id: 'tc-write', completed: false, status: 'blocked' }),
    ]);
    expect(closureAfterStop.cancel).toMatchObject({ mode: 'resumable', reason: '可恢复停止' });

    const resumed = await runTaskResume(
      { project, taskId },
      { ...deps, writePlanFor: () => planExecution(project, memoryDriver()) },
    );
    expect(resumed.state).toBe('COMPLETED');
    const closure = JSON.parse(
      fs.readFileSync(path.join(paths.dir, 'write-closure.json'), 'utf8'),
    ) as {
      cases: Array<{ completed: boolean; status: string; run_id: string }>;
      resume: { final_state: string; completed_before: number; remaining_cases: string[] };
      cleanup: { attempted: number; ok: number; residue: number; pending: number };
      readback: { entries_total: number; entries_passed: number };
    };
    expect(closure.cases).toHaveLength(2);
    expect(closure.cases.filter((item) => item.completed === false)).toHaveLength(1);
    expect(closure.cases.filter((item) => item.completed === true)).toHaveLength(1);
    expect(closure.cases[1]?.status).toBe('passed');
    expect(closure.resume).toMatchObject({
      final_state: 'COMPLETED',
      completed_before: 0,
      remaining_cases: ['tc-write'],
    });
    // 仅新运行的写/清理记账本条目应完成清理（旧中断运行在写前取消，无账本条目）
    expect(closure.cleanup).toEqual({ attempted: 1, ok: 1, residue: 0, pending: 0 });
    expect(closure.readback).toMatchObject({ entries_total: 1, entries_passed: 1 });
  });

  it('取消后清理阶段残留：执行器收口 BLOCKED + blocked_irreversible，closure.residue 记录残留', async () => {
    const project = writableProject();
    const taskId = 'task-active-residue';
    await prepareWriteTask(project, taskId);
    const { paths } = readTaskWithPaths(project.dir, taskId);
    // 写请求之后在下一步边界前写入可恢复取消请求；清理阶段 DELETE 失败产生残留
    let cancelWritten = false;
    const driver = memoryDriver({
      failCleanup: true,
      onRequest: () => {
        if (!cancelWritten) {
          cancelWritten = true;
          writeCancelRequest(paths.dir, {
            taskId,
            mode: 'resumable',
            reason: '中途取消但清理失败',
          });
        }
      },
    });
    const stopped = expectV1(
      await runTaskResume(
        { project, taskId },
        { ...baseDeps(), writePlanFor: () => planExecution(project, driver) },
      ).catch((error) => error),
    );
    expect(stopped.code).toBe('BLOCKED');
    expect(stopped.reasonCode).toBe('blocked_irreversible');
    const doc = readTaskStatus(project.dir, taskId).doc;
    expect(doc.state).toBe('BLOCKED');
    expect(doc.blockers.some((item) => item.reason_code === 'blocked_irreversible')).toBe(true);
    expect(doc.cancellation).toMatchObject({ mode: 'resumable', outcome: 'residue' });
    expect(doc.cleanup?.residue).toBeGreaterThan(0);
    const closure = JSON.parse(
      fs.readFileSync(path.join(paths.dir, 'write-closure.json'), 'utf8'),
    ) as {
      residue: Array<{ ledger_id: string }>;
      cleanup: { residue: number };
    };
    expect(closure.cleanup.residue).toBeGreaterThan(0);
    expect(closure.residue.length).toBeGreaterThan(0);
  });


  it('resume 复核：v2 审批校验环境与能力哈希，旧审批 legacy 跳过；复核失败不执行写', async () => {
    const project = writableProject();
    const taskId = 'task-resume-recheck';
    await prepareWriteTask(project, taskId);
    const { paths, doc } = readTaskWithPaths(project.dir, taskId);
    const writeRecord = doc.approvals.find((item) => item.approval_type === 'write');
    expect(writeRecord).toBeDefined();
    const approvalFile = path.resolve(project.dir, writeRecord!.approval_ref);
    const original = JSON.parse(fs.readFileSync(approvalFile, 'utf8')) as Record<string, unknown>;
    const deps = baseDeps();
    let writeCalls = 0;
    const writePlanFor = () => {
      writeCalls += 1;
      return planExecution(project, memoryDriver());
    };
    // 将任务置于执行阶段中段（BLOCKED/EXECUTING），触发 resume 复核
    const setBlockedExecuting = (): void => {
      const taskFile = path.join(paths.dir, 'task.json');
      const taskDoc = JSON.parse(fs.readFileSync(taskFile, 'utf8')) as {
        state: string;
        blockers: unknown[];
        stages: Record<string, { status: string }>;
        checkpoint?: { last_safe_state: string };
      };
      taskDoc.state = 'BLOCKED';
      taskDoc.blockers = [];
      taskDoc.stages.execute = { ...(taskDoc.stages.execute as Record<string, unknown>), status: 'blocked' } as never;
      if (taskDoc.checkpoint) {
        taskDoc.checkpoint.last_safe_state = 'EXECUTING';
      }
      fs.writeFileSync(taskFile, JSON.stringify(taskDoc, null, 2), 'utf8');
      const checkpointFile = path.join(paths.dir, 'checkpoint.json');
      const checkpoint = JSON.parse(fs.readFileSync(checkpointFile, 'utf8')) as {
        last_safe_state: string;
      };
      checkpoint.last_safe_state = 'EXECUTING';
      fs.writeFileSync(checkpointFile, JSON.stringify(checkpoint, null, 2), 'utf8');
    };
    setBlockedExecuting();

    // 1) 环境不一致：BLOCKED/write_scope，不执行写
    fs.writeFileSync(approvalFile, JSON.stringify({ ...original, environment: 'other-env' }), 'utf8');
    const envMismatch = expectV1(
      await runTaskResume({ project, taskId }, { ...deps, writePlanFor }).catch((error) => error),
    );
    expect(envMismatch.code).toBe('BLOCKED');
    expect(envMismatch.reasonCode).toBe('write_scope');
    expect(writeCalls).toBe(0);
    expect(readTaskStatus(project.dir, taskId).doc.state).toBe('BLOCKED');
    fs.writeFileSync(approvalFile, JSON.stringify(original), 'utf8');

    // 2) 能力文件变化：CONFIG/confirmation_hash_mismatch，不执行写
    const capabilityFile = path.join(project.dir, 'capabilities', 'items-create.yaml');
    const capabilityOriginal = fs.readFileSync(capabilityFile, 'utf8');
    fs.writeFileSync(
      capabilityFile,
      capabilityOriginal.replace('title: 创建记录', 'title: 创建记录（变更）'),
      'utf8',
    );
    setBlockedExecuting();
    const hashMismatch = expectV1(
      await runTaskResume(
        { project: loadProject(project.dir), taskId },
        { ...deps, writePlanFor },
      ).catch((error) => error),
    );
    expect(hashMismatch.code).toBe('CONFIG');
    expect(hashMismatch.reasonCode).toBe('confirmation_hash_mismatch');
    expect(writeCalls).toBe(0);
    expect(readTaskStatus(project.dir, taskId).doc.blockers.some(
      (item) => item.reason_code === 'confirmation_hash_mismatch',
    )).toBe(true);
    expect(readTaskStatus(project.dir, taskId).doc.artifacts.write_closure).toBeDefined();

    // 3) 旧审批（无 capability_hashes）legacy 跳过环境与能力哈希：可继续执行完成
    const legacy = { ...original };
    delete legacy.capability_hashes;
    fs.writeFileSync(approvalFile, JSON.stringify(legacy), 'utf8');
    setBlockedExecuting();
    const resumed = await runTaskResume(
      { project: loadProject(project.dir), taskId },
      { ...deps, writePlanFor },
    );
    expect(resumed.state).toBe('COMPLETED');
    expect(writeCalls).toBe(1);
  });


  it('活动执行器在交付阶段收到默认取消：收口为 CANCELLED 并清理请求文件与写入 cancellation', async () => {
    const project = writableProject();
    const taskId = 'task-deliver-cancel';
    await prepareWriteTask(project, taskId);
    const { paths } = readTaskWithPaths(project.dir, taskId);
    const stages = stageHandlers({ plan: writePlan(), cases: [writeCaseDef()] });
    const baseDeliver = stages.deliver!;
    let triggered = false;
    const deps: OrchestratorDeps = {
      ...baseDeps(),
      stages: {
        ...stages,
        deliver: async (input) => {
          const result = await baseDeliver(input);
          if (!triggered) {
            triggered = true;
            writeCancelRequest(paths.dir, {
              taskId,
              mode: 'cancel',
              reason: '交付阶段取消',
            });
          }
          return result;
        },
      },
      writePlanFor: () => planExecution(project, memoryDriver()),
    };
    const outcome = await runTaskResume({ project, taskId }, deps);
    expect(outcome.state).toBe('CANCELLED');
    expect(fs.existsSync(path.join(paths.dir, 'cancel.request.json'))).toBe(false);
    const doc = readTaskStatus(project.dir, taskId).doc;
    expect(doc.state).toBe('CANCELLED');
    expect(doc.status_reason).toContain('交付阶段取消');
    expect(doc.cancellation).toMatchObject({
      mode: 'cancel',
      outcome: 'cancelled',
      reason: '交付阶段取消',
    });
    const closure = JSON.parse(
      fs.readFileSync(path.join(paths.dir, 'write-closure.json'), 'utf8'),
    ) as {
      cases: Array<{ completed: boolean; status: string }>;
      cancel: { mode: string; reason: string };
      resume?: unknown;
    };
    expect(closure.cases).toEqual([
      expect.objectContaining({ completed: true, status: 'passed' }),
    ]);
    expect(closure.cancel).toMatchObject({ mode: 'cancel', reason: '交付阶段取消' });
    expect(closure.resume).toBeUndefined();
  });

  it('活动执行器在交付阶段收到 --resumable 取消：BLOCKED 后 resume 续跑交付并刷新 closure.resume', async () => {
    const project = writableProject();
    const taskId = 'task-deliver-resumable';
    await prepareWriteTask(project, taskId);
    const { paths } = readTaskWithPaths(project.dir, taskId);
    const stages = stageHandlers({ plan: writePlan(), cases: [writeCaseDef()] });
    const baseDeliver = stages.deliver!;
    let triggered = false;
    const deps: OrchestratorDeps = {
      ...baseDeps(),
      stages: {
        ...stages,
        deliver: async (input) => {
          const result = await baseDeliver(input);
          if (!triggered) {
            triggered = true;
            writeCancelRequest(paths.dir, {
              taskId,
              mode: 'resumable',
              reason: '交付阶段可恢复取消',
            });
          }
          return result;
        },
      },
      writePlanFor: () => planExecution(project, memoryDriver()),
    };
    const stopped = expectV1(
      await runTaskResume({ project, taskId }, deps).catch((error) => error),
    );
    expect(stopped.code).toBe('BLOCKED');
    expect(stopped.reasonCode).toBe('blocked_tool');
    expect(fs.existsSync(path.join(paths.dir, 'cancel.request.json'))).toBe(false);
    const blocked = readTaskStatus(project.dir, taskId).doc;
    expect(blocked.state).toBe('BLOCKED');
    expect(blocked.cancellation).toMatchObject({ mode: 'resumable', outcome: 'resumable_stop' });
    expect(blocked.checkpoint?.last_safe_state).toBe('DELIVERING');
    expect(blocked.blockers).toEqual([
      { code: 'blocked:tool', category: 'tool', message: '写阶段已取消（可恢复）' },
    ]);
    const closureAfterStop = JSON.parse(
      fs.readFileSync(path.join(paths.dir, 'write-closure.json'), 'utf8'),
    ) as { cancel: { mode: string; reason: string } };
    expect(closureAfterStop.cancel).toMatchObject({
      mode: 'resumable',
      reason: '交付阶段可恢复取消',
    });

    const resumed = await runTaskResume({ project, taskId }, deps);
    expect(resumed.state).toBe('COMPLETED');
    const doc = readTaskStatus(project.dir, taskId).doc;
    expect(doc.state).toBe('COMPLETED');
    const closure = JSON.parse(
      fs.readFileSync(path.join(paths.dir, 'write-closure.json'), 'utf8'),
    ) as {
      cases: Array<{ completed: boolean; status: string }>;
      cancel: { mode: string };
      resume: { final_state: string; completed_before: number; remaining_cases: string[] };
    };
    expect(closure.cases).toEqual([
      expect.objectContaining({ completed: true, status: 'passed' }),
    ]);
    expect(closure.cancel.mode).toBe('resumable');
    expect(closure.resume).toMatchObject({
      final_state: 'COMPLETED',
      completed_before: 1,
      remaining_cases: [],
    });
  });


  it('交付阶段阻塞后空闲 --resumable 取消：BLOCKED 保留下 resume 完成并写入 closure.resume', async () => {
    const project = writableProject();
    const taskId = 'task-deliver-blocked-resume';
    await prepareWriteTask(project, taskId);
    const { paths } = readTaskWithPaths(project.dir, taskId);
    const stages = stageHandlers({ plan: writePlan(), cases: [writeCaseDef()] });
    const deps: OrchestratorDeps = {
      ...baseDeps(),
      stages: {
        ...stages,
        deliver: async () => {
          throw new V1Error('BLOCKED', '交付阶段临时故障', { reasonCode: 'gate_failed' });
        },
      },
      writePlanFor: () => planExecution(project, memoryDriver()),
    };
    const failed = expectV1(
      await runTaskResume({ project, taskId }, deps).catch((error) => error),
    );
    expect(failed.code).toBe('BLOCKED');
    const blocked = readTaskStatus(project.dir, taskId).doc;
    expect(blocked.state).toBe('BLOCKED');
    expect(blocked.checkpoint?.last_safe_state).toBe('DELIVERING');

    const cancelled = await runTaskCancel(
      { project, taskId, resumable: true, reason: '交付阶段可恢复取消' },
      { ...baseDeps(), writePlanFor: () => planExecution(project, memoryDriver()) },
    );
    expect(cancelled.state).toBe('BLOCKED');
    const cancelledDoc = readTaskStatus(project.dir, taskId).doc;
    expect(cancelledDoc.state).toBe('BLOCKED');
    expect(cancelledDoc.cancellation).toMatchObject({
      mode: 'resumable',
      outcome: 'resumable_stop',
      reason: '交付阶段可恢复取消',
    });
    expect(cancelledDoc.checkpoint?.last_safe_state).toBe('DELIVERING');
    expect(cancelledDoc.blockers).toEqual(
      expect.arrayContaining([
        { code: 'blocked:tool', category: 'tool', message: '写阶段已取消（可恢复）' },
      ]),
    );

    const resumed = await runTaskResume(
      { project, taskId },
      { ...baseDeps(), writePlanFor: () => planExecution(project, memoryDriver()) },
    );
    expect(resumed.state).toBe('COMPLETED');
    const closure = JSON.parse(
      fs.readFileSync(path.join(paths.dir, 'write-closure.json'), 'utf8'),
    ) as {
      cancel: { mode: string; reason: string };
      resume: { final_state: string; completed_before: number; remaining_cases: string[] };
    };
    expect(closure.cancel).toMatchObject({
      mode: 'resumable',
      reason: '交付阶段可恢复取消',
    });
    expect(closure.resume).toMatchObject({
      final_state: 'COMPLETED',
      completed_before: 1,
      remaining_cases: [],
    });
  });


  it('交付阶段取消且存在清理残留：边界收口 BLOCKED + blocked_irreversible，closure 记录残留', async () => {
    const project = writableProject();
    const taskId = 'task-deliver-residue';
    await prepareWriteTask(project, taskId);
    const { paths } = readTaskWithPaths(project.dir, taskId);
    const stages = stageHandlers({ plan: writePlan(), cases: [writeCaseDef()] });
    const baseDeliver = stages.deliver!;
    let triggered = false;
    let deliverCalls = 0;
    const deps: OrchestratorDeps = {
      ...baseDeps(),
      stages: {
        ...stages,
        deliver: async (input) => {
          deliverCalls += 1;
          const result = await baseDeliver(input);
          if (!triggered) {
            triggered = true;
            writeCancelRequest(paths.dir, { taskId, mode: 'cancel', reason: '交付阶段取消' });
            fs.writeFileSync(
              paths.cleanupLedger,
              JSON.stringify({
                schema: 'aitest/cleanup-ledger@1',
                entries: [
                  {
                    ledger_id: 'ldg-deliver-residue',
                    case_id: 'tc-write',
                    operation: 'data.seed',
                    before: null,
                    readback: { passed: true },
                    cleanup: { attempted: true, ok: false, kind: 'cleanup', message: '清理失败' },
                    status: 'residue',
                    residue: true,
                    residue_reason: '清理失败',
                    at: new Date().toISOString(),
                  },
                ],
                residue: [
                  {
                    ledger_id: 'ldg-deliver-residue',
                    case_id: 'tc-write',
                    operation: 'data.seed',
                    reason: '清理失败',
                  },
                ],
                totals: { writes: 1, cleaned: 0, restored: 0, applied: 1, aborted: 0, residue: 1 },
              }),
              'utf8',
            );
          }
          return result;
        },
      },
      writePlanFor: () => planExecution(project, memoryDriver()),
    };
    const stopped = expectV1(
      await runTaskResume({ project, taskId }, deps).catch((error) => error),
    );
    expect(stopped.code).toBe('BLOCKED');
    expect(stopped.reasonCode).toBe('blocked_irreversible');
    expect(fs.existsSync(path.join(paths.dir, 'cancel.request.json'))).toBe(false);
    const doc = readTaskStatus(project.dir, taskId).doc;
    expect(doc.state).toBe('BLOCKED');
    expect(doc.cancellation).toMatchObject({ mode: 'cancel', outcome: 'residue' });
    expect(doc.blockers.some((item) => item.reason_code === 'blocked_irreversible')).toBe(true);
    expect(doc.cleanup?.residue).toBe(1);
    const closure = JSON.parse(
      fs.readFileSync(path.join(paths.dir, 'write-closure.json'), 'utf8'),
    ) as { residue: Array<{ ledger_id: string }>; cleanup: { residue: number }; cancel: { mode: string } };
    expect(closure.residue).toEqual([
      expect.objectContaining({ ledger_id: 'ldg-deliver-residue' }),
    ]);
    expect(closure.cleanup.residue).toBe(1);
    expect(closure.cancel.mode).toBe('cancel');
    expect(deliverCalls).toBe(1);

    // 残留未清：resume 保持 BLOCKED，不进入交付
    const stillBlocked = expectV1(
      await runTaskResume(
        { project, taskId },
        {
          ...deps,
          cleanupPendingWrite: () => ({ ok: false, message: '仍失败' }),
        },
      ).catch((error) => error),
    );
    expect(stillBlocked.code).toBe('BLOCKED');
    expect(stillBlocked.reasonCode).toBe('blocked_irreversible');
    expect(deliverCalls).toBe(1);
    expect(readTaskStatus(project.dir, taskId).doc.state).toBe('BLOCKED');
    const stillClosure = JSON.parse(
      fs.readFileSync(path.join(paths.dir, 'write-closure.json'), 'utf8'),
    ) as { residue: Array<{ ledger_id: string }>; cleanup: { residue: number } };
    expect(stillClosure.cleanup.residue).toBe(1);
    expect(stillClosure.residue).toHaveLength(1);

    // 残留清零后 resume 才继续交付并 COMPLETED
    const resumed = await runTaskResume(
      { project, taskId },
      {
        ...deps,
        cleanupPendingWrite: () => ({ ok: true, message: 'cleaned' }),
      },
    );
    expect(resumed.state).toBe('COMPLETED');
    expect(deliverCalls).toBe(2);
    const completedDoc = readTaskStatus(project.dir, taskId).doc;
    expect(completedDoc.state).toBe('COMPLETED');
    expect(completedDoc.cleanup?.residue).toBe(0);
    const resumedClosure = JSON.parse(
      fs.readFileSync(path.join(paths.dir, 'write-closure.json'), 'utf8'),
    ) as {
      residue: unknown[];
      cleanup: { residue: number };
      cancel: { mode: string };
      resume: { final_state: string; completed_before: number; remaining_cases: string[] };
    };
    expect(resumedClosure.residue).toEqual([]);
    expect(resumedClosure.cleanup.residue).toBe(0);
    expect(resumedClosure.cancel.mode).toBe('cancel');
    expect(resumedClosure.resume).toMatchObject({ final_state: 'COMPLETED' });
  });

  it('EXECUTING 残留阻塞后 resume：未清残留保持 BLOCKED 不发新写，清零后再 resume 才完成', async () => {
    const project = writableProject();
    const taskId = 'task-executing-residue-resume';
    await prepareWriteTask(project, taskId);
    const { paths } = readTaskWithPaths(project.dir, taskId);
    let cancelWritten = false;
    let requestCount = 0;
    const failingDriver = memoryDriver({
      failCleanup: true,
      onRequest: () => {
        requestCount += 1;
        if (!cancelWritten) {
          cancelWritten = true;
          writeCancelRequest(paths.dir, {
            taskId,
            mode: 'resumable',
            reason: '写后取消且清理失败',
          });
        }
      },
    });
    let writeCalls = 0;
    const writePlanFor = () => {
      writeCalls += 1;
      return twoStepPlanExecution(project, failingDriver);
    };
    const stopped = expectV1(
      await runTaskResume(
        { project, taskId },
        { ...baseDeps(), writePlanFor },
      ).catch((error) => error),
    );
    expect(stopped.code).toBe('BLOCKED');
    expect(stopped.reasonCode).toBe('blocked_irreversible');
    expect(writeCalls).toBe(1);
    expect(requestCount).toBeGreaterThan(0);
    const requestsAfterStop = requestCount;
    const checkpointAfter = JSON.parse(
      fs.readFileSync(path.join(paths.dir, 'checkpoint.json'), 'utf8'),
    ) as { executed_cases: Array<{ case_id: string }> };
    expect(checkpointAfter.executed_cases).toEqual([]);
    const ledgerAfter = JSON.parse(fs.readFileSync(paths.cleanupLedger, 'utf8')) as {
      residue: Array<{ ledger_id: string }>;
    };
    expect(ledgerAfter.residue.length).toBeGreaterThan(0);

    // 清理失败：保持 BLOCKED，不调用 writePlanFor / 不发新写请求
    const still = expectV1(
      await runTaskResume(
        { project, taskId },
        {
          ...baseDeps(),
          cleanupPendingWrite: () => ({ ok: false, message: '仍失败' }),
          writePlanFor,
        },
      ).catch((error) => error),
    );
    expect(still.code).toBe('BLOCKED');
    expect(still.reasonCode).toBe('blocked_irreversible');
    expect(writeCalls).toBe(1);
    expect(requestCount).toBe(requestsAfterStop);
    const stillDoc = readTaskStatus(project.dir, taskId).doc;
    expect(stillDoc.state).toBe('BLOCKED');
    expect(stillDoc.checkpoint?.last_safe_state).toBe('EXECUTING');
    const stillClosure = JSON.parse(
      fs.readFileSync(path.join(paths.dir, 'write-closure.json'), 'utf8'),
    ) as { residue: Array<{ ledger_id: string }>; cleanup: { residue: number } };
    expect(stillClosure.cleanup.residue).toBeGreaterThan(0);
    expect(stillClosure.residue.length).toBeGreaterThan(0);

    // 清理成功：残留清零后才重跑剩余用例并完成
    let resumedDriverRequests = 0;
    const resumedDriver = memoryDriver({ onRequest: () => { resumedDriverRequests += 1; } });
    const resumed = await runTaskResume(
      { project, taskId },
      {
        ...baseDeps(),
        cleanupPendingWrite: () => ({ ok: true, message: 'cleaned' }),
        writePlanFor: () => {
          writeCalls += 1;
          return twoStepPlanExecution(project, resumedDriver);
        },
      },
    );
    expect(resumed.state).toBe('COMPLETED');
    expect(writeCalls).toBe(2);
    expect(resumedDriverRequests).toBeGreaterThan(0);
    const completedDoc = readTaskStatus(project.dir, taskId).doc;
    expect(completedDoc.state).toBe('COMPLETED');
    expect(completedDoc.cleanup?.residue).toBe(0);
    const closure = JSON.parse(
      fs.readFileSync(path.join(paths.dir, 'write-closure.json'), 'utf8'),
    ) as {
      cases: Array<{ completed: boolean }>;
      residue: unknown[];
      cleanup: { residue: number };
      resume: { final_state: string };
    };
    expect(closure.residue).toEqual([]);
    expect(closure.cleanup.residue).toBe(0);
    expect(closure.cases.some((item) => item.completed === false)).toBe(true);
    expect(closure.cases.some((item) => item.completed === true)).toBe(true);
    expect(closure.resume.final_state).toBe('COMPLETED');
  });

  it('只读任务空闲取消：不落空账本与 cleanup，并清除遗留取消请求文件', async () => {
    const project = createTestProject({ baseUrl: 'http://127.0.0.1:4173' });
    dirs.push(path.dirname(path.dirname(project.dir)));
    const deps: OrchestratorDeps = {
      stages: stageHandlers(),
      driver: new FakeCaseDriver({ queries: { '#ok': { visible: true, text: 'ok', count: 1 } } }),
      adapter: quickAdapter(),
    };
    const taskId = 'task-ro-cancel';
    const file = writeBundleFile(
      project.dir,
      bundle({}, { task_id: taskId, autonomy_level: 'L2' }),
      `${taskId}.yaml`,
    );
    await runTaskStart({ project, bundlePath: file, dryRun: true }, deps);
    const { paths } = readTaskWithPaths(project.dir, taskId);
    writeCancelRequest(paths.dir, { taskId, mode: 'cancel', reason: '遗留请求' });
    const outcome = await runTaskCancel({ project, taskId }, deps);
    expect(outcome.state).toBe('CANCELLED');
    expect(outcome.cleanup).toEqual({ attempted: false, ok: true, residue: [] });
    expect(outcome.cleanup_summary).toBeUndefined();
    const { doc } = readTaskWithPaths(project.dir, taskId);
    expect(doc.state).toBe('CANCELLED');
    expect(doc.cleanup).toBeUndefined();
    expect(doc.artifacts.write_closure).toBeUndefined();
    expect(doc.cancellation).toMatchObject({ mode: 'cancel', outcome: 'cancelled' });
    expect(fs.existsSync(paths.cleanupLedger)).toBe(false);
    expect(fs.existsSync(path.join(paths.dir, 'cancel.request.json'))).toBe(false);
  });

  it('错误信息与状态：runTaskResume 在 --fail-on 之前先处理取消请求', async () => {
    const project = writableProject();
    const taskId = 'task-cancel-then-failon';
    await prepareWriteTask(project, taskId);
    const { paths } = readTaskWithPaths(project.dir, taskId);
    writeCancelRequest(paths.dir, { taskId, mode: 'cancel', reason: '取消' });
    const outcome = await runTaskResume(
      { project, taskId, failOn: ['fail'] },
      {
        ...baseDeps(),
        writePlanFor: () => planExecution(project, memoryDriver()),
      },
    );
    expect(outcome.state).toBe('CANCELLED');
  });

  it('用例边界取消后剩余用例跳过，不产生多余执行记录', async () => {
    const project = writableProject();
    const taskId = 'task-two-cases';
    const deps: OrchestratorDeps = {
      stages: stageHandlers({ plan: writePlan(), cases: [writeCaseDef('tc-write'), caseDef('tc-ro')] }),
      driver: new FakeCaseDriver({ queries: { '#ok': { visible: true, text: 'ok', count: 1 } } }),
      adapter: quickAdapter(),
    };
    const file = writeBundleFile(
      project.dir,
      bundle({}, { task_id: taskId, autonomy_level: 'L2', execution_mode: 'readonly_then_write' }),
      `${taskId}.yaml`,
    );
    await runTaskStart({ project, bundlePath: file }, deps);
    await runTaskConfirm({ project, taskId, scope: 'plan', by: 'reviewer' }, deps);
    const awaiting = await runTaskResume({ project, taskId }, deps);
    expect(awaiting.pending_approvals).toEqual(['tc-write', 'write']);
    await runTaskConfirm(
      { project, taskId, scope: 'write', all: true, approvalRef: 'ref-1', by: 'operator' },
      deps,
    );
    await runTaskConfirm({ project, taskId, scope: 'cases', all: true, by: 'reviewer' }, deps);
    const { paths } = readTaskWithPaths(project.dir, taskId);
    writeCancelRequest(paths.dir, { taskId, mode: 'resumable', reason: '边界取消' });
    const stopped = expectV1(
      await runTaskResume(
        { project, taskId },
        { ...deps, writePlanFor: () => planExecution(project, memoryDriver()) },
      ).catch((error) => error),
    );
    expect(stopped.code).toBe('BLOCKED');
    const checkpoint = JSON.parse(fs.readFileSync(path.join(paths.dir, 'checkpoint.json'), 'utf8')) as {
      executed_cases: Array<{ case_id: string }>;
    };
    expect(checkpoint.executed_cases).toEqual([]);
  });
});
