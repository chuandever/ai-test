import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  CleanupLedger,
  type LedgerCleanupResult,
} from '../../../src/execute/cleanupLedger.js';
import type { CleanupRecord, RunResult, WriteActionRecord, WriteRunInfo } from '../../../src/types.js';
import { cleanup, tempDir } from '../../helpers.js';
import { makeRunResult } from '../../helpers-v1.js';

const FIXED_NOW = () => new Date('2026-12-25T06:00:00.000Z');

function action(overrides: Partial<WriteActionRecord> = {}): WriteActionRecord {
  return {
    step_id: 'create',
    capability: 'items.create',
    operation: 'data.seed',
    scope: 'data',
    effect: 'write',
    method: 'POST',
    url: 'http://demo.test/api/items',
    status: 201,
    auth_ref: 'ref-1',
    apply_mode: 'direct',
    destructive: false,
    at: '2026-12-25T06:00:01.000Z',
    readback: {
      passed: true,
      values: { handle: 'h1', before: '旧值', after: '新值' },
    },
    ...overrides,
  };
}

function cleanupRecord(overrides: Partial<CleanupRecord> = {}): CleanupRecord {
  return {
    handle: 'h1',
    capability: 'items.create',
    kind: 'cleanup',
    method: 'DELETE',
    url: 'http://demo.test/api/items/1',
    status: 204,
    ok: true,
    at: '2026-12-25T06:00:02.000Z',
    ...overrides,
  };
}

function writeInfo(overrides: Partial<WriteRunInfo> = {}): WriteRunInfo {
  return {
    authorized: true,
    auth_ref: 'ref-1',
    environment: 'demo-test',
    scope: 'data',
    max_writes_per_run: 10,
    writes: 1,
    rollback_mode: 'auto',
    actions: [action()],
    cleanup: { ok: true, attempted: 1, records: [cleanupRecord()], residue: [] },
    ...overrides,
  };
}

function writeRun(info: WriteRunInfo | undefined, runId = 'apply-run-1'): RunResult {
  return {
    ...makeRunResult({ run_id: runId, status: 'passed' }),
    kind: 'apply',
    write: info,
  };
}

describe('单笔写清理账本', () => {
  it('记录原值→执行→回读→清理，返回账本条目', async () => {
    const ledger = new CleanupLedger({ now: FIXED_NOW });
    const written = await ledger.recordWrite({
      case_id: 'tc-write',
      step_id: 'create',
      operation: 'data.seed',
      scope: 'data',
      target: 'http://demo.test/api/items',
      readBefore: () => '旧值',
      execute: async () => ({ id: 1 }),
      readAfter: async () => '新值',
      verify: (after) => after === '新值',
      cleanup: async () => ({
        ok: true,
        kind: 'cleanup',
        method: 'DELETE',
        url: 'http://demo.test/api/items/1',
        status: 204,
      }),
    });
    expect(written.result).toEqual({ id: 1 });
    expect(written.entry).toMatchObject({
      case_id: 'tc-write',
      step_id: 'create',
      operation: 'data.seed',
      scope: 'data',
      target: 'http://demo.test/api/items',
      before: '旧值',
      after: '新值',
      status: 'cleaned',
      residue: false,
      readback: { passed: true },
      cleanup: { attempted: true, ok: true, kind: 'cleanup', method: 'DELETE', status: 204 },
      at: '2026-12-25T06:00:00.000Z',
    });
    expect(written.entry.ledger_id).toMatch(/^wl-[0-9a-f]{8}$/);
    expect(ledger.hasResidue()).toBe(false);
    expect(ledger.residue()).toEqual([]);
    expect(ledger.list()).toHaveLength(1);
    expect(ledger.snapshot().totals).toEqual({
      writes: 1,
      cleaned: 1,
      restored: 0,
      applied: 0,
      aborted: 0,
      residue: 0,
    });
  });

  it('恢复类清理标记 restored；无需清理时标记 applied', async () => {
    const ledger = new CleanupLedger({ now: FIXED_NOW });
    const restored = await ledger.recordWrite({
      case_id: 'tc-restore',
      operation: 'config.save',
      cleanup_kind: 'restore',
      readBefore: () => 'old',
      execute: async () => 'written',
      readAfter: () => 'written',
      cleanup: () => ({
        ok: true,
        kind: 'restore',
        readback: { passed: true, values: { value: 'old' } },
      }),
    });
    expect(restored.entry.status).toBe('restored');
    expect(restored.entry.cleanup.readback).toEqual({ passed: true, values: { value: 'old' } });

    const applied = await ledger.recordWrite({
      case_id: 'tc-irreversible',
      operation: 'data.purge',
      cleanup_required: false,
      readBefore: () => 'old',
      execute: async () => 'done',
    });
    expect(applied.entry.status).toBe('applied');
    expect(applied.entry.cleanup).toMatchObject({ attempted: false, ok: true });
    expect(ledger.snapshot().totals).toMatchObject({ restored: 1, applied: 1 });
  });

  it('无清理处理时记录残留并标记 residue', async () => {
    const ledger = new CleanupLedger({ now: FIXED_NOW });
    const { entry } = await ledger.recordWrite({
      case_id: 'tc-residue',
      operation: 'data.seed',
      readBefore: () => null,
      execute: async () => 'created',
    });
    expect(entry.status).toBe('residue');
    expect(entry.residue).toBe(true);
    expect(entry.residue_reason).toBe('未提供清理/恢复处理');
    expect(ledger.hasResidue()).toBe(true);
    expect(ledger.residue()[0]).toMatchObject({
      case_id: 'tc-residue',
      operation: 'data.seed',
      reason: '未提供清理/恢复处理',
    });
  });

  it('清理失败按配置重试，成功解除残留；耗尽则记录最后一次失败原因', async () => {
    let attempts = 0;
    const ledger = new CleanupLedger({ now: FIXED_NOW, cleanupRetries: 2 });
    const recovered = await ledger.recordWrite({
      case_id: 'tc-cleanup-retry',
      operation: 'data.seed',
      readBefore: () => null,
      execute: async () => 1,
      cleanup: async (): Promise<LedgerCleanupResult> => {
        attempts += 1;
        return { ok: attempts >= 2, message: attempts >= 2 ? undefined : '临时失败' };
      },
    });
    expect(attempts).toBe(2);
    expect(recovered.entry.status).toBe('cleaned');

    let failAttempts = 0;
    const exhausted = await ledger.recordWrite({
      case_id: 'tc-cleanup-fail',
      operation: 'data.seed',
      readBefore: () => null,
      execute: async () => 2,
      cleanup_retries: 1,
      cleanup: async () => {
        failAttempts += 1;
        throw new Error(`清理异常 ${failAttempts}`);
      },
    });
    expect(failAttempts).toBe(2);
    expect(exhausted.entry.status).toBe('residue');
    expect(exhausted.entry.cleanup).toMatchObject({ attempted: true, ok: false, message: '清理异常 2' });
    expect(exhausted.entry.residue_reason).toBe('清理异常 2');

    const failedValue = await ledger.recordWrite({
      case_id: 'tc-cleanup-false',
      operation: 'data.seed',
      readBefore: () => null,
      execute: async () => 3,
      cleanup_retries: 0,
      cleanup: () => ({ ok: false, message: '清理返回失败' }),
    });
    expect(failedValue.entry.residue_reason).toBe('清理返回失败');
  });

  it('读取原值失败时不执行写并记录 aborted 条目', async () => {
    const ledger = new CleanupLedger({ now: FIXED_NOW });
    let executed = false;
    await expect(
      ledger.recordWrite({
        case_id: 'tc-abort',
        operation: 'data.seed',
        readBefore: () => {
          throw new Error('读原值失败');
        },
        execute: async () => {
          executed = true;
          return 1;
        },
      }),
    ).rejects.toThrow('读原值失败');
    expect(executed).toBe(false);
    expect(ledger.list()[0]).toMatchObject({
      status: 'aborted',
      residue: false,
      before: null,
      error: '读原值失败',
      readback: { passed: false, message: '读取原值失败：读原值失败' },
      cleanup: { attempted: false, ok: false },
    });
    expect(ledger.snapshot().totals).toMatchObject({ writes: 0, aborted: 1, residue: 0 });
  });

  it('执行抛错时仍尝试清理并记录错误；清理成功不残留，失败则残留', async () => {
    const ledger = new CleanupLedger({ now: FIXED_NOW });
    await expect(
      ledger.recordWrite({
        case_id: 'tc-exec-error',
        operation: 'data.seed',
        readBefore: () => 'old',
        execute: async () => {
          throw new Error('写入失败');
        },
        cleanup: ({ error }) => ({
          ok: true,
          kind: 'cleanup',
          message: error instanceof Error ? error.message : '',
        }),
      }),
    ).rejects.toThrow('写入失败');
    expect(ledger.list()[0]).toMatchObject({
      status: 'cleaned',
      residue: false,
      error: '写入失败',
      readback: { passed: false, message: '执行失败：写入失败' },
      cleanup: { attempted: true, ok: true },
    });

    await expect(
      ledger.recordWrite({
        case_id: 'tc-exec-error-residue',
        operation: 'data.seed',
        readBefore: () => 'old',
        execute: async () => {
          throw new Error('写入失败 2');
        },
        cleanup: () => ({ ok: false, message: '清理也失败' }),
      }),
    ).rejects.toThrow('写入失败 2');
    expect(ledger.list()[1]).toMatchObject({
      status: 'residue',
      residue: true,
      residue_reason: '清理也失败',
    });
  });

  it('回读失败/校验不通过时 readback.passed=false；无 readAfter 时用执行结果作为回读', async () => {
    const ledger = new CleanupLedger({ now: FIXED_NOW });
    const readbackThrow = await ledger.recordWrite({
      case_id: 'tc-readback-error',
      operation: 'data.seed',
      readBefore: () => 0,
      execute: async () => 1,
      readAfter: () => {
        throw new Error('回读失败');
      },
      cleanup: () => ({ ok: true }),
    });
    expect(readbackThrow.entry.readback).toEqual({ passed: false, message: '回读失败：回读失败' });

    const verifyFalse = await ledger.recordWrite({
      case_id: 'tc-verify',
      operation: 'data.seed',
      readBefore: () => 0,
      execute: async () => 1,
      readAfter: () => 2,
      verify: () => false,
      cleanup: () => ({ ok: true }),
    });
    expect(verifyFalse.entry.readback).toEqual({ passed: false, message: '回读校验未通过' });

    const noReadAfter = await ledger.recordWrite({
      case_id: 'tc-no-readafter',
      operation: 'data.seed',
      readBefore: () => 0,
      execute: async () => ({ id: 9 }),
      cleanup: () => ({ ok: true }),
    });
    expect(noReadAfter.entry.after).toEqual({ id: 9 });
    expect(noReadAfter.entry.readback).toEqual({ passed: true });
  });
});

describe('汇入写计划运行结果', () => {
  it('清理成功映射为 cleaned/restored，保留原值与回读', () => {
    const ledger = new CleanupLedger({ now: FIXED_NOW });
    const entries = ledger.recordRunResult('tc-write', writeRun(writeInfo()));
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      case_id: 'tc-write',
      step_id: 'create',
      operation: 'data.seed',
      scope: 'data',
      target: 'http://demo.test/api/items',
      before: '旧值',
      after: '新值',
      status: 'cleaned',
      residue: false,
      readback: { passed: true },
      cleanup: { attempted: true, ok: true, kind: 'cleanup', method: 'DELETE' },
    });

    const restoreLedger = new CleanupLedger({ now: FIXED_NOW });
    const restored = restoreLedger.recordRunResult(
      'tc-restore',
      writeRun(
        writeInfo({
          cleanup: {
            ok: true,
            attempted: 1,
            records: [cleanupRecord({ kind: 'restore', method: 'PUT' })],
            residue: [],
          },
        }),
      ),
    );
    expect(restored[0]?.status).toBe('restored');
    expect(restored[0]?.cleanup.kind).toBe('restore');
  });

  it('清理失败或残留记录映射为 residue，未匹配动作的残留单独入账', () => {
    const failedCleanup = new CleanupLedger({ now: FIXED_NOW });
    const failedEntries = failedCleanup.recordRunResult(
      'tc-fail-cleanup',
      writeRun(
        writeInfo({
          cleanup: {
            ok: false,
            attempted: 1,
            records: [cleanupRecord({ ok: false, message: 'DELETE 500', status: 500 })],
            residue: [cleanupRecord({ ok: false, message: 'DELETE 500', residue: 'h1: 残留', status: 500 })],
          },
        }),
      ),
    );
    expect(failedEntries[0]).toMatchObject({
      status: 'residue',
      residue: true,
      residue_reason: 'DELETE 500',
      cleanup: { attempted: true, ok: false, kind: 'cleanup' },
    });

    const unmatched = new CleanupLedger({ now: FIXED_NOW });
    const unmatchedEntries = unmatched.recordRunResult(
      'tc-unmatched',
      writeRun(
        writeInfo({
          actions: [],
          cleanup: {
            ok: false,
            attempted: 1,
            records: [],
            residue: [cleanupRecord({ handle: 'orphan', capability: 'items.create', residue: 'open', message: undefined })],
          },
        }),
      ),
    );
    expect(unmatchedEntries).toHaveLength(1);
    expect(unmatchedEntries[0]).toMatchObject({
      case_id: 'tc-unmatched',
      operation: 'items.create',
      status: 'residue',
      residue: true,
      residue_reason: 'open',
      cleanup: { attempted: true, ok: false, kind: 'cleanup', method: 'DELETE', url: 'http://demo.test/api/items/1' },
    });

    const failedWithoutRecord = new CleanupLedger({ now: FIXED_NOW });
    const noRecordEntries = failedWithoutRecord.recordRunResult(
      'tc-no-record',
      writeRun(
        writeInfo({
          actions: [action({ readback: { passed: false, values: { handle: 'h2' } } })],
          cleanup: { ok: false, attempted: 0, records: [], residue: [] },
        }),
      ),
    );
    expect(noRecordEntries[0]).toMatchObject({
      status: 'residue',
      residue: true,
      residue_reason: '清理未完成',
      readback: { passed: false },
    });
  });

  it('难逆操作无清理记录时标记 applied 不残留', () => {
    const ledger = new CleanupLedger({ now: FIXED_NOW });
    const entries = ledger.recordRunResult(
      'tc-irreversible',
      writeRun(
        writeInfo({
          actions: [
            action({
              operation: 'data.purge',
              destructive: true,
              readback: { passed: true, values: {} },
            }),
          ],
          cleanup: { ok: true, attempted: 0, records: [], residue: [] },
        }),
      ),
    );
    expect(entries[0]).toMatchObject({
      status: 'applied',
      residue: false,
      before: null,
      cleanup: { attempted: false, ok: true, message: '不可逆操作无需清理' },
    });
    expect(entries[0]?.after).toBeUndefined();
  });

  it('普通操作无清理记录但清理整体成功时标记 applied；无写信息或重复运行返回空', () => {
    const ledger = new CleanupLedger({ now: FIXED_NOW });
    const entries = ledger.recordRunResult(
      'tc-applied',
      writeRun(
        writeInfo({
          actions: [action({ readback: { passed: true, values: { handle: 'h3' } } })],
          cleanup: { ok: true, attempted: 0, records: [], residue: [] },
        }),
      ),
    );
    expect(entries[0]?.status).toBe('applied');
    expect(entries[0]?.cleanup).toMatchObject({ attempted: false, ok: true, message: '无需清理/恢复' });
    expect(ledger.recordRunResult('tc-applied', writeRun(writeInfo()))).toEqual([]);

    expect(ledger.recordRunResult('tc-none', writeRun(undefined))).toEqual([]);
    const empty = new CleanupLedger({ now: FIXED_NOW });
    expect(
      empty.recordRunResult(
        'tc-empty',
        writeRun(
          writeInfo({
            writes: 0,
            actions: [],
            cleanup: { ok: true, attempted: 0, records: [], residue: [] },
          }),
        ),
      ),
    ).toEqual([]);
  });

  it('一笔清理失败不把同次运行中无需清理的不可逆动作误标为残留', () => {
    const ledger = new CleanupLedger({ now: FIXED_NOW });
    const entries = ledger.recordRunResult(
      'tc-mixed',
      writeRun(
        writeInfo({
          writes: 2,
          actions: [
            action({ step_id: 's1', operation: 'data.seed', readback: { passed: true, values: { handle: 'h1' } } }),
            action({
              step_id: 's2',
              operation: 'data.delete',
              destructive: true,
              readback: { passed: true, values: {} },
            }),
          ],
          cleanup: {
            ok: false,
            attempted: 1,
            records: [cleanupRecord({ handle: 'h1', ok: false, message: 'DELETE 500', status: 500 })],
            residue: [cleanupRecord({ handle: 'h1', ok: false, message: 'DELETE 500', residue: 'h1: 残留', status: 500 })],
          },
        }),
      ),
    );
    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({ operation: 'data.seed', residue: true, status: 'residue' });
    expect(entries[1]).toMatchObject({
      operation: 'data.delete',
      residue: false,
      status: 'applied',
      cleanup: { attempted: false, ok: true, message: '不可逆操作无需清理' },
    });
    expect(ledger.residue()).toHaveLength(1);
    expect(ledger.residue()[0]?.operation).toBe('data.seed');
    expect(ledger.snapshot().totals.residue).toBe(1);
  });

  it('写动作未记入 actions 时按清理记录与 write.writes 对账补账', () => {
    const cleaned = new CleanupLedger({ now: FIXED_NOW });
    const cleanedEntries = cleaned.recordRunResult(
      'tc-two-phase',
      writeRun(
        writeInfo({
          writes: 1,
          actions: [],
          cleanup: {
            ok: true,
            attempted: 1,
            records: [cleanupRecord({ handle: 'h1', ok: true })],
            residue: [],
          },
        }),
      ),
    );
    expect(cleanedEntries).toHaveLength(1);
    expect(cleanedEntries[0]).toMatchObject({
      case_id: 'tc-two-phase',
      operation: 'items.create',
      status: 'cleaned',
      residue: false,
      readback: { passed: false, message: '写动作未记录回读' },
      cleanup: { attempted: true, ok: true, kind: 'cleanup' },
    });
    expect(cleaned.snapshot().totals).toMatchObject({ writes: 1, cleaned: 1, residue: 0 });

    const failedCleanup = new CleanupLedger({ now: FIXED_NOW });
    const failedEntries = failedCleanup.recordRunResult(
      'tc-two-phase-fail',
      writeRun(
        writeInfo({
          writes: 1,
          actions: [],
          cleanup: {
            ok: false,
            attempted: 1,
            records: [cleanupRecord({ handle: 'h1', ok: false, message: 'DELETE 500', status: 500 })],
            residue: [cleanupRecord({ handle: 'h1', ok: false, message: 'DELETE 500', residue: 'h1: 残留', status: 500 })],
          },
        }),
      ),
    );
    expect(failedEntries).toHaveLength(1);
    expect(failedEntries[0]).toMatchObject({
      status: 'residue',
      residue: true,
      residue_reason: 'DELETE 500',
    });

    const unattributed = new CleanupLedger({ now: FIXED_NOW });
    const unattributedEntries = unattributed.recordRunResult(
      'tc-unattributed',
      writeRun(
        writeInfo({
          writes: 2,
          actions: [],
          cleanup: { ok: true, attempted: 0, records: [], residue: [] },
        }),
      ),
    );
    expect(unattributedEntries).toHaveLength(2);
    expect(unattributedEntries[0]).toMatchObject({
      operation: 'write.unattributed',
      status: 'applied',
      residue: false,
      cleanup: { attempted: false, ok: true, message: '随运行清理完成' },
    });
    expect(unattributed.snapshot().totals).toMatchObject({ writes: 2, applied: 2 });

    const unattributedResidue = new CleanupLedger({ now: FIXED_NOW });
    const residueEntries = unattributedResidue.recordRunResult(
      'tc-unattributed-residue',
      writeRun(
        writeInfo({
          writes: 1,
          actions: [],
          cleanup: { ok: false, attempted: 0, records: [], residue: [] },
        }),
      ),
    );
    expect(residueEntries[0]).toMatchObject({
      operation: 'write.unattributed',
      status: 'residue',
      residue: true,
      residue_reason: '写动作未单独记录清理结果',
      cleanup: { attempted: false, ok: false, message: '清理未完成' },
    });
  });

  it('无句柄动作按全局清理结果判定残留', () => {
    const ledger = new CleanupLedger({ now: FIXED_NOW });
    const entries = ledger.recordRunResult(
      'tc-nohandle',
      writeRun(
        writeInfo({
          actions: [action({ readback: { passed: true, values: {} } })],
          cleanup: { ok: false, attempted: 0, records: [], residue: [] },
        }),
      ),
    );
    expect(entries[0]).toMatchObject({ status: 'residue', residue: true });
  });
});

describe('账本持久化与快照', () => {
  it('save/load/fromSnapshot 保留条目并继续分配唯一 ID', async () => {
    const dir = tempDir('aitest-ledger-');
    try {
      const ledger = new CleanupLedger({ now: FIXED_NOW });
      await ledger.recordWrite({
        case_id: 'tc-1',
        operation: 'data.seed',
        readBefore: () => 'a',
        execute: async () => 'b',
        cleanup: () => ({ ok: true }),
      });
      const file = path.join(dir, 'task', 'ledger.json');
      const saved = ledger.save(file);
      expect(fs.existsSync(file)).toBe(true);
      expect(saved.entries).toHaveLength(1);
      expect(saved.entries[0]?.readback).toEqual({ passed: true });

      const loaded = CleanupLedger.load(file, { now: FIXED_NOW });
      expect(loaded?.list()).toHaveLength(1);
      expect(loaded?.list()[0]?.before).toBe('a');
      await loaded?.recordWrite({
        case_id: 'tc-2',
        operation: 'data.seed',
        readBefore: () => 'c',
        execute: async () => 'd',
        cleanup: () => ({ ok: true }),
      });
      expect(loaded?.list()).toHaveLength(2);
      expect(new Set(loaded?.list().map((entry) => entry.ledger_id)).size).toBe(2);
      expect(CleanupLedger.load(path.join(dir, 'missing.json'))).toBeUndefined();

      const fromSnapshot = CleanupLedger.fromSnapshot(saved, { now: FIXED_NOW });
      expect(fromSnapshot.list()).toHaveLength(1);
      expect(CleanupLedger.fromSnapshot(undefined).list()).toEqual([]);
    } finally {
      cleanup(dir);
    }
  });

  it('snapshot 返回副本，修改快照不影响账本内部状态', async () => {
    const ledger = new CleanupLedger({ now: FIXED_NOW });
    await ledger.recordWrite({
      case_id: 'tc-copy',
      operation: 'data.seed',
      readBefore: () => ({ raw: 'a' }),
      execute: async () => 'b',
      cleanup: () => ({ ok: true, readback: { passed: true, values: { v: 1 } } }),
    });
    const snapshot = ledger.snapshot();
    const entry = snapshot.entries[0];
    if (entry) {
      entry.status = 'residue';
      (entry.readback as { passed: boolean }).passed = false;
      if (entry.cleanup.readback) {
        entry.cleanup.readback.passed = false;
      }
      if (entry.before && typeof entry.before === 'object') {
        (entry.before as Record<string, unknown>).raw = 'mutated';
      }
    }
    expect(ledger.snapshot().entries[0]?.status).toBe('cleaned');
    expect(ledger.snapshot().entries[0]?.readback.passed).toBe(true);
  });

  it('写计划清理回读传播到账本条目 cleanup.readback（含未匹配清理记录）', () => {
    const ledger = new CleanupLedger({ now: FIXED_NOW });
    const cleanupWithReadback = cleanupRecord({
      readback: { passed: true, values: { status: 404, value: null }, message: '已清理' },
    });
    const entries = ledger.recordRunResult(
      'tc-write',
      writeRun(
        writeInfo({
          cleanup: { ok: true, attempted: 1, records: [cleanupWithReadback], residue: [] },
        }),
      ),
    );
    expect(entries).toHaveLength(1);
    expect(entries[0]?.cleanup.readback).toEqual({
      passed: true,
      values: { status: 404, value: null },
      message: '已清理',
    });
    expect(entries[0]?.status).toBe('cleaned');
    expect(ledger.pendingEntries()).toEqual([]);

    const unmatched = new CleanupLedger({ now: FIXED_NOW });
    const unmatchedEntries = unmatched.recordRunResult(
      'tc-unmatched',
      writeRun(
        writeInfo({
          actions: [],
          writes: 0,
          cleanup: { ok: true, attempted: 1, records: [cleanupWithReadback], residue: [] },
        }),
      ),
    );
    expect(unmatchedEntries).toHaveLength(1);
    expect(unmatchedEntries[0]?.cleanup.readback).toEqual({
      passed: true,
      values: { status: 404, value: null },
      message: '已清理',
    });
  });

  it('清理回读失败写入账本并标记残留', () => {
    const ledger = new CleanupLedger({ now: FIXED_NOW });
    const failed = cleanupRecord({
      ok: false,
      message: '清理回读不一致',
      residue: 'h1: cleanup 已发出但回读未通过',
      readback: { passed: false, values: { status: 200 } },
    });
    const entries = ledger.recordRunResult(
      'tc-fail',
      writeRun(
        writeInfo({
          cleanup: { ok: false, attempted: 1, records: [failed], residue: [] },
        }),
      ),
    );
    expect(entries[0]?.cleanup.readback).toEqual({ passed: false, values: { status: 200 } });
    expect(entries[0]?.residue).toBe(true);
    expect(entries[0]?.status).toBe('residue');
  });

  it('pending 条目按 cleanup_required/status/attempted/residue 口径识别', () => {
    const ledger = new CleanupLedger({ now: FIXED_NOW });
    const entries = ledger.recordRunProgress(
      'tc-pending',
      writeRun(
        writeInfo({
          cleanup: { ok: true, attempted: 0, records: [], residue: [] },
        }),
      ),
      { pendingCleanup: true },
    );
    expect(entries[0]?.status).toBe('applied');
    expect(entries[0]?.cleanup_required).toBe(true);
    expect(ledger.pendingEntries()).toHaveLength(1);
  });
});
