import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { ensureDir, exists, nowIso } from '../core/fsx.js';
import { V1Error } from '../contracts/errors.js';

export interface TaskLock {
  file: string;
  token: string;
  /** 续期租约；锁已失效或被他人回收时返回 false。 */
  renew: () => boolean;
  release: () => void;
}

interface TaskLockPayload {
  pid: number;
  task_id: string;
  token?: string;
  at: string;
}

/** 默认租约大于任务默认最长运行时间（max_seconds_per_task=3600s），并在持有期间自动续期。 */
export const TASK_LOCK_STALE_MS = 2 * 60 * 60 * 1000;
const DEFAULT_STALE_MS = TASK_LOCK_STALE_MS;
const MAX_RENEW_INTERVAL_MS = 60_000;

function readTaskLock(file: string): TaskLockPayload | undefined {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<TaskLockPayload>;
    if (typeof parsed.pid !== 'number' || typeof parsed.task_id !== 'string') {
      return undefined;
    }
    return {
      pid: parsed.pid,
      task_id: parsed.task_id,
      ...(typeof parsed.token === 'string' && parsed.token.length > 0 ? { token: parsed.token } : {}),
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


export function taskLockFile(taskDir: string): string {
  return path.join(taskDir, 'task.lock');
}

export function readTaskLockPayload(taskDir: string): TaskLockPayload | undefined {
  const file = taskLockFile(taskDir);
  return exists(file) ? readTaskLock(file) : undefined;
}

/** 任务锁存在且未过期、任务非终态时视为有活动执行器。 */
export function isTaskLockActive(
  taskDir: string,
  options: { now?: () => Date; staleMs?: number; terminal?: boolean } = {},
): boolean {
  if (options.terminal === true) {
    return false;
  }
  const payload = readTaskLockPayload(taskDir);
  if (!payload) {
    return false;
  }
  const staleMs = options.staleMs ?? DEFAULT_STALE_MS;
  const nowMs = (options.now ?? (() => new Date()))().getTime();
  return !isStaleLock(payload, nowMs, staleMs);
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
 * 任务级文件锁：同一任务同一时间只允许一个 start/resume/confirm/cancel 运行。
 * 锁记录唯一 token 用于归属校验，持有期间按租约自动续期；超过 staleMs 未续期的锁视为残留可被回收。
 */
export function acquireTaskLock(
  taskDir: string,
  taskId: string,
  options: { now?: () => Date; staleMs?: number; renewIntervalMs?: number } = {},
): TaskLock {
  ensureDir(taskDir);
  const file = path.join(taskDir, 'task.lock');
  const staleMs = options.staleMs ?? DEFAULT_STALE_MS;
  const now = options.now ?? (() => new Date());
  const token = randomUUID();
  const payload: TaskLockPayload = { pid: process.pid, task_id: taskId, token, at: nowIso(now()) };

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

  const rewriteIfOwned = (): boolean => {
    const current = exists(file) ? readTaskLock(file) : undefined;
    if (!current || current.token !== token) {
      return false;
    }
    const next: TaskLockPayload = { ...payload, at: nowIso(now()) };
    fs.writeFileSync(file, `${JSON.stringify(next)}\n`, 'utf8');
    return true;
  };

  const intervalMs =
    options.renewIntervalMs ?? Math.min(MAX_RENEW_INTERVAL_MS, Math.max(100, Math.floor(staleMs / 3)));
  const timer = setInterval(() => {
    if (!rewriteIfOwned()) {
      clearInterval(timer);
    }
  }, intervalMs);
  timer.unref?.();

  let released = false;
  return {
    file,
    token,
    renew: () => rewriteIfOwned(),
    release: () => {
      if (released) {
        return;
      }
      released = true;
      clearInterval(timer);
      const current = exists(file) ? readTaskLock(file) : undefined;
      if (!current || current.token !== token) {
        return;
      }
      fs.rmSync(file, { force: true });
    },
  };
}
