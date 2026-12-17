import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { parseDocument } from '../../src/core/document.js';
import { AitestError } from '../../src/core/errors.js';
import {
  DOCUMENT_ARCHIVE_LIMITS,
  createZip,
  extractZip,
  readZipEntries,
} from '../../src/core/zip.js';
import { cleanup, tempDir } from '../helpers.js';

const dirs: string[] = [];

function workspace(): string {
  const dir = tempDir('aitest-doc-');
  dirs.push(dir);
  return dir;
}

function expectParseBlocked(fn: () => unknown): void {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(AitestError);
    expect((error as AitestError).code).toBe('BLOCKED');
    expect((error as AitestError).details?.reason_code).toBe('document_parse_failed');
    return;
  }
  throw new Error('预期抛出解析阻塞错误');
}

function docx(entries: Array<{ name: string; data: Buffer }>): Buffer {
  return createZip(entries);
}

afterEach(() => {
  while (dirs.length > 0) {
    cleanup(dirs.pop() as string);
  }
});

describe('文档解析错误分支', () => {
  it('文件不存在判 blocked:tool/document_parse_failed', () => {
    expectParseBlocked(() => parseDocument(path.join(workspace(), 'missing.csv')));
  });

  it('文本改名 broken.docx 判 blocked:tool/document_parse_failed', () => {
    const dir = workspace();
    const file = path.join(dir, 'broken.docx');
    fs.writeFileSync(file, '这不是 zip');
    expectParseBlocked(() => parseDocument(file));
  });

  it('docx 缺少 word/document.xml 判解析失败', () => {
    const dir = workspace();
    const file = path.join(dir, 'no-body.docx');
    fs.writeFileSync(file, docx([{ name: 'word/styles.xml', data: Buffer.from('<x/>') }]));
    expectParseBlocked(() => parseDocument(file));
  });

  it('docx 正文结构损坏判解析失败', () => {
    const dir = workspace();
    const file = path.join(dir, 'broken-xml.docx');
    fs.writeFileSync(
      file,
      docx([{ name: 'word/document.xml', data: Buffer.from('<w:document><w:body>') }]),
    );
    expectParseBlocked(() => parseDocument(file));
  });

  it('JSON 解析失败判解析失败', () => {
    const dir = workspace();
    const file = path.join(dir, 'broken.json');
    fs.writeFileSync(file, '{"a":');
    expectParseBlocked(() => parseDocument(file));
  });
});

describe('压缩包解压上限', () => {
  it('条目数超过上限直接拒绝且不落盘', () => {
    const dir = workspace();
    const buffer = createZip(
      Array.from({ length: 1001 }, (_, index) => ({
        name: `f${index}.txt`,
        data: Buffer.from('x'),
      })),
    );
    const file = path.join(dir, 'many.zip');
    fs.writeFileSync(file, buffer);
    expect(() => readZipEntries(file, DOCUMENT_ARCHIVE_LIMITS)).toThrow(/条目数超过上限/);
    const destination = path.join(dir, 'out');
    expect(() => extractZip(buffer, destination, DOCUMENT_ARCHIVE_LIMITS)).toThrow(/条目数超过上限/);
    expect(fs.readdirSync(destination)).toEqual([]);
  });

  it('单条目解压后超过上限直接拒绝', () => {
    const dir = workspace();
    const buffer = createZip([{ name: 'a.txt', data: Buffer.from('x') }]);
    const central = buffer.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    expect(central).toBeGreaterThan(0);
    buffer.writeUInt32LE(40 * 1024 * 1024, central + 24);
    const file = path.join(dir, 'bomb.zip');
    fs.writeFileSync(file, buffer);
    expect(() => readZipEntries(file, DOCUMENT_ARCHIVE_LIMITS)).toThrow(/单条目解压后超过上限/);
    const destination = path.join(dir, 'out');
    expect(() => extractZip(buffer, destination, DOCUMENT_ARCHIVE_LIMITS)).toThrow(/单条目解压后超过上限/);
    expect(fs.readdirSync(destination)).toEqual([]);
  });
});