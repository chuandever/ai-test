import type { TestCaseV1, TestPlan, TestPoint } from '../contracts/types.js';

/** 带 out_of_scope_reason 的测试点视为被排除，不参与阶段编排与执行覆盖。 */
export function isExcludedTestPoint(point: { out_of_scope_reason?: unknown }): boolean {
  return typeof point.out_of_scope_reason === 'string' && point.out_of_scope_reason.trim().length > 0;
}

export interface AcceptanceCoverage {
  total: number;
  covered: string[];
  uncovered: string[];
  coverage: number;
}

export interface TestPointCoverageEntry {
  test_point_id: string;
  case_ids: string[];
}

export interface TestPointCoverage {
  entries: TestPointCoverageEntry[];
  covered: string[];
  uncovered: string[];
  coverage: number;
}

export interface CoverageMapEntry {
  test_point_id: string;
  case_ids: string[];
}

function uniqueStrings(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    if (typeof value === 'string' && value.length > 0 && !seen.has(value)) {
      seen.add(value);
      result.push(value);
    }
  }
  return result;
}

export function computeAcceptanceCoverage(
  testPoints: readonly (Pick<TestPoint, 'acceptance_criterion_ids'> & { out_of_scope_reason?: string })[],
  acceptanceCriteria: ReadonlyArray<{ id: string }> | undefined,
): AcceptanceCoverage {
  const covered = new Set<string>();
  for (const point of testPoints) {
    if (isExcludedTestPoint(point)) {
      continue;
    }
    for (const id of point.acceptance_criterion_ids ?? []) {
      if (typeof id === 'string') {
        covered.add(id);
      }
    }
  }
  const ids = uniqueStrings((acceptanceCriteria ?? []).map((item) => item.id));
  const coveredList = ids.filter((id) => covered.has(id));
  const uncoveredList = ids.filter((id) => !covered.has(id));
  return {
    total: ids.length,
    covered: coveredList,
    uncovered: uncoveredList,
    coverage: ids.length === 0 ? 1 : coveredList.length / ids.length,
  };
}

/** 合并多批覆盖映射：同一测试点的 case_ids 去重保序。 */
export function mergeCoverageMaps(
  maps: ReadonlyArray<readonly CoverageMapEntry[]>,
): CoverageMapEntry[] {
  const order: string[] = [];
  const caseIds = new Map<string, string[]>();
  for (const map of maps) {
    for (const entry of map) {
      if (!entry || typeof entry.test_point_id !== 'string' || entry.test_point_id.length === 0) {
        continue;
      }
      if (!caseIds.has(entry.test_point_id)) {
        order.push(entry.test_point_id);
        caseIds.set(entry.test_point_id, []);
      }
      const target = caseIds.get(entry.test_point_id)!;
      for (const caseId of entry.case_ids ?? []) {
        if (typeof caseId === 'string' && !target.includes(caseId)) {
          target.push(caseId);
        }
      }
    }
  }
  return order.map((testPointId) => ({
    test_point_id: testPointId,
    case_ids: caseIds.get(testPointId) ?? [],
  }));
}

/** 从用例与覆盖映射推导测试点 → 用例覆盖关系；用例声明的 test_point_ids 兜底。 */
export function deriveCoverageMap(
  cases: readonly Pick<TestCaseV1, 'id' | 'test_point_ids'>[],
  declared?: readonly CoverageMapEntry[],
): CoverageMapEntry[] {
  const order: string[] = [];
  const byPoint = new Map<string, string[]>();
  const add = (testPointId: string, caseId: string): void => {
    if (typeof testPointId !== 'string' || testPointId.length === 0) {
      return;
    }
    if (!byPoint.has(testPointId)) {
      order.push(testPointId);
      byPoint.set(testPointId, []);
    }
    const target = byPoint.get(testPointId)!;
    if (typeof caseId === 'string' && caseId.length > 0 && !target.includes(caseId)) {
      target.push(caseId);
    }
  };
  for (const entry of declared ?? []) {
    for (const caseId of entry.case_ids ?? []) {
      add(entry.test_point_id, caseId);
    }
  }
  for (const candidate of cases) {
    for (const testPointId of candidate.test_point_ids ?? []) {
      add(testPointId, candidate.id);
    }
  }
  return order.map((testPointId) => ({
    test_point_id: testPointId,
    case_ids: byPoint.get(testPointId) ?? [],
  }));
}

export function computeTestPointCoverage(
  plan: Pick<TestPlan, 'test_points'>,
  cases: readonly Pick<TestCaseV1, 'id' | 'test_point_ids'>[],
  declared?: readonly CoverageMapEntry[],
): TestPointCoverage {
  const merged = deriveCoverageMap(cases, declared);
  const coveredSet = new Set<string>();
  for (const entry of merged) {
    if (entry.case_ids.length > 0) {
      coveredSet.add(entry.test_point_id);
    }
  }
  const testPointIds = uniqueStrings(
    (plan.test_points ?? [])
      .filter((point) => !isExcludedTestPoint(point))
      .map((point) => point.test_point_id)
      .filter((id): id is string => typeof id === 'string'),
  );
  const covered = testPointIds.filter((id) => coveredSet.has(id));
  const uncovered = testPointIds.filter((id) => !coveredSet.has(id));
  return {
    entries: merged,
    covered,
    uncovered,
    coverage: testPointIds.length === 0 ? 1 : covered.length / testPointIds.length,
  };
}

export function uncoveredTestPoints(
  plan: Pick<TestPlan, 'test_points'>,
  cases: readonly Pick<TestCaseV1, 'id' | 'test_point_ids'>[],
  declared?: readonly CoverageMapEntry[],
): string[] {
  return computeTestPointCoverage(plan, cases, declared).uncovered;
}
