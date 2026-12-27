import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { runApplyPlan } from '../../src/core/applyRunner.js';
import { AuditLog, createRunDirectory } from '../../src/core/audit.js';
import { writeRunArtifacts } from '../../src/core/report.js';
import {
  capabilityExecutability,
  capabilityProblems,
  parseCapability,
} from '../../src/core/capability.js';
import { createTestProject } from '../helpers.js';
import { FakeWriteDriver, type FakeWriteHandler } from '../helpers.js';
import type {
  CapabilityLoadResult,
  CapabilitySpec,
  LoadedProject,
  WritePlan,
  WritePlanStep,
  WritePolicySpec,
} from '../../src/types.js';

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

const getCap = cap({
  id: 'items.get',
  title: '读取',
  effect: 'read',
  operation: 'data.query',
  scope: 'data',
  inputs: { id: { type: 'string', required: true } },
  request: { method: 'GET', path: '/api/items/${input.id}' },
  readback: { json_path: 'id', exists: true },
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

const asyncCap = cap({
  id: 'jobs.start',
  title: '异步任务',
  effect: 'write',
  operation: 'data.generate',
  scope: 'data',
  request: { method: 'POST', path: '/api/jobs', body: {} },
  readback: { path: '/api/jobs/${result.id}', json_path: 'report', equals: '报告' },
  reversible: 'cleanup',
  cleanup: {
    method: 'DELETE',
    path: '/api/jobs/${result.id}',
    readback: { path: '/api/jobs/${result.id}', status: 404, exists: false },
  },
  apply: {
    mode: 'async_job',
    status: {
      path: '/api/jobs/${result.id}',
      json_path: 'state',
      terminal: ['done', 'failed'],
      success: ['done'],
      interval_ms: 1,
      timeout_ms: 500,
    },
  },
});

const twoPhaseCap = cap({
  id: 'settings.draft',
  title: '两阶段设置',
  effect: 'write',
  kind: 'config',
  operation: 'config.save',
  scope: 'config',
  inputs: { site_name: { type: 'string', required: true } },
  before: { path: '/api/settings', json_path: 'siteName' },
  request: { method: 'POST', path: '/api/drafts', body: { siteName: '${input.site_name}' } },
  readback: { path: '/api/settings', json_path: 'siteName', equals: '${input.site_name}' },
  reversible: 'restore',
  restore: {
    method: 'POST',
    path: '/api/settings',
    body: { siteName: '${before.value}' },
    readback: { path: '/api/settings', json_path: 'siteName', equals: '${before.value}' },
  },
  apply: {
    mode: 'two_phase',
    confirm: { method: 'POST', path: '/api/drafts/${result.id}/commit' },
  },
});

function policy(overrides: Partial<WritePolicySpec> = {}): WritePolicySpec {
  return {
    status: 'approved',
    allowed_ops: ['data.seed', 'data.update', 'data.generate', 'config.save'],
    allowed_environments: ['demo-test'],
    allowed_scopes: ['data', 'config'],
    approval_ref: 'ref-1',
    rollback: 'auto',
    forbidden_ops: [],
    max_writes_per_run: 10,
    allow_irreversible: false,
    ...overrides,
  };
}

function plan(steps: WritePlanStep[], overrides: Partial<WritePlan> = {}): WritePlan {
  return { id: 'plan', title: '计划', read_only: false, steps, ...overrides };
}

interface MemoryItem {
  id: number;
  name: string;
}

function memoryHandler(options: {
  items: Map<number, MemoryItem>;
  nextId?: { value: number };
  settings?: { siteName: string };
  deleteStatus?: number;
  readbackName?: string;
}): FakeWriteHandler {
  const nextId = options.nextId ?? { value: 1 };
  const settings = options.settings ?? { siteName: '旧站点' };
  return (request) => {
    const url = new URL(request.url, 'http://demo.test');
    const body = (request.body ?? {}) as Record<string, unknown>;
    if (url.pathname === '/api/items' && request.method === 'POST') {
      const item = { id: nextId.value, name: String(body.name ?? '') };
      nextId.value += 1;
      options.items.set(item.id, item);
      return { status: 201, body: item };
    }
    const match = /^\/api\/items\/(\d+)$/.exec(url.pathname);
    if (match) {
      const id = Number(match[1]);
      const item = options.items.get(id);
      if (request.method === 'GET') {
        if (!item) {
          return { status: 404, body: { error: 'not_found' } };
        }
        const name = options.readbackName ?? item.name;
        return { status: 200, body: { ...item, name } };
      }
      if (request.method === 'DELETE') {
        if (options.deleteStatus && options.deleteStatus >= 400) {
          return { status: options.deleteStatus, body: { error: 'delete_failed' } };
        }
        options.items.delete(id);
        return { status: 204, body: '' };
      }
      if (request.method === 'PUT') {
        if (!item) {
          return { status: 404, body: { error: 'not_found' } };
        }
        item.name = String(body.name ?? item.name);
        return { status: 200, body: item };
      }
    }
    if (url.pathname === '/api/settings') {
      if (request.method === 'GET') {
        return { status: 200, body: { ...settings } };
      }
      settings.siteName = String(body.siteName ?? settings.siteName);
      return { status: 200, body: { ...settings } };
    }
    return { status: 404, body: { error: 'not_found' } };
  };
}

async function run(
  project: LoadedProject,
  targetPlan: WritePlan,
  capabilities: CapabilitySpec[],
  driver: FakeWriteDriver,
  options: { audit?: AuditLog; now?: () => Date; sleep?: (ms: number) => Promise<void> } = {},
) {
  const loaded: CapabilityLoadResult = {
    capabilities: new Map(capabilities.map((item) => [item.id, item])),
    errors: [],
  };
  return runApplyPlan({
    project,
    plan: targetPlan,
    planFile: 'plans/plan.yaml',
    capabilities: loaded,
    driver,
    audit: options.audit ?? new AuditLog(project, 'apply-test'),
    runId: 'apply-test',
    environment: project.data.environments[0]!,
    startedAt: '2026-12-07T10:00:00.000Z',
    now: options.now,
    sleep: options.sleep,
  });
}

function projectWith(policyOverrides: Partial<WritePolicySpec> = {}): LoadedProject {
  return createTestProject({
    mutate: (data) => {
      data.write_policy = policy(policyOverrides);
    },
  });
}

describe('写计划执行', () => {
  it('造数 → 回读 → 清理，写入与清理都进入审计', async () => {
    const items = new Map<number, MemoryItem>();
    const driver = new FakeWriteDriver(memoryHandler({ items }));
    const project = projectWith();
    const audit = new AuditLog(project, 'apply-test');
    const result = await run(
      project,
      plan([
        { id: 'seed', action: 'seed', capability: 'items.create', handle: 'item', input: { name: '记录 A' } },
        { id: 'read', action: 'query', capability: 'items.get', input: { id: '${item.result.id}' }, expect: { json_path: 'name', equals: '记录 A' } },
        { id: 'cleanup', action: 'cleanup', handle: 'item' },
      ]),
      [createCap, getCap],
      driver,
      { audit },
    );
    expect(result.status).toBe('passed');
    expect(result.kind).toBe('apply');
    expect(result.apply?.plan.id).toBe('plan');
    expect(result.write?.writes).toBe(1);
    expect(result.write?.authorized).toBe(true);
    expect(result.write?.auth_ref).toBe('ref-1');
    expect(result.write?.cleanup.ok).toBe(true);
    expect(result.write?.cleanup.residue).toEqual([]);
    expect(result.write?.actions[0]?.operation).toBe('data.seed');
    expect(result.steps[0]?.readback).toMatchObject({ handle: 'item' });
    expect(items.size).toBe(0);
    expect(driver.requests.map((item) => `${item.method} ${item.url}`)).toEqual([
      'POST /api/items',
      'GET /api/items/1',
      'GET /api/items/1',
      'DELETE /api/items/1',
      'GET /api/items/1',
    ]);
    expect(audit.events.some((event) => event.kind === 'apply' && event.decision === 'allow')).toBe(true);
  });

  it('句柄模板仅支持 ${<handle>.result.<path>}，简写运行期不再解析', async () => {
    const items = new Map<number, MemoryItem>();
    const driver = new FakeWriteDriver(memoryHandler({ items }));
    const result = await run(
      projectWith(),
      plan([
        { id: 'seed', action: 'seed', capability: 'items.create', handle: 'item', input: { name: '记录 A' } },
        {
          id: 'read',
          action: 'query',
          capability: 'items.get',
          input: { id: '${item.id}' },
          expect: { json_path: 'name', exists: true },
        },
        { id: 'cleanup', action: 'cleanup', handle: 'item' },
      ]),
      [createCap, getCap],
      driver,
    );
    expect(result.status).toBe('failed');
    expect(result.steps[1]?.error?.message ?? '').toContain('模板变量不存在');
    expect(result.write?.cleanup.residue).toEqual([]);
  });

  it('写后回读不一致：失败并自动清理', async () => {
    const items = new Map<number, MemoryItem>();
    const driver = new FakeWriteDriver(memoryHandler({ items, readbackName: '服务端实际值' }));
    const project = projectWith();
    const audit = new AuditLog(project, 'apply-test');
    const result = await run(
      project,
      plan([{ id: 'seed', action: 'seed', capability: 'items.create', handle: 'item', input: { name: '期望值' } }]),
      [createCap],
      driver,
      { audit },
    );
    expect(result.status).toBe('failed');
    expect(result.steps[0]?.error?.code).toBe('READBACK_MISMATCH');
    const readbackEvent = audit.events.find(
      (event) => event.action === 'write.readback' && event.decision === 'deny',
    );
    expect(readbackEvent?.category).toBe('internal_error');
    expect(result.write?.cleanup.ok).toBe(true);
    expect(items.size).toBe(0);
  });

  it('写请求失败时停止，不执行后续步骤', async () => {
    const driver = new FakeWriteDriver(() => ({ status: 500, body: { error: 'boom' } }));
    const result = await run(
      projectWith(),
      plan([
        { id: 'seed', action: 'seed', capability: 'items.create', handle: 'item', input: { name: 'x' } },
        { id: 'read', action: 'query', capability: 'items.get', input: { id: '1' } },
      ]),
      [createCap, getCap],
      driver,
    );
    expect(result.status).toBe('failed');
    expect(result.steps).toHaveLength(1);
    expect(result.steps[0]?.error?.code).toBe('WRITE_REJECTED');
  });

  it('清理失败返回 blocked: cleanup 并列出残留', async () => {
    const items = new Map<number, MemoryItem>();
    const driver = new FakeWriteDriver(memoryHandler({ items, deleteStatus: 500 }));
    const result = await run(
      projectWith(),
      plan([{ id: 'seed', action: 'seed', capability: 'items.create', handle: 'item', input: { name: 'x' } }]),
      [createCap],
      driver,
    );
    expect(result.status).toBe('blocked');
    expect(result.blockers.some((item) => item.code === 'cleanup')).toBe(true);
    expect(result.write?.cleanup.ok).toBe(false);
    expect(result.write?.cleanup.residue).toHaveLength(1);
    expect(result.write?.cleanup.residue[0]?.residue).toMatch(/item/);
  });

  it('未授权时不发任何请求，返回 no_write_auth', async () => {
    const driver = new FakeWriteDriver(() => ({ status: 200, body: {} }));
    const project = projectWith({ status: 'denied' });
    const audit = new AuditLog(project, 'apply-test');
    const result = await run(
      project,
      plan([{ id: 'seed', action: 'seed', capability: 'items.create', handle: 'item', input: { name: 'x' } }]),
      [createCap],
      driver,
      { audit },
    );
    expect(result.status).toBe('blocked');
    expect(result.blockers[0]?.code).toBe('no_write_auth');
    expect(result.write?.authorized).toBe(false);
    expect(driver.requests).toHaveLength(0);
    expect(audit.events.find((event) => event.decision === 'deny')?.category).toBe(
      'denied_by_policy',
    );
  });

  it('作用域越界返回 write_scope', async () => {
    const driver = new FakeWriteDriver(() => ({ status: 200, body: {} }));
    const result = await run(
      projectWith({ allowed_scopes: ['config'] }),
      plan([{ id: 'seed', action: 'seed', capability: 'items.create', handle: 'item', input: { name: 'x' } }]),
      [createCap],
      driver,
    );
    expect(result.status).toBe('blocked');
    expect(result.blockers[0]?.code).toBe('write_scope');
    expect(driver.requests).toHaveLength(0);
  });

  it('写次数上限在预检阶段拦截', async () => {
    const driver = new FakeWriteDriver(() => ({ status: 200, body: {} }));
    const result = await run(
      projectWith({ max_writes_per_run: 1 }),
      plan([
        { id: 'a', action: 'seed', capability: 'items.create', handle: 'ha', input: { name: 'a' } },
        { id: 'b', action: 'seed', capability: 'items.create', handle: 'hb', input: { name: 'b' } },
      ]),
      [createCap],
      driver,
    );
    expect(result.status).toBe('blocked');
    expect(result.blockers[0]?.code).toBe('write_scope');
    expect(result.blockers[0]?.message).toMatch(/超过 max_writes_per_run/);
    expect(driver.requests).toHaveLength(0);
  });

  it('配置写记录 before/after 并恢复原值', async () => {
    const settings = { siteName: '旧站点' };
    const driver = new FakeWriteDriver(memoryHandler({ items: new Map(), settings }));
    const result = await run(
      projectWith(),
      plan([
        { id: 'save', action: 'save', capability: 'settings.save', handle: 'settings', input: { site_name: '新站点' } },
        { id: 'restore', action: 'cleanup', handle: 'settings' },
      ]),
      [settingsCap],
      driver,
    );
    expect(result.status).toBe('passed');
    expect(result.steps[0]?.readback).toMatchObject({ before: '旧站点', after: '新站点' });
    expect(settings.siteName).toBe('旧站点');
  });

  it('配置写命中敏感键时清理上下文只保留脱敏原值并标记 sensitive', async () => {
    const state = { apiKey: 'real-secret-key' };
    const driver = new FakeWriteDriver((request) => {
      const url = new URL(request.url, 'http://demo.test');
      if (url.pathname === '/api/settings') {
        if (request.method === 'GET') {
          return { status: 200, body: { ...state } };
        }
        const body = (request.body ?? {}) as { apiKey?: string };
        state.apiKey = String(body.apiKey ?? state.apiKey);
        return { status: 200, body: { ...state } };
      }
      return { status: 404, body: {} };
    });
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
    const result = await run(
      projectWith(),
      plan([
        { id: 'save', action: 'save', capability: 'settings.secret', handle: 'secret', input: { api_key: 'new-secret' } },
      ]),
      [secretCap],
      driver,
    );
    expect(result.status).toBe('passed');
    expect(state.apiKey).toBe('real-secret-key');
    const context = result.write?.actions[0]?.cleanup_context;
    expect(context?.before).toEqual({ value: '***', body: null, sensitive: true });
    expect(context?.run).toEqual({ id: 'apply-test', short: 'test' });
  });

  it('配置写 before 不一致时在写入前失败', async () => {
    const driver = new FakeWriteDriver(memoryHandler({ items: new Map(), settings: { siteName: '旧站点' } }));
    const broken = cap({
      ...settingsCap,
      id: 'settings.broken',
      before: { path: '/api/settings', json_path: 'siteName', equals: '期望旧值' },
    });
    const result = await run(
      projectWith(),
      plan([
        {
          id: 'save',
          action: 'save',
          capability: 'settings.broken',
          handle: 'settings',
          input: { site_name: '新站点' },
        },
      ]),
      [broken],
      driver,
    );
    expect(result.status).toBe('failed');
    expect(result.steps[0]?.error?.code).toBe('BEFORE_MISMATCH');
    expect(driver.requests).toHaveLength(1);
  });

  it('更新后用恢复动作回到原值', async () => {
    const items = new Map<number, MemoryItem>([[1, { id: 1, name: '原名' }]]);
    const driver = new FakeWriteDriver(memoryHandler({ items }));
    const result = await run(
      projectWith(),
      plan([
        { id: 'update', action: 'save', capability: 'items.update', handle: 'change', input: { id: '1', name: '新名' } },
        { id: 'restore', action: 'cleanup', handle: 'change' },
      ]),
      [updateCap],
      driver,
    );
    expect(result.status).toBe('passed');
    expect(result.steps[0]?.readback).toMatchObject({ before: '原名', after: '新名' });
    expect(items.get(1)?.name).toBe('原名');
    expect(result.write?.cleanup.records[0]?.kind).toBe('restore');
  });

  it('manual 与 unknown 生效方式拒绝执行', async () => {
    for (const mode of ['manual', 'unknown'] as const) {
      const manual = cap({
        id: `items.${mode}`,
        title: mode,
        effect: 'write',
        operation: 'data.seed',
        scope: 'data',
        request: { method: 'POST', path: '/api/items' },
        readback: { path: '/api/items/1', json_path: 'name', equals: 'x' },
        reversible: 'cleanup',
        cleanup: { method: 'DELETE', path: '/api/items/1' },
        apply: { mode },
      });
      const driver = new FakeWriteDriver(() => ({ status: 200, body: {} }));
      const result = await run(
        projectWith(),
        plan([{ id: 's', action: 'seed', capability: manual.id, handle: 'h' }]),
        [manual],
        driver,
      );
      expect(result.status).toBe('blocked');
      expect(result.blockers[0]?.code).toBe(mode === 'manual' ? 'apply_manual' : 'apply_unknown');
      expect(driver.requests).toHaveLength(0);
    }
  });

  it('异步任务轮询到成功、失败终态与超时', async () => {
    const pollState = { value: 'pending' };
    let deleted = false;
    const handler: FakeWriteHandler = (request) => {
      const url = new URL(request.url, 'http://demo.test');
      if (url.pathname === '/api/jobs' && request.method === 'POST') {
        deleted = false;
        return { status: 202, body: { id: 'j1', state: 'pending' } };
      }
      if (url.pathname === '/api/jobs/j1' && request.method === 'DELETE') {
        deleted = true;
        return { status: 204, body: '' };
      }
      if (url.pathname === '/api/jobs/j1' && request.method === 'GET') {
        if (deleted) {
          return { status: 404, body: { error: 'not_found' } };
        }
        return { status: 200, body: { id: 'j1', state: pollState.value, report: '报告' } };
      }
      return { status: 404, body: {} };
    };

    pollState.value = 'done';
    const successDriver = new FakeWriteDriver(handler);
    const success = await run(
      projectWith(),
      plan([{ id: 'job', action: 'seed', capability: 'jobs.start', handle: 'job' }]),
      [asyncCap],
      successDriver,
    );
    expect(success.status).toBe('passed');
    expect(success.write?.actions[0]?.apply_mode).toBe('async_job');

    pollState.value = 'failed';
    const failedDriver = new FakeWriteDriver(handler);
    const failed = await run(
      projectWith(),
      plan([{ id: 'job', action: 'seed', capability: 'jobs.start', handle: 'job' }]),
      [asyncCap],
      failedDriver,
    );
    expect(failed.status).toBe('failed');
    expect(failed.steps[0]?.error?.code).toBe('APPLY_FAILED');
    expect(failed.write?.cleanup.ok).toBe(true);

    pollState.value = 'pending';
    let clock = 0;
    const timeoutDriver = new FakeWriteDriver(handler);
    const timeout = await run(
      projectWith(),
      plan([{ id: 'job', action: 'seed', capability: 'jobs.start', handle: 'job' }]),
      [asyncCap],
      timeoutDriver,
      {
        now: () => new Date(1_000_000 + clock),
        sleep: async () => {
          clock += 400;
        },
      },
    );
    expect(timeout.status).toBe('failed');
    expect(timeout.steps[0]?.error?.message).toMatch(/超时/);
  });

  it('两阶段写执行 confirm 后再回读', async () => {
    const settings = { siteName: '旧站点' };
    let draftName = '';
    const handler: FakeWriteHandler = (request) => {
      const url = new URL(request.url, 'http://demo.test');
      if (url.pathname === '/api/drafts' && request.method === 'POST') {
        const body = request.body as Record<string, unknown>;
        draftName = String(body.siteName ?? '');
        return { status: 201, body: { id: 'd1', siteName: body.siteName } };
      }
      if (url.pathname === '/api/drafts/d1/commit' && request.method === 'POST') {
        settings.siteName = draftName;
        return { status: 200, body: { id: 'd1', state: 'committed' } };
      }
      if (url.pathname === '/api/settings') {
        if (request.method === 'GET') {
          return { status: 200, body: { ...settings } };
        }
        const body = request.body as Record<string, unknown>;
        settings.siteName = String(body.siteName ?? settings.siteName);
        return { status: 200, body: { ...settings } };
      }
      return { status: 404, body: {} };
    };
    const driver = new FakeWriteDriver(handler);
    const result = await run(
      projectWith(),
      plan([
        { id: 'draft', action: 'save', capability: 'settings.draft', handle: 'settings', input: { site_name: '新站点' } },
        { id: 'restore', action: 'cleanup', handle: 'settings' },
      ]),
      [twoPhaseCap],
      driver,
    );
    expect(result.status).toBe('passed');
    expect(result.steps[0]?.readback).toMatchObject({ apply: { mode: 'two_phase' } });
    expect(driver.requests.some((item) => item.url.endsWith('/api/drafts/d1/commit'))).toBe(true);
    expect(settings.siteName).toBe('旧站点');
  });

  it('确认请求失败即停止并清理', async () => {
    const handler: FakeWriteHandler = (request) => {
      const url = new URL(request.url, 'http://demo.test');
      if (url.pathname === '/api/drafts') {
        return { status: 201, body: { id: 'd1' } };
      }
      if (url.pathname.endsWith('/commit')) {
        return { status: 500, body: { error: 'commit_failed' } };
      }
      if (url.pathname === '/api/settings') {
        return { status: 200, body: { siteName: '旧站点' } };
      }
      return { status: 404, body: {} };
    };
    const driver = new FakeWriteDriver(handler);
    const result = await run(
      projectWith(),
      plan([
        { id: 'draft', action: 'save', capability: 'settings.draft', handle: 'settings', input: { site_name: '新站点' } },
      ]),
      [twoPhaseCap],
      driver,
    );
    expect(result.status).toBe('failed');
    expect(result.steps[0]?.error?.code).toBe('APPLY_FAILED');
    expect(driver.requests.some((item) => item.reason.includes('restore'))).toBe(true);
  });

  it('查询断言失败、非只读能力与未知句柄', async () => {
    const items = new Map<number, MemoryItem>([[1, { id: 1, name: '实际' }]]);
    const driver = new FakeWriteDriver(memoryHandler({ items }));
    const failed = await run(
      projectWith(),
      plan([
        { id: 'read', action: 'query', capability: 'items.get', input: { id: '1' }, expect: { json_path: 'name', equals: '期望' } },
      ]),
      [getCap],
      driver,
    );
    expect(failed.status).toBe('failed');
    expect(failed.steps[0]?.error?.code).toBe('READBACK_MISMATCH');

    const wrongEffect = await run(
      projectWith(),
      plan([{ id: 'read', action: 'query', capability: 'items.create', input: { name: 'x' } }]),
      [createCap],
      new FakeWriteDriver(() => ({ status: 200, body: {} })),
    );
    expect(wrongEffect.status).toBe('failed');
    expect(wrongEffect.blockers[0]?.message).toMatch(/非只读能力|只读/);

    const ghost = await run(
      projectWith(),
      plan([{ id: 'cleanup', action: 'cleanup', handle: 'ghost' }]),
      [],
      new FakeWriteDriver(() => ({ status: 200, body: {} })),
    );
    expect(ghost.status).toBe('failed');
    expect(ghost.blockers[0]?.message).toMatch(/未声明的句柄/);
  });

  it('输入缺失与多余输入在发请求前拒绝', async () => {
    const driver = new FakeWriteDriver(() => ({ status: 200, body: {} }));
    const missing = await run(
      projectWith(),
      plan([{ id: 'seed', action: 'seed', capability: 'items.create', handle: 'item', input: {} }]),
      [createCap],
      driver,
    );
    expect(missing.status).toBe('failed');
    expect(missing.steps[0]?.error?.message).toMatch(/缺少必填输入/);
    expect(driver.requests).toHaveLength(0);

    const extra = await run(
      projectWith(),
      plan([{ id: 'seed', action: 'seed', capability: 'items.create', handle: 'item', input: { name: 'x', extra: 1 } }]),
      [createCap],
      driver,
    );
    expect(extra.status).toBe('failed');
    expect(extra.steps[0]?.error?.message).toMatch(/未声明输入/);
  });

  it('POST 后置条件失败与截图证据', async () => {
    const items = new Map<number, MemoryItem>();
    const withPost = cap({
      ...createCap,
      id: 'items.create.post',
      postconditions: [{ path: '/api/items/${result.id}', json_path: 'missing', exists: true }],
      evidence: { screenshot: true },
    });
    const driver = new FakeWriteDriver(memoryHandler({ items }));
    const result = await run(
      projectWith(),
      plan([{ id: 'seed', action: 'seed', capability: 'items.create.post', handle: 'item', input: { name: 'x' } }]),
      [withPost],
      driver,
    );
    expect(result.status).toBe('failed');
    expect(result.steps[0]?.error?.code).toBe('READBACK_MISMATCH');
    expect(driver.screenshots).toContain('seed-after');
    expect(result.steps[0]?.evidence).toHaveLength(2);
    expect(driver.screenshots).toContain('failure-seed');
    expect(items.size).toBe(0);
  });

  it('goto 与 login 步骤', async () => {
    const driver = new FakeWriteDriver(() => ({ status: 200, body: {} }), {
      gotoPages: { '/app': 'http://demo.test/app' },
    });
    const result = await run(
      projectWith(),
      plan([
        { id: 'go', action: 'goto', path: '/app' },
        { id: 'login', action: 'login' },
      ]),
      [],
      driver,
    );
    expect(result.status).toBe('passed');
    expect(result.steps[0]?.readback).toEqual({ url: 'http://demo.test/app' });
    expect(result.steps[1]?.readback).toEqual({ url: 'http://demo.test/app' });
  });

  it('计划环境不匹配在预检阶段拒绝', async () => {
    const result = await run(
      projectWith(),
      plan([], { environment: 'prod' }),
      [],
      new FakeWriteDriver(() => ({ status: 200, body: {} })),
    );
    expect(result.status).toBe('blocked');
    expect(result.blockers[0]?.code).toBe('write_scope');
  });

  it('UI 回读与 before UI 校验', async () => {
    const uiCap = cap({
      id: 'ui.op',
      title: 'UI 回读',
      effect: 'write',
      operation: 'data.seed',
      scope: 'data',
      request: { method: 'POST', path: '/api/items', body: {} },
      before: { ui: { selector: '#state', text_contains: '编辑态' } },
      readback: { ui: { selector: '#state', text_contains: '已保存' } },
      reversible: 'cleanup',
      cleanup: { method: 'DELETE', path: '/api/items/1' },
    });
    const driver = new FakeWriteDriver(() => ({ status: 201, body: { id: 1 } }), {
      uiQueries: {
        '#state': { visible: true, text: '已保存', count: 1 },
      },
    });
    const result = await run(
      projectWith(),
      plan([{ id: 'op', action: 'seed', capability: 'ui.op', handle: 'x' }]),
      [uiCap],
      driver,
    );
    expect(result.status).toBe('failed');
    expect(result.steps[0]?.error?.code).toBe('BEFORE_MISMATCH');
  });
});
describe('写计划执行补充分支', () => {
  it('查询步骤渲染 query/headers、保存句柄并检查响应回读', async () => {
    const searchCap = cap({
      id: 'items.search',
      title: '查询',
      effect: 'read',
      operation: 'data.query',
      scope: 'data',
      inputs: { q: { type: 'string', required: true } },
      request: {
        method: 'GET',
        path: '/api/items',
        query: { q: '${input.q}' },
        headers: { 'X-Q': '${input.q}' },
      },
      readback: { json_path: 'total', equals: 2 },
    });
    const driver = new FakeWriteDriver(() => ({ status: 200, body: { total: 2, items: [] } }));
    const result = await run(
      projectWith(),
      plan([
        {
          id: 'search',
          action: 'query',
          capability: 'items.search',
          handle: 'found',
          input: { q: 'abc' },
        },
      ]),
      [searchCap],
      driver,
    );
    expect(result.status).toBe('passed');
    expect(driver.requests[0]?.url).toBe('/api/items?q=abc');
    expect(driver.requests[0]?.headers).toEqual({ 'X-Q': 'abc' });
    expect(result.steps[0]?.readback).toMatchObject({ readback: { value: 2 } });
  });

  it('查询返回非 2xx 时失败', async () => {
    const driver = new FakeWriteDriver(() => ({ status: 500, body: { error: 'boom' } }));
    const result = await run(
      projectWith(),
      plan([{ id: 'read', action: 'query', capability: 'items.get', input: { id: '1' } }]),
      [getCap],
      driver,
    );
    expect(result.status).toBe('failed');
    expect(result.steps[0]?.error?.code).toBe('READ_FAILED');
  });

  it('输入默认值、可选缺省与类型校验', async () => {
    const inputCap = cap({
      id: 'items.inputs',
      title: '输入',
      effect: 'write',
      operation: 'data.seed',
      scope: 'data',
      inputs: {
        mode: { type: 'string', default: 'active' },
        n: { type: 'number' },
        flag: { type: 'boolean' },
        obj: { type: 'object' },
        list: { type: 'array' },
        optional: { type: 'string' },
      },
      request: {
        method: 'POST',
        path: '/api/items',
        body: {
          mode: '${input.mode}',
          n: '${input.n}',
          flag: '${input.flag}',
          obj: '${input.obj}',
          list: '${input.list}',
        },
      },
      readback: { path: '/api/items/1', json_path: 'name', equals: 'x' },
      reversible: 'cleanup',
      cleanup: { method: 'DELETE', path: '/api/items/1' },
    });
    const driver = new FakeWriteDriver((request) => {
      if (request.method === 'GET') {
        return { status: 200, body: { id: 1, name: 'x' } };
      }
      const body = (request.body ?? {}) as Record<string, unknown>;
      return { status: 201, body: { id: 1, name: body.mode === 'active' ? 'x' : 'y' } };
    });
    const success = await run(
      projectWith(),
      plan([
        {
          id: 's',
          action: 'seed',
          capability: 'items.inputs',
          handle: 'h',
          input: { n: 1, flag: true, obj: { a: 1 }, list: [1] },
        },
      ]),
      [inputCap],
      driver,
    );
    expect(success.status).toBe('passed');
    expect(driver.requests[0]?.body).toEqual({
      mode: 'active',
      n: 1,
      flag: true,
      obj: { a: 1 },
      list: [1],
    });

    const cases: Array<[string, unknown, RegExp]> = [
      ['n', 'x', /必须是数字/],
      ['flag', 'x', /必须是布尔值/],
      ['obj', 'x', /必须是对象/],
      ['list', 'x', /必须是数组/],
    ];
    for (const [name, value, pattern] of cases) {
      const failed = await run(
        projectWith(),
        plan([{ id: 's', action: 'seed', capability: 'items.inputs', handle: 'h', input: { [name]: value } }]),
        [inputCap],
        new FakeWriteDriver(() => ({ status: 201, body: {} })),
      );
      expect(failed.status).toBe('failed');
      expect(failed.steps[0]?.error?.message).toMatch(pattern);
    }
  });

  it('UI 回读可见性、数量与成功路径', async () => {
    const uiCap = cap({
      id: 'ui.op2',
      title: 'UI',
      effect: 'write',
      operation: 'data.seed',
      scope: 'data',
      request: { method: 'POST', path: '/api/items', body: {} },
      readback: { ui: { selector: '#state', text_contains: '已保存', visible: true, count: 1 } },
      reversible: 'cleanup',
      cleanup: { method: 'DELETE', path: '/api/items/1' },
    });
    const successDriver = new FakeWriteDriver(() => ({ status: 201, body: { id: 1 } }), {
      uiQueries: { '#state': { visible: true, text: '已保存', count: 1 } },
    });
    const success = await run(
      projectWith(),
      plan([{ id: 's', action: 'seed', capability: 'ui.op2', handle: 'h' }]),
      [uiCap],
      successDriver,
    );
    expect(success.status).toBe('passed');

    const invisible = await run(
      projectWith(),
      plan([{ id: 's', action: 'seed', capability: 'ui.op2', handle: 'h' }]),
      [uiCap],
      new FakeWriteDriver(() => ({ status: 201, body: { id: 1 } }), {
        uiQueries: { '#state': { visible: false, text: '已保存', count: 1 } },
      }),
    );
    expect(invisible.steps[0]?.error?.message).toMatch(/可见性不一致/);

    const wrongCount = await run(
      projectWith(),
      plan([{ id: 's', action: 'seed', capability: 'ui.op2', handle: 'h' }]),
      [uiCap],
      new FakeWriteDriver(() => ({ status: 201, body: { id: 1 } }), {
        uiQueries: { '#state': { visible: true, text: '已保存', count: 2 } },
      }),
    );
    expect(wrongCount.steps[0]?.error?.message).toMatch(/数量不一致/);
  });

  it('包含断言失败（缺失值）', async () => {
    const containsCap = cap({
      id: 'items.contains',
      title: '包含',
      effect: 'write',
      operation: 'data.seed',
      scope: 'data',
      request: { method: 'POST', path: '/api/items', body: {} },
      readback: { path: '/api/items/1', json_path: 'missing', contains: '关键字' },
      reversible: 'cleanup',
      cleanup: { method: 'DELETE', path: '/api/items/1' },
    });
    const driver = new FakeWriteDriver((request) =>
      request.method === 'GET'
        ? { status: 200, body: { id: 1, name: 'x' } }
        : { status: 201, body: { id: 1 } },
    );
    const result = await run(
      projectWith(),
      plan([{ id: 's', action: 'seed', capability: 'items.contains', handle: 'h' }]),
      [containsCap],
      driver,
    );
    expect(result.status).toBe('failed');
    expect(result.steps[0]?.error?.message).toMatch(/不包含/);
  });

  it('显式清理失败阻塞并在结束时重试', async () => {
    const driver = new FakeWriteDriver(memoryHandler({ items: new Map(), deleteStatus: 500 }));
    const result = await run(
      projectWith(),
      plan([
        { id: 'seed', action: 'seed', capability: 'items.create', handle: 'item', input: { name: 'x' } },
        { id: 'cleanup', action: 'cleanup', handle: 'item' },
      ]),
      [createCap],
      driver,
    );
    expect(result.status).toBe('blocked');
    expect(result.steps[1]?.status).toBe('blocked');
    expect(result.steps[1]?.error?.code).toBe('cleanup');
    expect(result.write?.cleanup.residue).toHaveLength(1);
  });

  it('两阶段写带状态轮询：成功与状态接口失败', async () => {
    const twoPhaseStatus = cap({
      ...twoPhaseCap,
      id: 'settings.draft-status',
      apply: {
        mode: 'two_phase',
        confirm: { method: 'POST', path: '/api/drafts/${result.id}/commit' },
        status: {
          path: '/api/drafts/${result.id}',
          json_path: 'state',
          terminal: ['committed', 'failed'],
          success: ['committed'],
          interval_ms: 1,
          timeout_ms: 100,
        },
      },
    });
    const build = (status: number): FakeWriteHandler => {
      let draftName = '';
      const settings = { siteName: '旧站点' };
      return (request) => {
        const url = new URL(request.url, 'http://demo.test');
        if (url.pathname === '/api/drafts') {
          draftName = String((request.body as Record<string, unknown>).siteName ?? '');
          return { status: 201, body: { id: 'd1' } };
        }
        if (url.pathname.endsWith('/commit')) {
          settings.siteName = draftName;
          return { status: 200, body: {} };
        }
        if (url.pathname === '/api/drafts/d1') {
          return { status, body: status === 200 ? { state: 'committed' } : { error: 'boom' } };
        }
        if (url.pathname === '/api/settings') {
          if (request.method === 'POST') {
            const body = (request.body ?? {}) as Record<string, unknown>;
            settings.siteName = String(body.siteName ?? settings.siteName);
          }
          return { status: 200, body: { ...settings } };
        }
        return { status: 404, body: {} };
      };
    };
    const success = await run(
      projectWith(),
      plan([{ id: 's', action: 'save', capability: 'settings.draft-status', handle: 'h', input: { site_name: '新站点' } }]),
      [twoPhaseStatus],
      new FakeWriteDriver(build(200)),
    );
    expect(success.status).toBe('passed');
    expect(success.steps[0]?.readback).toMatchObject({ apply: { mode: 'two_phase', state: 'committed' } });

    const failed = await run(
      projectWith(),
      plan([{ id: 's', action: 'save', capability: 'settings.draft-status', handle: 'h', input: { site_name: '新站点' } }]),
      [twoPhaseStatus],
      new FakeWriteDriver(build(500)),
    );
    expect(failed.status).toBe('failed');
    expect(failed.steps[0]?.error?.code).toBe('APPLY_FAILED');
  });

  it('清理回读不一致记为内部异常，不污染安全拒绝', async () => {
    const items = new Map([[1, { id: 1, name: 'x' }]]);
    const driver = new FakeWriteDriver((request) => {
      if (request.method === 'POST') {
        return { status: 201, body: { id: 1 } };
      }
      if (request.method === 'DELETE') {
        return { status: 204, body: '' };
      }
      return { status: 200, body: items.get(1) ?? { error: 'not_found' } };
    });
    const keepItemCap = cap({
      ...createCap,
      id: 'items.keep',
      cleanup: {
        method: 'DELETE',
        path: '/api/items/${result.id}',
        readback: { path: '/api/items/${result.id}', exists: false },
      },
    });
    const project = projectWith();
    const audit = new AuditLog(project, 'apply-test');
    const result = await run(
      project,
      plan([{ id: 's', action: 'seed', capability: 'items.keep', handle: 'item', input: { name: 'x' } }]),
      [keepItemCap],
      driver,
      { audit },
    );
    expect(result.status).toBe('blocked');
    const cleanupEvent = audit.events.find(
      (event) => event.action === 'cleanup.data.seed' && event.decision === 'deny',
    );
    expect(cleanupEvent?.category).toBe('internal_error');
    expect(audit.events.filter((event) => event.decision === 'deny')).toHaveLength(1);
  });

  it('清理请求抛异常时记录残留', async () => {
    const throwing = new FakeWriteDriver((request) => {
      if (request.method === 'DELETE') {
        throw new Error('网络错误');
      }
      return { status: 201, body: { id: 1 } };
    });
    const project = projectWith();
    const audit = new AuditLog(project, 'apply-test');
    const readbackCap = cap({
      ...createCap,
      id: 'items.create2',
      readback: { path: '/api/items/${result.id}', json_path: 'id', exists: true },
    });
    const result = await run(
      project,
      plan([{ id: 's', action: 'seed', capability: 'items.create2', handle: 'item', input: { name: 'x' } }]),
      [readbackCap],
      throwing,
      { audit },
    );
    expect(result.status).toBe('blocked');
    expect(result.blockers.some((item) => item.code === 'cleanup')).toBe(true);
    expect(result.write?.cleanup.ok).toBe(false);
    expect(result.write?.cleanup.residue[0]?.message).toMatch(/cleanup 失败/);
    const cleanupEvent = audit.events.find(
      (event) => event.action === 'cleanup.data.seed' && event.decision === 'deny',
    );
    expect(cleanupEvent?.category).toBe('internal_error');
  });

  it('预检拒绝保留句柄、写只读能力、不可执行能力与缺失能力', async () => {
    const reserved = await run(
      projectWith(),
      plan([{ id: 's', action: 'seed', capability: 'items.create', handle: 'input', input: { name: 'x' } }]),
      [createCap],
      new FakeWriteDriver(() => ({ status: 200, body: {} })),
    );
    expect(reserved.status).toBe('failed');
    expect(reserved.blockers[0]?.message).toMatch(/保留字/);

    const writeRead = await run(
      projectWith(),
      plan([{ id: 's', action: 'seed', capability: 'items.get', handle: 'h', input: { id: '1' } }]),
      [getCap],
      new FakeWriteDriver(() => ({ status: 200, body: {} })),
    );
    expect(writeRead.status).toBe('failed');
    expect(writeRead.blockers[0]?.message).toMatch(/只读能力/);

    const parsedInvalid = parseCapability({
      id: 'items.invalid',
      title: '无回读',
      effect: 'write',
      operation: 'data.seed',
      scope: 'data',
      request: { method: 'POST', path: '/api/items' },
      reversible: 'none',
    }).capability!;
    const invalid = await run(
      projectWith(),
      plan([{ id: 's', action: 'seed', capability: 'items.invalid', handle: 'h' }]),
      [parsedInvalid],
      new FakeWriteDriver(() => ({ status: 200, body: {} })),
    );
    expect(invalid.status).toBe('blocked');
    expect(invalid.blockers[0]?.code).toBe('capability_invalid');

    const missing = await run(
      projectWith(),
      plan([{ id: 's', action: 'seed' }]),
      [],
      new FakeWriteDriver(() => ({ status: 200, body: {} })),
    );
    expect(missing.status).toBe('failed');
    expect(missing.steps[0]?.error?.message).toMatch(/缺少 capability/);

    const badGoto = await run(
      projectWith(),
      plan([{ id: 'g', action: 'goto' }]),
      [],
      new FakeWriteDriver(() => ({ status: 200, body: {} })),
    );
    expect(badGoto.status).toBe('failed');
    expect(badGoto.steps[0]?.error?.message).toMatch(/缺少 url 或 path/);
  });

  it('失败时截图异常不影响结果', async () => {
    const items = new Map<number, MemoryItem>();
    const driver = new FakeWriteDriver(memoryHandler({ items, readbackName: '实际' }));
    driver.screenshot = async () => {
      throw new Error('截图失败');
    };
    const result = await run(
      projectWith(),
      plan([{ id: 's', action: 'seed', capability: 'items.create', handle: 'item', input: { name: '期望' } }]),
      [createCap],
      driver,
    );
    expect(result.status).toBe('failed');
    expect(result.steps[0]?.evidence).toEqual([]);
    expect(result.write?.cleanup.ok).toBe(true);
  });
});

describe('写能力校验与授权回归', () => {
  it('校验请求声明写方法时能力不可执行，且不会发出请求', async () => {
    const broken: CapabilitySpec = {
      ...createCap,
      id: 'items.broken-read',
      readback: {
        request: { method: 'DELETE', path: '/api/items/${result.id}' },
        json_path: 'name',
        equals: 'x',
      },
    };
    const problems = capabilityProblems(broken);
    expect(problems.join('；')).toMatch(/校验请求.*只读/);

    const driver = new FakeWriteDriver(() => ({ status: 200, body: {} }));
    const result = await run(
      projectWith(),
      plan([{ id: 'seed', action: 'seed', capability: 'items.broken-read', handle: 'x', input: { name: 'a' } }]),
      [broken],
      driver,
    );
    expect(result.status).toBe('blocked');
    expect(result.blockers[0]?.code).toBe('capability_invalid');
    expect(driver.requests).toHaveLength(0);
  });

  it('解析阶段拒绝 expect/before/readback 中的写方法', async () => {
    const { parseWritePlan } = await import('../../src/core/writePlan.js');
    const parsedPlan = parseWritePlan({
      id: 'p',
      title: 't',
      read_only: false,
      steps: [
        {
          id: 'q',
          action: 'query',
          capability: 'items.get',
          expect: { request: { method: 'DELETE', path: '/api/items/1' } },
        },
      ],
    });
    expect(parsedPlan.errors.join('；')).toMatch(/只允许只读方法/);

    const parsedCap = parseCapability({
      id: 'c',
      title: 't',
      effect: 'write',
      operation: 'data.seed',
      scope: 'data',
      request: { method: 'POST', path: '/api/items' },
      readback: { request: { method: 'POST', path: '/api/items/1' } },
      reversible: 'none',
      irreversible: true,
    });
    expect(parsedCap.errors.join('；')).toMatch(/只允许只读方法/);
  });

  it('配置写必须读取同一对象，ui-only 与不一致的 json_path 都判不可执行', () => {
    const uiOnly = parseCapability({
      id: 'cfg.ui',
      title: 'ui 回读',
      effect: 'write',
      kind: 'config',
      operation: 'config.save',
      scope: 'config',
      before: { path: '/api/settings', json_path: 'siteName' },
      request: { method: 'POST', path: '/api/settings', body: {} },
      readback: { ui: { selector: '#state', text_contains: '已保存' } },
      reversible: 'none',
      irreversible: true,
    }).capability!;
    expect(capabilityProblems(uiOnly).join('；')).toMatch(/ui 回读/);

    const differentPath = {
      ...settingsCap,
      readback: { path: '/api/settings/other', json_path: 'siteName', equals: 'x' },
    };
    expect(capabilityProblems(differentPath).join('；')).toMatch(/相同的对象/);

    const differentJsonPath = {
      ...settingsCap,
      readback: { path: '/api/settings', json_path: 'otherName', equals: 'x' },
    };
    expect(capabilityProblems(differentJsonPath).join('；')).toMatch(/json_path 必须与 before/);

    const noValue = {
      ...createCap,
      readback: { path: '/api/items/${result.id}', status: 200 },
    };
    expect(capabilityProblems(noValue).join('；')).toMatch(/值断言/);
  });

  it('readback.same_as: before 复用 before 的读取对象与 json_path', async () => {
    const sameAs = cap({
      id: 'settings.same-as',
      title: '复用 before',
      effect: 'write',
      kind: 'config',
      operation: 'config.save',
      scope: 'config',
      inputs: { site_name: { type: 'string', required: true } },
      before: { path: '/api/settings', json_path: 'siteName' },
      request: { method: 'POST', path: '/api/settings', body: { siteName: '${input.site_name}' } },
      readback: { same_as: 'before', equals: '${input.site_name}' },
      reversible: 'restore',
      restore: {
        method: 'POST',
        path: '/api/settings',
        body: { siteName: '${before.value}' },
        readback: { path: '/api/settings', json_path: 'siteName', equals: '${before.value}' },
      },
    });
    const settings = { siteName: '旧站点' };
    const driver = new FakeWriteDriver(memoryHandler({ items: new Map(), settings }));
    const result = await run(
      projectWith(),
      plan([
        { id: 'save', action: 'save', capability: 'settings.same-as', handle: 'settings', input: { site_name: '新站点' } },
        { id: 'restore', action: 'cleanup', handle: 'settings' },
      ]),
      [sameAs],
      driver,
    );
    expect(result.status).toBe('passed');
    expect(settings.siteName).toBe('旧站点');
  });

  it('可清理/可恢复的写步骤缺少 handle 时在发请求前 blocked', async () => {
    const driver = new FakeWriteDriver(() => ({ status: 200, body: {} }));
    const result = await run(
      projectWith(),
      plan([{ id: 'seed', action: 'seed', capability: 'items.create', input: { name: 'a' } }]),
      [createCap],
      driver,
    );
    expect(result.status).toBe('blocked');
    expect(result.blockers[0]?.code).toBe('handle_required');
    expect(driver.requests).toHaveLength(0);
  });

  it('模板/句柄值改写路径时拒绝执行，目标 pathname 不变', async () => {
    for (const id of ['../../admin/users/1', '%2e%2e%2fadmin', 'a/b']) {
      const driver = new FakeWriteDriver(() => ({ status: 200, body: {} }));
      const result = await run(
        projectWith(),
        plan([{ id: 'q', action: 'query', capability: 'items.get', input: { id } }]),
        [getCap],
        driver,
      );
      expect(result.status).toBe('failed');
      expect(result.steps[0]?.error?.message).toMatch(/路径模板变量/);
      expect(driver.requests).toHaveLength(0);
    }
  });

  it('正常句柄值仍可渲染（不破坏现有链路）', async () => {
    const driver = new FakeWriteDriver(memoryHandler({ items: new Map([[1, { id: 1, name: '甲' }]]) }));
    const result = await run(
      projectWith(),
      plan([{ id: 'q', action: 'query', capability: 'items.get', input: { id: '${run.short}' } }]),
      [getCap],
      driver,
    );
    // run.short 是合法路径段，请求会发出（这里只验证渲染未被误拒）
    expect(driver.requests.length).toBe(1);
    expect(result.steps[0]?.error?.message ?? '').not.toMatch(/路径模板变量/);
  });

  it('不可逆能力默认不可执行，* 不覆盖，逐项列名才可执行', () => {
    const destructive = cap({
      id: 'data.purge',
      title: '清空数据',
      effect: 'destructive',
      operation: 'data.purge',
      scope: 'data',
      request: { method: 'DELETE', path: '/api/items/1' },
      readback: { path: '/api/items/1', status: 404, exists: false },
      reversible: 'none',
      irreversible: true,
    });
    const denied = capabilityExecutability(destructive, policy());
    expect(denied.executable).toBe(false);
    expect(denied.label).toContain('不可逆操作未授权');

    const star = capabilityExecutability(
      destructive,
      policy({ allow_irreversible: true, allowed_ops: ['*'] }),
    );
    expect(star.executable).toBe(false);

    const named = capabilityExecutability(
      destructive,
      policy({ allow_irreversible: true, allowed_ops: ['data.purge'] }),
    );
    expect(named.executable).toBe(true);
    expect(named.label).toContain('不可逆，无清理');
  });

  it('apply 预检按同一口径拒绝未授权的不可逆能力', async () => {
    const destructive = cap({
      id: 'data.purge',
      title: '清空数据',
      effect: 'destructive',
      operation: 'data.purge',
      scope: 'data',
      request: { method: 'DELETE', path: '/api/items/1' },
      readback: { path: '/api/items/1', status: 404, exists: false },
      reversible: 'none',
      irreversible: true,
    });
    const driver = new FakeWriteDriver(() => ({ status: 204, body: '' }));
    const result = await run(
      projectWith({ allow_irreversible: true, allowed_ops: ['*'] }),
      plan([{ id: 'purge', action: 'invoke', capability: 'data.purge' }]),
      [destructive],
      driver,
    );
    expect(result.status).toBe('blocked');
    // 不可逆能力被策略拒绝要落到 irreversible 类，而不是通用能力无效。
    expect(result.blockers[0]).toMatchObject({
      code: 'IRREVERSIBLE_DENIED',
      category: 'irreversible',
      reason_code: 'irreversible_action',
    });
    expect(result.write?.writes).toBe(0);
    expect(driver.requests).toHaveLength(0);
  });

  it('two_phase 的 confirm 计入写次数，超限时在发 confirm 前 blocked', async () => {
    const draftHandler: FakeWriteHandler = (request) => {
      const url = new URL(request.url, 'http://demo.test');
      if (url.pathname === '/api/drafts' && request.method === 'POST') {
        return { status: 201, body: { id: 7 } };
      }
      if (url.pathname === '/api/drafts/7/commit' && request.method === 'POST') {
        return { status: 200, body: { ok: true } };
      }
      return { status: 404, body: {} };
    };
    const driver = new FakeWriteDriver(draftHandler);
    const result = await run(
      projectWith({ max_writes_per_run: 1 }),
      plan([
        {
          id: 'save',
          action: 'save',
          capability: 'settings.draft',
          handle: 'settings',
          input: { site_name: '新站点' },
        },
      ]),
      [twoPhaseCap],
      driver,
    );
    expect(result.status).toBe('blocked');
    expect(result.blockers[0]?.code).toBe('write_scope');
    // 预检按“主写 + confirm”计两次写，超过上限时一个请求都不发。
    expect(driver.requests).toHaveLength(0);
    expect(result.write?.writes).toBe(0);
  });

  it('正常两阶段链路：confirm 进入 actions 与写次数', async () => {
    const settings = { siteName: '旧站点' };
    let pending = '';
    const handler: FakeWriteHandler = (request) => {
      const url = new URL(request.url, 'http://demo.test');
      const body = (request.body ?? {}) as Record<string, unknown>;
      if (url.pathname === '/api/drafts' && request.method === 'POST') {
        pending = String(body.siteName ?? '');
        return { status: 201, body: { id: 7 } };
      }
      if (url.pathname === '/api/drafts/7/commit' && request.method === 'POST') {
        settings.siteName = pending;
        return { status: 200, body: { ok: true } };
      }
      if (url.pathname === '/api/settings') {
        if (request.method === 'GET') {
          return { status: 200, body: { ...settings } };
        }
        settings.siteName = String(body.siteName ?? settings.siteName);
        return { status: 200, body: { ...settings } };
      }
      return { status: 404, body: {} };
    };
    const driver = new FakeWriteDriver(handler);
    const audit = new AuditLog(projectWith(), 'apply-test');
    const project = projectWith();
    const result = await run(
      project,
      plan([
        {
          id: 'save',
          action: 'save',
          capability: 'settings.draft',
          handle: 'settings',
          input: { site_name: '新站点' },
        },
        { id: 'restore', action: 'cleanup', handle: 'settings' },
      ]),
      [twoPhaseCap],
      driver,
      { audit },
    );
    expect(result.status).toBe('passed');
    expect(result.write?.writes).toBe(2);
    expect(result.write?.actions.filter((action) => action.phase === 'confirm')).toHaveLength(1);
    expect(driver.requests.some((item) => item.url.endsWith('/commit'))).toBe(true);
    expect(settings.siteName).toBe('旧站点');
    expect(result.write?.rollback_mode).toBe('auto');
  });

  it('写与清理审计包含回读结果', async () => {
    const items = new Map<number, MemoryItem>();
    const driver = new FakeWriteDriver(memoryHandler({ items }));
    const project = projectWith();
    const audit = new AuditLog(project, 'apply-test');
    const result = await run(
      project,
      plan([
        { id: 'seed', action: 'seed', capability: 'items.create', handle: 'item', input: { name: '记录' } },
        { id: 'cleanup', action: 'cleanup', handle: 'item' },
      ]),
      [createCap],
      driver,
      { audit },
    );
    expect(result.status).toBe('passed');
    const writeReadback = audit.events.find((event) => event.action === 'write.readback');
    expect(writeReadback?.readback?.passed).toBe(true);
    const cleanupEvent = audit.events.find(
      (event) => event.action === 'cleanup.data.seed' && event.decision === 'allow',
    );
    expect(cleanupEvent?.readback?.passed).toBe(true);
  });
});

describe('配置写回读与审计脱敏', () => {
  it('readback 同时声明 same_as 与 ui 时仍以 HTTP 回读判定，服务端未变即失败', async () => {
    const sameAsUi = cap({
      id: 'items.update-ui',
      title: '更新并同时检查页面提示',
      effect: 'write',
      operation: 'data.update',
      scope: 'data',
      inputs: {
        id: { type: 'string', required: true },
        name: { type: 'string', required: true },
      },
      before: { path: '/api/items/${input.id}', json_path: 'name' },
      request: {
        method: 'PUT',
        path: '/api/items/${input.id}',
        body: { name: '${input.name}' },
      },
      readback: {
        same_as: 'before',
        equals: '${input.name}',
        ui: { selector: '#state', text_contains: '已保存' },
      },
      reversible: 'restore',
      restore: {
        method: 'PUT',
        path: '/api/items/${input.id}',
        body: { name: '${before.value}' },
        readback: {
          path: '/api/items/${input.id}',
          json_path: 'name',
          equals: '${before.value}',
        },
      },
    });
    const driver = new FakeWriteDriver(
      () => ({ status: 200, body: { id: 1, name: '旧值' } }),
      { uiQueries: { '#state': { visible: true, text: '已保存', count: 1 } } },
    );
    const result = await run(
      projectWith(),
      plan([{ id: 'save', action: 'save', capability: 'items.update-ui', handle: 'item', input: { id: '1', name: '新值' } }]),
      [sameAsUi],
      driver,
    );
    expect(result.status).toBe('failed');
    expect(result.steps[0]?.error?.code).toBe('READBACK_MISMATCH');
    expect(result.steps[0]?.error?.message).toMatch(/值不一致/);
    const putIndex = driver.requests.findIndex((item) => item.method === 'PUT');
    expect(putIndex).toBeGreaterThanOrEqual(0);
    expect(driver.requests.slice(putIndex + 1).some((item) => item.method === 'GET')).toBe(true);
  });

  it('配置写 readback 声明 ui 时判不可执行，且 apply 预检不发请求', async () => {
    const parsed = parseCapability({
      id: 'settings.ui-same-as',
      title: '配置写同时声明页面可见',
      effect: 'write',
      kind: 'config',
      operation: 'config.save',
      scope: 'config',
      inputs: { site_name: { type: 'string', required: true } },
      before: { path: '/api/settings', json_path: 'siteName' },
      request: { method: 'POST', path: '/api/settings', body: { siteName: '${input.site_name}' } },
      readback: {
        same_as: 'before',
        equals: '${input.site_name}',
        ui: { selector: '#state', text_contains: '已保存' },
      },
      reversible: 'restore',
      restore: {
        method: 'POST',
        path: '/api/settings',
        body: { siteName: '${before.value}' },
        readback: { path: '/api/settings', json_path: 'siteName', equals: '${before.value}' },
      },
    });
    expect(parsed.errors).toEqual([]);
    const capability = parsed.capability!;
    expect(capabilityProblems(capability).join('；')).toMatch(/不能用 ui 回读/);

    const driver = new FakeWriteDriver(() => ({ status: 200, body: { siteName: '旧站点' } }));
    const result = await run(
      projectWith(),
      plan([
        {
          id: 'save',
          action: 'save',
          capability: 'settings.ui-same-as',
          handle: 'settings',
          input: { site_name: '新站点' },
        },
      ]),
      [capability],
      driver,
    );
    expect(result.status).toBe('blocked');
    expect(result.blockers[0]?.code).toBe('capability_invalid');
    expect(driver.requests).toHaveLength(0);
  });

  it('数据写 readback 的 ui.visible/count 不构成值断言，ui.text_contains 仍可用', () => {
    const base = {
      id: 'items.ui-assert',
      title: 'UI 值断言',
      effect: 'write',
      operation: 'data.seed',
      scope: 'data',
      request: { method: 'POST', path: '/api/items', body: {} },
      reversible: 'cleanup',
      cleanup: { method: 'DELETE', path: '/api/items/1' },
    };
    const visibilityOnly = parseCapability({
      ...base,
      readback: { path: '/api/items/1', ui: { selector: '#state', visible: true, count: 1 } },
    }).capability!;
    expect(capabilityProblems(visibilityOnly).join('；')).toMatch(/值断言/);

    const textAssertion = parseCapability({
      ...base,
      readback: { ui: { selector: '#state', text_contains: '已保存' } },
    }).capability!;
    expect(capabilityProblems(textAssertion)).toEqual([]);
  });

  it('审计与结果落盘前按敏感键脱敏，不保留令牌原文', async () => {
    const accessToken = 'secret-access-token-value';
    const otherToken = 'another-secret-value';
    const camelToken = 'camel-access-token-value';
    const refreshToken = 'camel-refresh-token-value';
    const apiKey = 'api-key-value';
    const queryToken = 'url-access-token-value';
    const tokenCap = cap({
      id: 'session.token',
      title: '读取会话令牌',
      effect: 'write',
      operation: 'data.seed',
      scope: 'data',
      request: {
        method: 'POST',
        path: '/api/session',
        query: { accessToken: '${input.queryToken}' },
      },
      inputs: { queryToken: { type: 'string', required: true } },
      readback: { path: '/api/session', json_path: 'data.accessToken', exists: true },
      reversible: 'cleanup',
      cleanup: { method: 'DELETE', path: '/api/session/1' },
    });
    const body = {
      data: {
        access_token: accessToken,
        accessToken: camelToken,
        refreshToken,
        token: otherToken,
        key: apiKey,
        'X-Auth-Token': 'header-token-value',
        ok: true,
      },
    };
    const driver = new FakeWriteDriver(() => ({ status: 200, body }));
    const project = projectWith();
    const { runDir } = createRunDirectory(project, '2026-12', 'apply-test');
    const audit = new AuditLog(project, 'apply-test', runDir);
    const result = await run(
      project,
      plan([
        {
          id: 'seed',
          action: 'seed',
          capability: 'session.token',
          handle: 'session',
          input: { queryToken },
        },
      ]),
      [tokenCap],
      driver,
      { audit },
    );
    expect(result.status).toBe('passed');

    const action = result.write?.actions[0];
    expect(action?.readback.values.value).toBe('***');
    expect(String(action?.readback.values.body_preview)).not.toContain(otherToken);
    expect(JSON.stringify(result)).not.toContain(accessToken);
    expect(JSON.stringify(result)).not.toContain(otherToken);
    expect(JSON.stringify(result)).not.toContain(camelToken);
    expect(JSON.stringify(result)).not.toContain(refreshToken);
    expect(JSON.stringify(result)).not.toContain(apiKey);
    expect(JSON.stringify(result)).not.toContain(queryToken);
    expect(JSON.stringify(audit.events)).not.toContain(accessToken);
    expect(JSON.stringify(audit.events)).not.toContain(camelToken);
    expect(JSON.stringify(audit.events)).not.toContain(queryToken);
    expect(String(action?.readback.values.body_preview)).not.toContain('header-token-value');

    writeRunArtifacts(project, runDir, result);
    const resultFile = fs.readFileSync(path.join(runDir, 'result.json'), 'utf8');
    expect(resultFile).not.toContain(accessToken);
    expect(resultFile).not.toContain(camelToken);
    expect(resultFile).not.toContain(queryToken);
    const auditFile = fs.readFileSync(path.join(runDir, 'audit.jsonl'), 'utf8');
    expect(auditFile).not.toContain(otherToken);
    expect(auditFile).not.toContain(camelToken);
    expect(auditFile).not.toContain(apiKey);
  });

  it('写与清理审计、write.actions 带 destructive 标记', async () => {
    const purgeCap = cap({
      id: 'items.purge',
      title: '清空数据',
      effect: 'destructive',
      operation: 'data.purge',
      scope: 'data',
      request: { method: 'POST', path: '/api/purge' },
      readback: { path: '/api/status', json_path: 'state', equals: 'purged' },
      reversible: 'none',
      irreversible: true,
    });
    const destructiveProject = projectWith({
      allowed_ops: ['data.purge'],
      allow_irreversible: true,
    });
    const destructiveAudit = new AuditLog(destructiveProject, 'apply-test');
    const destructiveDriver = new FakeWriteDriver(() => ({ status: 200, body: { state: 'purged' } }));
    const destructiveRun = await run(
      destructiveProject,
      plan([{ id: 'purge', action: 'invoke', capability: 'items.purge' }]),
      [purgeCap],
      destructiveDriver,
      { audit: destructiveAudit },
    );
    expect(destructiveRun.status).toBe('passed');
    expect(destructiveRun.write?.actions[0]?.destructive).toBe(true);
    expect(
      destructiveAudit.events.find((event) => event.action === 'write.readback')?.destructive,
    ).toBe(true);

    const items = new Map<number, MemoryItem>();
    const normalAudit = new AuditLog(projectWith(), 'apply-test');
    const normalRun = await run(
      projectWith(),
      plan([
        { id: 'seed', action: 'seed', capability: 'items.create', handle: 'item', input: { name: '记录' } },
        { id: 'cleanup', action: 'cleanup', handle: 'item' },
      ]),
      [createCap],
      new FakeWriteDriver(memoryHandler({ items })),
      { audit: normalAudit },
    );
    expect(normalRun.status).toBe('passed');
    expect(normalRun.write?.actions[0]?.destructive).toBe(false);
    expect(
      normalAudit.events.find(
        (event) => event.action === 'cleanup.data.seed' && event.decision === 'allow',
      )?.destructive,
    ).toBe(true);
  });
});

describe('回读校验的运行期保护', () => {
  it('查询断言声明写方法时返回 blocked，不发出该请求', async () => {
    const readCap = cap({
      id: 'items.peek',
      title: '读取',
      effect: 'read',
      operation: 'data.query',
      scope: 'data',
      request: { method: 'GET', path: '/api/items/1' },
      readback: { json_path: 'id', exists: true },
    });
    const driver = new FakeWriteDriver(() => ({ status: 200, body: { id: 1 } }));
    const result = await run(
      projectWith(),
      plan([
        {
          id: 'peek',
          action: 'query',
          capability: 'items.peek',
          expect: { request: { method: 'DELETE', path: '/api/items/1' }, exists: false },
        },
      ]),
      [readCap],
      driver,
    );
    expect(result.status).toBe('blocked');
    expect(result.steps[0]?.error?.code).toBe('check_request_not_readonly');
    expect(driver.requests.every((item) => item.method !== 'DELETE')).toBe(true);
  });

  it('ui 选择器渲染为非字符串时按配置错误失败', async () => {
    const uiCap = cap({
      id: 'items.ui-selector',
      title: '选择器类型错误',
      effect: 'read',
      operation: 'data.query',
      scope: 'data',
      inputs: { sel: { type: 'boolean', required: true } },
      request: { method: 'GET', path: '/api/items/1' },
      readback: { ui: { selector: '${input.sel}', text_contains: 'x' } },
    });
    const result = await run(
      projectWith(),
      plan([
        { id: 'peek', action: 'query', capability: 'items.ui-selector', input: { sel: true } },
      ]),
      [uiCap],
      new FakeWriteDriver(() => ({ status: 200, body: { id: 1 } })),
    );
    expect(result.status).toBe('failed');
    expect(result.steps[0]?.error?.code).toBe('CONFIG');
    expect(result.steps[0]?.error?.message).toMatch(/选择器渲染结果不是字符串/);
  });
});

describe('same_as 缺少 before 的保护', () => {
  it('readback 声明 same_as: before 却没有 before 回读时按配置错误失败', async () => {
    const bad = cap({
      id: 'items.same-as-no-before',
      title: '缺少 before',
      effect: 'write',
      operation: 'data.seed',
      scope: 'data',
      request: { method: 'POST', path: '/api/items' },
      readback: { same_as: 'before', equals: 'x' },
      reversible: 'cleanup',
      cleanup: { method: 'DELETE', path: '/api/items/1' },
    });
    const result = await run(
      projectWith(),
      plan([{ id: 'seed', action: 'seed', capability: 'items.same-as-no-before', handle: 'item' }]),
      [bad],
      new FakeWriteDriver(() => ({ status: 201, body: { id: 1 } })),
    );
    expect(result.status).toBe('failed');
    expect(result.steps[0]?.error?.code).toBe('CONFIG');
    expect(result.steps[0]?.error?.message).toMatch(/same_as: before/);
  });
});

describe('写能力凭据引用模板', () => {
  it('计划输入引用 secret 模板时按配置错误拒绝，避免凭据进入清理上下文', async () => {
    const project = projectWith();
    const secretCap = cap({
      id: 'items.secret-input',
      title: '输入引用秘密',
      effect: 'write',
      operation: 'data.seed',
      scope: 'data',
      inputs: { name: { type: 'string', required: true } },
      request: { method: 'POST', path: '/api/items', body: { name: '${input.name}' } },
      readback: { path: '/api/items/${result.id}', json_path: 'name', equals: '${input.name}' },
      reversible: 'cleanup',
      cleanup: { method: 'DELETE', path: '/api/items/${result.id}', readback: { path: '/api/items/${result.id}', exists: false } },
    });
    const result = await run(
      project,
      plan([{ id: 'seed', action: 'seed', capability: 'items.secret-input', handle: 'item', input: { name: '${secret:env:APPLY_INPUT_TOKEN}' } }]),
      [secretCap],
      new FakeWriteDriver(() => ({ status: 201, body: { id: 1 } })),
    );
    expect(result.status).toBe('failed');
    expect(result.steps[0]?.error?.code).toBe('CONFIG');
    expect(result.steps[0]?.error?.message).toContain('不能引用秘密模板');
  });

  it('请求头中的 secret 引用按进程环境变量与项目目录解析，明文不进入执行结果', async () => {
    const project = projectWith();
    const secretDir = path.join(project.dir, 'secrets');
    fs.mkdirSync(secretDir, { recursive: true });
    fs.writeFileSync(path.join(secretDir, 'apply-token.txt'), 'file-secret-value\n', 'utf8');
    const envKey = 'AITEST_APPLY_TEST_TOKEN';
    const previous = process.env[envKey];
    process.env[envKey] = 'env-secret-value';
    try {
      const secretCap = cap({
        id: 'items.secret',
        title: '带凭据头创建',
        effect: 'write',
        operation: 'data.seed',
        scope: 'data',
        inputs: { name: { type: 'string', required: true } },
        request: {
          method: 'POST',
          path: '/api/items',
          headers: {
            Authorization: 'Token ${secret:env:AITEST_APPLY_TEST_TOKEN}',
            'X-File-Token': '${secret:file:secrets/apply-token.txt}',
          },
          body: { name: '${input.name}' },
        },
        readback: { path: '/api/items/${result.id}', json_path: 'name', equals: '${input.name}' },
        reversible: 'cleanup',
        cleanup: {
          method: 'DELETE',
          path: '/api/items/${result.id}',
          headers: { Authorization: 'Token ${secret:env:AITEST_APPLY_TEST_TOKEN}' },
          readback: { path: '/api/items/${result.id}', exists: false },
        },
      });
      const items = new Map<number, MemoryItem>();
      const driver = new FakeWriteDriver(memoryHandler({ items }));
      const result = await run(
        project,
        plan([{ id: 'seed', action: 'seed', capability: 'items.secret', handle: 'item', input: { name: '新项' } }]),
        [secretCap],
        driver,
      );
      expect(result.status).toBe('passed');
      const post = driver.requests.find((request) => request.method === 'POST');
      expect(post?.headers?.Authorization).toBe('Token env-secret-value');
      expect(post?.headers?.['X-File-Token']).toBe('file-secret-value');
      const serialized = JSON.stringify(result);
      expect(serialized).not.toContain('env-secret-value');
      expect(serialized).not.toContain('file-secret-value');
    } finally {
      if (previous === undefined) {
        delete process.env[envKey];
      } else {
        process.env[envKey] = previous;
      }
    }
  });
});
