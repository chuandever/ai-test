import { describe, expect, it } from 'vitest';

import {
  assertPlanAuthorized,
  authorizeWrite,
  checkWriteWindow,
  isOperationAllowed,
  isOperationForbidden,
  opMatches,
  writeReasonCode,
} from '../../src/core/writeAuth.js';
import type { EnvironmentSpec, WritePlan, WritePolicySpec } from '../../src/types.js';

const environment: EnvironmentSpec = {
  id: 'local',
  base_url: 'http://127.0.0.1:4173',
  allowed_hosts: ['127.0.0.1'],
  tls: 'default',
};

function policy(overrides: Partial<WritePolicySpec> = {}): WritePolicySpec {
  return {
    status: 'approved',
    allowed_ops: ['data.seed', 'data.update'],
    allowed_environments: ['local'],
    allowed_scopes: ['data'],
    approval_ref: 'ref-1',
    rollback: 'auto',
    forbidden_ops: [],
    max_writes_per_run: 3,
    allow_irreversible: false,
    ...overrides,
  };
}

function input(overrides: Record<string, unknown> = {}): Parameters<typeof authorizeWrite>[0] {
  return {
    policy: policy(),
    environment,
    capabilityId: 'items.create',
    operation: 'data.seed',
    scope: 'data',
    effect: 'write',
    irreversible: false,
    writesSoFar: 0,
    now: new Date('2026-12-07T10:00:00Z'),
    ...overrides,
  };
}

describe('写授权', () => {
  it('授权通过时返回授权引用与上限', () => {
    const grant = authorizeWrite(input());
    expect(grant).toMatchObject({
      authRef: 'ref-1',
      environment: 'local',
      operation: 'data.seed',
      scope: 'data',
      maxWrites: 3,
      destructive: false,
    });
  });

  it('未批准或缺少授权引用时返回 no_write_auth', () => {
    for (const status of ['denied', 'pending_authorization'] as const) {
      try {
        authorizeWrite(input({ policy: policy({ status }) }));
        throw new Error('应当拒绝');
      } catch (error) {
        expect(writeReasonCode(error)).toBe('no_write_auth');
      }
    }
    expect(writeReasonCode(errors(() => authorizeWrite(input({ policy: policy({ approval_ref: undefined }) }))))).toBe(
      'no_write_auth',
    );
  });

  it('授权引用不一致、回滚缺失、禁止操作都拒绝', () => {
    expect(
      writeReasonCode(errors(() => authorizeWrite(input({ approvalRef: 'other' })))),
    ).toBe('no_write_auth');
    expect(
      writeReasonCode(errors(() => authorizeWrite(input({ policy: policy({ rollback: 'none' }) })))),
    ).toBe('no_write_auth');
    expect(
      writeReasonCode(
        errors(() => authorizeWrite(input({ policy: policy({ forbidden_ops: ['/^data\\./'] }) }))),
      ),
    ).toBe('no_write_auth');
    expect(
      writeReasonCode(
        errors(() => authorizeWrite(input({ policy: policy({ allowed_ops: ['data.other'] }) }))),
      ),
    ).toBe('no_write_auth');
  });

  it('环境与作用域越界返回 write_scope', () => {
    expect(
      writeReasonCode(
        errors(() => authorizeWrite(input({ policy: policy({ allowed_environments: ['prod'] }) }))),
      ),
    ).toBe('write_scope');
    expect(
      writeReasonCode(
        errors(() => authorizeWrite(input({ policy: policy({ allowed_environments: [] }) }))),
      ),
    ).toBe('write_scope');
    expect(
      writeReasonCode(errors(() => authorizeWrite(input({ policy: policy({ allowed_scopes: ['config'] }) })))),
    ).toBe('write_scope');
    expect(
      writeReasonCode(errors(() => authorizeWrite(input({ policy: policy({ allowed_scopes: [] }) })))),
    ).toBe('write_scope');
    expect(
      writeReasonCode(errors(() => authorizeWrite(input({ policy: policy({ max_writes_per_run: 1 }), writesSoFar: 1 })))),
    ).toBe('write_scope');
  });

  it('环境可用 * 或 hostname 匹配', () => {
    expect(authorizeWrite(input({ policy: policy({ allowed_environments: ['*'] }) })).environment).toBe('local');
    expect(
      authorizeWrite(input({ policy: policy({ allowed_environments: ['http://127.0.0.1:4173'] }) }))
        .environment,
    ).toBe('local');
    expect(
      authorizeWrite(input({ policy: policy({ allowed_environments: ['127.0.0.1'] }) })).environment,
    ).toBe('local');
  });

  it('不可逆与破坏性操作默认拒绝，显式授权后才放行', () => {
    expect(
      writeReasonCode(
        errors(() => authorizeWrite(input({ effect: 'destructive', irreversible: true }))),
      ),
    ).toBe('no_write_auth');
    expect(
      writeReasonCode(
        errors(() =>
          authorizeWrite(
            input({ irreversible: true, policy: policy({ allow_irreversible: true, allowed_ops: ['*'] }) }),
          ),
        ),
      ),
    ).toBe('no_write_auth');
    const grant = authorizeWrite(
      input({
        irreversible: true,
        policy: policy({ allow_irreversible: true, allowed_ops: ['data.seed'] }),
      }),
    );
    expect(grant.destructive).toBe(true);
  });

  it('时间窗关闭时拒绝', () => {
    const window = { from: '2026-12-07T09:00:00Z', to: '2026-12-07T11:00:00Z' };
    expect(checkWriteWindow(window, new Date('2026-12-07T10:00:00Z')).open).toBe(true);
    const early = checkWriteWindow(window, new Date('2026-12-07T08:00:00Z'));
    expect(early.open).toBe(false);
    expect(early.reason).toMatch(/早于/);
    const late = checkWriteWindow(window, new Date('2026-12-07T12:00:00Z'));
    expect(late.open).toBe(false);
    expect(late.reason).toMatch(/晚于/);
    expect(checkWriteWindow(undefined, new Date()).open).toBe(true);
    expect(checkWriteWindow({}, new Date()).open).toBe(true);
    expect(checkWriteWindow({ from: 'not-a-date' }, new Date()).reason).toMatch(/无法解析/);
    expect(checkWriteWindow({ to: 'not-a-date' }, new Date()).reason).toMatch(/无法解析/);
    expect(
      writeReasonCode(
        errors(() =>
          authorizeWrite(
            input({
              policy: policy({ window: { from: '2026-12-08T00:00:00Z' } }),
            }),
          ),
        ),
      ),
    ).toBe('no_write_auth');
  });

  it('操作匹配支持精确、通配与正则', () => {
    expect(opMatches('data.seed', 'data.seed')).toBe(true);
    expect(opMatches('data.seed', '*')).toBe(true);
    expect(opMatches('data.seed', '/^data\\./')).toBe(true);
    expect(opMatches('data.seed', '/[/')).toBe(false);
    expect(opMatches('data.seed', '')).toBe(false);
    expect(isOperationAllowed('data.seed', ['*'])).toBe(true);
    expect(isOperationAllowed('data.seed', ['data.update'])).toBe(false);
    expect(isOperationForbidden('data.delete', ['data.delete'])).toBe(true);
  });

  it('计划级环境与作用域预检', () => {
    const plan = (overrides: Partial<WritePlan> = {}): WritePlan => ({
      id: 'p',
      title: 't',
      read_only: false,
      steps: [],
      ...overrides,
    });
    expect(() => assertPlanAuthorized(plan(), policy(), environment)).not.toThrow();
    expect(
      writeReasonCode(
        errors(() => assertPlanAuthorized(plan({ environment: 'prod' }), policy(), environment)),
      ),
    ).toBe('write_scope');
    expect(
      writeReasonCode(
        errors(() => assertPlanAuthorized(plan({ scope: 'config' }), policy(), environment)),
      ),
    ).toBe('write_scope');
  });
});

function errors(fn: () => unknown): unknown {
  try {
    fn();
    return undefined;
  } catch (error) {
    return error;
  }
}