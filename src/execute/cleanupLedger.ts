import { readJsonFileOptional, writeJsonFile } from '../core/fsx.js';
import { shortHash8 } from '../contracts/loader.js';
import type { RunResult, WriteActionCleanupContext } from '../types.js';
import { runCleanupWithRetries } from './retry.js';

export interface LedgerReadback {
  passed: boolean;
  values?: Record<string, unknown>;
  message?: string;
}

export interface LedgerCleanup {
  attempted: boolean;
  ok: boolean;
  kind: 'cleanup' | 'restore';
  method?: string;
  url?: string;
  status?: number;
  message?: string;
  readback?: { passed: boolean; values?: Record<string, unknown>; message?: string };
}

export interface LedgerCleanupResult {
  ok: boolean;
  kind?: 'cleanup' | 'restore';
  method?: string;
  url?: string;
  status?: number;
  message?: string;
  readback?: { passed: boolean; values?: Record<string, unknown>; message?: string };
}

export type CleanupLedgerStatus = 'aborted' | 'applied' | 'cleaned' | 'restored' | 'residue';

export interface CleanupLedgerEntry {
  ledger_id: string;
  case_id: string;
  step_id?: string;
  operation: string;
  scope?: string;
  target?: string;
  before: unknown;
  after?: unknown;
  readback: LedgerReadback;
  cleanup: LedgerCleanup;
  /** 是否需要清理/恢复；不可逆或无需清理的写入为 false，不计入待清理集合。 */
  cleanup_required?: boolean;
  status: CleanupLedgerStatus;
  residue: boolean;
  residue_reason?: string;
  error?: string;
  at: string;
  /** 写动作的清理上下文；缺失时恢复只能按 operation/scope 匹配能力。 */
  cleanup_context?: WriteActionCleanupContext;
}

export interface CleanupResidue {
  ledger_id: string;
  case_id: string;
  operation: string;
  target?: string;
  reason: string;
}

export interface CleanupLedgerTotals {
  writes: number;
  cleaned: number;
  restored: number;
  applied: number;
  aborted: number;
  residue: number;
}

export interface CleanupLedgerSnapshot {
  schema?: 'aitest/cleanup-ledger@1';
  entries: CleanupLedgerEntry[];
  residue: CleanupResidue[];
  totals: CleanupLedgerTotals;
}

export interface LedgerWriteInput<T> {
  case_id: string;
  step_id?: string;
  operation: string;
  scope?: string;
  target?: string;
  cleanup_kind?: 'cleanup' | 'restore';
  cleanup_required?: boolean;
  cleanup_retries?: number;
  readBefore: () => Promise<unknown> | unknown;
  execute: () => Promise<T>;
  readAfter?: () => Promise<unknown> | unknown;
  verify?: (after: unknown, before: unknown) => boolean;
  cleanup?: (context: {
    before: unknown;
    after: unknown | undefined;
    result: T | undefined;
    error: unknown;
  }) => Promise<LedgerCleanupResult> | LedgerCleanupResult;
  now?: () => Date;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 任务级写清理账本：每笔写记录原值、执行结果、回读结果与清理/恢复结果；
 * 未提供清理或清理失败一律标记残留，调用方据此阻塞任务并保留现场。
 */
export class CleanupLedger {
  private readonly records: CleanupLedgerEntry[] = [];
  private readonly ingestedRuns = new Set<string>();
  private readonly progressRuns = new Set<string>();
  private readonly runEntries = new Map<string, CleanupLedgerEntry[]>();
  private readonly now: () => Date;
  private readonly defaultCleanupRetries: number;

  constructor(options: { now?: () => Date; cleanupRetries?: number; entries?: CleanupLedgerEntry[] } = {}) {
    this.now = options.now ?? (() => new Date());
    this.defaultCleanupRetries = Math.max(0, Math.floor(options.cleanupRetries ?? 0));
    if (options.entries) {
      this.records.push(...options.entries);
    }
  }

  private timestamp(): string {
    return this.now().toISOString();
  }

  private nextId(caseId: string, operation: string): string {
    return `wl-${shortHash8(`${caseId}:${operation}:${this.records.length + 1}`)}`;
  }

  async recordWrite<T>(
    input: LedgerWriteInput<T>,
  ): Promise<{ result: T; entry: CleanupLedgerEntry }> {
    const startedAt = input.now ? input.now().toISOString() : this.timestamp();
    const cleanupKind = input.cleanup_kind ?? 'cleanup';
    const cleanupRequired = input.cleanup_required !== false;

    let before: unknown;
    try {
      before = await input.readBefore();
    } catch (error) {
      const aborted: CleanupLedgerEntry = {
        ledger_id: this.nextId(input.case_id, input.operation),
        case_id: input.case_id,
        ...(input.step_id ? { step_id: input.step_id } : {}),
        operation: input.operation,
        ...(input.scope ? { scope: input.scope } : {}),
        ...(input.target ? { target: input.target } : {}),
        before: null,
        readback: { passed: false, message: `读取原值失败：${messageOf(error)}` },
        cleanup: { attempted: false, ok: false, kind: cleanupKind },
        status: 'aborted',
        residue: false,
        error: messageOf(error),
        at: startedAt,
      };
      this.records.push(aborted);
      throw error;
    }

    let result: T | undefined;
    let executeError: unknown;
    try {
      result = await input.execute();
    } catch (error) {
      executeError = error;
    }

    let after: unknown;
    let readback: LedgerReadback;
    if (executeError !== undefined) {
      readback = { passed: false, message: `执行失败：${messageOf(executeError)}` };
    } else if (input.readAfter) {
      try {
        after = await input.readAfter();
        const passed = input.verify ? input.verify(after, before) : true;
        readback = {
          passed,
          ...(passed ? {} : { message: '回读校验未通过' }),
        };
      } catch (error) {
        readback = { passed: false, message: `回读失败：${messageOf(error)}` };
      }
    } else {
      after = result;
      readback = { passed: true };
    }

    let cleanup: LedgerCleanup;
    if (!cleanupRequired && !input.cleanup) {
      cleanup = {
        attempted: false,
        ok: true,
        kind: cleanupKind,
        message: '无需清理/恢复',
      };
    } else if (!input.cleanup) {
      cleanup = {
        attempted: false,
        ok: false,
        kind: cleanupKind,
        message: '未提供清理/恢复处理',
      };
    } else {
      const retries = input.cleanup_retries ?? this.defaultCleanupRetries;
      const outcome = await runCleanupWithRetries(
        async () =>
          input.cleanup!({
            before,
            after,
            result,
            error: executeError,
          }),
        {
          retries,
          isSuccess: (value) => value.ok,
        },
      );
      if (outcome.ok && outcome.value) {
        const value = outcome.value;
        cleanup = {
          attempted: true,
          ok: true,
          kind: value.kind ?? cleanupKind,
          ...(value.method ? { method: value.method } : {}),
          ...(value.url ? { url: value.url } : {}),
          ...(value.status !== undefined ? { status: value.status } : {}),
          ...(value.message ? { message: value.message } : {}),
          ...(value.readback ? { readback: value.readback } : {}),
        };
      } else {
        const value = outcome.value;
        cleanup = {
          attempted: true,
          ok: false,
          kind: value?.kind ?? cleanupKind,
          ...(value?.method ? { method: value.method } : {}),
          ...(value?.url ? { url: value.url } : {}),
          ...(value?.status !== undefined ? { status: value.status } : {}),
          message:
            value?.message ??
            (outcome.error !== undefined ? messageOf(outcome.error) : '清理/恢复返回失败'),
          ...(value?.readback ? { readback: value.readback } : {}),
        };
      }
    }

    const residue = !cleanup.ok;
    const status: CleanupLedgerStatus = residue
      ? 'residue'
      : cleanup.attempted
        ? cleanup.kind === 'restore'
          ? 'restored'
          : 'cleaned'
        : 'applied';
    const entry: CleanupLedgerEntry = {
      ledger_id: this.nextId(input.case_id, input.operation),
      case_id: input.case_id,
      ...(input.step_id ? { step_id: input.step_id } : {}),
      operation: input.operation,
      ...(input.scope ? { scope: input.scope } : {}),
      ...(input.target ? { target: input.target } : {}),
      before,
      ...(after !== undefined ? { after } : {}),
      readback,
      cleanup,
      status,
      residue,
      ...(residue ? { residue_reason: cleanup.message ?? '清理/恢复失败' } : {}),
      ...(executeError !== undefined ? { error: messageOf(executeError) } : {}),
      at: startedAt,
    };
    this.records.push(entry);
    if (executeError !== undefined) {
      throw executeError;
    }
    return { result: result as T, entry };
  }

  /** 把写计划执行结果（含写动作、回读与清理记录）汇入任务级账本。 */
  recordRunResult(caseId: string, run: RunResult): CleanupLedgerEntry[] {
    if (!run.write) {
      return [];
    }
    if (this.ingestedRuns.has(run.run_id)) {
      if (!this.progressRuns.has(run.run_id)) {
        return [];
      }
      this.progressRuns.delete(run.run_id);
      return this.replaceRunEntries(caseId, run);
    }
    this.ingestedRuns.add(run.run_id);
    const entries = this.buildRunEntries(caseId, run);
    this.runEntries.set(run.run_id, entries);
    return entries;
  }

  /** 写计划执行过程中的进度落账：同一 run_id 的新快照替换旧条目，供中断恢复使用。 */
  recordRunProgress(
    caseId: string,
    run: RunResult,
    options: { pendingCleanup?: boolean } = {},
  ): CleanupLedgerEntry[] {
    if (!run.write) {
      return [];
    }
    this.ingestedRuns.add(run.run_id);
    this.progressRuns.add(run.run_id);
    return this.replaceRunEntries(caseId, run, options);
  }

  private replaceRunEntries(
    caseId: string,
    run: RunResult,
    options: { pendingCleanup?: boolean } = {},
  ): CleanupLedgerEntry[] {
    const previous = this.runEntries.get(run.run_id) ?? [];
    if (previous.length > 0) {
      const remove = new Set(previous);
      const kept = this.records.filter((entry) => !remove.has(entry));
      this.records.length = 0;
      this.records.push(...kept);
    }
    const entries = this.buildRunEntries(caseId, run, options);
    this.runEntries.set(run.run_id, entries);
    return entries;
  }

  private buildRunEntries(
    caseId: string,
    run: RunResult,
    options: { pendingCleanup?: boolean } = {},
  ): CleanupLedgerEntry[] {
    const write = run.write;
    if (!write) {
      return [];
    }
    const hasWriteData =
      write.actions.length > 0 ||
      write.cleanup.records.length > 0 ||
      write.cleanup.residue.length > 0 ||
      write.writes > 0;
    if (!hasWriteData) {
      return [];
    }
    const entries: CleanupLedgerEntry[] = [];
    const cleanupRecords = write.cleanup.records ?? [];
    const residueRecords = write.cleanup.residue ?? [];
    const matchedHandles = new Set<string>();
    const stepReadbacks = new Map<string, Record<string, unknown>>();
    for (const step of run.steps ?? []) {
      if (step.readback && typeof step.readback === 'object') {
        stepReadbacks.set(step.id, step.readback);
      }
    }

    for (const action of write.actions) {
      const values = action.readback?.values ?? {};
      const stepReadback = stepReadbacks.get(action.step_id) ?? {};
      const handleValue = stepReadback.handle ?? values.handle;
      const handle = typeof handleValue === 'string' ? handleValue : undefined;
      if (handle) {
        matchedHandles.add(handle);
      }
      const beforeValue = stepReadback.before !== undefined ? stepReadback.before : values.before;
      const afterValue = stepReadback.after !== undefined ? stepReadback.after : values.after;
      const before = beforeValue !== undefined ? beforeValue : null;
      const after = afterValue !== undefined ? afterValue : undefined;
      const cleanupForHandle = handle
        ? [...cleanupRecords].reverse().find((record) => record.handle === handle)
        : undefined;
      const residueForHandle = handle
        ? residueRecords.find(
            (record) => record.handle === handle || (record.residue ?? '').includes(handle),
          )
        : undefined;
      const cleanupKind: 'cleanup' | 'restore' =
        cleanupForHandle?.kind === 'restore'
          ? 'restore'
          : cleanupForHandle
            ? 'cleanup'
            : action.cleanup_context?.kind === 'restore'
              ? 'restore'
              : 'cleanup';
      let residue: boolean;
      let cleanup: LedgerCleanup;
      let cleanupRequired: boolean;
      if (cleanupForHandle) {
        residue = !cleanupForHandle.ok;
        cleanupRequired = true;
        cleanup = {
          attempted: true,
          ok: cleanupForHandle.ok,
          kind: cleanupKind,
          ...(cleanupForHandle.method ? { method: cleanupForHandle.method } : {}),
          ...(cleanupForHandle.url ? { url: cleanupForHandle.url } : {}),
          ...(cleanupForHandle.status !== undefined ? { status: cleanupForHandle.status } : {}),
          ...(cleanupForHandle.message ? { message: cleanupForHandle.message } : {}),
          ...(cleanupForHandle.readback
            ? { readback: structuredClone(cleanupForHandle.readback) }
            : {}),
        };
      } else if (residueForHandle) {
        residue = true;
        cleanupRequired = true;
        cleanup = {
          attempted: true,
          ok: false,
          kind: cleanupKind,
          ...(residueForHandle.message ? { message: residueForHandle.message } : {}),
        };
      } else if (action.destructive) {
        residue = false;
        cleanupRequired = false;
        cleanup = { attempted: false, ok: true, kind: cleanupKind, message: '不可逆操作无需清理' };
      } else if (!write.cleanup.ok) {
        residue = true;
        cleanupRequired = false;
        cleanup = {
          attempted: false,
          ok: false,
          kind: cleanupKind,
          message: '清理未完成',
        };
      } else if (options.pendingCleanup === true) {
        residue = false;
        cleanupRequired = true;
        cleanup = { attempted: false, ok: true, kind: cleanupKind, message: '等待清理/恢复' };
      } else {
        residue = false;
        cleanupRequired = false;
        cleanup = { attempted: false, ok: true, kind: cleanupKind, message: '无需清理/恢复' };
      }
      const entry: CleanupLedgerEntry = {
        ledger_id: this.nextId(caseId, action.operation),
        case_id: caseId,
        ...(action.step_id ? { step_id: action.step_id } : {}),
        operation: action.operation,
        scope: action.scope,
        target: action.url,
        before,
        ...(after !== undefined ? { after } : {}),
        readback: {
          passed: action.readback?.passed ?? false,
          ...(action.readback?.values ? { values: { ...action.readback.values } } : {}),
        },
        cleanup,
        cleanup_required: cleanupRequired,
        ...(action.cleanup_context ? { cleanup_context: structuredClone(action.cleanup_context) } : {}),
        status: residue ? 'residue' : cleanup.attempted ? cleanupKind === 'restore' ? 'restored' : 'cleaned' : 'applied',
        residue,
        ...(residue
          ? {
              residue_reason:
                cleanup.message ?? residueForHandle?.residue ?? residueForHandle?.message ?? '清理未完成',
            }
          : {}),
        at: action.at,
      };
      entries.push(entry);
      this.records.push(entry);
    }

    const cleanupKey = (record: { handle?: string; at: string }): string =>
      record.handle && record.handle.length > 0 ? record.handle : `__cleanup_${record.at}`;
    const unmatchedCleanupKeys = new Set<string>();
    for (const record of cleanupRecords) {
      const key = cleanupKey(record);
      if (!matchedHandles.has(key)) {
        unmatchedCleanupKeys.add(key);
      }
    }
    for (const key of unmatchedCleanupKeys) {
      const record = [...cleanupRecords]
        .reverse()
        .find((candidate) => cleanupKey(candidate) === key);
      if (!record) {
        continue;
      }
      matchedHandles.add(key);
      const cleanupKind: 'cleanup' | 'restore' = record.kind === 'restore' ? 'restore' : 'cleanup';
      const residue = !record.ok;
      const entry: CleanupLedgerEntry = {
        ledger_id: this.nextId(caseId, record.capability || 'cleanup'),
        case_id: caseId,
        operation: record.capability || record.handle || 'cleanup',
        before: null,
        readback: { passed: false, message: '写动作未记录回读' },
        cleanup: {
          attempted: true,
          ok: record.ok,
          kind: cleanupKind,
          ...(record.method ? { method: record.method } : {}),
          ...(record.url ? { url: record.url } : {}),
          ...(record.status !== undefined ? { status: record.status } : {}),
          ...(record.message ? { message: record.message } : {}),
          ...(record.readback ? { readback: structuredClone(record.readback) } : {}),
        },
        status: residue ? 'residue' : cleanupKind === 'restore' ? 'restored' : 'cleaned',
        residue,
        ...(residue ? { residue_reason: record.message ?? record.residue ?? '清理未完成' } : {}),
        at: record.at,
      };
      entries.push(entry);
      this.records.push(entry);
    }

    const addedResidueKeys = new Set<string>();
    for (const residueRecord of residueRecords) {
      const key = cleanupKey(residueRecord);
      if (matchedHandles.has(key) || addedResidueKeys.has(key)) {
        continue;
      }
      addedResidueKeys.add(key);
      const entry: CleanupLedgerEntry = {
        ledger_id: this.nextId(caseId, 'cleanup'),
        case_id: caseId,
        operation: residueRecord.capability || residueRecord.handle || 'cleanup',
        before: null,
        readback: { passed: false },
        cleanup: {
          attempted: true,
          ok: false,
          kind: residueRecord.kind,
          ...(residueRecord.method ? { method: residueRecord.method } : {}),
          ...(residueRecord.url ? { url: residueRecord.url } : {}),
          ...(residueRecord.status !== undefined ? { status: residueRecord.status } : {}),
          ...(residueRecord.message ? { message: residueRecord.message } : {}),
        },
        status: 'residue',
        residue: true,
        residue_reason: residueRecord.message ?? residueRecord.residue ?? '清理残留',
        at: residueRecord.at,
      };
      entries.push(entry);
      this.records.push(entry);
    }

    const missingWrites = Math.max(0, write.writes - entries.length);
    for (let index = 0; index < missingWrites; index += 1) {
      const cleanupOk = write.cleanup.ok;
      const entry: CleanupLedgerEntry = {
        ledger_id: this.nextId(caseId, 'write.unattributed'),
        case_id: caseId,
        operation: 'write.unattributed',
        before: null,
        readback: { passed: false, message: '写动作未单独记录回读' },
        cleanup: {
          attempted: write.cleanup.attempted > 0,
          ok: cleanupOk,
          kind: 'cleanup',
          message: cleanupOk ? '随运行清理完成' : '清理未完成',
        },
        cleanup_required: true,
        status: cleanupOk
          ? write.cleanup.attempted > 0
            ? 'cleaned'
            : 'applied'
          : 'residue',
        residue: !cleanupOk,
        ...(!cleanupOk ? { residue_reason: '写动作未单独记录清理结果' } : {}),
        at: run.finished_at,
      };
      entries.push(entry);
      this.records.push(entry);
    }
    return entries;
  }

  list(): CleanupLedgerEntry[] {
    return [...this.records];
  }

  /** 已执行写入但尚未清理/恢复的条目（中断或清理未完成时用于恢复）。 */
  pendingEntries(): CleanupLedgerEntry[] {
    return this.records.filter(
      (entry) =>
        entry.cleanup_required !== false &&
        entry.status === 'applied' &&
        entry.cleanup.attempted === false &&
        !entry.residue,
    );
  }

  private markResidueEntry(
    ledgerId: string,
    reason: string,
    extra: {
      attempted?: boolean;
      kind?: 'cleanup' | 'restore';
      method?: string;
      url?: string;
      status?: number;
      readback?: { passed: boolean; values?: Record<string, unknown>; message?: string };
    } = {},
  ): void {
    const entry = this.records.find((item) => item.ledger_id === ledgerId);
    if (!entry) {
      return;
    }
    entry.status = 'residue';
    entry.residue = true;
    entry.residue_reason = reason;
    entry.cleanup = {
      ...entry.cleanup,
      attempted: extra.attempted === true,
      ok: false,
      ...(extra.kind ? { kind: extra.kind } : {}),
      ...(extra.method ? { method: extra.method } : {}),
      ...(extra.url ? { url: extra.url } : {}),
      ...(extra.status !== undefined ? { status: extra.status } : {}),
      ...(extra.readback ? { readback: extra.readback } : {}),
      message: reason,
    };
  }

  /**
   * 对尚未清理或已记残留的写入执行清理/恢复：提供 handler 时逐条重试，否则如实保留残留。
   * attempted 仅表示本次恢复动作是否真正尝试处理了待清理条目。
   */
  async cleanupPending(
    handler?: (entry: CleanupLedgerEntry) =>
      | Promise<LedgerCleanupResult>
      | LedgerCleanupResult,
  ): Promise<{ attempted: boolean; ok: boolean; residue: CleanupResidue[] }> {
    const pending = this.pendingEntries();
    const existingResidue = this.records.filter((entry) => entry.residue);
    const candidates = [...pending, ...existingResidue];
    if (candidates.length === 0) {
      return { attempted: false, ok: this.residue().length === 0, residue: this.residue() };
    }
    if (!handler) {
      for (const entry of pending) {
        this.markResidueEntry(entry.ledger_id, '清理未执行：缺少清理执行上下文');
      }
      return { attempted: false, ok: this.residue().length === 0, residue: this.residue() };
    }
    for (const entry of candidates) {
      let outcome: LedgerCleanupResult;
      try {
        outcome = await handler(structuredClone(entry));
      } catch (error) {
        outcome = { ok: false, message: error instanceof Error ? error.message : String(error) };
      }
      if (outcome.ok) {
        const current = this.records.find((item) => item.ledger_id === entry.ledger_id);
        if (current) {
          const kind = outcome.kind ?? current.cleanup.kind;
          current.status = kind === 'restore' ? 'restored' : 'cleaned';
          current.residue = false;
          delete current.residue_reason;
          current.cleanup = {
            ...current.cleanup,
            attempted: true,
            ok: true,
            kind,
            ...(outcome.method ? { method: outcome.method } : {}),
            ...(outcome.url ? { url: outcome.url } : {}),
            ...(outcome.status !== undefined ? { status: outcome.status } : {}),
            ...(outcome.readback ? { readback: outcome.readback } : {}),
            message: outcome.message ?? '恢复清理完成',
          };
        }
      } else {
        this.markResidueEntry(entry.ledger_id, outcome.message ?? '恢复清理失败', {
          attempted: true,
          ...(outcome.kind ? { kind: outcome.kind } : {}),
          ...(outcome.method ? { method: outcome.method } : {}),
          ...(outcome.url ? { url: outcome.url } : {}),
          ...(outcome.status !== undefined ? { status: outcome.status } : {}),
          ...(outcome.readback ? { readback: outcome.readback } : {}),
        });
      }
    }
    return { attempted: true, ok: this.residue().length === 0, residue: this.residue() };
  }

  residue(): CleanupResidue[] {
    return this.records
      .filter((entry) => entry.residue)
      .map((entry) => ({
        ledger_id: entry.ledger_id,
        case_id: entry.case_id,
        operation: entry.operation,
        ...(entry.target ? { target: entry.target } : {}),
        reason: entry.residue_reason ?? entry.cleanup.message ?? '清理残留',
      }));
  }

  hasResidue(): boolean {
    return this.records.some((entry) => entry.residue);
  }

  snapshot(): CleanupLedgerSnapshot {
    const totals: CleanupLedgerTotals = {
      writes: this.records.filter((entry) => entry.status !== 'aborted').length,
      cleaned: this.records.filter((entry) => entry.status === 'cleaned').length,
      restored: this.records.filter((entry) => entry.status === 'restored').length,
      applied: this.records.filter((entry) => entry.status === 'applied').length,
      aborted: this.records.filter((entry) => entry.status === 'aborted').length,
      residue: this.records.filter((entry) => entry.residue).length,
    };
    return {
      schema: 'aitest/cleanup-ledger@1',
      entries: this.records.map((entry) => structuredClone(entry)),
      residue: this.residue(),
      totals,
    };
  }

  save(file: string): CleanupLedgerSnapshot {
    const snapshot = this.snapshot();
    writeJsonFile(file, snapshot);
    return snapshot;
  }

  static fromSnapshot(
    snapshot: CleanupLedgerSnapshot | undefined,
    options: { now?: () => Date; cleanupRetries?: number } = {},
  ): CleanupLedger {
    return new CleanupLedger({ ...options, entries: snapshot?.entries ?? [] });
  }

  static load(
    file: string,
    options: { now?: () => Date; cleanupRetries?: number } = {},
  ): CleanupLedger | undefined {
    const snapshot = readJsonFileOptional<CleanupLedgerSnapshot>(file);
    if (!snapshot) {
      return undefined;
    }
    return CleanupLedger.fromSnapshot(snapshot, options);
  }
}
