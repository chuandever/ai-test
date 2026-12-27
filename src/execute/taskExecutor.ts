import path from 'node:path';

import { runApplyPlan } from '../core/applyRunner.js';
import { AuditLog } from '../core/audit.js';
import { normalizeBlocker, splitBlockers } from '../core/blocked.js';
import { runCase, type CaseDriver } from '../core/caseRunner.js';
import { AitestError } from '../core/errors.js';
import { ensureDir, exists, nowIso, relativePosix, timestampId } from '../core/fsx.js';
import { acquireWriteLock } from '../core/lock.js';
import { writeRunArtifacts } from '../core/report.js';
import { environmentMeta, versionMeta } from '../core/runMeta.js';
import { V1Error } from '../contracts/errors.js';
import { shortHash8 } from '../contracts/loader.js';
import type { EvidenceType, TestCaseV1, WriteApproval } from '../contracts/types.js';
import type {
  Blocker,
  BlockedCategory,
  CapabilityLoadResult,
  CaseDefinition,
  CaseStep,
  EnvironmentSpec,
  ExpectedItem,
  LoadedProject,
  RunResult,
  StepResult,
  WritePlan,
} from '../types.js';
import type { WriteDriver } from '../core/writeDriver.js';
import type { EvidencePlanItem } from '../judge/evidenceGate.js';
import {
  TaskBudget,
  isBudgetExceededError,
  type TaskBudgetSnapshot,
} from './budget.js';
import { isCapabilityAvailableV1, missingCaseCapabilities } from './capabilityOutlet.js';
import { buildCapabilityTable } from '../plan/capability.js';
import { CleanupLedger, type CleanupLedgerSnapshot } from './cleanupLedger.js';
import {
  createRetryingCaseDriver,
  normalizeRetryPolicy,
  runWithRetries,
  shouldRetryCase,
  type RetryPolicy,
} from './retry.js';

export type TaskEvidencePlanItem = EvidencePlanItem;

export interface TaskExpectedItem extends ExpectedItem {
  source?: NonNullable<TestCaseV1['expected_items']>[number]['source'];
  evidence_type?: EvidenceType[];
  acceptance_criterion_ids?: string[];
}

export type TaskCaseStep = Record<string, unknown> & {
  id?: string;
  action: string;
  covers?: string[];
  evidence?: { types?: EvidenceType[]; on?: 'always' | 'failure' };
};

export interface TaskCaseDefinition {
  id: string;
  title: string;
  description?: string;
  read_only: boolean;
  write?: boolean;
  phase?: 1 | 2;
  requires?: string[];
  requirement_ids?: string[];
  knowledge_refs?: string[];
  on_failure?: 'stop' | 'continue_readonly';
  expected_items?: TaskExpectedItem[];
  evidence_plan?: { items: TaskEvidencePlanItem[]; min_completeness?: number };
  steps: TaskCaseStep[];
  cleanup?: { steps: TaskCaseStep[]; always_run: true };
  plan_id?: string;
  test_point_ids?: string[];
  source?: TestCaseV1['source'];
  metadata?: TestCaseV1['metadata'];
  capability_claims?: TestCaseV1['capability_claims'];
  [key: string]: unknown;
}

export interface TaskCaseInput {
  definition: TaskCaseDefinition;
  caseFile: string;
}

export interface WritePlanExecution {
  plan: WritePlan;
  planFile: string;
  capabilities: CapabilityLoadResult;
  driver: WriteDriver;
  environment: EnvironmentSpec;
  /** 钩子释放写会话资源；taskExecutor 在用例 finally 中调用。 */
  dispose?: () => void | Promise<void>;
}

export interface WritePlanForContext {
  definition: TaskCaseDefinition;
  caseIndex: number;
  /** 当前任务 ID；写计划工厂据此定位 write-plans 落盘目录。 */
  taskId?: string;
  runId: string;
  runDir: string;
  evidenceDir: string;
  audit: AuditLog;
  project: LoadedProject;
  /** 生效写审批（由编排层在 G5 校验通过后注入；编译期用于 capability_hashes/approval_ref 交叉核对）。 */
  approval?: WriteApproval;
  /** 生效项目执行环境（由编排层按输入与项目环境解析后注入）。 */
  environment?: EnvironmentSpec;
}

export type WritePlanOutcome = WritePlanExecution | WritePlanCompileOutcomeFailure | undefined;

/** 编译失败时的预检阻塞描述，由写计划工厂返回，不抛出异常。 */
export interface WritePlanCompileOutcomeFailure {
  ok: false;
  reasonCode: 'case_static_invalid' | 'capability_missing' | 'out_of_phase_write' | 'write_approval_required';
  message: string;
  details?: Record<string, unknown>;
}

export type WritePlanCompileFailure = WritePlanCompileOutcomeFailure;

export type TaskExecutionMode = 'readonly' | 'readonly_then_write' | 'full';

export interface DriverFactoryContext {
  caseDefinition: TaskCaseDefinition;
  caseIndex: number;
  runId: string;
  runDir: string;
  evidenceDir: string;
  audit: AuditLog;
  project: LoadedProject;
}

export interface TaskExecutorOptions {
  taskId: string;
  project: LoadedProject;
  cases: TaskCaseInput[];
  driver?: CaseDriver;
  createDriver?: (context: DriverFactoryContext) => CaseDriver | Promise<CaseDriver>;
  /** 写用例的执行资源；其 driver 由调用方持有并负责释放；未提供时写用例按当前模式收口。 */
  writePlanFor?: (
    definition: TaskCaseDefinition,
    caseIndex: number,
    context?: WritePlanForContext,
  ) => WritePlanOutcome | Promise<WritePlanOutcome>;
  mode?: TaskExecutionMode;
  budget?: TaskBudget;
  retry?: Partial<RetryPolicy>;
  taskDir?: string;
  acquireWriteLock?: boolean;
  /** 传给 runCase 的严格门禁；默认开启，显式传 false 才放宽为迁移模式。 */
  strictRun?: boolean;
  continueOnFailure?: boolean;
  env?: NodeJS.ProcessEnv;
  now?: () => Date;
  ledgerFile?: string;
  /** 协作式取消检查，透传给写计划执行器在步骤边界判断。 */
  shouldCancel?: () => boolean;
  /** 生效写审批与执行环境；由编排层注入并透传给 writePlanFor 上下文。 */
  approval?: WriteApproval;
  environment?: EnvironmentSpec;
  /** 释放由 createDriver 创建的只读驱动；未提供时尝试调用驱动的 close/dispose。 */
  disposeDriver?: (driver: CaseDriver, context: DriverFactoryContext) => void | Promise<void>;
  onCaseExecuted?: (record: ExecutedCaseRecord) => void | Promise<void>;
}

export interface ExecutedCaseRecord {
  case_id: string;
  case_file: string;
  case_definition: TaskCaseDefinition;
  run_id: string;
  run: RunResult;
  run_dir: string;
  run_dir_relative: string;
  attempts: number;
  retried: boolean;
  /** 本次用例执行中只读步骤触发的重试次数，供任务级重试预算对账与审计。 */
  step_retries_used: number;
  capability_missing: string[];
  route: 'readonly' | 'write' | 'preflight';
  ledger_entries: string[];
  /** 写阶段被取消请求中断的未完成运行；不写入 checkpoint 与判定。 */
  interrupted?: boolean;
}

export interface SkippedCase {
  case_id: string;
  case_file: string;
  reason: string;
}

export interface TaskExecutionResult {
  task_id: string;
  task_dir: string;
  status: 'completed' | 'blocked';
  cases: ExecutedCaseRecord[];
  skipped_cases: SkippedCase[];
  ledger: CleanupLedgerSnapshot;
  budget: TaskBudgetSnapshot;
  /** 本任务所有用例累计的步骤重试次数。 */
  step_retries_used: number;
  blockers: Blocker[];
}

export type PreflightBlockReason =
  | { kind: 'capability_missing'; missing: string[] }
  | { kind: 'out_of_phase_write' }
  | { kind: 'write_approval_required' }
  | {
      kind: 'write_compile_failed';
      reasonCode: WritePlanCompileOutcomeFailure['reasonCode'];
      message: string;
      details?: Record<string, unknown>;
    };

export function isWriteCaseDefinition(definition: TaskCaseDefinition): boolean {
  if (definition.write === true || definition.phase === 2 || definition.read_only === false) {
    return true;
  }
  return definition.steps.some((step) => step.write === true);
}

function isBlockedCategory(value: unknown): value is BlockedCategory {
  return value === 'tool' || value === 'environment' || value === 'data' || value === 'irreversible';
}

function caseMeta(definition: TaskCaseDefinition, caseFile: string): NonNullable<RunResult['case']> {
  return {
    id: definition.id,
    title: definition.title,
    file: caseFile,
    read_only: definition.read_only,
    ...(definition.requirement_ids && definition.requirement_ids.length > 0
      ? { requirement_ids: definition.requirement_ids }
      : {}),
    ...(definition.requires && definition.requires.length > 0
      ? { requires: definition.requires }
      : {}),
    ...(definition.write === true || definition.phase === 2 ? { write: true } : {}),
  };
}

function buildBlockedRun(params: {
  project: LoadedProject;
  definition: TaskCaseDefinition;
  caseFile: string;
  runId: string;
  startedAt: string;
  finishedAt: string;
  step: StepResult;
  blocker: Blocker;
}): RunResult {
  const environment = environmentMeta(params.project);
  const version = versionMeta(params.project);
  return {
    run_id: params.runId,
    kind: 'case',
    project: params.project.data.identity.name,
    started_at: params.startedAt,
    finished_at: params.finishedAt,
    status: 'blocked',
    state: { value: 'unknown', source: 'unknown' },
    environment,
    version,
    tool_version: version.tool,
    summary: {
      total: 1,
      passed: 0,
      failed: 0,
      blocked: 1,
      unverified: 0,
      blocked_by_category: { [params.blocker.category ?? 'tool']: 1 },
    },
    case: caseMeta(params.definition, params.caseFile),
    steps: [params.step],
    blockers: [params.blocker],
    primary_blocker: params.blocker,
    secondary_blockers: [],
    evidence_dir: '',
    audit_file: '',
  };
}

/** 生成执行前收口的阻塞结果：不触发驱动、不执行任何步骤。 */
export function buildPreflightBlockedRunResult(input: {
  project: LoadedProject;
  definition: TaskCaseDefinition;
  caseFile: string;
  runId: string;
  reason: PreflightBlockReason;
  startedAt?: string;
  finishedAt?: string;
}): RunResult {
  const startedAt = input.startedAt ?? new Date().toISOString();
  const finishedAt = input.finishedAt ?? startedAt;
  let code: string;
  let message: string;
  let hint: string;
  let reasonCode: string;
  let readback: Record<string, unknown>;
  const caseId = input.definition.id;
  switch (input.reason.kind) {
    case 'capability_missing': {
      code = 'CAPABILITY_MISSING';
      reasonCode = `capability_missing:${input.reason.missing[0] ?? 'unknown'}`;
      message = `能力缺失：用例 ${caseId} 需要 ${input.reason.missing.join(', ')}，当前不可用`;
      hint = '补齐能力实现后再执行；缺能力不得退化成页面可达或断言通过。';
      readback = {
        case_id: caseId,
        missing_capabilities: input.reason.missing,
        declared_capabilities: input.definition.requires ?? [],
      };
      break;
    }
    case 'out_of_phase_write': {
      code = 'OUT_OF_PHASE_WRITE';
      reasonCode = 'out_of_phase_write';
      message = `阶段外写：用例 ${caseId} 声明了写动作，只读阶段不执行写用例`;
      hint = '写用例只能在获得授权的写能力阶段执行；只读阶段不发出任何写请求。';
      readback = { case_id: caseId, phase: input.definition.phase ?? 2 };
      break;
    }
    case 'write_compile_failed': {
      const compileCode = input.reason.reasonCode;
      if (compileCode === 'capability_missing') {
        code = 'CAPABILITY_MISSING';
        const capability =
          typeof input.reason.details?.capability === 'string' &&
          input.reason.details.capability.trim().length > 0
            ? input.reason.details.capability.trim()
            : undefined;
        reasonCode = capability ? `capability_missing:${capability}` : 'capability_missing';
      } else if (compileCode === 'out_of_phase_write') {
        code = 'OUT_OF_PHASE_WRITE';
        reasonCode = 'out_of_phase_write';
      } else if (compileCode === 'write_approval_required') {
        code = 'WRITE_APPROVAL_REQUIRED';
        reasonCode = 'write_approval_required';
      } else {
        code = 'BLOCKED';
        reasonCode = 'case_static_invalid';
      }
      message = input.reason.message || `写用例编译失败：${caseId}`;
      hint = '修正写用例能力步骤声明后重新确认并执行；编译失败不发出任何写请求。';
      readback = { case_id: caseId, reason_code: reasonCode };
      break;
    }
    case 'write_approval_required':
    default: {
      code = 'WRITE_APPROVAL_REQUIRED';
      reasonCode = 'write_approval_required';
      message = `写授权缺失：用例 ${caseId} 缺少已授权的写计划或写审批`;
      hint = '完成写授权与审批后再执行写用例。';
      readback = { case_id: caseId };
      break;
    }
  }
  const blocker = normalizeBlocker({
    step_id: 'preflight',
    code,
    category: 'tool',
    reason_code: reasonCode,
    message,
    hint,
  });
  const step: StepResult = {
    index: 0,
    id: 'preflight',
    action: 'preflight',
    status: 'blocked',
    started_at: startedAt,
    duration_ms: 0,
    target: `preflight ${caseId}`,
    assertions: [],
    evidence: [],
    readback,
    error: {
      code,
      category: 'tool',
      reason_code: reasonCode,
      message,
      hint,
    },
  };
  return buildBlockedRun({
    project: input.project,
    definition: input.definition,
    caseFile: input.caseFile,
    runId: input.runId,
    startedAt,
    finishedAt,
    step,
    blocker,
  });
}

function blockerFromError(error: unknown): Blocker {
  if (error instanceof V1Error) {
    const category = isBlockedCategory(error.details?.category) ? error.details.category : undefined;
    return normalizeBlocker({
      code: error.code === 'BLOCKED' ? `blocked:${category ?? 'tool'}` : error.code,
      ...(category ? { category } : {}),
      ...(error.reasonCode ? { reason_code: error.reasonCode } : {}),
      message: error.message,
      ...(error.hint ? { hint: error.hint } : {}),
    });
  }
  if (error instanceof AitestError) {
    const reasonCode =
      typeof error.details?.reason_code === 'string' ? error.details.reason_code : undefined;
    const category = isBlockedCategory(error.details?.category) ? error.details.category : undefined;
    return normalizeBlocker({
      code: error.code === 'BLOCKED' ? `blocked:${category ?? 'tool'}` : error.code,
      ...(category ? { category } : {}),
      ...(reasonCode ? { reason_code: reasonCode } : {}),
      message: error.message,
      ...(error.hint ? { hint: error.hint } : {}),
    });
  }
  return normalizeBlocker({
    code: 'blocked:tool',
    message: error instanceof Error ? error.message : String(error),
  });
}

function buildErrorBlockedRunResult(input: {
  project: LoadedProject;
  definition: TaskCaseDefinition;
  caseFile: string;
  runId: string;
  startedAt: string;
  finishedAt: string;
  error: unknown;
}): RunResult {
  const blocker = blockerFromError(input.error);
  const step: StepResult = {
    index: 0,
    id: 'execute',
    action: 'execute',
    status: 'blocked',
    started_at: input.startedAt,
    duration_ms: 0,
    target: `execute ${input.definition.id}`,
    assertions: [],
    evidence: [],
    error: {
      code: blocker.code,
      ...(blocker.category ? { category: blocker.category } : {}),
      ...(blocker.reason_code ? { reason_code: blocker.reason_code } : {}),
      message: blocker.message,
      ...(blocker.hint ? { hint: blocker.hint } : {}),
    },
  };
  return buildBlockedRun({
    project: input.project,
    definition: input.definition,
    caseFile: input.caseFile,
    runId: input.runId,
    startedAt: input.startedAt,
    finishedAt: input.finishedAt,
    step,
    blocker,
  });
}

function budgetBlocker(error: AitestError): Blocker {
  const reasonCode =
    typeof error.details?.reason_code === 'string' ? error.details.reason_code : 'budget_exceeded';
  return normalizeBlocker({
    code: 'blocked:tool',
    category: 'tool',
    reason_code: reasonCode,
    message: error.message,
    ...(error.hint ? { hint: error.hint } : {}),
  });
}

function decorateRunResult(
  run: RunResult,
  params: { project: LoadedProject; audit: AuditLog; runDir: string; evidenceDir: string },
): void {
  run.evidence_dir = relativePosix(params.project.dir, params.evidenceDir);
  run.audit_file = relativePosix(params.project.dir, path.join(params.runDir, 'audit.jsonl'));
  run.summary.requests_read = params.audit.events.filter(
    (event) => event.effect === 'read' && event.decision === 'allow' && Boolean(event.method),
  ).length;
  run.summary.requests_blocked = params.audit.events.filter(
    (event) => event.effect === 'write' && event.decision === 'deny' && Boolean(event.method),
  ).length;
  run.summary.requests_background = params.audit.events.filter(
    (event) => event.effect === 'session' && event.background === true,
  ).length;
  run.summary.ui_blocked = run.steps.filter(
    (step) => step.error?.code === 'READ_ONLY_GUARD',
  ).length;
  const networkFile = path.join(params.runDir, 'network.jsonl');
  if (exists(networkFile)) {
    run.network_file = relativePosix(params.project.dir, networkFile);
  }
  const consoleFile = path.join(params.runDir, 'console.jsonl');
  if (exists(consoleFile)) {
    run.console_file = relativePosix(params.project.dir, consoleFile);
  }
}

function makeRunId(now: Date, taskId: string, caseId: string, index: number): string {
  return `${timestampId('case', now)}-${shortHash8(`${taskId}:${caseId}:${index}`)}`;
}

async function disposeOwnedDriver(
  driver: CaseDriver,
  context: DriverFactoryContext,
  hook: TaskExecutorOptions['disposeDriver'],
): Promise<void> {
  try {
    if (hook) {
      await hook(driver, context);
      return;
    }
    const candidate = driver as CaseDriver & { close?: () => unknown; dispose?: () => unknown };
    if (typeof candidate.close === 'function') {
      await candidate.close();
      return;
    }
    if (typeof candidate.dispose === 'function') {
      await candidate.dispose();
    }
  } catch {
    // 驱动释放失败不应覆盖已完成的用例结果；资源由调用方兜底回收。
  }
}

/**
 * 任务级执行编排：按用例路由到只读包装或写计划执行，统一做预算、重试、能力对账、
 * 清理账本与运行产物落盘。判定不在本层发生，执行结果交给判定引擎独立计算。
 */
export async function executeTask(options: TaskExecutorOptions): Promise<TaskExecutionResult> {
  const now = options.now ?? (() => new Date());
  const mode = options.mode ?? 'readonly';
  const retryPolicy = normalizeRetryPolicy(options.retry);
  const budget =
    options.budget ??
    new TaskBudget({
      now: () => now().getTime(),
    });
  const taskDir = options.taskDir
    ? path.resolve(options.taskDir)
    : path.join(options.project.dir, 'tasks', options.taskId);
  ensureDir(taskDir);
  const ledger = options.ledgerFile
    ? (CleanupLedger.load(options.ledgerFile, {
        now,
        cleanupRetries: retryPolicy.cleanup_retries,
      }) ?? new CleanupLedger({ now, cleanupRetries: retryPolicy.cleanup_retries }))
    : new CleanupLedger({ now, cleanupRetries: retryPolicy.cleanup_retries });
  const taskBlockers: Blocker[] = [];
  const executed: ExecutedCaseRecord[] = [];
  const skipped: SkippedCase[] = [];
  let totalStepRetries = 0;
  let stopped = false;
  let stopReason = '';
  const capabilityTable = buildCapabilityTable(undefined, options.project);
  const isCapabilityAvailable = (name: string): boolean | undefined => {
    const entry = capabilityTable.entries.find((item) => item.capability === name);
    return entry ? entry.available : isCapabilityAvailableV1(name);
  };

  for (let index = 0; index < options.cases.length; index += 1) {
    const item = options.cases[index] as TaskCaseInput;
    const caseId = item.definition.id;
    if (
      !stopped &&
      options.shouldCancel?.() &&
      (index > 0 || !isWriteCaseDefinition(item.definition))
    ) {
      stopped = true;
      stopReason = '写阶段取消';
      skipped.push({ case_id: caseId, case_file: item.caseFile, reason: stopReason });
      continue;
    }
    if (stopped) {
      skipped.push({ case_id: caseId, case_file: item.caseFile, reason: stopReason });
      continue;
    }
    try {
      budget.assertTime();
      budget.assertCase();
    } catch (error) {
      if (isBudgetExceededError(error)) {
        const blocker = budgetBlocker(error);
        taskBlockers.push(blocker);
        stopped = true;
        stopReason = `任务预算阻塞：${String(blocker.reason_code ?? 'budget_exceeded')}`;
        skipped.push({ case_id: caseId, case_file: item.caseFile, reason: stopReason });
        continue;
      }
      throw error;
    }
    budget.recordCase();

    const runId = makeRunId(now(), options.taskId, caseId, index);
    const runDir = path.join(taskDir, 'runs', runId);
    const evidenceDir = path.join(runDir, 'screenshots');
    ensureDir(runDir);
    ensureDir(evidenceDir);
    const audit = new AuditLog(options.project, runId, runDir);
    const context: DriverFactoryContext = {
      caseDefinition: item.definition,
      caseIndex: index,
      runId,
      runDir,
      evidenceDir,
      audit,
      project: options.project,
    };
    const ledgerStart = ledger.list().length;
    let run: RunResult | undefined;
    let route: ExecutedCaseRecord['route'] = 'readonly';
    let attempts = 1;
    let retried = false;
    let stepRetriesUsed = 0;
    let capabilityMissing: string[] = [];
    let skipCurrent = false;
    let cancelledThisCase = false;

    try {
      capabilityMissing = missingCaseCapabilities(item.definition, isCapabilityAvailable);
      if (capabilityMissing.length > 0) {
        route = 'preflight';
        run = buildPreflightBlockedRunResult({
          project: options.project,
          definition: item.definition,
          caseFile: item.caseFile,
          runId,
          reason: { kind: 'capability_missing', missing: capabilityMissing },
          startedAt: nowIso(now()),
          finishedAt: nowIso(now()),
        });
      } else if (isWriteCaseDefinition(item.definition)) {
        route = 'write';
        if (mode === 'readonly') {
          route = 'preflight';
          run = buildPreflightBlockedRunResult({
            project: options.project,
            definition: item.definition,
            caseFile: item.caseFile,
            runId,
            reason: { kind: 'out_of_phase_write' },
            startedAt: nowIso(now()),
            finishedAt: nowIso(now()),
          });
        } else {
          const writePlanContext: WritePlanForContext = {
            definition: item.definition,
            caseIndex: index,
            taskId: options.taskId,
            runId,
            runDir,
            evidenceDir,
            audit,
            project: options.project,
            ...(options.approval ? { approval: options.approval } : {}),
            ...(options.environment ? { environment: options.environment } : {}),
          };
          const planOutcome = await options.writePlanFor?.(item.definition, index, writePlanContext);
          const compileFailure =
            planOutcome && 'ok' in planOutcome && planOutcome.ok === false ? planOutcome : undefined;
          const planExecution = compileFailure
            ? undefined
            : (planOutcome as WritePlanExecution | undefined);
          if (compileFailure) {
            route = 'preflight';
            run = buildPreflightBlockedRunResult({
              project: options.project,
              definition: item.definition,
              caseFile: item.caseFile,
              runId,
              reason: {
                kind: 'write_compile_failed',
                reasonCode: compileFailure.reasonCode,
                message: compileFailure.message,
                ...(compileFailure.details ? { details: compileFailure.details } : {}),
              },
              startedAt: nowIso(now()),
              finishedAt: nowIso(now()),
            });
          } else if (!planExecution) {
            route = 'preflight';
            run = buildPreflightBlockedRunResult({
              project: options.project,
              definition: item.definition,
              caseFile: item.caseFile,
              runId,
              reason: { kind: 'write_approval_required' },
              startedAt: nowIso(now()),
              finishedAt: nowIso(now()),
            });
          } else {
            let lock: ReturnType<typeof acquireWriteLock> | undefined;
            try {
              try {
                budget.assertWrite();
              } catch (error) {
                if (isBudgetExceededError(error)) {
                  const blocker = budgetBlocker(error);
                  taskBlockers.push(blocker);
                  stopped = true;
                  stopReason = `任务预算阻塞：${String(blocker.reason_code ?? 'write_budget_exceeded')}`;
                  skipped.push({ case_id: caseId, case_file: item.caseFile, reason: stopReason });
                  skipCurrent = true;
                } else {
                  throw error;
                }
              }
              if (!skipCurrent) {
                lock =
                  options.acquireWriteLock === false
                    ? undefined
                    : acquireWriteLock(options.project, runId);
                run = await runApplyPlan({
                  project: options.project,
                  plan: planExecution.plan,
                  planFile: planExecution.planFile,
                  capabilities: planExecution.capabilities,
                  driver: planExecution.driver,
                  audit,
                  runId,
                  environment: planExecution.environment,
                  startedAt: nowIso(now()),
                  onProgress: (partial, progress) => {
                    ledger.recordRunProgress(caseId, partial, progress);
                    if (options.ledgerFile) {
                      ledger.save(options.ledgerFile);
                    }
                  },
                  ...(options.shouldCancel ? { shouldCancel: options.shouldCancel } : {}),
                });
                if (!run.case) {
                  run.case = caseMeta(item.definition, item.caseFile);
                }
                ledger.recordRunResult(caseId, run);
                const cancelledRun =
                  options.shouldCancel?.() === true &&
                  run.blockers.some(
                    (blocker) =>
                      blocker.code === 'blocked:tool' &&
                      typeof blocker.message === 'string' &&
                      blocker.message.includes('写阶段取消'),
                  );
                if (cancelledRun) {
                  cancelledThisCase = true;
                  stopped = true;
                  stopReason = '写阶段取消';
                }
                const caseLedgerEntries = ledger.list().slice(ledgerStart);
                if (caseLedgerEntries.some((entry) => entry.residue) && run.status !== 'blocked') {
                  run.status = 'blocked';
                  const residueBlocker = normalizeBlocker({
                    code: 'blocked:irreversible',
                    category: 'irreversible',
                    reason_code: 'blocked_irreversible',
                    message: '写清理账本存在残留：清理/恢复未完成',
                  });
                  run.blockers.push(residueBlocker);
                  run.primary_blocker = splitBlockers(run.blockers).primary;
                }
                try {
                  budget.recordWrite(run.write?.writes ?? 0);
                } catch (error) {
                  if (isBudgetExceededError(error)) {
                    const blocker = budgetBlocker(error);
                    taskBlockers.push(blocker);
                    run.status = 'blocked';
                    run.blockers.push(blocker);
                    run.primary_blocker = splitBlockers(run.blockers).primary;
                    stopped = true;
                    stopReason = `任务预算阻塞：${String(blocker.reason_code ?? 'write_budget_exceeded')}`;
                  } else {
                    throw error;
                  }
                }
              }
            } finally {
              lock?.release();
              try {
                await planExecution.dispose?.();
              } catch {
                // 资源释放失败不覆盖用例结果，由进程兜底回收。
              }
            }
          }
        }
      } else {
        route = 'readonly';
        const resolveDriver = async (): Promise<{ driver: CaseDriver; owned: boolean }> => {
          if (options.createDriver) {
            return { driver: await options.createDriver(context), owned: true };
          }
          if (options.driver) {
            return { driver: options.driver, owned: false };
          }
          throw new AitestError('BLOCKED', '未提供只读执行驱动', {
            details: { category: 'environment', reason_code: 'browser_unavailable' },
          });
        };
        const outcome = await runWithRetries(
          async () => {
            const resolved = await resolveDriver();
            try {
              const driver =
                retryPolicy.step_retries > 0
                  ? createRetryingCaseDriver(resolved.driver, retryPolicy.step_retries, {
                      onRetry: () => {
                        stepRetriesUsed += 1;
                      },
                    })
                  : resolved.driver;
              return await runCase({
                project: options.project,
                definition: item.definition as unknown as CaseDefinition,
                caseFile: item.caseFile,
                driver,
                runId,
                startedAt: nowIso(now()),
                strict: options.strictRun !== false,
                continueOnFailure: options.continueOnFailure === true,
                env: options.env,
              });
            } finally {
              if (resolved.owned) {
                await disposeOwnedDriver(resolved.driver, context, options.disposeDriver);
              }
            }
          },
          {
            retries: retryPolicy.case_retries,
            shouldRetry: (result) => shouldRetryCase(result, item.definition, retryPolicy),
          },
        );
        run = outcome.value;
        attempts = outcome.attempts;
        retried = outcome.retried;
      }
    } catch (error) {
      if (isBudgetExceededError(error)) {
        const blocker = budgetBlocker(error);
        taskBlockers.push(blocker);
        stopped = true;
        stopReason = `任务预算阻塞：${String(blocker.reason_code ?? 'budget_exceeded')}`;
        skipped.push({ case_id: caseId, case_file: item.caseFile, reason: stopReason });
        continue;
      }
      run = buildErrorBlockedRunResult({
        project: options.project,
        definition: item.definition,
        caseFile: item.caseFile,
        runId,
        startedAt: nowIso(now()),
        finishedAt: nowIso(now()),
        error,
      });
    }
    if (skipCurrent || !run) {
      continue;
    }

    decorateRunResult(run, { project: options.project, audit, runDir, evidenceDir });
    audit.record({
      kind: 'case',
      action: 'execute',
      effect: 'metadata',
      decision: 'allow',
      detail: `用例 ${caseId} 执行完成：${run.status}`,
    });
    writeRunArtifacts(options.project, runDir, run);
    if (options.ledgerFile) {
      ledger.save(options.ledgerFile);
    }
    const ledgerEntries = ledger.list().slice(ledgerStart).map((entry) => entry.ledger_id);
    const record: ExecutedCaseRecord = {
      case_id: caseId,
      case_file: item.caseFile,
      case_definition: item.definition,
      run_id: runId,
      run,
      run_dir: runDir,
      run_dir_relative: relativePosix(options.project.dir, runDir),
      attempts,
      retried,
      step_retries_used: stepRetriesUsed,
      capability_missing: capabilityMissing,
      route,
      ledger_entries: ledgerEntries,
      ...(cancelledThisCase ? { interrupted: true } : {}),
    };
    totalStepRetries += stepRetriesUsed;
    executed.push(record);
    if (options.onCaseExecuted) {
      await options.onCaseExecuted(record);
    }
  }

  if (ledger.hasResidue()) {
    const residue = ledger.residue();
    taskBlockers.push(
      normalizeBlocker({
        code: 'blocked:irreversible',
        category: 'irreversible',
        reason_code: 'blocked_irreversible',
        message: `写清理账本存在残留：${residue.map((item) => item.reason).join('；')}`,
      }),
    );
  }
  if (options.ledgerFile) {
    ledger.save(options.ledgerFile);
  }
  return {
    task_id: options.taskId,
    task_dir: taskDir,
    status: taskBlockers.length > 0 ? 'blocked' : 'completed',
    cases: executed,
    skipped_cases: skipped,
    ledger: ledger.snapshot(),
    budget: budget.snapshot(),
    step_retries_used: totalStepRetries,
    blockers: taskBlockers,
  };
}

export { CleanupLedger };
export type { CleanupLedgerSnapshot, RetryPolicy, TaskBudgetSnapshot };
export type { CaseStep };
