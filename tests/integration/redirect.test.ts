import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { AuditLog, readProjectAudit } from '../../src/core/audit.js';
import { openSession, performLogin } from '../../src/core/browser.js';
import { PlaywrightCaseDriver } from '../../src/core/caseDriver.js';
import { runCase } from '../../src/core/caseRunner.js';
import { PlaywrightExploreDriver } from '../../src/core/exploreDriver.js';
import { exploreProject } from '../../src/core/explore.js';
import { KnowledgeStore } from '../../src/core/kb.js';
import { loadProject } from '../../src/core/project.js';
import type { CaseDefinition, LoadedProject } from '../../src/types.js';
import { cleanup, createTestProject } from '../helpers.js';

let serverA: http.Server | undefined;
let serverB: http.Server | undefined;
let portA = 0;
let portB = 0;
let evilHits = 0;
const dirs: string[] = [];

function freePort(): Promise<number> {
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

function listen(server: http.Server, port: number, host = '127.0.0.1'): Promise<void> {
  return new Promise((resolve) => {
    server.listen(port, host, () => resolve());
  });
}

function project(baseUrl: string, mutate?: (project: LoadedProject) => void): LoadedProject {
  const created = createTestProject({ baseUrl });
  dirs.push(path.dirname(path.dirname(created.dir)));
  mutate?.(created);
  return created;
}

beforeAll(async () => {
  portA = await freePort();
  portB = await freePort();
  serverA = http.createServer((request, response) => {
    const url = new URL(request.url ?? '/', `http://127.0.0.1:${portA}`);
    if (url.pathname === '/redirect-out') {
      response.writeHead(302, { Location: `http://localhost:${portB}/evil` });
      response.end();
      return;
    }
    if (url.pathname === '/redirect-in') {
      response.writeHead(302, { Location: '/ok' });
      response.end();
      return;
    }
    if (url.pathname === '/hop1') {
      response.writeHead(302, { Location: '/hop2' });
      response.end();
      return;
    }
    if (url.pathname === '/hop2') {
      response.writeHead(302, { Location: `http://127.0.0.2:${portB}/evil` });
      response.end();
      return;
    }
    if (url.pathname === '/redirect-image') {
      response.writeHead(302, { Location: `http://127.0.0.2:${portB}/evil.png` });
      response.end();
      return;
    }
    if (url.pathname === '/with-image') {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      response.end('<!doctype html><html><body><h1>IMAGE</h1><img src="/redirect-image" /></body></html>');
      return;
    }
    if (url.pathname === '/login' && request.method === 'POST') {
      response.writeHead(302, { Location: `http://localhost:${portB}/evil` });
      response.end();
      return;
    }
    if (url.pathname === '/login') {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      response.end(`<!doctype html><html><body>
        <form method="post" action="/login">
          <input id="username" name="username" />
          <input id="password" name="password" type="password" />
          <button id="submit" type="submit">登录</button>
        </form>
      </body></html>`);
      return;
    }
    if (url.pathname === '/ok') {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      response.end('<!doctype html><html><body><h1>OK</h1></body></html>');
      return;
    }
    if (url.pathname === '/reset') {
      request.socket.destroy();
      return;
    }
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    response.end('<!doctype html><html><body><h1>HOME</h1></body></html>');
  });
  serverB = http.createServer((_request, response) => {
    evilHits += 1;
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    response.end('<!doctype html><html><body><h1>EVIL</h1></body></html>');
  });
  await listen(serverA, portA);
  await listen(serverB, portB, '0.0.0.0');
});

afterAll(async () => {
  await new Promise<void>((resolve) => {
    serverA?.close(() => resolve());
  });
  await new Promise<void>((resolve) => {
    serverB?.close(() => resolve());
  });
  while (dirs.length > 0) {
    cleanup(dirs.pop() as string);
  }
});

describe('navigation whitelist', () => {

  it('多跳重定向逐跳校验', async () => {
    evilHits = 0;
    const created = project(`http://127.0.0.1:${portA}`);
    const audit = new AuditLog(created, 'multi-hop');
    const session = await openSession(created, {
      runId: 'multi-hop',
      audit,
      timeoutMs: 15_000,
    });
    try {
      const driver = new PlaywrightExploreDriver(session, created);
      await expect(driver.goto(`http://127.0.0.1:${portA}/hop1`)).rejects.toThrow(/白名单|拦截/);
      expect(evilHits).toBe(0);
      expect(audit.denied().some((event) => event.url?.includes(`127.0.0.2:${portB}/evil`))).toBe(true);
    } finally {
      await session.close();
    }
  }, 120_000);
  it('子资源重定向到白名单外同样被拦截', async () => {
    evilHits = 0;
    const created = project(`http://127.0.0.1:${portA}`);
    const session = await openSession(created, {
      runId: 'image-redirect',
      audit: new AuditLog(created, 'image-redirect'),
      timeoutMs: 15_000,
    });
    try {
      await session.page.goto(`http://127.0.0.1:${portA}/with-image`);
      await session.page.waitForTimeout(500);
      expect(evilHits).toBe(0);
      expect(
        session.violations.some(
          (violation) => violation.type === 'network' && violation.detail.includes('白名单'),
        ),
      ).toBe(true);
    } finally {
      await session.close();
    }
  }, 120_000);
  it('阻止探索起始地址重定向到白名单外', async () => {
    evilHits = 0;
    const created = project(`http://127.0.0.1:${portA}/redirect-out`);
    const outcome = await exploreProject(created, {
      modules: [],
      screenshots: false,
      budgetMs: 10_000,
    });
    expect(outcome.result.status).toBe('blocked');
    expect(outcome.result.explore?.pages).toHaveLength(0);
    expect(outcome.result.blockers.length).toBeGreaterThan(0);
    expect(evilHits).toBe(0);
    expect(new KnowledgeStore(created).exportJson()).toHaveLength(0);

    const audit = readProjectAudit(loadProject(created.dir));
    expect(
      audit.some(
        (event) =>
          event.decision === 'deny' && event.url?.includes(`localhost:${portB}/evil`),
      ),
    ).toBe(true);
  }, 120_000);

  it('并发只读导航与重定向不产生重复结算或误判 deny', async () => {
    const created = project(`http://127.0.0.1:${portA}`);
    const audit = new AuditLog(created, 'concurrent-read');
    const session = await openSession(created, {
      runId: 'concurrent-read',
      audit,
      timeoutMs: 15_000,
    });
    try {
      await session.page.goto(`http://127.0.0.1:${portA}/ok`, { waitUntil: 'domcontentloaded' });
      const statuses = await session.page.evaluate(async () => {
        const targets = ['/ok', '/redirect-in', '/ok', '/redirect-in', '/ok', '/redirect-in'];
        const all = await Promise.all(
          Array.from({ length: 6 }, () =>
            targets.map((target) => fetch(target).then((response) => response.status).catch(() => 0)),
          ).flat(),
        );
        return all;
      });
      expect(statuses.every((status) => status === 200)).toBe(true);
      expect(audit.denied()).toHaveLength(0);
      const driver = new PlaywrightExploreDriver(session, created);
      await expect(driver.goto(`http://127.0.0.1:${portA}/ok`)).resolves.toMatchObject({
        url: `http://127.0.0.1:${portA}/ok`,
      });
    } finally {
      await session.close();
    }
  }, 120_000);

  it('请求中断时记录元数据，不误判为只读导航拒绝', async () => {
    const created = project(`http://127.0.0.1:${portA}`);
    const audit = new AuditLog(created, 'reset-connection');
    const session = await openSession(created, {
      runId: 'reset-connection',
      audit,
      timeoutMs: 10_000,
    });
    try {
      const driver = new PlaywrightExploreDriver(session, created);
      await expect(driver.goto(`http://127.0.0.1:${portA}/reset`)).rejects.toThrow();
    } finally {
      await session.close();
    }
    expect(
      audit.events.some(
        (event) => event.effect === 'metadata' && event.url?.includes('/reset'),
      ),
    ).toBe(true);
    expect(audit.denied().some((event) => event.url?.includes('/reset'))).toBe(false);
  }, 120_000);

  it('允许白名单内重定向', async () => {
    const created = project(`http://127.0.0.1:${portA}`);
    const session = await openSession(created, {
      runId: 'safe-redirect',
      audit: new AuditLog(created, 'safe-redirect'),
      timeoutMs: 15_000,
    });
    try {
      const driver = new PlaywrightExploreDriver(session, created);
      const result = await driver.goto(`http://127.0.0.1:${portA}/redirect-in`);
      expect(result.url).toBe(`http://127.0.0.1:${portA}/ok`);
      const snapshot = await driver.snapshot('nav a');
      expect(snapshot.title).toBe('OK');
    } finally {
      await session.close();
    }
  }, 120_000);

  it('直连白名单外地址被拦截且用例终止', async () => {
    evilHits = 0;
    const created = project(`http://127.0.0.1:${portA}`);
    const runId = 'direct-external';
    const audit = new AuditLog(created, runId);
    const session = await openSession(created, { runId, audit, timeoutMs: 15_000 });
    try {
      const driver = new PlaywrightCaseDriver(
        session,
        created,
        `http://127.0.0.1:${portA}`,
        audit,
        {},
      );
      const definition: CaseDefinition = {
        id: 'external',
        title: '外域直连',
        read_only: true,
        steps: [
          { id: 'external', action: 'goto', url: `http://localhost:${portB}/evil` },
          { id: 'never', action: 'goto', url: '/ok' },
        ],
      };
      const result = await runCase({
        project: created,
        definition,
        caseFile: 'external.yaml',
        driver,
        runId,
      });
      expect(result.status).toBe('blocked');
      expect(result.steps).toHaveLength(1);
      expect(result.steps[0]?.error).toMatchObject({
        category: 'environment',
        reason_code: 'navigation_blocked',
      });
      expect(session.violations.some((violation) => violation.type === 'network')).toBe(true);
      expect(evilHits).toBe(0);
      expect(audit.denied().some((event) => event.url?.includes(`localhost:${portB}/evil`))).toBe(
        true,
      );
    } finally {
      await session.close();
    }
  }, 120_000);

  it('登录重定向到白名单外时终止', async () => {
    evilHits = 0;
    const created = project(`http://127.0.0.1:${portA}`, (loaded) => {
      loaded.data.auth.enabled = true;
      loaded.data.auth.login_path = '/login';
      loaded.data.auth.username_ref = 'env:TEST_USER';
      loaded.data.auth.password_ref = 'env:TEST_PASSWORD';
      loaded.data.auth.success_url_contains = '/app';
    });
    const audit = new AuditLog(created, 'login-redirect');
    const session = await openSession(created, {
      runId: 'login-redirect',
      audit,
      timeoutMs: 15_000,
    });
    try {
      await expect(
        performLogin(session, created, audit, { TEST_USER: 'u', TEST_PASSWORD: 'p' }),
      ).rejects.toThrow(/导航被拦截|白名单/);
      expect(evilHits).toBe(0);
      expect(
        audit.denied().some((event) => event.url?.includes(`localhost:${portB}/evil`)),
      ).toBe(true);
    } finally {
      await session.close();
    }
  }, 120_000);
});