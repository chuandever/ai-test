import fs from 'node:fs';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { runCli } from '../../../src/commands/index.js';
import { buildWriteExecutionDeps } from '../../../src/commands/writeExecutionDeps.js';
import { cleanup, createTestProject, tempDir } from '../../helpers.js';
import { bundle, writeBundleFile } from '../orchestrator/helpers.js';

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length > 0) {
    cleanup(dirs.pop() as string);
  }
});

describe('commands/writeExecutionDeps 共享写执行依赖', () => {
  it('补齐缺失的 writePlanFor 与 cleanupPendingWrite，保留已注入依赖，dispose 可重复调用', async () => {
    const project = createTestProject({ baseUrl: 'http://127.0.0.1:4173' });
    dirs.push(path.dirname(path.dirname(project.dir)));
    const cleanupPendingWrite = () => ({ ok: true, message: 'custom' });
    const partial = buildWriteExecutionDeps({
      project,
      base: { cleanupPendingWrite },
      env: {},
    });
    expect(partial.deps.cleanupPendingWrite).toBe(cleanupPendingWrite);
    expect(typeof partial.deps.writePlanFor).toBe('function');
    await partial.dispose();
    await partial.dispose();

    const writePlanFor = async () => undefined;
    const full = buildWriteExecutionDeps({
      project,
      base: { cleanupPendingWrite, writePlanFor },
      env: {},
    });
    expect(full.deps.writePlanFor).toBe(writePlanFor);
    expect(full.deps.cleanupPendingWrite).toBe(cleanupPendingWrite);
    await full.dispose();

    const empty = buildWriteExecutionDeps({ project, env: {} });
    expect(typeof empty.deps.writePlanFor).toBe('function');
    expect(typeof empty.deps.cleanupPendingWrite).toBe('function');
    await empty.dispose();
  });

  it('eval run CLI 注入共享写执行依赖（writePlanFor 与 cleanupPendingWrite）', async () => {
    const project = createTestProject({ baseUrl: 'http://127.0.0.1:4173' });
    dirs.push(path.dirname(path.dirname(project.dir)));
    const home = tempDir('aitest-eval-deps-home-');
    dirs.push(home);
    let captured: Record<string, unknown> | undefined;
    const lines: string[] = [];
    const code = await runCli(
      ['eval', 'run', '--suite', 'suite', '--variant', 'clean', '--json'],
      {
        cwd: project.dir,
        home,
        env: { ...process.env },
        out: (line) => lines.push(line ?? ''),
        err: () => undefined,
        orchestrator: {
          moduleLoader: async () => ({
            runEvalSuite: async (
              _params: Record<string, unknown>,
              deps?: { orchestrator?: Record<string, unknown> },
            ) => {
              captured = deps?.orchestrator;
              return { report_path: 'out/report.json', summary: {} };
            },
          }),
        },
      },
    );
    expect(code).toBe(0);
    expect(typeof captured?.writePlanFor).toBe('function');
    expect(typeof captured?.cleanupPendingWrite).toBe('function');
  });

  it('task cancel CLI：--resumable 选项、BLOCKED 与 CANCEL_REQUESTED 退出码 3、CANCELLED 退出码 0', async () => {
    const project = createTestProject({ baseUrl: 'http://127.0.0.1:4173' });
    dirs.push(path.dirname(path.dirname(project.dir)));
    const home = tempDir('aitest-cancel-cli-home-');
    dirs.push(home);
    const run = async (args: string[], deps: Record<string, unknown> = {}) => {
      const lines: string[] = [];
      const code = await runCli(args, {
        cwd: project.dir,
        home,
        env: { ...process.env },
        out: (line) => lines.push(line ?? ''),
        err: () => undefined,
        orchestrator: { now: () => new Date('2026-12-26T10:00:00.000Z'), ...deps },
      });
      return { code, out: lines.join('\n') };
    };
    const file = writeBundleFile(project.dir, bundle({}, { task_id: 'task-cli-cancel-codes' }), 'c.yaml');
    const started = await run(['task', 'start', '--bundle', file, '--dry-run', '--json']);
    expect(started.code).toBe(0);

    // --resumable 无写用例 → USAGE exit 2
    const badResumable = await run(['task', 'cancel', 'task-cli-cancel-codes', '--resumable', '--json']);
    expect(badResumable.code).toBe(2);

    // 活动执行器：写 cancel.request.json → CANCEL_REQUESTED exit 3
    const lockFile = path.join(project.dir, 'tasks', 'task-cli-cancel-codes', 'task.lock');
    fs.writeFileSync(
      lockFile,
      JSON.stringify({
        pid: process.pid,
        task_id: 'task-cli-cancel-codes',
        at: new Date().toISOString(),
      }),
      'utf8',
    );
    const requested = await run(['task', 'cancel', 'task-cli-cancel-codes', '--reason', '协作取消', '--json']);
    expect(requested.code).toBe(3);
    expect((JSON.parse(requested.out) as { data: { state: string } }).data.state).toBe(
      'CANCEL_REQUESTED',
    );
    fs.rmSync(lockFile, { force: true });
    fs.rmSync(path.join(project.dir, 'tasks', 'task-cli-cancel-codes', 'cancel.request.json'), {
      force: true,
    });

    // 残留：BLOCKED exit 3
    fs.writeFileSync(
      path.join(project.dir, 'tasks', 'task-cli-cancel-codes', 'cleanup-ledger.json'),
      JSON.stringify({
        schema: 'aitest/cleanup-ledger@1',
        entries: [
          {
            ledger_id: 'ldg-1',
            case_id: 'tc-1',
            operation: 'data.seed',
            before: null,
            readback: { passed: true },
            cleanup: { attempted: true, ok: false, kind: 'cleanup', message: '清理失败' },
            status: 'residue',
            residue: true,
            residue_reason: '清理失败',
            at: '2026-12-26T09:00:00.000Z',
          },
        ],
        residue: [{ ledger_id: 'ldg-1', case_id: 'tc-1', operation: 'data.seed', reason: '清理失败' }],
        totals: { writes: 1, cleaned: 0, restored: 0, applied: 1, aborted: 0, residue: 1 },
      }),
      'utf8',
    );
    const blocked = await run(['task', 'cancel', 'task-cli-cancel-codes', '--json']);
    expect(blocked.code).toBe(3);
    expect((JSON.parse(blocked.out) as { data: { state: string; cleanup_summary?: { residue: number } } }).data).toMatchObject({
      state: 'BLOCKED',
      cleanup_summary: { residue: 1 },
    });

    // 无残留默认取消：CANCELLED exit 0
    const file2 = writeBundleFile(project.dir, bundle({}, { task_id: 'task-cli-cancel-ok' }), 'c2.yaml');
    await run(['task', 'start', '--bundle', file2, '--dry-run', '--json']);
    const cancelled = await run(['task', 'cancel', 'task-cli-cancel-ok', '--json']);
    expect(cancelled.code).toBe(0);
    expect((JSON.parse(cancelled.out) as { data: { state: string } }).data.state).toBe('CANCELLED');
    const human = await run(['task', 'cancel', 'task-cli-cancel-ok']);
    expect(human.code).toBe(0);
    expect(human.out).toContain('CANCELLED');
  });
});
