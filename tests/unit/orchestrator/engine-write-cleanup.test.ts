import fs from 'node:fs';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { loadCapabilities } from '../../../src/core/capability.js';
import { loadProject, saveProject } from '../../../src/core/project.js';
import { CleanupLedger } from '../../../src/execute/cleanupLedger.js';
import { createWriteCleanupHandler } from '../../../src/execute/writeCleanup.js';
import {
  readTaskStatus,
  readTaskWithPaths,
  runTaskConfirm,
  runTaskResume,
  runTaskStart,
  type OrchestratorDeps,
} from '../../../src/orchestrator/index.js';
import type { LoadedProject, WritePlan, WritePlanStep } from '../../../src/types.js';
import { cleanup, createTestProject, FakeCaseDriver, FakeWriteDriver } from '../../helpers.js';
import {
  NOW,
  bundle,
  quickAdapter,
  stageHandlers,
  writeBundleFile,
  writeCaseDef,
  writePlan,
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
  return loadProject(project.dir);
}

function memoryDriver(options: { failCleanup?: boolean } = {}): FakeWriteDriver {
  const items = new Map<number, { id: number; name: string }>();
  const base = new FakeWriteDriver((request) => {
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
  return base;
}

function planExecution(project: LoadedProject, driver: FakeWriteDriver) {
  const steps: WritePlanStep[] = [
    {
      id: 'create-1',
      action: 'save',
      capability: 'items.create',
      input: { name: '新项' },
      handle: 'h1',
    },
  ];
  const plan: WritePlan = {
    id: 'plan-write',
    title: '写计划',
    read_only: false,
    scope: 'data',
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

function writeCaseWithoutClaims() {
  const definition = writeCaseDef();
  delete (definition as { capability_claims?: unknown }).capability_claims;
  return definition;
}

function baseDeps(): OrchestratorDeps {
  return {
    stages: stageHandlers({ plan: writePlan(), cases: [writeCaseWithoutClaims()] }),
    driver: new FakeCaseDriver({
      queries: { '#ok': { visible: true, text: 'ok', count: 1 } },
    }),
    adapter: quickAdapter(),
    now: () => NOW,
  };
}

async function prepareWriteTask(project: LoadedProject, taskId: string): Promise<OrchestratorDeps> {
  const deps = baseDeps();
  const file = writeBundleFile(
    project.dir,
    bundle(
      {},
      { task_id: taskId, autonomy_level: 'L2', execution_mode: 'readonly_then_write' },
    ),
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
  return deps;
}

describe('orchestrator/engine 写执行收尾清理', () => {
  it('执行收尾使用注入的清理执行器清掉遗留待清理写入', async () => {
    const project = writableProject();
    const deps = await prepareWriteTask(project, 'task-settle-clean');
    const driver = memoryDriver();
    const revokeFailingDriver = Object.assign(driver, {
      revoke: () => {
        throw new Error('revoke中断');
      },
    });
    const cleanup = createWriteCleanupHandler({
      project,
      taskId: 'task-settle-clean',
      driver,
      environment: project.data.environments[0]!,
      capabilities: loadCapabilities(project),
      now: () => NOW,
    });
    const outcome = await runTaskResume(
      { project, taskId: 'task-settle-clean' },
      {
        ...deps,
        writePlanFor: () => planExecution(project, revokeFailingDriver),
        cleanupPendingWrite: cleanup.handler,
      },
    );
    expect(outcome.state).not.toBe('READY_TO_EXECUTE');
    const { paths } = readTaskWithPaths(project.dir, 'task-settle-clean');
    const ledger = CleanupLedger.load(paths.cleanupLedger);
    expect(ledger?.pendingEntries()).toEqual([]);
    expect(ledger?.list().some((entry) => entry.status === 'cleaned')).toBe(true);
    await cleanup.close();
  });

  it('执行收尾清理失败时保留残留并阻塞为 blocked_irreversible', async () => {
    const project = writableProject();
    const deps = await prepareWriteTask(project, 'task-settle-fail');
    const driver = memoryDriver();
    const revokeFailingDriver = Object.assign(driver, {
      revoke: () => {
        throw new Error('revoke中断');
      },
    });
    const cleanup = createWriteCleanupHandler({
      project,
      taskId: 'task-settle-fail',
      driver: memoryDriver({ failCleanup: true }),
      environment: project.data.environments[0]!,
      capabilities: loadCapabilities(project),
      now: () => NOW,
    });
    const caught = await runTaskResume(
      { project, taskId: 'task-settle-fail' },
      {
        ...deps,
        writePlanFor: () => planExecution(project, revokeFailingDriver),
        cleanupPendingWrite: cleanup.handler,
      },
    ).then(
      () => undefined,
      (error: unknown) => error as { code?: string; reasonCode?: string },
    );
    expect(caught?.code).toBe('BLOCKED');
    expect(caught?.reasonCode).toBe('blocked_irreversible');
    expect(readTaskStatus(project.dir, 'task-settle-fail').doc.state).toBe('BLOCKED');
    const { paths } = readTaskWithPaths(project.dir, 'task-settle-fail');
    const ledger = CleanupLedger.load(paths.cleanupLedger);
    expect(ledger?.residue().length).toBeGreaterThan(0);
    expect(ledger?.list().every((entry) => entry.cleanup.attempted === false || entry.residue)).toBe(true);
    await cleanup.close();
  });
});
