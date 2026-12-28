import { describe, expect, it } from 'vitest';

import { runApplyPlan } from '../../src/core/applyRunner.js';
import { AuditLog } from '../../src/core/audit.js';
import { capabilityProblems, parseCapability } from '../../src/core/capability.js';
import { createTestProject, FakeWriteDriver, type FakeWriteHandler } from '../helpers.js';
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
  inputs: {
    name: { type: 'string', required: true },
    tags: { type: 'array' },
  },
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
  readback: { json_path: 'name', exists: true },
});

const listCap = cap({
  id: 'items.list',
  title: '列表',
  effect: 'read',
  operation: 'data.query',
  scope: 'data',
  inputs: { tag: { type: 'string' } },
  request: { method: 'GET', path: '/api/items' },
  readback: { json_path: 'count', exists: true },
});

const noReadbackCap = cap({
  id: 'items.plain',
  title: '无回读',
  effect: 'read',
  operation: 'data.query',
  scope: 'data',
  inputs: {},
  request: { method: 'GET', path: '/api/items/plain' },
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

function policy(overrides: Partial<WritePolicySpec> = {}): WritePolicySpec {
  return {
    status: 'approved',
    allowed_ops: ['data.seed', 'data.update', 'data.query'],
    allowed_environments: ['demo-test'],
    allowed_scopes: ['data'],
    approval_ref: 'ref-1',
    rollback: 'auto',
    forbidden_ops: [],
    max_writes_per_run: 10,
    allow_irreversible: false,
    ...overrides,
  };
}

function projectWith(policyOverrides: Partial<WritePolicySpec> = {}): LoadedProject {
  return createTestProject({
    mutate: (data) => {
      data.write_policy = policy(policyOverrides);
    },
  });
}

function plan(steps: WritePlanStep[], extra: Partial<WritePlan> = {}): WritePlan {
  return { id: 'plan', title: '计划', read_only: false, steps, ...extra };
}

interface Item {
  id: number;
  name: string;
  tags: string[];
}

interface HandlerOptions {
  items?: Map<number, Item>;
  rejectNames?: Set<string>;
  rejectStatus?: number;
  deleteStatus?: number;
  deleteWillKeep?: Set<number>;
  queryCount?: number;
}

function memoryHandler(options: HandlerOptions = {}): { handler: FakeWriteHandler; items: Map<number, Item> } {
  const items = options.items ?? new Map<number, Item>();
  const rejectNames = options.rejectNames ?? new Set(['bad']);
  const deleteWillKeep = options.deleteWillKeep ?? new Set<number>();
  let nextId = 1;
  const handler: FakeWriteHandler = (request) => {
    const url = new URL(request.url, 'http://demo.test');
    const body = (request.body ?? {}) as Record<string, unknown>;
    if (url.pathname === '/api/items' && request.method === 'POST') {
      const name = String(body.name ?? '');
      if (rejectNames.has(name)) {
        return {
          status: options.rejectStatus ?? 400,
          body: { errors: { title: 'is required' } },
        };
      }
      const item: Item = {
        id: nextId,
        name,
        tags: Array.isArray(body.tags) ? (body.tags as string[]) : [],
      };
      nextId += 1;
      items.set(item.id, item);
      return { status: 201, body: item };
    }
    if (url.pathname === '/api/items' && request.method === 'GET') {
      const tag = url.searchParams.get('tag');
      const list = [...items.values()].filter((item) => !tag || item.tags.includes(tag));
      if (options.queryCount !== undefined) {
        return { status: 200, body: { count: options.queryCount } };
      }
      return { status: 200, body: { count: list.length, items: list } };
    }
    const match = /^\/api\/items\/(\d+)$/.exec(url.pathname);
    if (match) {
      const id = Number(match[1]);
      const item = items.get(id);
      if (request.method === 'GET') {
        if (!item) {
          return { status: 404, body: { error: 'not_found' } };
        }
        return { status: 200, body: item };
      }
      if (request.method === 'DELETE') {
        if (options.deleteStatus && options.deleteStatus >= 400) {
          return { status: options.deleteStatus, body: { error: 'delete_failed' } };
        }
        if (deleteWillKeep.has(id)) {
          return { status: 204, body: '' };
        }
        if (!item) {
          return { status: 404, body: { error: 'not_found' } };
        }
        items.delete(id);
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
    return { status: 404, body: { error: 'not_found' } };
  };
  return { handler, items };
}

async function run(
  targetPlan: WritePlan,
  driver: FakeWriteDriver,
  options: {
    project?: LoadedProject;
    capabilities?: CapabilitySpec[];
    audit?: AuditLog;
    shouldCancel?: () => boolean;
    onProgress?: (run: import('../../src/types.js').RunResult, progress: { pendingCleanup: boolean }) => void;
  } = {},
) {
  const project = options.project ?? projectWith();
  const capabilities = options.capabilities ?? [createCap, getCap, listCap, updateCap, noReadbackCap];
  const loaded: CapabilityLoadResult = {
    capabilities: new Map(capabilities.map((item) => [item.id, item])),
    errors: [],
  };
  return runApplyPlan({
    project,
    plan: targetPlan,
    planFile: 'plans/plan.json',
    capabilities: loaded,
    driver,
    audit: options.audit ?? new AuditLog(project, 'apply-test'),
    runId: 'apply-test',
    environment: project.data.environments[0]!,
    startedAt: '2026-12-26T10:00:00.000Z',
    ...(options.shouldCancel ? { shouldCancel: options.shouldCancel } : {}),
    ...(options.onProgress ? { onProgress: options.onProgress } : {}),
  });
}

describe('写计划独立清理阶段', () => {
  it('expect_rejection 预期 4xx 通过：不登记句柄、不产生写动作与清理记录，清理回读按声明执行', async () => {
    const { handler } = memoryHandler();
    const driver = new FakeWriteDriver(handler);
    const project = projectWith();
    const audit = new AuditLog(project, 'apply-test');
    const result = await run(
      plan(
        [
          {
            id: 's1',
            action: 'seed',
            capability: 'items.create',
            handle: 'rejected',
            input: { name: 'bad' },
            expect_rejection: { status: [400, 422], body_contains: 'title' },
          },
        ],
        {
          cleanup_steps: [
            { id: 'c1', action: 'cleanup', handle: 'rejected' },
            {
              id: 'q1',
              action: 'query',
              capability: 'items.get',
              input: { id: '${rejected.result.id}' },
              expect: { json_path: 'name', exists: true },
            },
            {
              id: 'q2',
              action: 'query',
              capability: 'items.list',
              input: { tag: 'e2e' },
              expect: { json_path: 'count', equals: 0 },
            },
          ],
        },
      ),
      driver,
      { project, audit },
    );
    expect(result.status).toBe('passed');
    expect(result.write?.writes).toBe(0);
    expect(result.write?.actions).toEqual([]);
    expect(result.write?.cleanup.records).toEqual([]);
    expect(result.write?.cleanup.residue).toEqual([]);
    expect(result.steps.map((step) => `${step.id}:${step.status}`)).toEqual([
      's1:passed',
      'c1:passed',
      'q1:passed',
      'q2:passed',
    ]);
    expect(result.steps[0]?.readback?.expect_rejection).toMatchObject({ status: 400, matched: true });
    expect(result.steps[1]?.readback).toMatchObject({ skipped: true, reason: 'handle_not_registered' });
    expect(result.steps[2]?.readback).toMatchObject({ skipped: true, reason: 'handle_not_registered' });
    expect(result.write?.post_cleanup_readback).toHaveLength(1);
    expect(result.write?.post_cleanup_readback?.[0]).toMatchObject({
      step_id: 'q2',
      capability: 'items.list',
      result: 'passed',
    });
    expect(driver.requests.map((request) => `${request.method} ${new URL(request.url, 'http://demo.test').pathname}`)).toEqual([
      'POST /api/items',
      'GET /api/items',
    ]);
    const rejectionAudit = audit.events.find((event) => event.action === 'write.expected_rejection');
    expect(rejectionAudit).toMatchObject({ decision: 'allow', status: 400 });
  });

  it('expect_rejection 响应体不匹配时失败，清理阶段仍执行且未登记句柄 skip', async () => {
    const { handler } = memoryHandler({ rejectNames: new Set(['bad']), rejectStatus: 400 });
    const driver = new FakeWriteDriver(handler);
    const result = await run(
      plan(
        [
          {
            id: 's1',
            action: 'seed',
            capability: 'items.create',
            handle: 'rejected',
            input: { name: 'bad' },
            expect_rejection: { status: [400], body_contains: 'missing-marker' },
          },
        ],
        {
          cleanup_steps: [
            { id: 'c1', action: 'cleanup', handle: 'rejected' },
            {
              id: 'q1',
              action: 'query',
              capability: 'items.list',
              input: { tag: 'e2e' },
              expect: { json_path: 'count', equals: 0 },
            },
          ],
        },
      ),
      driver,
    );
    expect(result.status).toBe('failed');
    expect(result.steps[0]?.status).toBe('failed');
    expect(result.steps[0]?.error?.code).toBe('EXPECTED_REJECTION_NOT_MET');
    expect(result.steps[1]?.readback).toMatchObject({ skipped: true });
    expect(result.steps[2]?.status).toBe('passed');
    expect(result.write?.post_cleanup_readback).toHaveLength(1);
    expect(result.write?.actions).toEqual([]);
  });

  it('expect_rejection 意外 2xx：走正常写回读、登记句柄与清理，并把步骤判为失败', async () => {
    const { handler, items } = memoryHandler({ rejectNames: new Set() });
    const driver = new FakeWriteDriver(handler);
    const result = await run(
      plan(
        [
          {
            id: 's1',
            action: 'seed',
            capability: 'items.create',
            handle: 'accepted',
            input: { name: 'accepted', tags: ['e2e'] },
            expect_rejection: { status: [400], body_contains: 'title' },
          },
        ],
        {
          cleanup_steps: [
            { id: 'c1', action: 'cleanup', handle: 'accepted' },
            {
              id: 'q1',
              action: 'query',
              capability: 'items.list',
              input: { tag: 'e2e' },
              expect: { json_path: 'count', equals: 0 },
            },
          ],
        },
      ),
      driver,
    );
    expect(result.status).toBe('failed');
    expect(result.steps[0]?.status).toBe('failed');
    expect(result.steps[0]?.error?.code).toBe('EXPECTED_REJECTION_NOT_MET');
    expect(result.steps[0]?.assertions.length).toBeGreaterThan(0);
    expect(result.steps[0]?.readback?.expect_rejection).toMatchObject({ matched: false, status: 201 });
    expect(result.write?.writes).toBe(1);
    expect(result.write?.actions).toHaveLength(1);
    expect(result.write?.cleanup.records).toHaveLength(1);
    expect(result.write?.cleanup.records[0]).toMatchObject({
      handle: 'accepted',
      kind: 'cleanup',
      ok: true,
      readback: { passed: true },
    });
    expect(result.write?.cleanup.residue).toEqual([]);
    expect(items.size).toBe(0);
    expect(result.steps[2]?.status).toBe('passed');
  });

  it('expect_rejection 遇到 5xx 时按状态不符判失败且不登记句柄', async () => {
    const { handler } = memoryHandler({ rejectNames: new Set(['boom']), rejectStatus: 500 });
    const driver = new FakeWriteDriver(handler);
    const result = await run(
      plan(
        [
          {
            id: 's1',
            action: 'seed',
            capability: 'items.create',
            handle: 'boom',
            input: { name: 'boom' },
            expect_rejection: { status: [400] },
          },
        ],
        { cleanup_steps: [{ id: 'c1', action: 'cleanup', handle: 'boom' }] },
      ),
      driver,
    );
    expect(result.status).toBe('failed');
    expect(result.steps[0]?.error?.code).toBe('EXPECTED_REJECTION_NOT_MET');
    expect(result.steps[1]).toMatchObject({ status: 'passed', readback: { skipped: true } });
    expect(result.write?.post_cleanup_readback).toEqual([]);
  });

  it('expect_rejection 状态命中但 body_contains 未命中：error 与 assertion actual 写明状态符合期望、未包含与响应体预览', async () => {
    const driver = new FakeWriteDriver((request) => {
      if (request.method === 'POST') {
        return { status: 422, body: { errors: {} } };
      }
      return { status: 200, body: { count: 0 } };
    });
    const result = await run(
      plan(
        [
          {
            id: 's1',
            action: 'seed',
            capability: 'items.create',
            handle: 'rejected',
            input: { name: 'bad' },
            expect_rejection: { status: [400, 422], body_contains: 'title' },
          },
        ],
        { cleanup_steps: [{ id: 'c1', action: 'cleanup', handle: 'rejected' }] },
      ),
      driver,
    );
    expect(result.status).toBe('failed');
    const step = result.steps[0]!;
    expect(step.error?.code).toBe('EXPECTED_REJECTION_NOT_MET');
    expect(step.error?.message).toContain(
      'HTTP 状态符合期望（HTTP 422）、响应体未包含 `title`',
    );
    expect(step.error?.message).toContain('{"errors":{}}');
    const assertion = step.assertions[0]!;
    expect(assertion.kind).toBe('expect_rejection');
    expect(assertion.passed).toBe(false);
    expect(assertion.expected).toBe('HTTP 400/422 且响应体包含 title');
    expect(assertion.actual).toContain('HTTP 状态符合期望（HTTP 422）、响应体未包含 `title`');
    expect(assertion.actual).toContain('{"errors":{}}');
    expect(step.readback?.body_preview).toBe('{"errors":{}}');
    expect(step.readback?.expect_rejection).toMatchObject({
      status: 422,
      expected_status: [400, 422],
      body_contains: 'title',
      matched: false,
    });
  });

  it('expect_rejection 状态不在期望集合（4xx/5xx）：error 与 assertion actual 写明状态不符合期望并区分于 body 未命中', async () => {
    const driver = new FakeWriteDriver((request) => {
      if (request.method === 'POST') {
        return { status: 500, body: { error: 'boom' } };
      }
      return { status: 200, body: { count: 0 } };
    });
    const result = await run(
      plan(
        [
          {
            id: 's1',
            action: 'seed',
            capability: 'items.create',
            handle: 'rejected',
            input: { name: 'bad' },
            expect_rejection: { status: [400, 422], body_contains: 'title' },
          },
        ],
        { cleanup_steps: [{ id: 'c1', action: 'cleanup', handle: 'rejected' }] },
      ),
      driver,
    );
    const step = result.steps[0]!;
    expect(step.error?.code).toBe('EXPECTED_REJECTION_NOT_MET');
    expect(step.error?.message).toContain('HTTP 状态不符合期望');
    expect(step.error?.message).not.toContain('HTTP 状态符合期望');
    expect(step.error?.message).toContain('实际 HTTP 500');
    expect(step.assertions[0]?.actual).toContain('HTTP 状态不符合期望');
    expect(step.readback?.expect_rejection).toMatchObject({ status: 500, matched: false });
  });

  it('expect_rejection 意外 2xx 且回读不一致：写明实际状态与 2xx 接受，仍归 EXPECTED_REJECTION_NOT_MET', async () => {
    let created = false;
    const driver = new FakeWriteDriver((request) => {
      if (request.method === 'POST') {
        created = true;
        return { status: 201, body: { id: 1, name: 'accepted' } };
      }
      if (request.method === 'GET') {
        return { status: 200, body: { id: 1, name: created ? 'mismatched' : 'accepted' } };
      }
      return { status: 204, body: '' };
    });
    const result = await run(
      plan(
        [
          {
            id: 's1',
            action: 'seed',
            capability: 'items.create',
            handle: 'accepted',
            input: { name: 'accepted' },
            expect_rejection: { status: [400], body_contains: 'title' },
          },
        ],
        { cleanup_steps: [{ id: 'c1', action: 'cleanup', handle: 'accepted' }] },
      ),
      driver,
    );
    const step = result.steps[0]!;
    expect(step.status).toBe('failed');
    expect(step.error?.code).toBe('EXPECTED_REJECTION_NOT_MET');
    expect(step.error?.message).toContain('HTTP 201');
    expect(step.error?.message).toContain('2xx 接受响应');
    const rejectionAssertion = step.assertions.find(
      (assertion) => assertion.kind === 'expect_rejection',
    );
    expect(rejectionAssertion).toMatchObject({ passed: false });
    expect(rejectionAssertion?.actual).toContain('HTTP 201');
    expect(rejectionAssertion?.actual).toContain('2xx 接受响应');
    expect(step.readback?.expect_rejection).toMatchObject({ status: 201, matched: false });
  });

  it('expect_rejection 意外 2xx 且生效确认失败：保留 expect_rejection 判定并以 EXPECTED_REJECTION_NOT_MET 失败', async () => {
    const twoPhaseCap = cap({
      id: 'items.two_phase',
      title: '两阶段创建',
      effect: 'write',
      operation: 'data.seed',
      scope: 'data',
      inputs: { name: { type: 'string', required: true } },
      request: { method: 'POST', path: '/api/two-phase-items', body: { name: '${input.name}' } },
      apply: {
        mode: 'two_phase',
        confirm: { method: 'POST', path: '/api/two-phase-confirm' },
      },
      readback: { path: '/api/two-phase-items/1', json_path: 'name', equals: '${input.name}' },
      reversible: 'cleanup',
      cleanup: { method: 'DELETE', path: '/api/two-phase-items/1' },
    });
    const driver = new FakeWriteDriver((request) => {
      const url = new URL(request.url, 'http://demo.test');
      if (url.pathname === '/api/two-phase-items' && request.method === 'POST') {
        return { status: 201, body: { id: 1, name: 'accepted' } };
      }
      if (url.pathname === '/api/two-phase-confirm') {
        return { status: 500, body: { error: 'confirm_failed' } };
      }
      return { status: 204, body: '' };
    });
    const result = await run(
      plan(
        [
          {
            id: 's1',
            action: 'seed',
            capability: 'items.two_phase',
            handle: 'accepted',
            input: { name: 'accepted' },
            expect_rejection: { status: [400], body_contains: 'title' },
          },
        ],
        { cleanup_steps: [{ id: 'c1', action: 'cleanup', handle: 'accepted' }] },
      ),
      driver,
      { capabilities: [twoPhaseCap] },
    );
    const step = result.steps[0]!;
    expect(step.status).toBe('failed');
    expect(step.error?.code).toBe('EXPECTED_REJECTION_NOT_MET');
    expect(step.error?.message).toContain('HTTP 201');
    expect(step.assertions[0]).toMatchObject({ kind: 'expect_rejection', passed: false });
    expect(step.readback?.expect_rejection).toMatchObject({ status: 201, matched: false });
  });

  it('主步骤失败后清理阶段按声明顺序完整执行，清理/回读失败不中断后续步骤', async () => {
    const { handler, items } = memoryHandler({ deleteWillKeep: new Set([1]) });
    const driver = new FakeWriteDriver(handler);
    const result = await run(
      plan(
        [
          { id: 's1', action: 'seed', capability: 'items.create', handle: 'item1', input: { name: 'one' } },
          { id: 's2', action: 'seed', capability: 'items.create', handle: 'item2', input: { name: 'two' } },
          {
            id: 's3',
            action: 'query',
            capability: 'items.get',
            input: { id: '${item1.result.id}' },
            expect: { json_path: 'name', equals: 'mismatch' },
          },
        ],
        {
          cleanup_steps: [
            { id: 'c1', action: 'cleanup', handle: 'item1' },
            { id: 'c2', action: 'cleanup', handle: 'item2' },
            {
              id: 'q1',
              action: 'query',
              capability: 'items.list',
              input: { tag: 'e2e' },
              expect: { json_path: 'count', equals: 99 },
            },
          ],
        },
      ),
      driver,
    );
    expect(result.steps.map((step) => `${step.id}:${step.status}`)).toEqual([
      's1:passed',
      's2:passed',
      's3:failed',
      'c1:blocked',
      'c2:passed',
      'q1:failed',
    ]);
    expect(result.status).toBe('blocked');
    expect(result.write?.cleanup.residue).toHaveLength(1);
    expect(result.write?.cleanup.residue[0]?.handle).toBe('item1');
    expect(items.has(2)).toBe(false);
    expect(result.write?.post_cleanup_readback).toHaveLength(1);
    expect(result.write?.post_cleanup_readback?.[0]).toMatchObject({ step_id: 'q1', result: 'failed' });
  });

  it('清理回读失败记入 cleanup.readback 并形成残留阻塞', async () => {
    const { handler } = memoryHandler({ deleteStatus: 500 });
    const driver = new FakeWriteDriver(handler);
    const result = await run(
      plan(
        [
          { id: 's1', action: 'seed', capability: 'items.create', handle: 'item', input: { name: 'keep' } },
        ],
        { cleanup_steps: [{ id: 'c1', action: 'cleanup', handle: 'item' }] },
      ),
      driver,
    );
    expect(result.status).toBe('blocked');
    expect(result.steps[1]?.status).toBe('blocked');
    expect(result.steps[1]?.error).toMatchObject({
      code: 'cleanup',
      category: 'irreversible',
      reason_code: 'blocked_irreversible',
    });
    expect(result.blockers.some((blocker) => blocker.code === 'cleanup')).toBe(true);
    expect(result.write?.cleanup.residue.length).toBeGreaterThan(0);
  });

  it('清理请求成功但回读未通过时保持残留并把回读结果写入 CleanupRecord', async () => {
    const { handler } = memoryHandler({ deleteWillKeep: new Set([1]) });
    const driver = new FakeWriteDriver(handler);
    const result = await run(
      plan(
        [
          { id: 's1', action: 'seed', capability: 'items.create', handle: 'item', input: { name: 'keep' } },
        ],
        { cleanup_steps: [{ id: 'c1', action: 'cleanup', handle: 'item' }] },
      ),
      driver,
    );
    expect(result.status).toBe('blocked');
    const record = result.write?.cleanup.records[0];
    expect(record?.ok).toBe(false);
    expect(record?.readback?.passed).toBe(false);
    expect(result.write?.cleanup.residue).toHaveLength(1);
  });

  it('取消只在主步骤边界生效：主步骤停止、清理阶段完整执行并返回 blocked:tool', async () => {
    let checks = 0;
    const { handler, items } = memoryHandler();
    const driver = new FakeWriteDriver(handler);
    const result = await run(
      plan(
        [
          { id: 's1', action: 'seed', capability: 'items.create', handle: 'item', input: { name: 'one' } },
          {
            id: 's2',
            action: 'query',
            capability: 'items.get',
            input: { id: '${item.result.id}' },
            expect: { json_path: 'name', exists: true },
          },
        ],
        {
          cleanup_steps: [
            { id: 'c1', action: 'cleanup', handle: 'item' },
            {
              id: 'q1',
              action: 'query',
              capability: 'items.list',
              input: { tag: 'e2e' },
              expect: { json_path: 'count', equals: 0 },
            },
          ],
        },
      ),
      driver,
      {
        shouldCancel: () => {
          checks += 1;
          return checks > 1;
        },
      },
    );
    expect(checks).toBe(2);
    expect(result.status).toBe('blocked');
    expect(result.steps.map((step) => `${step.id}:${step.status}`)).toEqual([
      's1:passed',
      'c1:passed',
      'q1:passed',
    ]);
    expect(result.write?.cleanup.residue).toEqual([]);
    expect(items.size).toBe(0);
    expect(result.blockers.some((blocker) => blocker.code === 'blocked:tool' && blocker.category === 'tool')).toBe(
      true,
    );
    expect(
      driver.requests.map(
        (request) => `${request.method} ${new URL(request.url, 'http://demo.test').pathname}`,
      ),
    ).toEqual([
      'POST /api/items',
      'GET /api/items/1',
      'DELETE /api/items/1',
      'GET /api/items/1',
      'GET /api/items',
    ]);
    expect(result.write?.post_cleanup_readback).toHaveLength(1);
  });

  it('未声明 cleanup_steps 的旧计划不写 post_cleanup_readback', async () => {
    const { handler } = memoryHandler();
    const driver = new FakeWriteDriver(handler);
    const result = await run(
      plan([{ id: 's1', action: 'seed', capability: 'items.create', handle: 'item', input: { name: 'one' } }]),
      driver,
    );
    expect(result.status).toBe('passed');
    expect(result.write?.post_cleanup_readback).toBeUndefined();
  });

  it('清理阶段查询在进度快照中可见，并为未登记句柄查询跳过', async () => {
    const { handler } = memoryHandler();
    const driver = new FakeWriteDriver(handler);
    const progress: Array<Record<string, unknown>> = [];
    const result = await run(
      plan(
        [
          {
            id: 's1',
            action: 'seed',
            capability: 'items.create',
            handle: 'rejected',
            input: { name: 'bad' },
            expect_rejection: { status: [400] },
          },
        ],
        {
          cleanup_steps: [
            {
              id: 'q-skip',
              action: 'query',
              capability: 'items.get',
              input: { id: ['${rejected.result.id}'] },
              expect: { json_path: 'name', exists: true },
            },
            {
              id: 'q-run',
              action: 'query',
              capability: 'items.list',
              input: { tag: 'e2e' },
              expect: { json_path: 'count', equals: 0 },
            },
          ],
        },
      ),
      driver,
      {
        onProgress: (snapshot) => {
          if (snapshot.write?.post_cleanup_readback) {
            progress.push({ ...snapshot.write });
          }
        },
      },
    );
    expect(result.steps[1]?.readback).toMatchObject({ skipped: true });
    expect(result.steps[2]?.status).toBe('passed');
    expect(result.write?.post_cleanup_readback).toHaveLength(1);
    expect(progress.some((write) => Array.isArray(write.post_cleanup_readback))).toBe(true);
  });

  it('预检拒绝非法 cleanup_steps 与 expect_rejection 声明', async () => {
    const driver = new FakeWriteDriver(memoryHandler().handler);
    const base = { id: 'plan', title: '计划', read_only: false } as const;
    const cases: Array<{ plan: WritePlan; match: RegExp }> = [
      {
        plan: plan([], {
          ...base,
          steps: [{ id: 's1', action: 'seed', capability: 'items.create', handle: 'h', input: { name: 'x' } }],
          cleanup_steps: [{ id: 'c1', action: 'seed', capability: 'items.create' }],
        }),
        match: /cleanup_steps 只允许 cleanup 或 query/,
      },
      {
        plan: plan([], {
          ...base,
          steps: [{ id: 's1', action: 'seed', capability: 'items.create', handle: 'h', input: { name: 'x' } }],
          cleanup_steps: [{ id: 'c1', action: 'cleanup', handle: 'ghost' }],
        }),
        match: /引用了未声明的句柄：ghost/,
      },
      {
        plan: plan([], {
          ...base,
          steps: [{ id: 's1', action: 'seed', capability: 'items.create', handle: 'h', input: { name: 'x' } }],
          cleanup_steps: [
            { id: 'c1', action: 'cleanup', handle: 'h' },
            { id: 'c2', action: 'cleanup', handle: 'h' },
          ],
        }),
        match: /同一句柄不允许重复 cleanup：h/,
      },
      {
        plan: plan([], {
          ...base,
          steps: [{ id: 's1', action: 'seed', capability: 'items.create', handle: 'h', input: { name: 'x' } }],
          cleanup_steps: [{ id: 'c1', action: 'cleanup', handle: 'h', capability: 'items.get' }],
        }),
        match: /capability 与被清理句柄的能力不一致/,
      },
      {
        plan: plan([], {
          ...base,
          steps: [{ id: 's1', action: 'seed', capability: 'items.create', handle: 'h', input: { name: 'x' } }],
          cleanup_steps: [{ id: 'q1', action: 'query', capability: 'items.update' }],
        }),
        match: /引用了非只读能力：items.update/,
      },
      {
        plan: plan([], {
          ...base,
          steps: [{ id: 's1', action: 'seed', capability: 'items.create', handle: 'h', input: { name: 'x' } }],
          cleanup_steps: [{ id: 'q1', action: 'query', capability: 'items.plain' }],
        }),
        match: /缺少 expect 且能力未声明 readback/,
      },
      {
        plan: plan([], {
          ...base,
          steps: [{ id: 's1', action: 'seed', capability: 'items.create', handle: 'h', input: { name: 'x' } }],
          cleanup_steps: [{ id: 'q1', action: 'query', capability: 'items.get', handle: 'h' }],
        }),
        match: /清理回读步骤 q1 不得声明 handle/,
      },
      {
        plan: plan([], {
          ...base,
          steps: [{ id: 's1', action: 'seed', capability: 'items.create', handle: 'h', input: { name: 'x' } }],
          cleanup_steps: [{ id: 'q1', action: 'query' }],
        }),
        match: /清理回读步骤 q1 需要 capability/,
      },
      {
        plan: plan([], {
          ...base,
          steps: [
            {
              id: 's1',
              action: 'seed',
              capability: 'items.create',
              handle: 'h',
              input: { name: 'x' },
              expect_rejection: { status: [200] },
            },
          ],
          cleanup_steps: [{ id: 'c1', action: 'cleanup', handle: 'h' }],
        }),
        match: /expect_rejection.status 必须是非空数组/,
      },
      {
        plan: plan([], {
          ...base,
          steps: [
            {
              id: 's1',
              action: 'seed',
              capability: 'items.create',
              handle: 'h',
              input: { name: 'x' },
              expect_rejection: { status: [400], body_contains: '' },
            },
          ],
          cleanup_steps: [{ id: 'c1', action: 'cleanup', handle: 'h' }],
        }),
        match: /expect_rejection.body_contains 必须是非空字符串/,
      },
      {
        plan: plan([], {
          ...base,
          steps: [
            { id: 's1', action: 'seed', capability: 'items.create', handle: 'h', input: { name: 'x' } },
            { id: 's1', action: 'seed', capability: 'items.create', handle: 'h2', input: { name: 'y' } },
          ],
        }),
        match: /步骤 id 重复：s1/,
      },
      {
        plan: plan([], {
          ...base,
          steps: [{ id: 's1', action: 'seed', capability: 'items.create', handle: 'h', input: { name: 'x' } }],
          cleanup_steps: [{ id: 's1', action: 'cleanup', handle: 'h' }],
        }),
        match: /步骤 id 重复：s1/,
      },
      {
        plan: plan([], {
          ...base,
          steps: [{ id: 's1', action: 'seed', capability: 'items.create', handle: 'h', input: { name: 'x' } }],
          cleanup_steps: [
            { id: 'c1', action: 'cleanup', handle: 'h', expect_rejection: { status: [400] } },
          ],
        }),
        match: /清理步骤 c1 不能声明 expect_rejection/,
      },
    ];
    for (const item of cases) {
      const result = await run(item.plan, driver);
      expect(result.status, JSON.stringify(result.blockers)).toBe('failed');
      expect(result.blockers[0]?.message ?? '').toMatch(item.match);
    }
  });

  it('restore 能力 + expect_rejection 意外 2xx：先采集原值，清理恢复原值且无残留', async () => {
    const { handler, items } = memoryHandler();
    const driver = new FakeWriteDriver(handler);
    const result = await run(
      plan(
        [
          { id: 's1', action: 'seed', capability: 'items.create', handle: 'item', input: { name: 'orig' } },
          {
            id: 's2',
            action: 'seed',
            capability: 'items.update',
            handle: 'item_edit',
            input: { id: '${item.result.id}', name: 'hacked' },
            expect_rejection: { status: [403], body_contains: 'forbidden' },
          },
        ],
        {
          cleanup_steps: [
            { id: 'c1', action: 'cleanup', handle: 'item_edit' },
            {
              id: 'q1',
              action: 'query',
              capability: 'items.get',
              input: { id: '${item.result.id}' },
              expect: { json_path: 'name', equals: 'orig' },
            },
            { id: 'c2', action: 'cleanup', handle: 'item' },
          ],
        },
      ),
      driver,
    );
    expect(result.status).toBe('failed');
    expect(result.steps.map((step) => `${step.id}:${step.status}`)).toEqual([
      's1:passed',
      's2:failed',
      'c1:passed',
      'q1:passed',
      'c2:passed',
    ]);
    expect(result.steps[1]?.error?.code).toBe('EXPECTED_REJECTION_NOT_MET');
    expect(result.write?.actions[1]?.cleanup_context?.before?.value).toBe('orig');
    expect(result.write?.cleanup.records[0]).toMatchObject({
      handle: 'item_edit',
      kind: 'restore',
      ok: true,
      readback: { passed: true },
    });
    expect(result.write?.cleanup.residue).toEqual([]);
    expect(items.size).toBe(0);
    expect(result.write?.post_cleanup_readback).toHaveLength(1);
    expect(JSON.stringify(result.write?.post_cleanup_readback?.[0]?.readback)).toContain('orig');
  });

  it('清理阶段显式清理失败后 teardownAll 不重复清理同一句柄', async () => {
    const items = new Map<number, Item>();
    let deletes = 0;
    const driver = new FakeWriteDriver((request) => {
      if (request.method === 'POST') {
        const item = { id: 1, name: 'one', tags: [] };
        items.set(1, item);
        return { status: 201, body: item };
      }
      if (request.method === 'GET') {
        return { status: 200, body: { count: items.size } };
      }
      if (request.method === 'DELETE') {
        deletes += 1;
        if (deletes === 1) {
          return { status: 500, body: { error: 'transient' } };
        }
        items.delete(1);
        return { status: 204, body: '' };
      }
      return { status: 404, body: {} };
    });
    const result = await run(
      plan(
        [{ id: 's1', action: 'seed', capability: 'items.create', handle: 'item', input: { name: 'one' } }],
        { cleanup_steps: [{ id: 'c1', action: 'cleanup', handle: 'item' }] },
      ),
      driver,
    );
    expect(deletes).toBe(1);
    expect(result.status).toBe('blocked');
    expect(result.steps[1]?.status).toBe('blocked');
    expect(result.write?.cleanup.records).toHaveLength(1);
    expect(result.write?.cleanup.residue).toHaveLength(1);
    expect(items.has(1)).toBe(true);
    expect(result.blockers.some((blocker) => blocker.code === 'cleanup')).toBe(true);
  });

  it('expect_rejection 的 body_contains 对 UTF-8 原始响应体做大小写敏感子串匹配', async () => {
    const jsonCased = new FakeWriteDriver((request) => {
      if (request.method === 'POST') {
        return { status: 400, body: { Title: 'is required' } };
      }
      return { status: 200, body: { count: 0 } };
    });
    const mismatch = await run(
      plan(
        [
          {
            id: 's1',
            action: 'seed',
            capability: 'items.create',
            handle: 'rejected',
            input: { name: 'bad' },
            expect_rejection: { status: [400], body_contains: 'title' },
          },
        ],
        { cleanup_steps: [{ id: 'c1', action: 'cleanup', handle: 'rejected' }] },
      ),
      jsonCased,
    );
    expect(mismatch.status).toBe('failed');
    expect(mismatch.steps[0]?.error?.code).toBe('EXPECTED_REJECTION_NOT_MET');

    const rawText = new FakeWriteDriver((request) => {
      if (request.method === 'POST') {
        return { status: 400, body: 'TITLE is required' };
      }
      return { status: 200, body: { count: 0 } };
    });
    const rawMismatch = await run(
      plan(
        [
          {
            id: 's1',
            action: 'seed',
            capability: 'items.create',
            handle: 'rejected',
            input: { name: 'bad' },
            expect_rejection: { status: [400], body_contains: 'title' },
          },
        ],
        { cleanup_steps: [{ id: 'c1', action: 'cleanup', handle: 'rejected' }] },
      ),
      rawText,
    );
    expect(rawMismatch.status).toBe('failed');
    expect(rawMismatch.steps[0]?.error?.code).toBe('EXPECTED_REJECTION_NOT_MET');

    const rawMatched = await run(
      plan(
        [
          {
            id: 's1',
            action: 'seed',
            capability: 'items.create',
            handle: 'rejected',
            input: { name: 'bad' },
            expect_rejection: { status: [400], body_contains: 'TITLE is required' },
          },
        ],
        { cleanup_steps: [{ id: 'c1', action: 'cleanup', handle: 'rejected' }] },
      ),
      rawText,
    );
    expect(rawMatched.status).toBe('passed');
  });

  it('主步骤通过且清理全部成功但清理回读断言失败：产品 fail 且无残留', async () => {
    const { handler, items } = memoryHandler();
    const driver = new FakeWriteDriver(handler);
    const result = await run(
      plan(
        [{ id: 's1', action: 'seed', capability: 'items.create', handle: 'item', input: { name: 'one' } }],
        {
          cleanup_steps: [
            { id: 'c1', action: 'cleanup', handle: 'item' },
            {
              id: 'q1',
              action: 'query',
              capability: 'items.list',
              input: { tag: 'e2e' },
              expect: { json_path: 'count', equals: 99 },
            },
          ],
        },
      ),
      driver,
    );
    expect(result.status).toBe('failed');
    expect(result.steps.map((step) => `${step.id}:${step.status}`)).toEqual([
      's1:passed',
      'c1:passed',
      'q1:failed',
    ]);
    expect(result.write?.cleanup.records[0]?.ok).toBe(true);
    expect(result.write?.cleanup.residue).toEqual([]);
    expect(items.size).toBe(0);
    expect(result.write?.post_cleanup_readback).toHaveLength(1);
    expect(result.write?.post_cleanup_readback?.[0]).toMatchObject({ step_id: 'q1', result: 'failed' });
    expect(result.blockers).toEqual([]);
  });
});
