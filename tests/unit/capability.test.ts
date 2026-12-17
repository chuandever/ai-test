import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  capabilityProblems,
  loadCapabilities,
  parseCapability,
  requireCapability,
} from '../../src/core/capability.js';
import { createTestProject, tempDir } from '../helpers.js';

function baseWrite(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'items.create',
    title: '创建',
    effect: 'write',
    operation: 'data.seed',
    scope: 'data',
    request: { method: 'POST', path: '/api/items' },
    readback: { path: '/api/items/1', json_path: 'name', equals: 'x' },
    reversible: 'cleanup',
    cleanup: { method: 'DELETE', path: '/api/items/1' },
    apply: { mode: 'direct' },
    ...overrides,
  };
}

describe('能力解析与校验', () => {
  it('解析读写能力与默认值', () => {
    const write = parseCapability(baseWrite());
    expect(write.errors).toEqual([]);
    expect(write.capability?.kind).toBe('data');
    expect(write.capability?.irreversible).toBe(false);
    expect(write.capability?.apply.mode).toBe('direct');
    expect(capabilityProblems(write.capability!)).toEqual([]);

    const read = parseCapability({
      id: 'items.get',
      title: '读取',
      effect: 'read',
      operation: 'data.query',
      scope: 'data',
      request: { method: 'GET', path: '/api/items/1' },
      readback: { json_path: 'id', exists: true },
    });
    expect(read.errors).toEqual([]);
    expect(read.capability?.readback?.json_path).toBe('id');
    expect(capabilityProblems(read.capability!)).toEqual([]);
  });

  it('结构校验覆盖必填与类型', () => {
    expect(parseCapability('x').errors[0]).toMatch(/YAML 对象/);
    const empty = parseCapability({});
    expect(empty.errors).toEqual(
      expect.arrayContaining([
        '缺少 id',
        '缺少 title',
        'effect 必须是 read/write/destructive',
        '缺少 operation（与 write_policy.allowed_ops 对应）',
        '缺少 scope（与 write_policy.allowed_scopes 对应）',
        '缺少 request（method 与 path）',
      ]),
    );
    expect(parseCapability({ ...baseWrite(), effect: 'nope' }).errors).toContain(
      'effect 必须是 read/write/destructive',
    );
    expect(parseCapability({ ...baseWrite(), request: { path: '' } }).errors).toContain('request 需要 path');
    expect(parseCapability({ ...baseWrite(), request: { method: 'TRACE', path: '/x' } }).errors).toContain(
      'request 的 method 必须是 GET/POST/PUT/PATCH/DELETE',
    );
    expect(parseCapability({ ...baseWrite(), reversible: 'maybe' }).errors).toContain(
      'reversible 只能是 cleanup/restore/none',
    );
    expect(parseCapability({ ...baseWrite(), apply: { mode: 'other' } }).errors).toContain(
      'apply.mode 必须是 direct/two_phase/async_job/manual/unknown',
    );
    expect(
      parseCapability({ ...baseWrite(), inputs: { name: { type: 'date' } } }).errors,
    ).toContain('inputs.name.type 只能是 string/number/boolean/object/array');
    expect(parseCapability({ ...baseWrite(), inputs: { name: 'string' } }).errors).toContain(
      'inputs.name 必须是对象',
    );
    expect(
      parseCapability({ ...baseWrite(), request: { method: 'POST', path: '/x', headers: { X: 1 } } }).errors,
    ).toContain('request.headers.X 必须是字符串');
  });

  it('apply 模式要求配套声明', () => {
    const asyncJob = parseCapability({ ...baseWrite(), apply: { mode: 'async_job' } });
    expect(asyncJob.errors).toContain('apply 的 async_job 模式需要 status');
    const twoPhase = parseCapability({ ...baseWrite(), apply: { mode: 'two_phase' } });
    expect(twoPhase.errors).toContain('apply 的 two_phase 模式需要 confirm');
  });

  it('写能力必须有回读、清理或恢复', () => {
    const noReadback = parseCapability(baseWrite({ readback: undefined })).capability!;
    expect(capabilityProblems(noReadback)).toContain('写能力必须声明 readback，否则无法确认写入生效');

    const noReversible = parseCapability(baseWrite({ reversible: undefined, cleanup: undefined })).capability!;
    expect(capabilityProblems(noReversible)[0]).toMatch(/必须声明 reversible/);

    const missingCleanup = parseCapability(baseWrite({ cleanup: undefined })).capability!;
    expect(capabilityProblems(missingCleanup)).toContain('reversible: cleanup 需要 cleanup 声明');

    const missingRestore = parseCapability(
      baseWrite({ reversible: 'restore', cleanup: undefined }),
    ).capability!;
    expect(capabilityProblems(missingRestore)).toContain('reversible: restore 需要 restore 声明');
    expect(capabilityProblems(missingRestore)).toContain('reversible: restore 需要 before 回读，用于恢复原值');
  });

  it('配置写必须有 before，回读必须发独立请求', () => {
    const config = parseCapability(baseWrite({ kind: 'config' })).capability!;
    expect(capabilityProblems(config)).toContain('配置写能力必须声明 before 回读，用于对比修改前后');
    const configNoJson = parseCapability(
      baseWrite({ kind: 'config', before: { path: '/api/settings', exists: true } }),
    ).capability!;
    expect(capabilityProblems(configNoJson)).toContain('配置写的 before 必须指定 json_path，用于记录并恢复原值');

    const inlineReadback = parseCapability(
      baseWrite({ readback: { json_path: 'name', equals: 'x' } }),
    ).capability!;
    expect(capabilityProblems(inlineReadback)).toContain(
      '写能力的 readback 必须发出独立读取请求（path/request/ui）',
    );

    const inlineBefore = parseCapability(baseWrite({ before: { json_path: 'name' } })).capability!;
    expect(capabilityProblems(inlineBefore)).toContain('before 必须发出独立读取请求（path/request/ui）');

    const notObject = parseCapability(baseWrite({ readback: 'x' }));
    expect(notObject.errors).toContain('readback 必须是对象');

    const badPost = parseCapability(baseWrite({ postconditions: [{ json_path: 'id' }] })).capability!;
    expect(capabilityProblems(badPost)).toContain(
      'postconditions[0] 必须发出独立读取请求（path/request/ui）',
    );

    const badCleanupReadback = parseCapability(
      baseWrite({ cleanup: { method: 'DELETE', path: '/x', readback: { json_path: 'id' } } }),
    ).capability!;
    expect(capabilityProblems(badCleanupReadback)).toContain(
      'cleanup.readback 必须发出独立读取请求（path/request/ui）',
    );

    const badRestoreReadback = parseCapability(
      baseWrite({
        reversible: 'restore',
        cleanup: undefined,
        before: { path: '/x', json_path: 'id' },
        restore: { method: 'PUT', path: '/x', readback: { json_path: 'id' } },
      }),
    ).capability!;
    expect(capabilityProblems(badRestoreReadback)).toContain(
      'restore.readback 必须发出独立读取请求（path/request/ui）',
    );
  });

  it('不可逆能力默认不可执行，也不能声明清理', () => {
    const destructive = parseCapability(
      baseWrite({ effect: 'destructive', reversible: 'none', cleanup: undefined }),
    ).capability!;
    expect(destructive.irreversible).toBe(true);
    expect(capabilityProblems(destructive)).toEqual([]);
    const inconsistent = parseCapability(baseWrite({ irreversible: true })).capability!;
    expect(capabilityProblems(inconsistent)).toContain('不可逆能力不应声明 cleanup/restore');
  });

  it('解析 UI 回读与 UI 校验错误', () => {
    const ui = parseCapability(
      baseWrite({ readback: { ui: { selector: '#x', text_contains: 'ok', visible: true, count: 2 } } }),
    );
    expect(ui.errors).toEqual([]);
    expect(ui.capability?.readback?.ui).toEqual({
      selector: '#x',
      text_contains: 'ok',
      visible: true,
      count: 2,
    });
    const invalid = parseCapability(baseWrite({ readback: { ui: { text_contains: 'x' } } }));
    expect(invalid.errors).toContain('readback.ui 需要 selector');
  });

  it('从项目目录加载能力并报告坏文件', () => {
    const project = createTestProject();
    const dir = path.join(project.dir, 'capabilities');
    fs.writeFileSync(path.join(dir, 'a.yaml'), 'id: a\ntitle: A\n');
    fs.writeFileSync(path.join(dir, 'b.yaml'), 'not: [valid');
    fs.writeFileSync(path.join(dir, 'c.yaml'), JSON.stringify(baseWrite()));
    fs.writeFileSync(path.join(dir, 'd.yaml'), JSON.stringify(baseWrite()));
    fs.writeFileSync(path.join(dir, 'ignore.txt'), 'x');
    const loaded = loadCapabilities(project);
    expect(loaded.capabilities.has('items.create')).toBe(true);
    expect(loaded.errors).toHaveLength(3);
    expect(loaded.errors.some((item) => item.errors[0]?.includes('YAML 解析失败'))).toBe(true);
    expect(loaded.errors.some((item) => item.errors.some((text) => text.includes('id 重复')))).toBe(true);
    expect(() => requireCapability(loaded, 'missing')).toThrow(/找不到可用的能力/);
  });

  it('能力目录不存在时返回空集合', () => {
    const dir = tempDir('aitest-cap-');
    const project = createTestProject();
    fs.rmSync(path.join(project.dir, 'capabilities'), { recursive: true, force: true });
    const loaded = loadCapabilities(project);
    expect(loaded.capabilities.size).toBe(0);
    expect(loaded.errors).toEqual([]);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});