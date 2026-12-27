import fs from 'node:fs';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import type { BrowserSession, OpenSessionOptions } from '../../../src/core/browser.js';
import { AuditLog } from '../../../src/core/audit.js';
import { loadProject, saveProject } from '../../../src/core/project.js';
import { createWritePlanExecutionFactory, writeWriteClosure } from '../../../src/execute/writePlanRuntime.js';
import { executeTask, type WritePlanForContext } from '../../../src/execute/taskExecutor.js';
import { createWriteApproval } from '../../../src/orchestrator/approvals.js';
import type { LoadedProject } from '../../../src/types.js';
import { cleanup, createTestProject } from '../../helpers.js';
import {
  ITEMS_VERIFY_CAPABILITY,
  NOW,
  bundle,
  plan,
  writeCaseDef,
} from '../orchestrator/helpers.js';

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length > 0) {
    cleanup(dirs.pop() as string);
  }
});

function writableProject(baseUrl = 'http://127.0.0.1:4173'): LoadedProject {
  const project = createTestProject({ baseUrl });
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

interface FakeSessionProbe {
  session: BrowserSession;
  events: string[];
  closed: () => number;
  revoked: () => number;
  requests: Array<{ method: string; url: string }>;
}

function fakeSession(options: {
  project: LoadedProject;
  audit: AuditLog;
  events: string[];
  lockFile?: string;
  onRequest?: (method: string, url: string) => void;
}): FakeSessionProbe {
  const events = options.events;
  let closed = 0;
  let revoked = 0;
  let url = 'about:blank';
  const store = new Map<string, { id: number; name: string }>();
  let nextId = 1;
  const requests: Array<{ method: string; url: string }> = [];
  const page = {
    goto: async (target: string) => {
      url = target;
      events.push(`goto:${options.lockFile ? fs.existsSync(options.lockFile) : false}`);
    },
    url: () => url,
    waitForLoadState: async () => undefined,
    evaluate: async (
      _fn: unknown,
      input: { url: string; method: string; body?: string },
    ) => {
      requests.push({ method: input.method, url: input.url });
      events.push(`request:${input.method}:${options.lockFile ? fs.existsSync(options.lockFile) : false}`);
      options.onRequest?.(input.method, input.url);
      const parsed = new URL(input.url);
      if (parsed.pathname === '/api/items' && input.method === 'POST') {
        const body = JSON.parse(input.body ?? '{}') as { name?: string };
        const item = { id: nextId, name: String(body.name ?? '') };
        nextId += 1;
        store.set(String(item.id), item);
        return {
          ok: true,
          status: 201,
          text: JSON.stringify(item),
          contentType: 'application/json',
        };
      }
      const match = parsed.pathname.match(/^\/api\/items\/(\d+)$/);
      if (match) {
        const id = match[1]!;
        if (input.method === 'GET') {
          const item = store.get(id);
          return {
            ok: true,
            status: item ? 200 : 404,
            text: JSON.stringify(item ?? {}),
            contentType: 'application/json',
          };
        }
        if (input.method === 'DELETE') {
          const existed = store.delete(id);
          return {
            ok: true,
            status: existed ? 204 : 404,
            text: '',
            contentType: 'text/plain',
          };
        }
      }
      return { ok: true, status: 404, text: '{}', contentType: 'application/json' };
    },
  };
  const session = {
    page,
    requests: [],
    violations: [],
    channel: 'chromium',
    audit: options.audit,
    consoleErrors: [],
    screenshot: async () => undefined,
    guardViolations: async () => [],
    saveStorageState: async () => undefined,
    grantWrite: () => () => undefined,
    revokeWrites: () => {
      revoked += 1;
    },
    close: async () => {
      closed += 1;
      events.push(`close:${options.lockFile ? fs.existsSync(options.lockFile) : false}`);
    },
  } as unknown as BrowserSession;
  return {
    session,
    events,
    closed: () => closed,
    revoked: () => revoked,
    requests,
  };
}

function contextFor(
  project: LoadedProject,
  audit: AuditLog,
  taskId = 'task-runtime',
): { definition: ReturnType<typeof writeCaseDef>; context: WritePlanForContext } {
  const taskDir = path.join(project.dir, 'tasks', taskId);
  const runDir = path.join(taskDir, 'runs', 'run-1');
  fs.mkdirSync(runDir, { recursive: true });
  const definition = writeCaseDef('tc-runtime', ['items.create']);
  return {
    definition,
    context: {
      definition: definition as unknown as WritePlanForContext['definition'],
      caseIndex: 0,
      taskId,
      runId: 'run-1',
      runDir,
      evidenceDir: path.join(runDir, 'screenshots'),
      audit,
      project,
      environment: project.data.environments[0]!,
    },
  };
}

describe('execute/writePlanRuntime 生产写计划工厂', () => {
  it('编译写用例并落盘 write-plan/manifest，准备独立会话，dispose 释放会话且幂等', async () => {
    const project = writableProject();
    const audit = new AuditLog(project, 'run-1');
    const events: string[] = [];
    let opened: OpenSessionOptions | undefined;
    const probe = fakeSession({ project, audit, events });
    const factory = createWritePlanExecutionFactory({
      project,
      now: () => NOW,
      sessionFactory: async (_project, openOptions) => {
        opened = openOptions;
        return probe.session;
      },
    });
    const { definition, context } = contextFor(project, audit);
    const outcome = await factory(definition as unknown as WritePlanForContext['definition'], 0, context);
    expect(outcome && !('ok' in outcome)).toBe(true);
    if (!outcome || 'ok' in outcome) {
      throw new Error('expected write plan execution');
    }
    const execution = outcome;
    expect(opened?.runId).toBe('run-1');
    expect(opened?.evidenceDir).toBe(context.evidenceDir);
    expect(execution.plan.id).toBe('write-plan-tc-runtime');
    expect(execution.plan.cleanup_steps?.length).toBe(2);
    const planSnapshot = path.join(project.dir, 'tasks', 'task-runtime', 'write-plans', 'tc-runtime.yaml');
    expect(fs.existsSync(planSnapshot)).toBe(true);
    const manifest = JSON.parse(
      fs.readFileSync(path.join(project.dir, 'tasks', 'task-runtime', 'write-plans', 'manifest.json'), 'utf8'),
    ) as {
      schema: string;
      task_id: string;
      plans: Array<{ case_id: string; path: string; capability_ids: string[]; capability_hashes: Array<{ capability_id: string }> }>;
    };
    expect(manifest.schema).toBe('aitest/write-plans@1');
    expect(manifest.task_id).toBe('task-runtime');
    expect(manifest.plans).toEqual([
      expect.objectContaining({
        case_id: 'tc-runtime',
        path: 'tasks/task-runtime/write-plans/tc-runtime.yaml',
        capability_ids: ['items.create', 'items.verify'],
        capability_hashes: [
          expect.objectContaining({ capability_id: 'items.create' }),
          expect.objectContaining({ capability_id: 'items.verify' }),
        ],
      }),
    ]);
    await execution.dispose?.();
    await execution.dispose?.();
    expect(probe.closed()).toBe(1);
    expect(probe.revoked()).toBe(1);
  });

  it('编译失败返回预检阻塞描述且不打开写会话', async () => {
    const project = writableProject();
    const audit = new AuditLog(project, 'run-1');
    let sessionCalls = 0;
    const factory = createWritePlanExecutionFactory({
      project,
      now: () => NOW,
      sessionFactory: async () => {
        sessionCalls += 1;
        return fakeSession({ project, audit, events: [] }).session;
      },
    });
    const { definition, context } = contextFor(project, audit);
    const invalid = {
      ...definition,
      steps: [{ ...definition.steps[0]!, action: 'click' }],
    };
    const outcome = await factory(invalid as unknown as WritePlanForContext['definition'], 0, context);
    expect(outcome).toMatchObject({ ok: false, reasonCode: 'case_static_invalid' });
    expect(sessionCalls).toBe(0);
  });

  it('写审批交叉核对：写能力未覆盖拒绝；能力哈希不一致/缺失/冲突按 CONFIG/confirmation_hash_mismatch 拒绝', async () => {
    const project = writableProject();
    const audit = new AuditLog(project, 'run-1');
    let sessionCalls = 0;
    const factory = createWritePlanExecutionFactory({
      project,
      now: () => NOW,
      sessionFactory: async (_project, _options) => {
        sessionCalls += 1;
        return fakeSession({ project, audit, events: [] }).session;
      },
    });
    const { definition } = contextFor(project, audit);
    const approval = createWriteApproval({
      project,
      projectDir: project.dir,
      taskId: 'task-runtime',
      bundle: bundle({}, { execution_mode: 'readonly_then_write' }),
      plan: plan(),
      cases: [definition],
      selectedCaseIds: ['tc-runtime'],
      approvalRef: 'ref-1',
      approvedBy: 'operator',
      now: NOW,
    }).approval;
    const taskDir = path.join(project.dir, 'tasks', 'task-runtime');
    const context = {
      ...contextFor(project, audit).context,
      approval,
    };
    const mismatch = await factory(definition as unknown as WritePlanForContext['definition'], 0, {
      ...context,
      approval: {
        ...approval,
        capability_hashes: [{ capability_id: 'items.create', sha256: 'a'.repeat(64) }],
      },
    }).catch((error) => error);
    expect(mismatch).toMatchObject({
      code: 'CONFIG',
      reasonCode: 'confirmation_hash_mismatch',
    });
    const missingHash = await factory(definition as unknown as WritePlanForContext['definition'], 0, {
      ...context,
      approval: { ...approval, capability_hashes: [] },
    }).catch((error) => error);
    expect(missingHash).toMatchObject({
      code: 'CONFIG',
      reasonCode: 'confirmation_hash_mismatch',
    });
    const conflict = await factory(definition as unknown as WritePlanForContext['definition'], 0, {
      ...context,
      approval: {
        ...approval,
        capability_hashes: [
          ...(approval.capability_hashes ?? []),
          { capability_id: 'items.create', sha256: 'f'.repeat(64) },
        ],
      },
    }).catch((error) => error);
    expect(conflict).toMatchObject({
      code: 'CONFIG',
      reasonCode: 'confirmation_hash_mismatch',
    });
    const uncovered = await factory(definition as unknown as WritePlanForContext['definition'], 0, {
      ...context,
      approval: { ...approval, capability_ids: ['other.capability'] },
    });
    expect(uncovered).toMatchObject({ ok: false, reasonCode: 'write_approval_required' });
    expect(sessionCalls).toBe(0);
    expect(fs.existsSync(path.join(taskDir, 'write-plans', 'manifest.json'))).toBe(false);
  });

  it('只读能力步骤不入写审批也能编译执行：审批只覆盖写能力，计划清单记录全部能力', async () => {
    const base = writableProject();
    fs.writeFileSync(
      path.join(base.dir, 'capabilities', 'items-read.yaml'),
      `id: items.read
title: 读取记录
effect: read
operation: data.query
scope: data
request:
  method: GET
  path: /api/items
readback:
  json_path: ok
  exists: true
`,
      'utf8',
    );
    const project = loadProject(base.dir);
    const audit = new AuditLog(project, 'run-1');
    const events: string[] = [];
    let sessionCalls = 0;
    const factory = createWritePlanExecutionFactory({
      project,
      now: () => NOW,
      sessionFactory: async () => {
        sessionCalls += 1;
        return fakeSession({ project, audit, events }).session;
      },
    });
    const { definition, context } = contextFor(project, audit);
    const withReadStep = {
      ...definition,
      steps: [
        ...definition.steps,
        {
          id: 's-read',
          action: 'seed_data',
          capability: 'items.read',
          covers: ['ei-1'],
          evidence: { types: ['data'], on: 'always' },
        },
      ],
      cleanup: {
        steps: [
          { id: 'c1', action: 'cleanup_data', handle: 'record' },
          { id: 'c2', action: 'seed_data', capability: 'items.read' },
        ],
        always_run: true as const,
      },
    };
    const approval = createWriteApproval({
      project,
      projectDir: project.dir,
      taskId: 'task-runtime',
      bundle: bundle({}, { execution_mode: 'readonly_then_write' }),
      plan: plan(),
      cases: [withReadStep as unknown as ReturnType<typeof writeCaseDef>],
      selectedCaseIds: ['tc-runtime'],
      approvalRef: 'ref-1',
      approvedBy: 'operator',
      now: NOW,
    }).approval;
    expect(approval.capability_ids).toEqual(['items.create']);
    expect(approval.capability_hashes?.map((item) => item.capability_id)).toEqual(['items.create']);
    const outcome = await factory(
      withReadStep as unknown as WritePlanForContext['definition'],
      0,
      { ...context, approval },
    );
    expect(outcome && !('ok' in outcome)).toBe(true);
    expect(sessionCalls).toBe(1);
    if (!outcome || 'ok' in outcome) {
      throw new Error('expected write plan execution');
    }
    const manifest = JSON.parse(
      fs.readFileSync(
        path.join(project.dir, 'tasks', 'task-runtime', 'write-plans', 'manifest.json'),
        'utf8',
      ),
    ) as {
      plans: Array<{ capability_ids: string[]; capability_hashes: Array<{ capability_id: string }> }>;
    };
    expect(manifest.plans[0]?.capability_ids).toEqual(['items.create', 'items.read']);
    expect(manifest.plans[0]?.capability_hashes.map((item) => item.capability_id)).toEqual([
      'items.create',
      'items.read',
    ]);
    await outcome.dispose?.();
  });

  it('写会话准备失败抛环境类阻塞并关闭已打开会话', async () => {
    const project = writableProject();
    const audit = new AuditLog(project, 'run-1');
    let closed = 0;
    const factory = createWritePlanExecutionFactory({
      project,
      now: () => NOW,
      sessionFactory: async () => {
        const probe = fakeSession({ project, audit, events: [] });
        const originalClose = probe.session.close;
        probe.session.page.goto = async () => {
          throw new Error('browser crashed');
        };
        probe.session.close = async () => {
          closed += 1;
          await originalClose();
        };
        return probe.session;
      },
    });
    const { definition, context } = contextFor(project, audit);
    await expect(factory(definition as unknown as WritePlanForContext['definition'], 0, context)).rejects.toMatchObject({
      code: 'BLOCKED',
      details: expect.objectContaining({ category: 'environment', reason_code: 'browser_unavailable' }),
    });
    expect(closed).toBe(1);
  });


  it('工厂抛出的审批哈希不一致在任务执行器中收口为带 reason_code 的阻塞运行且不打开会话', async () => {
    const project = writableProject();
    const audit = new AuditLog(project, 'run-hash-blocked');
    let sessionCalls = 0;
    const factory = createWritePlanExecutionFactory({
      project,
      now: () => NOW,
      sessionFactory: async () => {
        sessionCalls += 1;
        return fakeSession({ project, audit, events: [] }).session;
      },
    });
    const { definition, context } = contextFor(project, audit, 'task-hash-blocked');
    const approval = createWriteApproval({
      project,
      projectDir: project.dir,
      taskId: 'task-hash-blocked',
      bundle: bundle({}, { execution_mode: 'readonly_then_write' }),
      plan: plan(),
      cases: [definition],
      selectedCaseIds: ['tc-runtime'],
      approvalRef: 'ref-1',
      approvedBy: 'operator',
      now: NOW,
    }).approval;
    const taskDir = path.join(project.dir, 'tasks', 'task-hash-blocked');
    const result = await executeTask({
      taskId: 'task-hash-blocked',
      project,
      cases: [
        {
          definition: definition as unknown as import('../../../src/execute/taskExecutor.js').TaskCaseDefinition,
          caseFile: 'cases/draft/tc-runtime.yaml',
        },
      ],
      mode: 'readonly_then_write',
      taskDir,
      writePlanFor: async (item, index, ctx) => {
        if (!ctx) {
          throw new Error('missing write context');
        }
        return factory(item, index, {
          ...ctx,
          approval: {
            ...approval,
            capability_hashes: [{ capability_id: 'items.create', sha256: 'a'.repeat(64) }],
          },
        });
      },
      now: () => NOW,
      env: process.env,
    });
    expect(sessionCalls).toBe(0);
    expect(result.cases[0]?.run.status).toBe('blocked');
    expect(result.cases[0]?.run.blockers[0]).toMatchObject({
      code: 'CONFIG',
      reason_code: 'confirmation_hash_mismatch',
    });
    expect(context.taskId).toBe('task-hash-blocked');
  });

  it('写锁顺序：会话准备前无写锁、写请求期间持锁、锁释放后才释放会话', async () => {
    const project = writableProject();
    const lockFile = path.join(project.dir, 'knowledge', 'state', 'write.lock');
    const events: string[] = [];
    const audit = new AuditLog(project, 'run-1');
    let probe: FakeSessionProbe | undefined;
    const taskDir = path.join(project.dir, 'tasks', 'task-lock');
    fs.mkdirSync(taskDir, { recursive: true });
    const definition = writeCaseDef('tc-lock', ['items.create']);
    const factory = createWritePlanExecutionFactory({
      project,
      taskId: 'task-lock',
      now: () => NOW,
      sessionFactory: async (_project, openOptions) => {
        events.push(`open:${fs.existsSync(lockFile)}`);
        probe = fakeSession({ project, audit, events, lockFile });
        probe.session.audit = openOptions.audit;
        return probe.session;
      },
    });
    const runDir = path.join(taskDir, 'runs', 'run-lock');
    fs.mkdirSync(runDir, { recursive: true });
    const result = await executeTask({
      taskId: 'task-lock',
      project,
      cases: [
        {
          definition: definition as unknown as import('../../../src/execute/taskExecutor.js').TaskCaseDefinition,
          caseFile: 'cases/draft/tc-lock.yaml',
        },
      ],
      mode: 'readonly_then_write',
      taskDir,
      writePlanFor: factory,
      now: () => NOW,
      env: process.env,
    });
    expect(result.cases[0]?.run.status).toBe('passed');
    expect(result.status).toBe('completed');
    expect(events[0]).toBe('open:false');
    expect(events).toContain('request:POST:true');
    expect(events).toContain('request:GET:true');
    expect(events).toContain('close:false');
    expect(events.indexOf('open:false')).toBeLessThan(events.indexOf('request:POST:true'));
    expect(events.indexOf('request:GET:false')).toBe(-1);
    expect(events[events.length - 1]).toBe('close:false');
    expect(probe?.closed()).toBe(1);
    expect(fs.existsSync(lockFile)).toBe(false);
    // 写计划执行完成后凭证已收回
    expect(probe?.revoked()).toBeGreaterThanOrEqual(1);
  });
});

describe('execute/writePlanRuntime 写闭环证据', () => {
  it('写入空账本与 closure 时按精确公式生成零计数', () => {
    const project = writableProject();
    const taskDir = path.join(project.dir, 'tasks', 'task-empty');
    fs.mkdirSync(taskDir, { recursive: true });
    const result = writeWriteClosure({
      projectDir: project.dir,
      taskDir,
      taskId: 'task-empty',
      state: 'CANCELLED',
      now: () => NOW,
      cancel: { requested_at: NOW.toISOString(), mode: 'cancel', reason: '提前取消' },
    });
    expect(result.closure).toMatchObject({
      schema: 'aitest/write-closure@1',
      task_id: 'task-empty',
      cases: [],
      cleanup: { attempted: 0, ok: 0, residue: 0, pending: 0 },
      readback: {
        entries_total: 0,
        entries_passed: 0,
        post_cleanup_total: 0,
        post_cleanup_passed: 0,
      },
      residue: [],
      cancel: { requested_at: NOW.toISOString(), mode: 'cancel', reason: '提前取消' },
    });
    expect(result.summary).toMatchObject({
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
      ledger_ref: 'tasks/task-empty/cleanup-ledger.json',
    });
    expect(fs.existsSync(path.join(taskDir, 'cleanup-ledger.json'))).toBe(true);
    expect(fs.existsSync(path.join(taskDir, 'write-closure.json'))).toBe(true);
  });

  it('writeWriteClosure 按精确公式聚合 pending、清理回读与清理阶段回读（含 completed）', () => {
    const project = writableProject();
    const taskDir = path.join(project.dir, 'tasks', 'task-counts');
    const runDir = path.join(taskDir, 'runs', 'run-1');
    fs.mkdirSync(runDir, { recursive: true });
    fs.writeFileSync(
      path.join(runDir, 'result.json'),
      JSON.stringify({
        run_id: 'run-1',
        kind: 'apply',
        project: 'demo',
        started_at: '2026-12-26T10:00:00.000Z',
        finished_at: '2026-12-26T10:00:10.000Z',
        status: 'passed',
        summary: { total: 1, passed: 1, failed: 0, blocked: 0 },
        case: { id: 'tc-counts', title: '计数', file: 'tc.yaml', read_only: false, write: true },
        write: {
          authorized: true,
          auth_ref: 'ref-1',
          environment: 'local',
          scope: 'data',
          max_writes_per_run: 10,
          writes: 1,
          rollback_mode: 'auto',
          actions: [],
          cleanup: { ok: true, attempted: 1, records: [], residue: [] },
          post_cleanup_readback: [
            { step_id: 'q1', capability: 'items.check', result: 'passed' },
            { step_id: 'q2', capability: 'items.check', result: 'failed' },
          ],
        },
        steps: [],
        blockers: [],
        evidence_dir: '',
        audit_file: '',
      }),
      'utf8',
    );
    fs.writeFileSync(
      path.join(taskDir, 'checkpoint.json'),
      JSON.stringify({
        schema: 'aitest/checkpoint@1',
        task_id: 'task-counts',
        last_safe_state: 'EXECUTING',
        executed_cases: [{ case_id: 'tc-counts', run_id: 'run-1' }],
      }),
      'utf8',
    );
    fs.writeFileSync(
      path.join(taskDir, 'cleanup-ledger.json'),
      JSON.stringify({
        schema: 'aitest/cleanup-ledger@1',
        entries: [
          {
            ledger_id: 'ldg-pending',
            case_id: 'tc-counts',
            operation: 'data.seed',
            before: null,
            readback: { passed: true },
            cleanup: { attempted: false, ok: true, kind: 'cleanup' },
            cleanup_required: true,
            status: 'applied',
            residue: false,
            at: '2026-12-26T10:00:02.000Z',
          },
          {
            ledger_id: 'ldg-cleaned',
            case_id: 'tc-counts',
            operation: 'data.seed',
            before: null,
            readback: { passed: true },
            cleanup: {
              attempted: true,
              ok: true,
              kind: 'cleanup',
              method: 'DELETE',
              url: 'http://127.0.0.1:4173/api/items/1',
              status: 204,
              readback: { passed: true, values: { status: 404 } },
            },
            cleanup_required: true,
            status: 'cleaned',
            residue: false,
            at: '2026-12-26T10:00:03.000Z',
          },
        ],
        residue: [],
        totals: { writes: 2, cleaned: 1, restored: 0, applied: 1, aborted: 0, residue: 0 },
      }),
      'utf8',
    );
    const result = writeWriteClosure({
      projectDir: project.dir,
      taskDir,
      taskId: 'task-counts',
      state: 'BLOCKED',
      now: () => NOW,
    });
    expect(result.closure.cases).toEqual([
      expect.objectContaining({
        case_id: 'tc-counts',
        run_id: 'run-1',
        completed: true,
        ledger_totals: {
          writes: 2,
          cleaned: 1,
          restored: 0,
          applied: 1,
          aborted: 0,
          residue: 0,
        },
        post_cleanup_readback: [
          expect.objectContaining({ step_id: 'q1', result: 'passed' }),
          expect.objectContaining({ step_id: 'q2', result: 'failed' }),
        ],
      }),
    ]);
    expect(result.closure.cleanup).toEqual({ attempted: 1, ok: 1, residue: 0, pending: 1 });
    expect(result.closure.readback).toEqual({
      entries_total: 1,
      entries_passed: 1,
      post_cleanup_total: 2,
      post_cleanup_passed: 1,
    });
    expect(result.summary).toMatchObject({
      attempted: 1,
      ok: 1,
      residue: 0,
      pending: 1,
      readback: {
        entries_total: 1,
        entries_passed: 1,
        post_cleanup_total: 2,
        post_cleanup_passed: 1,
      },
    });
  });
});
