import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
  assertSecretRef,
  isSecretRef,
  resolveSecretRef,
} from '../../src/core/secrets.js';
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

describe('secrets', () => {
  it('识别并校验引用格式', () => {
    expect(isSecretRef('env:USER')).toBe(true);
    expect(isSecretRef('file:/tmp/a')).toBe(true);
    expect(isSecretRef('plain-password')).toBe(false);
    expect(() => assertSecretRef('plain-password', '口令引用')).toThrow(/必须是凭据引用/);
    expect(() => assertSecretRef('env:USER', '账号引用')).not.toThrow();
  });

  it('从环境变量解析', () => {
    expect(
      resolveSecretRef('env:USER', { env: { USER: 'alice' }, baseDir: process.cwd() }),
    ).toBe('alice');
    expect(() =>
      resolveSecretRef('env:MISSING', { env: {}, baseDir: process.cwd() }),
    ).toThrow(/未设置/);
    try {
      resolveSecretRef('env:AITEST_MISSING_ENV', { env: {}, baseDir: process.cwd() });
    } catch (error) {
      expect((error as { code?: string }).code).toBe('CONFIG_MISSING_INPUT');
    }
    expect(() =>
      resolveSecretRef('env:', { env: {}, baseDir: process.cwd() }),
    ).toThrow(/缺少环境变量名/);
  });

  it('从文件解析纯文本或 JSON 字段', () => {
    const dir = makeDir();
    fs.writeFileSync(path.join(dir, 'secret.txt'), 's3cret\n');
    expect(
      resolveSecretRef('file:secret.txt', { env: {}, baseDir: dir }),
    ).toBe('s3cret');

    fs.writeFileSync(path.join(dir, 'secret.json'), JSON.stringify({ user: 'bob', pass: 'p' }));
    expect(
      resolveSecretRef('file:secret.json#user', { env: {}, baseDir: dir }),
    ).toBe('bob');
    expect(() =>
      resolveSecretRef('file:secret.json#missing', { env: {}, baseDir: dir }),
    ).toThrow(/没有字符串字段/);
    expect(() =>
      resolveSecretRef('file:missing.txt', { env: {}, baseDir: dir }),
    ).toThrow(/不存在/);

    fs.writeFileSync(path.join(dir, 'empty.txt'), '   ');
    expect(() => resolveSecretRef('file:empty.txt', { env: {}, baseDir: dir })).toThrow(/为空/);

    fs.writeFileSync(path.join(dir, 'invalid.json'), '{');
    expect(() =>
      resolveSecretRef('file:invalid.json#a', { env: {}, baseDir: dir }),
    ).toThrow(/不是合法 JSON/);

    expect(() =>
      resolveSecretRef('literal:abc', { env: {}, baseDir: dir }),
    ).toThrow(/不支持的凭据引用格式/);
  });
});