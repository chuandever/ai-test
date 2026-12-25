import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { CleanupLedger, type CleanupLedgerSnapshot } from '../../../src/execute/cleanupLedger.js';
import { executeTask, type TaskCaseDefinition } from '../../../src/execute/taskExecutor.js';
import { cleanup, createTestProject, FakeCaseDriver, tempDir } from '../../helpers.js';

const FIXED_NOW = () => new Date('2026-12-25T06:00:00.000Z');

function passCase(id: string): TaskCaseDefinition {
  return {
    id,
    title: `只读用例 ${id}`,
    read_only: true,
    expected_items: [
      {
        id: 'ei-1',
        description: '可见',
        criterion: 'machine',
        source: { kind: 'requirement', ref: 'AC-1' },
        evidence_type: ['dom'],
        step_ids: ['s1'],
      },
    ],
    evidence_plan: {
      items: [
        {
          evidence_id: 'ev-1',
          type: 'dom',
          step_id: 's1',
          expected_item_ids: ['ei-1'],
          purpose: '证明可见',
          required: true,
        },
      ],
    },
    steps: [
      {
        id: 's1',
        action: 'expect_visible',
        selector: '#ok',
        covers: ['ei-1'],
        evidence: { types: ['dom'], on: 'always' },
      },
    ],
  };
}

function driver(): FakeCaseDriver {
  return new FakeCaseDriver({
    queries: { '#ok': { visible: true, text: 'ok', count: 1 } },
  });
}

describe('executeTask 写清理账本持久化', () => {
  it('从已有账本继续累积，并在每个用例结束后保存', async () => {
    const project = createTestProject();
    const dir = tempDir('aitest-exec-ledger-');
    try {
      const ledgerFile = path.join(dir, 'cleanup-ledger.json');
      const snapshot: CleanupLedgerSnapshot = {
        entries: [
          {
            ledger_id: 'ldg-prev',
            case_id: 'tc-prev',
            operation: 'data.seed',
            before: null,
            readback: { passed: true },
            cleanup: { attempted: true, ok: true, kind: 'cleanup' },
            status: 'cleaned',
            residue: false,
            at: FIXED_NOW().toISOString(),
          },
        ],
        residue: [],
        totals: { writes: 1, cleaned: 1, restored: 0, applied: 0, aborted: 0, residue: 0 },
      };
      const previous = CleanupLedger.fromSnapshot(snapshot);
      previous.save(ledgerFile);

      const observed: number[] = [];
      const result = await executeTask({
        taskId: 'task-ledger-resume',
        project,
        cases: [
          { definition: passCase('tc-1'), caseFile: 'cases/tc-1.yaml' },
          { definition: passCase('tc-2'), caseFile: 'cases/tc-2.yaml' },
        ],
        driver: driver(),
        now: FIXED_NOW,
        ledgerFile,
        onCaseExecuted: () => {
          const loaded = CleanupLedger.load(ledgerFile);
          observed.push(loaded?.list().length ?? -1);
        },
      });
      expect(result.status).toBe('completed');
      expect(observed).toEqual([1, 1]);
      expect(result.ledger.entries.map((item) => item.ledger_id)).toEqual(['ldg-prev']);
      const reloaded = CleanupLedger.load(ledgerFile);
      expect(reloaded?.list().map((item) => item.ledger_id)).toEqual(['ldg-prev']);
    } finally {
      cleanup(dir);
    }
  });
});
