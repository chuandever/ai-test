import { describe, expect, it } from 'vitest';

import { validateById } from '../../../src/contracts/loader.js';
import type { Verdict } from '../../../src/contracts/types.js';
import { overrideVerdict } from '../../../src/judge/humanReview.js';

function baseVerdict(overrides: Partial<Verdict> = {}): Verdict {
  return {
    schema: 'aitest/verdict@1',
    verdict_id: 'vrd-1a2b3c4d',
    task_id: 'task-1',
    case_id: 'tc-1',
    run_id: 'run-1',
    decided_at: '2026-12-25T06:00:00.000Z',
    decided_by: 'deterministic_judge',
    status: 'blocked',
    reason_code: 'blocked_environment',
    expected_items: [
      {
        expected_item_id: 'ei-1',
        status: 'unverified',
        criterion: 'machine',
        step_ids: ['s1'],
        assertions: [],
        evidence_refs: [],
      },
    ],
    evidence_gate: {
      formula_version: 'evidence_gate@1',
      required: 1,
      present: 0,
      completeness: 0,
      passed: false,
      gaps: ['missing:ev-1:dom'],
    },
    summary: { total: 1, verified: 0, failed: 0, unverified: 1 },
    attribution: {
      attribution_id: 'att-1',
      case_id: 'tc-1',
      category: 'environment',
      hypothesis: '页面不可用',
      evidence_refs: ['runs/r1/result.json'],
      confidence: 'medium',
      suggested_next_action: '检查环境',
    },
    triage_source: 'brain',
    warnings: ['既有警告'],
    ...overrides,
  };
}

describe('人工改判', () => {
  it('改判为 pass 记录 overridden_by 并清空归因；reason 作为豁免依据', () => {
    const updated = overrideVerdict(baseVerdict(), {
      by: '审阅人',
      reason: '人工复核确认页面已就绪，证据缺失为已知环境瞬断',
      status: 'pass',
      at: '2026-12-25T07:00:00.000Z',
    });
    expect(updated.status).toBe('pass');
    expect(updated.reason_code).toBe('human_override');
    expect(updated.decided_by).toBe('human');
    expect(updated.attribution).toBeNull();
    expect(updated.triage_source).toBe('none');
    expect(updated.overridden_by).toEqual({
      by: '审阅人',
      at: '2026-12-25T07:00:00.000Z',
      reason: '人工复核确认页面已就绪，证据缺失为已知环境瞬断',
    });
    expect(updated.warnings).toEqual(['既有警告']);
    expect(validateById('aitest/verdict@1', updated).errors).toEqual([]);
  });

  it('改判为 unverified 也清空归因；改判为 fail 保留原归因', () => {
    const unverified = overrideVerdict(baseVerdict(), {
      by: '审阅人',
      reason: '无法确认',
      status: 'unverified',
    });
    expect(unverified.attribution).toBeNull();
    expect(unverified.triage_source).toBe('none');
    expect(unverified.decided_by).toBe('human');
    expect(unverified.overridden_by?.at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(unverified.reason_code).toBe('human_override');

    const fail = overrideVerdict(baseVerdict(), {
      by: '审阅人',
      reason: '确认产品缺陷',
      status: 'fail',
      reason_code: 'assertion_failed',
    });
    expect(fail.status).toBe('fail');
    expect(fail.reason_code).toBe('assertion_failed');
    expect(fail.attribution?.category).toBe('environment');
    expect(fail.triage_source).toBe('brain');
    expect(validateById('aitest/verdict@1', fail).errors).toEqual([]);
  });

  it('未改状态时保留原状态并仍记录改判', () => {
    const same = overrideVerdict(baseVerdict(), {
      by: '审阅人',
      reason: '补充复核意见',
    });
    expect(same.status).toBe('blocked');
    expect(same.attribution).not.toBeNull();
    expect(same.triage_source).toBe('brain');
    expect(same.overridden_by?.by).toBe('审阅人');
  });

  it('缺少操作者/理由或非法状态、原因码时拒绝改判', () => {
    expect(() => overrideVerdict(baseVerdict(), { by: ' ', reason: 'r' })).toThrow(
      '人工改判需要操作者',
    );
    expect(() => overrideVerdict(baseVerdict(), { by: '审阅人', reason: '  ' })).toThrow(
      '人工改判需要理由',
    );
    expect(() =>
      overrideVerdict(baseVerdict(), {
        by: '审阅人',
        reason: 'r',
        status: 'unknown' as never,
      }),
    ).toThrow('未知的判定状态');
    expect(() =>
      overrideVerdict(baseVerdict(), {
        by: '审阅人',
        reason: 'r',
        reason_code: 'not_a_code' as never,
      }),
    ).toThrow('未知的判定原因码');
  });
});
