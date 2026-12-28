import fs from 'node:fs';
import path from 'node:path';

import { V1Error } from '../contracts/errors.js';
import { shortHash8, validateWithSchema } from '../contracts/loader.js';
import { CONTRACT_VERSION } from '../contracts/constants.js';
import type { ConfigV1, CleanupSummary, TaskCancellation } from '../contracts/types.js';
import { TOOL_VERSION } from '../core/version.js';
import { toolBuildInfo } from '../core/buildInfo.js';
import {
  ensureDir,
  exists,
  isDirectory,
  nowIso,
  readJsonFileOptional,
  relativePosix,
  writeJsonFile,
} from '../core/fsx.js';
import type { Blocker, ToolBuildInfo } from '../types.js';
import type { TaskBudgetSnapshot } from '../execute/budget.js';
import { initialBudgets, initialRetries, type RetriesSnapshot } from './budgets.js';
import {
  nextActionForTaskState,
  type TaskNextAction,
  type TaskState,
} from './stateMachine.js';

/** 任务内文件的存储路径：优先项目内相对路径，任务在项目外时退回任务目录相对路径，避免出现 `..`。 */
export function portableTaskPath(projectDir: string, taskDir: string, absolute: string): string {
  const resolved = path.resolve(absolute);
  const fromProject = relativePosix(projectDir, resolved);
  if (!fromProject.startsWith('..') && !path.isAbsolute(fromProject)) {
    return fromProject;
  }
  const fromTask = relativePosix(taskDir, resolved);
  if (!fromTask.startsWith('..') && !path.isAbsolute(fromTask)) {
    return fromTask;
  }
  return path.basename(resolved);
}

/** 解析任务内存储路径：相对路径先按任务目录解析，再按项目目录解析。 */
export function resolveTaskStoredPath(projectDir: string, taskDir: string, stored: string): string {
  if (path.isAbsolute(stored)) {
    return stored;
  }
  const fromTask = path.resolve(taskDir, stored);
  if (exists(fromTask)) {
    return fromTask;
  }
  return path.resolve(projectDir, stored);
}

export const TASK_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export const STAGE_NAMES = [
  'intake',
  'understand',
  'plan',
  'design',
  'validate',
  'confirm',
  'execute',
  'judge',
  'deliver',
] as const;

export type StageName = (typeof STAGE_NAMES)[number];
export type StageStatus = 'pending' | 'running' | 'done' | 'failed' | 'blocked' | 'skipped';

export interface StageRecord {
  status: StageStatus;
  started_at?: string;
  finished_at?: string;
  attempts: number;
  artifact_refs: string[];
}

export interface GateRecord {
  gate_id: string;
  name: string;
  status: 'pending' | 'passed' | 'failed';
  checked_at?: string;
  details?: unknown;
}

export interface ApprovalRecord {
  approval_type: 'plan' | 'cases' | 'write';
  approval_ref: string;
  approved_by: string;
  approved_at: string;
  scope: string;
  artifact_hash: string;
}

export interface ArtifactHash {
  path: string;
  sha256: string;
}

export interface TaskCheckpointRef {
  last_safe_state: TaskState;
  checkpoint_path: string;
  artifact_hashes: ArtifactHash[];
}

export interface TaskInputSummary {
  bundle_id: string;
  bundle_path: string;
  bundle_sha256: string;
  gaps_count: number;
  degraded: boolean;
}

export interface TaskDocument {
  schema: 'aitest/task@1';
  task_id: string;
  project_id: string;
  created_at: string;
  updated_at: string;
  state: TaskState;
  status_reason?: string;
  goal: string;
  autonomy: 'L1' | 'L2' | 'L3';
  input: TaskInputSummary;
  stages: Record<string, StageRecord>;
  gates: GateRecord[];
  approvals: ApprovalRecord[];
  budgets: TaskBudgetSnapshot;
  retries: RetriesSnapshot;
  artifacts: Record<string, string | undefined>;
  blockers: Blocker[];
  /** 当前待人工确认项；state=AWAITING_CONFIRMATION 时用于 status/resume 结构化返回。 */
  pending_approvals?: string[];
  checkpoint?: TaskCheckpointRef;
  knowledge: { hits: unknown[]; stale: unknown[]; updated: unknown[] };
  cleanup?: CleanupSummary;
  cancellation?: TaskCancellation;
  version: {
    tool_version: string;
    contract_version: 'contract-v1' | 'contract-v2';
    prompt_version: string;
    model: string | null;
    backend: 'multica-agent' | 'http' | 'mock';
    tool_build?: ToolBuildInfo;
  };
}

export interface TaskPaths {
  dir: string;
  taskJson: string;
  checkpoint: string;
  inputBundle: string;
  systemModel: string;
  testPlan: string;
  casesDraft: string;
  validation: string;
  approvals: string;
  runs: string;
  verdicts: string;
  evidence: string;
  delivery: string;
  brainCalls: string;
  cleanupLedger: string;
}

export interface TaskListOptions {
  status?: TaskState;
  limit?: number;
  cursor?: string;
  sort?: 'created_at:desc' | 'created_at:asc';
}

export interface TaskListItem {
  task_id: string;
  state: TaskState;
  goal: string;
  created_at: string;
  updated_at: string;
  autonomy: 'L1' | 'L2' | 'L3';
}

export interface TaskListResult {
  items: TaskListItem[];
  next_cursor: string | null;
}

export interface TaskStatusData {
  task_id: string;
  state: TaskState;
  status_reason: string | null;
  autonomy: 'L1' | 'L2' | 'L3';
  gates: GateRecord[];
  approvals: ApprovalRecord[];
  budgets: TaskBudgetSnapshot;
  blockers: Blocker[];
  artifacts: Record<string, string | undefined>;
  next_action: TaskNextAction;
  pending_approvals?: string[];
}

function invalidTaskId(taskId: string): V1Error {
  return new V1Error('USAGE', `任务 ID 不合法：${taskId}`, {
    reasonCode: 'invalid_argument',
    hint: '任务 ID 只能包含字母、数字、点、下划线和短横线，且以字母或数字开头',
  });
}

export function assertValidTaskId(taskId: string): void {
  if (!TASK_ID_PATTERN.test(taskId) || taskId.includes('..')) {
    throw invalidTaskId(taskId);
  }
}

export function projectTasksDir(projectDir: string): string {
  return path.join(path.resolve(projectDir), 'tasks');
}

function locationPointerFile(projectDir: string, taskId: string): string {
  return path.join(projectTasksDir(projectDir), '.locations', `${taskId}.json`);
}

/** 记录非默认目录下的任务位置，使后续 status/resume/confirm 仍能按任务 ID 定位。 */
export function registerTaskLocation(projectDir: string, taskId: string, taskDir: string): void {
  assertValidTaskId(taskId);
  const resolved = path.resolve(taskDir);
  const defaultDir = path.join(projectTasksDir(projectDir), taskId);
  if (resolved === defaultDir) {
    return;
  }
  writeJsonFile(locationPointerFile(projectDir, taskId), {
    task_id: taskId,
    task_dir: resolved,
  });
}

export function taskDirOf(projectDir: string, taskId: string): string {
  assertValidTaskId(taskId);
  const tasksDir = projectTasksDir(projectDir);
  const dir = path.join(tasksDir, taskId);
  if (path.dirname(dir) !== tasksDir) {
    throw invalidTaskId(taskId);
  }
  const pointer = readJsonFileOptional<{ task_dir?: unknown }>(
    locationPointerFile(projectDir, taskId),
  );
  if (pointer && typeof pointer.task_dir === 'string' && pointer.task_dir.trim() !== '') {
    return pointer.task_dir;
  }
  return dir;
}

export function taskPaths(projectDir: string, taskId: string): TaskPaths {
  const dir = taskDirOf(projectDir, taskId);
  return {
    dir,
    taskJson: path.join(dir, 'task.json'),
    checkpoint: path.join(dir, 'checkpoint.json'),
    inputBundle: path.join(dir, 'input-bundle.yaml'),
    systemModel: path.join(dir, 'system-model.json'),
    testPlan: path.join(dir, 'test-plan.yaml'),
    casesDraft: path.join(dir, 'cases', 'draft'),
    validation: path.join(dir, 'validation'),
    approvals: path.join(dir, 'approvals'),
    runs: path.join(dir, 'runs'),
    verdicts: path.join(dir, 'verdicts'),
    evidence: path.join(dir, 'evidence'),
    delivery: path.join(dir, 'delivery'),
    brainCalls: path.join(dir, 'brain', 'calls'),
    cleanupLedger: path.join(dir, 'cleanup-ledger.json'),
  };
}

export function generateTaskId(now: Date, seed: string): string {
  const stamp = now.toISOString().slice(0, 10).replace(/-/g, '');
  return `task-${stamp}-${shortHash8(seed)}`;
}

function pendingStage(): StageRecord {
  return { status: 'pending', attempts: 0, artifact_refs: [] };
}

export interface CreateTaskDocumentParams {
  taskId: string;
  projectId: string;
  goal: string;
  autonomy: 'L1' | 'L2' | 'L3';
  input: TaskInputSummary;
  config: ConfigV1;
  model: string | null;
  now: Date;
}

export function createTaskDocument(params: CreateTaskDocumentParams): TaskDocument {
  assertValidTaskId(params.taskId);
  const timestamp = nowIso(params.now);
  const stages: Record<string, StageRecord> = {};
  for (const name of STAGE_NAMES) {
    stages[name] = pendingStage();
  }
  return {
    schema: 'aitest/task@1',
    task_id: params.taskId,
    project_id: params.projectId,
    created_at: timestamp,
    updated_at: timestamp,
    state: 'CREATED',
    goal: params.goal,
    autonomy: params.autonomy,
    input: params.input,
    stages,
    gates: [],
    approvals: [],
    budgets: initialBudgets(params.config),
    retries: initialRetries(params.config),
    artifacts: { input_bundle: params.input.bundle_path },
    blockers: [],
    knowledge: { hits: [], stale: [], updated: [] },
    version: {
      tool_version: TOOL_VERSION,
      contract_version: CONTRACT_VERSION,
      prompt_version: params.config.brain.prompt_version,
      model: params.model,
      backend: params.config.brain.backend,
      tool_build: toolBuildInfo(),
    },
  };
}

export function saveTaskDocument(projectDir: string, doc: TaskDocument): void {
  const validation = validateWithSchema('task-state', doc);
  if (!validation.valid) {
    throw new V1Error('CONFIG', '任务状态文档不符合 aitest/task@1 约束', {
      reasonCode: 'schema_invalid',
      details: { errors: validation.errors },
    });
  }
  writeJsonFile(taskPaths(projectDir, doc.task_id).taskJson, doc);
}

export function loadTaskDocument(projectDir: string, taskId: string): TaskDocument {
  const file = taskPaths(projectDir, taskId).taskJson;
  const doc = readJsonFileOptional<TaskDocument>(file);
  if (!doc) {
    throw new V1Error('NOT_FOUND', `任务不存在：${taskId}`, {
      reasonCode: 'task_not_found',
      hint: '用 aitest task list 查看现有任务',
    });
  }
  if (doc.schema !== 'aitest/task@1') {
    throw new V1Error('CONFIG', `任务文档 schema 不正确：${taskId}`, {
      reasonCode: 'schema_invalid',
      details: { file, schema: doc.schema },
    });
  }
  return doc;
}

export function taskExists(projectDir: string, taskId: string): boolean {
  return exists(taskPaths(projectDir, taskId).taskJson);
}

export function updateStage(
  doc: TaskDocument,
  stage: StageName,
  update: Partial<StageRecord>,
): StageRecord {
  const current = doc.stages[stage] ?? pendingStage();
  const next: StageRecord = { ...current, ...update };
  doc.stages[stage] = next;
  return next;
}

export function recordGate(
  doc: TaskDocument,
  gate: {
    gate_id: string;
    name: string;
    status: GateRecord['status'];
    checked_at?: string;
    details?: unknown;
  },
): GateRecord {
  const record: GateRecord = {
    gate_id: gate.gate_id,
    name: gate.name,
    status: gate.status,
    ...(gate.checked_at ? { checked_at: gate.checked_at } : {}),
    ...(gate.details !== undefined ? { details: gate.details } : {}),
  };
  const index = doc.gates.findIndex((item) => item.gate_id === gate.gate_id);
  if (index >= 0) {
    doc.gates[index] = record;
  } else {
    doc.gates.push(record);
  }
  return record;
}

export function ensureTaskDirs(projectDir: string, taskId: string): TaskPaths {
  const paths = taskPaths(projectDir, taskId);
  for (const dir of [
    paths.dir,
    paths.casesDraft,
    paths.validation,
    paths.approvals,
    paths.runs,
    paths.verdicts,
    paths.evidence,
    paths.delivery,
    paths.brainCalls,
  ]) {
    ensureDir(dir);
  }
  return paths;
}

function decodeCursor(cursor: string): { created_at: string; task_id: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(cursor, 'base64').toString('utf8')) as unknown;
  } catch {
    throw new V1Error('USAGE', '分页游标不合法', { reasonCode: 'invalid_argument' });
  }
  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    Array.isArray(parsed) ||
    typeof (parsed as Record<string, unknown>).created_at !== 'string' ||
    typeof (parsed as Record<string, unknown>).task_id !== 'string'
  ) {
    throw new V1Error('USAGE', '分页游标不合法', { reasonCode: 'invalid_argument' });
  }
  return parsed as { created_at: string; task_id: string };
}

function encodeCursor(item: TaskListItem): string {
  return Buffer.from(
    JSON.stringify({ created_at: item.created_at, task_id: item.task_id }),
    'utf8',
  ).toString('base64');
}

function compareTasks(
  left: { created_at: string; task_id: string },
  right: { created_at: string; task_id: string },
): number {
  if (left.created_at !== right.created_at) {
    return left.created_at < right.created_at ? -1 : 1;
  }
  if (left.task_id === right.task_id) {
    return 0;
  }
  return left.task_id < right.task_id ? -1 : 1;
}

function readTaskListItems(projectDir: string): TaskListItem[] {
  const tasksDir = projectTasksDir(projectDir);
  if (!isDirectory(tasksDir)) {
    return [];
  }
  const items: TaskListItem[] = [];
  const seen = new Set<string>();
  const safeDoc = (file: string): TaskDocument | undefined => {
    try {
      return readJsonFileOptional<TaskDocument>(file);
    } catch {
      return undefined;
    }
  };
  const pushDoc = (doc: TaskDocument | undefined): void => {
    if (!doc || doc.schema !== 'aitest/task@1' || seen.has(doc.task_id)) {
      return;
    }
    seen.add(doc.task_id);
    items.push({
      task_id: doc.task_id,
      state: doc.state,
      goal: doc.goal,
      created_at: doc.created_at,
      updated_at: doc.updated_at,
      autonomy: doc.autonomy,
    });
  };
  for (const entry of safeDirEntries(tasksDir)) {
    if (!entry.isDirectory()) {
      continue;
    }
    pushDoc(safeDoc(path.join(tasksDir, entry.name, 'task.json')));
  }
  const locationsDir = path.join(tasksDir, '.locations');
  for (const entry of safeDirEntries(locationsDir)) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) {
      continue;
    }
    let pointer: { task_dir?: unknown } | undefined;
    try {
      pointer = readJsonFileOptional<{ task_dir?: unknown }>(path.join(locationsDir, entry.name));
    } catch {
      pointer = undefined;
    }
    if (pointer && typeof pointer.task_dir === 'string') {
      pushDoc(safeDoc(path.join(pointer.task_dir, 'task.json')));
    }
  }
  return items;
}

function safeDirEntries(dir: string): Array<{ name: string; isDirectory: () => boolean; isFile: () => boolean }> {
  try {
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

export function listTaskDocuments(
  projectDir: string,
  options: TaskListOptions = {},
): TaskListResult {
  const limit = options.limit ?? 20;
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
    throw new V1Error('USAGE', 'limit 必须是 1–200 的整数', {
      reasonCode: 'invalid_argument',
    });
  }
  const sort = options.sort ?? 'created_at:desc';
  if (sort !== 'created_at:desc' && sort !== 'created_at:asc') {
    throw new V1Error('USAGE', `不支持的排序方式：${String(sort)}`, {
      reasonCode: 'invalid_argument',
    });
  }
  const cursor = options.cursor ? decodeCursor(options.cursor) : undefined;
  const direction = sort === 'created_at:asc' ? 1 : -1;
  let items = readTaskListItems(projectDir);
  if (options.status !== undefined) {
    items = items.filter((item) => item.state === options.status);
  }
  items.sort((left, right) => direction * compareTasks(left, right));
  if (cursor) {
    items = items.filter((item) => direction * compareTasks(item, cursor) > 0);
  }
  const page = items.slice(0, limit);
  const hasMore = items.length > limit;
  const last = page[page.length - 1];
  return {
    items: page,
    next_cursor: hasMore && last ? encodeCursor(last) : null,
  };
}

export function taskStatusData(doc: TaskDocument): TaskStatusData {
  const pending = doc.pending_approvals;
  const nextAction =
    doc.state === 'AWAITING_CONFIRMATION' && Array.isArray(pending) && pending.length === 0
      ? 'continue'
      : nextActionForTaskState(doc.state);
  return {
    task_id: doc.task_id,
    state: doc.state,
    status_reason: doc.status_reason ?? null,
    autonomy: doc.autonomy,
    gates: doc.gates,
    approvals: doc.approvals,
    budgets: doc.budgets,
    blockers: doc.blockers,
    artifacts: doc.artifacts,
    next_action: nextAction,
    ...(pending !== undefined ? { pending_approvals: pending } : {}),
  };
}
