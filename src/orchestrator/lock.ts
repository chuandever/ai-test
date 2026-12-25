import fs from 'node:fs';
import path from 'node:path';

import { ensureDir, exists, nowIso } from '../core/fsx.js';
import { V1Error } from '../contracts/errors.js';

export interface TaskLock {
  file: string;
  release: () => void;
}

interface TaskLockPayload {
  pid: number;
  task_id: string;
  at: string;
}

const DEFAULT_STALE_MS = 30 * 60 * 1000;

function readTaskLock(file: string): TaskLockPayload | undefined {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<TaskLockPayload>;
    if (typeof parsed.pid !== 'number' || typeof parsed.task_id !== 'string') {
      return undefined;
    }
    return {
      pid: parsed.pid,
      task_id: parsed.task_id,
      at: typeof parsed.at === 'string' ? parsed.at : nowIso(),
    };
  } catch {
    return undefined;
  }
}

function isStaleLock(lock: TaskLockPayload, nowMs: number, staleMs: number): boolean {
  const timestamp = Date.parse(lock.at);
  if (Number.isNaN(timestamp)) {
    return true;
  }
  return nowMs - timestamp > staleMs;
}

function lockedError(file: string, existing: TaskLockPayload | undefined): V1Error {
  const owner = existing ? `（task=${existing.task_id}，PID ${existing.pid}）` : '';
  return new V1Error('BLOCKED', `任务已被其他运行占用：${file}${owner}`, {
    reasonCode: 'task_locked',
    hint: `等待占用运行的锁释放；若确认其已异常退出，可删除锁文件 ${file} 后重试。`,
    details: {
      lock_file: file,
      ...(existing ? { owner_pid: existing.pid, owner_task_id: existing.task_id } : {}),
    },
  });
}

/**
 * 任务级文件锁：同一任务同一时间只允许一个 start/resume/confirm/cancel 运行；
 * 超过 staleMs 未更新的锁视为残留，可被新运行回收。
 */
export function acquireTaskLock(
  taskDir: string,
  taskId: string,
  options: { now?: () => Date; staleMs?: number } = {},
): TaskLock {
  ensureDir(taskDir);
  const file = path.join(taskDir, 'task.lock');
  const staleMs = options.staleMs ?? DEFAULT_STALE_MS;
  const now = options.now ?? (() => new Date());
  const payload: TaskLockPayload = { pid: process.pid, task_id: taskId, at: nowIso(now()) };

  const tryCreate = (): void => {
    fs.writeFileSync(file, `${JSON.stringify(payload)}\n`, { encoding: 'utf8', flag: 'wx' });
  };

  try {
    tryCreate();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
      throw error;
    }
    const existing = exists(file) ? readTaskLock(file) : undefined;
    if (existing && !isStaleLock(existing, now().getTime(), staleMs)) {
      throw lockedError(file, existing);
    }
    fs.rmSync(file, { force: true });
    try {
      tryCreate();
    } catch (retryError) {
      if ((retryError as NodeJS.ErrnoException).code === 'EEXIST') {
        throw lockedError(file, exists(file) ? readTaskLock(file) : undefined);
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
      const current = exists(file) ? readTaskLock(file) : undefined;
      if (current && current.task_id !== taskId) {
        return;
      }
      fs.rmSync(file, { force: true });
    },
  };
}
