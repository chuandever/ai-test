import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
  appendJsonLine,
  copyFileEnsured,
  directoryHasContent,
  directoryHash,
  ensureDir,
  escapeRegExp,
  exists,
  fileSize,
  isoMonth,
  isDirectory,
  listDirectories,
  nowIso,
  readJsonFile,
  readJsonFileOptional,
  readJsonLines,
  readTextFile,
  relativePosix,
  removeDirectory,
  safeSegment,
  sha256File,
  sha256Text,
  shortHash,
  slugify,
  timestampId,
  toPosix,
  walkFiles,
  writeJsonFile,
  writeTextFile,
} from '../../src/core/fsx.js';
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

describe('fsx', () => {
  it('读写 JSON 与文本并保留回退值', () => {
    const dir = makeDir();
    const file = path.join(dir, 'nested', 'data.json');
    expect(readJsonFile(file, { ok: true })).toEqual({ ok: true });
    expect(readJsonFileOptional<{ a: number }>(file)).toBeUndefined();
    writeJsonFile(file, { a: 1 });
    expect(readJsonFileOptional<{ a: number }>(file)).toEqual({ a: 1 });
    expect(() => readJsonFile(path.join(dir, 'missing.json'))).toThrow(/文件不存在/);

    const textFile = path.join(dir, 'a.txt');
    writeTextFile(textFile, '你好');
    expect(readTextFile(textFile)).toBe('你好');
    expect(() => readTextFile(path.join(dir, 'missing.txt'))).toThrow(/无法读取/);

    const broken = path.join(dir, 'broken.json');
    fs.writeFileSync(broken, '{');
    expect(() => readJsonFile(broken)).toThrow(/JSON 解析失败/);
  });

  it('追加与读取 JSONL', () => {
    const dir = makeDir();
    const file = path.join(dir, 'events.jsonl');
    appendJsonLine(file, { a: 1 });
    appendJsonLine(file, { a: 2 });
    expect(readJsonLines<{ a: number }>(file)).toEqual([{ a: 1 }, { a: 2 }]);
    expect(readJsonLines(path.join(dir, 'none.jsonl'))).toEqual([]);
  });

  it('计算哈希与时间标识', () => {
    const dir = makeDir();
    const file = path.join(dir, 'x.txt');
    fs.writeFileSync(file, 'abc');
    expect(sha256File(file)).toBe(sha256Text('abc'));
    expect(shortHash('abc', 4)).toHaveLength(4);
    expect(sha256Text('a')).not.toBe(sha256Text('b'));
    expect(nowIso(new Date('2026-01-02T03:04:05.000Z'))).toBe('2026-01-02T03:04:05.000Z');
    expect(timestampId('run', new Date('2026-01-02T03:04:05.678Z'))).toBe(
      'run-20260102-030405678Z',
    );
    const sameSecond = new Date('2026-01-02T03:04:05.100Z');
    expect(timestampId('run', sameSecond)).not.toBe(
      timestampId('run', new Date(sameSecond.getTime() + 1)),
    );
    expect(isoMonth(new Date('2026-01-02T03:04:05.000Z'))).toBe('2026-01');
  });

  it('生成稳定且安全的 slug 与路径片段', () => {
    expect(slugify('Hello World!')).toBe('hello-world');
    expect(slugify('示例页面')).toMatch(/^item-[0-9a-f]{8}$/);
    expect(slugify('', 'page')).toMatch(/^page-[0-9a-f]{8}$/);
    expect(safeSegment('a/b:c d')).toBe('a_b_c_d');
    expect(safeSegment('   ')).toBe('host');
    expect(toPosix('a/b')).toBe('a/b');
    expect(relativePosix('/a', '/a/b/c')).toBe('b/c');
    expect(escapeRegExp('a.b*c')).toBe('a\\.b\\*c');
  });

  it('遍历目录时跳过忽略项与大文件', () => {
    const dir = makeDir();
    ensureDir(path.join(dir, 'src'));
    ensureDir(path.join(dir, 'node_modules'));
    ensureDir(path.join(dir, 'empty'));
    writeTextFile(path.join(dir, 'src', 'a.ts'), 'a');
    writeTextFile(path.join(dir, 'node_modules', 'b.ts'), 'b');
    writeTextFile(path.join(dir, 'image.png'), 'x');
    writeTextFile(path.join(dir, 'big.ts'), 'x'.repeat(2048));
    const files = walkFiles(dir, { maxFileSize: 1024 }).map((item) => item.relative);
    expect(files).toEqual(['src/a.ts']);
    expect(directoryHasContent(path.join(dir, 'src'))).toBe(true);
    expect(directoryHasContent(path.join(dir, 'empty'))).toBe(false);
    expect(directoryHasContent(path.join(dir, 'missing'))).toBe(false);
    expect(isDirectory(path.join(dir, 'src'))).toBe(true);
    expect(isDirectory(path.join(dir, 'src', 'a.ts'))).toBe(false);
    expect(listDirectories(path.join(dir, 'missing'))).toEqual([]);
    expect(listDirectories(dir)).toEqual(['empty', 'node_modules', 'src']);
    expect(fileSize(path.join(dir, 'src', 'a.ts'))).toBe(1);
    expect(directoryHash(path.join(dir, 'src'))).toHaveLength(64);
  });

  it('复制与删除文件', () => {
    const dir = makeDir();
    const source = path.join(dir, 'source.txt');
    writeTextFile(source, 'content');
    const target = path.join(dir, 'nested', 'target.txt');
    copyFileEnsured(source, target);
    expect(readTextFile(target)).toBe('content');
    removeDirectory(path.join(dir, 'nested'));
    expect(exists(target)).toBe(false);
    expect(exists(source)).toBe(true);
  });
});