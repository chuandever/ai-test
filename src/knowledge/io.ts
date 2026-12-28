import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';

import { blockedError, configError } from '../core/errors.js';
import { ensureDir, exists, nowIso } from '../core/fsx.js';

const KNOWLEDGE_LOCK_FILE = '.write.lock';
const KNOWLEDGE_LOCK_STALE_MS = 30 * 60 * 1000;

interface LockPayload {
  pid: number;
  at: string;
  token?: string;
}

interface HeldLock {
  count: number;
  file: string;
  token: string;
}

const heldLocks = new Map<string, HeldLock>();

function readLockPayload(file: string): LockPayload | undefined {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<LockPayload>;
    if (typeof parsed.pid !== 'number' || typeof parsed.at !== 'string') {
      return undefined;
    }
    return {
      pid: parsed.pid,
      at: parsed.at,
      ...(typeof parsed.token === 'string' ? { token: parsed.token } : {}),
    };
  } catch {
    return undefined;
  }
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function isLockStale(payload: LockPayload | undefined): boolean {
  if (!payload) {
    return true;
  }
  const timestamp = Date.parse(payload.at);
  if (Number.isNaN(timestamp)) {
    return true;
  }
  return Date.now() - timestamp > KNOWLEDGE_LOCK_STALE_MS || !isProcessAlive(payload.pid);
}

function tryCreateLock(file: string, payload: LockPayload): boolean {
  try {
    fs.writeFileSync(file, `${JSON.stringify(payload)}\n`, { encoding: 'utf8', flag: 'wx' });
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      return false;
    }
    throw error;
  }
}

function releaseLockFile(entry: HeldLock): void {
  const current = readLockPayload(entry.file);
  if (!current || (current.token !== undefined && current.token !== entry.token)) {
    return;
  }
  fs.rmSync(entry.file, { force: true });
}

function sameLockSnapshot(left: LockPayload | undefined, right: LockPayload | undefined): boolean {
  if (!left && !right) {
    return true;
  }
  if (!left || !right) {
    return false;
  }
  return left.pid === right.pid && left.at === right.at && left.token === right.token;
}

function takeOverStaleLock(
  file: string,
  existing: LockPayload | undefined,
  payload: LockPayload,
): string {
  const tombstone = `${file}.stale-${process.pid}-${payload.token ?? randomUUID()}`;
  try {
    fs.renameSync(file, tombstone);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      if (tryCreateLock(file, payload)) {
        return file;
      }
      throw blockedError('知识库写锁被并发占用', `稍后重试；锁文件：${file}`);
    }
    throw error;
  }
  const moved = readLockPayload(tombstone);
  if (!sameLockSnapshot(moved, existing)) {
    // 抢占期间锁已被刷新：尽量把新锁恢复回去，避免误删他人锁。
    try {
      fs.linkSync(tombstone, file);
    } catch {
      // 已有新的锁文件接管，保留现状并让调用方重试。
    }
    fs.rmSync(tombstone, { force: true });
    throw blockedError('知识库写锁被并发占用', `稍后重试；锁文件：${file}`);
  }
  fs.rmSync(tombstone, { force: true });
  if (!tryCreateLock(file, payload)) {
    throw blockedError('知识库写锁被并发占用', `稍后重试；锁文件：${file}`);
  }
  return file;
}

function acquireLockFile(dir: string, token: string): string {
  ensureDir(dir);
  const file = path.join(dir, KNOWLEDGE_LOCK_FILE);
  const payload: LockPayload = { pid: process.pid, at: nowIso(), token };
  if (tryCreateLock(file, payload)) {
    return file;
  }
  const existing = readLockPayload(file);
  if (!isLockStale(existing)) {
    throw blockedError(
      `知识库正在被其他进程写入（PID ${existing?.pid ?? '未知'}）`,
      `等待其结束；若确认已异常退出，可删除 ${file} 后重试。`,
    );
  }
  return takeOverStaleLock(file, existing, payload);
}

/** 知识库写锁：同进程可重入，跨进程互斥；锁覆盖单次写入事务。 */
export function withKnowledgeLock<T>(dir: string, action: () => T): T {
  const key = path.resolve(dir);
  const held = heldLocks.get(key);
  if (held) {
    held.count += 1;
    try {
      return action();
    } finally {
      held.count -= 1;
      if (held.count === 0) {
        heldLocks.delete(key);
        releaseLockFile(held);
      }
    }
  }
  const token = randomUUID();
  const file = acquireLockFile(key, token);
  const entry: HeldLock = { count: 1, file, token };
  heldLocks.set(key, entry);
  try {
    return action();
  } finally {
    entry.count -= 1;
    if (entry.count === 0) {
      heldLocks.delete(key);
      releaseLockFile(entry);
    }
  }
}

export function atomicWriteText(file: string, content: string): void {
  ensureDir(path.dirname(file));
  const temporary = `${file}.tmp-${process.pid}-${randomUUID().slice(0, 8)}`;
  try {
    fs.writeFileSync(temporary, content, 'utf8');
    fs.renameSync(temporary, file);
  } catch (error) {
    fs.rmSync(temporary, { force: true });
    throw error;
  }
}

export function readYamlFileOptional(file: string): unknown {
  if (!exists(file)) {
    return undefined;
  }
  try {
    return YAML.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    throw configError(`YAML 解析失败：${file}`, (error as Error).message);
  }
}

export function writeYamlFile(file: string, data: unknown): void {
  atomicWriteText(file, YAML.stringify(data, { lineWidth: 0 }));
}

export function writeJsonAtomic(file: string, data: unknown): void {
  atomicWriteText(file, `${JSON.stringify(data, null, 2)}\n`);
}

export function readJsonStrict<T>(file: string): T {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch (error) {
    throw configError(`JSON 解析失败：${file}`, (error as Error).message);
  }
}

export function readJsonLinesStrict<T>(file: string): T[] {
  if (!exists(file)) {
    return [];
  }
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
  const items: T[] = [];
  lines.forEach((line, index) => {
    const trimmed = line.trim();
    if (!trimmed) {
      return;
    }
    try {
      items.push(JSON.parse(trimmed) as T);
    } catch (error) {
      throw configError(
        `JSONL 第 ${index + 1} 行解析失败：${file}`,
        (error as Error).message,
      );
    }
  });
  return items;
}

export function writeJsonLinesAtomic(file: string, items: readonly unknown[]): void {
  const content = items.length > 0 ? `${items.map((item) => JSON.stringify(item)).join('\n')}\n` : '';
  atomicWriteText(file, content);
}
