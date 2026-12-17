import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
  cacheDirFor,
  ensureHome,
  registryFile,
  resolveHome,
  tempDirFor,
} from '../../src/core/config.js';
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

describe('config', () => {
  it('解析全局数据目录', () => {
    const dir = makeDir();
    expect(resolveHome({ AITEST_HOME: dir })).toBe(path.resolve(dir));
    expect(resolveHome({ AITEST_HOME: '' })).toContain('.aitest');
    expect(resolveHome({})).toContain('.aitest');
  });

  it('创建目录并计算缓存路径', () => {
    const dir = makeDir();
    ensureHome(dir);
    expect(fs.existsSync(path.join(dir, 'cache'))).toBe(true);
    expect(fs.existsSync(path.join(dir, 'tmp'))).toBe(true);
    expect(registryFile(dir)).toBe(path.join(dir, 'registry.json'));
    expect(cacheDirFor(dir, 'demo', 'app')).toBe(path.join(dir, 'cache', 'demo', 'app'));
    expect(tempDirFor(dir, 'label')).toBe(path.join(dir, 'tmp', 'label'));
  });
});