import fs from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';

import { registryFile } from '../../src/core/config.js';
import { RegistryStore } from '../../src/core/registry.js';
import { cleanup, tempDir } from '../helpers.js';

const dirs: string[] = [];
function makeDir(): string {
  const dir = tempDir();
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  while (dirs.length > 0) {
    cleanup(dirs.pop() as string);
  }
});

describe('registry', () => {
  it('注册、切换与查询项目', () => {
    const home = makeDir();
    const store = new RegistryStore(home);
    expect(store.list()).toEqual([]);
    expect(store.getCurrent()).toBeUndefined();

    const first = store.register('a', '/tmp/a');
    expect(first.name).toBe('a');
    expect(store.getCurrent()?.name).toBe('a');
    expect(store.list()).toHaveLength(1);
    expect(store.findByName('a')?.path).toBe('/tmp/a');

    store.register('b', '/tmp/b');
    expect(store.getCurrent()?.name).toBe('b');
    expect(store.setCurrent('a').name).toBe('a');
    expect(store.getCurrent()?.name).toBe('a');
    expect(() => store.setCurrent('missing')).toThrow(/未找到项目/);

    const again = store.register('a', '/tmp/a');
    expect(again.name).toBe('a');
    expect(store.list()).toHaveLength(2);

    expect(() => store.register('a', '/tmp/other')).toThrow(/已被/);

    store.touch('b');
    expect(store.getCurrent()?.name).toBe('b');
    store.touch('missing');
    expect(store.getCurrent()?.name).toBe('b');
  });

  it('按路径注册时复用已有条目', () => {
    const home = makeDir();
    const store = new RegistryStore(home);
    store.register('a', '/tmp/a');
    const reused = store.register('different-name', '/tmp/a');
    expect(reused.name).toBe('a');
    expect(store.list()).toHaveLength(1);
  });

  it('拒绝损坏的注册表', () => {
    const home = makeDir();
    fs.writeFileSync(registryFile(home), JSON.stringify({ version: 1, projects: 'bad' }));
    expect(() => new RegistryStore(home).load()).toThrow(/格式不正确/);
  });
});