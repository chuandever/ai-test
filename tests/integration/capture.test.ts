import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { runCli } from '../../src/commands/index.js';
import { AuditLog, createRunDirectory } from '../../src/core/audit.js';
import { openSession } from '../../src/core/browser.js';
import { PlaywrightCaseDriver } from '../../src/core/caseDriver.js';
import { effectiveCaseCapture, parseCaseDefinition, runCase } from '../../src/core/caseRunner.js';
import { isoMonth, readJsonLines, relativePosix } from '../../src/core/fsx.js';
import { loadProject } from '../../src/core/project.js';
import { writeRunArtifacts } from '../../src/core/report.js';
import { cleanup, tempDir } from '../helpers.js';

let server: ChildProcess | undefined;
let port = 0;
let root = '';
let home = '';
let work = '';
let projectDir = '';
const outLines: string[] = [];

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
  return runCli(args, {
    cwd,
    home,
    env: { ...process.env, DEMO_USER: 'demo', DEMO_PASSWORD: 'demo123' },
    out: (line) => outLines.push(line ?? ''),
    err: () => undefined,
  });
}

beforeAll(async () => {
  port = await freePort();
  server = spawn(process.execPath, ['examples/demo-app/server.mjs', '--port', String(port)], {
    cwd: path.resolve('.'),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  await waitForServer(`${baseUrl()}/login`);

  root = tempDir('aitest-capture-');
  home = path.join(root, 'home');
  work = path.join(root, 'work');
  fs.mkdirSync(work, { recursive: true });
  expect(
    await cli(['init', 'capture', '--base-url', baseUrl(), '--read-post', '/api/items/query', '--json']),
  ).toBe(0);
  projectDir = (JSON.parse(outLines.join('\n')) as { project: { path: string } }).project.path;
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
});

afterAll(() => {
  server?.kill('SIGTERM');
  if (root) {
    cleanup(root);
  }
});

describe('响应捕获与证据出口', () => {
  it('按用例声明捕获页面交互产生的 JSON 响应，并写入 network.jsonl', async () => {
    const project = loadProject(projectDir);
    const validation = parseCaseDefinition({
      schema: 'aitest/case@1',
      id: 'capture-chain',
      title: '捕获查询接口',
      capture: {
        response: 'declared',
        interfaces: [
          { id: 'items', url_contains: '/api/items/query', method: 'POST' },
        ],
      },
      steps: [
        { id: 'open', action: 'goto', path: '/login' },
        { id: 'login', action: 'login' },
        {
          id: 'list',
          action: 'click_link',
          text: '示例列表',
          readback: { url_contains: '/app/items' },
        },
        {
          id: 'query',
          action: 'wait_for_response',
          interface: 'items',
          expect: { status: 200, json_path: '$.items', min_length: 3 },
        },
        {
          id: 'status',
          action: 'expect_text',
          selector: '#query-status',
          contains: '只读查询接口',
        },
      ],
    });
    expect(validation.errors).toEqual([]);
    const definition = validation.definition;
    if (!definition) {
      throw new Error('用例解析失败');
    }
    const runId = `capture-${Date.now()}`;
    const startedAt = new Date().toISOString();
    const { runDir, evidenceDir } = createRunDirectory(
      project,
      isoMonth(new Date(startedAt)),
      runId,
    );
    const audit = new AuditLog(project, runId, runDir);
    const capture = effectiveCaseCapture(project, definition);
    const session = await openSession(project, {
      runId,
      audit,
      evidenceDir,
      capture,
      runDir,
    });
    try {
      const driver = new PlaywrightCaseDriver(
        session,
        project,
        baseUrl(),
        audit,
        { ...process.env, DEMO_USER: 'demo', DEMO_PASSWORD: 'demo123' },
      );
      const result = await runCase({
        project,
        definition,
        caseFile: 'capture.yaml',
        driver,
        runId,
        startedAt,
      });
      result.capture = {
        mode: capture.response,
        captured: session.network?.captured ?? 0,
        interfaces: capture.interfaces.map((item) => item.id),
      };
      const networkFile = path.join(runDir, 'network.jsonl');
      const consoleFile = path.join(runDir, 'console.jsonl');
      result.network_file = relativePosix(project.dir, networkFile);
      result.console_file = relativePosix(project.dir, consoleFile);
      writeRunArtifacts(project, runDir, result);

      expect(result.status).toBe('passed');
      expect(result.capture.captured).toBeGreaterThanOrEqual(1);
      expect(fs.existsSync(networkFile)).toBe(true);
      expect(fs.existsSync(consoleFile)).toBe(true);
      const records = readJsonLines<Record<string, unknown>>(networkFile);
      const queryRecord = records.find((record) =>
        String(record.url).includes('/api/items/query'),
      );
      expect(queryRecord).toBeDefined();
      expect(queryRecord?.status).toBe(200);
      expect(queryRecord?.body_sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(JSON.stringify(queryRecord)).not.toMatch(/password|token|cookie/i);
      const saved = JSON.parse(
        fs.readFileSync(path.join(runDir, 'result.json'), 'utf8'),
      ) as { capture?: { captured: number } };
      expect(saved.capture?.captured).toBeGreaterThanOrEqual(1);
    } finally {
      await session.close();
    }
  }, 120_000);
});