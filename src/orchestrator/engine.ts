import fs from 'node:fs';
import path from 'node:path';

import YAML from 'yaml';

import { createBrainAdapter } from '../brain/index.js';
import { BrainBudget, budgetLimitsFromConfig } from '../brain/budget.js';
import {
  FileBrainCallRecorder,
  type BrainCallRecorder,
  type BrainCallRecord,
} from '../brain/recorder.js';
import {
  defaultConfigV1,
  parseConfigV1,
  loadConfigV1,
  type LoadedConfigV1,
} from '../contracts/config.js';
import type { ErrorCodeV1 } from '../contracts/errorRegistry.js';
import {
  captureStorageStateBaseline,
  restoreStorageStateBaseline,
  type StorageStateBaseline,
} from './storageIsolation.js';
import { V1Error, toV1Error } from '../contracts/errors.js';
import { validateWithSchema } from '../contracts/loader.js';
import { buildCapabilityTable, type CapabilityTableView } from '../plan/capability.js';
import type {
  BrainAdapter,
  CleanupSummary,
  ConfigV1,
  Gap,
  InputBundle,
  SystemModel as ContractSystemModel,
  TestCaseV1,
  TestPlan,
  Verdict,
  WriteApproval,
} from '../contracts/types.js';
import { AuditLog } from '../core/audit.js';
import { openSession, type BrowserSession } from '../core/browser.js';
import { normalizeBlocker } from '../core/blocked.js';
import { PlaywrightCaseDriver } from '../core/caseDriver.js';
import { errorMessage } from '../core/errors.js';
import {
  ensureDir,
  exists,
  nowIso,
  readJsonFileOptional,
  relativePosix,
  sha256File,
  writeJsonFile,
} from '../core/fsx.js';
import { requireEnvironment, resolveEnvironmentSpec } from '../core/project.js';
import { normalizeIntake, type IntakeRequest, type IntakeResult } from '../intake/index.js';
import {
  CleanupLedger,
  executeTask,
  type DriverFactoryContext,
  type ExecutedCaseRecord,
  type TaskCaseDefinition,
  type TaskExecutionMode,
  type TaskExecutionResult,
  type WritePlanForContext,
  type WritePlanOutcome,
  type CleanupLedgerEntry,
  type CleanupResidue,
  writeWriteClosure,
  computeCleanupSummary,
} from '../execute/index.js';
import { effectiveCaseCapture, type CaseDriver } from '../core/caseRunner.js';
import { judgeCaseWithTriage } from '../judge/triage.js';
import type { Blocker, CaseDefinition, EnvironmentSpec, LoadedProject, RunResult } from '../types.js';
import {
  caseApprovalRecord,
  createPlanApproval,
  createTaskCaseConfirmation,
  isAutoPlanApprovalRef,
  createWriteApproval,
  planApprovalRecord,
  planHashOf,
  upsertApprovalRecord,
  verifyCaseConfirmation,
  verifyPlanApproval,
  verifyWriteApproval,
  writeApprovalRecord,
  writeAutoCaseConfirmation,
} from './approvals.js';
import {
  blockingQuestions,
  decideCaseConfirmation,
  decidePlanApproval,
  isAutonomyLevel,
  isWriteCase,
  resolveAutonomyLevel,
  type AutonomyLevel,
} from './autonomy.js';
import {
  applyCheckpointRef,
  readCheckpointDocument,
  verifyCheckpoint,
  writeCheckpoint,
  type CheckpointCaseRecord,
} from './checkpoint.js';
import {
  GATE_DEFS,
  evaluateCaseStaticGate,
  evaluateModelGate,
  evaluatePlanGate,
  evaluateVerdictGate,
  gateFailureError,
  validateInputReady,
} from './gates.js';
import { acquireTaskLock } from './lock.js';
import {
  assertResumableCancelPrerequisites,
  cancelRequestPath,
  clearCancelRequest,
  hasActiveExecutor,
  readCancelRequest,
  taskHasWriteCases,
  writeCancelRequest,
} from './cancelRequest.js';
import { buildCaseStaticGateOptions } from '../design/traceability.js';
import {
  defaultDeliverStage,
  defaultDesignStage,
  defaultOptionalModuleLoader,
  defaultPlanStage,
  defaultUnderstandStage,
  type DeliverStageOutcome,
  type DesignStageOutcome,
  type OptionalModuleLoader,
  type OrchestratorStageHandlers,
  type PlanStageOutcome,
  type UnderstandStageOutcome,
} from './stages.js';
import {
  RESUMABLE_STATES,
  assertTransition,
  exitCodeForTaskState,
  isTerminalState,
  nextActionForTaskState,
  type TaskNextAction,
  type TaskState,
} from './stateMachine.js';
import {
  STAGE_NAMES,
  createTaskDocument,
  ensureTaskDirs,
  generateTaskId,
  listTaskDocuments,
  loadTaskDocument,
  portableTaskPath,
  recordGate,
  resolveTaskStoredPath,
  registerTaskLocation,
  saveTaskDocument,
  taskDirOf,
  taskExists,
  taskPaths,
  taskStatusData,
  updateStage,
  type StageName,
  type TaskDocument,
  type TaskListItem,
  type TaskListResult,
  type TaskPaths,
  type TaskStatusData,
} from './taskStore.js';
import { budgetFromSnapshot } from './budgets.js';

const TASK_CASE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const FAIL_ON_VALUES: readonly Verdict['status'][] = ['fail', 'blocked', 'unverified'];
const TERMINAL_FAIL_STATES = new Set<TaskState>(['CANCELLED', 'FAILED']);

export interface OrchestratorDeps {
  adapter?: BrainAdapter;
  stages?: Partial<OrchestratorStageHandlers>;
  moduleLoader?: OptionalModuleLoader;
  driver?: CaseDriver;
  createDriver?: (context: DriverFactoryContext) => CaseDriver | Promise<CaseDriver>;
  disposeDriver?: (driver: CaseDriver, context: DriverFactoryContext) => void | Promise<void>;
  writePlanFor?: (
    definition: TaskCaseDefinition,
    caseIndex: number,
    context?: WritePlanForContext,
  ) => WritePlanOutcome | Promise<WritePlanOutcome>;
  env?: NodeJS.ProcessEnv;
  now?: () => Date;
  timeoutMs?: number;
  headed?: boolean;
  sleep?: (ms: number) => Promise<void>;
  /** 取消/恢复时对未清理写条目的清理执行器；未提供时如实记为残留。 */
  cleanupPendingWrite?: (
    entry: CleanupLedgerEntry,
  ) => Promise<{ ok: boolean; message?: string }> | { ok: boolean; message?: string };
}

export interface TaskStartOptions {
  project: LoadedProject;
  bundlePath: string;
  configPath?: string;
  autonomy?: AutonomyLevel;
  outDir?: string;
  dryRun?: boolean;
  failOn?: Verdict['status'][];
}

export interface TaskResumeOptions {
  project: LoadedProject;
  taskId: string;
  failOn?: Verdict['status'][];
}

export interface TaskConfirmOptions {
  project: LoadedProject;
  taskId: string;
  scope: 'plan' | 'cases' | 'write';
  caseIds?: string[];
  all?: boolean;
  approvalRef?: string;
  by: string;
  note?: string;
  acceptMigration?: boolean;
}

export interface TaskCancelOptions {
  project: LoadedProject;
  taskId: string;
  reason?: string;
  resumable?: boolean;
}

export interface TaskRunOutcome {
  task_id: string;
  task_dir: string;
  state: TaskState;
  gaps: Gap[];
  blockers: Blocker[];
  artifacts: Record<string, string | undefined>;
  next_action: TaskNextAction;
  pending_approvals?: string[];
  warnings?: string[];
  verdicts?: Verdict[];
}

export interface TaskConfirmOutcome {
  task_id: string;
  approval_type: 'plan' | 'cases' | 'write';
  confirmation_refs: string[];
  approval: unknown;
  state: TaskState;
  next_action: TaskNextAction;
}

export interface TaskCancelOutcome {
  task_id: string;
  state: 'CANCELLED' | 'BLOCKED' | 'CANCEL_REQUESTED';
  cleanup: {
    attempted: boolean;
    ok: boolean;
    residue: CleanupResidue[];
  };
  cancellation?: {
    requested: boolean;
    mode: 'cancel' | 'resumable';
    request_ref?: string;
  };
  cleanup_summary?: CleanupSummary;
}

interface RunContext {
  project: LoadedProject;
  projectDir: string;
  taskDir: string;
  paths: TaskPaths;
  doc: TaskDocument;
  config: ConfigV1;
  bundle: InputBundle;
  adapter: BrainAdapter;
  autonomy: AutonomyLevel;
  deps: OrchestratorDeps;
  nowFn: () => Date;
  moduleLoader: OptionalModuleLoader;
  brainBudget?: BrainBudget;
  brainRecorder?: CountingBrainCallRecorder;
  warnings: string[];
  model?: ContractSystemModel;
  plan?: TestPlan;
  cases?: TestCaseV1[];
  caseFiles?: Record<string, string>;
  records?: ExecutedCaseRecord[];
  verdicts?: Verdict[];
  resumeInfo?: {
    resumed_at: string;
    completed_before: number;
    remaining_cases: string[];
  };
}

function stamp(context: RunContext): string {
  return nowIso(context.nowFn());
}

function relOf(context: RunContext, absolute: string): string {
  return portableTaskPath(context.projectDir, context.paths.dir, path.resolve(absolute));
}

class CountingBrainCallRecorder implements BrainCallRecorder {
  readonly delegate: BrainCallRecorder;
  retries: number;

  constructor(delegate: BrainCallRecorder, initialRetries = 0) {
    this.delegate = delegate;
    this.retries = initialRetries;
  }

  record(entry: BrainCallRecord): void {
    if (entry.meta.attempt > 1 || entry.request.metadata.retry_of !== undefined) {
      this.retries += 1;
    }
    this.delegate.record(entry);
  }
}

function displayTaskDir(projectDir: string, taskDir: string): string {
  const relative = relativePosix(projectDir, taskDir);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    return taskDir;
  }
  return relative;
}

function writeTextAtomic(file: string, content: string): void {
  ensureDir(path.dirname(file));
  const temporary = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(temporary, content, 'utf8');
  fs.renameSync(temporary, file);
}

function loadBundleFile(file: string): InputBundle {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    throw new V1Error('INPUT_INVALID', `无法读取 InputBundle：${file}`, {
      reasonCode: 'material_unreadable',
      details: { cause: errorMessage(error) },
    });
  }
  let parsed: unknown;
  try {
    parsed = file.toLowerCase().endsWith('.json') ? JSON.parse(text) : YAML.parse(text);
  } catch (error) {
    throw new V1Error('INPUT_INVALID', `InputBundle 解析失败：${file}`, {
      reasonCode: 'validation_failed',
      details: { cause: errorMessage(error) },
    });
  }
  const validation = validateWithSchema('input-bundle', parsed);
  if (!validation.valid) {
    throw new V1Error('INPUT_INVALID', 'InputBundle 不符合契约 Schema', {
      reasonCode: 'validation_failed',
      details: { errors: validation.errors },
    });
  }
  return parsed as InputBundle;
}

function loadConfigForStart(projectDir: string, configPath?: string): LoadedConfigV1 {
  if (!configPath) {
    return loadConfigV1(projectDir);
  }
  const file = path.resolve(configPath);
  if (!exists(file)) {
    throw new V1Error('CONFIG', `配置文件不存在：${file}`, {
      reasonCode: 'validation_failed',
    });
  }
  let parsed: unknown;
  try {
    parsed = YAML.parse(fs.readFileSync(file, 'utf8')) as unknown;
  } catch (error) {
    throw new V1Error('CONFIG', `配置文件解析失败：${file}`, {
      reasonCode: 'validation_failed',
      details: { cause: errorMessage(error) },
    });
  }
  const { config, warnings } = parseConfigV1(parsed);
  return { config, warnings, path: file, defaultsApplied: false };
}

export function parseFailOn(raw?: string): Verdict['status'][] {
  if (raw === undefined || raw.trim() === '') {
    return [];
  }
  const result = new Set<Verdict['status']>();
  for (const token of raw.split(',')) {
    const value = token.trim();
    if (value === '') {
      continue;
    }
    if (!(FAIL_ON_VALUES as readonly string[]).includes(value)) {
      throw new V1Error('USAGE', `--fail-on 取值不合法：${value}`, {
        reasonCode: 'invalid_argument',
        hint: '可选值：fail、blocked、unverified（逗号分隔可组合）',
      });
    }
    result.add(value as Verdict['status']);
  }
  if (result.size === 0) {
    throw new V1Error('USAGE', '--fail-on 至少需要一个取值', {
      reasonCode: 'invalid_argument',
    });
  }
  return [...result];
}

function blockerOfError(error: V1Error): Blocker {
  const category = error.details?.category;
  const validCategory =
    category === 'tool' ||
    category === 'environment' ||
    category === 'data' ||
    category === 'irreversible'
      ? category
      : undefined;
  const blockerCategory = validCategory ?? 'tool';
  return normalizeBlocker({
    code: `blocked:${blockerCategory}`,
    category: blockerCategory,
    ...(error.reasonCode ? { reason_code: error.reasonCode } : {}),
    message: error.message,
    ...(error.hint ? { hint: error.hint } : {}),
  });
}

type BlockableContext = Pick<RunContext, 'doc' | 'projectDir' | 'nowFn' | 'paths'>;

function blockFromError(context: BlockableContext, error: unknown): never {
  const v1 = toV1Error(error);
  const next: TaskState = v1.code === ('FAILED' satisfies ErrorCodeV1) ? 'FAILED' : 'BLOCKED';
  const from = context.doc.state;
  if (from !== next) {
    assertTransition(from, next);
    context.doc.state = next;
  }
  context.doc.blockers.push(blockerOfError(v1));
  delete context.doc.pending_approvals;
  context.doc.status_reason = v1.message;
  context.doc.updated_at = nowIso(context.nowFn());
  saveTaskDocument(context.projectDir, context.doc);
  throw v1;
}

function startStage(context: RunContext, stage: StageName): void {
  const current = context.doc.stages[stage];
  updateStage(context.doc, stage, {
    status: 'running',
    started_at: stamp(context),
    attempts: (current?.attempts ?? 0) + 1,
  });
  context.doc.updated_at = stamp(context);
}

function finishStage(
  context: RunContext,
  stage: StageName,
  status: 'done' | 'failed' | 'blocked' | 'skipped',
  artifactRefs: string[] = [],
): void {
  updateStage(context.doc, stage, {
    status,
    finished_at: stamp(context),
    ...(artifactRefs.length > 0 ? { artifact_refs: artifactRefs } : {}),
  });
  context.doc.updated_at = stamp(context);
}

function gateRecord(
  context: RunContext,
  gateId: keyof typeof GATE_DEFS,
  status: 'passed' | 'failed',
  details?: unknown,
): void {
  const def = GATE_DEFS[gateId];
  recordGate(context.doc, {
    gate_id: def.gate_id,
    name: def.name,
    status,
    checked_at: stamp(context),
    ...(details !== undefined ? { details } : {}),
  });
}

function markGatePending(
  context: RunContext,
  gateId: keyof typeof GATE_DEFS,
  details?: unknown,
): void {
  const def = GATE_DEFS[gateId];
  recordGate(context.doc, {
    gate_id: def.gate_id,
    name: def.name,
    status: 'pending',
    checked_at: stamp(context),
    ...(details !== undefined ? { details } : {}),
  });
  context.doc.updated_at = stamp(context);
}

function setState(
  context: RunContext,
  next: TaskState,
  statusReason?: string,
): void {
  if (context.doc.state !== next) {
    assertTransition(context.doc.state, next);
    context.doc.state = next;
  }
  if (statusReason !== undefined) {
    context.doc.status_reason = statusReason;
  } else {
    delete context.doc.status_reason;
  }
  if (next !== 'AWAITING_CONFIRMATION') {
    delete context.doc.pending_approvals;
  }
  context.doc.updated_at = stamp(context);
  saveTaskDocument(context.projectDir, context.doc);
}

function rememberPending(context: RunContext, pending: readonly string[]): void {
  context.doc.pending_approvals = [...pending];
}

function syncBrainUsage(context: RunContext): void {
  if (context.brainBudget) {
    const snapshot = context.brainBudget.snapshot();
    context.doc.budgets.brain_calls.used = snapshot.calls;
    context.doc.budgets.tokens.used = snapshot.tokens;
    context.doc.budgets.cost_usd.used = snapshot.cost_usd;
  }
  if (context.brainRecorder) {
    context.doc.retries.brain.used = context.brainRecorder.retries;
  }
  context.doc.updated_at = stamp(context);
  saveTaskDocument(context.projectDir, context.doc);
}

function listYamlFiles(dir: string): string[] {
  if (!exists(dir)) {
    return [];
  }
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith('.yaml'))
      .map((entry) => path.join(dir, entry.name))
      .sort();
  } catch {
    return [];
  }
}

function listJsonFiles(dir: string): string[] {
  if (!exists(dir)) {
    return [];
  }
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
      .map((entry) => path.join(dir, entry.name))
      .sort();
  } catch {
    return [];
  }
}

function collectTreeFiles(dir: string): string[] {
  if (!exists(dir)) {
    return [];
  }
  const files: string[] = [];
  const visit = (current: string): void => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const absolute = path.join(current, entry.name);
      if (entry.isDirectory()) {
        visit(absolute);
      } else if (entry.isFile()) {
        files.push(absolute);
      }
    }
  };
  try {
    visit(dir);
  } catch {
    return files;
  }
  return files.sort();
}

function runResultFiles(context: RunContext): string[] {
  if (!exists(context.paths.runs)) {
    return [];
  }
  const files: string[] = [];
  try {
    for (const entry of fs.readdirSync(context.paths.runs, { withFileTypes: true })) {
      if (!entry.isDirectory()) {
        continue;
      }
      const file = path.join(context.paths.runs, entry.name, 'result.json');
      if (exists(file)) {
        files.push(file);
      }
    }
  } catch {
    return files;
  }
  return files.sort();
}

function taskArtifactPaths(context: RunContext, extra: string[] = []): string[] {
  const paths: string[] = [
    context.paths.inputBundle,
    context.paths.systemModel,
    context.paths.testPlan,
  ];
  paths.push(...runResultFiles(context));
  paths.push(...listYamlFiles(context.paths.casesDraft));
  paths.push(...listJsonFiles(context.paths.verdicts));
  paths.push(...collectTreeFiles(context.paths.delivery));
  paths.push(...extra);
  return paths.filter((file) => exists(file));
}

function currentLedgerCursor(context: RunContext): number {
  const snapshot = readJsonFileOptional<{ entries?: unknown[] }>(context.paths.cleanupLedger);
  return Array.isArray(snapshot?.entries) ? snapshot.entries.length : 0;
}

function writeTaskCheckpoint(
  context: RunContext,
  lastSafeState: TaskState,
  extras: {
    artifactPaths?: string[];
    completedCaseIds?: string[];
    executedCases?: CheckpointCaseRecord[];
    writeLedgerCursor?: number;
  } = {},
): void {
  const checkpoint = writeCheckpoint({
    projectDir: context.projectDir,
    taskDir: context.paths.dir,
    taskId: context.doc.task_id,
    lastSafeState,
    artifactPaths: taskArtifactPaths(context, extras.artifactPaths ?? []),
    ...(extras.completedCaseIds ? { completedCaseIds: extras.completedCaseIds } : {}),
    ...(extras.executedCases ? { executedCases: extras.executedCases } : {}),
    writeLedgerCursor: extras.writeLedgerCursor ?? currentLedgerCursor(context),
    budget: context.doc.budgets,
    now: context.nowFn(),
  });
  applyCheckpointRef(context.doc, context.projectDir, checkpoint, context.paths.dir);
  context.doc.updated_at = stamp(context);
  saveTaskDocument(context.projectDir, context.doc);
}

function parseTaskPlan(context: RunContext): TestPlan | undefined {
  if (!exists(context.paths.testPlan)) {
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = YAML.parse(fs.readFileSync(context.paths.testPlan, 'utf8')) as unknown;
  } catch (error) {
    throw new V1Error('CONFIG', '测试计划文件解析失败', {
      reasonCode: 'schema_invalid',
      details: { cause: errorMessage(error) },
    });
  }
  const validation = validateWithSchema('test-plan', parsed);
  if (!validation.valid) {
    throw new V1Error('CONFIG', '测试计划文件不符合 Schema', {
      reasonCode: 'schema_invalid',
      details: { errors: validation.errors },
    });
  }
  return parsed as TestPlan;
}

function requirePlan(context: RunContext): TestPlan {
  if (context.plan) {
    return context.plan;
  }
  const plan = parseTaskPlan(context);
  if (!plan) {
    throw new V1Error('CONFIG', '任务缺少测试计划（test-plan.yaml）', {
      reasonCode: 'schema_invalid',
    });
  }
  context.plan = plan;
  return plan;
}

function parseTaskModel(context: RunContext): ContractSystemModel | undefined {
  if (!exists(context.paths.systemModel)) {
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(context.paths.systemModel, 'utf8')) as unknown;
  } catch (error) {
    throw new V1Error('CONFIG', '系统模型文件解析失败', {
      reasonCode: 'schema_invalid',
      details: { cause: errorMessage(error) },
    });
  }
  return parsed as ContractSystemModel;
}

function requireModel(context: RunContext): ContractSystemModel {
  if (context.model) {
    return context.model;
  }
  const model = parseTaskModel(context);
  if (!model) {
    throw new V1Error('CONFIG', '任务缺少系统模型（system-model.json）', {
      reasonCode: 'schema_invalid',
    });
  }
  context.model = model;
  return model;
}

function loadTaskCases(context: RunContext): {
  cases: TestCaseV1[];
  files: Record<string, string>;
} {
  const cases: TestCaseV1[] = [];
  const files: Record<string, string> = {};
  for (const file of listYamlFiles(context.paths.casesDraft)) {
    let parsed: unknown;
    try {
      parsed = YAML.parse(fs.readFileSync(file, 'utf8')) as unknown;
    } catch (error) {
      throw new V1Error('CONFIG', `用例文件解析失败：${path.basename(file)}`, {
        reasonCode: 'schema_invalid',
        details: { cause: errorMessage(error) },
      });
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new V1Error('CONFIG', `用例文件不是对象：${path.basename(file)}`, {
        reasonCode: 'schema_invalid',
      });
    }
    const candidate = parsed as TestCaseV1;
    if (typeof candidate.id !== 'string') {
      throw new V1Error('CONFIG', `用例文件缺少 id：${path.basename(file)}`, {
        reasonCode: 'schema_invalid',
      });
    }
    cases.push(candidate);
    files[candidate.id] = relOf(context, file);
  }
  context.cases = cases;
  context.caseFiles = files;
  return { cases, files };
}

function readVerdictFiles(dir: string): Verdict[] {
  const verdicts: Verdict[] = [];
  for (const file of listJsonFiles(dir)) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
    } catch (error) {
      throw new V1Error('CONFIG', `判定文件解析失败：${path.basename(file)}`, {
        reasonCode: 'schema_invalid',
        details: { cause: errorMessage(error) },
      });
    }
    const validation = validateWithSchema('verdict', parsed);
    if (!validation.valid) {
      throw new V1Error('CONFIG', `判定文件不符合 Schema：${path.basename(file)}`, {
        reasonCode: 'schema_invalid',
        details: { errors: validation.errors },
      });
    }
    verdicts.push(parsed as Verdict);
  }
  return verdicts;
}

function loadVerdictFiles(context: RunContext): Verdict[] {
  const verdicts = readVerdictFiles(context.paths.verdicts);
  context.verdicts = verdicts;
  return verdicts;
}

function loadExecutedRecords(context: RunContext): ExecutedCaseRecord[] {
  const checkpoint = readCheckpointDocument(context.paths.dir);
  const cases = context.cases ?? loadTaskCases(context).cases;
  const byId = new Map(cases.map((candidate) => [candidate.id, candidate]));
  const records: ExecutedCaseRecord[] = [];
  for (const entry of checkpoint?.executed_cases ?? []) {
    const runDir = resolveTaskStoredPath(context.projectDir, context.paths.dir, entry.run_dir);
    const runFile = path.join(runDir, 'result.json');
    const run = readJsonFileOptional<RunResult>(runFile);
    if (!run) {
      throw new V1Error('CONFIG', `断点引用的运行结果缺失：${entry.run_id}`, {
        reasonCode: 'checkpoint_mismatch',
        details: { run_dir: entry.run_dir },
      });
    }
    const definition = byId.get(entry.case_id);
    if (!definition) {
      throw new V1Error('CONFIG', `断点引用的用例缺失：${entry.case_id}`, {
        reasonCode: 'checkpoint_mismatch',
        details: { case_id: entry.case_id },
      });
    }
    records.push({
      case_id: entry.case_id,
      case_file: entry.case_file,
      case_definition: definition as unknown as TaskCaseDefinition,
      run_id: entry.run_id,
      run,
      run_dir: runDir,
      run_dir_relative: entry.run_dir,
      attempts: entry.attempts,
      retried: entry.retried,
      step_retries_used: entry.step_retries_used,
      capability_missing: [],
      route: entry.route,
      ledger_entries: [],
    });
  }
  context.records = records;
  return records;
}

function writeCaseDrafts(context: RunContext, cases: readonly TestCaseV1[]): void {
  ensureDir(context.paths.casesDraft);
  for (const existing of listYamlFiles(context.paths.casesDraft)) {
    fs.rmSync(existing, { force: true });
  }
  const files: Record<string, string> = {};
  for (const candidate of cases) {
    const id = typeof candidate.id === 'string' ? candidate.id : '';
    if (!TASK_CASE_ID_PATTERN.test(id)) {
      throw new V1Error('CONFIG', `用例 id 不合法：${String(candidate.id)}`, {
        reasonCode: 'validation_failed',
      });
    }
    const file = path.join(context.paths.casesDraft, `${id}.yaml`);
    writeTextAtomic(file, YAML.stringify(candidate, { lineWidth: 0 }));
    files[id] = relOf(context, file);
  }
  context.caseFiles = files;
}

function pendingReason(pending: readonly string[]): string {
  return `待人工确认：${pending.join(', ')}`;
}

function buildOutcome(
  context: RunContext,
  options: {
    pendingApprovals?: string[];
    nextActionOverride?: TaskNextAction;
    verdicts?: Verdict[];
  } = {},
): TaskRunOutcome {
  const pending =
    options.pendingApprovals ??
    (context.doc.state === 'AWAITING_CONFIRMATION' ? context.doc.pending_approvals : undefined);
  const nextAction =
    options.nextActionOverride ??
    (context.doc.state === 'AWAITING_CONFIRMATION' &&
    Array.isArray(pending) &&
    pending.length === 0
      ? 'continue'
      : nextActionForTaskState(context.doc.state));
  return {
    task_id: context.doc.task_id,
    task_dir: displayTaskDir(context.projectDir, context.paths.dir),
    state: context.doc.state,
    gaps: context.bundle?.gaps ?? [],
    blockers: context.doc.blockers,
    artifacts: context.doc.artifacts,
    next_action: nextAction,
    ...(pending && pending.length > 0 ? { pending_approvals: pending } : {}),
    ...(context.warnings.length > 0 ? { warnings: context.warnings } : {}),
    ...(options.verdicts ? { verdicts: options.verdicts } : {}),
  };
}

function applyFailOn(outcome: TaskRunOutcome, failOn: Verdict['status'][]): void {
  if (failOn.length === 0 || outcome.state !== 'COMPLETED') {
    return;
  }
  const matched = (outcome.verdicts ?? []).filter((verdict) => failOn.includes(verdict.status));
  if (matched.length === 0) {
    return;
  }
  throw new V1Error(
    'BLOCKED',
    `--fail-on 命中 ${matched.length} 条用例判定：${[...new Set(matched.map((item) => item.status))].join(', ')}`,
    {
      reasonCode: 'gate_failed',
      hint: '任务已完成交付，但命中 --fail-on 指定的判定状态',
      details: {
        fail_on: failOn,
        matched_cases: matched.map((item) => ({
          case_id: item.case_id,
          status: item.status,
          reason_code: item.reason_code,
        })),
        task_id: outcome.task_id,
        task_dir: outcome.task_dir,
      },
    },
  );
}

function buildContext(params: {
  project: LoadedProject;
  taskDir: string;
  doc: TaskDocument;
  config: ConfigV1;
  bundle: InputBundle;
  adapter: BrainAdapter;
  deps: OrchestratorDeps;
  nowFn: () => Date;
}): RunContext {
  const taskId = params.doc.task_id;
  const paths = taskPaths(params.project.dir, taskId);
  return {
    project: params.project,
    projectDir: path.resolve(params.project.dir),
    taskDir: path.resolve(params.taskDir),
    paths,
    doc: params.doc,
    config: params.config,
    bundle: params.bundle,
    adapter: params.adapter,
    autonomy: params.doc.autonomy,
    deps: params.deps,
    nowFn: params.nowFn,
    moduleLoader: params.deps.moduleLoader ?? defaultOptionalModuleLoader,
    warnings: [],
  };
}

interface AdapterResources {
  adapter: BrainAdapter;
  budget?: BrainBudget;
  recorder?: CountingBrainCallRecorder;
}

function createAdapterFor(
  projectDir: string,
  config: ConfigV1,
  taskDir: string,
  deps: OrchestratorDeps,
  nowFn: () => Date,
  budgets: TaskDocument['budgets'],
  retriesBrainUsed: number,
): AdapterResources {
  if (deps.adapter) {
    return { adapter: deps.adapter };
  }
  const budget = new BrainBudget(budgetLimitsFromConfig(config.brain.budget), {
    calls: budgets.brain_calls.used,
    tokens: budgets.tokens.used,
    cost_usd: budgets.cost_usd.used,
  });
  const recorder = new CountingBrainCallRecorder(
    new FileBrainCallRecorder({ taskDir }),
    retriesBrainUsed,
  );
  const adapter = createBrainAdapter(config.brain, {
    baseDir: projectDir,
    env: deps.env ?? process.env,
    recorder,
    budget,
    now: nowFn,
    ...(deps.sleep ? { sleep: deps.sleep } : {}),
  });
  return { adapter, budget, recorder };
}

async function runInputStages(
  context: RunContext,
  rawBundle: InputBundle,
  dryRun: boolean,
): Promise<TaskRunOutcome> {
  try {
    validateInputReady(rawBundle, { env: context.deps.env ?? process.env, baseDir: context.projectDir });
  } catch (error) {
    gateRecord(context, 'G1', 'failed', { error: errorMessage(error) });
    blockFromError(context, error);
  }
  gateRecord(context, 'G1', 'passed', {
    environments: Array.isArray(rawBundle.target?.environments)
      ? rawBundle.target.environments.length
      : 0,
  });
  setState(context, 'INTAKEN');
  startStage(context, 'intake');
  let intake: IntakeResult;
  try {
    intake = await normalizeIntake(rawBundle as unknown as IntakeRequest, {
      baseDir: context.projectDir,
      projectDir: context.projectDir,
      project: context.project,
      env: context.deps.env ?? process.env,
      now: context.nowFn(),
    });
  } catch (error) {
    gateRecord(context, 'G1', 'failed', { error: errorMessage(error) });
    recordGate(context.doc, {
      gate_id: 'G1b',
      name: 'InputGaps',
      status: 'failed',
      checked_at: stamp(context),
      details: { error: errorMessage(error) },
    });
    finishStage(context, 'intake', 'blocked');
    blockFromError(context, error);
  }
  writeTextAtomic(context.paths.inputBundle, YAML.stringify(intake.bundle, { lineWidth: 0 }));
  const bundleHash = sha256File(context.paths.inputBundle);
  context.bundle = intake.bundle;
  context.doc.goal = intake.bundle.task.goal;
  context.doc.input = {
    bundle_id: intake.bundle.bundle_id,
    bundle_path: relOf(context, context.paths.inputBundle),
    bundle_sha256: bundleHash,
    gaps_count: intake.gaps.length,
    degraded: intake.gaps.some((gap) => gap.severity === 'degrading'),
  };
  context.doc.artifacts.input_bundle = relOf(context, context.paths.inputBundle);
  gateRecord(context, 'G1', 'passed', {
    gaps: intake.gaps.length,
    blocking: 0,
  });
  recordGate(context.doc, {
    gate_id: 'G1b',
    name: 'InputGaps',
    status: 'passed',
    checked_at: stamp(context),
    details: { gaps: intake.gaps.length, blocking: 0 },
  });
  finishStage(context, 'intake', 'done', [
    relOf(context, context.paths.inputBundle),
    ...intake.artifacts,
  ]);
  context.doc.updated_at = stamp(context);
  saveTaskDocument(context.projectDir, context.doc);
  writeTaskCheckpoint(context, 'INTAKEN', {
    artifactPaths: intake.artifacts.map((item) => path.resolve(context.projectDir, item)),
  });
  if (dryRun) {
    return buildOutcome(context, { nextActionOverride: 'none' });
  }
  return continuePipeline(context);
}

async function runUnderstandStage(context: RunContext): Promise<void> {
  if (context.doc.state !== 'UNDERSTANDING') {
    setState(context, 'UNDERSTANDING');
  }
  startStage(context, 'understand');
  saveTaskDocument(context.projectDir, context.doc);
  const handler = context.deps.stages?.understand ?? defaultUnderstandStage;
  let outcome: UnderstandStageOutcome;
  try {
    outcome = await handler({
      bundle: context.bundle,
      adapter: context.adapter,
      config: context.config,
      taskId: context.doc.task_id,
      taskDir: context.paths.dir,
      now: context.nowFn(),
    });
  } catch (error) {
    syncBrainUsage(context);
    gateRecord(context, 'G2', 'failed', { error: errorMessage(error) });
    finishStage(context, 'understand', 'blocked');
    blockFromError(context, error);
  }
  syncBrainUsage(context);
  if (typeof outcome?.model !== 'object' || outcome.model === null) {
    gateRecord(context, 'G2', 'failed', { error: 'missing_model' });
    finishStage(context, 'understand', 'failed');
    blockFromError(
      context,
      new V1Error('FAILED', 'understand 阶段未返回系统模型', {
        reasonCode: 'internal_error',
      }),
    );
  }
  writeJsonFile(context.paths.systemModel, outcome.model);
  context.model = outcome.model;
  context.doc.artifacts.system_model = relOf(context, context.paths.systemModel);
  const gate = evaluateModelGate(outcome.model, {
    knownMaterialIds: new Set(context.bundle.materials.map((material) => material.material_id)),
  });
  if (!gate.passed) {
    gateRecord(context, 'G2', 'failed', { errors: gate.errors });
    finishStage(context, 'understand', 'failed', [relOf(context, context.paths.systemModel)]);
    blockFromError(
      context,
      gateFailureError('G2', gate.errors, 'brain_invalid_after_retries'),
    );
  }
  gateRecord(context, 'G2', 'passed', {
    pages: Array.isArray((outcome.model as unknown as Record<string, unknown>).pages)
      ? ((outcome.model as unknown as Record<string, unknown>).pages as unknown[]).length
      : 0,
  });
  finishStage(context, 'understand', 'done', [relOf(context, context.paths.systemModel)]);
  setState(context, 'MODEL_READY');
  writeTaskCheckpoint(context, 'MODEL_READY');
}

async function runPlanStage(
  context: RunContext,
): Promise<'complete' | 'awaiting'> {
  const model = requireModel(context);
  setState(context, 'PLANNING');
  startStage(context, 'plan');
  saveTaskDocument(context.projectDir, context.doc);
  const capabilityView = loadCapabilityTableView(context);
  const handler =
    context.deps.stages?.plan ?? ((input) => defaultPlanStage(input, context.moduleLoader));
  let outcome: PlanStageOutcome;
  try {
    outcome = await handler({
      bundle: context.bundle,
      model,
      adapter: context.adapter,
      config: context.config,
      taskId: context.doc.task_id,
      taskDir: context.paths.dir,
      now: context.nowFn(),
      capabilityTable: capabilityView,
    });
  } catch (error) {
    syncBrainUsage(context);
    gateRecord(context, 'G3', 'failed', { error: errorMessage(error) });
    finishStage(context, 'plan', 'blocked');
    blockFromError(context, error);
  }
  syncBrainUsage(context);
  const plan = outcome.plan;
  writeTextAtomic(context.paths.testPlan, YAML.stringify(plan, { lineWidth: 0 }));
  context.plan = plan;
  context.doc.artifacts.test_plan = relOf(context, context.paths.testPlan);
  const gate = evaluatePlanGate(plan, {
    acceptanceCriteria: (context.bundle.task.acceptance_criteria ?? []).map((item) => item.id),
    config: context.config,
    capabilityTable: capabilityView.names,
    capabilityTableEntries: capabilityView.entries,
  });
  if (!gate.passed) {
    gateRecord(context, 'G3', 'failed', { errors: gate.errors });
    finishStage(context, 'plan', 'failed', [relOf(context, context.paths.testPlan)]);
    const priority = [
      'plan_missing_oracle',
      'plan_uncovered_acceptance_criterion',
      'plan_write_out_of_phase',
      'plan_invalid_ref',
      'plan_incomplete',
    ];
    const reason =
      priority.find((code) => gate.errors.some((error) => error.code === code)) ??
      'plan_incomplete';
    blockFromError(context, gateFailureError('G3', gate.errors, reason));
  }
  const blocking = blockingQuestions(plan);
  if (blocking.length > 0) {
    gateRecord(context, 'G3', 'failed', {
      blocking_questions: blocking.map((item) => item.question_id),
    });
    finishStage(context, 'plan', 'blocked', [relOf(context, context.paths.testPlan)]);
    blockFromError(
      context,
      new V1Error('BLOCKED', `计划存在未回答的阻塞问题：${blocking.map((item) => item.question_id).join(', ')}`, {
        reasonCode: 'confirmation_required',
        hint: '由任务方回答阻塞问题后再继续；未回答前不得自动放行',
        details: { question_ids: blocking.map((item) => item.question_id) },
      }),
    );
  }
  gateRecord(context, 'G3', 'passed', {
    test_points: Array.isArray(plan.test_points) ? plan.test_points.length : 0,
  });
  finishStage(context, 'plan', 'done', [relOf(context, context.paths.testPlan)]);
  setState(context, 'PLAN_READY');
  writeTaskCheckpoint(context, 'PLAN_READY');
  const decision = decidePlanApproval(context.autonomy, plan);
  if (decision.required) {
    rememberPending(context, ['plan']);
    markGatePending(context, 'G5', { pending: ['plan'] });
    setState(context, 'AWAITING_CONFIRMATION', decision.reason);
    writeTaskCheckpoint(context, 'AWAITING_CONFIRMATION');
    return 'awaiting';
  }
  upsertApprovalRecord(context.doc, {
    approval_type: 'plan',
    approval_ref: `auto:plan:${planHashOf(plan).slice(0, 8)}`,
    approved_by: `autonomy:${context.autonomy}`,
    approved_at: stamp(context),
    scope: 'plan',
    artifact_hash: planHashOf(plan),
  });
  context.doc.updated_at = stamp(context);
  saveTaskDocument(context.projectDir, context.doc);
  return 'complete';
}

function loadCapabilityTableView(context: RunContext): CapabilityTableView {
  return buildCapabilityTable(context.bundle, context.project);
}

/**
 * 设计阶段若向计划追加了合成测试点，持久化更新后的计划并处理计划审批：
 * 自动审批按新产物哈希续签；人工审批失效，等待重新确认。
 */
function syncDesignPlanMutation(
  context: RunContext,
  plan: TestPlan,
  beforeHash: string,
): void {
  const afterHash = planHashOf(plan);
  if (afterHash === beforeHash) {
    return;
  }
  writeTextAtomic(context.paths.testPlan, YAML.stringify(plan, { lineWidth: 0 }));
  const planRecords = context.doc.approvals.filter((record) => record.approval_type === 'plan');
  if (planRecords.length === 0) {
    return;
  }
  context.doc.approvals = context.doc.approvals.filter((record) => record.approval_type !== 'plan');
  const human = planRecords.find((record) => !isAutoPlanApprovalRef(record.approval_ref));
  if (human) {
    context.doc.updated_at = stamp(context);
    saveTaskDocument(context.projectDir, context.doc);
    return;
  }
  const auto = planRecords.find((record) => isAutoPlanApprovalRef(record.approval_ref));
  if (auto) {
    upsertApprovalRecord(context.doc, {
      ...auto,
      approval_ref: `auto:plan:${afterHash.slice(0, 8)}`,
      artifact_hash: afterHash,
    });
  }
  context.doc.updated_at = stamp(context);
  saveTaskDocument(context.projectDir, context.doc);
}

async function runDesignStageOnce(
  context: RunContext,
  attempt: number,
): Promise<{ cases: TestCaseV1[]; design: DesignStageOutcome }> {
  const model = requireModel(context);
  const plan = requirePlan(context);
  startStage(context, 'design');
  saveTaskDocument(context.projectDir, context.doc);
  const planHashBefore = planHashOf(plan);
  const capabilityView = loadCapabilityTableView(context);
  const handler =
    context.deps.stages?.design ?? ((input) => defaultDesignStage(input, context.moduleLoader));
  let design: DesignStageOutcome;
  try {
    design = await handler({
      bundle: context.bundle,
      model,
      plan,
      adapter: context.adapter,
      config: context.config,
      taskId: context.doc.task_id,
      taskDir: context.paths.dir,
      now: context.nowFn(),
      attempt,
      capabilityTable: capabilityView,
    });
  } catch (error) {
    syncBrainUsage(context);
    gateRecord(context, 'G4', 'failed', { error: errorMessage(error) });
    finishStage(context, 'design', 'blocked');
    blockFromError(context, error);
  }
  syncBrainUsage(context);
  syncDesignPlanMutation(context, plan, planHashBefore);
  const cases = Array.isArray(design.cases) ? design.cases : [];
  context.cases = cases;
  try {
    writeCaseDrafts(context, cases);
  } catch (error) {
    finishStage(context, 'design', 'failed');
    blockFromError(context, error);
  }
  context.doc.artifacts.cases_dir = relOf(context, context.paths.casesDraft);
  finishStage(context, 'design', 'done', [relOf(context, context.paths.casesDraft)]);
  setState(context, 'CASES_DRAFTED');
  return { cases, design };
}

function writeValidationArtifacts(
  context: RunContext,
  cases: readonly TestCaseV1[],
  gate: { passed: boolean; errors: Array<{ path: string; code: string; message: string }> },
): string {
  ensureDir(context.paths.validation);
  const reportFile = path.join(context.paths.validation, 'report.json');
  const coverageFile = path.join(context.paths.validation, 'coverage.json');
  writeJsonFile(reportFile, {
    task_id: context.doc.task_id,
    generated_at: stamp(context),
    passed: gate.passed,
    cases: cases.length,
    errors: gate.errors,
  });
  const coverage = cases.map((candidate) => ({
    case_id: candidate.id,
    test_point_ids: candidate.test_point_ids ?? [],
  }));
  writeJsonFile(coverageFile, {
    task_id: context.doc.task_id,
    generated_at: stamp(context),
    cases: coverage,
  });
  return relOf(context, reportFile);
}

async function validateCasesOnce(
  context: RunContext,
  cases: readonly TestCaseV1[],
): Promise<{ passed: boolean; errors: Array<{ path: string; code: string; message: string }> }> {
  const plan = requirePlan(context);
  if (context.doc.state !== 'VALIDATING') {
    setState(context, 'VALIDATING');
  }
  startStage(context, 'validate');
  const capabilityView = loadCapabilityTableView(context);
  const gate = evaluateCaseStaticGate(cases, plan, {
    ...buildCaseStaticGateOptions({
      plan,
      bundle: context.bundle,
      model: context.model,
      projectDir: context.projectDir,
      capabilityTable: capabilityView.names,
      now: context.nowFn(),
    }),
    capabilityTableEntries: capabilityView.entries,
  });
  const report = writeValidationArtifacts(context, cases, gate);
  if (gate.passed) {
    gateRecord(context, 'G4', 'passed', {
      cases: cases.length,
      errors: 0,
    });
    finishStage(context, 'validate', 'done', [report]);
  } else {
    gateRecord(context, 'G4', 'failed', { errors: gate.errors });
    finishStage(context, 'validate', 'failed', [report]);
  }
  context.doc.updated_at = stamp(context);
  saveTaskDocument(context.projectDir, context.doc);
  return gate;
}

function caseCapabilities(candidate: TestCaseV1): string[] {
  const ids = new Set<string>(candidate.requires ?? []);
  for (const claim of candidate.capability_claims ?? []) {
    if (typeof claim.capability === 'string') {
      ids.add(claim.capability);
    }
  }
  return [...ids];
}

function ensureConfirmations(context: RunContext, cases: readonly TestCaseV1[]): string[] {
  const plan = requirePlan(context);
  const pending: string[] = [];
  for (const candidate of cases) {
    const caseFile = path.join(context.paths.casesDraft, `${candidate.id}.yaml`);
    const decision = decideCaseConfirmation(context.autonomy, candidate, plan);
    if (decision.required) {
      const verification = verifyCaseConfirmation({
        project: context.project,
        taskId: context.doc.task_id,
        taskDir: context.paths.dir,
        caseFile,
        caseId: candidate.id,
        requireHuman: true,
      });
      if (verification.ok && verification.confirmation) {
        upsertApprovalRecord(
          context.doc,
          caseApprovalRecord(context.projectDir, context.doc.task_id, context.paths.dir, verification.confirmation),
        );
      } else {
        pending.push(candidate.id);
      }
      continue;
    }
    const verification = verifyCaseConfirmation({
      project: context.project,
      taskId: context.doc.task_id,
      taskDir: context.paths.dir,
      caseFile,
      caseId: candidate.id,
      requireHuman: false,
    });
    if (verification.ok && verification.confirmation) {
      upsertApprovalRecord(
        context.doc,
        caseApprovalRecord(context.projectDir, context.doc.task_id, context.paths.dir, verification.confirmation),
      );
      continue;
    }
    const auto = writeAutoCaseConfirmation({
      project: context.project,
      taskId: context.doc.task_id,
      taskDir: context.paths.dir,
      caseFile,
      level: context.autonomy,
      now: context.nowFn(),
    });
    upsertApprovalRecord(
      context.doc,
      caseApprovalRecord(context.projectDir, context.doc.task_id, context.paths.dir, auto.confirmation),
    );
  }
  const writeCases = cases.filter(isWriteCase);
  if (writeCases.length > 0) {
    const verification = verifyWriteApproval({
      project: context.project,
      projectDir: context.projectDir,
      taskId: context.doc.task_id,
      taskDir: context.paths.dir,
      approvals: context.doc.approvals,
      bundle: context.bundle,
    });
    if (!verification.ok || !verification.approval) {
      pending.push('write');
    } else {
      const approval = verification.approval;
      const requiredCaps = new Set(writeCases.flatMap((candidate) => caseCapabilities(candidate)));
      const covered = [...requiredCaps].every((capability) =>
        approval.capability_ids.includes(capability),
      );
      if (!covered) {
        pending.push('write');
      }
    }
  }
  return [...new Set(pending)];
}

function designCompleted(context: RunContext): boolean {
  return (
    context.doc.stages.design?.status === 'done' &&
    context.doc.stages.validate?.status === 'done'
  );
}

function planApprovalPending(context: RunContext): string[] {
  const plan = requirePlan(context);
  const decision = decidePlanApproval(context.autonomy, plan);
  if (!decision.required) {
    return [];
  }
  const verification = verifyPlanApproval({
    projectDir: context.projectDir,
    taskId: context.doc.task_id,
    taskDir: context.paths.dir,
    plan,
    approvals: context.doc.approvals,
    requireHuman: true,
  });
  return verification.ok ? [] : ['plan'];
}

/** 进入 READY_TO_EXECUTE 前必须齐全的确认项：设计校验完成、用例非空、计划审批、用例/写审批。 */
function pendingBeforeExecution(context: RunContext, cases: readonly TestCaseV1[]): string[] {
  if (!designCompleted(context) || cases.length === 0) {
    return ['design'];
  }
  const pending = [...planApprovalPending(context), ...ensureConfirmations(context, cases)];
  return [...new Set(pending)];
}

async function confirmAfterValidation(
  context: RunContext,
  cases: readonly TestCaseV1[],
): Promise<string[]> {
  let pending: string[];
  try {
    pending = pendingBeforeExecution(context, cases);
  } catch (error) {
    blockFromError(context, error);
  }
  if (pending.length > 0) {
    rememberPending(context, pending);
    markGatePending(context, 'G5', { pending });
    setState(context, 'AWAITING_CONFIRMATION', pendingReason(pending));
    writeTaskCheckpoint(context, 'AWAITING_CONFIRMATION');
    return pending;
  }
  rememberPending(context, []);
  setState(context, 'READY_TO_EXECUTE');
  gateRecord(context, 'G5', 'passed', { confirmations: cases.length });
  context.doc.updated_at = stamp(context);
  saveTaskDocument(context.projectDir, context.doc);
  writeTaskCheckpoint(context, 'READY_TO_EXECUTE');
  return [];
}

async function runDesignAndConfirmStage(context: RunContext): Promise<string[]> {
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const current = context.doc.state;
    if (current === 'AWAITING_CONFIRMATION') {
      setState(context, 'DESIGNING');
    } else if (current === 'PLAN_READY') {
      setState(context, 'DESIGNING');
    } else if (current === 'VALIDATING') {
      setState(context, 'DESIGNING');
    } else if (current !== 'DESIGNING') {
      throw new V1Error('CONFIG', `当前状态不允许进入设计阶段：${current}`, {
        reasonCode: 'validation_failed',
        details: { state: current },
      });
    }
    const design = await runDesignStageOnce(context, attempt);
    const gate = await validateCasesOnce(context, design.cases);
    if (gate.passed) {
      return confirmAfterValidation(context, design.cases);
    }
    if (attempt >= 2) {
      blockFromError(
        context,
        gateFailureError('G4', gate.errors, 'case_static_invalid'),
      );
    }
  }
  return [];
}

async function validateAndConfirmExisting(context: RunContext): Promise<string[]> {
  const { cases } = loadTaskCases(context);
  if (context.doc.state === 'CASES_DRAFTED') {
    setState(context, 'VALIDATING');
  } else if (context.doc.state !== 'VALIDATING') {
    setState(context, 'VALIDATING');
  }
  const gate = await validateCasesOnce(context, cases);
  if (!gate.passed) {
    blockFromError(context, gateFailureError('G4', gate.errors, 'case_static_invalid'));
  }
  return confirmAfterValidation(context, cases);
}

function recordToCheckpoint(context: RunContext, record: ExecutedCaseRecord): CheckpointCaseRecord {
  return {
    case_id: record.case_id,
    case_file: record.case_file,
    run_id: record.run_id,
    run_dir: relOf(context, record.run_dir),
    route: record.route,
    attempts: record.attempts,
    retried: record.retried,
    step_retries_used: record.step_retries_used,
  };
}

function buildDriverHooks(
  context: RunContext,
): Pick<OrchestratorDeps, 'driver' | 'createDriver' | 'disposeDriver'> {
  if (context.deps.driver !== undefined) {
    return { driver: context.deps.driver };
  }
  if (context.deps.createDriver) {
    return {
      createDriver: context.deps.createDriver,
      disposeDriver: context.deps.disposeDriver,
    };
  }
  const sessions = new Map<CaseDriver, BrowserSession>();
  let baseline: StorageStateBaseline | undefined;
  const ensureBaseline = (environment: EnvironmentSpec): StorageStateBaseline => {
    if (!baseline) {
      baseline = captureStorageStateBaseline(context.project, environment.base_url);
    }
    return baseline;
  };
  return {
    createDriver: async (input: DriverFactoryContext) => {
      const environment = requireEnvironment(context.project);
      const stateBaseline = ensureBaseline(environment);
      restoreStorageStateBaseline(stateBaseline);
      const capture = effectiveCaseCapture(
        context.project,
        input.caseDefinition as unknown as CaseDefinition,
      );
      const session = await openSession(context.project, {
        headed: context.deps.headed === true,
        runId: input.runId,
        audit: input.audit,
        evidenceDir: input.evidenceDir,
        env: context.deps.env ?? process.env,
        timeoutMs: context.deps.timeoutMs ?? 30_000,
        capture,
        runDir: input.runDir,
      });
      const driver = new PlaywrightCaseDriver(
        session,
        context.project,
        environment.base_url,
        input.audit,
        context.deps.env ?? process.env,
      );
      sessions.set(driver, session);
      return driver;
    },
    disposeDriver: async (driver: CaseDriver) => {
      const session = sessions.get(driver);
      sessions.delete(driver);
      try {
        if (session) {
          await session.close();
        }
      } finally {
        if (baseline) {
          restoreStorageStateBaseline(baseline);
        }
      }
    },
  };
}

function rawCheckpointRecords(context: RunContext): CheckpointCaseRecord[] {
  return readCheckpointDocument(context.paths.dir)?.executed_cases ?? [];
}

async function settlePendingWrites(
  context: RunContext,
): Promise<{ ok: boolean; residue: CleanupResidue[] }> {
  const ledger = CleanupLedger.load(context.paths.cleanupLedger);
  if (!ledger) {
    return { ok: true, residue: [] };
  }
  if (ledger.pendingEntries().length === 0 && ledger.residue().length === 0) {
    return { ok: true, residue: [] };
  }
  const recovered = await ledger.cleanupPending(context.deps.cleanupPendingWrite);
  ledger.save(context.paths.cleanupLedger);
  return { ok: recovered.ok, residue: recovered.residue };
}

function blockOnResidue(
  context: RunContext,
  residue: readonly CleanupResidue[],
  options: { reasonPrefix?: string; stage?: StageName } = {},
): never {
  const reason = `${options.reasonPrefix ?? '写清理存在残留'}：${
    residue.map((item) => item.reason).join('；') || '清理未完成'
  }`;
  if (context.doc.state !== 'BLOCKED') {
    assertTransition(context.doc.state, 'BLOCKED');
  }
  context.doc.state = 'BLOCKED';
  context.doc.blockers.push(
    normalizeBlocker({
      code: 'blocked:irreversible',
      category: 'irreversible',
      reason_code: 'blocked_irreversible',
      message: reason,
    }),
  );
  context.doc.status_reason = reason;
  if (options.stage) {
    finishStage(context, options.stage, 'blocked');
  }
  refreshWriteEvidence(context, { state: 'BLOCKED' });
  context.doc.updated_at = stamp(context);
  saveTaskDocument(context.projectDir, context.doc);
  throw new V1Error('BLOCKED', reason, {
    reasonCode: 'blocked_irreversible',
    details: { residue: [...residue] },
  });
}

/** 执行写/判定/交付前复核账本：重试待清理与已记残留条目，仍有残留则保持 BLOCKED 不继续。 */
async function enforceResidueFree(
  context: RunContext,
  options: { reasonPrefix?: string; stage?: StageName } = {},
): Promise<void> {
  const ledger = CleanupLedger.load(context.paths.cleanupLedger);
  if (!ledger) {
    return;
  }
  if (ledger.pendingEntries().length === 0 && ledger.residue().length === 0) {
    return;
  }
  const settled = await settlePendingWrites(context);
  const residue =
    settled.residue.length > 0
      ? settled.residue
      : (CleanupLedger.load(context.paths.cleanupLedger)?.residue() ?? []);
  if (!settled.ok || residue.length > 0) {
    blockOnResidue(context, residue, options);
  }
}

function currentWriteCases(context: RunContext): TestCaseV1[] {
  const cases = context.cases ?? loadTaskCases(context).cases;
  return cases.filter(isWriteCase);
}

/** 写闭环证据与清理摘要落盘，并回填 task.json 的 artifacts/cleanup（不保存 task.json，由调用方统一落盘）。 */
function refreshWriteEvidence(
  context: RunContext,
  options: {
    cancel?: { requested_at: string; mode: 'cancel' | 'resumable'; reason?: string };
    state?: TaskState;
  } = {},
): CleanupSummary | undefined {
  const writeCases = currentWriteCases(context);
  const closureFile = path.join(context.paths.dir, 'write-closure.json');
  const hasClosure = exists(closureFile) || context.doc.artifacts.write_closure !== undefined;
  const plansDir = path.join(context.paths.dir, 'write-plans');
  if (exists(plansDir)) {
    context.doc.artifacts.write_plans_dir = relOf(context, plansDir);
  }
  if (writeCases.length > 0 || hasClosure) {
    const result = writeWriteClosure({
      projectDir: context.projectDir,
      taskDir: context.paths.dir,
      taskId: context.doc.task_id,
      state: options.state ?? context.doc.state,
      now: context.nowFn,
      ...(options.cancel ? { cancel: options.cancel } : {}),
      ...(context.resumeInfo ? { resume: context.resumeInfo } : {}),
    });
    context.doc.artifacts.write_closure = relOf(context, result.file);
    context.doc.cleanup = result.summary;
    return result.summary;
  }
  if (exists(context.paths.cleanupLedger)) {
    const snapshot = readJsonFileOptional<{ entries?: CleanupLedgerEntry[]; residue?: CleanupResidue[] }>(
      context.paths.cleanupLedger,
    );
    if (snapshot && Array.isArray(snapshot.entries)) {
      const summary = computeCleanupSummary({
        entries: snapshot.entries,
        residue: Array.isArray(snapshot.residue) ? snapshot.residue : undefined,
        ledgerRef: relOf(context, context.paths.cleanupLedger),
        at: stamp(context),
      });
      context.doc.cleanup = summary;
      return summary;
    }
  }
  return undefined;
}

function requestOfCancelState(state: { request?: ReturnType<typeof readCancelRequest> }): boolean {
  return state.request !== undefined;
}

async function runExecuteStage(context: RunContext): Promise<TaskRunOutcome | undefined> {
  if (context.doc.state !== 'EXECUTING') {
    setState(context, 'EXECUTING');
  }
  const casesBundle = loadTaskCases(context);
  if (casesBundle.cases.length === 0) {
    blockFromError(
      context,
      new V1Error('BLOCKED', '任务没有可执行用例，无法进入执行阶段', {
        reasonCode: 'gate_failed',
      }),
    );
  }
  const priorRaw = rawCheckpointRecords(context);
  const priorRecords = priorRaw.length > 0 ? loadExecutedRecords(context) : [];
  const priorIds = new Set(priorRaw.map((item) => item.case_id));
  const writeTask = casesBundle.cases.some(isWriteCase);
  if (writeTask) {
    writeTaskCheckpoint(context, 'EXECUTING', {
      executedCases: priorRaw,
      writeLedgerCursor: currentLedgerCursor(context),
    });
  }
  const remaining = casesBundle.cases.filter((candidate) => !priorIds.has(candidate.id));
  const remainingWriteCases = remaining.filter(isWriteCase);
  let verifiedApproval: WriteApproval | undefined;
  let executionEnvironment: EnvironmentSpec | undefined;
  if (remainingWriteCases.length > 0) {
    try {
      const verification = verifyWriteApproval({
        project: context.project,
        projectDir: context.projectDir,
        taskId: context.doc.task_id,
        taskDir: context.paths.dir,
        approvals: context.doc.approvals,
        bundle: context.bundle,
      });
      if (!verification.ok || !verification.approval) {
        throw new V1Error('BLOCKED', '写审批缺失或未通过执行前复核', {
          reasonCode: 'write_approval_required',
          details: { task_id: context.doc.task_id },
        });
      }
      const requiredCaps = new Set(remainingWriteCases.flatMap((candidate) => caseCapabilities(candidate)));
      const missing = [...requiredCaps].filter(
        (capability) => !verification.approval!.capability_ids.includes(capability),
      );
      if (missing.length > 0) {
        throw new V1Error('BLOCKED', `写审批未覆盖剩余写用例能力：${missing.join('、')}`, {
          reasonCode: 'write_not_authorized',
          details: { missing_capabilities: missing, task_id: context.doc.task_id },
        });
      }
      verifiedApproval = verification.approval;
      executionEnvironment = resolveEnvironmentSpec(context.project, context.bundle);
    } catch (error) {
      refreshWriteEvidence(context, { state: 'BLOCKED' });
      blockFromError(context, error);
    }
  }
  const pendingLedger = CleanupLedger.load(context.paths.cleanupLedger);
  if (
    pendingLedger &&
    (pendingLedger.pendingEntries().length > 0 || pendingLedger.residue().length > 0)
  ) {
    const recovered = await settlePendingWrites(context);
    writeTaskCheckpoint(context, 'EXECUTING', {
      executedCases: priorRaw,
      writeLedgerCursor: currentLedgerCursor(context),
    });
    if (!recovered.ok || recovered.residue.length > 0) {
      blockOnResidue(context, recovered.residue, { reasonPrefix: '恢复前写清理存在残留' });
    }
  }
  if (remaining.length === 0) {
    finishStage(context, 'execute', 'done');
    context.records = priorRecords;
    if (writeTask || exists(path.join(context.paths.dir, 'write-closure.json'))) {
      refreshWriteEvidence(context);
    }
    context.doc.updated_at = stamp(context);
    saveTaskDocument(context.projectDir, context.doc);
    return undefined;
  }
  startStage(context, 'execute');
  const budget = budgetFromSnapshot(context.doc.budgets, context.config, () =>
    context.nowFn().getTime(),
  );
  const hooks = buildDriverHooks(context);
  const checkpointRecords: CheckpointCaseRecord[] = [...priorRaw];
  const cancelState: { request?: ReturnType<typeof readCancelRequest> } = {};
  const shouldCancel = (): boolean => {
    if (!cancelState.request) {
      const request = readCancelRequest(context.paths.dir);
      if (request) {
        cancelState.request = request;
      }
    }
    return requestOfCancelState(cancelState);
  };
  let execution: TaskExecutionResult;
  try {
    execution = await executeTask({
      taskId: context.doc.task_id,
      project: context.project,
      cases: remaining.map((candidate) => ({
        definition: candidate as unknown as TaskCaseDefinition,
        caseFile: casesBundle.files[candidate.id] ?? relOf(context, path.join(context.paths.casesDraft, `${candidate.id}.yaml`)),
      })),
      ...(hooks.driver !== undefined ? { driver: hooks.driver } : {}),
      ...(hooks.createDriver ? { createDriver: hooks.createDriver } : {}),
      ...(hooks.disposeDriver ? { disposeDriver: hooks.disposeDriver } : {}),
      ...(context.deps.writePlanFor ? { writePlanFor: context.deps.writePlanFor } : {}),
      mode: (context.bundle.task.execution_mode ?? 'readonly') as TaskExecutionMode,
      budget,
      retry: {
        step_retries: context.config.orchestrator.retry.step_retries,
        case_retries: context.config.orchestrator.retry.case_retries,
      },
      taskDir: context.paths.dir,
      acquireWriteLock: true,
      strictRun: true,
      env: context.deps.env ?? process.env,
      now: context.nowFn,
      ledgerFile: context.paths.cleanupLedger,
      shouldCancel,
      ...(verifiedApproval ? { approval: verifiedApproval } : {}),
      ...(executionEnvironment ? { environment: executionEnvironment } : {}),
      onCaseExecuted: (record) => {
        if (record.interrupted) {
          return;
        }
        checkpointRecords.push(recordToCheckpoint(context, record));
        writeTaskCheckpoint(context, 'EXECUTING', {
          executedCases: checkpointRecords,
          writeLedgerCursor: currentLedgerCursor(context),
        });
      },
    });
  } catch (error) {
    finishStage(context, 'execute', 'failed');
    if (writeTask || exists(path.join(context.paths.dir, 'write-closure.json'))) {
      refreshWriteEvidence(context, {
        state: toV1Error(error).code === 'FAILED' ? 'FAILED' : 'BLOCKED',
      });
    }
    blockFromError(context, error);
  }
  shouldCancel();
  const settled = await settlePendingWrites(context);
  if (!settled.ok) {
    const reason = `执行收尾写清理存在残留：${settled.residue.map((item) => item.reason).join('；')}`;
    execution.blockers.push(
      normalizeBlocker({
        code: 'blocked:irreversible',
        category: 'irreversible',
        reason_code: 'blocked_irreversible',
        message: reason,
      }),
    );
    execution.status = 'blocked';
  }
  context.doc.budgets = execution.budget;
  context.doc.retries.step.used += execution.step_retries_used;
  context.doc.retries.case.used += execution.cases.reduce(
    (total, record) => total + Math.max(0, record.attempts - 1),
    0,
  );
  const newRecords = execution.cases
    .filter((record) => record.interrupted !== true)
    .map((record) => ({
      ...record,
      run_dir_relative: relOf(context, record.run_dir),
    }));
  const combined = [...priorRecords, ...newRecords];
  const order = new Map(casesBundle.cases.map((candidate, index) => [candidate.id, index]));
  combined.sort((left, right) => (order.get(left.case_id) ?? 0) - (order.get(right.case_id) ?? 0));
  context.records = combined;
  const ledgerAfter = CleanupLedger.load(context.paths.cleanupLedger);
  const residueAfter = ledgerAfter?.residue() ?? [];
  const request = cancelState.request;
  if (request) {
    const mode = request.mode;
    const hasResidue = residueAfter.length > 0 || !settled.ok;
    const outcomeKind = hasResidue ? 'residue' : mode === 'resumable' ? 'resumable_stop' : 'cancelled';
    clearCancelRequest(context.paths.dir);
    const cancelMeta = {
      requested_at: request.requested_at,
      mode,
      ...(request.reason ? { reason: request.reason } : {}),
    };
    context.doc.cancellation = {
      requested_at: request.requested_at,
      mode,
      ...(request.reason ? { reason: request.reason } : {}),
      resolved_at: stamp(context),
      outcome: outcomeKind,
    };
    try {
      const cancelAudit = new AuditLog(context.project, `task:${context.doc.task_id}`);
      cancelAudit.record({
        kind: 'task',
        action: 'cancel',
        effect: 'metadata',
        decision: 'allow',
        detail: `取消请求收口：mode=${mode} outcome=${outcomeKind}`,
      });
    } catch {
      // 审计写入失败不应阻断取消收口。
    }
    if (hasResidue) {
      const reason = `写阶段取消后清理存在残留：${residueAfter.map((item) => item.reason).join('；') || '清理未完成'}`;
      assertTransition(context.doc.state, 'BLOCKED');
      context.doc.state = 'BLOCKED';
      context.doc.blockers.push(
        normalizeBlocker({
          code: 'blocked:irreversible',
          category: 'irreversible',
          reason_code: 'blocked_irreversible',
          message: reason,
        }),
      );
      context.doc.status_reason = reason;
      finishStage(context, 'execute', 'blocked');
      const summary = refreshWriteEvidence(context, { cancel: cancelMeta, state: 'BLOCKED' });
      context.doc.updated_at = stamp(context);
      saveTaskDocument(context.projectDir, context.doc);
      throw new V1Error('BLOCKED', reason, {
        reasonCode: 'blocked_irreversible',
        details: {
          residue: residueAfter,
          cancellation: context.doc.cancellation,
          ...(summary ? { cleanup_summary: summary } : {}),
        },
      });
    }
    if (mode === 'cancel') {
      assertTransition(context.doc.state, 'CANCELLED');
      context.doc.state = 'CANCELLED';
      context.doc.status_reason = request.reason ? `取消原因：${request.reason}` : '任务已取消';
      finishStage(context, 'execute', 'done');
      refreshWriteEvidence(context, { cancel: cancelMeta, state: 'CANCELLED' });
      context.doc.updated_at = stamp(context);
      saveTaskDocument(context.projectDir, context.doc);
      return buildOutcome(context, { verdicts: [] });
    }
    assertTransition(context.doc.state, 'BLOCKED');
    context.doc.state = 'BLOCKED';
    context.doc.blockers.push({
      code: 'blocked:tool',
      category: 'tool',
      message: '写阶段已取消（可恢复）',
    });
    const summary = refreshWriteEvidence(context, { cancel: cancelMeta, state: 'BLOCKED' });
    context.doc.status_reason = `写阶段取消（可恢复）${
      summary
        ? `：清理 attempted=${summary.attempted} ok=${summary.ok} residue=${summary.residue} pending=${summary.pending}`
        : ''
    }`;
    finishStage(context, 'execute', 'blocked');
    context.doc.updated_at = stamp(context);
    saveTaskDocument(context.projectDir, context.doc);
    throw new V1Error('BLOCKED', context.doc.status_reason, {
      reasonCode: 'blocked_tool',
      details: {
        cancellation: context.doc.cancellation,
        ...(summary ? { cleanup_summary: summary } : {}),
      },
    });
  }
  context.doc.updated_at = stamp(context);
  saveTaskDocument(context.projectDir, context.doc);
  if (execution.status === 'blocked') {
    finishStage(context, 'execute', 'blocked');
    for (const blocker of execution.blockers) {
      context.doc.blockers.push(blocker);
    }
    const first = execution.blockers[0];
    context.doc.status_reason = first?.message ?? '执行阶段阻塞';
    refreshWriteEvidence(context, { state: 'BLOCKED' });
    blockFromError(
      context,
      new V1Error('BLOCKED', first?.message ?? '执行阶段阻塞', {
        reasonCode: (first?.reason_code ?? 'gate_failed') as never,
        details: { blockers: execution.blockers },
      }),
    );
  }
  finishStage(context, 'execute', 'done');
  writeTaskCheckpoint(context, 'EXECUTING', {
    executedCases: checkpointRecords,
    writeLedgerCursor: currentLedgerCursor(context),
  });
  if (writeTask || exists(path.join(context.paths.dir, 'write-closure.json'))) {
    refreshWriteEvidence(context);
    context.doc.updated_at = stamp(context);
    saveTaskDocument(context.projectDir, context.doc);
  }
  return undefined;
}

async function runJudgeStage(context: RunContext): Promise<void> {
  await enforceResidueFree(context, { reasonPrefix: '判定前写清理存在残留', stage: 'judge' });
  requirePlan(context);
  const cases = context.cases ?? loadTaskCases(context).cases;
  const records = context.records ?? loadExecutedRecords(context);
  if (records.length === 0) {
    blockFromError(
      context,
      new V1Error('BLOCKED', '没有可判定的执行记录', { reasonCode: 'gate_failed' }),
    );
  }
  if (context.doc.state !== 'JUDGING') {
    setState(context, 'JUDGING');
  }
  startStage(context, 'judge');
  saveTaskDocument(context.projectDir, context.doc);
  const verdicts: Verdict[] = [];
  const caseById = new Map(cases.map((candidate) => [candidate.id, candidate]));
  ensureDir(context.paths.verdicts);
  for (const record of records) {
    const definition = caseById.get(record.case_id) ?? record.case_definition;
    let judged: Verdict;
    try {
      const result = await judgeCaseWithTriage({
        taskId: context.doc.task_id,
        caseDefinition: definition as unknown as Parameters<typeof judgeCaseWithTriage>[0]['caseDefinition'],
        run: record.run,
        decidedAt: stamp(context),
        adapter: context.adapter,
        systemModelRefs: [],
        language: context.bundle.task.delivery.language,
        timeoutMs: context.config.brain.timeout_ms,
        promptVersion: context.config.brain.prompt_version,
        projectDir: context.projectDir,
      });
      judged = result.verdict;
    } catch (error) {
      syncBrainUsage(context);
      finishStage(context, 'judge', 'failed');
      blockFromError(context, error);
    }
    verdicts.push(judged);
    writeJsonFile(path.join(context.paths.verdicts, `${judged.case_id}.json`), judged);
  }
  syncBrainUsage(context);
  context.verdicts = verdicts;
  context.doc.artifacts.verdicts_dir = relOf(context, context.paths.verdicts);
  const gate = evaluateVerdictGate(verdicts, {
    minCompleteness: context.config.orchestrator.gates.evidence_completeness,
    runs: records.map((record) => record.run),
  });
  if (!gate.passed) {
    gateRecord(context, 'G6', 'failed', { errors: gate.errors });
    finishStage(context, 'judge', 'failed', [relOf(context, context.paths.verdicts)]);
    const reason = gate.errors.some((error) => error.code === 'evidence_insufficient')
      ? 'evidence_insufficient'
      : 'gate_failed';
    blockFromError(context, gateFailureError('G6', gate.errors, reason));
  }
  gateRecord(context, 'G6', 'passed', {
    verdicts: verdicts.length,
    blocked: verdicts.filter((item) => item.status === 'blocked').length,
  });
  finishStage(context, 'judge', 'done', [relOf(context, context.paths.verdicts)]);
  setState(context, 'DELIVERING');
  writeTaskCheckpoint(context, 'DELIVERING');
}

function resolveDeliverFile(context: RunContext, file: string): string {
  const fromProject = path.resolve(context.projectDir, file);
  if (exists(fromProject)) {
    return fromProject;
  }
  const fromDelivery = path.resolve(context.paths.delivery, file);
  if (exists(fromDelivery)) {
    return fromDelivery;
  }
  return fromProject;
}

async function runDeliverStage(context: RunContext): Promise<TaskRunOutcome | undefined> {
  requirePlan(context);
  const cases = context.cases ?? loadTaskCases(context).cases;
  const records = context.records ?? loadExecutedRecords(context);
  const verdicts = context.verdicts ?? loadVerdictFiles(context);
  if (verdicts.length === 0) {
    blockFromError(
      context,
      new V1Error('BLOCKED', '交付缺少判定结果', { reasonCode: 'gate_failed' }),
    );
  }
  if (context.doc.state !== 'DELIVERING') {
    setState(context, 'DELIVERING');
  }
  await enforceResidueFree(context, { reasonPrefix: '交付前写清理存在残留', stage: 'deliver' });
  startStage(context, 'deliver');
  saveTaskDocument(context.projectDir, context.doc);
  const handler =
    context.deps.stages?.deliver ?? ((input) => defaultDeliverStage(input, context.moduleLoader));
  let outcome: DeliverStageOutcome;
  try {
    outcome = await handler({
      project: context.project,
      projectDir: context.projectDir,
      taskId: context.doc.task_id,
      taskDir: context.paths.dir,
      deliveryDir: context.paths.delivery,
      bundle: context.bundle,
      plan: requirePlan(context),
      cases,
      caseFiles: context.caseFiles ?? {},
      records,
      verdicts,
      config: context.config,
      now: context.nowFn(),
      language: context.bundle.task.delivery.language,
    });
  } catch (error) {
    finishStage(context, 'deliver', 'blocked');
    blockFromError(context, error);
  }
  if (outcome.valid === false) {
    finishStage(context, 'deliver', 'failed');
    blockFromError(
      context,
      new V1Error('BLOCKED', '交付五件套不完整或校验未通过', {
        reasonCode: 'gate_failed',
        details: { errors: outcome.errors ?? [] },
      }),
    );
  }
  const deliveryDir = outcome.delivery_dir ?? context.paths.delivery;
  const requiredPieces = [
    '01-test-plan',
    '02-cases',
    '03-run-results',
    '04-evidence-pack',
    '05-delivery-report',
  ];
  const missingPieces = requiredPieces.filter((piece) => !exists(path.join(deliveryDir, piece)));
  if (missingPieces.length > 0) {
    finishStage(context, 'deliver', 'failed');
    blockFromError(
      context,
      new V1Error('BLOCKED', `交付五件套不完整：缺少 ${missingPieces.join(', ')}`, {
        reasonCode: 'gate_failed',
        details: { missing_pieces: missingPieces, delivery_dir: relOf(context, deliveryDir) },
      }),
    );
  }
  const files = (outcome.files ?? []).map((file) => resolveDeliverFile(context, file));
  const reportFile = path.join(deliveryDir, '05-delivery-report', 'delivery-report.json');
  const metricsFile = path.join(deliveryDir, 'metrics.json');
  const evidenceDir = path.join(deliveryDir, '04-evidence-pack');
  if (exists(reportFile)) {
    context.doc.artifacts.delivery_report = relOf(context, reportFile);
  }
  if (exists(metricsFile)) {
    context.doc.artifacts.metrics = relOf(context, metricsFile);
  }
  if (exists(evidenceDir)) {
    context.doc.artifacts.evidence_pack = relOf(context, evidenceDir);
  }
  const deliverCancelled = await settleCancelBoundary(context, { stage: 'deliver' });
  if (deliverCancelled) {
    return deliverCancelled;
  }
  await enforceResidueFree(context, { reasonPrefix: '交付收尾写清理存在残留', stage: 'deliver' });
  finishStage(
    context,
    'deliver',
    'done',
    files.length > 0 ? files.map((file) => relOf(context, file)) : [relOf(context, deliveryDir)],
  );
  setState(context, 'COMPLETED');
  writeTaskCheckpoint(context, 'COMPLETED', { artifactPaths: files });
  if (context.doc.artifacts.write_closure !== undefined || exists(path.join(context.paths.dir, 'write-closure.json'))) {
    refreshWriteEvidence(context, { state: 'COMPLETED' });
    context.doc.updated_at = stamp(context);
    saveTaskDocument(context.projectDir, context.doc);
  }
  return undefined;
}

/**
 * 执行阶段之后的取消边界收口：消费 cancel.request.json，清理待清理写条目并写
 * task.json.cancellation/cleanup 与 write-closure.json。默认取消无残留返回 CANCELLED 结果，
 * 可恢复停止与残留阻塞抛 BLOCKED 错误。
 */
async function settleCancelBoundary(
  context: RunContext,
  options: { stage?: StageName } = {},
): Promise<TaskRunOutcome | undefined> {
  const request = readCancelRequest(context.paths.dir);
  if (!request) {
    return undefined;
  }
  const settled = await settlePendingWrites(context);
  const ledgerAfter = CleanupLedger.load(context.paths.cleanupLedger);
  const residueAfter = ledgerAfter?.residue() ?? [];
  const hasResidue = residueAfter.length > 0 || !settled.ok;
  const mode = request.mode;
  const outcomeKind = hasResidue ? 'residue' : mode === 'resumable' ? 'resumable_stop' : 'cancelled';
  clearCancelRequest(context.paths.dir);
  const cancelMeta = {
    requested_at: request.requested_at,
    mode,
    ...(request.reason ? { reason: request.reason } : {}),
  };
  context.doc.cancellation = {
    ...cancelMeta,
    resolved_at: stamp(context),
    outcome: outcomeKind,
  };
  try {
    const cancelAudit = new AuditLog(context.project, `task:${context.doc.task_id}`);
    cancelAudit.record({
      kind: 'task',
      action: 'cancel',
      effect: 'metadata',
      decision: 'allow',
      detail: `取消请求收口：mode=${mode} outcome=${outcomeKind}`,
    });
  } catch {
    // 审计写入失败不应阻断取消收口。
  }
  if (hasResidue) {
    const reason = `取消后清理存在残留：${residueAfter.map((item) => item.reason).join('；') || '清理未完成'}`;
    if (context.doc.state !== 'BLOCKED') {
      assertTransition(context.doc.state, 'BLOCKED');
    }
    context.doc.state = 'BLOCKED';
    context.doc.blockers.push(
      normalizeBlocker({
        code: 'blocked:irreversible',
        category: 'irreversible',
        reason_code: 'blocked_irreversible',
        message: reason,
      }),
    );
    context.doc.status_reason = reason;
    if (options.stage) {
      finishStage(context, options.stage, 'blocked');
    }
    const summary = refreshWriteEvidence(context, { cancel: cancelMeta, state: 'BLOCKED' });
    context.doc.updated_at = stamp(context);
    saveTaskDocument(context.projectDir, context.doc);
    throw new V1Error('BLOCKED', reason, {
      reasonCode: 'blocked_irreversible',
      details: {
        residue: residueAfter,
        cancellation: context.doc.cancellation,
        ...(summary ? { cleanup_summary: summary } : {}),
      },
    });
  }
  if (mode === 'cancel') {
    assertTransition(context.doc.state, 'CANCELLED');
    context.doc.state = 'CANCELLED';
    context.doc.status_reason = request.reason ? `取消原因：${request.reason}` : '任务已取消';
    if (options.stage) {
      finishStage(context, options.stage, 'done');
    }
    refreshWriteEvidence(context, { cancel: cancelMeta, state: 'CANCELLED' });
    context.doc.updated_at = stamp(context);
    saveTaskDocument(context.projectDir, context.doc);
    return buildOutcome(context, { verdicts: context.verdicts ?? [] });
  }
  if (context.doc.state !== 'BLOCKED') {
    assertTransition(context.doc.state, 'BLOCKED');
  }
  context.doc.state = 'BLOCKED';
  context.doc.blockers.push({
    code: 'blocked:tool',
    category: 'tool',
    message: '写阶段已取消（可恢复）',
  });
  const summary = refreshWriteEvidence(context, { cancel: cancelMeta, state: 'BLOCKED' });
  context.doc.status_reason = `写阶段取消（可恢复）${
    summary
      ? `：清理 attempted=${summary.attempted} ok=${summary.ok} residue=${summary.residue} pending=${summary.pending}`
      : ''
  }`;
  if (options.stage) {
    finishStage(context, options.stage, 'blocked');
  }
  context.doc.updated_at = stamp(context);
  saveTaskDocument(context.projectDir, context.doc);
  throw new V1Error('BLOCKED', context.doc.status_reason, {
    reasonCode: 'blocked_tool',
    details: {
      cancellation: context.doc.cancellation,
      ...(summary ? { cleanup_summary: summary } : {}),
    },
  });
}

async function runExecuteJudgeDeliver(context: RunContext): Promise<TaskRunOutcome> {
  const cancelled = await runExecuteStage(context);
  if (cancelled) {
    return cancelled;
  }
  const beforeJudge = await settleCancelBoundary(context);
  if (beforeJudge) {
    return beforeJudge;
  }
  await runJudgeStage(context);
  const beforeDeliver = await settleCancelBoundary(context);
  if (beforeDeliver) {
    return beforeDeliver;
  }
  const delivered = await runDeliverStage(context);
  if (delivered) {
    return delivered;
  }
  return buildOutcome(context, { verdicts: context.verdicts });
}

async function continuePipeline(context: RunContext): Promise<TaskRunOutcome> {
  await runUnderstandStage(context);
  const planStatus = await runPlanStage(context);
  if (planStatus === 'awaiting') {
    return buildOutcome(context, { pendingApprovals: ['plan'] });
  }
  const pending = await runDesignAndConfirmStage(context);
  if (pending.length > 0) {
    return buildOutcome(context, { pendingApprovals: pending });
  }
  return runExecuteJudgeDeliver(context);
}

async function handleReadyToExecute(context: RunContext): Promise<TaskRunOutcome> {
  const { cases } = loadTaskCases(context);
  if (!designCompleted(context)) {
    const pending = planApprovalPending(context);
    rememberPending(context, pending);
    if (pending.length > 0) {
      markGatePending(context, 'G5', { pending });
    }
    setState(
      context,
      'AWAITING_CONFIRMATION',
      pending.length > 0 ? pendingReason(pending) : '等待继续设计与校验',
    );
    return buildOutcome(context, { pendingApprovals: pending });
  }
  if (cases.length === 0) {
    blockFromError(
      context,
      new V1Error('BLOCKED', '任务没有用例，无法进入执行阶段', { reasonCode: 'gate_failed' }),
    );
  }
  const pending = pendingBeforeExecution(context, cases);
  if (pending.length > 0) {
    rememberPending(context, pending);
    markGatePending(context, 'G5', { pending });
    setState(context, 'AWAITING_CONFIRMATION', pendingReason(pending));
    return buildOutcome(context, { pendingApprovals: pending });
  }
  rememberPending(context, []);
  gateRecord(context, 'G5', 'passed', { confirmations: cases.length });
  context.doc.updated_at = stamp(context);
  saveTaskDocument(context.projectDir, context.doc);
  writeTaskCheckpoint(context, 'READY_TO_EXECUTE');
  return runExecuteJudgeDeliver(context);
}

async function handleAwaiting(context: RunContext): Promise<TaskRunOutcome> {
  const plan = requirePlan(context);
  const designDone =
    context.doc.stages.design?.status === 'done' &&
    context.doc.stages.validate?.status === 'done';
  if (!designDone) {
    const decision = decidePlanApproval(context.autonomy, plan);
    if (decision.required) {
      const verification = verifyPlanApproval({
        projectDir: context.projectDir,
        taskId: context.doc.task_id,
        taskDir: context.paths.dir,
        plan,
        approvals: context.doc.approvals,
        requireHuman: true,
      });
      if (!verification.ok) {
        rememberPending(context, ['plan']);
        markGatePending(context, 'G5', { pending: ['plan'] });
        setState(context, 'AWAITING_CONFIRMATION', pendingReason(['plan']));
        return buildOutcome(context, { pendingApprovals: ['plan'] });
      }
    }
    requireModel(context);
    setState(context, 'DESIGNING');
    const pending = await runDesignAndConfirmStage(context);
    if (pending.length > 0) {
      return buildOutcome(context, { pendingApprovals: pending });
    }
    return runExecuteJudgeDeliver(context);
  }
  const { cases } = context.cases ? { cases: context.cases } : loadTaskCases(context);
  const pending = pendingBeforeExecution(context, cases);
  if (pending.length > 0) {
    rememberPending(context, pending);
    markGatePending(context, 'G5', { pending });
    setState(context, 'AWAITING_CONFIRMATION', pendingReason(pending));
    return buildOutcome(context, { pendingApprovals: pending });
  }
  rememberPending(context, []);
  setState(context, 'READY_TO_EXECUTE');
  gateRecord(context, 'G5', 'passed', { confirmations: cases.length });
  context.doc.updated_at = stamp(context);
  saveTaskDocument(context.projectDir, context.doc);
  writeTaskCheckpoint(context, 'READY_TO_EXECUTE');
  return runExecuteJudgeDeliver(context);
}

async function handleResumeFromBlocked(
  context: RunContext,
  lastSafe: TaskState,
): Promise<TaskRunOutcome> {
  if (!RESUMABLE_STATES.includes(lastSafe)) {
    throw new V1Error('CONFIG', `断点安全状态不可恢复：${lastSafe}`, {
      reasonCode: 'schema_invalid',
      details: { last_safe_state: lastSafe },
    });
  }
  context.doc.blockers = [];
  setState(context, lastSafe);
  if (context.doc.cancellation) {
    const priorRaw = rawCheckpointRecords(context);
    const priorIds = new Set(priorRaw.map((item) => item.case_id));
    let cases: TestCaseV1[] = [];
    try {
      cases = context.cases ?? loadTaskCases(context).cases;
    } catch {
      cases = [];
    }
    context.resumeInfo = {
      resumed_at: stamp(context),
      completed_before: priorRaw.length,
      remaining_cases: cases
        .filter((candidate) => !priorIds.has(candidate.id))
        .map((candidate) => candidate.id),
    };
  }
  switch (lastSafe) {
    case 'CREATED': {
      const raw = loadBundleFile(context.paths.inputBundle);
      context.bundle = raw;
      return runInputStages(context, raw, false);
    }
    case 'INTAKEN':
    case 'UNDERSTANDING':
      return continuePipeline(context);
    case 'MODEL_READY':
    case 'PLANNING': {
      const planStatus = await runPlanStage(context);
      if (planStatus === 'awaiting') {
        return buildOutcome(context, { pendingApprovals: ['plan'] });
      }
      const pending = await runDesignAndConfirmStage(context);
      if (pending.length > 0) {
        return buildOutcome(context, { pendingApprovals: pending });
      }
      return runExecuteJudgeDeliver(context);
    }
    case 'PLAN_READY': {
      const plan = requirePlan(context);
      const decision = decidePlanApproval(context.autonomy, plan);
      if (decision.required) {
        const verification = verifyPlanApproval({
          projectDir: context.projectDir,
          taskId: context.doc.task_id,
          taskDir: context.paths.dir,
          plan,
          approvals: context.doc.approvals,
          requireHuman: true,
        });
        if (!verification.ok) {
          rememberPending(context, ['plan']);
          markGatePending(context, 'G5', { pending: ['plan'] });
          setState(context, 'AWAITING_CONFIRMATION', pendingReason(['plan']));
          writeTaskCheckpoint(context, 'AWAITING_CONFIRMATION');
          return buildOutcome(context, { pendingApprovals: ['plan'] });
        }
      }
      requireModel(context);
      const pending = await runDesignAndConfirmStage(context);
      if (pending.length > 0) {
        return buildOutcome(context, { pendingApprovals: pending });
      }
      return runExecuteJudgeDeliver(context);
    }
    case 'DESIGNING': {
      requireModel(context);
      requirePlan(context);
      const pending = await runDesignAndConfirmStage(context);
      if (pending.length > 0) {
        return buildOutcome(context, { pendingApprovals: pending });
      }
      return runExecuteJudgeDeliver(context);
    }
    case 'CASES_DRAFTED':
    case 'VALIDATING': {
      requirePlan(context);
      const pending = await validateAndConfirmExisting(context);
      if (pending.length > 0) {
        return buildOutcome(context, { pendingApprovals: pending });
      }
      return runExecuteJudgeDeliver(context);
    }
    case 'AWAITING_CONFIRMATION':
      return handleAwaiting(context);
    case 'READY_TO_EXECUTE':
      return handleReadyToExecute(context);
    case 'EXECUTING':
      return runExecuteJudgeDeliver(context);
    case 'JUDGING':
      await runJudgeStage(context);
      return runDeliverStageOnly(context);
    case 'DELIVERING':
      return runDeliverStageOnly(context);
    default: {
      throw new V1Error('CONFIG', `未知的断点安全状态：${String(lastSafe)}`, {
        reasonCode: 'schema_invalid',
      });
    }
  }
}

async function runDeliverStageOnly(context: RunContext): Promise<TaskRunOutcome> {
  const beforeDeliver = await settleCancelBoundary(context);
  if (beforeDeliver) {
    return beforeDeliver;
  }
  await enforceResidueFree(context, {
    reasonPrefix: '交付前写清理存在残留',
    stage: 'deliver',
  });
  const delivered = await runDeliverStage(context);
  if (delivered) {
    return delivered;
  }
  return buildOutcome(context, { verdicts: context.verdicts ?? loadVerdictFiles(context) });
}

export async function runTaskStart(
  options: TaskStartOptions,
  deps: OrchestratorDeps = {},
): Promise<TaskRunOutcome> {
  const projectDir = path.resolve(options.project.dir);
  const nowFn = deps.now ?? (() => new Date());
  const bundlePath = path.resolve(options.bundlePath);
  const rawBundle = loadBundleFile(bundlePath);
  const configLoaded = loadConfigForStart(projectDir, options.configPath);
  const config = configLoaded.config;
  if (!options.configPath && configLoaded.path === null) {
    writeTextAtomic(path.join(projectDir, 'aitest.yaml'), YAML.stringify(defaultConfigV1(), { lineWidth: 0 }));
    for (const dir of ['inputs', 'tasks', 'knowledge/v1', 'knowledge/v1/recipes']) {
      ensureDir(path.join(projectDir, dir));
    }
  }
  const declared = isAutonomyLevel(rawBundle.task?.autonomy_level)
    ? rawBundle.task.autonomy_level
    : config.orchestrator.autonomy_default;
  const autonomy = resolveAutonomyLevel(declared, options.autonomy);
  const providedTaskId = rawBundle.task?.task_id;
  const taskId =
    typeof providedTaskId === 'string' && providedTaskId.trim() !== ''
      ? providedTaskId
      : generateTaskId(nowFn(), `${rawBundle.bundle_id}:${nowFn().toISOString()}`);
  const taskDir = options.outDir
    ? path.resolve(options.outDir)
    : taskPaths(projectDir, taskId).dir;
  if (options.outDir) {
    registerTaskLocation(projectDir, taskId, taskDir);
  }
  const lock = acquireTaskLock(taskDir, taskId, { now: nowFn });
  try {
    if (taskExists(projectDir, taskId)) {
      throw new V1Error('CONFIG', `任务已存在：${taskId}`, {
        reasonCode: 'validation_failed',
        hint: '使用新的任务 ID，或对已有任务执行 task resume/status',
      });
    }
    const paths = ensureTaskDirs(projectDir, taskId);
    writeTextAtomic(paths.inputBundle, fs.readFileSync(bundlePath, 'utf8'));
    const rawGapCount = Array.isArray(rawBundle.gaps) ? rawBundle.gaps.length : 0;
    const doc = createTaskDocument({
      taskId,
      projectId: options.project.data.identity.id,
      goal: rawBundle.task.goal,
      autonomy,
      input: {
        bundle_id: rawBundle.bundle_id,
        bundle_path: portableTaskPath(projectDir, paths.dir, paths.inputBundle),
        bundle_sha256: sha256File(paths.inputBundle),
        gaps_count: rawGapCount,
        degraded: (rawBundle.gaps ?? []).some((gap) => gap.severity === 'degrading'),
      },
      config,
      model: null,
      now: nowFn(),
    });
    doc.artifacts.input_bundle = portableTaskPath(projectDir, paths.dir, paths.inputBundle);
    saveTaskDocument(projectDir, doc);
    // 先写 CREATED 断点：输入校验阻塞后仍可按断点恢复。
    const initialContext = buildContext({
      project: options.project,
      taskDir: paths.dir,
      doc,
      config,
      bundle: rawBundle,
      adapter: deps.adapter ?? (undefined as unknown as BrainAdapter),
      deps,
      nowFn,
    });
    initialContext.warnings = [...configLoaded.warnings];
    writeTaskCheckpoint(initialContext, 'CREATED');
    let resources: AdapterResources;
    try {
      resources = createAdapterFor(
        projectDir,
        config,
        paths.dir,
        deps,
        nowFn,
        doc.budgets,
        doc.retries.brain.used,
      );
    } catch (error) {
      gateRecord(initialContext, 'G1', 'failed', { error: errorMessage(error) });
      blockFromError(initialContext, error);
    }
    initialContext.adapter = resources.adapter;
    initialContext.brainBudget = resources.budget;
    initialContext.brainRecorder = resources.recorder;
    doc.version.model = resources.adapter.describe().model ?? null;
    doc.version.backend = resources.adapter.describe().backend;
    doc.updated_at = nowIso(nowFn());
    saveTaskDocument(projectDir, doc);
    return await runInputStages(initialContext, rawBundle, options.dryRun === true)
      .then((outcome) => {
        applyFailOn(outcome, options.failOn ?? []);
        return outcome;
      });
  } finally {
    lock.release();
  }
}

function outcomeFromCompletedDoc(
  projectDir: string,
  doc: TaskDocument,
): TaskRunOutcome {
  const paths = taskPaths(projectDir, doc.task_id);
  return {
    task_id: doc.task_id,
    task_dir: displayTaskDir(projectDir, paths.dir),
    state: doc.state,
    gaps: [],
    blockers: doc.blockers,
    artifacts: doc.artifacts,
    next_action: nextActionForTaskState(doc.state),
  };
}

export async function runTaskResume(
  options: TaskResumeOptions,
  deps: OrchestratorDeps = {},
): Promise<TaskRunOutcome> {
  const projectDir = path.resolve(options.project.dir);
  const nowFn = deps.now ?? (() => new Date());
  const initialDoc = loadTaskDocument(projectDir, options.taskId);
  if (initialDoc.state === 'COMPLETED') {
    const completedTaskDir = taskDirOf(projectDir, initialDoc.task_id);
    clearCancelRequest(completedTaskDir);
    const outcome = outcomeFromCompletedDoc(projectDir, initialDoc);
    outcome.verdicts = readVerdictFiles(taskPaths(projectDir, initialDoc.task_id).verdicts);
    applyFailOn(outcome, options.failOn ?? []);
    return outcome;
  }
  if (TERMINAL_FAIL_STATES.has(initialDoc.state)) {
    throw new V1Error('USAGE', `任务已处于终态 ${initialDoc.state}，无法恢复`, {
      reasonCode: 'invalid_argument',
      details: { state: initialDoc.state },
    });
  }
  const taskDir = taskDirOf(projectDir, options.taskId);
  const lock = acquireTaskLock(taskDir, options.taskId, { now: nowFn });
  try {
    const doc = loadTaskDocument(projectDir, options.taskId);
    const checkpoint = verifyCheckpoint({
      projectDir,
      taskDir,
      taskId: doc.task_id,
      doc,
    });
    const bundle = loadBundleFile(path.join(taskDir, 'input-bundle.yaml'));
    const configLoaded = loadConfigV1(projectDir);
    const config = configLoaded.config;
    let resources: AdapterResources;
    try {
      resources = createAdapterFor(
        projectDir,
        config,
        taskDir,
        deps,
        nowFn,
        doc.budgets,
        doc.retries.brain.used,
      );
    } catch (error) {
      blockFromError(
        { doc, projectDir, nowFn, paths: taskPaths(projectDir, doc.task_id) },
        error,
      );
    }
    const context = buildContext({
      project: options.project,
      taskDir,
      doc,
      config,
      bundle,
      adapter: resources.adapter,
      deps,
      nowFn,
    });
    context.brainBudget = resources.budget;
    context.brainRecorder = resources.recorder;
    context.warnings = [...configLoaded.warnings];
    let outcome: TaskRunOutcome;
    if (doc.state === 'AWAITING_CONFIRMATION') {
      outcome = await handleAwaiting(context);
    } else if (doc.state === 'BLOCKED') {
      outcome = await handleResumeFromBlocked(context, checkpoint.last_safe_state);
    } else if (doc.state === 'CREATED') {
      outcome = await runInputStages(context, bundle, false);
    } else if (doc.state === 'INTAKEN' || doc.state === 'UNDERSTANDING') {
      outcome = await continuePipeline(context);
    } else if (doc.state === 'MODEL_READY' || doc.state === 'PLANNING') {
      const planStatus = await runPlanStage(context);
      if (planStatus === 'awaiting') {
        outcome = buildOutcome(context, { pendingApprovals: ['plan'] });
      } else {
        const pending = await runDesignAndConfirmStage(context);
        outcome =
          pending.length > 0
            ? buildOutcome(context, { pendingApprovals: pending })
            : await runExecuteJudgeDeliver(context);
      }
    } else if (doc.state === 'PLAN_READY') {
      outcome = await handleResumeFromBlocked(context, 'PLAN_READY');
    } else if (doc.state === 'DESIGNING') {
      outcome = await handleResumeFromBlocked(context, 'DESIGNING');
    } else if (doc.state === 'CASES_DRAFTED' || doc.state === 'VALIDATING') {
      outcome = await handleResumeFromBlocked(context, doc.state);
    } else if (doc.state === 'READY_TO_EXECUTE') {
      outcome = await handleReadyToExecute(context);
    } else if (doc.state === 'EXECUTING') {
      outcome = await runExecuteJudgeDeliver(context);
    } else if (doc.state === 'JUDGING') {
      await runJudgeStage(context);
      outcome = await runDeliverStageOnly(context);
    } else if (doc.state === 'DELIVERING') {
      outcome = await runDeliverStageOnly(context);
    } else {
      outcome = buildOutcome(context, { verdicts: context.verdicts });
    }
    applyFailOn(outcome, options.failOn ?? []);
    return outcome;
  } finally {
    lock.release();
  }
}

function requireConfirmScope(value: string): 'plan' | 'cases' | 'write' {
  if (value === 'plan' || value === 'cases' || value === 'write') {
    return value;
  }
  throw new V1Error('USAGE', `未知的确认范围：${value}`, {
    reasonCode: 'invalid_argument',
    hint: '--scope 可选 plan / cases / write',
  });
}

export async function runTaskConfirm(
  options: TaskConfirmOptions,
  deps: OrchestratorDeps = {},
): Promise<TaskConfirmOutcome> {
  const projectDir = path.resolve(options.project.dir);
  const nowFn = deps.now ?? (() => new Date());
  const scope = requireConfirmScope(options.scope);
  const by = options.by.trim();
  if (by.length === 0) {
    throw new V1Error('USAGE', '确认必须提供 --by', {
      reasonCode: 'invalid_argument',
      hint: '确认必须由用户本人执行，用 --by 填写真实姓名；程序不提供默认值',
    });
  }
  const taskDir = taskDirOf(projectDir, options.taskId);
  const lock = acquireTaskLock(taskDir, options.taskId, { now: nowFn });
  try {
    const doc = loadTaskDocument(projectDir, options.taskId);
    if (doc.state !== 'AWAITING_CONFIRMATION' && doc.state !== 'READY_TO_EXECUTE') {
      throw new V1Error('USAGE', `当前任务不在待确认阶段：${doc.state}`, {
        reasonCode: 'invalid_argument',
        details: { state: doc.state },
      });
    }
    const paths = taskPaths(projectDir, doc.task_id);
    const bundle = loadBundleFile(paths.inputBundle);
    const config = loadConfigV1(projectDir).config;
    const context = buildContext({
      project: options.project,
      taskDir,
      doc,
      config,
      bundle,
      adapter: deps.adapter ?? (undefined as unknown as BrainAdapter),
      deps,
      nowFn,
    });
    let confirmationRefs: string[] = [];
    let approval: unknown;
    if (scope === 'plan') {
      const plan = requirePlan(context);
      const created = createPlanApproval({
        projectDir,
        taskId: doc.task_id,
        taskDir,
        plan,
        approvedBy: by,
        ...(options.note ? { note: options.note } : {}),
        now: nowFn(),
      });
      upsertApprovalRecord(doc, planApprovalRecord(created));
      confirmationRefs = [created.relative];
      approval = created.approval;
      let pending: string[];
      if (designCompleted(context)) {
        const casesBundle = loadTaskCases(context);
        pending =
          casesBundle.cases.length > 0
            ? pendingBeforeExecution(context, casesBundle.cases)
            : ['design'];
      } else {
        const previous = Array.isArray(doc.pending_approvals) ? doc.pending_approvals : [];
        pending = previous.filter((item) => item !== 'plan');
      }
      rememberPending(context, pending);
      if (pending.length === 0 && designCompleted(context)) {
        setState(context, 'READY_TO_EXECUTE', '计划与用例确认齐全，等待执行');
        gateRecord(context, 'G5', 'passed', { confirmations: 0 });
        context.doc.updated_at = stamp(context);
        saveTaskDocument(projectDir, context.doc);
        writeTaskCheckpoint(context, 'READY_TO_EXECUTE');
      } else if (pending.length === 0) {
        doc.status_reason = '计划已确认，执行 task resume 继续';
        doc.updated_at = stamp(context);
        saveTaskDocument(projectDir, doc);
      } else {
        markGatePending(context, 'G5', { pending });
        setState(context, 'AWAITING_CONFIRMATION', pendingReason(pending));
      }
    } else if (scope === 'cases') {
      const casesBundle = loadTaskCases(context);
      if (!designCompleted(context) || casesBundle.cases.length === 0) {
        throw new V1Error('USAGE', '当前任务尚未进入用例确认阶段：设计与静态校验未完成或用例为空', {
          reasonCode: 'invalid_argument',
          details: {
            state: doc.state,
            design: doc.stages.design?.status,
            validate: doc.stages.validate?.status,
          },
        });
      }
      const selectedIds = options.all === true
        ? casesBundle.cases.map((candidate) => candidate.id)
        : [...(options.caseIds ?? [])];
      if (selectedIds.length === 0) {
        throw new V1Error('USAGE', '确认用例需要通过 --case 指定用例或用 --all 确认全部', {
          reasonCode: 'invalid_argument',
        });
      }
      const confirmations: unknown[] = [];
      for (const caseId of selectedIds) {
        const candidate = casesBundle.cases.find((item) => item.id === caseId);
        if (!candidate) {
          throw new V1Error('USAGE', `未找到所选用例：${caseId}`, {
            reasonCode: 'invalid_argument',
          });
        }
        const caseFile = path.join(paths.casesDraft, `${candidate.id}.yaml`);
        const confirmed = createTaskCaseConfirmation({
          project: options.project,
          taskId: doc.task_id,
          taskDir,
          caseFile,
          by,
          ...(options.acceptMigration !== undefined
            ? { acceptMigration: options.acceptMigration }
            : {}),
          now: nowFn(),
        });
        upsertApprovalRecord(
          doc,
          caseApprovalRecord(projectDir, doc.task_id, taskDir, confirmed.confirmation),
        );
        confirmationRefs.push(confirmed.confirmation_ref);
        confirmations.push(confirmed.confirmation);
      }
      approval = confirmations.length === 1 ? confirmations[0] : { confirmations };
    } else {
      const plan = requirePlan(context);
      const casesBundle = loadTaskCases(context);
      if (!designCompleted(context) || casesBundle.cases.length === 0) {
        throw new V1Error('USAGE', '当前任务尚未进入写确认阶段：设计与静态校验未完成或用例为空', {
          reasonCode: 'invalid_argument',
          details: {
            state: doc.state,
            design: doc.stages.design?.status,
            validate: doc.stages.validate?.status,
          },
        });
      }
      const created = createWriteApproval({
        project: options.project,
        projectDir,
        taskId: doc.task_id,
        taskDir,
        bundle,
        plan,
        cases: casesBundle.cases,
        selectedCaseIds: options.caseIds ?? [],
        all: options.all === true,
        ...(options.approvalRef ? { approvalRef: options.approvalRef } : {}),
        approvedBy: by,
        ...(options.note ? { note: options.note } : {}),
        now: nowFn(),
      });
      upsertApprovalRecord(doc, writeApprovalRecord(created));
      confirmationRefs = [created.relative];
      approval = created.approval;
    }
    let pending: string[] = [];
    if (scope !== 'plan') {
      const casesBundle = context.cases ? { cases: context.cases } : loadTaskCases(context);
      try {
        pending = pendingBeforeExecution(context, casesBundle.cases);
      } catch (error) {
        blockFromError(context, error);
      }
      if (pending.length === 0) {
        rememberPending(context, []);
        setState(context, 'READY_TO_EXECUTE');
        gateRecord(context, 'G5', 'passed', { confirmations: casesBundle.cases.length });
        context.doc.updated_at = stamp(context);
        saveTaskDocument(projectDir, context.doc);
        writeTaskCheckpoint(context, 'READY_TO_EXECUTE');
      } else {
        rememberPending(context, pending);
        markGatePending(context, 'G5', { pending });
        setState(context, 'AWAITING_CONFIRMATION', pendingReason(pending));
      }
    } else if (Array.isArray(doc.pending_approvals)) {
      pending = doc.pending_approvals;
    }
    return {
      task_id: doc.task_id,
      approval_type: scope,
      confirmation_refs: confirmationRefs,
      approval,
      state: doc.state,
      next_action: pending.length === 0 ? 'continue' : 'confirm',
    };
  } finally {
    lock.release();
  }
}

export async function runTaskCancel(
  options: TaskCancelOptions,
  deps: OrchestratorDeps = {},
): Promise<TaskCancelOutcome> {
  const projectDir = path.resolve(options.project.dir);
  const nowFn = deps.now ?? (() => new Date());
  const taskDir = taskDirOf(projectDir, options.taskId);
  const resumable = options.resumable === true;
  const reason = options.reason?.trim();
  let doc = loadTaskDocument(projectDir, options.taskId);
  const idempotentCancelled = (): TaskCancelOutcome => {
    clearCancelRequest(taskDir);
    const ledger = CleanupLedger.load(taskPaths(projectDir, doc.task_id).cleanupLedger);
    const residue = ledger?.residue() ?? [];
    return {
      task_id: doc.task_id,
      state: 'CANCELLED',
      cleanup: { attempted: false, ok: residue.length === 0, residue },
    };
  };
  const rejectResumableTerminal = (): never => {
    throw new V1Error('USAGE', `任务已处于终态 ${doc.state}，不支持 --resumable`, {
      reasonCode: 'invalid_argument',
      details: { state: doc.state },
    });
  };
  if (doc.state === 'CANCELLED') {
    if (resumable) {
      rejectResumableTerminal();
    }
    return idempotentCancelled();
  }
  if (isTerminalState(doc.state)) {
    throw new V1Error('USAGE', `任务已处于终态 ${doc.state}，无法取消`, {
      reasonCode: 'invalid_argument',
      details: { state: doc.state },
    });
  }
  if (resumable) {
    assertResumableCancelPrerequisites(taskDir, doc);
  }
  const writeActiveRequest = (): TaskCancelOutcome => {
    const mode: 'cancel' | 'resumable' = resumable ? 'resumable' : 'cancel';
    writeCancelRequest(taskDir, {
      taskId: doc.task_id,
      mode,
      ...(reason ? { reason } : {}),
      requestedAt: nowIso(nowFn()),
    });
    try {
      const audit = new AuditLog(options.project, `task:${doc.task_id}`);
      audit.record({
        kind: 'task',
        action: 'cancel.request',
        effect: 'metadata',
        decision: 'allow',
        detail: `写入取消请求：mode=${mode} reason=${reason || '未提供原因'}`,
      });
    } catch {
      // 审计写入失败不阻断取消请求落盘。
    }
    const ledger = CleanupLedger.load(taskPaths(projectDir, doc.task_id).cleanupLedger);
    const residue = ledger?.residue() ?? [];
    const requestRef = portableTaskPath(projectDir, taskDir, cancelRequestPath(taskDir));
    return {
      task_id: doc.task_id,
      state: 'CANCEL_REQUESTED',
      cleanup: { attempted: false, ok: residue.length === 0, residue },
      cancellation: { requested: true, mode, request_ref: requestRef },
    };
  };
  if (hasActiveExecutor(taskDir, doc, nowFn)) {
    return writeActiveRequest();
  }
  let lock: ReturnType<typeof acquireTaskLock>;
  try {
    lock = acquireTaskLock(taskDir, doc.task_id, { now: nowFn });
  } catch (error) {
    if (error instanceof V1Error && error.reasonCode === 'task_locked') {
      return writeActiveRequest();
    }
    throw error;
  }
  try {
    doc = loadTaskDocument(projectDir, options.taskId);
    if (doc.state === 'CANCELLED') {
      if (resumable) {
        rejectResumableTerminal();
      }
      return idempotentCancelled();
    }
    if (isTerminalState(doc.state)) {
      throw new V1Error('USAGE', `任务已处于终态 ${doc.state}，无法取消`, {
        reasonCode: 'invalid_argument',
        details: { state: doc.state },
      });
    }
    if (resumable) {
      assertResumableCancelPrerequisites(taskDir, doc);
    }
    const paths = taskPaths(projectDir, doc.task_id);
    const mode: 'cancel' | 'resumable' = resumable ? 'resumable' : 'cancel';
    const now = nowFn();
    const timestamp = nowIso(now);
    clearCancelRequest(taskDir);
    const writeTask = taskHasWriteCases(taskDir);
    const existingLedger = CleanupLedger.load(paths.cleanupLedger);
    let recovered: { attempted: boolean; ok: boolean; residue: CleanupResidue[] } = {
      attempted: false,
      ok: existingLedger ? existingLedger.residue().length === 0 : true,
      residue: existingLedger?.residue() ?? [],
    };
    if (existingLedger) {
      recovered = await existingLedger.cleanupPending(deps.cleanupPendingWrite);
      existingLedger.save(paths.cleanupLedger);
    }
    const residue = existingLedger ? existingLedger.residue() : [];
    try {
      const audit = new AuditLog(options.project, `task:${doc.task_id}`);
      audit.record({
        kind: 'task',
        action: 'cancel',
        effect: 'metadata',
        decision: 'allow',
        detail: `取消任务：${reason || '未提供原因'}`,
      });
    } catch {
      // 审计写入失败不阻断取消收口。
    }
    const cancelMeta = {
      requested_at: timestamp,
      mode,
      ...(reason ? { reason } : {}),
    };
    let summary: CleanupSummary | undefined;
    if (writeTask) {
      const closureResult = writeWriteClosure({
        projectDir,
        taskDir,
        taskId: doc.task_id,
        state: residue.length > 0 ? 'BLOCKED' : resumable ? 'BLOCKED' : 'CANCELLED',
        now: nowFn,
        cancel: cancelMeta,
      });
      summary = closureResult.summary;
      doc.artifacts.write_closure = portableTaskPath(projectDir, taskDir, closureResult.file);
      const plansDir = path.join(taskDir, 'write-plans');
      if (exists(plansDir)) {
        doc.artifacts.write_plans_dir = portableTaskPath(projectDir, taskDir, plansDir);
      }
      doc.cleanup = summary;
    } else if (existingLedger) {
      const snapshot = existingLedger.snapshot();
      summary = computeCleanupSummary({
        entries: snapshot.entries,
        residue: snapshot.residue,
        ledgerRef: portableTaskPath(projectDir, taskDir, paths.cleanupLedger),
        at: timestamp,
      });
      doc.cleanup = summary;
    }
    const cancellationBase = {
      requested_at: timestamp,
      mode,
      ...(reason ? { reason } : {}),
      resolved_at: timestamp,
    };
    if (residue.length > 0) {
      const reasonText = `写清理存在残留：${residue.map((item) => item.reason).join('；')}`;
      if (doc.state !== 'BLOCKED') {
        assertTransition(doc.state, 'BLOCKED');
      }
      doc.state = 'BLOCKED';
      doc.blockers.push(
        normalizeBlocker({
          code: 'blocked:irreversible',
          category: 'irreversible',
          reason_code: 'blocked_irreversible',
          message: reasonText,
        }),
      );
      doc.status_reason = reasonText;
      doc.cancellation = { ...cancellationBase, outcome: 'residue' };
      doc.updated_at = timestamp;
      saveTaskDocument(projectDir, doc);
      return {
        task_id: doc.task_id,
        state: 'BLOCKED',
        cleanup: { attempted: recovered.attempted, ok: recovered.ok, residue },
        cancellation: { requested: true, mode },
        ...(summary ? { cleanup_summary: summary } : {}),
      };
    }
    if (resumable) {
      const previousState = doc.state;
      const executeStatus = doc.stages.execute?.status;
      if (previousState !== 'BLOCKED') {
        assertTransition(previousState, 'BLOCKED');
      }
      doc.state = 'BLOCKED';
      doc.blockers.push({
        code: 'blocked:tool',
        category: 'tool',
        message: '写阶段已取消（可恢复）',
      });
      doc.status_reason = `写阶段取消（可恢复）${
        summary
          ? `：清理 attempted=${summary.attempted} ok=${summary.ok} residue=${summary.residue} pending=${summary.pending}`
          : ''
      }`;
      doc.cancellation = { ...cancellationBase, outcome: 'resumable_stop' };
      const checkpoint = readCheckpointDocument(taskDir);
      if (
        checkpoint &&
        checkpoint.last_safe_state !== 'EXECUTING' &&
        (previousState === 'EXECUTING' ||
          executeStatus === 'running' ||
          executeStatus === 'blocked')
      ) {
        const updated = writeCheckpoint({
          projectDir,
          taskDir,
          taskId: doc.task_id,
          lastSafeState: 'EXECUTING',
          completedCaseIds: checkpoint.completed_case_ids,
          executedCases: checkpoint.executed_cases,
          budget: checkpoint.budget,
          writeLedgerCursor: checkpoint.write_ledger_cursor,
          now: nowFn(),
        });
        applyCheckpointRef(doc, projectDir, updated, taskDir);
      }
      doc.updated_at = timestamp;
      saveTaskDocument(projectDir, doc);
      return {
        task_id: doc.task_id,
        state: 'BLOCKED',
        cleanup: { attempted: recovered.attempted, ok: true, residue: [] },
        cancellation: { requested: true, mode },
        ...(summary ? { cleanup_summary: summary } : {}),
      };
    }
    assertTransition(doc.state, 'CANCELLED');
    doc.state = 'CANCELLED';
    doc.status_reason = reason ? `取消原因：${reason}` : '任务已取消';
    doc.cancellation = { ...cancellationBase, outcome: 'cancelled' };
    doc.updated_at = timestamp;
    saveTaskDocument(projectDir, doc);
    return {
      task_id: doc.task_id,
      state: 'CANCELLED',
      cleanup: { attempted: recovered.attempted, ok: true, residue: [] },
      cancellation: { requested: true, mode },
      ...(summary ? { cleanup_summary: summary } : {}),
    };
  } finally {
    lock.release();
  }
}

export function readTaskStatus(projectDir: string, taskId: string): {
  doc: TaskDocument;
  data: TaskStatusData;
  exit_code: number;
} {
  const doc = loadTaskDocument(projectDir, taskId);
  return {
    doc,
    data: taskStatusData(doc),
    exit_code: exitCodeForTaskState(doc.state),
  };
}

export function readTaskWithPaths(
  projectDir: string,
  taskId: string,
): { doc: TaskDocument; paths: TaskPaths } {
  const doc = loadTaskDocument(projectDir, taskId);
  return { doc, paths: taskPaths(projectDir, taskId) };
}

export function readTaskList(projectDir: string, options: Parameters<typeof listTaskDocuments>[1] = {}): TaskListResult {
  return listTaskDocuments(projectDir, options);
}

export type { TaskListItem, TaskListResult };
export { STAGE_NAMES };
