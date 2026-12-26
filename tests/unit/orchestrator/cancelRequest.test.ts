import fs from 'node:fs';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { V1Error } from '../../../src/contracts/errors.js';
import {
  assertResumableCancelPrerequisites,
  cancelRequestPath,
  clearCancelRequest,
  hasActiveExecutor,
  readCancelRequest,
  readDraftCaseDefinitions,
  taskHasWriteCases,
  writeCancelRequest,
} from '../../../src/orchestrator/cancelRequest.js';
import { acquireTaskLock } from '../../../src/orchestrator/lock.js';
import { cleanup, tempDir } from '../../helpers.js';

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length > 0) {
    cleanup(dirs.pop() as string);
  }
});

function taskDir(): string {
  const dir = tempDir('aitest-cancel-request-');
  dirs.push(dir);
  return dir;
}

function expectUsage(fn: () => unknown): V1Error {
  try {
    fn();
    throw new Error('expected V1Error');
  } catch (error) {
    expect(error).toBeInstanceOf(V1Error);
    const v1 = error as V1Error;
    expect(v1.code).toBe('USAGE');
    expect(v1.reasonCode).toBe('invalid_argument');
    return v1;
  }
}

describe('orchestrator/cancelRequest', () => {
  it('写入、读取、删除取消请求；损坏或不符合 Schema 的文件拒绝', () => {
    const dir = taskDir();
    const file = cancelRequestPath(dir);
    expect(clearCancelRequest(dir)).toBe(false);
    expect(readCancelRequest(dir)).toBeUndefined();
    const created = writeCancelRequest(dir, { taskId: 'task-1', mode: 'resumable', reason: '稍后恢复' });
    expect(created).toMatchObject({
      schema: 'aitest/cancel-request@1',
      task_id: 'task-1',
      mode: 'resumable',
      reason: '稍后恢复',
    });
    expect(readCancelRequest(dir)).toEqual(created);
    expect(clearCancelRequest(dir)).toBe(true);
    expect(fs.existsSync(file)).toBe(false);

    fs.writeFileSync(file, '{bad json', 'utf8');
    expect(() => readCancelRequest(dir)).toThrowError(V1Error);
    fs.writeFileSync(file, JSON.stringify({ schema: 'aitest/cancel-request@1' }), 'utf8');
    expect(() => readCancelRequest(dir)).toThrowError(V1Error);
  });

  it('活动执行器判定依赖未过期的 task.lock；终态不算活动', () => {
    const dir = taskDir();
    expect(hasActiveExecutor(dir, { state: 'EXECUTING' })).toBe(false);
    const lock = acquireTaskLock(dir, 'task-1');
    try {
      expect(hasActiveExecutor(dir, { state: 'EXECUTING' }, () => new Date())).toBe(true);
      expect(hasActiveExecutor(dir, { state: 'COMPLETED' })).toBe(false);
    } finally {
      lock.release();
    }
    fs.writeFileSync(
      path.join(dir, 'task.lock'),
      JSON.stringify({ pid: 1, task_id: 'task-1', at: '2000-01-01T00:00:00.000Z' }),
      'utf8',
    );
    expect(hasActiveExecutor(dir, { state: 'EXECUTING' }, () => new Date())).toBe(false);
  });

  it('草稿用例读取容错；--resumable 前置拒绝终态与无写用例', () => {
    const dir = taskDir();
    expect(readDraftCaseDefinitions(dir)).toEqual([]);
    expect(taskHasWriteCases(dir)).toBe(false);
    const draft = path.join(dir, 'cases', 'draft');
    fs.mkdirSync(draft, { recursive: true });
    fs.writeFileSync(path.join(draft, 'notes.txt'), 'ignored', 'utf8');
    fs.writeFileSync(path.join(draft, 'bad.yaml'), 'id: [', 'utf8');
    fs.writeFileSync(
      path.join(draft, 'w.yaml'),
      'id: tc-w\nread_only: true\nsteps: []\n',
      'utf8',
    );
    expect(readDraftCaseDefinitions(dir)).toHaveLength(1);
    expect(taskHasWriteCases(dir)).toBe(false);

    const doc = {
      task_id: 'task-1',
      state: 'EXECUTING' as const,
      stages: {
        execute: { status: 'running', attempts: 1, artifact_refs: [] },
      },
    };
    const typedDoc = doc as unknown as Parameters<typeof assertResumableCancelPrerequisites>[1];
    expectUsage(() => assertResumableCancelPrerequisites(dir, typedDoc));
    expectUsage(() =>
      assertResumableCancelPrerequisites(dir, {
        ...typedDoc,
        state: 'COMPLETED',
      }),
    );
  });
});
