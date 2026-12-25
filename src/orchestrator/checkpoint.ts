import path from 'node:path';

import { V1Error } from '../contracts/errors.js';
import {
  ensureDir,
  exists,
  nowIso,
  readJsonFileOptional,
  relativePosix,
  sha256File,
  writeJsonFile,
} from '../core/fsx.js';
import type { TaskBudgetSnapshot } from '../execute/budget.js';
import {
  portableTaskPath,
  resolveTaskStoredPath,
  type ArtifactHash,
  type TaskCheckpointRef,
  type TaskDocument,
} from './taskStore.js';
import type { TaskState } from './stateMachine.js';

export interface CheckpointCaseRecord {
  case_id: string;
  case_file: string;
  run_id: string;
  run_dir: string;
  route: 'readonly' | 'write' | 'preflight';
  attempts: number;
  retried: boolean;
  step_retries_used: number;
}

export interface CheckpointDocument {
  schema: 'aitest/checkpoint@1';
  task_id: string;
  last_safe_state: TaskState;
  created_at: string;
  updated_at: string;
  artifact_hashes: ArtifactHash[];
  completed_case_ids: string[];
  executed_cases: CheckpointCaseRecord[];
  budget: TaskBudgetSnapshot | null;
  write_ledger_cursor: number;
}

export function collectArtifactHashes(
  projectDir: string,
  files: readonly string[],
  taskDir?: string,
): ArtifactHash[] {
  const resolvedProject = path.resolve(projectDir);
  const hashes: ArtifactHash[] = [];
  const seen = new Set<string>();
  for (const file of files) {
    if (!exists(file)) {
      continue;
    }
    const relative = taskDir
      ? portableTaskPath(resolvedProject, path.resolve(taskDir), file)
      : relativePosix(resolvedProject, file);
    if (seen.has(relative)) {
      continue;
    }
    seen.add(relative);
    hashes.push({ path: relative, sha256: sha256File(file) });
  }
  return hashes;
}

export interface WriteCheckpointParams {
  projectDir: string;
  taskDir: string;
  taskId: string;
  lastSafeState: TaskState;
  artifactPaths?: readonly string[];
  completedCaseIds?: readonly string[];
  executedCases?: readonly CheckpointCaseRecord[];
  budget?: TaskBudgetSnapshot | null;
  writeLedgerCursor?: number;
  now?: Date;
}

export function writeCheckpoint(params: WriteCheckpointParams): CheckpointDocument {
  const file = path.join(params.taskDir, 'checkpoint.json');
  ensureDir(params.taskDir);
  const previous = readJsonFileOptional<CheckpointDocument>(file);
  const timestamp = nowIso(params.now ?? new Date());
  const document: CheckpointDocument = {
    schema: 'aitest/checkpoint@1',
    task_id: params.taskId,
    last_safe_state: params.lastSafeState,
    created_at: previous?.created_at ?? timestamp,
    updated_at: timestamp,
    artifact_hashes:
      params.artifactPaths !== undefined
        ? collectArtifactHashes(params.projectDir, params.artifactPaths, params.taskDir)
        : (previous?.artifact_hashes ?? []),
    completed_case_ids: [...(params.completedCaseIds ?? previous?.completed_case_ids ?? [])],
    executed_cases: [...(params.executedCases ?? previous?.executed_cases ?? [])],
    budget: params.budget ?? previous?.budget ?? null,
    write_ledger_cursor: params.writeLedgerCursor ?? previous?.write_ledger_cursor ?? 0,
  };
  writeJsonFile(file, document);
  return document;
}

export function checkpointRefOf(
  projectDir: string,
  taskId: string,
  checkpoint: CheckpointDocument,
  taskDir?: string,
): TaskCheckpointRef {
  const resolvedProject = path.resolve(projectDir);
  const resolvedTaskDir = taskDir
    ? path.resolve(taskDir)
    : path.join(resolvedProject, 'tasks', taskId);
  return {
    last_safe_state: checkpoint.last_safe_state,
    checkpoint_path: portableTaskPath(
      resolvedProject,
      resolvedTaskDir,
      path.join(resolvedTaskDir, 'checkpoint.json'),
    ),
    artifact_hashes: checkpoint.artifact_hashes,
  };
}

export function applyCheckpointRef(
  doc: TaskDocument,
  projectDir: string,
  checkpoint: CheckpointDocument,
  taskDir?: string,
): void {
  doc.checkpoint = checkpointRefOf(projectDir, doc.task_id, checkpoint, taskDir);
}

export function readCheckpointDocument(taskDir: string): CheckpointDocument | undefined {
  return readJsonFileOptional<CheckpointDocument>(path.join(taskDir, 'checkpoint.json'));
}

export interface VerifyCheckpointParams {
  projectDir: string;
  taskDir: string;
  taskId: string;
  doc: TaskDocument;
}

function mismatch(message: string, details: Record<string, unknown>): V1Error {
  return new V1Error('CONFIG', message, {
    reasonCode: 'checkpoint_mismatch',
    hint: '断点与当前产物不一致；保留现场，修复产物或从可重入阶段重新开始',
    details,
  });
}

/**
 * 断点校验：缺失断点或断点非本任务 → CONFIG/schema_invalid；
 * 产物哈希、状态或任务引用不一致 → CONFIG/checkpoint_mismatch。
 */
export function verifyCheckpoint(params: VerifyCheckpointParams): CheckpointDocument {
  const file = path.join(params.taskDir, 'checkpoint.json');
  const checkpoint = readCheckpointDocument(params.taskDir);
  if (!checkpoint) {
    throw new V1Error('CONFIG', '断点文件缺失，无法恢复任务', {
      reasonCode: 'schema_invalid',
      details: {
        checkpoint_path: portableTaskPath(path.resolve(params.projectDir), params.taskDir, file),
        task_id: params.taskId,
      },
    });
  }
  if (checkpoint.schema !== 'aitest/checkpoint@1' || checkpoint.task_id !== params.taskId) {
    throw new V1Error('CONFIG', '断点文件格式或任务标识不正确', {
      reasonCode: 'schema_invalid',
      details: { task_id: params.taskId, recorded_task_id: checkpoint.task_id },
    });
  }
  const stored = params.doc.checkpoint;
  if (stored) {
    if (stored.last_safe_state !== checkpoint.last_safe_state) {
      throw mismatch('任务状态与断点记录的安全状态不一致', {
        task_state: params.doc.state,
        task_last_safe_state: stored.last_safe_state,
        checkpoint_last_safe_state: checkpoint.last_safe_state,
      });
    }
    if (stored.artifact_hashes.length > 0 && checkpoint.artifact_hashes.length > 0) {
      for (const expected of stored.artifact_hashes) {
        const actual = checkpoint.artifact_hashes.find((item) => item.path === expected.path);
        if (actual && actual.sha256 !== expected.sha256) {
          throw mismatch('任务文档与断点记录的产物哈希不一致', {
            path: expected.path,
          });
        }
      }
    }
  }
  for (const artifact of checkpoint.artifact_hashes) {
    const absolute = resolveTaskStoredPath(params.projectDir, params.taskDir, artifact.path);
    if (!exists(absolute)) {
      throw mismatch('断点引用的产物缺失', { path: artifact.path });
    }
    const actual = sha256File(absolute);
    if (actual !== artifact.sha256) {
      throw mismatch('断点引用的产物在保存后被修改', {
        path: artifact.path,
        expected_sha256: artifact.sha256,
        actual_sha256: actual,
      });
    }
  }
  return checkpoint;
}
