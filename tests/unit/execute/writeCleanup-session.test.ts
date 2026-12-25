import fs from 'node:fs';
import path from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

const {
  openSessionMock,
  closeMock,
  gotoMock,
  urlMock,
  assertMock,
  landingMock,
  loginMock,
  loginPathMock,
  revokeMock,
} = vi.hoisted(() => ({
  openSessionMock: vi.fn(),
  closeMock: vi.fn(async () => undefined),
  gotoMock: vi.fn(async () => undefined),
  urlMock: vi.fn(() => 'http://demo.test/'),
  assertMock: vi.fn(),
  landingMock: vi.fn(async () => false),
  loginMock: vi.fn(async () => undefined),
  loginPathMock: vi.fn(() => '/nonexistent/state.json'),
  revokeMock: vi.fn(),
}));

vi.mock('../../../src/core/browser.js', () => ({
  openSession: openSessionMock,
  assertNavigationAllowed: assertMock,
  isLoginLandingPage: landingMock,
  loginStatePath: loginPathMock,
  performLogin: loginMock,
}));

vi.mock('../../../src/core/writeDriver.js', () => ({
  PlaywrightWriteDriver: class {
    authorize(request: { method: string; url: string }) {
      return { id: 'token', method: request.method, url: request.url, consumed: false };
    }
    async request(request: { method: string; url: string }) {
      if (request.method === 'DELETE') {
        return { status: 204, body: '', raw: '', contentType: '', url: request.url };
      }
      return { status: 404, body: {}, raw: '{}', contentType: 'application/json', url: request.url };
    }
    revoke() {
      revokeMock();
    }
  },
}));

import { AuditLog } from '../../../src/core/audit.js';
import { capabilityProblems, parseCapability } from '../../../src/core/capability.js';
import type { CleanupLedgerEntry } from '../../../src/execute/cleanupLedger.js';
import { createWriteCleanupHandler } from '../../../src/execute/writeCleanup.js';
import type { CapabilitySpec, LoadedProject, WritePolicySpec } from '../../../src/types.js';
import { cleanup, createTestProject } from '../../helpers.js';

const NOW = () => new Date('2026-12-25T06:00:00.000Z');
const dirs: string[] = [];

afterEach(() => {
  vi.clearAllMocks();
  while (dirs.length > 0) {
    cleanup(dirs.pop() as string);
  }
});

function cap(raw: Record<string, unknown>): CapabilitySpec {
  const parsed = parseCapability(raw);
  if (!parsed.capability || parsed.errors.length > 0) {
    throw new Error(parsed.errors.join('；'));
  }
  const problems = capabilityProblems(parsed.capability);
  if (problems.length > 0) {
    throw new Error(problems.join('；'));
  }
  return parsed.capability;
}

const createCap = cap({
  id: 'items.create',
  title: '创建',
  effect: 'write',
  operation: 'data.seed',
  scope: 'data',
  inputs: { name: { type: 'string', required: true } },
  request: { method: 'POST', path: '/api/items', body: { name: '${input.name}' } },
  readback: { path: '/api/items/${result.id}', json_path: 'name', equals: '${input.name}' },
  reversible: 'cleanup',
  cleanup: {
    method: 'DELETE',
    path: '/api/items/${result.id}',
    readback: { path: '/api/items/${result.id}', exists: false },
  },
});

function policy(): WritePolicySpec {
  return {
    status: 'approved',
    allowed_ops: ['data.seed'],
    allowed_environments: ['*'],
    allowed_scopes: ['data'],
    approval_ref: 'ref-1',
    rollback: 'auto',
    forbidden_ops: [],
    max_writes_per_run: 10,
    allow_irreversible: false,
  };
}

function projectWith(mutateAuth = false): LoadedProject {
  const project = createTestProject({
    mutate: (data) => {
      data.write_policy = policy();
      if (mutateAuth) {
        data.auth.enabled = true;
        data.auth.login_path = '/login';
        data.auth.username_ref = 'env:DEMO_USER';
        data.auth.password_ref = 'env:DEMO_PASSWORD';
      }
    },
  });
  dirs.push(path.dirname(path.dirname(project.dir)));
  return project;
}

function entry(): CleanupLedgerEntry {
  return {
    ledger_id: 'ldg-1',
    case_id: 'tc-1',
    operation: 'data.seed',
    scope: 'data',
    before: null,
    readback: { passed: true },
    cleanup: { attempted: false, ok: true, kind: 'cleanup', message: '等待清理/恢复' },
    cleanup_required: true,
    status: 'applied',
    residue: false,
    at: NOW().toISOString(),
    cleanup_context: {
      capability: 'items.create',
      kind: 'cleanup',
      input: { name: '新项' },
      result: { id: 7 },
    },
  };
}

describe('写清理执行器默认会话接线', () => {
  it('未注入驱动时打开浏览器会话、执行清理并在关闭时释放会话', async () => {
    const project = projectWith();
    openSessionMock.mockResolvedValue({
      page: { goto: gotoMock, url: urlMock },
      close: closeMock,
    });
    const handler = createWriteCleanupHandler({
      project,
      taskId: 'task-cleanup-session',
      env: {},
      capabilities: { capabilities: new Map([['items.create', createCap]]), errors: [] },
      audit: new AuditLog(project, 'cleanup-session'),
    });

    const result = await handler.handler(entry());
    expect(result).toMatchObject({ ok: true, method: 'DELETE', status: 204 });
    expect(openSessionMock).toHaveBeenCalledTimes(1);
    expect(gotoMock).toHaveBeenCalledWith('http://demo.test', { waitUntil: 'domcontentloaded' });
    expect(assertMock).toHaveBeenCalledTimes(1);
    expect(closeMock).not.toHaveBeenCalled();

    await handler.close();
    expect(revokeMock).toHaveBeenCalledTimes(1);
    expect(closeMock).toHaveBeenCalledTimes(1);
  });

  it('登录启用且缺少登录态时执行登录后再回到入口页', async () => {
    const project = projectWith(true);
    loginPathMock.mockReturnValue('/nonexistent/state.json');
    openSessionMock.mockResolvedValue({
      page: { goto: gotoMock, url: urlMock },
      close: closeMock,
    });
    const handler = createWriteCleanupHandler({
      project,
      env: {},
      capabilities: { capabilities: new Map([['items.create', createCap]]), errors: [] },
      audit: new AuditLog(project, 'cleanup-session'),
      now: NOW,
    });

    const result = await handler.handler(entry());
    expect(result.ok).toBe(true);
    expect(loginMock).toHaveBeenCalledTimes(1);
    expect(gotoMock).toHaveBeenCalledTimes(2);
    expect(assertMock).toHaveBeenCalledTimes(2);
    await handler.close();
  });

  it('已有登录态且落在登录页时仍执行登录；非登录页则复用登录态', async () => {
    const project = projectWith(true);
    const stateFile = path.join(project.dir, 'state.json');
    fs.writeFileSync(stateFile, '{}', 'utf8');
    loginPathMock.mockReturnValue(stateFile);
    openSessionMock.mockResolvedValue({
      page: { goto: gotoMock, url: urlMock },
      close: closeMock,
    });
    landingMock.mockResolvedValueOnce(true).mockResolvedValueOnce(false);

    const first = createWriteCleanupHandler({
      project,
      env: {},
      capabilities: { capabilities: new Map([['items.create', createCap]]), errors: [] },
      audit: new AuditLog(project, 'cleanup-session-a'),
      now: NOW,
    });
    expect((await first.handler(entry())).ok).toBe(true);
    expect(loginMock).toHaveBeenCalledTimes(1);
    await first.close();

    const second = createWriteCleanupHandler({
      project,
      env: {},
      capabilities: { capabilities: new Map([['items.create', createCap]]), errors: [] },
      audit: new AuditLog(project, 'cleanup-session-b'),
      now: NOW,
    });
    expect((await second.handler(entry())).ok).toBe(true);
    expect(loginMock).toHaveBeenCalledTimes(1);
    await second.close();
  });

  it('会话准备失败时关闭会话并返回失败结果', async () => {
    const project = projectWith();
    gotoMock.mockRejectedValueOnce(new Error('页面不可达'));
    openSessionMock.mockResolvedValue({
      page: { goto: gotoMock, url: urlMock },
      close: closeMock,
    });
    const handler = createWriteCleanupHandler({
      project,
      env: {},
      capabilities: { capabilities: new Map([['items.create', createCap]]), errors: [] },
      audit: new AuditLog(project, 'cleanup-session'),
      now: NOW,
    });

    const result = await handler.handler(entry());
    expect(result.ok).toBe(false);
    expect(result.message).toContain('页面不可达');
    expect(closeMock).toHaveBeenCalledTimes(1);
    await handler.close();
  });

  it('会话释放失败时不覆盖已完成的清理结果', async () => {
    const project = projectWith();
    closeMock.mockRejectedValueOnce(new Error('关闭失败'));
    openSessionMock.mockResolvedValue({
      page: { goto: gotoMock, url: urlMock },
      close: closeMock,
    });
    const handler = createWriteCleanupHandler({
      project,
      env: {},
      capabilities: { capabilities: new Map([['items.create', createCap]]), errors: [] },
      audit: new AuditLog(project, 'cleanup-session'),
      now: NOW,
    });
    expect((await handler.handler(entry())).ok).toBe(true);
    await expect(handler.close()).resolves.toBeUndefined();
  });
});
