import { describe, expect, it } from 'vitest';

import {
  CleanupLedger,
  type CleanupLedgerEntry,
  type CleanupLedgerSnapshot,
} from '../../../src/execute/cleanupLedger.js';

function entry(overrides: Partial<CleanupLedgerEntry>): CleanupLedgerEntry {
  return {
    ledger_id: 'ldg-1',
    case_id: 'tc-1',
    operation: 'data.seed',
    before: null,
    readback: { passed: true },
    cleanup: { attempted: false, ok: true, kind: 'cleanup' },
    status: 'applied',
    residue: false,
    at: '2026-12-25T05:00:00.000Z',
    ...overrides,
  };
}

function ledgerWith(entries: CleanupLedgerEntry[]): CleanupLedger {
  const snapshot: CleanupLedgerSnapshot = {
    entries,
    residue: entries
      .filter((item) => item.residue)
      .map((item) => ({
        ledger_id: item.ledger_id,
        case_id: item.case_id,
        operation: item.operation,
        reason: item.residue_reason ?? '残留',
      })),
    totals: {
      writes: entries.length,
      cleaned: entries.filter((item) => item.status === 'cleaned').length,
      restored: entries.filter((item) => item.status === 'restored').length,
      applied: entries.filter((item) => item.status === 'applied').length,
      aborted: entries.filter((item) => item.status === 'aborted').length,
      residue: entries.filter((item) => item.residue).length,
    },
  };
  return CleanupLedger.fromSnapshot(snapshot);
}

describe('CleanupLedger 中断恢复清理', () => {
  it('识别未清理的已应用写入并在无执行上下文时如实记为残留', async () => {
    const ledger = ledgerWith([
      entry({ ledger_id: 'ldg-pending' }),
      entry({
        ledger_id: 'ldg-residue',
        status: 'residue',
        residue: true,
        residue_reason: '之前失败',
        cleanup: { attempted: true, ok: false, kind: 'cleanup', message: '之前失败' },
      }),
      entry({
        ledger_id: 'ldg-done',
        status: 'cleaned',
        cleanup: { attempted: true, ok: true, kind: 'cleanup' },
      }),
    ]);
    expect(ledger.pendingEntries().map((item) => item.ledger_id)).toEqual(['ldg-pending']);
    const result = await ledger.cleanupPending();
    expect(result.attempted).toBe(false);
    expect(result.ok).toBe(false);
    expect(result.residue.map((item) => item.ledger_id).sort()).toEqual(['ldg-pending', 'ldg-residue']);
    expect(ledger.pendingEntries()).toEqual([]);
    const pending = ledger.list().find((item) => item.ledger_id === 'ldg-pending');
    expect(pending?.status).toBe('residue');
    expect(pending?.residue_reason).toContain('缺少清理执行上下文');
  });

  it('提供清理执行器时成功则标记 cleaned，失败或抛错记为残留', async () => {
    const successLedger = ledgerWith([entry({ ledger_id: 'ldg-ok' })]);
    const success = await successLedger.cleanupPending(() => ({ ok: true, message: '已清理' }));
    expect(success).toEqual({ attempted: true, ok: true, residue: [] });
    const cleaned = successLedger.list()[0];
    expect(cleaned?.status).toBe('cleaned');
    expect(cleaned?.cleanup.attempted).toBe(true);
    expect(cleaned?.cleanup.ok).toBe(true);

    const failLedger = ledgerWith([entry({ ledger_id: 'ldg-fail' })]);
    const fail = await failLedger.cleanupPending(() => ({ ok: false, message: '清理失败' }));
    expect(fail.attempted).toBe(true);
    expect(fail.ok).toBe(false);
    expect(fail.residue[0]).toMatchObject({ ledger_id: 'ldg-fail', reason: '清理失败' });

    const throwLedger = ledgerWith([entry({ ledger_id: 'ldg-throw' })]);
    const thrown = await throwLedger.cleanupPending(async () => {
      throw new Error('网络错误');
    });
    expect(thrown.ok).toBe(false);
    expect(thrown.residue[0]?.reason).toBe('网络错误');

    const restoreLedger = ledgerWith([
      entry({
        ledger_id: 'ldg-restore',
        cleanup: { attempted: false, ok: true, kind: 'restore' },
      }),
    ]);
    await restoreLedger.cleanupPending(() => ({ ok: true }));
    expect(restoreLedger.list()[0]?.status).toBe('restored');
  });

  it('提供清理执行器时重试已记残留条目：成功清零，失败保持残留', async () => {
    const okLedger = ledgerWith([
      entry({
        ledger_id: 'ldg-retry-ok',
        status: 'residue',
        residue: true,
        residue_reason: '之前失败',
        cleanup: { attempted: true, ok: false, kind: 'cleanup', message: '之前失败' },
      }),
    ]);
    const calls: string[] = [];
    const ok = await okLedger.cleanupPending((target) => {
      calls.push(target.ledger_id);
      return { ok: true, message: '重试成功' };
    });
    expect(calls).toEqual(['ldg-retry-ok']);
    expect(ok).toEqual({ attempted: true, ok: true, residue: [] });
    expect(okLedger.residue()).toEqual([]);
    const retried = okLedger.list()[0]!;
    expect(retried.status).toBe('cleaned');
    expect(retried.residue).toBe(false);
    expect(retried.cleanup.ok).toBe(true);
    expect(retried.residue_reason).toBeUndefined();

    const failLedger = ledgerWith([
      entry({
        ledger_id: 'ldg-retry-fail',
        status: 'residue',
        residue: true,
        residue_reason: '之前失败',
        cleanup: { attempted: true, ok: false, kind: 'cleanup', message: '之前失败' },
      }),
    ]);
    const failed = await failLedger.cleanupPending(() => ({ ok: false, message: '仍失败' }));
    expect(failed.attempted).toBe(true);
    expect(failed.ok).toBe(false);
    expect(failed.residue).toEqual([
      expect.objectContaining({ ledger_id: 'ldg-retry-fail', reason: '仍失败' }),
    ]);
  });

  it('没有待清理条目时 attempted=false，并根据已有残留判断 ok', async () => {
    const clean = ledgerWith([
      entry({
        ledger_id: 'ldg-done',
        status: 'cleaned',
        cleanup: { attempted: true, ok: true, kind: 'cleanup' },
      }),
    ]);
    expect(await clean.cleanupPending()).toEqual({ attempted: false, ok: true, residue: [] });

    const withResidue = ledgerWith([
      entry({
        ledger_id: 'ldg-residue',
        status: 'residue',
        residue: true,
        residue_reason: '残留',
      }),
    ]);
    const result = await withResidue.cleanupPending();
    expect(result.attempted).toBe(false);
    expect(result.ok).toBe(false);
    expect(result.residue).toHaveLength(1);
  });
});

import type { RunResult } from '../../../src/types.js';

describe('CleanupLedger 写执行进度快照', () => {
  function progressRun(options: {
    withAction: boolean;
    cleanupOk?: boolean;
    cleanupRecords?: Array<Record<string, unknown>>;
  }): RunResult {
    return {
      run_id: 'run-progress',
      kind: 'apply',
      project: 'demo',
      started_at: '2026-12-25T05:00:00.000Z',
      finished_at: '2026-12-25T05:00:01.000Z',
      status: 'passed',
      summary: { total: 1, passed: 1, failed: 0, blocked: 0 },
      steps: [],
      blockers: [],
      evidence_dir: '',
      audit_file: '',
      write: {
        authorized: true,
        auth_ref: null,
        environment: 'local',
        scope: 'data',
        max_writes_per_run: 10,
        writes: 1,
        rollback_mode: 'auto',
        actions: options.withAction
          ? [
              {
                step_id: 'seed',
                operation: 'data.seed',
                scope: 'data',
                url: 'http://demo.test/api/items',
                readback: { passed: true, values: { handle: 'h1' } },
                at: '2026-12-25T05:00:00.000Z',
              } as never,
            ]
          : [],
        cleanup: {
          ok: options.cleanupOk ?? true,
          attempted: (options.cleanupRecords ?? []).length,
          records: (options.cleanupRecords ?? []) as never,
          residue: [],
        },
      },
    };
  }

  it('进度快照按 run_id 替换，未清理写入保持 pending，最终结果收口后重复调用返回空', () => {
    const ledger = new CleanupLedger();
    const first = ledger.recordRunProgress('tc-1', progressRun({ withAction: true }), {
      pendingCleanup: true,
    });
    expect(first).toHaveLength(1);
    expect(first[0]?.status).toBe('applied');
    expect(first[0]?.cleanup.attempted).toBe(false);
    expect(ledger.pendingEntries()).toHaveLength(1);

    const second = ledger.recordRunProgress(
      'tc-1',
      progressRun({
        withAction: false,
        cleanupRecords: [
          {
            handle: 'h1',
            capability: 'items.create',
            kind: 'cleanup',
            ok: true,
            method: 'DELETE',
            url: 'http://demo.test/api/items/1',
            status: 204,
            at: '2026-12-25T05:00:01.000Z',
          },
        ],
      }),
      { pendingCleanup: false },
    );
    expect(second).toHaveLength(1);
    expect(second[0]?.status).toBe('cleaned');
    expect(ledger.list()).toHaveLength(1);
    expect(ledger.pendingEntries()).toHaveLength(0);

    const final = ledger.recordRunResult('tc-1', progressRun({ withAction: true }));
    expect(final).toHaveLength(1);
    expect(ledger.list()).toHaveLength(1);
    expect(ledger.recordRunResult('tc-1', progressRun({ withAction: true }))).toEqual([]);
    expect(
      ledger.recordRunProgress('tc-progress', progressRun({ withAction: false })),
    ).toHaveLength(1);
  });
});
