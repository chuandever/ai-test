import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { runCli } from '../../src/commands/index.js';
import { AuditLog, readProjectAudit } from '../../src/core/audit.js';
import { loginStatePath, openSession, performLogin, storageStatePath } from '../../src/core/browser.js';
import { KnowledgeStore } from '../../src/core/kb.js';
import { loadProject } from '../../src/core/project.js';
import { cleanup, tempDir } from '../helpers.js';
import { TOOL_VERSION } from '../../src/core/version.js';

let server: ChildProcess | undefined;
let port = 0;
let root = '';
let home = '';
let work = '';
let projectDir = '';
const outLines: string[] = [];
const errLines: string[] = [];

const caseFile = path.resolve('examples/demo-app/cases/items-readonly.yaml');
const failingCaseFile = path.resolve('examples/demo-app/cases/failing-example.yaml');
const blockedCaseFile = path.resolve('examples/demo-app/cases/blocked-write.yaml');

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
      if (response.status === 200) {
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

async function cli(args: string[], cwd = work): Promise<number> {
  outLines.length = 0;
  errLines.length = 0;
  return runCli(args, {
    cwd,
    home,
    env: { ...process.env, DEMO_USER: 'demo', DEMO_PASSWORD: 'demo123' },
    out: (line) => outLines.push(line ?? ''),
    err: (line) => errLines.push(line ?? ''),
  });
}

beforeAll(async () => {
  port = await freePort();
  server = spawn(process.execPath, ['examples/demo-app/server.mjs', '--port', String(port)], {
    cwd: path.resolve('.'),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  await waitForServer(`${baseUrl()}/login`);

  root = tempDir('aitest-integration-');
  home = path.join(root, 'home');
  work = path.join(root, 'work');
  fs.mkdirSync(work, { recursive: true });
});

afterAll(() => {
  server?.kill('SIGTERM');
  if (root) {
    cleanup(root);
  }
});

describe('demo-app end to end', () => {
  it('init → login → explore → kb search → case run → report', async () => {
    expect(
      await cli([
        'init',
        'demo',
        '--base-url',
        baseUrl(),
        '--read-post',
        '/api/items/query',
        '--json',
      ]),
    ).toBe(0);
    const created = JSON.parse(outLines.join('\n')) as { project: { path: string } };
    projectDir = created.project.path;
    expect(fs.existsSync(path.join(projectDir, 'project.yaml'))).toBe(true);

    expect(
      await cli(
        [
          'auth',
          'set',
          '--username-ref',
          'env:DEMO_USER',
          '--password-ref',
          'env:DEMO_PASSWORD',
          '--login-path',
          '/login',
          '--success-url-contains',
          '/app',
        ],
        projectDir,
      ),
    ).toBe(0);

    expect(await cli(['login'], projectDir)).toBe(0);
    expect(outLines.join('\n')).toContain('登录成功');
    const project = loadProject(projectDir);
    const host = new URL(baseUrl()).hostname;
    const statePath = storageStatePath(project, host);
    expect(fs.existsSync(statePath)).toBe(true);
    if (process.platform !== 'win32') {
      expect(fs.statSync(statePath).mode & 0o777).toBe(0o600);
    }

    // 有效登录态下重复 login：复用并跳过表单填写。
    expect(await cli(['login'], projectDir)).toBe(0);
    expect(outLines.join('\n')).toContain('已复用有效登录态');

    // 失效登录态：探测到登录页后自动重新登录。
    fs.writeFileSync(statePath, JSON.stringify({ cookies: [], origins: [] }));
    expect(await cli(['login'], projectDir)).toBe(0);
    expect(outLines.join('\n')).toContain('登录成功');

    // --relogin 忽略有效登录态，强制重新登录。
    expect(await cli(['login', '--relogin'], projectDir)).toBe(0);
    expect(outLines.join('\n')).toContain('登录成功');
    expect(loginStatePath(project)).toBe(statePath);
    expect(project.data.questions.open.some((question) => question.topic === 'auth')).toBe(false);

    expect(
      await cli(['explore', '--module', '示例', '--max-pages', '10', '--json'], projectDir),
    ).toBe(0);
    const explore = JSON.parse(outLines.join('\n')) as {
      status: string;
      run: {
        summary: { pages: number; module_pages: number; knowledge_created: number; requests_read: number; requests_blocked: number };
        explore: { pages: Array<{ knowledge_id: string; url: string }>; gaps: Array<{ blocking: boolean }> };
      };
    };
    expect(explore.status).toBe('passed');
    expect(explore.run.summary.pages).toBeGreaterThanOrEqual(4);
    expect(explore.run.summary.module_pages).toBeGreaterThanOrEqual(1);
    expect(explore.run.summary.knowledge_created).toBeGreaterThanOrEqual(4);
    expect(explore.run.summary.requests_read).toBeGreaterThan(0);
    expect(explore.run.summary.requests_blocked).toBe(0);
    expect(explore.run.explore.pages.some((page) => page.url.includes('/app/items'))).toBe(true);
    expect(explore.run.explore.gaps.some((gap) => gap.blocking)).toBe(false);
    const exploreMeta = explore.run as unknown as {
      state: { value: string; source: string };
      environment: { id: string; base_url: string };
      version: { tool: string };
      resource_hash: { value: string };
    };
    expect(exploreMeta.state.value).toBe('unknown');
    expect(exploreMeta.environment.base_url).toBe(baseUrl());
    expect(exploreMeta.version.tool).toBe(TOOL_VERSION);
    expect(exploreMeta.resource_hash.value).toMatch(/^[0-9a-f]{64}$/);

    const store = new KnowledgeStore(loadProject(projectDir));
    const entries = store.exportJson();
    expect(entries.length).toBeGreaterThanOrEqual(4);
    expect(entries.every((entry) => entry.sources.length > 0)).toBe(true);
    expect(entries.every((entry) => entry.confidence.length > 0)).toBe(true);
    expect(store.list({ type: 'page' }).every((entry) => entry.evidence.length > 0)).toBe(true);

    expect(await cli(['kb', 'search', '示例', '--json'], projectDir)).toBe(0);
    const search = JSON.parse(outLines.join('\n')) as { results: unknown[] };
    expect(search.results.length).toBeGreaterThan(0);

    expect(await cli(['case', 'run', caseFile, '--json'], projectDir)).toBe(0);
    const caseRun = JSON.parse(outLines.join('\n')) as {
      status: string;
      run: { summary: { passed: number; total: number }; steps: Array<{ id: string; status: string }> };
    };
    expect(caseRun.status).toBe('passed');
    expect(caseRun.run.summary.passed).toBe(caseRun.run.summary.total);
    expect(caseRun.run.steps.every((step) => step.status === 'passed')).toBe(true);
    const caseMeta = caseRun.run as unknown as {
      state: { value: string; source: string };
      environment: { base_url: string };
      version: { tool: string };
      resource_hash: { value: string; algorithm: string; scope: string };
    };
    expect(caseMeta.state.value).toBe('unknown');
    expect(caseMeta.state.source).toBe('unknown');
    expect(caseMeta.environment.base_url).toBe(baseUrl());
    expect(caseMeta.version.tool).toBe(TOOL_VERSION);
    expect(caseMeta.resource_hash.algorithm).toBe('sha256');
    expect(caseMeta.resource_hash.scope).toBe('snapshot+requests');
    expect(caseMeta.resource_hash.value).toMatch(/^[0-9a-f]{64}$/);

    // 需求驱动用例：导入 → 生成上下文 → 草稿 → 确认 → 执行 → 报告追溯。
    expect(
      await cli(
        ['req', 'add', '--text', '# 示例需求\n\n列表至少 3 条。', '--id', 'REQ-DEMO'],
        projectDir,
      ),
    ).toBe(0);
    const reqDraft = path.join(projectDir, 'cases', 'draft', 'req-demo.yaml');
    fs.writeFileSync(
      reqDraft,
      [
        'schema: aitest/case@1',
        'id: req-demo-case',
        'title: 需求驱动：列表至少 3 条',
        'requirement_ids: [REQ-DEMO]',
        'expected_items:',
        '  - id: e-rows',
        '    description: 列表至少 3 条',
        'steps:',
        '  - id: open-login',
        '    action: goto',
        '    path: /login',
        '  - id: login',
        '    action: login',
        '    readback:',
        '      url_contains: /app',
        '  - id: open-list',
        '    action: click_link',
        '    text: 示例列表',
        '  - id: rows',
        '    action: expect_count',
        '    selector: "#items-table tbody tr"',
        '    min: 3',
        '    covers: [e-rows]',
        '  - id: capture',
        '    action: screenshot',
        '    name: req-demo',
      ].join('\n'),
      'utf8',
    );
    expect(await cli(['case', 'confirm', 'cases/draft/req-demo.yaml', '--by', 'tester'], projectDir)).toBe(0);
    expect(await cli(['case', 'run', 'cases/confirmed/req-demo-case.yaml'], projectDir)).toBe(0);
    expect(outLines.join('\n')).toContain('追溯：需求 REQ-DEMO');
    expect(await cli(['report', 'show', '--json'], projectDir)).toBe(0);
    const reqReport = JSON.parse(outLines.join('\n')) as {
      traceability?: {
        requirements: Array<{ id: string; found: boolean }>;
        case: { confirmed_by?: string; hash_verified: boolean };
        steps: Array<{ step_id: string; evidence: string[] }>;
      };
    };
    expect(reqReport.traceability?.requirements[0]?.id).toBe('REQ-DEMO');
    expect(reqReport.traceability?.requirements[0]?.found).toBe(true);
    expect(reqReport.traceability?.case.confirmed_by).toBe('tester');
    expect(reqReport.traceability?.case.hash_verified).toBe(true);
    expect(reqReport.traceability?.steps.some((step) => step.evidence.length > 0)).toBe(true);

    expect(await cli(['report', 'show', '--json'], projectDir)).toBe(0);
    const report = JSON.parse(outLines.join('\n')) as {
      run_id: string;
      status: string;
      version?: { tool: string };
      resource_hash?: { value: string };
      environment?: { base_url: string };
    };
    expect(report.run_id).toMatch(/^case-/);
    expect(report.status).toBe('passed');
    expect(report.version?.tool).toBe(TOOL_VERSION);
    expect(report.resource_hash?.value).toMatch(/^[0-9a-f]{64}$/);
    expect(report.environment?.base_url).toBe(baseUrl());

    const audit = readProjectAudit(loadProject(projectDir));
    expect(audit.some((event) => event.effect === 'read' && event.decision === 'allow')).toBe(true);
    expect(audit.some((event) => event.decision === 'deny')).toBe(false);
  }, 120_000);

  it('失败用例给出明确原因并以非零码退出', async () => {
    expect(await cli(['case', 'run', failingCaseFile, '--json'], projectDir)).toBe(1);
    const result = JSON.parse(outLines.join('\n')) as {
      status: string;
      run: { steps: Array<{ id: string; error?: { message: string } }>; blockers: unknown[] };
    };
    expect(result.status).toBe('failed');
    const failedStep = result.run.steps.find((step) => step.id === 'missing-element');
    expect(failedStep?.error?.message).toMatch(/断言失败/);
    expect(result.run.blockers).toHaveLength(0);
  }, 120_000);

  it('写操作链接被只读策略拦截并以阻塞码退出', async () => {
    expect(await cli(['case', 'run', blockedCaseFile, '--json'], projectDir)).toBe(3);
    const result = JSON.parse(outLines.join('\n')) as {
      status: string;
      run: { blockers: Array<{ code: string; message: string }> };
    };
    expect(result.status).toBe('blocked');
    expect(result.run.blockers[0]?.message).toMatch(/写操作/);
  }, 120_000);

  it('浏览器层拦截写请求与外域请求，服务端数据不变', async () => {
    const project = loadProject(projectDir);
    const audit = new AuditLog(project, 'guard-run');
    const session = await openSession(project, {
      runId: 'guard-run',
      audit,
      env: { ...process.env, DEMO_USER: 'demo', DEMO_PASSWORD: 'demo123' },
      timeoutMs: 15_000,
    });
    try {
      await performLogin(session, project, audit, {
        ...process.env,
        DEMO_USER: 'demo',
        DEMO_PASSWORD: 'demo123',
      });

      await session.page.goto(`${baseUrl()}/app/items`);
      await session.page.click('button:has-text("Delete")');
      await session.page.waitForFunction(
        () => ((window as unknown as { __aitest_guard?: unknown[] }).__aitest_guard?.length ?? 0) > 0,
      );
      const uiViolations = await session.guardViolations();
      expect(uiViolations.some((violation) => violation.text?.includes('Delete'))).toBe(true);

      const deleteResult = await session.page.evaluate(async (url: string) => {
        try {
          const response = await fetch(url, { method: 'DELETE' });
          return `status:${response.status}`;
        } catch {
          return 'blocked';
        }
      }, `${baseUrl()}/api/items/1`);
      expect(deleteResult).toBe('blocked');

      const externalResult = await session.page.evaluate(async () => {
        try {
          const response = await fetch('http://other.invalid/probe');
          return `status:${response.status}`;
        } catch {
          return 'blocked';
        }
      });
      expect(externalResult).toBe('blocked');

      const items = await session.page.evaluate(async (url: string) => {
        const response = await fetch(url);
        return (await response.json()) as { items: Array<{ id: number }> };
      }, `${baseUrl()}/api/items`);
      expect(items.items).toHaveLength(3);

      expect(await session.screenshot(project, 'no-evidence-dir')).toBeUndefined();
    } finally {
      await session.close();
    }

    expect(
      session.violations.some(
        (violation) => violation.type === 'network' && violation.method === 'DELETE',
      ),
    ).toBe(true);
    expect(session.violations.some((violation) => violation.detail.includes('白名单'))).toBe(true);
    expect(
      audit.denied().some((event) => event.method === 'DELETE' && event.decision === 'deny'),
    ).toBe(true);
  }, 120_000);

  it('只读 POST 声明不覆盖同路径写方法：POST 放行、写方法拦截', async () => {
    const guardRoot = path.join(work, 'method-gate');
    fs.mkdirSync(guardRoot, { recursive: true });
    // 声明放宽到 /api/items，使同路径的写方法也会命中声明路径。
    expect(
      await cli(['init', 'method-gate', '--base-url', baseUrl(), '--read-post', '/api/items', '--json'], guardRoot),
    ).toBe(0);
    const guardDir = path.join(guardRoot, 'method-gate');
    expect(
      await cli(
        [
          'auth',
          'set',
          '--username-ref',
          'env:DEMO_USER',
          '--password-ref',
          'env:DEMO_PASSWORD',
          '--login-path',
          '/login',
          '--success-url-contains',
          '/app',
        ],
        guardDir,
      ),
    ).toBe(0);
    expect(await cli(['login'], guardDir)).toBe(0);

    const project = loadProject(guardDir);
    const audit = new AuditLog(project, 'method-gate-run');
    const env = { ...process.env, DEMO_USER: 'demo', DEMO_PASSWORD: 'demo123' };
    const session = await openSession(project, {
      runId: 'method-gate-run',
      audit,
      env,
      timeoutMs: 15_000,
    });
    try {
      await performLogin(session, project, audit, env);
      await session.page.goto(`${baseUrl()}/app/items`);

      const postResult = await session.page.evaluate(async (url: string) => {
        const response = await fetch(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ keyword: '' }),
        });
        return `status:${response.status}`;
      }, `${baseUrl()}/api/items/query`);
      expect(postResult).toBe('status:200');

      for (const method of ['PUT', 'PATCH', 'DELETE']) {
        const result = await session.page.evaluate(
          async ({ url, method }: { url: string; method: string }) => {
            try {
              const response = await fetch(url, {
                method,
                headers: { 'content-type': 'application/json' },
                body: method === 'DELETE' ? undefined : JSON.stringify({ name: 'probe' }),
              });
              return `status:${response.status}`;
            } catch {
              return 'blocked';
            }
          },
          { url: `${baseUrl()}/api/items/1`, method },
        );
        expect(result, `${method} 应被网络守卫拦截`).toBe('blocked');
      }

      const items = await session.page.evaluate(async (url: string) => {
        const response = await fetch(url);
        return (await response.json()) as { items: Array<{ id: number }> };
      }, `${baseUrl()}/api/items`);
      expect(items.items).toHaveLength(3);
    } finally {
      await session.close();
    }

    expect(
      audit.events.some(
        (event) =>
          event.method === 'POST' &&
          event.url?.includes('/api/items/query') &&
          event.effect === 'read' &&
          event.decision === 'allow',
      ),
    ).toBe(true);
    for (const method of ['PUT', 'PATCH', 'DELETE']) {
      expect(
        audit.events.some(
          (event) =>
            event.method === method &&
            event.url?.includes('/api/items/1') &&
            event.effect === 'write' &&
            event.decision === 'deny',
        ),
        `${method} 审计应为 write/deny`,
      ).toBe(true);
    }
  }, 120_000);

  it('登录步骤复用有效态、失效态重登、缺凭据判 blocked', async () => {
    // 本用例自建项目并先保存登录态，不依赖其它用例留下的 projectDir。
    const reuseRoot = path.join(work, 'reuse');
    fs.mkdirSync(reuseRoot, { recursive: true });
    expect(
      await cli(
        ['init', 'reuse', '--base-url', baseUrl(), '--read-post', '/api/items/query', '--json'],
        reuseRoot,
      ),
    ).toBe(0);
    const reuseDir = path.join(reuseRoot, 'reuse');
    expect(
      await cli(
        [
          'auth',
          'set',
          '--username-ref',
          'env:DEMO_USER',
          '--password-ref',
          'env:DEMO_PASSWORD',
          '--login-path',
          '/login',
          '--success-url-contains',
          '/app',
        ],
        reuseDir,
      ),
    ).toBe(0);
    expect(await cli(['login'], reuseDir)).toBe(0);

    // 有效登录态：复用已保存会话，不再填写表单。
    expect(await cli(['case', 'run', caseFile, '--json'], reuseDir)).toBe(0);
    let auditEvents = readProjectAudit(loadProject(reuseDir));
    expect(auditEvents.some((event) => event.action === 'login.reuse')).toBe(true);

    // 失效登录态：探测到登录页后自动重新登录。
    const project = loadProject(reuseDir);
    const statePath = loginStatePath(project) as string;
    fs.writeFileSync(statePath, JSON.stringify({ cookies: [], origins: [] }), 'utf8');
    expect(await cli(['case', 'run', caseFile, '--json'], reuseDir)).toBe(0);
    auditEvents = readProjectAudit(loadProject(reuseDir));
    expect(auditEvents.some((event) => event.action === 'login.success')).toBe(true);

    // 无登录态且凭据环境变量缺失：blocked + credentials_missing。
    const noCredsRoot = path.join(work, 'no-creds');
    fs.mkdirSync(noCredsRoot, { recursive: true });
    expect(await cli(['init', 'no-creds', '--base-url', baseUrl(), '--json'], noCredsRoot)).toBe(0);
    const noCredsDir = path.join(noCredsRoot, 'no-creds');
    expect(
      await cli(
        [
          'auth',
          'set',
          '--username-ref',
          'env:AITEST_MISSING_USER',
          '--password-ref',
          'env:AITEST_MISSING_PASSWORD',
        ],
        noCredsDir,
      ),
    ).toBe(0);
    expect(await cli(['case', 'run', caseFile, '--json'], noCredsDir)).toBe(3);
    const blocked = JSON.parse(outLines.join('\n')) as {
      status: string;
      run: { blockers: Array<{ code: string }>; steps: Array<{ error?: { code?: string } }> };
    };
    expect(blocked.status).toBe('blocked');
    expect(blocked.run.blockers[0]?.code).toBe('credentials_missing');
    expect(blocked.run.steps.some((step) => step.error?.code === 'credentials_missing')).toBe(true);
  }, 240_000);

  it('未启用登录时跳过登录并复用匿名会话', async () => {
    fs.mkdirSync(path.join(work, 'anonymous'), { recursive: true });
    expect(
      await cli(['init', 'anonymous', '--base-url', baseUrl(), '--json'], path.join(work, 'anonymous')),
    ).toBe(0);
    const project = loadProject(path.join(work, 'anonymous', 'anonymous'));
    const audit = new AuditLog(project, 'anonymous-run');
    const session = await openSession(project, {
      runId: 'anonymous-run',
      audit,
      env: {},
      timeoutMs: 15_000,
    });
    try {
      await performLogin(session, project, audit, {});
      expect(await session.saveStorageState()).toBeUndefined();
      expect(loginStatePath(project)).toContain('knowledge');
      await session.page.goto(`${baseUrl()}/login`);
    } finally {
      await session.close();
    }
  }, 120_000);
});