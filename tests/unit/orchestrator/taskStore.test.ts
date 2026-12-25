import fs from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { defaultConfigV1 } from '../../../src/contracts/config.js';
import { V1Error } from '../../../src/contracts/errors.js';
import {
  createTaskDocument,
  ensureTaskDirs,
  generateTaskId,
  listTaskDocuments,
  loadTaskDocument,
  recordGate,
  registerTaskLocation,
  saveTaskDocument,
  taskDirOf,
  taskExists,
  taskPaths,
  taskStatusData,
  updateStage,
} from '../../../src/orchestrator/taskStore.js';
import { cleanup, tempDir } from '../../helpers.js';

const NOW = new Date('2026-12-25T05:00:00.000Z');

function doc(projectDir: string, overrides: Partial<Parameters<typeof createTaskDocument>[0]> = {}) {
  const taskId = overrides.taskId ?? 'task-20261225-aaaaaaaa';
  return createTaskDocument({
    taskId,
    projectId: 'project-1',
    goal: '验证登录',
    autonomy: 'L1',
    input: {
      bundle_id: 'bundle-1a2b3c4d',
      bundle_path: `tasks/${taskId}/input-bundle.yaml`,
      bundle_sha256: 'a'.repeat(64),
      gaps_count: 0,
      degraded: false,
    },
    config: defaultConfigV1(),
    model: 'mock',
    now: NOW,
    ...overrides,
  });
}

function expectV1(fn: () => unknown, code: string, reasonCode?: string): V1Error {
  try {
    fn();
    throw new Error('expected V1Error');
  } catch (error) {
    expect(error).toBeInstanceOf(V1Error);
    const v1 = error as V1Error;
    expect(v1.code).toBe(code);
    if (reasonCode) {
      expect(v1.reasonCode).toBe(reasonCode);
    }
    return v1;
  }
}

describe('orchestrator/taskStore', () => {
  it('创建、保存、加载与默认字段完整', () => {
    const dir = tempDir('aitest-task-store-');
    try {
      const created = doc(dir);
      expect(created.schema).toBe('aitest/task@1');
      expect(created.state).toBe('CREATED');
      expect(Object.keys(created.stages).sort()).toEqual(
        ['design', 'deliver', 'execute', 'intake', 'judge', 'plan', 'understand', 'validate', 'confirm'].sort(),
      );
      expect(created.retries.brain.max).toBe(3);
      expect(created.version.contract_version).toBe('contract-v1');
      saveTaskDocument(dir, created);
      expect(taskExists(dir, created.task_id)).toBe(true);
      const loaded = loadTaskDocument(dir, created.task_id);
      expect(loaded.task_id).toBe(created.task_id);
      expect(loaded.artifacts.input_bundle).toContain('input-bundle.yaml');

      ensureTaskDirs(dir, created.task_id);
      const paths = taskPaths(dir, created.task_id);
      for (const target of [paths.approvals, paths.runs, paths.verdicts, paths.delivery, paths.brainCalls]) {
        expect(fs.existsSync(target)).toBe(true);
      }
    } finally {
      cleanup(dir);
    }
  });

  it('任务 ID 校验与缺失/损坏文档错误', () => {
    const dir = tempDir('aitest-task-store-');
    try {
      expectV1(() => taskDirOf(dir, '../escape'), 'USAGE', 'invalid_argument');
      expectV1(() => taskDirOf(dir, 'bad id'), 'USAGE', 'invalid_argument');
      expectV1(() => taskDirOf(dir, 'a..b'), 'USAGE', 'invalid_argument');
      expectV1(() => loadTaskDocument(dir, 'task-missing'), 'NOT_FOUND', 'task_not_found');

      const taskDir = path.join(dir, 'tasks', 'task-bad-schema');
      fs.mkdirSync(taskDir, { recursive: true });
      fs.writeFileSync(path.join(taskDir, 'task.json'), JSON.stringify({ schema: 'nope' }), 'utf8');
      expectV1(() => loadTaskDocument(dir, 'task-bad-schema'), 'CONFIG', 'schema_invalid');

      const invalid = doc(dir);
      invalid.budgets.cases.used = -1;
      expectV1(() => saveTaskDocument(dir, invalid), 'CONFIG', 'schema_invalid');
    } finally {
      cleanup(dir);
    }
  });

  it('阶段与门禁记录、状态摘要', () => {
    const dir = tempDir('aitest-task-store-');
    try {
      const created = doc(dir);
      expect(updateStage(created, 'intake', { status: 'running', attempts: 1 }).status).toBe('running');
      expect(created.stages.intake?.attempts).toBe(1);
      recordGate(created, { gate_id: 'G1', name: 'InputReady', status: 'passed', checked_at: NOW.toISOString() });
      recordGate(created, { gate_id: 'G1', name: 'InputReady', status: 'failed', details: { errors: 1 } });
      recordGate(created, { gate_id: 'G2', name: 'ModelGate', status: 'pending' });
      expect(created.gates).toHaveLength(2);
      expect(created.gates[0]?.status).toBe('failed');
      expect(created.gates[0]?.details).toEqual({ errors: 1 });

      const status = taskStatusData(created);
      expect(status.task_id).toBe(created.task_id);
      expect(status.next_action).toBe('continue');
      expect(status.status_reason).toBeNull();
      created.state = 'AWAITING_CONFIRMATION';
      expect(taskStatusData(created).next_action).toBe('confirm');
      created.state = 'BLOCKED';
      created.status_reason = '阻塞';
      expect(taskStatusData(created).status_reason).toBe('阻塞');
    } finally {
      cleanup(dir);
    }
  });

  it('任务列表过滤、排序、分页与游标', () => {
    const dir = tempDir('aitest-task-store-');
    try {
      expect(listTaskDocuments(dir)).toEqual({ items: [], next_cursor: null });
      expectV1(() => listTaskDocuments(dir, { limit: 0 }), 'USAGE', 'invalid_argument');
      expectV1(() => listTaskDocuments(dir, { limit: 201 }), 'USAGE', 'invalid_argument');
      expectV1(() => listTaskDocuments(dir, { sort: 'bad' as never }), 'USAGE', 'invalid_argument');
      expectV1(() => listTaskDocuments(dir, { cursor: 'not-base64' }), 'USAGE', 'invalid_argument');
      expectV1(
        () => listTaskDocuments(dir, { cursor: Buffer.from('{"x":1}').toString('base64') }),
        'USAGE',
        'invalid_argument',
      );

      const first = doc(dir, {
        taskId: 'task-1',
        now: new Date('2026-12-25T05:00:00.000Z'),
      });
      const second = doc(dir, {
        taskId: 'task-2',
        now: new Date('2026-12-25T06:00:00.000Z'),
      });
      second.state = 'COMPLETED';
      const third = doc(dir, {
        taskId: 'task-3',
        now: new Date('2026-12-25T06:00:00.000Z'),
      });
      saveTaskDocument(dir, first);
      saveTaskDocument(dir, second);
      saveTaskDocument(dir, third);

      // 损坏目录与损坏指针文件不应中断列表
      fs.mkdirSync(path.join(dir, 'tasks', '.locations'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'tasks', '.locations', 'bad.json'), '{bad', 'utf8');
      fs.writeFileSync(path.join(dir, 'tasks', 'stray.txt'), 'x', 'utf8');
      fs.mkdirSync(path.join(dir, 'tasks', 'broken'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'tasks', 'broken', 'task.json'), '{bad', 'utf8');

      const desc = listTaskDocuments(dir);
      expect(desc.items.map((item) => item.task_id)).toEqual(['task-3', 'task-2', 'task-1']);
      expect(desc.next_cursor).toBeNull();

      const asc = listTaskDocuments(dir, { sort: 'created_at:asc' });
      expect(asc.items.map((item) => item.task_id)).toEqual(['task-1', 'task-2', 'task-3']);

      const filtered = listTaskDocuments(dir, { status: 'COMPLETED' });
      expect(filtered.items.map((item) => item.task_id)).toEqual(['task-2']);

      const page1 = listTaskDocuments(dir, { limit: 2 });
      expect(page1.items).toHaveLength(2);
      expect(page1.next_cursor).not.toBeNull();
      const page2 = listTaskDocuments(dir, { limit: 2, cursor: page1.next_cursor ?? undefined });
      expect(page2.items.map((item) => item.task_id)).toEqual(['task-1']);
      expect(page2.next_cursor).toBeNull();

      const ascPage = listTaskDocuments(dir, { limit: 1, sort: 'created_at:asc' });
      const ascPage2 = listTaskDocuments(dir, {
        limit: 2,
        sort: 'created_at:asc',
        cursor: ascPage.next_cursor ?? undefined,
      });
      expect(ascPage2.items.map((item) => item.task_id)).toEqual(['task-2', 'task-3']);
    } finally {
      cleanup(dir);
    }
  });

  it('自定义任务目录登记后可被查询与列出', () => {
    const dir = tempDir('aitest-task-store-');
    try {
      const customDir = path.join(dir, 'external-task-dir');
      const taskId = 'task-custom';
      const custom = doc(dir, { taskId });
      registerTaskLocation(dir, taskId, customDir);
      expect(taskDirOf(dir, taskId)).toBe(path.resolve(customDir));
      const paths = ensureTaskDirs(dir, taskId);
      saveTaskDocument(dir, custom);
      expect(fs.existsSync(path.join(paths.dir, 'task.json'))).toBe(true);
      const listed = listTaskDocuments(dir);
      expect(listed.items.map((item) => item.task_id)).toEqual([taskId]);
      // 登记到默认目录时不再写指针
      const defaultTaskId = 'task-default';
      registerTaskLocation(dir, defaultTaskId, taskDirOf(dir, defaultTaskId));
      expect(fs.existsSync(path.join(dir, 'tasks', '.locations', `${defaultTaskId}.json`))).toBe(false);
    } finally {
      cleanup(dir);
    }
  });

  it('generateTaskId 使用 UTC 日期与短哈希', () => {
    const id = generateTaskId(NOW, 'seed');
    expect(id).toMatch(/^task-20261225-[0-9a-f]{8}$/);
    expect(generateTaskId(NOW, 'seed')).toBe(id);
    expect(generateTaskId(NOW, 'other')).not.toBe(id);
  });
});
