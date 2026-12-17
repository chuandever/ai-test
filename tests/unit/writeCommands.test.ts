import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { runCli } from '../../src/commands/index.js';
import { loadProject } from '../../src/core/project.js';
import { createRunDirectory } from '../../src/core/audit.js';
import { writeRunArtifacts } from '../../src/core/report.js';
import type { RunResult } from '../../src/types.js';
import { cleanup, tempDir } from '../helpers.js';

const dirs: string[] = [];

interface Harness {
  run: (args: string[], cwd?: string) => Promise<number>;
  out: () => string;
  err: () => string;
  root: string;
  work: string;
  home: string;
}

function harness(): Harness {
  const root = tempDir('aitest-write-cli-');
  dirs.push(root);
  const work = path.join(root, 'work');
  const home = path.join(root, 'home');
  fs.mkdirSync(work, { recursive: true });
  let outLines: string[] = [];
  let errLines: string[] = [];
  return {
    root,
    work,
    home,
    out: () => outLines.join('\n'),
    err: () => errLines.join('\n'),
    run: async (args: string[], cwd?: string) => {
      outLines = [];
      errLines = [];
      return runCli(args, {
        cwd: cwd ?? work,
        home,
        env: { DEMO_USER: 'demo', DEMO_PASSWORD: 'demo123' },
        out: (line) => outLines.push(line ?? ''),
        err: (line) => errLines.push(line ?? ''),
      });
    },
  };
}

const CREATE_CAPABILITY = `id: items.create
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
`;

const INVALID_CAPABILITY = `id: items.invalid
title: 缺少回读
effect: write
operation: data.seed
scope: data
request:
  method: POST
  path: /api/items
reversible: none
`;

const PLAN = `id: demo.plan
title: 写计划
read_only: false
environment: local
scope: data
steps:
  - id: seed
    action: seed
    capability: items.create
    handle: item
    input:
      name: 记录
  - id: cleanup
    action: cleanup
    handle: item
`;

async function initProject(h: Harness): Promise<string> {
  expect(await h.run(['init', 'demo', '--base-url', 'http://127.0.0.1:4173'])).toBe(0);
  const dir = path.join(h.work, 'demo');
  fs.mkdirSync(path.join(dir, 'capabilities'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'capabilities', 'items.create.yaml'), CREATE_CAPABILITY);
  fs.mkdirSync(path.join(dir, 'plans'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'plans', 'plan.yaml'), PLAN);
  return dir;
}

function applyResult(): RunResult {
  return {
    run_id: 'apply-1',
    kind: 'apply',
    project: 'demo',
    started_at: '2026-12-07T10:00:00.000Z',
    finished_at: '2026-12-07T10:00:05.000Z',
    status: 'blocked',
    summary: { total: 1, passed: 0, failed: 0, blocked: 1 },
    apply: { plan: { id: 'demo.plan', title: '写计划', file: 'plans/plan.yaml' }, read_only: false },
    write: {
      authorized: false,
      auth_ref: null,
      environment: 'local',
      scope: 'data',
      max_writes_per_run: 10,
      writes: 0,
      rollback_mode: 'auto',
      actions: [],
      cleanup: {
        ok: false,
        attempted: 1,
        records: [],
        residue: [
          {
            handle: 'item',
            capability: 'items.create',
            kind: 'cleanup',
            ok: false,
            message: '清理失败',
            residue: 'item: 残留',
            at: '2026-12-07T10:00:04.000Z',
          },
        ],
      },
    },
    steps: [],
    blockers: [{ code: 'cleanup', message: '清理失败' }],
    evidence_dir: 'iterations/2026-12/runs/apply-1/screenshots',
    audit_file: 'iterations/2026-12/runs/apply-1/audit.jsonl',
  };
}

afterEach(() => {
  while (dirs.length > 0) {
    cleanup(dirs.pop() as string);
  }
});

describe('能力与写授权命令', () => {
  it('capability list 展示能力、坏文件与 JSON', async () => {
    const h = harness();
    const dir = await initProject(h);
    fs.writeFileSync(path.join(dir, 'capabilities', 'bad.yaml'), INVALID_CAPABILITY);
    fs.writeFileSync(path.join(dir, 'capabilities', 'broken.yaml'), 'a: [');
    expect(await h.run(['capability', 'list'])).toBe(1);
    expect(h.out()).toContain('items.create');
    expect(h.out()).toContain('不可执行');
    expect(h.out()).toContain('加载失败的文件');
    expect(await h.run(['capability', 'list', '--json'])).toBe(1);
    const output = JSON.parse(h.out()) as {
      capabilities: Array<{ id: string; executable: boolean }>;
      errors: unknown[];
    };
    expect(output.capabilities.find((item) => item.id === 'items.create')?.executable).toBe(true);
    expect(output.errors.length).toBeGreaterThan(0);
  }, 30_000);

  it('capability validate 校验单文件与整个能力库', async () => {
    const h = harness();
    const dir = await initProject(h);
    const valid = path.join(dir, 'capabilities', 'items.create.yaml');
    expect(await h.run(['capability', 'validate', valid])).toBe(0);
    expect(h.out()).toContain('能力校验通过');
    fs.writeFileSync(path.join(dir, 'capabilities', 'invalid.yaml'), INVALID_CAPABILITY);
    expect(await h.run(['capability', 'validate'])).toBe(1);
    expect(h.out()).toContain('不可执行能力');
    expect(await h.run(['capability', 'validate', path.join(dir, 'missing.yaml')])).toBe(1);
    expect(h.err()).toContain('能力文件不存在');
    const invalid = path.join(dir, 'capabilities', 'invalid.yaml');
    expect(await h.run(['capability', 'validate', invalid, '--json'])).toBe(1);
    const output = JSON.parse(h.out()) as { status: string; problems: string[] };
    expect(output.status).toBe('error');
    expect(output.problems.length).toBeGreaterThan(0);
  }, 30_000);

  it('capability show 输出定义与状态', async () => {
    const h = harness();
    await initProject(h);
    expect(await h.run(['capability', 'show', 'items.create'])).toBe(0);
    expect(h.out()).toContain('items.create');
    expect(h.out()).toContain('apply: direct');
    expect(await h.run(['capability', 'show', 'items.create', '--json'])).toBe(0);
    const output = JSON.parse(h.out()) as { executable: boolean; capability: { id: string } };
    expect(output.executable).toBe(true);
    expect(output.capability.id).toBe('items.create');
    expect(await h.run(['capability', 'show', 'missing'])).toBe(1);
    expect(h.err()).toContain('找不到可用的能力');
  }, 30_000);

  it('write policy show / set 全部分支', async () => {
    const h = harness();
    await initProject(h);
    expect(await h.run(['write', 'policy', 'show'])).toBe(0);
    expect(h.out()).toContain('状态：denied');
    expect(h.out()).toContain('授权时间窗：不限');

    expect(await h.run(['write', 'policy', 'set'])).toBe(2);
    expect(h.err()).toContain('没有提供要修改的字段');

    expect(
      await h.run([
        'write',
        'policy',
        'set',
        '--status',
        'approved',
        '--allow-op',
        'data.seed',
        '--allow-env',
        'local',
        '--allow-scope',
        'data',
        '--approval-ref',
        'ref',
        '--window-from',
        '2026-12-07T10:00:00Z',
        '--window-to',
        '2026-12-07T12:00:00Z',
        '--max-writes',
        '5',
        '--rollback',
        'auto',
        '--note',
        '测试授权',
      ]),
    ).toBe(0);
    expect(h.out()).toContain('状态：approved');
    expect(h.out()).toContain('单次运行写入上限：5');

    expect(await h.run(['write', 'policy', 'set', '--clear-window'])).toBe(0);
    expect(h.out()).toContain('授权时间窗：不限');
    expect(await h.run(['write', 'policy', 'set', '--allow-irreversible'])).toBe(0);
    expect(h.out()).toContain('允许不可逆操作：是');
    expect(await h.run(['write', 'policy', 'set', '--revoke-irreversible'])).toBe(0);
    expect(h.out()).toContain('允许不可逆操作：否');
    expect(await h.run(['write', 'policy', 'set', '--forbid-op', 'data.delete'])).toBe(0);
    expect(h.out()).toContain('禁止操作：data.delete');
    expect(await h.run(['write', 'policy', 'set', '--allow-op', 'data.seed,data.update'])).toBe(0);
    expect(h.out()).toContain('允许操作：data.seed, data.update');

    expect(await h.run(['write', 'policy', 'set', '--window-from', 'bad'])).toBe(2);
    expect(h.err()).toContain('无法解析');
    expect(await h.run(['write', 'policy', 'set', '--window-to', 'bad'])).toBe(2);
    expect(h.err()).toContain('无法解析');

    expect(await h.run(['write', 'policy', 'set', '--status', 'approved'])).toBe(0);
    expect(await h.run(['write', 'policy', 'set', '--status', 'pending_authorization'])).toBe(0);
    expect(h.out()).toContain('状态：pending_authorization');

    const auditFile = path.join(h.work, 'demo', 'knowledge', 'audit', 'events.jsonl');
    const events = fs
      .readFileSync(auditFile, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    const policyEvents = events.filter((event) => event.kind === 'policy');
    expect(policyEvents.length).toBeGreaterThan(0);
    const setEvent = policyEvents.find((event) => event.action === 'write.policy.set');
    expect(setEvent?.actor).toBeTruthy();
    expect(typeof setEvent?.detail).toBe('string');
    expect(String(setEvent?.detail)).toContain('"before"');
    expect(String(setEvent?.detail)).toContain('"after"');
    expect(policyEvents.some((event) => event.action === 'write.policy.show')).toBe(true);
  }, 30_000);

  it('approved 缺字段与非法回滚方式被拒绝', async () => {
    const h = harness();
    await initProject(h);
    expect(await h.run(['write', 'policy', 'set', '--status', 'approved'])).toBe(2);
    expect(h.err()).toContain('--approval-ref');

    expect(
      await h.run([
        'write',
        'policy',
        'set',
        '--status',
        'approved',
        '--allow-op',
        'data.seed',
        '--allow-env',
        'local',
        '--allow-scope',
        'data',
        '--approval-ref',
        'ref',
        '--rollback',
        'none',
      ]),
    ).toBe(2);
    expect(h.err()).toContain('rollback 不能是 none');

    expect(
      await h.run([
        'write',
        'policy',
        'set',
        '--status',
        'approved',
        '--allow-env',
        'local',
        '--allow-scope',
        'data',
        '--approval-ref',
        'ref',
      ]),
    ).toBe(2);
    expect(h.err()).toContain('--allow-op');

    expect(
      await h.run([
        'write',
        'policy',
        'set',
        '--status',
        'approved',
        '--allow-op',
        'data.seed',
        '--allow-scope',
        'data',
        '--approval-ref',
        'ref',
      ]),
    ).toBe(2);
    expect(h.err()).toContain('--allow-env');

    expect(
      await h.run([
        'write',
        'policy',
        'set',
        '--status',
        'approved',
        '--allow-op',
        'data.seed',
        '--allow-env',
        'local',
        '--approval-ref',
        'ref',
      ]),
    ).toBe(2);
    expect(h.err()).toContain('--allow-scope');

    expect(await h.run(['write', 'policy', 'set', '--status', 'nope'])).toBe(2);
    expect(h.err()).toContain('--status');
    expect(await h.run(['write', 'policy', 'set', '--window-from', '2026-12-07T12:00:00Z', '--window-to', '2026-12-07T10:00:00Z'])).toBe(2);
    expect(h.err()).toContain('起点晚于终点');
    expect(await h.run(['write', 'policy', 'set', '--max-writes', '0'])).toBe(2);
    expect(h.err()).toContain('--max-writes');
    expect(await h.run(['write', 'policy', 'set', '--rollback', 'other'])).toBe(2);
    expect(h.err()).toContain('--rollback');
  }, 30_000);
});

describe('写计划命令', () => {
  it('apply validate 通过并报告引用问题', async () => {
    const h = harness();
    const dir = await initProject(h);
    const plan = path.join(dir, 'plans', 'plan.yaml');
    expect(await h.run(['apply', 'validate', plan])).toBe(0);
    expect(h.out()).toContain('写计划校验通过');

    fs.writeFileSync(
      path.join(dir, 'plans', 'bad.yaml'),
      PLAN.replace('capability: items.create', 'capability: missing'),
    );
    expect(await h.run(['apply', 'validate', path.join(dir, 'plans', 'bad.yaml'), '--json'])).toBe(1);
    const output = JSON.parse(h.out()) as { status: string; problems: string[] };
    expect(output.status).toBe('error');
    expect(output.problems[0]).toMatch(/找不到可用的能力/);

    fs.writeFileSync(
      path.join(dir, 'plans', 'read.yaml'),
      PLAN.replace('action: seed', 'action: query'),
    );
    expect(await h.run(['apply', 'validate', path.join(dir, 'plans', 'read.yaml')])).toBe(1);
    expect(h.out()).toContain('查询动作引用了非只读能力');
  }, 30_000);

  it('apply validate 拒绝缺少 handle 的可清理写步骤', async () => {
    const h = harness();
    const dir = await initProject(h);
    fs.writeFileSync(
      path.join(dir, 'plans', 'no-handle.yaml'),
      `id: no-handle
title: 缺少句柄
read_only: false
steps:
  - id: seed
    action: seed
    capability: items.create
    input:
      name: 记录
`,
    );
    expect(await h.run(['apply', 'validate', path.join(dir, 'plans', 'no-handle.yaml'), '--json'])).toBe(1);
    const output = JSON.parse(h.out()) as { problems: string[] };
    expect(output.problems.join('；')).toMatch(/必须声明 handle/);
  }, 30_000);

  it('不可逆能力按项目策略显示可执行状态', async () => {
    const h = harness();
    const dir = await initProject(h);
    fs.writeFileSync(
      path.join(dir, 'capabilities', 'purge.yaml'),
      `id: data.purge
title: 清空数据
effect: destructive
operation: data.purge
scope: data
irreversible: true
reversible: none
request:
  method: DELETE
  path: /api/items/1
readback:
  path: /api/items/1
  status: 404
  exists: false
`,
    );
    expect(await h.run(['capability', 'list'])).toBe(0);
    expect(h.out()).toContain('data.purge');
    expect(h.out()).toContain('不可执行（不可逆操作未授权）');

    expect(
      await h.run([
        'write',
        'policy',
        'set',
        '--status',
        'approved',
        '--allow-op',
        '*',
        '--allow-env',
        'local',
        '--allow-scope',
        'data',
        '--approval-ref',
        'ref',
        '--allow-irreversible',
      ]),
    ).toBe(0);
    expect(await h.run(['capability', 'list'])).toBe(0);
    expect(h.out()).toContain('不可执行（不可逆操作未授权）');

    expect(await h.run(['write', 'policy', 'set', '--allow-op', 'data.purge'])).toBe(0);
    expect(await h.run(['capability', 'list'])).toBe(0);
    expect(h.out()).toContain('可执行（不可逆，无清理）');
  }, 30_000);

  it('apply status 在没有写计划运行时返回用法错误', async () => {
    const h = harness();
    const dir = await initProject(h);
    expect(await h.run(['apply', 'status'], dir)).toBe(2);
    expect(h.err()).toContain('还没有写计划运行记录');
  }, 30_000);

  it('apply status 读取写计划运行并拒绝非写计划', async () => {
    const h = harness();
    const dir = await initProject(h);
    const project = loadProject(dir);
    const { runDir } = createRunDirectory(project, '2026-12', 'apply-1');
    writeRunArtifacts(project, runDir, applyResult());
    expect(await h.run(['apply', 'status'], dir)).toBe(0);
    expect(h.out()).toContain('清理：失败');
    expect(h.out()).toContain('残留');
    expect(await h.run(['apply', 'status', 'apply-1', '--json'], dir)).toBe(0);
    const output = JSON.parse(h.out()) as { run: { kind: string; status: string } };
    expect(output.run.kind).toBe('apply');

    const caseResult: RunResult = {
      ...applyResult(),
      run_id: 'case-1',
      kind: 'case',
      case: { id: 'c', title: 't', file: 'c.yaml', read_only: true },
    };
    const { runDir: caseDir } = createRunDirectory(project, '2026-12', 'case-1');
    writeRunArtifacts(project, caseDir, caseResult);
    expect(await h.run(['apply', 'status', 'case-1'], dir)).toBe(2);
    expect(h.err()).toContain('不是写计划');
    expect(await h.run(['apply', 'status', 'missing'], dir)).toBe(1);
    expect(h.err()).toContain('未找到运行记录');
  }, 30_000);

  it('apply run 对坏计划与非法超时给出用法错误', async () => {
    const h = harness();
    const dir = await initProject(h);
    expect(await h.run(['apply', 'run', path.join(dir, 'plans', 'missing.yaml')])).toBe(1);
    expect(h.err()).toContain('写计划文件不存在');
    expect(await h.run(['apply', 'run', path.join(dir, 'plans', 'plan.yaml'), '--timeout', 'abc'])).toBe(2);
    expect(h.err()).toContain('--timeout 需要正数');
  }, 30_000);
});