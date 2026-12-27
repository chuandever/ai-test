import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { isWriteAction, loadWritePlan, parseWritePlan } from '../../src/core/writePlan.js';

function valid(): Record<string, unknown> {
  return {
    id: 'p',
    title: '计划',
    read_only: false,
    environment: 'local',
    scope: 'data',
    approval_ref: 'ref',
    steps: [
      { id: 'seed', action: 'seed', capability: 'items.create', handle: 'item', input: { name: 'n' } },
      {
        id: 'read',
        action: 'query',
        capability: 'items.get',
        input: { id: '${item.result.id}' },
        expect: { json_path: 'name', equals: 'n' },
      },
      { id: 'cleanup', action: 'cleanup', handle: 'item' },
      { id: 'goto', action: 'goto', path: '/app' },
      { id: 'login', action: 'login' },
    ],
  };
}

describe('写计划解析', () => {
  it('解析合法计划与步骤', () => {
    const parsed = parseWritePlan(valid());
    expect(parsed.errors).toEqual([]);
    expect(parsed.plan?.read_only).toBe(false);
    expect(parsed.plan?.steps).toHaveLength(5);
    expect(parsed.plan?.steps[1]?.expect?.json_path).toBe('name');
    expect(isWriteAction('seed')).toBe(true);
    expect(isWriteAction('query')).toBe(false);
    expect(isWriteAction('cleanup')).toBe(false);
  });

  it('拒绝 read_only 非 false 与空计划', () => {
    expect(parseWritePlan([]).errors[0]).toMatch(/YAML 对象/);
    expect(parseWritePlan({ ...valid(), read_only: true }).errors).toContain('写计划必须显式声明 read_only: false');
    expect(parseWritePlan({ ...valid(), steps: [] }).errors).toContain('steps 必须是非空数组');
  });

  it('校验动作、能力、句柄与输入', () => {
    const noCapability = parseWritePlan({
      ...valid(),
      steps: [{ id: 's', action: 'seed' }],
    });
    expect(noCapability.errors).toContain('步骤 s 需要 capability');
    expect(
      parseWritePlan({ ...valid(), steps: [{ id: 's', action: 'cleanup' }] }).errors,
    ).toContain('步骤 s 需要 handle（要清理的句柄）');
    expect(
      parseWritePlan({ ...valid(), steps: [{ id: 's', action: 'goto' }] }).errors,
    ).toContain('步骤 s 需要 url 或 path');
    expect(
      parseWritePlan({ ...valid(), steps: [{ id: 's', action: 'nope' }] }).errors[0],
    ).toMatch(/action 不支持/);
    expect(
      parseWritePlan({ ...valid(), steps: [{ id: 's', action: 'seed', capability: 'c', input: 1 }] }).errors,
    ).toContain('步骤 s 的 input 必须是对象');
    expect(
      parseWritePlan({
        ...valid(),
        steps: [
          { id: 'a', action: 'seed', capability: 'c', handle: 'h' },
          { id: 'b', action: 'seed', capability: 'c', handle: 'h' },
        ],
      }).errors,
    ).toContain('句柄名重复：h');
    expect(
      parseWritePlan({
        ...valid(),
        steps: [
          { id: 'a', action: 'seed', capability: 'c', handle: 'h' },
          { id: 'a', action: 'seed', capability: 'c' },
        ],
      }).errors,
    ).toContain('步骤 id 重复：a');
    expect(
      parseWritePlan({ ...valid(), steps: [{ id: 'c', action: 'cleanup', handle: 'ghost' }] }).errors,
    ).toContain('清理步骤 c 引用了未声明的句柄：ghost');
  });

  it('缺少 id 与 title 时报错', () => {
    expect(parseWritePlan({ ...valid(), id: undefined }).errors).toContain('缺少 id');
    expect(parseWritePlan({ ...valid(), title: undefined }).errors).toContain('缺少 title');
  });

  it('从文件加载并处理坏文件', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aitest-plan-'));
    const file = path.join(dir, 'plan.yaml');
    fs.writeFileSync(file, JSON.stringify(valid()));
    expect(loadWritePlan(file).id).toBe('p');
    expect(() => loadWritePlan(path.join(dir, 'missing.yaml'))).toThrow(/写计划文件不存在/);
    fs.writeFileSync(path.join(dir, 'bad.yaml'), 'a: [');
    expect(() => loadWritePlan(path.join(dir, 'bad.yaml'))).toThrow(/YAML 解析失败/);
    fs.writeFileSync(path.join(dir, 'invalid.yaml'), 'id: x\ntitle: y\nread_only: false\nsteps: []');
    expect(() => loadWritePlan(path.join(dir, 'invalid.yaml'))).toThrow(/写计划校验失败/);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('解析独立清理阶段 cleanup_steps 与 expect_rejection', () => {
    const parsed = parseWritePlan({
      ...valid(),
      steps: [
        {
          id: 'seed',
          action: 'seed',
          capability: 'items.create',
          handle: 'item',
          input: { name: 'n' },
          expect_rejection: { status: [400, 422], body_contains: 'name' },
        },
      ],
      cleanup_steps: [
        { id: 'c1', action: 'cleanup', handle: 'item', capability: 'items.create' },
        {
          id: 'q1',
          action: 'query',
          capability: 'items.get',
          input: { id: '${item.result.id}' },
          expect: { json_path: 'name', equals: 'n' },
        },
      ],
    });
    expect(parsed.errors).toEqual([]);
    expect(parsed.plan?.steps[0]?.expect_rejection).toEqual({
      status: [400, 422],
      body_contains: 'name',
    });
    expect(parsed.plan?.cleanup_steps).toHaveLength(2);
    expect(parsed.plan?.cleanup_steps?.[0]).toMatchObject({
      action: 'cleanup',
      handle: 'item',
      capability: 'items.create',
    });
    expect(parsed.plan?.cleanup_steps?.[1]).toMatchObject({ action: 'query', capability: 'items.get' });
  });

  it('校验 expect_rejection 与 cleanup_steps 的非法声明', () => {
    const base = {
      ...valid(),
      steps: [
        { id: 'seed', action: 'seed', capability: 'items.create', handle: 'item', input: { name: 'n' } },
      ],
    };
    expect(
      parseWritePlan({
        ...base,
        steps: [{ ...base.steps[0], expect_rejection: 'bad' }],
      }).errors,
    ).toContain('步骤 seed 的 expect_rejection 必须是对象');
    expect(
      parseWritePlan({
        ...base,
        steps: [{ ...base.steps[0], expect_rejection: { status: [200] } }],
      }).errors,
    ).toContain('步骤 seed 的 expect_rejection.status 必须是非空数组且每项为 400–499 整数');
    expect(
      parseWritePlan({
        ...base,
        steps: [{ ...base.steps[0], expect_rejection: { status: [400], body_contains: '' } }],
      }).errors,
    ).toContain('步骤 seed 的 expect_rejection.body_contains 必须是非空字符串');
    expect(
      parseWritePlan({
        ...base,
        steps: [{ id: 'q', action: 'query', capability: 'items.get', expect_rejection: { status: [400] } }],
      }).errors,
    ).toContain('步骤 q 不是写步骤，不能声明 expect_rejection');
    expect(
      parseWritePlan({
        ...base,
        cleanup_steps: 'bad',
      }).errors,
    ).toContain('cleanup_steps 必须是数组');
    expect(
      parseWritePlan({
        ...base,
        cleanup_steps: ['bad'],
      }).errors,
    ).toContain('清理步骤 #1 必须是对象');
    expect(
      parseWritePlan({
        ...base,
        cleanup_steps: [{ id: 'c1', action: 'seed', capability: 'items.create' }],
      }).errors[0],
    ).toMatch(/action 只允许/);
    expect(
      parseWritePlan({
        ...base,
        cleanup_steps: [{ id: 'seed', action: 'cleanup', handle: 'item' }],
      }).errors,
    ).toContain('步骤 id 重复：seed');
    expect(
      parseWritePlan({
        ...base,
        cleanup_steps: [{ id: 'c1', action: 'cleanup' }],
      }).errors,
    ).toContain('清理步骤 c1 需要 handle（要清理的句柄）');
    expect(
      parseWritePlan({
        ...base,
        cleanup_steps: [{ id: 'c1', action: 'cleanup', handle: 'ghost' }],
      }).errors,
    ).toContain('清理步骤 c1 引用了未声明的句柄：ghost');
    expect(
      parseWritePlan({
        ...base,
        cleanup_steps: [
          { id: 'c1', action: 'cleanup', handle: 'item' },
          { id: 'c2', action: 'cleanup', handle: 'item' },
        ],
      }).errors,
    ).toContain('清理阶段同一句柄不允许重复 cleanup：item');
    expect(
      parseWritePlan({
        ...base,
        cleanup_steps: [{ id: 'c1', action: 'cleanup', handle: 'item', capability: 'items.get' }],
      }).errors,
    ).toContain('清理步骤 c1 的 capability 与被清理句柄的能力不一致：items.get');
    expect(
      parseWritePlan({
        ...base,
        steps: [
          { ...base.steps[0], capability: 'items.create' },
          { id: 'del', action: 'cleanup', handle: 'item', capability: 'items.other' },
        ],
      }).errors,
    ).toContain('步骤 del 的 capability 与被清理句柄的能力不一致：items.other');
    expect(
      parseWritePlan({
        ...base,
        cleanup_steps: [{ id: 'c1', action: 'cleanup', handle: 'item', expect_rejection: { status: [400] } }],
      }).errors,
    ).toContain('清理步骤 c1 不能声明 expect_rejection');
    expect(
      parseWritePlan({
        ...base,
        cleanup_steps: [{ id: 'q1', action: 'query' }],
      }).errors,
    ).toContain('清理回读步骤 q1 需要 capability');
    expect(
      parseWritePlan({
        ...base,
        cleanup_steps: [{ id: 'q1', action: 'query', capability: 'items.get', handle: 'item' }],
      }).errors,
    ).toContain('清理回读步骤 q1 不得声明 handle');
    expect(
      parseWritePlan({
        ...base,
        cleanup_steps: [{ id: 'q1', action: 'query', capability: 'items.get', input: 1 }],
      }).errors,
    ).toContain('清理步骤 q1 的 input 必须是对象');
  });
});

describe('写计划凭据引用守卫', () => {
  it('拒绝步骤与清理步骤的 input/expect/idempotency_key 使用 ${secret:...}', () => {
    const base = { ...valid(), steps: [] as unknown[] };
    const plan = parseWritePlan({
      ...base,
      steps: [
        {
          id: 'seed',
          action: 'seed',
          capability: 'items.create',
          handle: 'item',
          input: { name: '${secret:env:TOKEN}' },
          expect: { json_path: 'name', equals: '${secret:env:TOKEN}' },
          idempotency_key: '${secret:env:TOKEN}',
        },
        { id: 'cleanup', action: 'cleanup', handle: 'item' },
      ],
      cleanup_steps: [
        {
          id: 'cq',
          action: 'query',
          capability: 'items.get',
          input: { id: '${secret:env:TOKEN}' },
          expect: { json_path: 'name', contains: '${secret:env:TOKEN}' },
          idempotency_key: '${secret:env:TOKEN}',
        },
      ],
    });
    expect(plan.errors).toContain('步骤 seed 的 input 不得包含 ${secret:...} 凭据引用');
    expect(plan.errors).toContain('步骤 seed 的 expect 不得包含 ${secret:...} 凭据引用');
    expect(plan.errors).toContain('步骤 seed 的 idempotency_key 不得包含 ${secret:...} 凭据引用');
    expect(plan.errors).toContain('清理步骤 cq 的 input 不得包含 ${secret:...} 凭据引用');
    expect(plan.errors).toContain('清理步骤 cq 的 expect 不得包含 ${secret:...} 凭据引用');
    expect(plan.errors).toContain('清理步骤 cq 的 idempotency_key 不得包含 ${secret:...} 凭据引用');

    const clean = parseWritePlan(valid());
    expect(clean.errors).toEqual([]);
  });
});
