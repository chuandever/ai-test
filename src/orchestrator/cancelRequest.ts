import fs from 'node:fs';
import path from 'node:path';

import YAML from 'yaml';

import { V1Error } from '../contracts/errors.js';
import { validateWithSchema } from '../contracts/loader.js';
import type { CancelRequest } from '../contracts/types.js';
import { exists, nowIso, writeJsonFile } from '../core/fsx.js';
import { isTaskLockActive } from './lock.js';
import { isTerminalState, type TaskState } from './stateMachine.js';
import type { TaskDocument } from './taskStore.js';

export const CANCEL_REQUEST_FILE = 'cancel.request.json';

export function cancelRequestPath(taskDir: string): string {
  return path.join(taskDir, CANCEL_REQUEST_FILE);
}

export interface WriteCancelRequestInput {
  taskId: string;
  mode: 'cancel' | 'resumable';
  reason?: string;
  requestedAt?: string;
}

export function writeCancelRequest(taskDir: string, input: WriteCancelRequestInput): CancelRequest {
  const request: CancelRequest = {
    schema: 'aitest/cancel-request@1',
    task_id: input.taskId,
    mode: input.mode,
    ...(input.reason && input.reason.trim() !== '' ? { reason: input.reason.trim() } : {}),
    requested_at: input.requestedAt ?? nowIso(),
  };
  const validation = validateWithSchema('cancel-request', request);
  if (!validation.valid) {
    throw new V1Error('CONFIG', '取消请求不符合 aitest/cancel-request@1 约束', {
      reasonCode: 'schema_invalid',
      details: { errors: validation.errors },
    });
  }
  writeJsonFile(cancelRequestPath(taskDir), request);
  return request;
}

export function readCancelRequest(taskDir: string): CancelRequest | undefined {
  const file = cancelRequestPath(taskDir);
  if (!exists(file)) {
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
  } catch (error) {
    throw new V1Error('CONFIG', '取消请求文件解析失败', {
      reasonCode: 'schema_invalid',
      details: { file, cause: error instanceof Error ? error.message : String(error) },
    });
  }
  const validation = validateWithSchema('cancel-request', parsed);
  if (!validation.valid) {
    throw new V1Error('CONFIG', '取消请求不符合 aitest/cancel-request@1 约束', {
      reasonCode: 'schema_invalid',
      details: { errors: validation.errors },
    });
  }
  return parsed as CancelRequest;
}

export function clearCancelRequest(taskDir: string): boolean {
  const file = cancelRequestPath(taskDir);
  if (!exists(file)) {
    return false;
  }
  fs.rmSync(file, { force: true });
  return true;
}

/** 任务锁存在且未过期、任务非终态时视为有活动执行器持有任务。 */
export function hasActiveExecutor(
  taskDir: string,
  doc: Pick<TaskDocument, 'state'>,
  now: () => Date = () => new Date(),
): boolean {
  return isTaskLockActive(taskDir, {
    now,
    terminal: isTerminalState(doc.state as TaskState),
  });
}

function isWriteCaseDefinition(raw: Record<string, unknown>): boolean {
  return raw.write === true || raw.phase === 2 || raw.read_only === false;
}

export function readDraftCaseDefinitions(taskDir: string): Array<Record<string, unknown>> {
  const dir = path.join(taskDir, 'cases', 'draft');
  if (!exists(dir)) {
    return [];
  }
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const cases: Array<Record<string, unknown>> = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.yaml')) {
      continue;
    }
    try {
      const parsed = YAML.parse(fs.readFileSync(path.join(dir, entry.name), 'utf8')) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        cases.push(parsed as Record<string, unknown>);
      }
    } catch {
      // 草稿用例损坏由静态校验阶段报告，取消前置判断按只读用例处理。
    }
  }
  return cases;
}

export function taskHasWriteCases(taskDir: string): boolean {
  return readDraftCaseDefinitions(taskDir).some(isWriteCaseDefinition);
}

export function executeStageStarted(doc: Pick<TaskDocument, 'state' | 'stages'>): boolean {
  if (doc.state === 'EXECUTING') {
    return true;
  }
  const status = doc.stages?.execute?.status;
  return status === 'running' || status === 'done' || status === 'blocked';
}

/** `--resumable` 前置：非终态写任务且执行阶段已开始。 */
export function assertResumableCancelPrerequisites(
  taskDir: string,
  doc: Pick<TaskDocument, 'state' | 'stages' | 'task_id'>,
): void {
  if (isTerminalState(doc.state as TaskState)) {
    throw new V1Error('USAGE', `任务已处于终态 ${doc.state}，不支持 --resumable`, {
      reasonCode: 'invalid_argument',
      details: { state: doc.state },
    });
  }
  if (!executeStageStarted(doc)) {
    throw new V1Error('USAGE', '任务尚未进入执行阶段，不支持 --resumable', {
      reasonCode: 'invalid_argument',
      hint: '等待任务进入执行阶段后再使用 --resumable',
      details: {
        task_id: doc.task_id,
        execute_stage: doc.stages?.execute?.status ?? 'pending',
      },
    });
  }
  if (!taskHasWriteCases(taskDir)) {
    throw new V1Error('USAGE', '任务不含写用例，不支持 --resumable', {
      reasonCode: 'invalid_argument',
      hint: '--resumable 仅适用于含写用例且已进入执行阶段的任务',
      details: { task_id: doc.task_id },
    });
  }
}
