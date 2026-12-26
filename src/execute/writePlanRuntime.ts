import fs from 'node:fs';
import path from 'node:path';

import YAML from 'yaml';

import { V1Error } from '../contracts/errors.js';
import { validateWithSchema } from '../contracts/loader.js';
import type {
  CapabilityHash,
  CleanupReadbackTotals,
  CleanupResidue,
  CleanupSummary,
  WriteApproval,
  WriteClosure,
  WriteClosureCase,
  WriteClosureEntry,
  WriteClosurePostCleanupReadback,
  WritePlansManifest,
} from '../contracts/types.js';
import {
  openSession,
  type BrowserSession,
  type OpenSessionOptions,
} from '../core/browser.js';
import { blockedEnvironmentError, configError } from '../core/errors.js';
import {
  ensureDir,
  exists,
  nowIso,
  readJsonFileOptional,
  relativePosix,
  sha256File,
  writeJsonFile,
} from '../core/fsx.js';
import { loadCapabilities } from '../core/capability.js';
import { PlaywrightWriteDriver } from '../core/writeDriver.js';
import type {
  EnvironmentSpec,
  LoadedProject,
  PostCleanupReadbackRecord,
  RunResult,
  WritePlan,
} from '../types.js';
import { CleanupLedger, type CleanupLedgerEntry, type CleanupLedgerSnapshot } from './cleanupLedger.js';
import type {
  WritePlanCompileOutcomeFailure,
  WritePlanExecution,
  WritePlanForContext,
  WritePlanOutcome,
} from './taskExecutor.js';
import { compileFailureToOutcome, compileWriteCase } from './writeCaseCompiler.js';
import { prepareSession } from './writeCleanup.js';

export interface WritePlanRuntimeOptions {
  project: LoadedProject;
  taskId?: string;
  env?: NodeJS.ProcessEnv;
  now?: () => Date;
  headed?: boolean;
  timeoutMs?: number;
  /** 测试注入：替换真实浏览器会话打开逻辑。 */
  sessionFactory?: (
    project: LoadedProject,
    options: OpenSessionOptions,
  ) => Promise<BrowserSession>;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function portablePath(projectDir: string, taskDir: string, absolute: string): string {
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

function sortedCapabilityHashes(hashes: readonly CapabilityHash[]): CapabilityHash[] {
  const byId = new Map<string, string>();
  for (const item of hashes) {
    const existing = byId.get(item.capability_id);
    if (existing !== undefined && existing !== item.sha256) {
      throw new V1Error('CONFIG', `能力哈希冲突：同一能力存在不同 sha256：${item.capability_id}`, {
        reasonCode: 'confirmation_hash_mismatch',
        details: { capability_id: item.capability_id, hashes: [existing, item.sha256] },
      });
    }
    byId.set(item.capability_id, item.sha256);
  }
  return [...byId.entries()]
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([capability_id, sha256]) => ({ capability_id, sha256 }));
}

/** 从用例声明提取写审批需要覆盖的能力：requires ∪ capability_claims（只读能力不强制入审批）。 */
function approvalCapabilitiesOf(definition: {
  requires?: unknown;
  capability_claims?: unknown;
}): string[] {
  const ids = new Set<string>();
  if (Array.isArray(definition.requires)) {
    for (const item of definition.requires) {
      if (typeof item === 'string' && item.trim() !== '') {
        ids.add(item.trim());
      }
    }
  }
  if (Array.isArray(definition.capability_claims)) {
    for (const claim of definition.capability_claims) {
      if (
        claim &&
        typeof claim === 'object' &&
        typeof (claim as { capability?: unknown }).capability === 'string'
      ) {
        const capability = (claim as { capability: string }).capability.trim();
        if (capability !== '') {
          ids.add(capability);
        }
      }
    }
  }
  return [...ids];
}

function crossCheckApproval(
  approval: WriteApproval | undefined,
  plan: WritePlan,
  approvalCapabilities: readonly string[],
  capabilityHashes: readonly CapabilityHash[],
): WritePlanCompileOutcomeFailure | undefined {
  if (!approval) {
    return undefined;
  }
  if (plan.approval_ref && approval.approval_ref !== plan.approval_ref) {
    return {
      ok: false,
      reasonCode: 'write_approval_required',
      message: `写审批引用与写计划不一致：${approval.approval_ref} ≠ ${plan.approval_ref}`,
      details: { expected: plan.approval_ref, recorded: approval.approval_ref },
    };
  }
  const uncovered = approvalCapabilities.filter((id) => !approval.capability_ids.includes(id));
  if (uncovered.length > 0) {
    return {
      ok: false,
      reasonCode: 'write_approval_required',
      message: `写审批未覆盖用例能力：${uncovered.join('、')}`,
      details: { missing_capabilities: uncovered },
    };
  }
  if (approval.capability_hashes !== undefined) {
    const declared = sortedCapabilityHashes(approval.capability_hashes);
    const declaredById = new Map(declared.map((item) => [item.capability_id, item.sha256]));
    const compiledById = new Map(capabilityHashes.map((item) => [item.capability_id, item.sha256]));
    for (const capabilityId of approval.capability_ids) {
      const compiledSha = compiledById.get(capabilityId);
      if (compiledSha === undefined) {
        // 审批覆盖的测试点能力可能未被当前用例引用；能力文件存在性由 verifyWriteApproval 校验。
        continue;
      }
      const recorded = declaredById.get(capabilityId);
      if (recorded === undefined) {
        throw new V1Error('CONFIG', `写审批缺少能力哈希：${capabilityId}`, {
          reasonCode: 'confirmation_hash_mismatch',
          hint: '重新执行 aitest task confirm --scope write 生成与当前能力文件绑定的审批',
          details: { capability_id: capabilityId },
        });
      }
      if (recorded !== compiledSha) {
        throw new V1Error('CONFIG', `写审批能力哈希与当前能力定义不一致：${capabilityId}`, {
          reasonCode: 'confirmation_hash_mismatch',
          hint: '能力文件变化后旧审批失效；重新执行 aitest task confirm --scope write',
          details: { capability_id: capabilityId, expected: compiledSha, recorded },
        });
      }
    }
  }
  return undefined;
}

function resolveRuntimeEnvironment(
  project: LoadedProject,
  context: WritePlanForContext | undefined,
): EnvironmentSpec {
  if (context?.environment) {
    return context.environment;
  }
  const environments = project.data.environments ?? [];
  const environment = environments[0];
  if (!environment || !environment.base_url) {
    throw configError(
      '项目尚未配置被测系统地址',
      '执行 aitest ask 查看待确认问题，或编辑 project.yaml 的 environments[0].base_url',
    );
  }
  return environment;
}

function writePlanFileAtomic(file: string, content: string): void {
  ensureDir(path.dirname(file));
  const temporary = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(temporary, content, 'utf8');
  fs.renameSync(temporary, file);
}

function persistWritePlan(params: {
  projectDir: string;
  taskDir: string;
  taskId: string;
  plan: WritePlan;
  capabilityIds: readonly string[];
  capabilityHashes: readonly CapabilityHash[];
  now: () => Date;
}): { planFile: string; relativePath: string; sha256: string } {
  const plansDir = path.join(params.taskDir, 'write-plans');
  ensureDir(plansDir);
  const planFile = path.join(plansDir, `${params.plan.id.replace(/^write-plan-/, '')}.yaml`);
  const yaml = YAML.stringify(params.plan, { lineWidth: 0 });
  writePlanFileAtomic(planFile, yaml);
  const sha256 = sha256File(planFile);
  const relativePath = portablePath(params.projectDir, params.taskDir, planFile);
  const manifestFile = path.join(plansDir, 'manifest.json');
  const existing = readJsonFileOptional<WritePlansManifest>(manifestFile);
  const plans = Array.isArray(existing?.plans) ? [...existing.plans] : [];
  const caseId = params.plan.id.replace(/^write-plan-/, '');
  const entry = {
    case_id: caseId,
    path: relativePath,
    sha256,
    compiled_at: nowIso(params.now()),
    capability_ids: [...params.capabilityIds],
    capability_hashes: sortedCapabilityHashes(params.capabilityHashes),
  };
  const index = plans.findIndex((item) => item.case_id === caseId);
  if (index >= 0) {
    plans[index] = entry;
  } else {
    plans.push(entry);
  }
  const manifest: WritePlansManifest = {
    schema: 'aitest/write-plans@1',
    task_id: params.taskId,
    plans,
  };
  const validation = validateWithSchema('write-plans', manifest);
  if (!validation.valid) {
    throw new V1Error('CONFIG', '写计划清单不符合 aitest/write-plans@1 约束', {
      reasonCode: 'schema_invalid',
      details: { errors: validation.errors },
    });
  }
  writeJsonFile(manifestFile, manifest);
  return { planFile, relativePath, sha256 };
}

/**
 * 生产写计划工厂：编译写用例、落盘 WritePlan 与清单、准备独立写会话并返回可释放的执行资源。
 * 编译与审批交叉核对失败返回预检阻塞描述；写会话准备失败抛环境类阻塞，不发出任何写请求。
 */
export function createWritePlanExecutionFactory(
  options: WritePlanRuntimeOptions,
): (
  definition: WritePlanForContext['definition'],
  caseIndex: number,
  context?: WritePlanForContext,
) => Promise<WritePlanOutcome> {
  const defaultProject = options.project;
  const now = options.now ?? (() => new Date());
  return async (definition, _caseIndex, context): Promise<WritePlanOutcome> => {
    const project = context?.project ?? defaultProject;
    const taskId = context?.taskId ?? options.taskId;
    let environment: EnvironmentSpec;
    try {
      environment = resolveRuntimeEnvironment(project, context);
    } catch (error) {
      return {
        ok: false,
        reasonCode: 'case_static_invalid',
        message: errorMessage(error),
      };
    }
    const compiled = compileWriteCase({
      definition: definition as unknown as Parameters<typeof compileWriteCase>[0]['definition'],
      project,
      environment,
      ...(taskId ? { taskId } : {}),
      now,
    });
    if (!compiled.ok) {
      return compileFailureToOutcome(compiled.errors);
    }
    const crossCheck = crossCheckApproval(
      context?.approval,
      compiled.plan,
      approvalCapabilitiesOf(
        definition as unknown as { requires?: unknown; capability_claims?: unknown },
      ),
      compiled.capabilityHashes,
    );
    if (crossCheck) {
      return crossCheck;
    }
    let planFile = '';
    if (taskId && context?.runDir) {
      const taskDir = path.dirname(path.dirname(path.resolve(context.runDir)));
      try {
        const persisted = persistWritePlan({
          projectDir: path.resolve(project.dir),
          taskDir,
          taskId,
          plan: compiled.plan,
          capabilityIds: compiled.capabilityIds,
          capabilityHashes: compiled.capabilityHashes,
          now,
        });
        planFile = persisted.relativePath;
      } catch (error) {
        return {
          ok: false,
          reasonCode: 'case_static_invalid',
          message: `写计划落盘失败：${errorMessage(error)}`,
        };
      }
    }
    if (!context) {
      return {
        ok: false,
        reasonCode: 'write_approval_required',
        message: '写计划执行缺少运行上下文',
      };
    }
    const env = options.env ?? process.env;
    let session: BrowserSession | undefined;
    try {
      const openOptions: OpenSessionOptions = {
        headed: options.headed === true,
        runId: context.runId,
        audit: context.audit,
        evidenceDir: context.evidenceDir,
        env,
        timeoutMs: options.timeoutMs ?? 30_000,
        runDir: context.runDir,
      };
      session =
        options.sessionFactory !== undefined
          ? await options.sessionFactory(project, openOptions)
          : await openSession(project, openOptions);
      await prepareSession(session, project, context.audit, env, false, environment);
    } catch (error) {
      if (session) {
        await session.close().catch(() => undefined);
      }
      if (error instanceof V1Error) {
        throw error;
      }
      const details = (error as { details?: Record<string, unknown> })?.details;
      if (
        (error as { code?: string })?.code === 'BLOCKED' &&
        typeof details?.reason_code === 'string'
      ) {
        throw blockedEnvironmentError(String(details.reason_code), errorMessage(error));
      }
      throw blockedEnvironmentError('browser_unavailable', `写会话准备失败：${errorMessage(error)}`);
    }
    const driver = new PlaywrightWriteDriver(session, project, environment.base_url, context.audit);
    let disposed = false;
    const dispose = async (): Promise<void> => {
      if (disposed) {
        return;
      }
      disposed = true;
      try {
        driver.revoke();
      } finally {
        await session!.close().catch(() => undefined);
      }
    };
    const execution: WritePlanExecution = {
      plan: compiled.plan,
      planFile: planFile || `write-plan-${definition.id}`,
      capabilities: loadCapabilities(project),
      driver,
      environment,
      dispose,
    };
    return execution;
  };
}

// ---------- 写闭环证据与清理摘要 ----------

export interface WriteClosureWriteOptions {
  projectDir: string;
  taskDir: string;
  taskId: string;
  state: string;
  now: () => Date;
  cancel?: { requested_at: string; mode: 'cancel' | 'resumable'; reason?: string };
  resume?: {
    resumed_at: string;
    completed_before: number;
    remaining_cases: string[];
    final_state?: string;
  };
}

export interface WriteClosureWriteResult {
  closure: WriteClosure;
  summary: CleanupSummary;
  file: string;
  ledgerFile: string;
}

function closureLedgerFile(taskDir: string): string {
  return path.join(taskDir, 'cleanup-ledger.json');
}

function closureOutputFile(taskDir: string): string {
  return path.join(taskDir, 'write-closure.json');
}

function readLedgerSnapshot(taskDir: string): CleanupLedgerSnapshot | undefined {
  const raw = readJsonFileOptional<CleanupLedgerSnapshot>(closureLedgerFile(taskDir));
  if (!raw || !Array.isArray(raw.entries)) {
    return undefined;
  }
  return raw;
}

function readRunResults(taskDir: string): RunResult[] {
  const runsDir = path.join(taskDir, 'runs');
  if (!exists(runsDir)) {
    return [];
  }
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(runsDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const runs: RunResult[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) {
      continue;
    }
    const file = path.join(runsDir, entry.name, 'result.json');
    if (!exists(file)) {
      continue;
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as RunResult;
      if (parsed && typeof parsed === 'object' && parsed.run_id) {
        runs.push(parsed);
      }
    } catch {
      // 损坏的运行结果不纳入闭环证据，避免伪造完成记录。
    }
  }
  return runs.sort((left, right) => {
    const leftAt = left.started_at ?? '';
    const rightAt = right.started_at ?? '';
    return leftAt === rightAt ? left.run_id.localeCompare(right.run_id) : leftAt < rightAt ? -1 : 1;
  });
}

function readCheckpointRuns(taskDir: string): Map<string, string> {
  const checkpoint = readJsonFileOptional<{
    executed_cases?: Array<{ case_id?: string; run_id?: string }>;
  }>(path.join(taskDir, 'checkpoint.json'));
  const map = new Map<string, string>();
  for (const item of checkpoint?.executed_cases ?? []) {
    if (typeof item.run_id === 'string' && typeof item.case_id === 'string') {
      map.set(item.run_id, item.case_id);
    }
  }
  return map;
}

function isWriteRun(run: RunResult): boolean {
  return run.kind === 'apply' || run.write !== undefined;
}

function runCaseId(run: RunResult, checkpointRuns: Map<string, string>): string | undefined {
  if (run.case && typeof run.case.id === 'string' && run.case.id !== '') {
    return run.case.id;
  }
  const fromCheckpoint = checkpointRuns.get(run.run_id);
  if (fromCheckpoint) {
    return fromCheckpoint;
  }
  const planId = run.apply?.plan?.id;
  if (typeof planId === 'string' && planId.startsWith('write-plan-')) {
    return planId.slice('write-plan-'.length);
  }
  return undefined;
}

function totalsOfEntries(entries: readonly CleanupLedgerEntry[]): WriteClosureCase['ledger_totals'] {
  return {
    writes: entries.filter((entry) => entry.status !== 'aborted').length,
    cleaned: entries.filter((entry) => entry.status === 'cleaned').length,
    restored: entries.filter((entry) => entry.status === 'restored').length,
    applied: entries.filter((entry) => entry.status === 'applied').length,
    aborted: entries.filter((entry) => entry.status === 'aborted').length,
    residue: entries.filter((entry) => entry.residue).length,
  };
}

function closureEntryOf(entry: CleanupLedgerEntry): WriteClosureEntry {
  return {
    ledger_id: entry.ledger_id,
    ...(entry.step_id ? { step_id: entry.step_id } : {}),
    operation: entry.operation,
    status: entry.status,
    residue: entry.residue,
    cleanup: {
      attempted: entry.cleanup.attempted,
      ok: entry.cleanup.ok,
      kind: entry.cleanup.kind,
      ...(entry.cleanup.method ? { method: entry.cleanup.method } : {}),
      ...(entry.cleanup.url ? { url: entry.cleanup.url } : {}),
      ...(entry.cleanup.status !== undefined ? { status: entry.cleanup.status } : {}),
      ...(entry.cleanup.readback
        ? {
            readback: {
              passed: entry.cleanup.readback.passed,
              ...(entry.cleanup.readback.values
                ? { values: { ...entry.cleanup.readback.values } }
                : {}),
              ...(entry.cleanup.readback.message
                ? { message: entry.cleanup.readback.message }
                : {}),
            },
          }
        : {}),
    },
  };
}

function normalizePostCleanupReadback(
  records: readonly PostCleanupReadbackRecord[] | undefined,
): WriteClosurePostCleanupReadback[] {
  if (!Array.isArray(records)) {
    return [];
  }
  return records.map((item) => ({
    step_id: String(item.step_id),
    ...(item.capability ? { capability: item.capability } : {}),
    result: item.result,
    ...(item.readback ? { readback: { ...item.readback } } : {}),
    ...(Array.isArray(item.assertions)
      ? { assertions: item.assertions as Array<Record<string, unknown>> }
      : {}),
  }));
}

function residueOfEntries(entries: readonly CleanupLedgerEntry[]): CleanupResidue[] {
  return entries
    .filter((entry) => entry.residue)
    .map((entry) => ({
      ledger_id: entry.ledger_id,
      case_id: entry.case_id,
      operation: entry.operation,
      ...(entry.target ? { target: entry.target } : {}),
      reason: entry.residue_reason ?? entry.cleanup.message ?? '清理残留',
    }));
}

export function computeCleanupSummary(params: {
  entries: readonly CleanupLedgerEntry[];
  residue?: readonly CleanupResidue[];
  postCleanupReadback?: readonly { result: string }[];
  ledgerRef: string;
  at: string;
}): CleanupSummary {
  const entries = params.entries;
  const attempted = entries.filter((entry) => entry.cleanup.attempted === true).length;
  const ok = entries.filter(
    (entry) => entry.cleanup.attempted === true && entry.cleanup.ok === true,
  ).length;
  const residueItems = params.residue ?? residueOfEntries(entries);
  const pending = entries.filter(
    (entry) =>
      entry.cleanup_required !== false &&
      entry.status === 'applied' &&
      entry.cleanup.attempted === false &&
      !entry.residue,
  ).length;
  const withReadback = entries.filter((entry) => entry.cleanup.readback !== undefined);
  const postCleanup = params.postCleanupReadback ?? [];
  const readback: CleanupReadbackTotals = {
    entries_total: withReadback.length,
    entries_passed: withReadback.filter((entry) => entry.cleanup.readback?.passed === true).length,
    post_cleanup_total: postCleanup.length,
    post_cleanup_passed: postCleanup.filter((item) => item.result === 'passed').length,
  };
  return {
    attempted,
    ok,
    residue: residueItems.length,
    pending,
    residue_items: residueItems.map((item) => ({ ...item })),
    readback,
    ledger_ref: params.ledgerRef,
    at: params.at,
  };
}

function aggregateClosure(
  entries: readonly CleanupLedgerEntry[],
  cases: readonly WriteClosureCase[],
): Pick<WriteClosure, 'cleanup' | 'readback' | 'residue'> {
  const cleanup = {
    attempted: entries.filter((entry) => entry.cleanup.attempted === true).length,
    ok: entries.filter(
      (entry) => entry.cleanup.attempted === true && entry.cleanup.ok === true,
    ).length,
    residue: entries.filter((entry) => entry.residue === true).length,
    pending: entries.filter(
      (entry) =>
        entry.cleanup_required !== false &&
        entry.status === 'applied' &&
        entry.cleanup.attempted === false &&
        !entry.residue,
    ).length,
  };
  const entriesWithReadback = entries.filter((entry) => entry.cleanup.readback !== undefined);
  const postCleanup = cases.flatMap((item) => item.post_cleanup_readback);
  return {
    cleanup,
    readback: {
      entries_total: entriesWithReadback.length,
      entries_passed: entriesWithReadback.filter((entry) => entry.cleanup.readback?.passed === true)
        .length,
      post_cleanup_total: postCleanup.length,
      post_cleanup_passed: postCleanup.filter((item) => item.result === 'passed').length,
    },
    residue: residueOfEntries(entries),
  };
}

/** 生成/刷新写闭环证据与清理摘要并落盘。 */
export function writeWriteClosure(options: WriteClosureWriteOptions): WriteClosureWriteResult {
  const { projectDir, taskDir, taskId } = options;
  const ledgerFile = closureLedgerFile(taskDir);
  let ledger = readLedgerSnapshot(taskDir);
  if (!ledger) {
    const empty = new CleanupLedger({ now: options.now }).snapshot();
    ledger = empty;
    writeJsonFile(ledgerFile, { schema: 'aitest/cleanup-ledger@1', ...empty });
  }
  const rawEntries = ledger.entries ?? [];
  const checkpointRuns = readCheckpointRuns(taskDir);
  const runs = readRunResults(taskDir).filter(
    (run) => isWriteRun(run) && runCaseId(run, checkpointRuns) !== undefined,
  );
  const runsByCase = new Map<string, RunResult[]>();
  for (const run of runs) {
    const caseId = runCaseId(run, checkpointRuns)!;
    const list = runsByCase.get(caseId) ?? [];
    list.push(run);
    runsByCase.set(caseId, list);
  }
  const allocated = new Set<CleanupLedgerEntry>();
  const closureCases: WriteClosureCase[] = [];
  for (const [caseId, caseRuns] of runsByCase.entries()) {
    const caseEntries = rawEntries.filter((entry) => entry.case_id === caseId);
    const perRun = new Map<string, CleanupLedgerEntry[]>();
    for (const run of caseRuns) {
      const picked: CleanupLedgerEntry[] = [];
      for (const entry of caseEntries) {
        if (allocated.has(entry)) {
          continue;
        }
        if (entry.at >= run.started_at && entry.at <= run.finished_at) {
          picked.push(entry);
          allocated.add(entry);
        }
      }
      perRun.set(run.run_id, picked);
    }
    const lastRun = caseRuns[caseRuns.length - 1];
    if (lastRun) {
      for (const entry of caseEntries) {
        if (allocated.has(entry)) {
          continue;
        }
        perRun.get(lastRun.run_id)!.push(entry);
        allocated.add(entry);
      }
    }
    for (const run of caseRuns) {
      const entries = perRun.get(run.run_id) ?? [];
      closureCases.push({
        case_id: caseId,
        run_id: run.run_id,
        status: run.status,
        completed: checkpointRuns.get(run.run_id) === caseId,
        ledger_totals: totalsOfEntries(entries),
        entries: entries.map(closureEntryOf),
        post_cleanup_readback: normalizePostCleanupReadback(run.write?.post_cleanup_readback),
      });
    }
  }
  const aggregate = aggregateClosure(rawEntries, closureCases);
  aggregate.residue =
    Array.isArray(ledger.residue) && ledger.residue.length > 0
      ? ledger.residue.map((item) => ({ ...item }))
      : residueOfEntries(rawEntries);
  const existing = readJsonFileOptional<WriteClosure>(closureOutputFile(taskDir));
  const cancel = options.cancel
    ? {
        requested_at: options.cancel.requested_at,
        mode: options.cancel.mode,
        ...(options.cancel.reason ? { reason: options.cancel.reason } : {}),
      }
    : existing?.cancel;
  const resume = options.resume
    ? {
        resumed_at: options.resume.resumed_at,
        final_state: options.resume.final_state ?? options.state,
        completed_before: options.resume.completed_before,
        remaining_cases: [...options.resume.remaining_cases],
      }
    : existing?.resume;
  const closure: WriteClosure = {
    schema: 'aitest/write-closure@1',
    task_id: taskId,
    generated_at: nowIso(options.now()),
    cases: closureCases,
    cleanup: aggregate.cleanup,
    readback: aggregate.readback,
    residue: aggregate.residue,
    ...(cancel ? { cancel } : {}),
    ...(resume ? { resume } : {}),
  };
  const validation = validateWithSchema('write-closure', closure);
  if (!validation.valid) {
    throw new V1Error('CONFIG', '写闭环证据不符合 aitest/write-closure@1 约束', {
      reasonCode: 'schema_invalid',
      details: { errors: validation.errors },
    });
  }
  writeJsonFile(closureOutputFile(taskDir), closure);
  const ledgerRef = portablePath(projectDir, taskDir, ledgerFile);
  const postCleanup = closureCases.flatMap((item) => item.post_cleanup_readback);
  const summary = computeCleanupSummary({
    entries: rawEntries,
    residue: aggregate.residue,
    postCleanupReadback: postCleanup,
    ledgerRef,
    at: nowIso(options.now()),
  });
  return { closure, summary, file: closureOutputFile(taskDir), ledgerFile };
}

export { CleanupLedger };
