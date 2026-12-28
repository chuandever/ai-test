import fs from 'node:fs';
import path from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { AuditLog } from '../../../src/core/audit.js';
import { capabilityProblems, parseCapability } from '../../../src/core/capability.js';
import { acquireWriteLock } from '../../../src/core/lock.js';
import { CleanupLedger, type CleanupLedgerEntry } from '../../../src/execute/cleanupLedger.js';
import { createWriteCleanupHandler } from '../../../src/execute/writeCleanup.js';
import type {
  CapabilityLoadResult,
  CapabilitySpec,
  LoadedProject,
  WritePolicySpec,
} from '../../../src/types.js';
import { cleanup, createTestProject, FakeWriteDriver, type FakeWriteHandler } from '../../helpers.js';

const NOW = () => new Date('2026-12-25T06:00:00.000Z');
const dirs: string[] = [];

afterEach(() => {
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

const updateCap = cap({
  id: 'items.update',
  title: '更新',
  effect: 'write',
  operation: 'data.update',
  scope: 'data',
  inputs: { id: { type: 'string', required: true }, name: { type: 'string', required: true } },
  before: { path: '/api/items/${input.id}', json_path: 'name' },
  request: { method: 'PUT', path: '/api/items/${input.id}', body: { name: '${input.name}' } },
  readback: { path: '/api/items/${input.id}', json_path: 'name', equals: '${input.name}' },
  reversible: 'restore',
  restore: {
    method: 'PUT',
    path: '/api/items/${input.id}',
    body: { name: '${before.value}' },
    readback: { path: '/api/items/${input.id}', json_path: 'name', equals: '${before.value}' },
  },
});

const settingsCap = cap({
  id: 'settings.save',
  title: '保存设置',
  effect: 'write',
  kind: 'config',
  operation: 'config.save',
  scope: 'config',
  inputs: { site_name: { type: 'string', required: true } },
  before: { path: '/api/settings', json_path: 'siteName' },
  request: { method: 'POST', path: '/api/settings', body: { siteName: '${input.site_name}' } },
  readback: { path: '/api/settings', json_path: 'siteName', equals: '${input.site_name}' },
  reversible: 'restore',
  restore: {
    method: 'POST',
    path: '/api/settings',
    body: { siteName: '${before.value}' },
    readback: { path: '/api/settings', json_path: 'siteName', equals: '${before.value}' },
  },
});

const aliasCap = cap({
  id: 'items.create.alias',
  title: '创建别名',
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

const purgeCap = cap({
  id: 'items.purge',
  title: '清除',
  effect: 'destructive',
  operation: 'data.purge',
  scope: 'data',
  irreversible: true,
  reversible: 'none',
  request: { method: 'DELETE', path: '/api/items/${input.id}' },
  readback: { path: '/api/items/${input.id}', exists: false },
});

function policy(overrides: Partial<WritePolicySpec> = {}): WritePolicySpec {
  return {
    status: 'approved',
    allowed_ops: ['data.seed', 'data.update', 'config.save'],
    allowed_environments: ['*'],
    allowed_scopes: ['data', 'config'],
    approval_ref: 'ref-1',
    rollback: 'auto',
    forbidden_ops: [],
    max_writes_per_run: 10,
    allow_irreversible: false,
    ...overrides,
  };
}

function projectWith(policyOverrides: Partial<WritePolicySpec> = {}): LoadedProject {
  const project = createTestProject({
    mutate: (data) => {
      data.write_policy = policy(policyOverrides);
    },
  });
  dirs.push(path.dirname(path.dirname(project.dir)));
  return project;
}

function loadedCapabilities(...items: CapabilitySpec[]): CapabilityLoadResult {
  return {
    capabilities: new Map(items.map((item) => [item.id, item])),
    errors: [],
  };
}

function entry(overrides: Partial<CleanupLedgerEntry> = {}): CleanupLedgerEntry {
  return {
    ledger_id: 'ldg-1',
    case_id: 'tc-1',
    step_id: 'create',
    operation: 'data.seed',
    scope: 'data',
    target: 'http://demo.test/api/items',
    before: null,
    readback: { passed: true },
    cleanup: { attempted: false, ok: true, kind: 'cleanup', message: '等待清理/恢复' },
    cleanup_required: true,
    status: 'applied',
    residue: false,
    at: NOW().toISOString(),
    ...overrides,
  };
}

function ledgerWith(entries: CleanupLedgerEntry[]): CleanupLedger {
  return CleanupLedger.fromSnapshot({
    entries,
    residue: entries
      .filter((item) => item.residue)
      .map((item) => ({
        ledger_id: item.ledger_id,
        case_id: item.case_id,
        operation: item.operation,
        reason: item.residue_reason ?? '残留',
      })),
    totals: {
      writes: entries.length,
      cleaned: entries.filter((item) => item.status === 'cleaned').length,
      restored: entries.filter((item) => item.status === 'restored').length,
      applied: entries.filter((item) => item.status === 'applied').length,
      aborted: entries.filter((item) => item.status === 'aborted').length,
      residue: entries.filter((item) => item.residue).length,
    },
  });
}

function itemsHandler(options: {
  items: Map<number, { id: number; name: string }>;
  deleteStatus?: number;
  readbackStatus?: number;
  throwOnDelete?: boolean;
  settings?: { siteName?: string };
}): FakeWriteHandler {
  return (request) => {
    const url = new URL(request.url, 'http://demo.test');
    const match = /^\/api\/items\/(\d+)$/.exec(url.pathname);
    if (match) {
      const id = Number(match[1]);
      const item = options.items.get(id);
      if (request.method === 'GET') {
        const status = options.readbackStatus ?? (item ? 200 : 404);
        return { status, body: item ?? {} };
      }
      if (request.method === 'DELETE') {
        if (options.throwOnDelete) {
          throw new Error('连接被重置');
        }
        if (options.deleteStatus && options.deleteStatus >= 400) {
          return { status: options.deleteStatus, body: { error: 'failed' } };
        }
        options.items.delete(id);
        return { status: 204, body: '' };
      }
      if (request.method === 'PUT') {
        const body = (request.body ?? {}) as Record<string, unknown>;
        const next = { id, name: String(body.name ?? '') };
        options.items.set(id, next);
        return { status: 200, body: next };
      }
    }
    if (url.pathname === '/api/settings' && options.settings) {
      if (request.method === 'GET') {
        return { status: 200, body: options.settings };
      }
      if (request.method === 'POST') {
        const body = (request.body ?? {}) as Record<string, unknown>;
        options.settings.siteName = String(body.siteName ?? '');
        return { status: 200, body: options.settings };
      }
    }
    return { status: 404, body: {} };
  };
}

function makeContext(project: LoadedProject, driver: FakeWriteDriver) {
  return {
    project,
    driver,
    environment: project.data.environments[0]!,
    audit: new AuditLog(project, 'cleanup-test'),
    now: NOW,
  };
}

describe('写清理执行器', () => {
  it('按清理上下文重建请求并执行清理与回读，账本记为 cleaned', async () => {
    const project = projectWith();
    const items = new Map([[7, { id: 7, name: '新项' }]]);
    const driver = new FakeWriteDriver(itemsHandler({ items }));
    const audit = new AuditLog(project, 'cleanup-test');
    const handler = createWriteCleanupHandler({
      ...makeContext(project, driver),
      audit,
      capabilities: loadedCapabilities(createCap),
    });
    const ledger = ledgerWith([
      entry({
        cleanup_context: {
          capability: 'items.create',
          handle: 'h1',
          kind: 'cleanup',
          input: { name: '新项' },
          result: { id: 7 },
        },
      }),
    ]);

    const result = await ledger.cleanupPending(handler.handler);
    expect(result).toEqual({ attempted: true, ok: true, residue: [] });
    expect(driver.requests.map((request) => request.method)).toEqual(['DELETE', 'GET']);
    const cleaned = ledger.list()[0]!;
    expect(cleaned).toMatchObject({
      status: 'cleaned',
      residue: false,
      cleanup: {
        attempted: true,
        ok: true,
        kind: 'cleanup',
        method: 'DELETE',
        url: '/api/items/7',
        status: 204,
        readback: { passed: true },
      },
    });
    expect(cleaned.residue_reason).toBeUndefined();
    expect(audit.events.some((event) => event.action === 'cleanup.data.seed' && event.decision === 'allow')).toBe(true);
    expect(fs.existsSync(path.join(project.dir, 'knowledge', 'state', 'write.lock'))).toBe(false);
    await handler.close();
    expect(items.size).toBe(0);
  });

  it('恢复类能力按 kind=restore 执行并记为 restored', async () => {
    const project = projectWith({ allowed_ops: ['data.seed', 'data.update'] });
    const items = new Map([[1, { id: 1, name: '原名' }]]);
    const driver = new FakeWriteDriver(itemsHandler({ items }));
    const handler = createWriteCleanupHandler({
      ...makeContext(project, driver),
      capabilities: loadedCapabilities(updateCap),
    });
    const ledger = ledgerWith([
      entry({
        operation: 'data.update',
        cleanup: { attempted: false, ok: true, kind: 'restore' },
        cleanup_context: {
          capability: 'items.update',
          handle: 'h1',
          kind: 'restore',
          input: { id: '1', name: '新名' },
          before: { value: '原名', body: null },
          result: { id: 1 },
        },
      }),
    ]);

    const result = await ledger.cleanupPending(handler.handler);
    expect(result).toEqual({ attempted: true, ok: true, residue: [] });
    expect(driver.requests.map((request) => request.method)).toEqual(['PUT', 'GET']);
    expect(items.get(1)?.name).toBe('原名');
    expect(ledger.list()[0]).toMatchObject({
      status: 'restored',
      cleanup: { attempted: true, ok: true, kind: 'restore', method: 'PUT' },
    });
  });

  it('缺少清理上下文时按 operation/scope 匹配能力并用条目原值恢复', async () => {
    const project = projectWith({ allowed_ops: ['config.save'] });
    const settings = { siteName: '新站点' };
    const driver = new FakeWriteDriver(itemsHandler({ items: new Map(), settings }));
    const handler = createWriteCleanupHandler({
      ...makeContext(project, driver),
      capabilities: loadedCapabilities(settingsCap),
    });
    const ledger = ledgerWith([
      entry({
        operation: 'config.save',
        scope: 'config',
        before: '旧站点',
        after: '新站点',
        cleanup: { attempted: false, ok: true, kind: 'restore' },
      }),
    ]);
    const result = await ledger.cleanupPending(handler.handler);
    expect(result).toEqual({ attempted: true, ok: true, residue: [] });
    expect(settings.siteName).toBe('旧站点');
    expect(ledger.list()[0]?.status).toBe('restored');
  });

  it('清理请求 HTTP 失败时记录残留、attempted 为 true 且保留返回码', async () => {
    const project = projectWith();
    const items = new Map([[7, { id: 7, name: '新项' }]]);
    const driver = new FakeWriteDriver(itemsHandler({ items, deleteStatus: 500 }));
    const handler = createWriteCleanupHandler({
      ...makeContext(project, driver),
      capabilities: loadedCapabilities(createCap),
    });
    const ledger = ledgerWith([
      entry({
        cleanup_context: {
          capability: 'items.create',
          kind: 'cleanup',
          input: { name: '新项' },
          result: { id: 7 },
        },
      }),
    ]);
    const result = await ledger.cleanupPending(handler.handler);
    expect(result).toMatchObject({ attempted: true, ok: false });
    expect(result.residue[0]).toMatchObject({ ledger_id: 'ldg-1' });
    expect(result.residue[0]?.reason).toContain('HTTP 500');
    expect(ledger.list()[0]).toMatchObject({
      status: 'residue',
      residue: true,
      cleanup: {
        attempted: true,
        ok: false,
        method: 'DELETE',
        status: 500,
      },
    });
  });

  it('清理后回读不一致时保留残留并记录回读结果', async () => {
    const project = projectWith();
    const items = new Map([[7, { id: 7, name: '新项' }]]);
    const driver = new FakeWriteDriver(
      itemsHandler({ items, readbackStatus: 200 }),
    );
    const handler = createWriteCleanupHandler({
      ...makeContext(project, driver),
      capabilities: loadedCapabilities(createCap),
    });
    const ledger = ledgerWith([
      entry({
        cleanup_context: {
          capability: 'items.create',
          kind: 'cleanup',
          input: { name: '新项' },
          result: { id: 7 },
        },
      }),
    ]);
    const result = await ledger.cleanupPending(handler.handler);
    expect(result.ok).toBe(false);
    expect(result.residue[0]?.reason).toContain('存在性不一致');
    expect(ledger.list()[0]?.cleanup.readback).toMatchObject({ passed: false });
  });

  it('清理请求抛错时不吞错，账本记为 attempted 残留', async () => {
    const project = projectWith();
    const items = new Map([[7, { id: 7, name: '新项' }]]);
    const driver = new FakeWriteDriver(itemsHandler({ items, throwOnDelete: true }));
    const handler = createWriteCleanupHandler({
      ...makeContext(project, driver),
      capabilities: loadedCapabilities(createCap),
    });
    const ledger = ledgerWith([
      entry({
        cleanup_context: {
          capability: 'items.create',
          kind: 'cleanup',
          input: { name: '新项' },
          result: { id: 7 },
        },
      }),
    ]);
    const result = await ledger.cleanupPending(handler.handler);
    expect(result.ok).toBe(false);
    expect(result.residue[0]?.reason).toContain('连接被重置');
    expect(ledger.list()[0]?.cleanup).toMatchObject({
      attempted: true,
      ok: false,
      kind: 'cleanup',
    });
  });

  it('写策略未授权时拒绝执行清理，不发出请求', async () => {
    const project = projectWith({ status: 'pending_authorization' });
    const driver = new FakeWriteDriver(itemsHandler({ items: new Map() }));
    const handler = createWriteCleanupHandler({
      ...makeContext(project, driver),
      capabilities: loadedCapabilities(createCap),
    });
    const result = await handler.handler(entry({
      cleanup_context: {
        capability: 'items.create',
        kind: 'cleanup',
        input: { name: '新项' },
        result: { id: 7 },
      },
    }));
    expect(result).toMatchObject({ ok: false, kind: 'cleanup' });
    expect(result.message).toContain('写操作未授权');
    expect(driver.requests).toEqual([]);
  });

  it('能力结构不满足可执行条件时拒绝清理', async () => {
    const project = projectWith();
    const driver = new FakeWriteDriver(itemsHandler({ items: new Map() }));
    const broken = parseCapability({
      id: 'items.broken',
      title: '缺少清理声明',
      effect: 'write',
      operation: 'data.seed',
      scope: 'data',
      request: { method: 'POST', path: '/api/items' },
      readback: { path: '/api/items/1', json_path: 'name' },
      reversible: 'cleanup',
      cleanup: { method: 'DELETE', path: '/api/items/${result.id}' },
    }).capability!;
    const handler = createWriteCleanupHandler({
      ...makeContext(project, driver),
      capabilities: loadedCapabilities(broken),
    });
    const result = await handler.handler(entry({ operation: 'data.seed', scope: 'data' }));
    expect(result.ok).toBe(false);
    expect(result.message).toContain('清理未授权');
    expect(driver.requests).toEqual([]);
  });

  it('能力未声明清理动作、能力匹配不唯一或找不到能力时返回失败原因并写审计', async () => {
    const project = projectWith();
    const driver = new FakeWriteDriver(itemsHandler({ items: new Map() }));
    const audit = new AuditLog(project, 'cleanup-test');
    const handler = createWriteCleanupHandler({
      ...makeContext(project, driver),
      audit,
      capabilities: loadedCapabilities(
        purgeCap,
        createCap,
        aliasCap,
      ),
    });
    const noSpec = await handler.handler(
      entry({ operation: 'data.purge', cleanup_context: { capability: 'items.purge', kind: 'cleanup', input: { id: '1' }, result: null } }),
    );
    expect(noSpec.message).toContain('未声明清理动作');
    const ambiguous = await handler.handler(entry({ operation: 'data.seed', scope: 'data' }));
    expect(ambiguous.message).toContain('匹配不唯一');
    const missing = await handler.handler(entry({ operation: 'missing.op', scope: 'data' }));
    expect(missing.message).toContain('未找到匹配的写能力');
    expect(driver.requests).toEqual([]);
    expect(
      audit.events.some(
        (event) =>
          event.action === 'cleanup.missing.op' &&
          event.decision === 'deny' &&
          event.op === 'missing.op',
      ),
    ).toBe(true);
    expect(audit.events.some((event) => event.action === 'cleanup.data.seed' && event.decision === 'deny')).toBe(true);
  });

  it('清理模板缺少上下文变量时返回渲染失败并保留残留', async () => {
    const project = projectWith();
    const driver = new FakeWriteDriver(itemsHandler({ items: new Map() }));
    const handler = createWriteCleanupHandler({
      ...makeContext(project, driver),
      capabilities: loadedCapabilities(createCap),
    });
    const result = await handler.handler(entry({
      cleanup_context: {
        capability: 'items.create',
        kind: 'cleanup',
        input: { name: '新项' },
        result: {},
      },
    }));
    expect(result.ok).toBe(false);
    expect(result.message).toContain('清理失败：');
    expect(result.message).toContain('模板变量不存在');
  });

  it('cleanup_required=false 的条目保持不进入待清理，仅处理真正待清理项', async () => {
    const project = projectWith();
    const items = new Map([[7, { id: 7, name: '新项' }]]);
    const driver = new FakeWriteDriver(itemsHandler({ items }));
    const handler = createWriteCleanupHandler({
      ...makeContext(project, driver),
      capabilities: loadedCapabilities(createCap),
    });
    const handlerSpy = vi.fn(handler.handler);
    const ledger = ledgerWith([
      entry({
        ledger_id: 'ldg-irreversible',
        operation: 'data.purge',
        cleanup_required: false,
        cleanup: { attempted: false, ok: true, kind: 'cleanup', message: '不可逆操作无需清理' },
      }),
      entry({
        ledger_id: 'ldg-pending',
        cleanup_context: {
          capability: 'items.create',
          kind: 'cleanup',
          input: { name: '新项' },
          result: { id: 7 },
        },
      }),
    ]);
    const result = await ledger.cleanupPending(handlerSpy);
    expect(result).toEqual({ attempted: true, ok: true, residue: [] });
    expect(handlerSpy).toHaveBeenCalledTimes(1);
    expect(ledger.list().find((item) => item.ledger_id === 'ldg-irreversible')?.status).toBe('applied');
    expect(ledger.list().find((item) => item.ledger_id === 'ldg-pending')?.status).toBe('cleaned');
  });

  it('无清理上下文时支持按能力 id 直接匹配，并在能力未声明清理回读时直接判定完成', async () => {
    const project = projectWith();
    const noReadback = cap({
      id: 'items.remove',
      title: '移除',
      effect: 'write',
      operation: 'data.seed',
      scope: 'data',
      request: { method: 'POST', path: '/api/items' },
      readback: { path: '/api/items/1', json_path: 'id', exists: true },
      reversible: 'cleanup',
      cleanup: { method: 'DELETE', path: '/api/items/${result.id}' },
    });
    const driver = new FakeWriteDriver(itemsHandler({ items: new Map() }));
    const handler = createWriteCleanupHandler({
      ...makeContext(project, driver),
      capabilities: loadedCapabilities(noReadback),
    });
    const result = await handler.handler(
      entry({ operation: 'items.remove', after: { id: 7 } }),
    );
    expect(result).toMatchObject({
      ok: true,
      kind: 'cleanup',
      method: 'DELETE',
      status: 204,
    });
    expect(driver.requests).toHaveLength(1);
  });

  it('通过 createDriver 注入打开/释放写驱动，关闭后复用失效并吞掉释放异常', async () => {
    const project = projectWith();
    const items = new Map([[7, { id: 7, name: '新项' }]]);
    const driver = new FakeWriteDriver(itemsHandler({ items }));
    const closeSpy = vi.fn(async () => undefined);
    const createDriver = vi.fn(async () => ({ driver, close: closeSpy }));
    const handler = createWriteCleanupHandler({
      project,
      createDriver,
      capabilities: loadedCapabilities(createCap),
      audit: new AuditLog(project, 'cleanup-test'),
      now: NOW,
    });
    const result = await handler.handler(entry({
      cleanup_context: {
        capability: 'items.create',
        kind: 'cleanup',
        input: { name: '新项' },
        result: { id: 7 },
      },
    }));
    expect(result.ok).toBe(true);
    expect(createDriver).toHaveBeenCalledTimes(1);
    await handler.handler(entry({
      ledger_id: 'ldg-2',
      cleanup_context: {
        capability: 'items.create',
        kind: 'cleanup',
        input: { name: '新项' },
        result: { id: 7 },
      },
    }));
    expect(createDriver).toHaveBeenCalledTimes(1);
    await handler.close();
    expect(closeSpy).toHaveBeenCalledTimes(1);
    await handler.close();
    expect(closeSpy).toHaveBeenCalledTimes(1);
  });

  it('驱动打开失败时返回失败原因并允许下次重试', async () => {
    const project = projectWith();
    const driver = new FakeWriteDriver(itemsHandler({ items: new Map([[7, { id: 7, name: '新项' }]]) }));
    const createDriver = vi
      .fn()
      .mockRejectedValueOnce(new Error('浏览器不可用'))
      .mockResolvedValueOnce({ driver, close: async () => undefined });
    const handler = createWriteCleanupHandler({
      project,
      createDriver,
      capabilities: loadedCapabilities(createCap),
      audit: new AuditLog(project, 'cleanup-test'),
      now: NOW,
    });
    const payload = entry({
      cleanup_context: {
        capability: 'items.create',
        kind: 'cleanup',
        input: { name: '新项' },
        result: { id: 7 },
      },
    });
    const first = await handler.handler(payload);
    expect(first.ok).toBe(false);
    expect(first.message).toContain('浏览器不可用');
    const second = await handler.handler(payload);
    expect(second.ok).toBe(true);
    expect(createDriver).toHaveBeenCalledTimes(2);
  });

  it('恢复原值已被脱敏时拒绝自动恢复，不发送覆盖请求并保留残留', async () => {
    const project = projectWith({ allowed_ops: ['config.save'] });
    const secretCap = cap({
      id: 'settings.secret',
      title: '保存密钥',
      effect: 'write',
      kind: 'config',
      operation: 'config.save',
      scope: 'config',
      inputs: { api_key: { type: 'string', required: true } },
      before: { path: '/api/settings', json_path: 'apiKey' },
      request: { method: 'POST', path: '/api/settings', body: { apiKey: '${input.api_key}' } },
      readback: { path: '/api/settings', json_path: 'apiKey', equals: '${input.api_key}' },
      reversible: 'restore',
      restore: {
        method: 'POST',
        path: '/api/settings',
        body: { apiKey: '${before.value}' },
        readback: { path: '/api/settings', json_path: 'apiKey', equals: '${before.value}' },
      },
    });
    const driver = new FakeWriteDriver(itemsHandler({ items: new Map() }));
    const handler = createWriteCleanupHandler({
      ...makeContext(project, driver),
      capabilities: loadedCapabilities(secretCap),
    });
    const ledger = ledgerWith([
      entry({
        operation: 'config.save',
        scope: 'config',
        cleanup: { attempted: false, ok: true, kind: 'restore' },
        cleanup_context: {
          capability: 'settings.secret',
          kind: 'restore',
          input: { api_key: '***' },
          before: { value: '***', body: null, sensitive: true },
          result: { apiKey: '***' },
        },
      }),
    ]);
    const result = await ledger.cleanupPending(handler.handler);
    expect(result.ok).toBe(false);
    expect(result.residue[0]?.reason).toContain('原值已脱敏');
    expect(driver.requests).toEqual([]);
    expect(ledger.list()[0]).toMatchObject({
      status: 'residue',
      residue: true,
      cleanup: { attempted: true, ok: false, kind: 'restore' },
    });
  });

  it('清理/恢复模板引用已脱敏字段（含整对象与嵌套值）时拒绝自动执行并保留残留', async () => {
    const project = projectWith();
    const beforeCap = cap({
      id: 'items.cleanup-before',
      title: '按原值清理',
      effect: 'write',
      operation: 'data.seed',
      scope: 'data',
      before: { path: '/api/items/1', json_path: 'name' },
      request: { method: 'POST', path: '/api/items', body: { name: '${input.name}' } },
      readback: { path: '/api/items/${result.id}', json_path: 'name', equals: '${input.name}' },
      reversible: 'cleanup',
      cleanup: {
        method: 'DELETE',
        path: '/api/items/${result.id}',
        body: { raw: '${before}', nested: { original: '${before.value}' } },
      },
    });
    const inputCap = cap({
      id: 'items.cleanup-input',
      title: '按输入清理',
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
        body: { name: '${input.name}' },
      },
    });
    const resultCap = cap({
      id: 'items.cleanup-result',
      title: '按结果清理',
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
        body: { raw: '${result}' },
      },
    });
    const restoreCap = cap({
      id: 'items.restore-all',
      title: '整对象恢复',
      effect: 'write',
      operation: 'data.update',
      scope: 'data',
      inputs: {
        id: { type: 'string', required: true },
        name: { type: 'string', required: true },
      },
      before: { path: '/api/items/${input.id}', json_path: 'name' },
      request: { method: 'PUT', path: '/api/items/${input.id}', body: { name: '${input.name}' } },
      readback: { path: '/api/items/${input.id}', json_path: 'name', equals: '${input.name}' },
      reversible: 'restore',
      restore: {
        method: 'PUT',
        path: '/api/items/${input.id}',
        body: { name: '${before.value}', payload: '${input}' },
        readback: { path: '/api/items/${input.id}', json_path: 'name', equals: '${before.value}' },
      },
    });
    const driver = new FakeWriteDriver(itemsHandler({ items: new Map() }));
    const handler = createWriteCleanupHandler({
      ...makeContext(project, driver),
      capabilities: loadedCapabilities(beforeCap, inputCap, resultCap, restoreCap),
    });
    const sensitiveBefore = await handler.handler(
      entry({
        cleanup_context: {
          capability: 'items.cleanup-before',
          kind: 'cleanup',
          input: { name: '新项' },
          before: { value: '***', body: null, sensitive: true },
          result: { id: 7 },
        },
      }),
    );
    expect(sensitiveBefore.ok).toBe(false);
    expect(sensitiveBefore.message).toContain('before');
    const redactedInput = await handler.handler(
      entry({
        cleanup_context: {
          capability: 'items.cleanup-input',
          kind: 'cleanup',
          input: { name: '***' },
          result: { id: 7 },
        },
      }),
    );
    expect(redactedInput.ok).toBe(false);
    expect(redactedInput.message).toContain('input.name');
    const wholeResultMask = await handler.handler(
      entry({
        cleanup_context: {
          capability: 'items.cleanup-result',
          kind: 'cleanup',
          input: { name: '新项' },
          result: { id: 7, tags: ['ok', '***'] },
        },
      }),
    );
    expect(wholeResultMask.ok).toBe(false);
    expect(wholeResultMask.message).toContain('result');
    const wholeResultToken = await handler.handler(
      entry({
        cleanup_context: {
          capability: 'items.cleanup-result',
          kind: 'cleanup',
          input: { name: '新项' },
          result: { id: 7, tags: ['ok', 'u_1a2b3c4d'] },
        },
      }),
    );
    expect(wholeResultToken.ok).toBe(false);
    expect(wholeResultToken.message).toContain('result');
    const wholeRestoreInput = await handler.handler(
      entry({
        operation: 'data.update',
        cleanup: { attempted: false, ok: true, kind: 'restore' },
        cleanup_context: {
          capability: 'items.restore-all',
          kind: 'restore',
          input: { id: '1', name: '新名', credentials: { password: '***' } },
          before: { value: '原名', body: null },
          result: { id: 1 },
        },
      }),
    );
    expect(wholeRestoreInput.ok).toBe(false);
    expect(wholeRestoreInput.message).toContain('input');
    expect(driver.requests).toEqual([]);
  });

  it('恢复模板可引用 run/env/project，与正常 teardown 的上下文保持一致', async () => {
    const project = projectWith();
    const scopedCap = cap({
      id: 'items.scoped',
      title: '带运行上下文清理',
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
        body: {
          run: '${run.id}',
          short: '${run.short}',
          env: '${env.base_url}',
          project: '${project.id}',
          handle: '${h1.result.id}',
          tags: ['${h1.result.id}', '${run.short}'],
        },
      },
    });
    const driver = new FakeWriteDriver(itemsHandler({ items: new Map([[7, { id: 7, name: '新项' }]]) }));
    const handler = createWriteCleanupHandler({
      ...makeContext(project, driver),
      capabilities: loadedCapabilities(scopedCap),
    });
    const result = await handler.handler(
      entry({
        cleanup_context: {
          capability: 'items.scoped',
          kind: 'cleanup',
          input: { name: '新项' },
          result: { id: 7 },
          run: { id: 'apply-run-123', short: 'run-123' },
          handle: 'h1',
        },
      }),
    );
    expect(result.ok).toBe(true);
    expect(driver.requests[0]?.body).toEqual({
      run: 'apply-run-123',
      short: 'run-123',
      env: 'http://demo.test',
      project: project.data.identity.id,
      handle: 7,
      tags: [7, 'run-123'],
    });
  });

  it('清理/恢复模板的句柄简写不再解析，仅支持 result 根', async () => {
    const project = projectWith();
    const scopedCap = cap({
      id: 'items.scoped',
      title: '带运行上下文清理',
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
        body: { handle: '${h1.id}' },
      },
    });
    const driver = new FakeWriteDriver(itemsHandler({ items: new Map([[7, { id: 7, name: '新项' }]]) }));
    const handler = createWriteCleanupHandler({
      ...makeContext(project, driver),
      capabilities: loadedCapabilities(scopedCap),
    });
    const result = await handler.handler(
      entry({
        cleanup_context: {
          capability: 'items.scoped',
          kind: 'cleanup',
          input: { name: '新项' },
          result: { id: 7 },
          handle: 'h1',
        },
      }),
    );
    expect(result.ok).toBe(false);
    expect(result.message).toContain('模板变量不存在');
    expect(driver.requests).toEqual([]);
  });

  it('项目写锁被占用时拒绝发出清理请求并保留残留，释放后可重试成功', async () => {
    const project = projectWith();
    const items = new Map([[7, { id: 7, name: '新项' }]]);
    const driver = new FakeWriteDriver(itemsHandler({ items }));
    const handler = createWriteCleanupHandler({
      ...makeContext(project, driver),
      capabilities: loadedCapabilities(createCap),
    });
    const held = acquireWriteLock(project, 'other-run');
    const payload = entry({
      cleanup_context: {
        capability: 'items.create',
        kind: 'cleanup',
        input: { name: '新项' },
        result: { id: 7 },
      },
    });
    const blocked = await handler.handler(payload);
    expect(blocked.ok).toBe(false);
    expect(blocked.message).toContain('项目已有写计划在运行：other-run');
    expect(driver.requests).toEqual([]);
    expect(fs.existsSync(path.join(project.dir, 'knowledge', 'state', 'write.lock'))).toBe(true);
    held.release();
    const retried = await handler.handler(payload);
    expect(retried.ok).toBe(true);
    expect(fs.existsSync(path.join(project.dir, 'knowledge', 'state', 'write.lock'))).toBe(false);
  });

  it('账本写入时保留清理上下文并按能力类型标记恢复待清理', () => {
    const ledger = new CleanupLedger({ now: NOW });
    const entries = ledger.recordRunProgress(
      'tc-restore',
      {
        run_id: 'run-restore',
        kind: 'apply',
        project: 'demo',
        started_at: NOW().toISOString(),
        finished_at: NOW().toISOString(),
        status: 'passed',
        summary: { total: 1, passed: 1, failed: 0, blocked: 0 },
        steps: [],
        blockers: [],
        evidence_dir: '',
        audit_file: '',
        write: {
          authorized: true,
          auth_ref: 'ref-1',
          environment: 'local',
          scope: 'data',
          max_writes_per_run: 10,
          writes: 1,
          rollback_mode: 'auto',
          actions: [
            {
              step_id: 'update',
              capability: 'items.update',
              operation: 'data.update',
              scope: 'data',
              effect: 'write',
              method: 'PUT',
              url: 'http://demo.test/api/items/1',
              auth_ref: 'ref-1',
              apply_mode: 'direct',
              destructive: false,
              at: NOW().toISOString(),
              readback: { passed: true, values: { handle: 'h1' } },
              cleanup_context: {
                capability: 'items.update',
                handle: 'h1',
                kind: 'restore',
                input: { id: '1', name: '新名' },
                before: { value: '原名', body: null },
                result: { id: 1 },
              },
            },
          ],
          cleanup: { ok: true, attempted: 0, records: [], residue: [] },
        },
      },
      { pendingCleanup: true },
    );
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      operation: 'data.update',
      cleanup: { attempted: false, ok: true, kind: 'restore' },
      cleanup_context: {
        capability: 'items.update',
        kind: 'restore',
        input: { id: '1', name: '新名' },
        result: { id: 1 },
      },
    });
    expect(ledger.pendingEntries()).toHaveLength(1);
  });
});


describe('写清理凭据引用解析', () => {
  it('清理请求头中的 secret 引用按注入 env 与项目目录解析', async () => {
    const project = projectWith();
    const secretDir = path.join(project.dir, 'secrets');
    fs.mkdirSync(secretDir, { recursive: true });
    fs.writeFileSync(path.join(secretDir, 'cleanup-token.txt'), 'file-token-value\n', 'utf8');
    const secretCleanupCap = cap({
      id: 'items.secret-cleanup',
      title: '带凭据头清理',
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
        headers: {
          Authorization: 'Token ${secret:env:TASK_CLEANUP_TOKEN}',
          'X-File-Token': '${secret:file:secrets/cleanup-token.txt}',
        },
        readback: { path: '/api/items/${result.id}', exists: false },
      },
    });
    const items = new Map([[7, { id: 7, name: '新项' }]]);
    const driver = new FakeWriteDriver(itemsHandler({ items }));
    const handler = createWriteCleanupHandler({
      ...makeContext(project, driver),
      env: { TASK_CLEANUP_TOKEN: 'env-token-value' },
      capabilities: loadedCapabilities(secretCleanupCap),
    });
    const ledger = ledgerWith([
      entry({
        cleanup_context: {
          capability: 'items.secret-cleanup',
          kind: 'cleanup',
          input: { name: '新项' },
          result: { id: 7 },
        },
      }),
    ]);
    const result = await ledger.cleanupPending(handler.handler);
    expect(result).toEqual({ attempted: true, ok: true, residue: [] });
    const deleteRequest = driver.requests.find((request) => request.method === 'DELETE');
    expect(deleteRequest?.headers?.Authorization).toBe('Token env-token-value');
    expect(deleteRequest?.headers?.['X-File-Token']).toBe('file-token-value');
  });

  it('清理凭据引用缺失时按失败处理并保留残留', async () => {
    const project = projectWith();
    const secretCleanupCap = cap({
      id: 'items.secret-missing',
      title: '缺失凭据清理',
      effect: 'write',
      operation: 'data.seed',
      scope: 'data',
      request: { method: 'POST', path: '/api/items' },
      readback: { path: '/api/items/${result.id}', exists: true },
      reversible: 'cleanup',
      cleanup: {
        method: 'DELETE',
        path: '/api/items/${result.id}',
        headers: { Authorization: 'Token ${secret:env:TASK_CLEANUP_MISSING_TOKEN}' },
        readback: { path: '/api/items/${result.id}', exists: false },
      },
    });
    const driver = new FakeWriteDriver(itemsHandler({ items: new Map([[7, { id: 7, name: '新项' }]]) }));
    const handler = createWriteCleanupHandler({
      ...makeContext(project, driver),
      env: {},
      capabilities: loadedCapabilities(secretCleanupCap),
    });
    const ledger = ledgerWith([
      entry({
        cleanup_context: { capability: 'items.secret-missing', kind: 'cleanup', input: {}, result: { id: 7 } },
      }),
    ]);
    const result = await ledger.cleanupPending(handler.handler);
    expect(result.ok).toBe(false);
    expect(result.residue[0]?.reason).toContain('TASK_CLEANUP_MISSING_TOKEN');
    expect(driver.requests).toEqual([]);
  });
});
