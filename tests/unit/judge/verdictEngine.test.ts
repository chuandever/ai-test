import { describe, expect, it } from 'vitest';

import { validateById } from '../../../src/contracts/loader.js';
import type { JudgeCase } from '../../../src/judge/evidenceGate.js';
import { judgeCase } from '../../../src/judge/verdictEngine.js';
import type { Blocker, RunResult } from '../../../src/types.js';
import { makeAssertion, makeRunResult, makeStepResult } from '../../helpers-v1.js';

function makeCase(overrides: Partial<JudgeCase> & { id: string }): JudgeCase & { id: string } {
  return {
    expected_items: [
      {
        id: 'ei-1',
        description: '页面可见',
        criterion: 'machine',
      },
    ],
    evidence_plan: {
      items: [
        {
          evidence_id: 'ev-1',
          type: 'dom',
          step_id: 'check',
          expected_item_ids: ['ei-1'],
          purpose: '证明可见',
          required: true,
        },
      ],
      min_completeness: 0.95,
    },
    steps: [{ id: 'check', action: 'expect_visible', covers: ['ei-1'] }],
    ...overrides,
  };
}

function passingStep() {
  return makeStepResult({
    id: 'check',
    action: 'expect_visible',
    assertions: [makeAssertion({ kind: 'visible', expected: 'true', actual: 'true' })],
    readback: { visible: true },
  });
}

function passingRun(overrides: Partial<RunResult> = {}): RunResult {
  return makeRunResult({ status: 'passed', steps: [passingStep()], ...overrides });
}

function expectSchemaValid(verdict: unknown): void {
  const result = validateById('aitest/verdict@1', verdict);
  expect(result.errors).toEqual([]);
  expect(result.valid).toBe(true);
}

describe('判定优先级与四态', () => {
  it('全部预期项核验且证据门禁通过时判 pass', () => {
    const verdict = judgeCase({
      taskId: 'task-1',
      caseDefinition: makeCase({ id: 'tc-pass' }),
      run: passingRun(),
      decidedAt: '2026-12-25T06:00:00.000Z',
    });
    expect(verdict.status).toBe('pass');
    expect(verdict.reason_code).toBe('all_expected_items_verified');
    expect(verdict.decided_by).toBe('deterministic_judge');
    expect(verdict.verdict_id).toMatch(/^vrd-[0-9a-f]{8}$/);
    expect(verdict.attribution).toBeNull();
    expect(verdict.triage_source).toBe('none');
    expect(verdict.contradictions).toBeUndefined();
    expect(verdict.warnings).toBeUndefined();
    expect(verdict.summary).toEqual({ total: 1, verified: 1, failed: 0, unverified: 0 });
    expect(verdict.evidence_gate).toEqual({
      formula_version: 'evidence_gate@1',
      required: 1,
      present: 1,
      completeness: 1,
      passed: true,
      gaps: [],
    });
    expectSchemaValid(verdict);
  });

  it('断言失败优先判 fail/assertion_failed；步骤失败判 fail/step_failed', () => {
    const assertionFailed = judgeCase({
      taskId: 'task-1',
      caseDefinition: makeCase({ id: 'tc-fail-assert' }),
      run: makeRunResult({
        status: 'failed',
        steps: [
          makeStepResult({
            id: 'check',
            action: 'expect_visible',
            status: 'failed',
            assertions: [makeAssertion({ kind: 'visible', passed: false, actual: 'false' })],
          }),
        ],
      }),
    });
    expect(assertionFailed.status).toBe('fail');
    expect(assertionFailed.reason_code).toBe('assertion_failed');
    expect(assertionFailed.summary).toEqual({ total: 1, verified: 0, failed: 1, unverified: 0 });
    expect(assertionFailed.warnings?.length).toBeGreaterThan(0);
    expectSchemaValid(assertionFailed);

    const stepFailed = judgeCase({
      taskId: 'task-1',
      caseDefinition: makeCase({ id: 'tc-fail-step', expected_items: [], evidence_plan: undefined, steps: [] }),
      run: makeRunResult({
        status: 'failed',
        steps: [
          makeStepResult({
            id: 'open',
            action: 'goto',
            status: 'failed',
            error: { code: 'FAILED', message: '导航失败' },
          }),
        ],
      }),
    });
    expect(stepFailed.status).toBe('fail');
    expect(stepFailed.reason_code).toBe('step_failed');
    expectSchemaValid(stepFailed);
  });

  it('fail 优先于双路冲突；阻断优先于未核验', () => {
    const failWithConflict = judgeCase({
      taskId: 'task-1',
      caseDefinition: makeCase({ id: 'tc-priority-1' }),
      run: makeRunResult({
        status: 'failed',
        steps: [
          makeStepResult({
            id: 'check',
            action: 'expect_visible',
            status: 'failed',
            assertions: [makeAssertion({ kind: 'visible', passed: false, actual: 'false' })],
          }),
        ],
      }),
      dualChannel: {
        primary: { channel: 'deterministic', status: 'fail' },
        secondary: { channel: 'visual', status: 'pass' },
      },
    });
    expect(failWithConflict.status).toBe('fail');
    expect(failWithConflict.reason_code).toBe('assertion_failed');

    const blockedWithUncovered = judgeCase({
      taskId: 'task-1',
      caseDefinition: makeCase({ id: 'tc-priority-2' }),
      run: makeRunResult({
        status: 'blocked',
        steps: [
          makeStepResult({
            id: 'check',
            action: 'expect_visible',
            status: 'blocked',
            error: {
              code: 'PAGE_UNAVAILABLE',
              category: 'environment',
              reason_code: 'page_unavailable',
              message: '页面不可用',
            },
          }),
        ],
        blockers: [
          {
            step_id: 'check',
            code: 'PAGE_UNAVAILABLE',
            category: 'environment',
            reason_code: 'page_unavailable',
            message: '页面不可用',
          },
        ],
      }),
    });
    expect(blockedWithUncovered.status).toBe('blocked');
    expect(blockedWithUncovered.reason_code).toBe('blocked_environment');
  });

  it('通过运行缺证据时必须 unverified，不得假通过', () => {
    const missingEvidence = judgeCase({
      taskId: 'task-1',
      caseDefinition: makeCase({
        id: 'tc-missing-evidence',
        evidence_plan: {
          items: [
            { evidence_id: 'ev-1', type: 'dom', step_id: 'check', expected_item_ids: ['ei-1'], purpose: 'p', required: true },
            { evidence_id: 'ev-2', type: 'dom', step_id: 'missing-step', expected_item_ids: ['ei-1'], purpose: 'p', required: true },
          ],
        },
      }),
      run: passingRun(),
    });
    expect(missingEvidence.status).toBe('unverified');
    expect(missingEvidence.reason_code).toBe('evidence_insufficient');
    expect(missingEvidence.evidence_gate.passed).toBe(false);
    expect(missingEvidence.evidence_gate.completeness).toBe(0.5);
    expect(missingEvidence.attribution).toBeNull();
    expect(missingEvidence.triage_source).toBe('none');
    expect(missingEvidence.warnings?.some((item) => item.includes('不得判定为 pass'))).toBe(true);
    expectSchemaValid(missingEvidence);
  });

  it('machine 预期项未被断言覆盖时 unverified/expected_item_uncovered', () => {
    const verdict = judgeCase({
      taskId: 'task-1',
      caseDefinition: makeCase({
        id: 'tc-uncovered',
        steps: [{ id: 'check', action: 'goto', covers: ['ei-1'] }],
      }),
      run: makeRunResult({
        status: 'passed',
        steps: [makeStepResult({ id: 'check', action: 'goto', readback: { url: 'http://demo.test/app' } })],
      }),
    });
    expect(verdict.status).toBe('unverified');
    expect(verdict.reason_code).toBe('expected_item_uncovered');
    expectSchemaValid(verdict);
  });

  it('manual 预期项缺少人工确认时 unverified/expected_item_manual_missing；补全后 pass', () => {
    const manualCase = makeCase({
      id: 'tc-manual',
      expected_items: [
        {
          id: 'ei-1',
          description: '人工确认',
          criterion: 'manual',
          step_ids: ['check'],
        },
      ],
      evidence_plan: { items: [] },
      steps: [{ id: 'check', action: 'expect_text', covers: ['ei-1'] }],
    });
    const missing = judgeCase({
      taskId: 'task-1',
      caseDefinition: manualCase,
      run: makeRunResult({
        status: 'passed',
        steps: [makeStepResult({ id: 'check', action: 'expect_text' })],
      }),
    });
    expect(missing.status).toBe('unverified');
    expect(missing.reason_code).toBe('expected_item_manual_missing');
    expectSchemaValid(missing);

    const confirmed = judgeCase({
      taskId: 'task-1',
      caseDefinition: {
        ...manualCase,
        expected_items: [
          {
            id: 'ei-1',
            description: '人工确认',
            criterion: 'manual',
            step_ids: ['check'],
            manual_evidence: {
              confirmed_by: '审阅人',
              confirmed_at: '2026-12-25T06:00:00.000Z',
            },
          },
        ],
      },
      run: makeRunResult({
        status: 'passed',
        steps: [makeStepResult({ id: 'check', action: 'expect_text' })],
      }),
    });
    expect(confirmed.status).toBe('pass');
    expect(confirmed.reason_code).toBe('all_expected_items_verified');
    expectSchemaValid(confirmed);
  });
});

describe('阻断与双路冲突', () => {
  const blockerCases: Array<{ name: string; blocker: Blocker; expected: string }> = [
    {
      name: 'environment',
      blocker: { code: 'PAGE_UNAVAILABLE', category: 'environment', message: '页面不可用' },
      expected: 'blocked_environment',
    },
    {
      name: 'data',
      blocker: { code: 'blocked:data', category: 'data', message: '数据不足' },
      expected: 'blocked_data',
    },
    {
      name: 'tool',
      blocker: { code: 'blocked:tool', category: 'tool', message: '工具限制' },
      expected: 'blocked_tool',
    },
    {
      name: 'irreversible',
      blocker: { code: 'IRREVERSIBLE_DENIED', category: 'irreversible', message: '不可逆' },
      expected: 'blocked_irreversible',
    },
    {
      name: 'cleanup',
      blocker: { code: 'cleanup', message: '清理失败，仍有残留' },
      expected: 'blocked_irreversible',
    },
  ];

  it.each(blockerCases)('阻塞主因 $name → $expected', ({ blocker, expected }) => {
    const verdict = judgeCase({
      taskId: 'task-1',
      caseDefinition: makeCase({ id: `tc-blocked-${blocker.code}` }),
      run: makeRunResult({
        status: 'blocked',
        steps: [makeStepResult({ id: 'check', action: 'expect_visible', status: 'blocked' })],
        blockers: [blocker],
        primary_blocker: blocker,
      }),
    });
    expect(verdict.status).toBe('blocked');
    expect(verdict.reason_code).toBe(expected);
    expect(verdict.attribution).toBeNull();
    expect(verdict.triage_source).toBe('none');
    expectSchemaValid(verdict);
  });

  it('能力缺失与写授权缺失使用专有原因码，并优先于普通阻塞分类', () => {
    const capability = judgeCase({
      taskId: 'task-1',
      caseDefinition: makeCase({ id: 'tc-cap' }),
      run: makeRunResult({
        status: 'blocked',
        steps: [makeStepResult({ id: 'preflight', action: 'preflight', status: 'blocked' })],
        blockers: [
          { step_id: 'preflight', code: 'CAPABILITY_MISSING', category: 'tool', reason_code: 'capability_missing:api_data_assert', message: '缺能力' },
        ],
      }),
    });
    expect(capability.reason_code).toBe('capability_missing');

    for (const reasonCode of [
      'no_write_auth',
      'write_scope',
      'out_of_phase_write',
      'write_approval_required',
      'write_not_authorized',
    ]) {
      const verdict = judgeCase({
        taskId: 'task-1',
        caseDefinition: makeCase({ id: `tc-write-${reasonCode}` }),
        run: makeRunResult({
          status: 'blocked',
          steps: [makeStepResult({ id: 'preflight', action: 'preflight', status: 'blocked' })],
          blockers: [
            {
              step_id: 'preflight',
              code: 'OUT_OF_PHASE_WRITE',
              category: 'tool',
              reason_code: reasonCode,
              message: '写授权缺失',
            },
          ],
        }),
      });
      expect(verdict.status).toBe('blocked');
      expect(verdict.reason_code).toBe('write_not_authorized');
    }

    const specificFirst = judgeCase({
      taskId: 'task-1',
      caseDefinition: makeCase({ id: 'tc-specific' }),
      run: makeRunResult({
        status: 'blocked',
        steps: [makeStepResult({ id: 'check', action: 'expect_visible', status: 'blocked' })],
        blockers: [
          { code: 'PAGE_UNAVAILABLE', category: 'environment', message: '环境不可用' },
          { code: 'CAPABILITY_MISSING', category: 'tool', reason_code: 'capability_missing:x', message: '缺能力' },
        ],
      }),
    });
    expect(specificFirst.reason_code).toBe('capability_missing');
  });

  it('run.status=blocked 但无 blockers 时归为 blocked_tool', () => {
    const verdict = judgeCase({
      taskId: 'task-1',
      caseDefinition: makeCase({ id: 'tc-blocked-empty' }),
      run: makeRunResult({ status: 'blocked', steps: [] }),
    });
    expect(verdict.status).toBe('blocked');
    expect(verdict.reason_code).toBe('blocked_tool');
  });

  it('双路判定冲突使本可通过的判定降为 blocked/dual_channel_conflict 并保留冲突明细', () => {
    const verdict = judgeCase({
      taskId: 'task-1',
      caseDefinition: makeCase({ id: 'tc-conflict' }),
      run: passingRun(),
      dualChannel: {
        primary: { channel: 'deterministic', status: 'pass', expected_item_id: 'ei-1' },
        secondary: { channel: 'visual', status: 'fail', detail: '截图像素差异' },
      },
    });
    expect(verdict.status).toBe('blocked');
    expect(verdict.reason_code).toBe('dual_channel_conflict');
    expect(verdict.contradictions).toHaveLength(1);
    expect(verdict.contradictions?.[0]?.channel_a).toBe('deterministic');
    expect(verdict.contradictions?.[0]?.channel_b).toBe('visual');
    expect(verdict.contradictions?.[0]?.detail).toContain('ei-1');
    expectSchemaValid(verdict);

    const explicitContradictions = judgeCase({
      taskId: 'task-1',
      caseDefinition: makeCase({ id: 'tc-conflict-explicit' }),
      run: passingRun(),
      contradictions: [{ channel_a: 'a', channel_b: 'b', detail: '相反' }],
    });
    expect(explicitContradictions.status).toBe('blocked');
    expect(explicitContradictions.reason_code).toBe('dual_channel_conflict');

    const consistent = judgeCase({
      taskId: 'task-1',
      caseDefinition: makeCase({ id: 'tc-no-conflict' }),
      run: passingRun(),
      dualChannel: {
        primary: { channel: 'deterministic', status: 'pass' },
        secondary: { channel: 'visual', status: 'pass' },
      },
    });
    expect(consistent.status).toBe('pass');
  });
});

describe('输入校验与附加选项', () => {
  it('支持自定义 decidedBy、decidedAt、minCompleteness、warnings 与 projectDir', () => {
    const verdict = judgeCase({
      taskId: 'task-2',
      caseDefinition: makeCase({
        id: 'tc-options',
        evidence_plan: {
          items: [
            { evidence_id: 'ev-1', type: 'dom', step_id: 'check', expected_item_ids: ['ei-1'], purpose: 'p', required: true },
            { evidence_id: 'ev-2', type: 'dom', step_id: 'missing', expected_item_ids: ['ei-1'], purpose: 'p', required: true },
          ],
        },
      }),
      run: passingRun(),
      decidedAt: '2026-12-25T07:00:00.000Z',
      decidedBy: 'hybrid',
      minCompleteness: 0.5,
      warnings: ['人工附加警告'],
      projectDir: process.cwd(),
    });
    expect(verdict.decided_at).toBe('2026-12-25T07:00:00.000Z');
    expect(verdict.decided_by).toBe('hybrid');
    expect(verdict.status).toBe('pass');
    expect(verdict.warnings).toEqual(['人工附加警告']);
    expectSchemaValid(verdict);
  });

  it('需求驱动用例无预期项时不得判 pass', () => {
    const definition = makeCase({
      id: 'tc-req-empty',
      requirement_ids: ['AC-1'],
      expected_items: [],
      evidence_plan: { items: [] },
      steps: [{ id: 'check', action: 'expect_visible' }],
    });
    const verdict = judgeCase({
      taskId: 'task-1',
      caseDefinition: definition,
      run: passingRun(),
    });
    expect(verdict.status).toBe('unverified');
    expect(verdict.reason_code).toBe('expected_item_uncovered');
    expect(verdict.warnings?.some((item) => item.includes('未声明 expected_items'))).toBe(true);
    expectSchemaValid(verdict);

    const fromRunCase = judgeCase({
      taskId: 'task-1',
      caseDefinition: makeCase({
        id: 'tc-req-empty-2',
        requirement_ids: [],
        expected_items: [],
        evidence_plan: { items: [] },
        steps: [],
      }),
      run: makeRunResult({
        status: 'passed',
        steps: [],
        case: { id: 'tc-req-empty-2', title: '需求驱动', file: 'cases/x.yaml', read_only: true, requirement_ids: ['AC-2'] },
      }),
    });
    expect(fromRunCase.status).toBe('unverified');
    expect(fromRunCase.reason_code).toBe('expected_item_uncovered');
  });

  it('缺少用例 ID 或未知判定主体时拒绝判定', () => {
    expect(() =>
      judgeCase({
        taskId: 'task-1',
        caseDefinition: { ...makeCase({ id: '' }), id: '' },
        run: makeRunResult({ status: 'passed', steps: [] }),
      }),
    ).toThrow('判定缺少用例 ID');

    expect(() =>
      judgeCase({
        taskId: 'task-1',
        caseDefinition: makeCase({ id: 'tc-bad-decider' }),
        run: passingRun(),
        decidedBy: 'robot' as never,
      }),
    ).toThrow('未知的判定主体');
  });

  it('verdict_id 对同一任务/用例/运行稳定', () => {
    const input = {
      taskId: 'task-1',
      caseDefinition: makeCase({ id: 'tc-stable' }),
      run: passingRun(),
    };
    const first = judgeCase({ ...input, decidedAt: '2026-12-25T06:00:00.000Z' });
    const second = judgeCase({ ...input, decidedAt: '2026-12-25T09:00:00.000Z' });
    expect(first.verdict_id).toBe(second.verdict_id);
  });
});

describe('写用例判定可达 pass', () => {
  it('写能力步骤证据齐全时 verdict=pass 且 evidence_gate.passed=true（不再恒缺失）', () => {
    const writeCase = makeCase({
      id: 'tc-write-pass',
      expected_items: [
        {
          id: 'ei-w1',
          description: '写入后回读标题一致',
          criterion: 'machine',
          step_ids: ['s-create'],
        },
      ],
      evidence_plan: {
        items: [
          {
            evidence_id: 'ev-api',
            type: 'api',
            step_id: 's-create',
            expected_item_ids: ['ei-w1'],
            purpose: '写请求响应状态',
            required: true,
          },
          {
            evidence_id: 'ev-data',
            type: 'data',
            step_id: 's-create',
            expected_item_ids: ['ei-w1'],
            purpose: '写后回读断言',
            required: true,
          },
        ],
        min_completeness: 0.95,
      },
      steps: [{ id: 's-create', action: 'seed_data', covers: ['ei-w1'] }],
    });
    const run = makeRunResult({
      status: 'passed',
      steps: [
        makeStepResult({
          id: 's-create',
          action: 'seed',
          assertions: [makeAssertion({ kind: 'readback', expected: 'title=ok', actual: 'title=ok' })],
          readback: { request: { method: 'POST', url: '/api/items', status: 201 }, readback: { title: 'ok' } },
        }),
      ],
    });
    const verdict = judgeCase({
      taskId: 'task-write',
      caseDefinition: writeCase,
      run,
      decidedAt: '2026-12-27T09:00:00.000Z',
    });
    expect(verdict.status).toBe('pass');
    expect(verdict.evidence_gate).toMatchObject({
      required: 2,
      present: 2,
      completeness: 1,
      passed: true,
      gaps: [],
    });
    expectSchemaValid(verdict);
  });
});
