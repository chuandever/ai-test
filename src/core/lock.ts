import fs from 'node:fs';
import path from 'node:path';

import { blockedError } from './errors.js';
import { ensureDir, exists, nowIso } from './fsx.js';
import type { LoadedProject } from '../types.js';

export interface ProjectLock {
  file: string;
  release: () => void;
}

interface LockPayload {
  pid: number;
  run_id: string;
  at: string;
}

const STALE_MS = 30 * 60 * 1000;

function readLock(file: string): LockPayload | undefined {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<LockPayload>;
    if (typeof parsed.pid !== 'number' || typeof parsed.run_id !== 'string') {
      return undefined;
    }
    return {
      pid: parsed.pid,
      run_id: parsed.run_id,
      at: typeof parsed.at === 'string' ? parsed.at : nowIso(),
    };
  } catch {
    return undefined;
  }
}

function isStale(lock: LockPayload): boolean {
  const timestamp = Date.parse(lock.at);
  if (Number.isNaN(timestamp)) {
    return true;
  }
  return Date.now() - timestamp > STALE_MS;
}

/**
 * 写计划级别的项目锁。写操作同一时间只允许一个运行，
 * 避免并发计划互相清理对方的数据；超过 30 分钟未释放的锁视为残留。
 */
export function acquireWriteLock(project: LoadedProject, runId: string): ProjectLock {
  const dir = path.join(project.dir, 'knowledge', 'state');
  ensureDir(dir);
  const file = path.join(dir, 'write.lock');
  const payload: LockPayload = { pid: process.pid, run_id: runId, at: nowIso() };

  const tryCreate = (): void => {
    fs.writeFileSync(file, `${JSON.stringify(payload)}\n`, { encoding: 'utf8', flag: 'wx' });
  };

  try {
    tryCreate();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
      throw error;
    }
    const existing = exists(file) ? readLock(file) : undefined;
    if (existing && !isStale(existing)) {
      throw blockedError(
        `项目已有写计划在运行：${existing.run_id}（PID ${existing.pid}）`,
        `等待其结束；若确认已异常退出，可删除 ${file} 后重试。`,
      );
    }
    fs.rmSync(file, { force: true });
    try {
      tryCreate();
    } catch (retryError) {
      if ((retryError as NodeJS.ErrnoException).code === 'EEXIST') {
        throw blockedError('项目写锁被并发占用', `稍后重试；锁文件：${file}`);
      }
      throw retryError;
    }
  }

  let released = false;
  return {
    file,
    release: () => {
      if (released) {
        return;
      }
      released = true;
      const current = exists(file) ? readLock(file) : undefined;
      if (current && current.run_id !== runId) {
        return;
      }
      fs.rmSync(file, { force: true });
    },
  };
}