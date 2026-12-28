import fs from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { V1Error } from '../../../src/contracts/errors.js';
import { acquireTaskLock } from '../../../src/orchestrator/lock.js';
import { cleanup, tempDir } from '../../helpers.js';

function expectLocked(fn: () => unknown): V1Error {
  try {
    fn();
    throw new Error('expected lock failure');
  } catch (error) {
    expect(error).toBeInstanceOf(V1Error);
    const v1 = error as V1Error;
    expect(v1.code).toBe('BLOCKED');
    expect(v1.reasonCode).toBe('task_locked');
    return v1;
  }
}

describe('orchestrator/lock', () => {
  it('获取、重复获取拒绝并释放后可再次获取', () => {
    const dir = tempDir('aitest-task-lock-');
    try {
      const first = acquireTaskLock(dir, 'task-1');
      expect(fs.existsSync(path.join(dir, 'task.lock'))).toBe(true);
      const error = expectLocked(() => acquireTaskLock(dir, 'task-1'));
      expect(error.details?.lock_file).toBe(path.join(dir, 'task.lock'));
      first.release();
      first.release();
      expect(fs.existsSync(path.join(dir, 'task.lock'))).toBe(false);

      const second = acquireTaskLock(dir, 'task-1');
      second.release();
    } finally {
      cleanup(dir);
    }
  });

  it('过期锁与损坏锁可被回收', () => {
    const dir = tempDir('aitest-task-lock-');
    try {
      const lockFile = path.join(dir, 'task.lock');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(
        lockFile,
        JSON.stringify({ pid: 999, task_id: 'task-old', at: '2026-01-01T00:00:00.000Z' }),
        'utf8',
      );
      const recovered = acquireTaskLock(dir, 'task-new', {
        now: () => new Date('2026-12-25T05:00:00.000Z'),
      });
      expect(JSON.parse(fs.readFileSync(lockFile, 'utf8')).task_id).toBe('task-new');
      recovered.release();

      fs.writeFileSync(lockFile, 'not-json', 'utf8');
      const brokenRecovered = acquireTaskLock(dir, 'task-new');
      expect(JSON.parse(fs.readFileSync(lockFile, 'utf8')).task_id).toBe('task-new');
      brokenRecovered.release();

      fs.writeFileSync(
        lockFile,
        JSON.stringify({ pid: 999, task_id: 'task-time', at: 'garbage' }),
        'utf8',
      );
      const timeRecovered = acquireTaskLock(dir, 'task-new');
      timeRecovered.release();
    } finally {
      cleanup(dir);
    }
  });

  it('锁归属按 token 校验：过期回收后旧持有者不会误删新锁，续期阻止回收', () => {
    const dir = tempDir('aitest-task-lock-');
    try {
      let clock = new Date('2026-12-25T05:00:00.000Z');
      const now = () => clock;
      const first = acquireTaskLock(dir, 'task-1', { now, staleMs: 1000, renewIntervalMs: 100000 });
      expect(first.renew()).toBe(true);

      // 续期后即使超过初始租约时间，仍不可被抢占
      clock = new Date(clock.getTime() + 800);
      expect(first.renew()).toBe(true);
      clock = new Date(clock.getTime() + 1200);
      const second = acquireTaskLock(dir, 'task-1', { now, staleMs: 1000, renewIntervalMs: 100000 });
      expect(second.token).not.toBe(first.token);
      // 旧持有者释放时不应删除新锁
      first.release();
      expect(fs.existsSync(path.join(dir, 'task.lock'))).toBe(true);
      expect(JSON.parse(fs.readFileSync(path.join(dir, 'task.lock'), 'utf8')).token).toBe(second.token);
      expect(first.renew()).toBe(false);

      // 新持有者释放后清理锁文件
      second.release();
      expect(fs.existsSync(path.join(dir, 'task.lock'))).toBe(false);
    } finally {
      cleanup(dir);
    }
  });

  it('同一任务的不同 token 锁不会被旧持有者释放', () => {
    const dir = tempDir('aitest-task-lock-');
    try {
      fs.mkdirSync(dir, { recursive: true });
      const lockFile = path.join(dir, 'task.lock');
      const lock = acquireTaskLock(dir, 'task-1', { renewIntervalMs: 100000 });
      fs.writeFileSync(
        lockFile,
        JSON.stringify({ pid: 2, task_id: 'task-1', token: 'other-token', at: new Date().toISOString() }),
        'utf8',
      );
      lock.release();
      expect(fs.existsSync(lockFile)).toBe(true);
      expect(JSON.parse(fs.readFileSync(lockFile, 'utf8')).token).toBe('other-token');
    } finally {
      cleanup(dir);
    }
  });

  it('释放时不会删除他人持有的锁，非 EEXIST 错误直接上抛', () => {
    const dir = tempDir('aitest-task-lock-');
    try {
      const lockFile = path.join(dir, 'task.lock');
      fs.mkdirSync(dir, { recursive: true });
      const lock = acquireTaskLock(dir, 'task-1');
      fs.writeFileSync(
        lockFile,
        JSON.stringify({ pid: 2, task_id: 'task-other', at: new Date().toISOString() }),
        'utf8',
      );
      lock.release();
      expect(fs.existsSync(lockFile)).toBe(true);

      fs.rmSync(lockFile, { force: true });
      fs.mkdirSync(lockFile);
      expect(() => acquireTaskLock(dir, 'task-2')).toThrow();
      fs.rmSync(lockFile, { recursive: true, force: true });
    } finally {
      cleanup(dir);
    }
  });
});
