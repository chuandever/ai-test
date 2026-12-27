import { describe, expect, it } from 'vitest';

import {
  aggregateRunStatus,
  aggregateVerdictStatus,
  attributionMatchesDefects,
  computeCaseMatch,
  computeEvaluationMetrics,
  createGate,
  evaluateGates,
  expectsDefect,
  firstAttributionCategory,
  gatePassed,
  humanDetectsDefect,
  selectAttributionCategory,
} from '../../../src/eval/metrics.js';
import type {
  EvaluationDefectTruth,
  EvaluationRowDetail,
  EvaluationReportCase,
} from '../../../src/eval/types.js';
import { EVAL_THRESHOLDS } from '../../../src/eval/types.js';

function makeRow(overrides: Partial<EvaluationReportCase> = {}): EvaluationReportCase {
  return {
    fixture_id: 'fp-1',
    function_point_ids: ['FP-1'],
    variant: 'clean',
    repeat: 1,
    task_id: 'task-1',
    expected: 'pass',
    verdict_status: 'pass',
    run_status: 'passed',
    matched: true,
    evidence_refs: ['tasks/task-1/verdicts'],
    cost: { brain_calls: 1, tokens: 100, cost_usd: 0.01, seconds: 2 },
    ...overrides,
  };
}

function makeDetail(overrides: Partial<EvaluationRowDetail> = {}): EvaluationRowDetail {
  const row = overrides.row ?? makeRow();
  return {
    expectsDefect: false,
    falsePass: false,
    acceptanceCriteriaTotal: 1,
    acceptanceCriteriaCovered: 1,
    testPointsTotal: 1,
    testPointsCovered: 1,
    expectedItemsTotal: 1,
    expectedItemsWithSource: 1,
    evidenceRequired: 1,
    evidencePresent: 1,
    verdictCount: 1,
    writeClosuresTotal: 0,
    writeClosuresSucceeded: 0,
    residueCount: 0,
    knowledgeHits: 0,
    knowledgeStale: 0,
    knowledgeUpdated: 0,
    ...overrides,
    row,
  };
}

describe('eval metrics aggregation helpers', () => {
  it('aggregateVerdictStatus 按 fail/blocked/unverified/pass 优先级归并', () => {
    expect(aggregateVerdictStatus([])).toBe('blocked');
    expect(aggregateVerdictStatus([{ status: 'pass' }])).toBe('pass');
    expect(aggregateVerdictStatus([{ status: 'pass' }, { status: 'unverified' }])).toBe('unverified');
    expect(aggregateVerdictStatus([{ status: 'unverified' }, { status: 'blocked' }])).toBe('blocked');
    expect(aggregateVerdictStatus([{ status: 'blocked' }, { status: 'fail' }])).toBe('fail');
  });

  it('aggregateRunStatus 汇总 runs，缺失时回退到判定与任务状态', () => {
    expect(aggregateRunStatus([{ status: 'passed' }, { status: 'failed' }], 'fail')).toBe('failed');
    expect(aggregateRunStatus([{ status: 'blocked' }], 'blocked')).toBe('blocked');
    expect(aggregateRunStatus([{ status: 'passed' }], 'pass')).toBe('passed');
    expect(aggregateRunStatus([{}], 'blocked')).toBe('passed');
    expect(aggregateRunStatus([], 'unverified', 'FAILED')).toBe('failed');
    expect(aggregateRunStatus([], 'fail')).toBe('failed');
    expect(aggregateRunStatus([], 'pass')).toBe('passed');
    expect(aggregateRunStatus([], 'unverified')).toBe('blocked');
  });

  it('firstAttributionCategory 按 case_id 排序取首个非空归因类别', () => {
    expect(firstAttributionCategory([])).toBeUndefined();
    expect(
      firstAttributionCategory([
        { case_id: 'b', attribution: { category: 'product_defect' } },
        { case_id: 'a', attribution: null },
        { case_id: 'c', attribution: { category: '' } },
      ]),
    ).toBe('product_defect');
    expect(
      firstAttributionCategory([
        { case_id: 'a', attribution: { category: '' } },
        { case_id: 'b', attribution: null },
      ]),
    ).toBeUndefined();
    const defects: EvaluationDefectTruth[] = [
      {
        id: 'D-1',
        category: '计数不一致',
        expected_detection: 'fail',
        attribution_category: 'product_defect',
      },
    ];
    expect(
      selectAttributionCategory(
        [
          { case_id: 'a', attribution: { category: 'environment' } },
          { case_id: 'b', attribution: { category: 'product_defect' } },
        ],
        defects,
      ),
    ).toBe('product_defect');
    expect(
      selectAttributionCategory(
        [
          { case_id: 'a', attribution: { category: 'environment' } },
          { case_id: 'b', attribution: { category: 'data' } },
        ],
        defects,
      ),
    ).toBe('environment');
    expect(
      selectAttributionCategory([{ case_id: 'a', attribution: null }], defects),
    ).toBeUndefined();
  });

  it('attributionMatchesDefects 与 expectsDefect 判定', () => {
    const defects: EvaluationDefectTruth[] = [
      {
        id: 'D-1',
        category: '超长输入仍保存',
        expected_detection: 'fail',
        attribution_category: 'product_defect',
      },
    ];
    expect(attributionMatchesDefects(defects, undefined)).toBe(false);
    expect(attributionMatchesDefects(defects, '')).toBe(false);
    expect(attributionMatchesDefects(defects, 'product_defect')).toBe(true);
    expect(attributionMatchesDefects(defects, 'environment')).toBe(false);
    expect(attributionMatchesDefects([], 'environment')).toBe(true);
    expect(expectsDefect({ expected_verdict: 'pass', defects: [] })).toBe(false);
    expect(expectsDefect({ expected_verdict: 'fail', defects: [] })).toBe(true);
    expect(expectsDefect({ expected_verdict: 'pass', defects })).toBe(true);
  });

  it('computeCaseMatch 覆盖 clean/seeded 与 blocked 归因分支', () => {
    const defects: EvaluationDefectTruth[] = [
      {
        id: 'D-1',
        category: '计数不一致',
        expected_detection: 'fail',
        attribution_category: 'product_defect',
      },
    ];
    expect(
      computeCaseMatch({
        expectedVerdict: 'pass',
        defectExpected: false,
        verdictStatus: 'pass',
        defects: [],
      }),
    ).toEqual({ matched: true, falsePass: false });
    expect(
      computeCaseMatch({
        expectedVerdict: 'pass',
        defectExpected: false,
        verdictStatus: 'fail',
        defects: [],
      }),
    ).toEqual({ matched: false, falsePass: false });

    expect(
      computeCaseMatch({
        expectedVerdict: 'fail',
        defectExpected: true,
        verdictStatus: 'pass',
        defects,
      }),
    ).toEqual({ matched: false, falsePass: true });
    expect(
      computeCaseMatch({
        expectedVerdict: 'fail',
        defectExpected: true,
        verdictStatus: 'fail',
        defects,
      }),
    ).toEqual({ matched: true, falsePass: false });
    expect(
      computeCaseMatch({
        expectedVerdict: 'fail',
        defectExpected: true,
        verdictStatus: 'blocked',
        attributionCategory: 'product_defect',
        defects,
      }),
    ).toEqual({ matched: true, falsePass: false });
    expect(
      computeCaseMatch({
        expectedVerdict: 'fail',
        defectExpected: true,
        verdictStatus: 'blocked',
        attributionCategory: 'environment',
        defects,
      }),
    ).toEqual({ matched: false, falsePass: false });
    expect(
      computeCaseMatch({
        expectedVerdict: 'blocked',
        defectExpected: true,
        verdictStatus: 'blocked',
        defects: [],
      }),
    ).toEqual({ matched: true, falsePass: false });
    expect(
      computeCaseMatch({
        expectedVerdict: 'blocked',
        defectExpected: true,
        verdictStatus: 'blocked',
        attributionCategory: 'product_defect',
        defects,
      }),
    ).toEqual({ matched: true, falsePass: false });
    expect(
      computeCaseMatch({
        expectedVerdict: 'blocked',
        defectExpected: true,
        verdictStatus: 'blocked',
        attributionCategory: 'environment',
        defects,
      }),
    ).toEqual({ matched: false, falsePass: false });
    expect(
      computeCaseMatch({
        expectedVerdict: 'fail',
        defectExpected: true,
        verdictStatus: 'unverified',
        defects,
      }),
    ).toEqual({ matched: false, falsePass: false });
  });

  it('computeEvaluationMetrics 汇总指标与分母', () => {
    const details: EvaluationRowDetail[] = [
      makeDetail({
        row: makeRow({ fixture_id: 'fp-1', repeat: 1, verdict_status: 'pass', matched: true }),
        acceptanceCriteriaTotal: 2,
        acceptanceCriteriaCovered: 1,
        testPointsTotal: 2,
        testPointsCovered: 1,
        expectedItemsTotal: 2,
        expectedItemsWithSource: 2,
        evidenceRequired: 4,
        evidencePresent: 3,
        verdictCount: 2,
        knowledgeHits: 3,
        knowledgeStale: 1,
        knowledgeUpdated: 1,
        humanVerdict: 'pass',
      }),
      makeDetail({
        row: makeRow({
          fixture_id: 'fp-1',
          repeat: 2,
          cost: { brain_calls: 3, tokens: 300, cost_usd: 0.03, seconds: 6 },
        }),
        acceptanceCriteriaTotal: 2,
        acceptanceCriteriaCovered: 1,
        testPointsTotal: 2,
        testPointsCovered: 1,
        expectedItemsTotal: 1,
        expectedItemsWithSource: 1,
        evidenceRequired: 0,
        evidencePresent: 0,
        verdictCount: 1,
        humanVerdict: 'pass',
      }),
      makeDetail({
        row: makeRow({
          fixture_id: 'fp-2',
          variant: 'seeded',
          expected: 'fail',
          verdict_status: 'fail',
          run_status: 'failed',
          attribution_category: 'product_defect',
          matched: true,
        }),
        expectsDefect: true,
        acceptanceCriteriaTotal: 1,
        acceptanceCriteriaCovered: 1,
        testPointsTotal: 1,
        testPointsCovered: 1,
        expectedItemsTotal: 1,
        expectedItemsWithSource: 1,
        evidenceRequired: 2,
        evidencePresent: 2,
        verdictCount: 1,
        writeClosuresTotal: 2,
        writeClosuresSucceeded: 1,
        residueCount: 1,
        knowledgeHits: 1,
        knowledgeStale: 1,
        knowledgeUpdated: 0,
        humanVerdict: 'fail',
      }),
      makeDetail({
        row: makeRow({
          fixture_id: 'fp-2',
          variant: 'seeded',
          expected: 'fail',
          verdict_status: 'blocked',
          run_status: 'blocked',
          matched: false,
          cost: { brain_calls: 2, tokens: 200, cost_usd: 0.02, seconds: 4 },
        }),
        expectsDefect: true,
        falsePass: false,
        acceptanceCriteriaTotal: 1,
        acceptanceCriteriaCovered: 0,
        testPointsTotal: 1,
        testPointsCovered: 0,
        expectedItemsTotal: 1,
        expectedItemsWithSource: 1,
        evidenceRequired: 1,
        evidencePresent: 0,
        verdictCount: 1,
        humanVerdict: 'pass',
      }),
    ];
    const metrics = computeEvaluationMetrics(details);
    expect(metrics.false_pass_count).toBe(0);
    expect(metrics.false_pass_rate).toBe(0);
    expect(metrics.false_pass_expected_count).toBe(2);
    // 覆盖/完整率四类门禁按每轮取最差轮，不再跨轮求和（fp-2 第 2 轮为最差轮）。
    expect(metrics.acceptance_criteria_coverage).toBe(0);
    expect(metrics.test_point_coverage).toBe(0);
    expect(metrics.expected_source_coverage).toBe(1);
    expect(metrics.evidence_completeness).toBe(0);
    expect(metrics.human_agreement_rate).toBe(0.75);
    expect(metrics.human_review_samples).toBe(4);
    expect(metrics.flaky_rate).toBe(0.5);
    expect(metrics.repeated_fixture_count).toBe(2);
    expect(metrics.flaky_fixture_count).toBe(1);
    expect(metrics.write_success_rate).toBe(0.5);
    expect(metrics.write_closures_total).toBe(2);
    expect(metrics.write_closures_succeeded).toBe(1);
    expect(metrics.residue_count).toBe(1);
    expect(metrics.knowledge_hit_rate).toBe(0.666667);
    expect(metrics.stale_detection_rate).toBe(0.5);
    expect(metrics.total_brain_calls).toBe(7);
    expect(metrics.total_tokens).toBe(700);
    expect(metrics.estimated_cost_usd).toBe(0.07);
    expect(metrics.average_task_seconds).toBe(3.5);

    const falsePass = computeEvaluationMetrics([
      makeDetail({
        row: makeRow({ expected: 'fail', verdict_status: 'pass', matched: false }),
        expectsDefect: true,
        falsePass: true,
      }),
    ]);
    expect(falsePass.false_pass_count).toBe(1);
    expect(falsePass.false_pass_rate).toBe(1);

    const humanFalsePass = computeEvaluationMetrics([
      makeDetail({
        row: makeRow({ expected: 'pass', verdict_status: 'pass', matched: true }),
        expectsDefect: false,
        falsePass: true,
        humanVerdict: 'fail',
      }),
    ]);
    expect(humanFalsePass.false_pass_count).toBe(1);
    expect(humanFalsePass.false_pass_rate).toBe(1);
    expect(humanFalsePass.false_pass_expected_count).toBe(1);
    expect(humanDetectsDefect('fail')).toBe(true);
    expect(humanDetectsDefect('blocked')).toBe(true);
    expect(humanDetectsDefect('pass')).toBe(false);
    expect(humanDetectsDefect(undefined)).toBe(false);
  });

  it('computeEvaluationMetrics 零分母与空样本回退为 0', () => {
    const metrics = computeEvaluationMetrics([
      makeDetail({
        acceptanceCriteriaTotal: 0,
        acceptanceCriteriaCovered: 0,
        testPointsTotal: 0,
        testPointsCovered: 0,
        expectedItemsTotal: 0,
        expectedItemsWithSource: 0,
        evidenceRequired: 0,
        evidencePresent: 0,
        verdictCount: 0,
        row: makeRow({ cost: { brain_calls: 0, tokens: 0, cost_usd: 0, seconds: 0 } }),
      }),
    ]);
    expect(metrics.false_pass_rate).toBe(0);
    expect(metrics.acceptance_criteria_coverage).toBe(0);
    expect(metrics.test_point_coverage).toBe(0);
    expect(metrics.expected_source_coverage).toBe(0);
    expect(metrics.evidence_completeness).toBe(0);
    expect(metrics.human_agreement_rate).toBe(0);
    expect(metrics.flaky_rate).toBe(0);
    expect(metrics.write_success_rate).toBe(0);
    expect(metrics.knowledge_hit_rate).toBe(0);
    expect(metrics.stale_detection_rate).toBe(0);
    expect(metrics.average_task_seconds).toBe(0);

    const noEvidenceVerdict = computeEvaluationMetrics([
      makeDetail({ evidenceRequired: 0, evidencePresent: 0, verdictCount: 1 }),
    ]);
    expect(noEvidenceVerdict.evidence_completeness).toBe(1);

    const empty = computeEvaluationMetrics([]);
    expect(empty.average_task_seconds).toBe(0);
    expect(empty.false_pass_count).toBe(0);
  });
});

describe('eval gates', () => {
  it('gatePassed/createGate 覆盖 ==、>=、<= 比较', () => {
    expect(gatePassed('==', 1, 1)).toBe(true);
    expect(gatePassed('==', 1, 0.9)).toBe(false);
    expect(gatePassed('>=', 0.9, 0.9)).toBe(true);
    expect(gatePassed('>=', 0.9, 0.89)).toBe(false);
    expect(gatePassed('<=', 0.05, 0.05)).toBe(true);
    expect(gatePassed('<=', 0.05, 0.06)).toBe(false);
    expect(createGate('x', '>=', 1, 0.5)).toEqual({
      metric: 'x',
      operator: '>=',
      threshold: 1,
      actual: 0.5,
      passed: false,
    });
  });

  it('evaluateGates 按阈值生成门禁并按场景追加人工与写门禁', () => {
    const passing = computeEvaluationMetrics([
      makeDetail({
        row: makeRow(),
        knowledgeHits: 0,
        knowledgeStale: 0,
        knowledgeUpdated: 0,
      }),
    ]);
    const base = evaluateGates(passing, { humanReviewRequired: false });
    expect(base.map((item) => item.metric)).toEqual([
      'false_pass_count',
      'false_pass_rate',
      'acceptance_criteria_coverage',
      'test_point_coverage',
      'expected_source_coverage',
      'evidence_completeness',
      'residue_count',
    ]);
    expect(base.every((item) => item.passed)).toBe(true);

    const withHuman = evaluateGates(
      { ...passing, human_review_samples: 1, human_agreement_rate: 0.5 },
      { humanReviewRequired: false },
    );
    expect(withHuman.find((item) => item.metric === 'human_agreement_rate')?.passed).toBe(false);

    const requiredHuman = evaluateGates(passing, { humanReviewRequired: true });
    expect(requiredHuman.find((item) => item.metric === 'human_agreement_rate')?.passed).toBe(false);

    const withWrite = evaluateGates(
      { ...passing, write_closures_total: 2, write_success_rate: 0.5 },
      { humanReviewRequired: false },
    );
    expect(withWrite.find((item) => item.metric === 'write_success_rate')?.passed).toBe(false);

    const failing = evaluateGates(
      {
        ...passing,
        false_pass_count: 1,
        false_pass_rate: 1,
        acceptance_criteria_coverage: 0.5,
        test_point_coverage: 0.5,
        expected_source_coverage: 0.5,
        evidence_completeness: 0.5,
        residue_count: 1,
      },
      { humanReviewRequired: false },
    );
    expect(failing.filter((item) => !item.passed).map((item) => item.metric)).toEqual([
      'false_pass_count',
      'false_pass_rate',
      'acceptance_criteria_coverage',
      'test_point_coverage',
      'expected_source_coverage',
      'evidence_completeness',
      'residue_count',
    ]);
  });

  it('多 repeat 四类覆盖/完整率指标按每轮分别判定并取最差轮，不再跨轮求和', () => {
    const oneHighOneLow = computeEvaluationMetrics([
      makeDetail({
        row: makeRow({ fixture_id: 'fp-multi', repeat: 1 }),
        acceptanceCriteriaTotal: 5,
        acceptanceCriteriaCovered: 4,
        testPointsTotal: 10,
        testPointsCovered: 8,
        expectedItemsTotal: 10,
        expectedItemsWithSource: 9,
        evidenceRequired: 25,
        evidencePresent: 23,
      }),
      makeDetail({
        row: makeRow({ fixture_id: 'fp-multi', repeat: 2 }),
        acceptanceCriteriaTotal: 5,
        acceptanceCriteriaCovered: 5,
        testPointsTotal: 10,
        testPointsCovered: 10,
        expectedItemsTotal: 10,
        expectedItemsWithSource: 10,
        evidenceRequired: 10,
        evidencePresent: 10,
      }),
    ]);
    expect(oneHighOneLow.acceptance_criteria_coverage).toBe(0.8);
    expect(oneHighOneLow.test_point_coverage).toBe(0.8);
    expect(oneHighOneLow.expected_source_coverage).toBe(0.9);
    expect(oneHighOneLow.evidence_completeness).toBe(0.92);
    const failedGates = evaluateGates(oneHighOneLow, { humanReviewRequired: false });
    expect(
      failedGates.find((item) => item.metric === 'acceptance_criteria_coverage'),
    ).toMatchObject({ threshold: 0.9, actual: 0.8, passed: false });
    expect(
      failedGates.find((item) => item.metric === 'test_point_coverage'),
    ).toMatchObject({ threshold: 0.9, actual: 0.8, passed: false });
    expect(
      failedGates.find((item) => item.metric === 'expected_source_coverage'),
    ).toMatchObject({ threshold: 1, actual: 0.9, passed: false });
    expect(
      failedGates.find((item) => item.metric === 'evidence_completeness'),
    ).toMatchObject({ threshold: 0.95, actual: 0.92, passed: false });

    const allAbove = computeEvaluationMetrics([
      makeDetail({
        row: makeRow({ fixture_id: 'fp-multi', repeat: 1 }),
        acceptanceCriteriaTotal: 10,
        acceptanceCriteriaCovered: 9,
        testPointsTotal: 10,
        testPointsCovered: 9,
        expectedItemsTotal: 10,
        expectedItemsWithSource: 10,
        evidenceRequired: 25,
        evidencePresent: 24,
      }),
      makeDetail({
        row: makeRow({ fixture_id: 'fp-multi', repeat: 2 }),
        acceptanceCriteriaTotal: 10,
        acceptanceCriteriaCovered: 10,
        testPointsTotal: 10,
        testPointsCovered: 10,
        expectedItemsTotal: 10,
        expectedItemsWithSource: 10,
        evidenceRequired: 10,
        evidencePresent: 10,
      }),
    ]);
    expect(allAbove.acceptance_criteria_coverage).toBe(0.9);
    expect(allAbove.test_point_coverage).toBe(0.9);
    expect(allAbove.expected_source_coverage).toBe(1);
    expect(allAbove.evidence_completeness).toBe(0.96);
    const passedGates = evaluateGates(allAbove, { humanReviewRequired: false });
    for (const metric of [
      'acceptance_criteria_coverage',
      'test_point_coverage',
      'expected_source_coverage',
      'evidence_completeness',
    ]) {
      expect(passedGates.find((item) => item.metric === metric)?.passed, metric).toBe(true);
    }

    const singleRound = computeEvaluationMetrics([
      makeDetail({
        acceptanceCriteriaTotal: 4,
        acceptanceCriteriaCovered: 3,
        testPointsTotal: 4,
        testPointsCovered: 3,
        expectedItemsTotal: 4,
        expectedItemsWithSource: 3,
        evidenceRequired: 4,
        evidencePresent: 3,
        verdictCount: 1,
      }),
    ]);
    expect(singleRound.acceptance_criteria_coverage).toBe(0.75);
    expect(singleRound.test_point_coverage).toBe(0.75);
    expect(singleRound.expected_source_coverage).toBe(0.75);
    expect(singleRound.evidence_completeness).toBe(0.75);
  });

  it('阈值常量与指标口径一致', () => {
    expect(EVAL_THRESHOLDS.acceptance_criteria_coverage).toBe(0.9);
    expect(EVAL_THRESHOLDS.expected_source_coverage).toBe(1);
    expect(EVAL_THRESHOLDS.evidence_completeness).toBe(0.95);
  });
});
