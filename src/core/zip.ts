import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

import { configError } from './errors.js';
import { ensureDir } from './fsx.js';

const LOCAL_SIGNATURE = 0x04034b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const END_SIGNATURE = 0x06054b50;
const UTF8_FLAG = 0x0800;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[index] = value >>> 0;
  }
  return table;
})();

export function crc32(data: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc = CRC_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function dosDateTime(date: Date): { time: number; date: number } {
  const year = Math.max(1980, date.getUTCFullYear());
  return {
    time:
      ((date.getUTCHours() & 0x1f) << 11) |
      ((date.getUTCMinutes() & 0x3f) << 5) |
      (Math.floor(date.getUTCSeconds() / 2) & 0x1f),
    date:
      (((year - 1980) & 0x7f) << 9) |
      (((date.getUTCMonth() + 1) & 0x0f) << 5) |
      (date.getUTCDate() & 0x1f),
  };
}

export const DEFAULT_ZIP_DATE = new Date(Date.UTC(2020, 0, 1, 0, 0, 0));

export function resolveZipDate(env: NodeJS.ProcessEnv = process.env): Date {
  const raw = env.SOURCE_DATE_EPOCH?.trim();
  if (raw && /^\d+$/.test(raw)) {
    const seconds = Number(raw);
    if (Number.isSafeInteger(seconds) && seconds >= 0) {
      return new Date(seconds * 1000);
    }
  }
  return DEFAULT_ZIP_DATE;
}

export interface ZipEntryInput {
  name: string;
  data: Buffer | string;
}

function normalizeZipName(name: string): string {
  const posix = name.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
  if (posix.split('/').includes('..')) {
    throw configError(`压缩包条目包含非法路径：${name}`);
  }
  return posix;
}

export function createZip(entries: ZipEntryInput[], options: { date?: Date } = {}): Buffer {
  const stamp = dosDateTime(options.date ?? resolveZipDate());
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;
  const seen = new Set<string>();

  for (const entry of entries) {
    const name = normalizeZipName(entry.name);
    if (!name || seen.has(name)) {
      continue;
    }
    seen.add(name);
    const isDirectory = name.endsWith('/');
    const unixMode = isDirectory ? 0o040755 : name.endsWith('.sh') ? 0o100755 : 0o100644;
    const raw = isDirectory
      ? Buffer.alloc(0)
      : Buffer.isBuffer(entry.data)
        ? entry.data
        : Buffer.from(entry.data, 'utf8');
    const compressed = isDirectory ? raw : zlib.deflateRawSync(raw, { level: 9 });
    const method = isDirectory ? 0 : 8;
    const crc = crc32(raw);
    const nameBuffer = Buffer.from(name, 'utf8');

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(LOCAL_SIGNATURE, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(UTF8_FLAG, 6);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(stamp.time, 10);
    localHeader.writeUInt16LE(stamp.date, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(raw.length, 22);
    localHeader.writeUInt16LE(nameBuffer.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuffer, compressed);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(CENTRAL_SIGNATURE, 0);
    centralHeader.writeUInt16LE(0x031e, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(UTF8_FLAG, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(stamp.time, 12);
    centralHeader.writeUInt16LE(stamp.date, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(raw.length, 24);
    centralHeader.writeUInt16LE(nameBuffer.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(((unixMode << 16) | (isDirectory ? 0x10 : 0)) >>> 0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuffer);
    offset += localHeader.length + nameBuffer.length + compressed.length;
    if (offset > 0xffffffff) {
      throw configError('压缩包超过 4GB，暂不支持 ZIP64');
    }
  }

  const centralDirectory = Buffer.concat(centralParts);
  const endRecord = Buffer.alloc(22);
  endRecord.writeUInt32LE(END_SIGNATURE, 0);
  endRecord.writeUInt16LE(0, 4);
  endRecord.writeUInt16LE(0, 6);
  endRecord.writeUInt16LE(seen.size, 8);
  endRecord.writeUInt16LE(seen.size, 10);
  endRecord.writeUInt32LE(centralDirectory.length, 12);
  endRecord.writeUInt32LE(offset, 16);
  endRecord.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDirectory, endRecord]);
}

export function createZipFromDirectory(
  root: string,
  files: string[],
  options: { prefix?: string; date?: Date } = {},
): Buffer {
  const entries: ZipEntryInput[] = [];
  for (const relative of files) {
    const absolute = path.join(root, relative);
    entries.push({
      name: `${options.prefix ?? ''}${relative.split(path.sep).join('/')}`,
      data: fs.readFileSync(absolute),
    });
  }
  return createZip(entries, options);
}

interface CentralEntry {
  name: string;
  method: number;
  crc: number;
  compressedSize: number;
  uncompressedSize: number;
  localOffset: number;
}

function findEndRecord(buffer: Buffer): number {
  const minimum = Math.max(0, buffer.length - 0xffff - 22);
  for (let offset = buffer.length - 22; offset >= minimum; offset -= 1) {
    if (buffer.readUInt32LE(offset) === END_SIGNATURE) {
      return offset;
    }
  }
  throw configError('不是有效的 zip 文件（缺少中央目录结束标记）');
}

export interface ArchiveLimits {
  maxEntries: number;
  maxEntryUncompressedBytes: number;
  maxTotalUncompressedBytes: number;
}

/** 文档类压缩包的解压上限：先按中央目录声明的解压后大小累计，超限直接拒绝。 */
export const DOCUMENT_ARCHIVE_LIMITS: ArchiveLimits = {
  maxEntries: 1000,
  maxEntryUncompressedBytes: 32 * 1024 * 1024,
  maxTotalUncompressedBytes: 64 * 1024 * 1024,
};

function assertArchiveLimits(entries: CentralEntry[], limits: ArchiveLimits): void {
  if (entries.length > limits.maxEntries) {
    throw configError(
      `压缩包条目数超过上限：${entries.length} > ${limits.maxEntries}`,
    );
  }
  let total = 0;
  for (const entry of entries) {
    if (entry.uncompressedSize > limits.maxEntryUncompressedBytes) {
      throw configError(
        `压缩包单条目解压后超过上限：${entry.name}（${entry.uncompressedSize} 字节 > ${limits.maxEntryUncompressedBytes} 字节）`,
      );
    }
    total += entry.uncompressedSize;
  }
  if (total > limits.maxTotalUncompressedBytes) {
    throw configError(
      `压缩包解压总量超过上限：${total} 字节 > ${limits.maxTotalUncompressedBytes} 字节`,
    );
  }
}

function readCentralEntries(buffer: Buffer, limits?: ArchiveLimits): CentralEntry[] {
  const endOffset = findEndRecord(buffer);
  const entryCount = buffer.readUInt16LE(endOffset + 10);
  const centralOffset = buffer.readUInt32LE(endOffset + 16);
  const entries: CentralEntry[] = [];
  let cursor = centralOffset;
  for (let index = 0; index < entryCount; index += 1) {
    if (buffer.readUInt32LE(cursor) !== CENTRAL_SIGNATURE) {
      throw configError('zip 中央目录损坏');
    }
    const nameLength = buffer.readUInt16LE(cursor + 28);
    const extraLength = buffer.readUInt16LE(cursor + 30);
    const commentLength = buffer.readUInt16LE(cursor + 32);
    const name = buffer.subarray(cursor + 46, cursor + 46 + nameLength).toString('utf8');
    entries.push({
      name,
      method: buffer.readUInt16LE(cursor + 10),
      crc: buffer.readUInt32LE(cursor + 16),
      compressedSize: buffer.readUInt32LE(cursor + 20),
      uncompressedSize: buffer.readUInt32LE(cursor + 24),
      localOffset: buffer.readUInt32LE(cursor + 42),
    });
    cursor += 46 + nameLength + extraLength + commentLength;
  }
  if (limits) {
    assertArchiveLimits(entries, limits);
  }
  return entries;
}

function safeDestination(destination: string, entryName: string): string {
  const normalized = entryName.replace(/\\/g, '/');
  if (normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized) || normalized.split('/').includes('..')) {
    throw configError(`压缩包条目路径不安全：${entryName}`);
  }
  const target = path.resolve(destination, normalized);
  const parent = path.resolve(destination);
  if (target !== parent && !target.startsWith(`${parent}${path.sep}`)) {
    throw configError(`压缩包条目越界：${entryName}`);
  }
  return target;
}

export function extractZip(
  buffer: Buffer,
  destination: string,
  limits?: ArchiveLimits,
): string[] {
  ensureDir(destination);
  const entries = readCentralEntries(buffer, limits);
  const extracted: string[] = [];
  for (const entry of entries) {
    const target = safeDestination(destination, entry.name);
    if (entry.name.endsWith('/')) {
      ensureDir(target);
      continue;
    }
    const local = entry.localOffset;
    if (buffer.readUInt32LE(local) !== LOCAL_SIGNATURE) {
      throw configError(`zip 条目头损坏：${entry.name}`);
    }
    const nameLength = buffer.readUInt16LE(local + 26);
    const extraLength = buffer.readUInt16LE(local + 28);
    const dataStart = local + 30 + nameLength + extraLength;
    const compressed = buffer.subarray(dataStart, dataStart + entry.compressedSize);
    let raw: Buffer;
    if (entry.method === 0) {
      raw = Buffer.from(compressed);
    } else if (entry.method === 8) {
      raw = zlib.inflateRawSync(compressed);
    } else {
      throw configError(`不支持的 zip 压缩方式 ${entry.method}：${entry.name}`);
    }
    if (raw.length !== entry.uncompressedSize || crc32(raw) !== entry.crc) {
      throw configError(`zip 条目校验失败：${entry.name}`);
    }
    ensureDir(path.dirname(target));
    fs.writeFileSync(target, raw);
    extracted.push(entry.name);
  }
  return extracted;
}

export function extractZipFile(
  file: string,
  destination: string,
  limits?: ArchiveLimits,
): string[] {
  return extractZip(fs.readFileSync(file), destination, limits);
}

export function readZipEntries(
  file: string,
  limits?: ArchiveLimits,
): Array<{ name: string; size: number }> {
  return readCentralEntries(fs.readFileSync(file), limits).map((entry) => ({
    name: entry.name,
    size: entry.uncompressedSize,
  }));
}