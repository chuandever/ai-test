import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
  createZip,
  createZipFromDirectory,
  crc32,
  extractZip,
  extractZipFile,
  readZipEntries,
} from '../../src/core/zip.js';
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

describe('zip', () => {
  it('计算 CRC32', () => {
    expect(crc32(Buffer.from('abc'))).toBe(0x352441c2);
  });

  it('创建并解压包含中文与子目录的 zip', () => {
    const dir = makeDir();
    const buffer = createZip([
      { name: 'a.txt', data: 'hello' },
      { name: 'nested/中文.txt', data: '内容' },
      { name: 'empty/', data: '' },
      { name: 'a.txt', data: 'duplicate ignored' },
    ]);
    const extracted = extractZip(buffer, path.join(dir, 'out'));
    expect(extracted).toContain('a.txt');
    expect(extracted).toContain('nested/中文.txt');
    expect(fs.readFileSync(path.join(dir, 'out', 'a.txt'), 'utf8')).toBe('hello');
    expect(fs.readFileSync(path.join(dir, 'out', 'nested', '中文.txt'), 'utf8')).toBe('内容');
    expect(fs.existsSync(path.join(dir, 'out', 'empty'))).toBe(true);
  });

  it('从目录创建 zip 并读取条目', () => {
    const dir = makeDir();
    fs.writeFileSync(path.join(dir, 'a.ts'), 'export const a = 1;');
    fs.mkdirSync(path.join(dir, 'src'));
    fs.writeFileSync(path.join(dir, 'src', 'b.ts'), 'export const b = 2;');
    const buffer = createZipFromDirectory(dir, ['a.ts', path.join('src', 'b.ts')], {
      prefix: 'pkg/',
    });
    const zipFile = path.join(dir, 'out.zip');
    fs.writeFileSync(zipFile, buffer);
    const entries = readZipEntries(zipFile);
    expect(entries.map((entry) => entry.name).sort()).toEqual(['pkg/a.ts', 'pkg/src/b.ts']);
    const extracted = extractZipFile(zipFile, path.join(dir, 'x'));
    expect(extracted).toContain('pkg/src/b.ts');
  });

  it('创建时拒绝路径穿越条目', () => {
    expect(() => createZip([{ name: '../evil.txt', data: 'x' }])).toThrow(/非法路径/);
  });

  it('解压时拒绝被篡改的路径穿越条目', () => {
    const dir = makeDir();
    const buffer = createZip([{ name: 'aa/b.txt', data: 'x' }]);
    const copy = Buffer.from(buffer);
    const malicious = Buffer.from('../x.txt');
    malicious.copy(copy, 30);
    const centralSignature = Buffer.from([0x50, 0x4b, 0x01, 0x02]);
    const centralOffset = copy.indexOf(centralSignature);
    malicious.copy(copy, centralOffset + 46);
    expect(() => extractZip(copy, dir)).toThrow(/越界|不安全/);
  });

  it('拒绝非法 zip', () => {
    expect(() => extractZip(Buffer.from('not a zip'), makeDir())).toThrow(/有效/);
  });

  it('拒绝不支持的压缩方式', () => {
    const dir = makeDir();
    const buffer = createZip([{ name: 'a.txt', data: 'hello' }]);
    const copy = Buffer.from(buffer);
    const centralOffset = copy.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    copy.writeUInt16LE(99, centralOffset + 10);
    expect(() => extractZip(copy, dir)).toThrow(/不支持的 zip 压缩方式/);
  });
});