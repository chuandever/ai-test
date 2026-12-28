import fs from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { defaultConfigV1 } from '../../../src/contracts/config.js';
import { V1Error } from '../../../src/contracts/errors.js';
import {
  applyCheckpointRef,
  checkpointRefOf,
  collectArtifactHashes,
  readCheckpointDocument,
  verifyCheckpoint,
  writeCheckpoint,
} from '../../../src/orchestrator/checkpoint.js';
import { createTaskDocument, ensureTaskDirs, saveTaskDocument } from '../../../src/orchestrator/taskStore.js';
import { cleanup, tempDir } from '../../helpers.js';

const NOW = new Date('2026-12-25T05:00:00.000Z');

function setup() {
  const projectDir = tempDir('aitest-checkpoint-');
  const taskId = 'task-20261225-bbbbbbbb';
  const paths = ensureTaskDirs(projectDir, taskId);
  const doc = createTaskDocument({
    taskId,
    projectId: 'project-1',
    goal: 'demo',
    autonomy: 'L1',
    input: {
      bundle_id: 'bundle-1',
      bundle_path: `tasks/${taskId}/input-bundle.yaml`,
      bundle_sha256: 'a'.repeat(64),
      gaps_count: 0,
      degraded: false,
    },
    config: defaultConfigV1(),
    model: 'mock',
    now: NOW,
  });
  saveTaskDocument(projectDir, doc);
  const artifact = path.join(paths.dir, 'artifact.txt');
  fs.writeFileSync(artifact, 'hello', 'utf8');
  return { projectDir, taskId, paths, doc, artifact };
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

describe('orchestrator/checkpoint', () => {
  it('收集产物哈希并跳过缺失/重复路径', () => {
    const { projectDir, artifact } = setup();
    try {
      const relative = path.relative(projectDir, artifact).split(path.sep).join('/');
      const hashes = collectArtifactHashes(projectDir, [
        artifact,
        artifact,
        path.join(projectDir, 'missing.txt'),
      ]);
      expect(hashes).toHaveLength(1);
      expect(hashes[0]?.path).toBe(relative);
      expect(hashes[0]?.sha256).toMatch(/^[0-9a-f]{64}$/);
    } finally {
      cleanup(projectDir);
    }
  });

  it('写入断点、保留历史字段并更新任务引用', () => {
    const { projectDir, taskId, paths, doc, artifact } = setup();
    try {
      const first = writeCheckpoint({
        projectDir,
        taskDir: paths.dir,
        taskId,
        lastSafeState: 'INTAKEN',
        artifactPaths: [artifact],
        completedCaseIds: ['tc-1'],
        executedCases: [
          {
            case_id: 'tc-1',
            case_file: 'cases/tc-1.yaml',
            run_id: 'run-1',
            run_dir: 'tasks/task-20261225-bbbbbbbb/runs/run-1',
            route: 'readonly',
            attempts: 1,
            retried: false,
            step_retries_used: 0,
          },
        ],
        now: NOW,
      });
      expect(first.created_at).toBe(NOW.toISOString());
      expect(first.updated_at).toBe(NOW.toISOString());
      expect(readCheckpointDocument(paths.dir)?.last_safe_state).toBe('INTAKEN');

      const second = writeCheckpoint({
        projectDir,
        taskDir: paths.dir,
        taskId,
        lastSafeState: 'MODEL_READY',
        now: new Date('2026-12-25T06:00:00.000Z'),
      });
      expect(second.created_at).toBe(NOW.toISOString());
      expect(second.updated_at).toBe(new Date('2026-12-25T06:00:00.000Z').toISOString());
      expect(second.completed_case_ids).toEqual(['tc-1']);
      expect(second.executed_cases).toHaveLength(1);
      expect(second.artifact_hashes[0]?.path).toContain('artifact.txt');
      expect(second.write_ledger_cursor).toBe(0);

      const ref = checkpointRefOf(projectDir, taskId, second);
      expect(ref.checkpoint_path).toBe(`tasks/${taskId}/checkpoint.json`);
      applyCheckpointRef(doc, projectDir, second);
      expect(doc.checkpoint?.last_safe_state).toBe('MODEL_READY');
      saveTaskDocument(projectDir, doc);
    } finally {
      cleanup(projectDir);
    }
  });

  it('校验断点：缺失/格式/哈希不一致/产物缺失或篡改', () => {
    const { projectDir, taskId, paths, doc, artifact } = setup();
    try {
      expectV1(
        () => verifyCheckpoint({ projectDir, taskDir: paths.dir, taskId, doc }),
        'CONFIG',
        'schema_invalid',
      );

      const checkpoint = writeCheckpoint({
        projectDir,
        taskDir: paths.dir,
        taskId,
        lastSafeState: 'INTAKEN',
        artifactPaths: [artifact],
        now: NOW,
      });
      applyCheckpointRef(doc, projectDir, checkpoint);
      saveTaskDocument(projectDir, doc);
      expect(
        verifyCheckpoint({ projectDir, taskDir: paths.dir, taskId, doc }).last_safe_state,
      ).toBe('INTAKEN');

      // 断点文件损坏任务标识
      fs.writeFileSync(
        path.join(paths.dir, 'checkpoint.json'),
        JSON.stringify({ ...checkpoint, task_id: 'other' }),
        'utf8',
      );
      expectV1(
        () => verifyCheckpoint({ projectDir, taskDir: paths.dir, taskId, doc }),
        'CONFIG',
        'schema_invalid',
      );
      fs.writeFileSync(path.join(paths.dir, 'checkpoint.json'), JSON.stringify(checkpoint), 'utf8');

      // 任务文档与断点安全状态不一致
      const wrongState = { ...doc, checkpoint: { ...doc.checkpoint!, last_safe_state: 'MODEL_READY' as const } };
      expectV1(
        () => verifyCheckpoint({ projectDir, taskDir: paths.dir, taskId, doc: wrongState }),
        'CONFIG',
        'checkpoint_mismatch',
      );

      // 任务文档与断点产物哈希不一致
      const wrongHash = {
        ...doc,
        checkpoint: {
          ...doc.checkpoint!,
          artifact_hashes: [{ path: doc.checkpoint!.artifact_hashes[0]!.path, sha256: 'b'.repeat(64) }],
        },
      };
      expectV1(
        () => verifyCheckpoint({ projectDir, taskDir: paths.dir, taskId, doc: wrongHash }),
        'CONFIG',
        'checkpoint_mismatch',
      );

      // 产物内容变化
      fs.writeFileSync(artifact, 'changed', 'utf8');
      expectV1(
        () => verifyCheckpoint({ projectDir, taskDir: paths.dir, taskId, doc }),
        'CONFIG',
        'checkpoint_mismatch',
      );
      fs.rmSync(artifact);
      expectV1(
        () => verifyCheckpoint({ projectDir, taskDir: paths.dir, taskId, doc }),
        'CONFIG',
        'checkpoint_mismatch',
      );
    } finally {
      cleanup(projectDir);
    }
  });
});
