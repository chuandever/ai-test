import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { acquireWriteLock } from '../../src/core/lock.js';
import { writeReasonCode } from '../../src/core/writeAuth.js';
import { createTestProject } from '../helpers.js';

describe('项目写锁', () => {
  it('获取与释放写锁', () => {
    const project = createTestProject();
    const lock = acquireWriteLock(project, 'apply-1');
    expect(fs.existsSync(lock.file)).toBe(true);
    const payload = JSON.parse(fs.readFileSync(lock.file, 'utf8')) as { run_id: string };
    expect(payload.run_id).toBe('apply-1');
    lock.release();
    expect(fs.existsSync(lock.file)).toBe(false);
    lock.release();
  });

  it('并发占用时拒绝', () => {
    const project = createTestProject();
    const first = acquireWriteLock(project, 'apply-1');
    try {
      acquireWriteLock(project, 'apply-2');
      throw new Error('应当拒绝');
    } catch (error) {
      expect((error as { code?: string }).code).toBe('BLOCKED');
      expect((error as Error).message).toMatch(/已有写计划在运行/);
    }
    first.release();
    const second = acquireWriteLock(project, 'apply-2');
    second.release();
  });

  it('过期锁可被接管，损坏锁可被清理', () => {
    const project = createTestProject();
    const lockFile = path.join(project.dir, 'knowledge', 'state', 'write.lock');
    fs.mkdirSync(path.dirname(lockFile), { recursive: true });
    fs.writeFileSync(lockFile, JSON.stringify({ pid: 1, run_id: 'old', at: '2000-01-01T00:00:00Z' }));
    const lock = acquireWriteLock(project, 'apply-new');
    expect(JSON.parse(fs.readFileSync(lock.file, 'utf8')).run_id).toBe('apply-new');
    lock.release();

    fs.writeFileSync(lockFile, 'not-json');
    const repaired = acquireWriteLock(project, 'apply-repair');
    repaired.release();

    fs.writeFileSync(lockFile, JSON.stringify({ pid: 1, run_id: 'x', at: 'bad-date' }));
    const stale = acquireWriteLock(project, 'apply-stale');
    stale.release();
  });

  it('释放时不覆盖他人的锁', () => {
    const project = createTestProject();
    const first = acquireWriteLock(project, 'apply-1');
    fs.writeFileSync(
      first.file,
      JSON.stringify({ pid: 2, run_id: 'apply-other', at: new Date().toISOString() }),
    );
    first.release();
    expect(fs.existsSync(first.file)).toBe(true);
    fs.rmSync(first.file, { force: true });
  });

  it('写锁错误带 blocked 语义', () => {
    const project = createTestProject();
    const first = acquireWriteLock(project, 'apply-1');
    try {
      acquireWriteLock(project, 'apply-2');
    } catch (error) {
      expect(writeReasonCode(error)).toBeUndefined();
      expect((error as { code?: string }).code).toBe('BLOCKED');
    } finally {
      first.release();
    }
  });
});
describe('项目写锁异常路径', () => {
  it('锁内容缺少 pid/run_id 时按残留清理', () => {
    const project = createTestProject();
    const lockFile = path.join(project.dir, 'knowledge', 'state', 'write.lock');
    fs.mkdirSync(path.dirname(lockFile), { recursive: true });
    fs.writeFileSync(lockFile, JSON.stringify({ pid: 'x', run_id: 1 }));
    const lock = acquireWriteLock(project, 'apply-invalid');
    expect(JSON.parse(fs.readFileSync(lock.file, 'utf8')).run_id).toBe('apply-invalid');
    lock.release();
  });

  it('创建锁时的非 EEXIST 错误原样抛出', async () => {
    const project = createTestProject();
    const fsModule = await import('node:fs');
    const spy = vi.spyOn(fsModule.default, 'writeFileSync').mockImplementationOnce(() => {
      const error = new Error('permission denied') as NodeJS.ErrnoException;
      error.code = 'EACCES';
      throw error;
    });
    try {
      expect(() => acquireWriteLock(project, 'apply-perm')).toThrow(/permission denied/);
    } finally {
      spy.mockRestore();
    }
  });

  it('清理残留锁后再次并发占用返回 blocked', async () => {
    const project = createTestProject();
    const fsModule = await import('node:fs');
    const spy = vi
      .spyOn(fsModule.default, 'writeFileSync')
      .mockImplementationOnce(() => {
        const error = new Error('exists') as NodeJS.ErrnoException;
        error.code = 'EEXIST';
        throw error;
      })
      .mockImplementationOnce(() => {
        const error = new Error('exists') as NodeJS.ErrnoException;
        error.code = 'EEXIST';
        throw error;
      });
    try {
      expect(() => acquireWriteLock(project, 'apply-race')).toThrow(/并发占用/);
    } finally {
      spy.mockRestore();
    }
  });
});
