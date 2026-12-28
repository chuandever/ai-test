import fs from 'node:fs';
import path from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { runCli } from '../../../src/commands/index.js';
import { validateWithSchema } from '../../../src/contracts/loader.js';
import { loadProject, saveProject } from '../../../src/core/project.js';
import type { OrchestratorDeps } from '../../../src/orchestrator/index.js';
import { cleanup, tempDir, FakeCaseDriver } from '../../helpers.js';
import {
  bundle,
  caseDef,
  failingDriver,
  quickAdapter,
  stageHandlers,
  writeBundleFile,
  writeCaseDef,
  writePlan,
  ITEMS_VERIFY_CAPABILITY,
} from './helpers.js';

const dirs: string[] = [];
afterEach(() => {
  vi.unstubAllGlobals();
  while (dirs.length > 0) {
    cleanup(dirs.pop() as string);
  }
});

interface Harness {
  work: string;
  projectDir: string;
  run: (
    args: string[],
    options?: { deps?: OrchestratorDeps; cwd?: string },
  ) => Promise<{ code: number; out: string; err: string }>;
}

async function harness(): Promise<Harness> {
  const root = tempDir('aitest-task-cli-');
  dirs.push(root);
  const work = path.join(root, 'work');
  const home = path.join(root, 'home');
  fs.mkdirSync(work, { recursive: true });
  let outLines: string[] = [];
  let errLines: string[] = [];
  const run: Harness['run'] = async (args, options = {}) => {
    outLines = [];
    errLines = [];
    const code = await runCli(args, {
      cwd: options.cwd ?? work,
      home,
      env: { ...process.env, DEMO_USER: 'demo', DEMO_PASSWORD: 'demo123' },
      out: (line) => outLines.push(line ?? ''),
      err: (line) => errLines.push(line ?? ''),
      ...(options.deps ? { orchestrator: options.deps } : {}),
    });
    return { code, out: outLines.join('\n'), err: errLines.join('\n') };
  };
  const init = await run(['init', 'demo', '--base-url', 'http://127.0.0.1:4173']);
  expect(init.code).toBe(0);
  const projectDir = path.join(work, 'demo');
  return { work, projectDir, run };
}

function parseEnvelope(text: string): Record<string, unknown> {
  const parsed = JSON.parse(text) as Record<string, unknown>;
  expect(validateWithSchema('cli-response', parsed).errors).toEqual([]);
  return parsed;
}

function deps(handlers = stageHandlers(), extra: Partial<OrchestratorDeps> = {}): OrchestratorDeps {
  return {
    stages: handlers,
    driver: new FakeCaseDriver({ queries: { '#ok': { visible: true, text: 'ok', count: 1 } } }),
    adapter: quickAdapter(),
    now: () => new Date('2026-12-25T05:00:00.000Z'),
    ...extra,
  };
}

describe('task CLI', () => {
  it('task start：--dry-run、缺参校验、USAGE 与错误封装', async () => {
    const h = await harness();
    const missingBundle = await h.run(['task', 'start', '--json'], { cwd: h.projectDir });
    expect(missingBundle.code).toBe(2);
    const missingEnvelope = parseEnvelope(missingBundle.out);
    expect(missingEnvelope.status).toBe('error');
    expect((missingEnvelope.error as Record<string, unknown>).code).toBe('USAGE');

    const bundleFile = writeBundleFile(h.projectDir, bundle({}, { task_id: 'task-cli-dry' }));
    const badAutonomy = await h.run(
      ['task', 'start', '--bundle', bundleFile, '--autonomy', 'L9', '--json'],
      { cwd: h.projectDir, deps: deps() },
    );
    expect(badAutonomy.code).toBe(2);
    expect(
      ((parseEnvelope(badAutonomy.out).error as Record<string, unknown>).reason_code),
    ).toBe('invalid_argument');

    const dry = await h.run(
      ['task', 'start', '--bundle', bundleFile, '--dry-run', '--json'],
      { cwd: h.projectDir, deps: deps() },
    );
    expect(dry.code).toBe(0);
    const dryEnvelope = parseEnvelope(dry.out);
    expect(dryEnvelope.command).toBe('task.start');
    const data = dryEnvelope.data as Record<string, unknown>;
    expect(data.state).toBe('INTAKEN');
    expect(data.next_action).toBe('none');
    expect(Array.isArray(data.gaps)).toBe(true);

    const warnConfig = path.join(h.projectDir, 'warn.yaml');
    fs.writeFileSync(warnConfig, 'schema: aitest/config@1\nunknown_field: true\n', 'utf8');
    const warnBundle = writeBundleFile(
      h.projectDir,
      bundle({}, { task_id: 'task-cli-warn' }),
      'warn-bundle.yaml',
    );
    const warned = await h.run(
      ['task', 'start', '--bundle', warnBundle, '--config', warnConfig, '--dry-run', '--json'],
      { cwd: h.projectDir, deps: deps() },
    );
    expect(warned.code).toBe(0);
    expect((parseEnvelope(warned.out).data as Record<string, unknown>).warnings).toEqual([
      expect.stringContaining('unknown_field'),
    ]);
    const warnedHuman = await h.run(
      ['task', 'start', '--bundle', writeBundleFile(h.projectDir, bundle({}, { task_id: 'task-cli-warn2' }), 'warn-bundle2.yaml'), '--config', warnConfig, '--dry-run'],
      { cwd: h.projectDir, deps: deps() },
    );
    expect(warnedHuman.code).toBe(0);
    expect(warnedHuman.out).toContain('警告：');

    const human = await h.run(
      ['task', 'start', '--bundle', writeBundleFile(h.projectDir, bundle({}, { task_id: 'task-cli-dry2' }), 'b2.yaml'), '--dry-run'],
      { cwd: h.projectDir, deps: deps() },
    );
    expect(human.code).toBe(0);
    expect(human.out).toContain('INTAKEN');
    expect(human.out).toContain('任务目录');

    const missingFile = await h.run(
      ['task', 'start', '--bundle', path.join(h.projectDir, 'missing.yaml'), '--json'],
      { cwd: h.projectDir, deps: deps() },
    );
    expect(missingFile.code).toBe(2);
    expect(
      ((parseEnvelope(missingFile.out).error as Record<string, unknown>).code),
    ).toBe('INPUT_INVALID');
  });

  it('task start/status/resume/confirm 全链路与 --fail-on 退出码', async () => {
    const h = await harness();
    const l1File = writeBundleFile(h.projectDir, bundle({}, { task_id: 'task-cli-l1' }));
    const start = await h.run(['task', 'start', '--bundle', l1File, '--json'], {
      cwd: h.projectDir,
      deps: deps(),
    });
    expect(start.code).toBe(3);
    const startEnvelope = parseEnvelope(start.out);
    expect(startEnvelope.status).toBe('ok');
    expect((startEnvelope.data as Record<string, unknown>).state).toBe('AWAITING_CONFIRMATION');
    expect((startEnvelope.data as Record<string, unknown>).pending_approvals).toEqual(['plan']);

    const status = await h.run(['task', 'status', 'task-cli-l1', '--json'], {
      cwd: h.projectDir,
      deps: deps(),
    });
    expect(status.code).toBe(3);
    expect((parseEnvelope(status.out).data as Record<string, unknown>).state).toBe('AWAITING_CONFIRMATION');
    const statusHuman = await h.run(['task', 'status', 'task-cli-l1'], { cwd: h.projectDir, deps: deps() });
    expect(statusHuman.out).toContain('AWAITING_CONFIRMATION');

    const noId = await h.run(['task', 'status', '--json'], { cwd: h.projectDir, deps: deps() });
    expect(noId.code).toBe(2);
    const notFound = await h.run(['task', 'status', 'task-missing', '--json'], {
      cwd: h.projectDir,
      deps: deps(),
    });
    expect(notFound.code).toBe(1);
    expect(((parseEnvelope(notFound.out).error as Record<string, unknown>).code)).toBe('NOT_FOUND');

    const confirmNoScope = await h.run(['task', 'confirm', 'task-cli-l1', '--by', 'reviewer', '--json'], {
      cwd: h.projectDir,
      deps: deps(),
    });
    expect(confirmNoScope.code).toBe(2);
    const confirmNoBy = await h.run(['task', 'confirm', 'task-cli-l1', '--scope', 'plan', '--json'], {
      cwd: h.projectDir,
      deps: deps(),
    });
    expect(confirmNoBy.code).toBe(2);
    const confirmPlan = await h.run(
      ['task', 'confirm', 'task-cli-l1', '--scope', 'plan', '--by', 'reviewer', '--note', 'ok', '--json'],
      { cwd: h.projectDir, deps: deps() },
    );
    expect(confirmPlan.code).toBe(0);
    expect((parseEnvelope(confirmPlan.out).data as Record<string, unknown>).approval_type).toBe('plan');
    const confirmHuman = await h.run(
      ['task', 'confirm', 'task-cli-l1', '--scope', 'plan', '--by', 'reviewer'],
      { cwd: h.projectDir, deps: deps() },
    );
    expect(confirmHuman.code).toBe(0);
    expect(confirmHuman.out).toContain('已确认 plan');
    const statusAfterPlan = await h.run(['task', 'status', 'task-cli-l1', '--json'], {
      cwd: h.projectDir,
      deps: deps(),
    });
    const afterPlanData = parseEnvelope(statusAfterPlan.out).data as Record<string, unknown>;
    expect(afterPlanData.next_action).toBe('continue');
    expect(afterPlanData.pending_approvals).toEqual([]);

    const resume = await h.run(['task', 'resume', 'task-cli-l1', '--json'], {
      cwd: h.projectDir,
      deps: deps(),
    });
    expect(resume.code).toBe(3);
    const resumeData = parseEnvelope(resume.out).data as Record<string, unknown>;
    expect(resumeData.state).toBe('AWAITING_CONFIRMATION');
    expect(resumeData.pending_approvals).toEqual(['tc-1']);

    const confirmCases = await h.run(
      ['task', 'confirm', 'task-cli-l1', '--scope', 'cases', '--case', 'tc-1', '--by', 'reviewer', '--json'],
      { cwd: h.projectDir, deps: deps() },
    );
    expect(confirmCases.code).toBe(0);
    expect((parseEnvelope(confirmCases.out).data as Record<string, unknown>).state).toBe('READY_TO_EXECUTE');

    const done = await h.run(['task', 'resume', 'task-cli-l1', '--json'], {
      cwd: h.projectDir,
      deps: deps(),
    });
    expect(done.code).toBe(0);
    expect((parseEnvelope(done.out).data as Record<string, unknown>).state).toBe('COMPLETED');

    const resumeDoneHuman = await h.run(['task', 'resume', 'task-cli-l1'], {
      cwd: h.projectDir,
      deps: deps(),
    });
    expect(resumeDoneHuman.code).toBe(0);
    expect(resumeDoneHuman.out).toContain('COMPLETED');

    // --fail-on：失败用例仍 COMPLETED（退出码 0），命中 fail 时退出码 3
    const failingFile = writeBundleFile(
      h.projectDir,
      bundle({}, { task_id: 'task-cli-fail', autonomy_level: 'L2' }),
      'fail.yaml',
    );
    const failOn = await h.run(
      ['task', 'start', '--bundle', failingFile, '--fail-on', 'fail', '--json'],
      { cwd: h.projectDir, deps: deps(stageHandlers(), { driver: failingDriver() }) },
    );
    expect(failOn.code).toBe(3);
    const failEnvelope = parseEnvelope(failOn.out);
    expect(failEnvelope.status).toBe('error');
    expect(failEnvelope.error).toMatchObject({ code: 'BLOCKED', reason_code: 'gate_failed' });
    const failStatus = await h.run(['task', 'status', 'task-cli-fail', '--json'], {
      cwd: h.projectDir,
      deps: deps(),
    });
    expect(failStatus.code).toBe(0);
    expect((parseEnvelope(failStatus.out).data as Record<string, unknown>).state).toBe('COMPLETED');

    const resumeFailOn = await h.run(
      ['task', 'resume', 'task-cli-fail', '--fail-on', 'fail', '--json'],
      { cwd: h.projectDir, deps: deps() },
    );
    expect(resumeFailOn.code).toBe(3);

    const resumeMiss = await h.run(
      ['task', 'resume', 'task-cli-fail', '--fail-on', 'unverified', '--json'],
      { cwd: h.projectDir, deps: deps() },
    );
    expect(resumeMiss.code).toBe(0);

    const badFailOn = await h.run(
      ['task', 'start', '--bundle', failingFile, '--fail-on', 'nope', '--json'],
      { cwd: h.projectDir, deps: deps() },
    );
    expect(badFailOn.code).toBe(2);
  });

  it('task cancel 与 task list', async () => {
    const h = await harness();
    const file = writeBundleFile(h.projectDir, bundle({}, { task_id: 'task-cli-cancel' }));
    await h.run(['task', 'start', '--bundle', file, '--dry-run'], { cwd: h.projectDir, deps: deps() });
    const cancel = await h.run(['task', 'cancel', 'task-cli-cancel', '--reason', '不需要', '--json'], {
      cwd: h.projectDir,
      deps: deps(),
    });
    expect(cancel.code).toBe(0);
    expect((parseEnvelope(cancel.out).data as Record<string, unknown>).state).toBe('CANCELLED');
    const cancelHuman = await h.run(['task', 'cancel', 'task-cli-cancel'], {
      cwd: h.projectDir,
      deps: deps(),
    });
    expect(cancelHuman.code).toBe(0);
    expect(cancelHuman.out).toContain('CANCELLED');
    const cancelMissing = await h.run(['task', 'cancel', '--json'], { cwd: h.projectDir, deps: deps() });
    expect(cancelMissing.code).toBe(2);

    const list = await h.run(['task', 'list', '--json'], { cwd: h.projectDir, deps: deps() });
    expect(list.code).toBe(0);
    expect((parseEnvelope(list.out).data as { items: unknown[] }).items).toHaveLength(1);
    const listHuman = await h.run(['task', 'list', '--status', 'CANCELLED'], {
      cwd: h.projectDir,
      deps: deps(),
    });
    expect(listHuman.out).toContain('task-cli-cancel');
    for (const bad of [
      ['task', 'list', '--status', 'NOPE', '--json'],
      ['task', 'list', '--limit', '0', '--json'],
      ['task', 'list', '--limit', '201', '--json'],
      ['task', 'list', '--sort', 'bad', '--json'],
    ]) {
      const result = await h.run(bad, { cwd: h.projectDir, deps: deps() });
      expect(result.code).toBe(2);
    }
  });

  it('task cancel 尊重注入的清理执行器并完成待清理条目', async () => {
    const h = await harness();
    const taskId = 'task-cli-cleanup';
    const file = writeBundleFile(h.projectDir, bundle({}, { task_id: taskId }));
    await h.run(['task', 'start', '--bundle', file, '--dry-run'], {
      cwd: h.projectDir,
      deps: deps(),
    });
    const ledgerFile = path.join(h.projectDir, 'tasks', taskId, 'cleanup-ledger.json');
    fs.writeFileSync(
      ledgerFile,
      JSON.stringify({
        entries: [
          {
            ledger_id: 'ldg-cli',
            case_id: 'tc-1',
            operation: 'data.seed',
            before: null,
            readback: { passed: true },
            cleanup: { attempted: false, ok: true, kind: 'cleanup' },
            status: 'applied',
            residue: false,
            at: '2026-12-25T05:00:00.000Z',
          },
        ],
        residue: [],
        totals: { writes: 1, cleaned: 0, restored: 0, applied: 1, aborted: 0, residue: 0 },
      }),
      'utf8',
    );
    const cancel = await h.run(['task', 'cancel', taskId, '--json'], {
      cwd: h.projectDir,
      deps: deps(stageHandlers(), {
        cleanupPendingWrite: () => ({ ok: true, message: 'cleaned' }),
      }),
    });
    expect(cancel.code).toBe(0);
    expect((parseEnvelope(cancel.out).data as { cleanup: Record<string, unknown> }).cleanup).toMatchObject({
      attempted: true,
      ok: true,
      residue: [],
    });
  });

  it('task report 与 task export', async () => {
    const h = await harness();
    const dryFile = writeBundleFile(
      h.projectDir,
      bundle({}, { task_id: 'task-cli-no-report' }),
      'no-report.yaml',
    );
    await h.run(['task', 'start', '--bundle', dryFile, '--dry-run', '--json'], {
      cwd: h.projectDir,
      deps: deps(),
    });
    const reportBefore = await h.run(['task', 'report', 'task-cli-no-report', '--json'], {
      cwd: h.projectDir,
      deps: deps(),
    });
    expect(reportBefore.code).toBe(1);

    const file = writeBundleFile(
      h.projectDir,
      bundle({}, { task_id: 'task-cli-report', autonomy_level: 'L2' }),
    );
    await h.run(['task', 'start', '--bundle', file, '--json'], { cwd: h.projectDir, deps: deps() });

    const reportMarkdown = await h.run(['task', 'report', 'task-cli-report'], {
      cwd: h.projectDir,
      deps: deps(),
    });
    expect(reportMarkdown.code).toBe(0);
    expect(reportMarkdown.out).toContain('# 报告 task-cli-report');
    const reportJson = await h.run(
      ['task', 'report', 'task-cli-report', '--format', 'json', '--json'],
      { cwd: h.projectDir, deps: deps() },
    );
    expect(reportJson.code).toBe(0);
    expect((parseEnvelope(reportJson.out).data as Record<string, unknown>).report).toMatchObject({
      task_id: 'task-cli-report',
    });
    const reportBadFormat = await h.run(
      ['task', 'report', 'task-cli-report', '--format', 'pdf', '--json'],
      { cwd: h.projectDir, deps: deps() },
    );
    expect(reportBadFormat.code).toBe(2);
    const reportMissingId = await h.run(['task', 'report', '--json'], {
      cwd: h.projectDir,
      deps: deps(),
    });
    expect(reportMissingId.code).toBe(2);

    const exportNoFormat = await h.run(['task', 'export', 'task-cli-report', '--json'], {
      cwd: h.projectDir,
      deps: deps(),
    });
    expect(exportNoFormat.code).toBe(2);
    const exportUnsupported = await h.run(
      ['task', 'export', 'task-cli-report', '--format', 'xmind', '--out', 'out', '--json'],
      { cwd: h.projectDir, deps: deps() },
    );
    expect(exportUnsupported.code).toBe(2);
    const exportNoOut = await h.run(
      ['task', 'export', 'task-cli-report', '--format', 'json', '--json'],
      { cwd: h.projectDir, deps: deps() },
    );
    expect(exportNoOut.code).toBe(2);

    const fakeLoader = async (specifier: string) => {
      if (specifier === '../deliver/index.js') {
        return {
          loadDeliveryBundle: (dir: string) => ({ dir }),
          exportDelivery: async (bundleValue: unknown, options: { format: string; outDir: string }) => ({
            format: options.format,
            files: [path.join(options.outDir, `report.${options.format}`)],
            bundle: bundleValue,
          }),
        };
      }
      return {};
    };
    const exported = await h.run(
      ['task', 'export', 'task-cli-report', '--format', 'json', '--out', 'out', '--json'],
      { cwd: h.projectDir, deps: { moduleLoader: fakeLoader } },
    );
    expect(exported.code).toBe(0);
    expect((parseEnvelope(exported.out).data as Record<string, unknown>).files).toEqual([
      path.join(h.projectDir, 'out', 'report.json'),
    ]);
    const exportedHuman = await h.run(
      ['task', 'export', 'task-cli-report', '--format', 'markdown', '--out', 'out'],
      { cwd: h.projectDir, deps: { moduleLoader: fakeLoader } },
    );
    expect(exportedHuman.code).toBe(0);
    expect(exportedHuman.out).toContain('导出完成');

    const exportMissingModule = await h.run(
      ['task', 'export', 'task-cli-report', '--format', 'json', '--out', 'out', '--json'],
      { cwd: h.projectDir, deps: { moduleLoader: async () => ({}) } },
    );
    expect(exportMissingModule.code).toBe(1);
    expect(
      (parseEnvelope(exportMissingModule.out).error as Record<string, unknown>).code,
    ).toBe('FAILED');
    const exportIncompleteDelivery = await h.run(
      ['task', 'export', 'task-cli-report', '--format', 'json', '--out', 'out', '--json'],
      { cwd: h.projectDir, deps: {} },
    );
    expect(exportIncompleteDelivery.code).toBe(3);
    expect(
      (parseEnvelope(exportIncompleteDelivery.out).error as Record<string, unknown>).code,
    ).toBe('BLOCKED');
    const exportMissingId = await h.run(['task', 'export', '--json'], {
      cwd: h.projectDir,
      deps: deps(),
    });
    expect(exportMissingId.code).toBe(2);
  });

  it('task confirm --scope cases 支持 --accept-migration 显式接受迁移草稿', async () => {
    const h = await harness();
    const migrated = caseDef('tc-mig') as unknown as Record<string, unknown>;
    migrated.migration = {
      schema: 'aitest/case-migration@1',
      status: 'draft',
      generated_at: '2026-12-25T05:00:00.000Z',
      generated_by: 'legacy-migrator',
      source_file: 'cases/legacy/tc-mig.yaml',
      source_sha256: 'a'.repeat(64),
    };
    const file = writeBundleFile(
      h.projectDir,
      bundle({}, { task_id: 'task-cli-migration', autonomy_level: 'L2' }),
      'migration.yaml',
    );
    const migratedDeps = deps(
      stageHandlers({ cases: [migrated as unknown as ReturnType<typeof caseDef>] }),
    );
    const start = await h.run(['task', 'start', '--bundle', file, '--json'], {
      cwd: h.projectDir,
      deps: migratedDeps,
    });
    expect(start.code).toBe(3);
    const refused = await h.run(
      ['task', 'confirm', 'task-cli-migration', '--scope', 'cases', '--all', '--by', 'reviewer', '--json'],
      { cwd: h.projectDir, deps: migratedDeps },
    );
    expect(refused.code).toBe(1);
    const accepted = await h.run(
      [
        'task',
        'confirm',
        'task-cli-migration',
        '--scope',
        'cases',
        '--all',
        '--by',
        'reviewer',
        '--accept-migration',
        '--json',
      ],
      { cwd: h.projectDir, deps: migratedDeps },
    );
    expect(accepted.code).toBe(0);
    expect((parseEnvelope(accepted.out).data as Record<string, unknown>).state).toBe('READY_TO_EXECUTE');
  });

  it('L3 写任务 CLI：confirm --scope write --all', async () => {
    const h = await harness();
    // 启用写策略与能力文件
    const loaded = loadProject(h.projectDir);
    loaded.data.write_policy = {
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
    saveProject(loaded);
    const capDir = path.join(h.projectDir, 'capabilities');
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
    const file = writeBundleFile(
      h.projectDir,
      bundle({}, { task_id: 'task-cli-write', autonomy_level: 'L3', execution_mode: 'readonly_then_write' }),
      'write.yaml',
    );
    const writeDeps = deps(stageHandlers({ plan: writePlan(), cases: [writeCaseDef()] }));
    const start = await h.run(['task', 'start', '--bundle', file, '--json'], {
      cwd: h.projectDir,
      deps: writeDeps,
    });
    expect(start.code).toBe(3);
    const confirmWrite = await h.run(
      ['task', 'confirm', 'task-cli-write', '--scope', 'write', '--all', '--approval-ref', 'ref-1', '--by', 'operator', '--json'],
      { cwd: h.projectDir, deps: writeDeps },
    );
    expect(confirmWrite.code).toBe(0);
    const confirmCases = await h.run(
      ['task', 'confirm', 'task-cli-write', '--scope', 'cases', '--all', '--by', 'reviewer', '--json'],
      { cwd: h.projectDir, deps: writeDeps },
    );
    expect(confirmCases.code).toBe(0);
    expect((parseEnvelope(confirmCases.out).data as Record<string, unknown>).state).toBe('READY_TO_EXECUTE');
  });
});

describe('knowledge CLI', () => {
  function knowledgeLoader(captured: Record<string, unknown> = {}) {
    return async (specifier: string) => {
      if (specifier !== '../knowledge/index.js') {
        return {};
      }
      return {
        KnowledgeStore: class {
          readonly dir: string;
          constructor(projectDir: string) {
            this.dir = projectDir;
          }
          status(options: unknown) {
            captured.statusOptions = options;
            return { total_entries: 2, entries: [], next_cursor: null };
          }
        },
        verifyKnowledgeOnUse: async (_store: unknown, options: Record<string, unknown>) => {
          captured.verifyOptions = options;
          return { verified: [], stale: [], failed: [] };
        },
        importLegacyKnowledge: async (options: Record<string, unknown>) => {
          captured.importOptions = options;
          return { dry_run: options.dryRun === true, imported: 1, updated: 0, skipped: 0, errors: [] };
        },
      };
    };
  }

  it('status / verify / import-legacy 委托知识模块并校验参数', async () => {
    const h = await harness();
    const captured: Record<string, unknown> = {};
    const loader = knowledgeLoader(captured);
    const status = await h.run(['knowledge', 'status', '--limit', '5', '--cursor', '1', '--json'], {
      cwd: h.projectDir,
      deps: { moduleLoader: loader },
    });
    expect(status.code).toBe(0);
    expect((parseEnvelope(status.out).data as Record<string, unknown>).total_entries).toBe(2);
    expect(captured.statusOptions).toMatchObject({ limit: 5, cursor: '1' });
    const statusHuman = await h.run(['knowledge', 'status'], {
      cwd: h.projectDir,
      deps: { moduleLoader: loader },
    });
    expect(statusHuman.code).toBe(0);
    expect(statusHuman.out).toContain('知识目录');
    const badLimit = await h.run(['knowledge', 'status', '--limit', '0', '--json'], {
      cwd: h.projectDir,
      deps: { moduleLoader: loader },
    });
    expect(badLimit.code).toBe(2);

    vi.stubGlobal('fetch', vi.fn(async (url: string) => ({ ok: url.includes('/ok') })));
    const verify = await h.run(
      ['knowledge', 'verify', '--id', 'map-1', '--id', 'page-1', '--base-url', 'http://127.0.0.1:4173', '--json'],
      { cwd: h.projectDir, deps: { moduleLoader: loader } },
    );
    expect(verify.code).toBe(0);
    const verifyOptions = captured.verifyOptions as { ids: string[]; probe: Record<string, unknown> };
    expect(verifyOptions.ids).toEqual(['map-1', 'page-1']);
    const probe = verifyOptions.probe as { pageReachable: (page: { url_pattern?: string }) => Promise<boolean> };
    expect(await probe.pageReachable({ url_pattern: '/ok' })).toBe(true);
    expect(await probe.pageReachable({ url_pattern: 'http://127.0.0.1:4173/fail' })).toBe(false);
    expect(await probe.pageReachable({ url_pattern: '' })).toBe(true);
    expect(await probe.pageReachable({ url_pattern: 'http://[bad' })).toBe(false);
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new Error('network');
    }));
    expect(await probe.pageReachable({ url_pattern: '/ok' })).toBe(false);
    const verifyHuman = await h.run(['knowledge', 'verify'], {
      cwd: h.projectDir,
      deps: { moduleLoader: loader },
    });
    expect(verifyHuman.code).toBe(0);
    expect(verifyHuman.out).toContain('知识核验完成');

    const importDry = await h.run(['knowledge', 'import-legacy', '--dry-run', '--json'], {
      cwd: h.projectDir,
      deps: { moduleLoader: loader },
    });
    expect(importDry.code).toBe(0);
    expect((parseEnvelope(importDry.out).data as Record<string, unknown>).dry_run).toBe(true);
    const importHuman = await h.run(['knowledge', 'import-legacy'], {
      cwd: h.projectDir,
      deps: { moduleLoader: loader },
    });
    expect(importHuman.code).toBe(0);
    expect(importHuman.out).toContain('旧知识导入完成');
  });

  it('知识模块缺失时返回 FAILED/internal_error', async () => {
    const h = await harness();
    const missing = await h.run(['knowledge', 'status', '--json'], {
      cwd: h.projectDir,
      deps: { moduleLoader: async () => ({}), now: () => new Date('2026-12-25T05:00:00.000Z') },
    });
    expect(missing.code).toBe(1);
    const error = parseEnvelope(missing.out).error as Record<string, unknown>;
    expect(error.code).toBe('FAILED');
    expect(error.reason_code).toBe('internal_error');
  });
});

describe('eval CLI', () => {
  it('参数校验、模块缺失、成功与硬门禁失败', async () => {
    const h = await harness();
    const noSuite = await h.run(['eval', 'run', '--variant', 'clean', '--json'], {
      cwd: h.projectDir,
    });
    expect(noSuite.code).toBe(2);
    const badVariant = await h.run(['eval', 'run', '--suite', 'suite', '--variant', 'bad', '--json'], {
      cwd: h.projectDir,
    });
    expect(badVariant.code).toBe(2);
    const badRepeat = await h.run(
      ['eval', 'run', '--suite', 'suite', '--variant', 'clean', '--repeat', '0', '--json'],
      { cwd: h.projectDir },
    );
    expect(badRepeat.code).toBe(2);

    const missing = await h.run(
      ['eval', 'run', '--suite', 'suite', '--variant', 'clean', '--json'],
      { cwd: h.projectDir, deps: { moduleLoader: async () => ({}) } },
    );
    expect(missing.code).toBe(1);

    let captured: Record<string, unknown> | undefined;
    const okLoader = async () => ({
      runEvalSuite: async (params: Record<string, unknown>) => {
        captured = params;
        return { report_path: 'out/report.json', summary: { passed: 1 } };
      },
    });
    const ok = await h.run(
      ['eval', 'run', '--suite', 'suite', '--variant', 'clean', '--repeat', '2', '--out', 'out', '--baseline', 'base.json', '--config', 'aitest.yaml', '--json'],
      { cwd: h.projectDir, deps: { moduleLoader: okLoader } },
    );
    expect(ok.code).toBe(0);
    expect((parseEnvelope(ok.out).data as Record<string, unknown>).report_path).toBe('out/report.json');
    expect(captured).toMatchObject({
      suite: path.join(h.projectDir, 'suite'),
      variant: 'clean',
      repeat: 2,
      outDir: path.join(h.projectDir, 'out'),
      baseline: path.join(h.projectDir, 'base.json'),
      configPath: path.join(h.projectDir, 'aitest.yaml'),
    });
    const okHuman = await h.run(['eval', 'run', '--suite', 'suite', '--variant', 'clean'], {
      cwd: h.projectDir,
      deps: { moduleLoader: okLoader },
    });
    expect(okHuman.code).toBe(0);
    expect(okHuman.out).toContain('评估完成');

    const gateFail = await h.run(
      ['eval', 'run', '--suite', 'suite', '--variant', 'seeded', '--json'],
      {
        cwd: h.projectDir,
        deps: {
          moduleLoader: async () => ({
            runEval: () => ({ hard_gate_failed: true, report_path: 'out/report.json' }),
          }),
        },
      },
    );
    expect(gateFail.code).toBe(3);
    expect(parseEnvelope(gateFail.out).error).toMatchObject({ code: 'BLOCKED', reason_code: 'gate_failed' });

    const exitThree = await h.run(
      ['eval', 'run', '--suite', 'suite', '--variant', 'mixed', '--json'],
      {
        cwd: h.projectDir,
        deps: { moduleLoader: async () => ({ runEvalSuite: () => ({ exit_code: 3 }) }) },
      },
    );
    expect(exitThree.code).toBe(3);
    const nullResult = await h.run(
      ['eval', 'run', '--suite', 'suite', '--variant', 'clean', '--json'],
      {
        cwd: h.projectDir,
        deps: { moduleLoader: async () => ({ runEvalSuite: () => null }) },
      },
    );
    expect(nullResult.code).toBe(0);
    expect((parseEnvelope(nullResult.out).data as Record<string, unknown>).report_path).toBeNull();
  });
});
