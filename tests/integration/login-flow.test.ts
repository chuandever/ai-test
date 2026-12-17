import http from 'node:http';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { runCli } from '../../src/commands/index.js';
import { AuditLog } from '../../src/core/audit.js';
import { LOGIN_STATE_KEY, openSession, performLogin, storageStatePath } from '../../src/core/browser.js';
import { exploreProject } from '../../src/core/explore.js';
import { loadProject, saveProject } from '../../src/core/project.js';
import { cleanup, createTestProject } from '../helpers.js';

let server: http.Server | undefined;
let port = 0;
let loginPosts = 0;
let samlAcsPosts = 0;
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

function authed(request: http.IncomingMessage): boolean {
  return (request.headers.cookie ?? '').split(';').some((item) => item.trim() === 'sso=ok');
}

function readBody(request: http.IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    let body = '';
    request.on('data', (chunk) => {
      body += chunk;
    });
    request.on('end', () => resolve(body));
  });
}

function project(withAuthPost = true): ReturnType<typeof createTestProject> {
  const created = createTestProject({
    baseUrl: `http://127.0.0.1:${port}/app`,
    mutate: (data) => {
      data.auth.enabled = true;
      data.auth.login_path = '/login';
      data.auth.username_ref = 'env:SSO_USER';
      data.auth.password_ref = 'env:SSO_PASSWORD';
      data.auth.success_url_contains = '/app';
      if (withAuthPost) {
        data.policy.auth_post_patterns = ['/bff/sso/rest/signIn'];
      }
    },
  });
  saveProject(created);
  dirs.push(path.dirname(path.dirname(created.dir)));
  return created;
}

function samlProject(): ReturnType<typeof createTestProject> {
  const created = createTestProject({
    baseUrl: `http://127.0.0.1:${port}/app`,
    mutate: (data) => {
      data.auth.enabled = true;
      data.auth.login_path = '/saml-login';
      data.auth.selectors = { username: '#username', password: '#password', submit: '#submit' };
      data.auth.username_ref = 'env:SSO_USER';
      data.auth.password_ref = 'env:SSO_PASSWORD';
      data.auth.success_url_contains = '/app';
      data.policy.auth_post_patterns = ['/sso/acs'];
    },
  });
  saveProject(created);
  dirs.push(path.dirname(path.dirname(created.dir)));
  return created;
}

function rootLoginProject(): ReturnType<typeof createTestProject> {
  const created = createTestProject({
    baseUrl: `http://127.0.0.1:${port}/sso-root-app`,
    mutate: (data) => {
      data.auth.enabled = true;
      data.auth.login_path = '/';
      data.auth.selectors = { username: '#username', password: '#password', submit: '#submit' };
      data.auth.username_ref = 'env:SSO_USER';
      data.auth.password_ref = 'env:SSO_PASSWORD';
      data.auth.success_url_contains = '/sso-root-app';
      data.policy.auth_post_patterns = ['/bff/sso/rest/signIn'];
    },
  });
  saveProject(created);
  dirs.push(path.dirname(path.dirname(created.dir)));
  return created;
}

function formLoginProject(): ReturnType<typeof createTestProject> {
  const created = createTestProject({
    baseUrl: `http://127.0.0.1:${port}/sso-form-app`,
    mutate: (data) => {
      data.auth.enabled = true;
      data.auth.login_path = '/sso-form-app';
      data.auth.selectors = { username: '#username', password: '#password', submit: '#submit' };
      data.auth.username_ref = 'env:SSO_USER';
      data.auth.password_ref = 'env:SSO_PASSWORD';
      data.auth.success_url_contains = '/sso-form-app';
      data.policy.auth_post_patterns = ['/bff/sso/rest/signIn'];
    },
  });
  saveProject(created);
  dirs.push(path.dirname(path.dirname(created.dir)));
  return created;
}

function loopLoginProject(): ReturnType<typeof createTestProject> {
  const created = createTestProject({
    baseUrl: `http://127.0.0.1:${port}/sso-loop-app`,
    mutate: (data) => {
      data.auth.enabled = true;
      data.auth.login_path = '/sso-loop-app';
      data.auth.selectors = { username: '#username', password: '#password', submit: '#submit' };
      data.auth.username_ref = 'env:SSO_USER';
      data.auth.password_ref = 'env:SSO_PASSWORD';
      data.policy.auth_post_patterns = ['/bff/sso/rest/signIn'];
    },
  });
  saveProject(created);
  dirs.push(path.dirname(path.dirname(created.dir)));
  return created;
}

beforeAll(async () => {
  port = await freePort();
  server = http.createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', `http://127.0.0.1:${port}`);
    if (url.pathname === '/login') {
      if (authed(request)) {
        // 与真实 SSO 一致：已有会话时登录页直接跳回系统，不再渲染表单。
        response.writeHead(302, { Location: '/app' });
        response.end();
        return;
      }
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      response.end(`<!doctype html><html><body>
        <form method="post" action="/bff/sso/rest/signIn">
          <input id="username" name="username" />
          <input id="password" name="password" type="password" />
          <button id="submit" type="submit">Submit</button>
        </form>
        <form action="/never"><button id="other-submit" type="submit">Submit</button></form>
      </body></html>`);
      return;
    }
    if (url.pathname === '/bff/sso/rest/signIn' && request.method === 'POST') {
      loginPosts += 1;
      await readBody(request);
      const target = url.searchParams.get('target');
      const location =
        target === 'root' ? '/sso-root-app' : target === 'form' ? '/sso-form-app' : target === 'loop' ? '/sso-loop-app' : '/app';
      response.writeHead(302, {
        Location: location,
        'Set-Cookie': 'sso=ok; Path=/; HttpOnly; SameSite=Lax',
      });
      response.end();
      return;
    }
    if (url.pathname === '/saml-login') {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      response.end(`<!doctype html><html><body>
        <form method="get" action="/sso/login">
          <input id="username" name="username" />
          <input id="password" name="password" type="password" />
          <button id="submit" type="submit">Submit</button>
        </form>
        <form method="post" action="/never"><button id="other-submit" type="submit">Submit</button></form>
      </body></html>`);
      return;
    }
    if (url.pathname === '/sso/login') {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      if (url.searchParams.has('loop')) {
        response.end(`<!doctype html><html><body>
          <form method="post" action="/bff/sso/rest/signIn?target=loop">
            <input id="username" name="username" />
            <input id="password" name="password" type="password" />
            <button id="submit" type="submit">Submit</button>
          </form>
        </body></html>`);
        return;
      }
      if (url.searchParams.has('SAMLRequest')) {
        response.end(`<!doctype html><html><body>
          <form method="post" action="/bff/sso/rest/signIn?target=root">
            <input id="username" name="username" />
            <input id="password" name="password" type="password" />
            <button id="submit" type="submit">Submit</button>
          </form>
        </body></html>`);
        return;
      }
      response.end(`<!doctype html><html><body>
        <form method="post" action="/sso/acs">
          <input type="hidden" name="SAMLResponse" value="fixture" />
          <button id="saml-submit" type="submit">Submit</button>
        </form>
        <form method="post" action="/never"><button id="saml-other" type="submit">Submit</button></form>
        <script>document.getElementById('saml-submit').click();</script>
      </body></html>`);
      return;
    }
    if (url.pathname === '/') {
      response.writeHead(302, { Location: '/sso-root-app' });
      response.end();
      return;
    }
    if (url.pathname === '/sso-root-app') {
      if (!authed(request)) {
        response.writeHead(302, { Location: '/sso/login?SAMLRequest=REQ-ROOT' });
        response.end();
        return;
      }
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      response.end(`<!doctype html><html><body><h1>SSO ROOT APP</h1>
        <nav><a href="/a">A</a></nav></body></html>`);
      return;
    }
    if (url.pathname === '/sso-form-app') {
      if (!authed(request)) {
        response.writeHead(302, { Location: '/sso/auth-entry?SAMLRequest=REQ-FORM' });
        response.end();
        return;
      }
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      response.end('<!doctype html><html><body><h1>FORM APP</h1></body></html>');
      return;
    }
    if (url.pathname === '/sso/auth-entry') {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      response.end(`<!doctype html><html><body>
        <form method="post" action="/bff/sso/rest/signIn?target=form">
          <input id="username" name="username" />
          <input id="password" name="password" type="password" />
          <button id="submit" type="submit">Submit</button>
        </form>
      </body></html>`);
      return;
    }
    if (url.pathname === '/sso-loop-app') {
      response.writeHead(302, { Location: '/sso/login?loop=1&SAMLRequest=REQ-LOOP' });
      response.end();
      return;
    }
    if (url.pathname === '/sso/acs' && request.method === 'POST') {
      samlAcsPosts += 1;
      await readBody(request);
      response.writeHead(302, {
        Location: '/app',
        'Set-Cookie': 'sso=ok; Path=/; HttpOnly; SameSite=Lax',
      });
      response.end();
      return;
    }
    if (url.pathname === '/app' || url.pathname === '/a') {
      if (!authed(request)) {
        response.writeHead(302, { Location: '/login' });
        response.end();
        return;
      }
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      response.end(`<!doctype html><html><body>
        <h1>${url.pathname === '/app' ? 'APP' : 'A'}</h1>
        <nav><a href="/a">A</a></nav>
        <button id="save" type="button">Save</button>
        <button id="enable-space" type="button">启 用</button>
        <button id="run" type="button">运行</button>
      </body></html>`);
      return;
    }
    response.writeHead(404);
    response.end();
  });
  await new Promise<void>((resolve) => {
    server?.listen(port, '127.0.0.1', () => resolve());
  });
});

afterAll(async () => {
  await new Promise<void>((resolve) => {
    server?.close(() => resolve());
  });
  while (dirs.length > 0) {
    cleanup(dirs.pop() as string);
  }
});

async function loginAndSave(created: ReturnType<typeof createTestProject>): Promise<void> {
  const audit = new AuditLog(created, 'login');
  const session = await openSession(created, { runId: 'login', audit, timeoutMs: 15_000 });
  try {
    await performLogin(session, created, audit, { SSO_USER: 'u', SSO_PASSWORD: 'p' });
  } finally {
    await session.close();
  }
}

describe('login flow', () => {
  it('未声明登录 POST 时登录被拒绝，并提示使用 --auth-post', async () => {
    const created = project(false);
    loginPosts = 0;
    const audit = new AuditLog(created, 'login-undeclared');
    const session = await openSession(created, {
      runId: 'login-undeclared',
      audit,
      timeoutMs: 15_000,
    });
    try {
      await expect(
        performLogin(session, created, audit, { SSO_USER: 'u', SSO_PASSWORD: 'p' }),
      ).rejects.toThrow(/auth-post|登录/);
      expect(loginPosts).toBe(0);
      expect(audit.denied().some((event) => event.method === 'POST')).toBe(true);
    } finally {
      await session.close();
    }
  }, 120_000);

  it('声明登录 POST 后，提交按钮文案为 Submit 也可登录', async () => {
    const created = project();
    loginPosts = 0;
    await loginAndSave(created);
    expect(loginPosts).toBe(1);
    const state = storageStatePath(created, '127.0.0.1');
    expect(fs.existsSync(state)).toBe(true);
  }, 120_000);

  it('登录激活标志只放行配置的 submit，普通 Submit 仍被拦截', async () => {
    const created = project();
    const audit = new AuditLog(created, 'submit-exemption');
    const session = await openSession(created, {
      runId: 'submit-exemption',
      audit,
      timeoutMs: 15_000,
    });
    try {
      await session.page.goto(`http://127.0.0.1:${port}/login`);
      await session.page.evaluate(() => {
        (window as unknown as { __aitest_login_active?: boolean }).__aitest_login_active = true;
      });
      await session.page.click('#other-submit');
      await session.page.waitForFunction(
        () => ((window as unknown as { __aitest_guard?: unknown[] }).__aitest_guard?.length ?? 0) > 0,
      );
      const violations = await session.guardViolations();
      expect(violations.some((item) => item.text === 'Submit')).toBe(true);

      await session.page.evaluate(() => {
        (window as unknown as { __aitest_login_active?: boolean }).__aitest_login_active = false;
      });
      await session.page.click('#submit');
      await session.page.waitForFunction(
        () => ((window as unknown as { __aitest_guard?: unknown[] }).__aitest_guard?.length ?? 0) > 0,
      );
      expect((await session.guardViolations()).some((item) => item.text === 'Submit')).toBe(true);
    } finally {
      await session.close();
    }
  }, 120_000);

  it('页面守卫按去空白口径拦截实测写按钮，运行入口不误伤', async () => {
    const created = project();
    await loginAndSave(created);
    const audit = new AuditLog(created, 'ui-space-text');
    const session = await openSession(created, {
      runId: 'ui-space-text',
      audit,
      timeoutMs: 15_000,
    });
    try {
      await session.page.goto(`http://127.0.0.1:${port}/app`);
      await session.page.click('#enable-space');
      await session.page.waitForFunction(
        () => ((window as unknown as { __aitest_guard?: unknown[] }).__aitest_guard?.length ?? 0) > 0,
      );
      expect((await session.guardViolations()).some((item) => item.text === '启 用')).toBe(true);

      await session.page.click('#run');
      expect((await session.guardViolations()).some((item) => item.text === '运行')).toBe(false);
    } finally {
      await session.close();
    }
  }, 120_000);

  it('登录流程跨页跳转后，命中声明认证接口的表单自动提交被放行', async () => {
    const created = samlProject();
    samlAcsPosts = 0;
    await loginAndSave(created);
    expect(samlAcsPosts).toBe(1);
    const state = storageStatePath(created, '127.0.0.1');
    expect(fs.existsSync(state)).toBe(true);
  }, 120_000);

  it('登录流程内非认证表单的 Submit 仍被拦截', async () => {
    const created = samlProject();
    const audit = new AuditLog(created, 'saml-other-submit');
    const session = await openSession(created, {
      runId: 'saml-other-submit',
      audit,
      timeoutMs: 15_000,
    });
    try {
      await session.page.goto(`http://127.0.0.1:${port}/saml-login`);
      await session.page.evaluate(
        (key: string) => {
          window.sessionStorage.setItem(key, '1');
        },
        LOGIN_STATE_KEY,
      );
      await session.page.click('#other-submit');
      await session.page.waitForFunction(
        () => ((window as unknown as { __aitest_guard?: unknown[] }).__aitest_guard?.length ?? 0) > 0,
      );
      const violations = await session.guardViolations();
      expect(violations.some((item) => item.text === 'Submit')).toBe(true);
    } finally {
      await session.close();
    }
  }, 120_000);

  it('声明之外的写 POST 仍被拦截，非登录页 Submit 仍被守卫拦截', async () => {
    const created = project();
    await loginAndSave(created);
    const before = loginPosts;
    const audit = new AuditLog(created, 'after-login');
    const session = await openSession(created, {
      runId: 'after-login',
      audit,
      timeoutMs: 15_000,
    });
    try {
      await session.page.goto(`http://127.0.0.1:${port}/app`);
      const postResult = await session.page.evaluate(async (target: string) => {
        try {
          const response = await fetch(target, { method: 'POST', body: '' });
          return `status:${response.status}`;
        } catch {
          return 'blocked';
        }
      }, `http://127.0.0.1:${port}/api/write`);
      expect(postResult).toBe('blocked');
      expect(loginPosts).toBe(before);

      await session.page.click('#save');
      await session.page.waitForFunction(
        () => ((window as unknown as { __aitest_guard?: unknown[] }).__aitest_guard?.length ?? 0) > 0,
      );
      const violations = await session.guardViolations();
      expect(violations.some((item) => item.text === 'Save')).toBe(true);
    } finally {
      await session.close();
    }
  }, 120_000);

  it('复用有效登录态；缺失或失效时自动登录；--relogin 可强制重登', async () => {
    const created = project();
    loginPosts = 0;
    await loginAndSave(created);
    expect(loginPosts).toBe(1);

    const reused = await exploreProject(loadProject(created.dir), { modules: [], screenshots: false });
    expect(reused.result.status).toBe('passed');
    const reusedLogin = reused.result.steps.find((step) => step.action === 'login');
    expect(reusedLogin?.status).toBe('skipped');
    expect(reusedLogin?.readback?.url).toContain('/app');
    expect(loginPosts).toBe(1);
    expect(reused.result.explore?.pages.some((page) => page.url.endsWith('/a'))).toBe(true);

    const stateFile = storageStatePath(created, '127.0.0.1');
    fs.rmSync(stateFile);
    const relogged = await exploreProject(loadProject(created.dir), {
      modules: [],
      screenshots: false,
      env: { SSO_USER: 'u', SSO_PASSWORD: 'p' },
    });
    expect(relogged.result.steps.some((step) => step.action === 'login' && step.status === 'passed')).toBe(
      true,
    );
    expect(loginPosts).toBe(2);

    fs.writeFileSync(
      storageStatePath(created, '127.0.0.1'),
      JSON.stringify({ cookies: [], origins: [] }),
    );
    const expired = await exploreProject(loadProject(created.dir), {
      modules: [],
      screenshots: false,
      env: { SSO_USER: 'u', SSO_PASSWORD: 'p' },
    });
    expect(expired.result.steps.some((step) => step.action === 'login')).toBe(true);
    expect(loginPosts).toBe(3);

    const forced = await exploreProject(loadProject(created.dir), {
      modules: [],
      screenshots: false,
      relogin: true,
      env: { SSO_USER: 'u', SSO_PASSWORD: 'p' },
    });
    expect(forced.result.steps.some((step) => step.action === 'login')).toBe(true);
    expect(loginPosts).toBe(4);
  }, 180_000);

  it('有效登录态下 login --relogin 使用全新会话并完成登录', async () => {
    const created = project();
    loginPosts = 0;
    await loginAndSave(created);
    expect(loginPosts).toBe(1);

    const lines: string[] = [];
    const code = await runCli(['login', '--relogin', '--json'], {
      cwd: created.dir,
      home: path.join(created.dir, '.home'),
      env: { ...process.env, SSO_USER: 'u', SSO_PASSWORD: 'p' },
      out: (line) => lines.push(line ?? ''),
      err: () => undefined,
    });
    expect(code).toBe(0);
    expect(loginPosts).toBe(2);
    const payload = JSON.parse(lines.join('\n')) as { reused: boolean; skipped: boolean };
    expect(payload.reused).toBe(false);
    expect(payload.skipped).toBe(false);
  }, 120_000);

  it('失效登录态不被当作可复用：login 自动重登并落到业务页', async () => {
    const created = rootLoginProject();
    loginPosts = 0;
    const stateFile = storageStatePath(created, '127.0.0.1');
    fs.mkdirSync(path.dirname(stateFile), { recursive: true });
    fs.writeFileSync(stateFile, JSON.stringify({ cookies: [], origins: [] }));

    const lines: string[] = [];
    const code = await runCli(['login', '--json'], {
      cwd: created.dir,
      home: path.join(created.dir, '.home'),
      env: { ...process.env, SSO_USER: 'u', SSO_PASSWORD: 'p' },
      out: (line) => lines.push(line ?? ''),
      err: () => undefined,
    });
    expect(code).toBe(0);
    const payload = JSON.parse(lines.join('\n')) as { reused: boolean; skipped: boolean; url: string };
    expect(payload.reused).toBe(false);
    expect(payload.skipped).toBe(false);
    expect(payload.url).toContain('/sso-root-app');
    expect(loginPosts).toBe(1);
  }, 120_000);

  it('探索遇到失效登录态时自动重登，不把登录页当作探索结果', async () => {
    const created = rootLoginProject();
    loginPosts = 0;
    const stateFile = storageStatePath(created, '127.0.0.1');
    fs.mkdirSync(path.dirname(stateFile), { recursive: true });
    fs.writeFileSync(stateFile, JSON.stringify({ cookies: [], origins: [] }));

    const outcome = await exploreProject(loadProject(created.dir), {
      modules: [],
      screenshots: false,
      env: { SSO_USER: 'u', SSO_PASSWORD: 'p' },
    });
    expect(outcome.result.status).toBe('passed');
    expect(loginPosts).toBe(1);
    expect(outcome.result.steps.find((step) => step.action === 'login')?.status).toBe('passed');
    expect(outcome.result.explore?.pages.map((page) => page.url)).toContain(
      `http://127.0.0.1:${port}/sso-root-app`,
    );
  }, 120_000);

  it('登录地址不含 login 字样但存在口令框时仍判为登录页并重登', async () => {
    const created = formLoginProject();
    loginPosts = 0;
    const stateFile = storageStatePath(created, '127.0.0.1');
    fs.mkdirSync(path.dirname(stateFile), { recursive: true });
    fs.writeFileSync(stateFile, JSON.stringify({ cookies: [], origins: [] }));

    const lines: string[] = [];
    const code = await runCli(['login', '--json'], {
      cwd: created.dir,
      home: path.join(created.dir, '.home'),
      env: { ...process.env, SSO_USER: 'u', SSO_PASSWORD: 'p' },
      out: (line) => lines.push(line ?? ''),
      err: () => undefined,
    });
    expect(code).toBe(0);
    const payload = JSON.parse(lines.join('\n')) as { reused: boolean; url: string };
    expect(payload.reused).toBe(false);
    expect(payload.url).toContain('/sso-form-app');
    expect(loginPosts).toBe(1);
  }, 120_000);

  it('探索仅停留在登录页时判 blocked(login_required)，不得 passed', async () => {
    const created = loopLoginProject();
    loginPosts = 0;
    const outcome = await exploreProject(loadProject(created.dir), {
      modules: [],
      screenshots: false,
      env: { SSO_USER: 'u', SSO_PASSWORD: 'p' },
    });
    expect(outcome.result.status).toBe('blocked');
    expect(outcome.result.blockers.some((blocker) => blocker.code === 'login_required')).toBe(true);
    expect(outcome.result.explore?.pages.length).toBeGreaterThan(0);
  }, 120_000);

  it('登录表单不可填写时给出明确原因而非裸超时', async () => {
    const created = project();
    created.data.auth.selectors.username = '#missing-field';
    const audit = new AuditLog(created, 'login-missing-field');
    const session = await openSession(created, {
      runId: 'login-missing-field',
      audit,
      timeoutMs: 2_000,
    });
    try {
      await expect(
        performLogin(session, created, audit, { SSO_USER: 'u', SSO_PASSWORD: 'p' }),
      ).rejects.toThrow(/登录表单不可填写/);
    } finally {
      await session.close();
    }
  }, 120_000);
});