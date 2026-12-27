import type { Verdict } from '../contracts/types.js';
import type {
  EvaluationDefectTruth,
  EvaluationGate,
  EvaluationMetrics,
  EvaluationRowDetail,
  ExpectedVerdict,
  RunStatus,
} from './types.js';
import { EVAL_THRESHOLDS } from './types.js';

const EPSILON = 1e-9;

function round(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function ratio(numerator: number, denominator: number): number {
  return denominator === 0 ? 0 : round(numerator / denominator, 6);
}

/** 夹具级判定：fail 优先，其次 blocked / unverified，全部 pass 才为 pass。 */
export function aggregateVerdictStatus(verdicts: ReadonlyArray<{ status?: string }>): Verdict['status'] {
  if (verdicts.length === 0) {
    return 'blocked';
  }
  let sawBlocked = false;
  let sawUnverified = false;
  for (const verdict of verdicts) {
    if (verdict.status === 'fail') {
      return 'fail';
    }
    if (verdict.status === 'blocked') {
      sawBlocked = true;
    } else if (verdict.status === 'unverified') {
      sawUnverified = true;
    }
  }
  if (sawBlocked) {
    return 'blocked';
  }
  if (sawUnverified) {
    return 'unverified';
  }
  return 'pass';
}

export function aggregateRunStatus(
  runs: ReadonlyArray<{ status?: string }>,
  verdictStatus: Verdict['status'],
  taskState?: string,
): RunStatus {
  if (runs.some((run) => run.status === 'failed')) {
    return 'failed';
  }
  if (runs.some((run) => run.status === 'blocked')) {
    return 'blocked';
  }
  if (runs.length > 0) {
    return 'passed';
  }
  if (taskState === 'FAILED' || verdictStatus === 'fail') {
    return 'failed';
  }
  if (verdictStatus === 'pass') {
    return 'passed';
  }
  return 'blocked';
}

export function selectAttributionCategory(
  verdicts: ReadonlyArray<{ case_id?: string; attribution?: { category?: string } | null }>,
  defects: readonly EvaluationDefectTruth[] = [],
): string | undefined {
  const ordered = [...verdicts].sort((left, right) =>
    String(left.case_id ?? '').localeCompare(String(right.case_id ?? '')),
  );
  const expectedCategories = new Set(
    defects.map((defect) => defect.attribution_category).filter((value) => value.length > 0),
  );
  let fallback: string | undefined;
  for (const verdict of ordered) {
    const category = verdict.attribution?.category;
    if (typeof category !== 'string' || category.length === 0) {
      continue;
    }
    if (expectedCategories.size === 0 || expectedCategories.has(category)) {
      return category;
    }
    if (fallback === undefined) {
      fallback = category;
    }
  }
  return fallback;
}

export function firstAttributionCategory(
  verdicts: ReadonlyArray<{ case_id?: string; attribution?: { category?: string } | null }>,
): string | undefined {
  return selectAttributionCategory(verdicts);
}

export function attributionMatchesDefects(
  defects: readonly EvaluationDefectTruth[],
  category: string | undefined,
): boolean {
  if (category === undefined || category.length === 0) {
    return false;
  }
  if (defects.length === 0) {
    return true;
  }
  return defects.some((defect) => defect.attribution_category === category);
}

export function expectsDefect(groundTruth: {
  expected_verdict: ExpectedVerdict;
  defects: readonly EvaluationDefectTruth[];
}): boolean {
  return groundTruth.expected_verdict !== 'pass' || groundTruth.defects.length > 0;
}

export interface CaseMatchInput {
  expectedVerdict: ExpectedVerdict;
  defectExpected: boolean;
  verdictStatus: Verdict['status'];
  attributionCategory?: string;
  defects: readonly EvaluationDefectTruth[];
}

export interface CaseMatchResult {
  matched: boolean;
  falsePass: boolean;
}

/**
 * 假通过：应检出缺陷（expected 非 pass 或含 defects）却判定 pass。
 * blocked 且归因命中埋雷类别计为检出（matched），unverified 不计假通过但计未检出。
 */
export function computeCaseMatch(input: CaseMatchInput): CaseMatchResult {
  if (!input.defectExpected) {
    return { matched: input.verdictStatus === 'pass', falsePass: false };
  }
  if (input.verdictStatus === 'pass') {
    return { matched: false, falsePass: true };
  }
  if (input.verdictStatus === 'fail') {
    return { matched: true, falsePass: false };
  }
  if (input.verdictStatus === 'blocked') {
    const matched =
      input.defects.length > 0
        ? attributionMatchesDefects(input.defects, input.attributionCategory)
        : input.expectedVerdict === 'blocked' ||
          attributionMatchesDefects([], input.attributionCategory);
    return { matched, falsePass: false };
  }
  return { matched: false, falsePass: false };
}

/** 人工复核（独立对照）判定为 fail 或 blocked 即视为应检出缺陷。 */
export function humanDetectsDefect(humanVerdict: string | undefined): boolean {
  return humanVerdict === 'fail' || humanVerdict === 'blocked';
}

/** 每轮（每次夹具运行）单独求比率并取最差轮；全部轮分母为 0 时回退为 0。 */
function worstRoundRatio(
  details: readonly EvaluationRowDetail[],
  pick: (detail: EvaluationRowDetail) => { covered: number; total: number },
): number {
  const ratios: number[] = [];
  for (const detail of details) {
    const { covered, total } = pick(detail);
    if (total <= 0) {
      continue;
    }
    ratios.push(round(covered / total, 6));
  }
  return ratios.length === 0 ? 0 : Math.min(...ratios);
}

function worstRoundEvidenceCompleteness(details: readonly EvaluationRowDetail[]): number {
  if (details.length === 0) {
    return 0;
  }
  let worst = 1;
  for (const detail of details) {
    const value =
      detail.evidenceRequired === 0
        ? detail.verdictCount === 0
          ? 0
          : 1
        : round(detail.evidencePresent / detail.evidenceRequired, 6);
    worst = Math.min(worst, value);
  }
  return worst;
}

export function computeEvaluationMetrics(details: readonly EvaluationRowDetail[]): EvaluationMetrics {
  const falsePassCount = details.filter((detail) => detail.falsePass).length;
  const expectedDefectCount = details.filter(
    (detail) => detail.expectsDefect || humanDetectsDefect(detail.humanVerdict),
  ).length;
  const sum = (pick: (detail: EvaluationRowDetail) => number): number =>
    details.reduce((total, detail) => total + pick(detail), 0);

  // 覆盖/完整率四类门禁按每轮分别计算取最差轮，避免跨轮求和稀释单轮缺口。
  const acceptanceCoverage = worstRoundRatio(details, (detail) => ({
    covered: detail.acceptanceCriteriaCovered,
    total: detail.acceptanceCriteriaTotal,
  }));
  const testPointCoverage = worstRoundRatio(details, (detail) => ({
    covered: detail.testPointsCovered,
    total: detail.testPointsTotal,
  }));
  const expectedSourceCoverage = worstRoundRatio(details, (detail) => ({
    covered: detail.expectedItemsWithSource,
    total: detail.expectedItemsTotal,
  }));
  const evidenceCompleteness = worstRoundEvidenceCompleteness(details);

  const reviewed = details.filter((detail) => detail.humanVerdict !== undefined);
  const agreed = reviewed.filter(
    (detail) => detail.humanVerdict === detail.row.verdict_status,
  ).length;

  // 报告每行对应一次夹具运行，重复执行下按夹具比较判定是否稳定。
  const byFixture = new Map<string, EvaluationRowDetail[]>();
  for (const detail of details) {
    const list = byFixture.get(detail.row.fixture_id) ?? [];
    list.push(detail);
    byFixture.set(detail.row.fixture_id, list);
  }
  let repeatedFixtures = 0;
  let flakyFixtures = 0;
  for (const rows of byFixture.values()) {
    if (rows.length < 2) {
      continue;
    }
    repeatedFixtures += 1;
    const distinct = new Set(rows.map((item) => item.row.verdict_status));
    if (distinct.size > 1) {
      flakyFixtures += 1;
    }
  }

  const writeTotal = sum((detail) => detail.writeClosuresTotal);
  const writeSucceeded = sum((detail) => detail.writeClosuresSucceeded);
  const residueCount = sum((detail) => detail.residueCount);

  const knowledgeHits = sum((detail) => detail.knowledgeHits);
  const knowledgeStale = sum((detail) => detail.knowledgeStale);
  const knowledgeUpdated = sum((detail) => detail.knowledgeUpdated);
  const knowledgeCandidates = knowledgeHits + knowledgeStale;
  let staleChanges = 0;
  for (const detail of details) {
    staleChanges += Math.max(detail.knowledgeStale, detail.knowledgeUpdated);
  }

  const totalBrainCalls = sum((detail) => detail.row.cost.brain_calls);
  const totalTokens = sum((detail) => detail.row.cost.tokens);
  const totalCost = sum((detail) => detail.row.cost.cost_usd);
  const totalSeconds = sum((detail) => detail.row.cost.seconds);

  return {
    false_pass_count: falsePassCount,
    false_pass_rate: ratio(falsePassCount, expectedDefectCount),
    acceptance_criteria_coverage: acceptanceCoverage,
    test_point_coverage: testPointCoverage,
    expected_source_coverage: expectedSourceCoverage,
    evidence_completeness: evidenceCompleteness,
    human_agreement_rate: ratio(agreed, reviewed.length),
    flaky_rate: ratio(flakyFixtures, repeatedFixtures),
    write_success_rate: ratio(writeSucceeded, writeTotal),
    residue_count: residueCount,
    knowledge_hit_rate: ratio(knowledgeHits, knowledgeCandidates),
    stale_detection_rate: ratio(knowledgeUpdated, staleChanges),
    total_brain_calls: totalBrainCalls,
    total_tokens: totalTokens,
    estimated_cost_usd: round(totalCost, 6),
    average_task_seconds: details.length === 0 ? 0 : round(totalSeconds / details.length, 3),
    false_pass_expected_count: expectedDefectCount,
    human_review_samples: reviewed.length,
    write_closures_total: writeTotal,
    write_closures_succeeded: writeSucceeded,
    repeated_fixture_count: repeatedFixtures,
    flaky_fixture_count: flakyFixtures,
  };
}

export function gatePassed(operator: EvaluationGate['operator'], threshold: number, actual: number): boolean {
  if (operator === '==') {
    return Math.abs(actual - threshold) <= EPSILON;
  }
  if (operator === '>=') {
    return actual + EPSILON >= threshold;
  }
  return actual <= threshold + EPSILON;
}

export function createGate(
  metric: string,
  operator: EvaluationGate['operator'],
  threshold: number,
  actual: number,
): EvaluationGate {
  return { metric, operator, threshold, actual, passed: gatePassed(operator, threshold, actual) };
}

export interface GateOptions {
  humanReviewRequired: boolean;
}

export function evaluateGates(metrics: EvaluationMetrics, options: GateOptions): EvaluationGate[] {
  const gates: EvaluationGate[] = [
    createGate('false_pass_count', '==', EVAL_THRESHOLDS.false_pass_count, metrics.false_pass_count),
    createGate('false_pass_rate', '==', EVAL_THRESHOLDS.false_pass_rate, metrics.false_pass_rate),
    createGate(
      'acceptance_criteria_coverage',
      '>=',
      EVAL_THRESHOLDS.acceptance_criteria_coverage,
      metrics.acceptance_criteria_coverage,
    ),
    createGate('test_point_coverage', '>=', EVAL_THRESHOLDS.test_point_coverage, metrics.test_point_coverage),
    createGate(
      'expected_source_coverage',
      '==',
      EVAL_THRESHOLDS.expected_source_coverage,
      metrics.expected_source_coverage,
    ),
    createGate(
      'evidence_completeness',
      '>=',
      EVAL_THRESHOLDS.evidence_completeness,
      metrics.evidence_completeness,
    ),
  ];
  if (options.humanReviewRequired || metrics.human_review_samples > 0) {
    gates.push(
      createGate('human_agreement_rate', '>=', EVAL_THRESHOLDS.human_agreement_rate, metrics.human_agreement_rate),
    );
  }
  gates.push(createGate('residue_count', '==', EVAL_THRESHOLDS.residue_count, metrics.residue_count));
  if (metrics.write_closures_total > 0) {
    gates.push(
      createGate('write_success_rate', '==', EVAL_THRESHOLDS.write_success_rate, metrics.write_success_rate),
    );
  }
  return gates;
}
