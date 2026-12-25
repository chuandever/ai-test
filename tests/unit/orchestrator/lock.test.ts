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
