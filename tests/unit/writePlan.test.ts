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
        input: { id: '${item.id}' },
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
});