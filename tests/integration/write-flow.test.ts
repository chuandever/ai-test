import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { runCli } from '../../src/commands/index.js';
import { readProjectAudit } from '../../src/core/audit.js';
import { loadProject } from '../../src/core/project.js';
import { cleanup, tempDir } from '../helpers.js';

let server: ChildProcess | undefined;
let port = 0;
let root = '';
let home = '';
let work = '';
let projectDir = '';
const outLines: string[] = [];
const errLines: string[] = [];

const sourceRoot = process.cwd();

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      if (!address || typeof address === 'string') {
        probe.close();
        reject(new Error('无法分配端口'));
        return;
      }
      const selected = address.port;
      probe.close(() => resolve(selected));
    });
  });
}

async function waitForServer(url: string, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const response = await fetch(url);
      if (response.ok || response.status === 302) {
        return;
      }
    } catch {
      // 服务尚未就绪，继续等待。
    }
    if (Date.now() > deadline) {
      throw new Error(`示例站点未在 ${timeoutMs}ms 内启动`);
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

function baseUrl(): string {
  return `http://127.0.0.1:${port}`;
}

async function cli(args: string[]): Promise<number> {
  outLines.length = 0;
  errLines.length = 0;
  return runCli(args, {
    cwd: projectDir,
    home,
    env: { ...process.env, DEMO_USER: 'demo', DEMO_PASSWORD: 'demo123' },
    out: (line) => outLines.push(line ?? ''),
    err: (line) => errLines.push(line ?? ''),
  });
}

function jsonOut<T>(): T {
  return JSON.parse(outLines.join('\n')) as T;
}

async function api(pathname: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`${baseUrl()}${pathname}`, {
    ...init,
    headers: {
      Cookie: 'demo_session=ok-demo',
      'Content-Type': 'application/json',
      ...(init.headers ?? {}),
    },
  });
}

async function items(): Promise<Array<{ id: number; name: string }>> {
  const response = await api('/api/items');
  const body = (await response.json()) as { items: Array<{ id: number; name: string }> };
  return body.items;
}

function copyCapabilities(): void {
  const source = path.join(sourceRoot, 'examples/demo-app/capabilities');
  const target = path.join(projectDir, 'capabilities');
  fs.mkdirSync(target, { recursive: true });
  for (const file of fs.readdirSync(source)) {
    fs.copyFileSync(path.join(source, file), path.join(target, file));
  }
}

function writeFile(relative: string, content: string): string {
  const target = path.join(projectDir, relative);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content);
  return target;
}

async function authorize(args: string[]): Promise<void> {
  const code = await cli([
    'write',
    'policy',
    'set',
    '--status',
    'approved',
    '--allow-op',
    'data.seed',
    '--allow-op',
    'data.update',
    '--allow-op',
    'data.generate',
    '--allow-op',
    'config.save',
    '--allow-env',
    'local',
    '--allow-scope',
    'data',
    '--allow-scope',
    'config',
    '--approval-ref',
    'test-approval',
    ...args,
  ]);
  expect(code).toBe(0);
}

beforeAll(async () => {
  port = await freePort();
  server = spawn(process.execPath, ['examples/demo-app/server.mjs', '--port', String(port)], {
    cwd: sourceRoot,
    stdio: 'ignore',
  });
  await waitForServer(`${baseUrl()}/login`);

  root = tempDir('aitest-write-');
  home = path.join(root, 'home');
  work = path.join(root, 'work');
  fs.mkdirSync(work, { recursive: true });
  expect(
    await runCli(['init', 'demo', '--base-url', baseUrl()], {
      cwd: work,
      home,
      out: () => undefined,
      err: () => undefined,
    }),
  ).toBe(0);
  projectDir = path.join(work, 'demo');
  copyCapabilities();
  expect(
    await cli([
      'auth',
      'set',
      '--username-ref',
      'env:DEMO_USER',
      '--password-ref',
      'env:DEMO_PASSWORD',
      '--login-path',
      '/login',
      '--auth-post',
      '/login',
    ]),
  ).toBe(0);
}, 120_000);

afterAll(() => {
  server?.kill();
  if (root) {
    cleanup(root);
  }
});

beforeEach(async () => {
  await api('/api/_reset', { method: 'POST' });
  expect(await cli(['write', 'policy', 'set', '--status', 'denied'])).toBe(0);
});

describe('写能力端到端', () => {
  it('造数 → 回读 → 更新 → 回读 → 恢复 → 删除，并留下审计', async () => {
    await authorize([]);
    const planFile = path.join(sourceRoot, 'examples/demo-app/plans/items-write.yaml');
    expect(await cli(['apply', 'run', planFile, '--json'])).toBe(0);
    const output = jsonOut<{
      status: string;
      report: string;
      run: {
        kind: string;
        write: {
          authorized: boolean;
          auth_ref: string;
          writes: number;
          actions: Array<{ operation: string; readback: { passed: boolean } }>;
          cleanup: { ok: boolean; attempted: number; residue: unknown[] };
        };
        steps: Array<{ id: string; status: string; readback?: Record<string, unknown> }>;
      };
    }>();
    expect(output.status).toBe('passed');
    expect(output.run.kind).toBe('apply');
    expect(output.run.write.authorized).toBe(true);
    expect(output.run.write.auth_ref).toBe('test-approval');
    expect(output.run.write.writes).toBe(2);
    expect(output.run.write.actions.every((action) => action.readback.passed)).toBe(true);
    expect(output.run.write.cleanup.ok).toBe(true);
    expect(output.run.write.cleanup.residue).toEqual([]);
    expect(output.run.steps.map((step) => step.status)).toEqual(
      Array(7).fill('passed'),
    );
    expect(fs.existsSync(output.report)).toBe(true);

    const names = (await items()).map((item) => item.name);
    expect(names.some((name) => name.startsWith('自动造数-'))).toBe(false);

    const audit = readProjectAudit(loadProject(projectDir));
    expect(
      audit.some(
        (event) =>
          event.kind === 'apply' &&
          event.effect === 'write' &&
          event.decision === 'allow' &&
          event.auth_ref === 'test-approval' &&
          event.method === 'POST',
      ),
    ).toBe(true);
    expect(audit.some((event) => event.kind === 'apply' && event.action.startsWith('cleanup.'))).toBe(true);
  }, 180_000);

  it('未授权时返回 no_write_auth，服务端数据不变', async () => {
    const before = await items();
    const planFile = path.join(sourceRoot, 'examples/demo-app/plans/items-write.yaml');
    expect(await cli(['apply', 'run', planFile, '--json'])).toBe(3);
    const output = jsonOut<{
      status: string;
      run: { blockers: Array<{ code: string }>; write: { writes: number } };
    }>();
    expect(output.status).toBe('blocked');
    expect(output.run.blockers[0]?.code).toBe('no_write_auth');
    expect(output.run.write.writes).toBe(0);
    expect(await items()).toHaveLength(before.length);
  }, 180_000);

  it('作用域越界返回 write_scope，服务端数据不变', async () => {
    expect(
      await cli([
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
        'config',
        '--approval-ref',
        'scope-test',
      ]),
    ).toBe(0);
    const before = await items();
    const planFile = path.join(sourceRoot, 'examples/demo-app/plans/items-write.yaml');
    expect(await cli(['apply', 'run', planFile, '--json'])).toBe(3);
    const output = jsonOut<{ run: { blockers: Array<{ code: string }> } }>();
    expect(output.run.blockers[0]?.code).toBe('write_scope');
    expect(await items()).toHaveLength(before.length);
  }, 180_000);

  it('配置写保存后重新读取，结束时恢复原值', async () => {
    await authorize([]);
    const planFile = path.join(sourceRoot, 'examples/demo-app/plans/settings-write.yaml');
    expect(await cli(['apply', 'run', planFile, '--json'])).toBe(0);
    const output = jsonOut<{
      run: { steps: Array<{ id: string; readback?: Record<string, unknown> }> };
    }>();
    const save = output.run.steps.find((step) => step.id === 'save-settings');
    expect(save?.readback).toMatchObject({ before: '示例站点' });
    expect(String(save?.readback?.after)).toMatch(/演示站点-/);
    const settings = (await (await api('/api/settings')).json()) as { siteName: string };
    expect(settings.siteName).toBe('示例站点');
  }, 180_000);

  it('清理失败返回 blocked: cleanup 并列出残留', async () => {
    await authorize([]);
    writeFile(
      'capabilities/items.bad-cleanup.yaml',
      `id: items.bad-cleanup
title: 清理会失败的造数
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
  path: /api/missing/\${result.id}
  readback:
    path: /api/items/\${result.id}
    exists: false
`,
    );
    const planFile = writeFile(
      'plans/bad-cleanup.yaml',
      `id: demo.bad-cleanup
title: 清理失败示例
read_only: false
environment: local
scope: data
steps:
  - id: seed
    action: seed
    capability: items.bad-cleanup
    handle: item
    input:
      name: "残留-\${run.short}"
`,
    );
    expect(await cli(['apply', 'run', planFile, '--json'])).toBe(3);
    const output = jsonOut<{
      status: string;
      run: {
        blockers: Array<{ code: string }>;
        write: { cleanup: { ok: boolean; residue: Array<{ handle: string; residue: string }> } };
      };
    }>();
    expect(output.status).toBe('blocked');
    expect(output.run.blockers.some((blocker) => blocker.code === 'cleanup')).toBe(true);
    expect(output.run.write.cleanup.ok).toBe(false);
    expect(output.run.write.cleanup.residue).toHaveLength(1);
    expect(output.run.write.cleanup.residue[0]?.handle).toBe('item');

    const leftover = (await items()).find((item) => item.name.startsWith('残留-'));
    expect(leftover).toBeDefined();
    if (leftover) {
      await api(`/api/items/${leftover.id}`, { method: 'DELETE' });
    }
  }, 180_000);

  it('manual 生效方式拒绝执行且不产生数据', async () => {
    expect(
      await cli([
        'write',
        'policy',
        'set',
        '--status',
        'approved',
        '--allow-op',
        'ops.manual',
        '--allow-env',
        'local',
        '--allow-scope',
        'ops',
        '--approval-ref',
        'manual-test',
      ]),
    ).toBe(0);
    const before = await items();
    const planFile = writeFile(
      'plans/manual.yaml',
      `id: demo.manual
title: 人工确认示例
read_only: false
environment: local
scope: ops
steps:
  - id: manual
    action: seed
    capability: ops.manual
    handle: item
`,
    );
    expect(await cli(['apply', 'run', planFile, '--json'])).toBe(3);
    const output = jsonOut<{ run: { blockers: Array<{ code: string }> } }>();
    expect(output.run.blockers[0]?.code).toBe('apply_manual');
    expect(await items()).toHaveLength(before.length);
  }, 180_000);

  it('写授权开启后只读用例仍可运行', async () => {
    await authorize([]);
    const caseFile = path.join(sourceRoot, 'examples/demo-app/cases/items-readonly.yaml');
    expect(await cli(['case', 'run', caseFile, '--json'])).toBe(0);
    const output = jsonOut<{ status: string }>();
    expect(output.status).toBe('passed');
  }, 180_000);

  it('幂等键重复提交返回同一条记录', async () => {
    const payload = JSON.stringify({ name: '幂等记录' });
    const first = await api('/api/items', {
      method: 'POST',
      headers: { 'Idempotency-Key': 'key-1' },
      body: payload,
    });
    const second = await api('/api/items', {
      method: 'POST',
      headers: { 'Idempotency-Key': 'key-1' },
      body: payload,
    });
    const firstBody = (await first.json()) as { id: number; idempotent?: boolean };
    const secondBody = (await second.json()) as { id: number; idempotent?: boolean };
    expect(first.status).toBe(201);
    expect(second.status).toBe(200);
    expect(secondBody.id).toBe(firstBody.id);
    expect(secondBody.idempotent).toBe(true);
  }, 60_000);
});