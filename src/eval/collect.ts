import fs from 'node:fs';
import path from 'node:path';

import YAML from 'yaml';

import type { TestCaseV1, TestPlan, Verdict, WriteClosure, WriteClosureCase } from '../contracts/types.js';
import type { CleanupLedgerEntry, CleanupLedgerSnapshot } from '../execute/cleanupLedger.js';
import { isPlaceholderValue } from '../judge/evidenceGate.js';
import { taskPaths } from '../orchestrator/taskStore.js';
import { matchOutOfScopeCriteria } from '../plan/outOfScope.js';
import {
  aggregateRunStatus,
  aggregateVerdictStatus,
  computeCaseMatch,
  selectAttributionCategory,
} from './metrics.js';
import type {
  EvaluationCaseCost,
  EvaluationFixture,
  EvaluationRowDetail,
  EvaluationReportCase,
  HumanReviewRecords,
} from './types.js';

const RESOLVABLE_SOURCE_KINDS = new Set([
  'requirement',
  'rule',
  'interface_contract',
  'permission',
  'state',
  'ui_design',
  'legacy_case',
  'knowledge',
]);
const PLACEHOLDER_SOURCE = /^(todo|tbd|unknown|n\/?a|待补充|未知|无)$/i;
const KNOWLEDGE_LESSON_PATTERN = /(?:^|[/:_-])lessons?(?:[/:_-]|$)|\blsn-/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asNonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function readJsonOptional(file: string): unknown {
  if (!fs.existsSync(file)) {
    return undefined;
  }
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
  } catch {
    return undefined;
  }
}

function readYamlOptional(file: string): unknown {
  if (!fs.existsSync(file)) {
    return undefined;
  }
  try {
    return YAML.parse(fs.readFileSync(file, 'utf8')) as unknown;
  } catch {
    return undefined;
  }
}

function listFiles(dir: string, pattern: RegExp): string[] {
  if (!fs.existsSync(dir)) {
    return [];
  }
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && pattern.test(entry.name))
      .map((entry) => path.join(dir, entry.name))
      .sort();
  } catch {
    return [];
  }
}

export interface TaskOutputSnapshot {
  taskId: string;
  taskState: string;
  doc: Record<string, unknown>;
  verdicts: Verdict[];
  plan?: TestPlan;
  cases: TestCaseV1[];
  runs: Array<{ status?: string }>;
  ledger?: CleanupLedgerSnapshot;
  writeClosure?: WriteClosure;
  artifacts: Record<string, string | undefined>;
}

export interface CollectFallback {
  state?: string;
  artifacts?: Record<string, string | undefined>;
}

/** 读取一次任务运行产出的判定、计划、用例、运行结果、清理账本与任务文档。 */
export function collectTaskSnapshot(
  projectDir: string,
  taskId: string,
  fallback: CollectFallback = {},
): TaskOutputSnapshot {
  const paths = taskPaths(projectDir, taskId);
  const rawDoc = readJsonOptional(paths.taskJson);
  const doc = isRecord(rawDoc) ? rawDoc : {};
  const verdicts: Verdict[] = [];
  for (const file of listFiles(paths.verdicts, /\.json$/i)) {
    const parsed = readJsonOptional(file);
    if (isRecord(parsed) && parsed.schema === 'aitest/verdict@1') {
      verdicts.push(parsed as unknown as Verdict);
    }
  }
  const planRaw = readYamlOptional(paths.testPlan);
  const plan = isRecord(planRaw) ? (planRaw as unknown as TestPlan) : undefined;
  const cases: TestCaseV1[] = [];
  for (const file of listFiles(paths.casesDraft, /\.ya?ml$/i)) {
    const parsed = readYamlOptional(file);
    if (isRecord(parsed) && typeof parsed.id === 'string') {
      cases.push(parsed as unknown as TestCaseV1);
    }
  }
  const runs: Array<{ status?: string }> = [];
  if (fs.existsSync(paths.runs)) {
    try {
      const entries = fs.readdirSync(paths.runs, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        if (!entry.isDirectory()) {
          continue;
        }
        const parsed = readJsonOptional(path.join(paths.runs, entry.name, 'result.json'));
        if (isRecord(parsed)) {
          runs.push({
            ...(typeof parsed.status === 'string' ? { status: parsed.status } : {}),
          });
        }
      }
    } catch {
      // runs 目录不可读时按无运行结果处理。
    }
  }
  const ledgerRaw = readJsonOptional(paths.cleanupLedger);
  const ledger =
    isRecord(ledgerRaw) && Array.isArray(ledgerRaw.entries)
      ? (ledgerRaw as unknown as CleanupLedgerSnapshot)
      : undefined;
  const docArtifacts = isRecord(doc.artifacts) ? doc.artifacts : {};
  const artifacts: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries({ ...(fallback.artifacts ?? {}), ...docArtifacts })) {
    if (typeof value === 'string') {
      artifacts[key] = value;
    }
  }
  const closureCandidate =
    typeof artifacts.write_closure === 'string' && artifacts.write_closure.trim().length > 0
      ? path.resolve(projectDir, artifacts.write_closure)
      : path.join(paths.dir, 'write-closure.json');
  const closureRaw = readJsonOptional(closureCandidate);
  const writeClosure =
    isRecord(closureRaw) &&
    closureRaw.schema === 'aitest/write-closure@1' &&
    Array.isArray(closureRaw.cases)
      ? (closureRaw as unknown as WriteClosure)
      : undefined;
  return {
    taskId,
    taskState: asNonEmptyString(doc.state) ?? fallback.state ?? 'BLOCKED',
    doc,
    verdicts,
    ...(plan !== undefined ? { plan } : {}),
    cases,
    runs,
    ...(ledger !== undefined ? { ledger } : {}),
    ...(writeClosure !== undefined ? { writeClosure } : {}),
    artifacts,
  };
}

function readCounter(budgets: Record<string, unknown>, key: string): number {
  const entry = budgets[key];
  if (!isRecord(entry)) {
    return 0;
  }
  const used = entry.used;
  return typeof used === 'number' && Number.isFinite(used) && used >= 0 ? used : 0;
}

function readCost(snapshot: TaskOutputSnapshot): EvaluationCaseCost {
  const budgets = isRecord(snapshot.doc.budgets) ? snapshot.doc.budgets : {};
  let seconds = readCounter(budgets, 'seconds');
  if (seconds === 0) {
    const created = typeof snapshot.doc.created_at === 'string' ? Date.parse(snapshot.doc.created_at) : NaN;
    const updated = typeof snapshot.doc.updated_at === 'string' ? Date.parse(snapshot.doc.updated_at) : NaN;
    if (Number.isFinite(created) && Number.isFinite(updated) && updated > created) {
      seconds = (updated - created) / 1000;
    }
  }
  return {
    brain_calls: readCounter(budgets, 'brain_calls'),
    tokens: readCounter(budgets, 'tokens'),
    cost_usd: readCounter(budgets, 'cost_usd'),
    seconds: Math.round(seconds * 1000) / 1000,
  };
}

function evidenceRefsOf(snapshot: TaskOutputSnapshot): string[] {
  const refs: string[] = [];
  for (const key of ['evidence_pack', 'delivery_report', 'verdicts_dir']) {
    const value = snapshot.artifacts[key];
    if (typeof value === 'string' && value.trim() !== '' && !refs.includes(value)) {
      refs.push(value);
    }
  }
  if (refs.length === 0) {
    refs.push(`tasks/${snapshot.taskId}/verdicts`);
  }
  return refs;
}

function hasResolvableSource(source: unknown): boolean {
  if (!isRecord(source)) {
    return false;
  }
  const kind = asNonEmptyString(source.kind);
  const ref = asNonEmptyString(source.ref);
  if (kind === undefined || ref === undefined) {
    return false;
  }
  if (!RESOLVABLE_SOURCE_KINDS.has(kind) || PLACEHOLDER_SOURCE.test(ref)) {
    return false;
  }
  if (kind === 'knowledge' && KNOWLEDGE_LESSON_PATTERN.test(ref)) {
    return false;
  }
  return true;
}

/** 计划级显式标记 out_of_scope 的验收标准（带原因）不计入覆盖分母。 */
function outOfScopeCriteria(
  fixture: EvaluationFixture,
  snapshot: TaskOutputSnapshot,
): Set<string> {
  return matchOutOfScopeCriteria(
    snapshot.plan?.scope?.out_of_scope ?? [],
    fixture.acceptance_criteria.map((criterion) => ({ id: criterion.id, text: criterion.text })),
  );
}

function computeAcceptanceCriteriaCoverage(
  fixture: EvaluationFixture,
  snapshot: TaskOutputSnapshot,
): { total: number; covered: number } {
  const excluded = outOfScopeCriteria(fixture, snapshot);
  const universe = new Set(
    fixture.acceptance_criteria
      .map((item) => item.id)
      .filter((id) => !excluded.has(id)),
  );
  if (universe.size === 0) {
    return { total: 0, covered: 0 };
  }
  const planPoints = new Map(
    (snapshot.plan?.test_points ?? []).map((point) => [point.test_point_id, point] as const),
  );
  const caseById = new Map(snapshot.cases.map((item) => [item.id, item] as const));
  const covered = new Set<string>();
  for (const verdict of snapshot.verdicts) {
    const caseDef = caseById.get(verdict.case_id);
    for (const item of verdict.expected_items ?? []) {
      if (item.status !== 'verified' && item.status !== 'failed') {
        continue;
      }
      const definition = caseDef?.expected_items?.find((entry) => entry.id === item.expected_item_id);
      let criteria = definition?.acceptance_criterion_ids ?? [];
      if (criteria.length === 0 && caseDef !== undefined) {
        criteria = (caseDef.test_point_ids ?? []).flatMap(
          (pointId) => planPoints.get(pointId)?.acceptance_criterion_ids ?? [],
        );
      }
      for (const criterionId of criteria) {
        if (universe.has(criterionId)) {
          covered.add(criterionId);
        }
      }
    }
  }
  return { total: universe.size, covered: covered.size };
}

function computeTestPointCoverage(snapshot: TaskOutputSnapshot): { total: number; covered: number } {
  const points = snapshot.plan?.test_points ?? [];
  const inScope = new Set(
    points
      .filter((point) => asNonEmptyString(point.out_of_scope_reason) === undefined)
      .map((point) => point.test_point_id),
  );
  if (inScope.size === 0) {
    return { total: 0, covered: 0 };
  }
  const judgedCaseIds = new Set(snapshot.verdicts.map((verdict) => verdict.case_id));
  const covered = new Set<string>();
  for (const caseDef of snapshot.cases) {
    if (!judgedCaseIds.has(caseDef.id)) {
      continue;
    }
    for (const pointId of caseDef.test_point_ids ?? []) {
      if (inScope.has(pointId)) {
        covered.add(pointId);
      }
    }
  }
  return { total: inScope.size, covered: covered.size };
}

function computeExpectedSourceCoverage(snapshot: TaskOutputSnapshot): { total: number; withSource: number } {
  let total = 0;
  let withSource = 0;
  for (const caseDef of snapshot.cases) {
    for (const item of caseDef.expected_items ?? []) {
      total += 1;
      if (hasResolvableSource(item.source)) {
        withSource += 1;
      }
    }
  }
  return { total, withSource };
}

/** 待清理条目：是否仍需清理/恢复，与 CleanupLedger.pendingEntries 同口径。 */
export function isPendingCleanupEntry(entry: CleanupLedgerEntry): boolean {
  return (
    entry.cleanup_required !== false &&
    entry.status === 'applied' &&
    entry.cleanup.attempted === false &&
    entry.residue !== true
  );
}

/**
 * 单条账本条目的写闭环健康判定：不依赖写阶段 readback.passed（产品缺陷导致的写回读不一致
 * 仍可视为清理闭环成功）；清理/恢复必须完成且清理回读通过时才成立。
 */
export function entrySucceeded(entry: CleanupLedgerEntry): boolean {
  if (entry.residue === true) {
    return false;
  }
  if (entry.cleanup.readback && entry.cleanup.readback.passed !== true) {
    return false;
  }
  if (entry.cleanup_required === false && entry.cleanup.attempted === false && entry.status === 'applied') {
    return true;
  }
  return entry.cleanup.attempted === true && entry.cleanup.ok === true;
}

function isWriteCase(caseDef: TestCaseV1): boolean {
  return caseDef.write === true || caseDef.phase === 2 || caseDef.read_only === false;
}

function caseHasExpectRejection(caseDef: TestCaseV1 | undefined): boolean {
  if (!caseDef) {
    return false;
  }
  const steps = [...(caseDef.steps ?? []), ...(caseDef.cleanup?.steps ?? [])];
  return steps.some((step) => isRecord(step) && isRecord(step.expect_rejection));
}

function hasEffectivePostCleanupObservation(item: Record<string, unknown>): boolean {
  const readback = isRecord(item.readback) ? item.readback : undefined;
  if (readback && !isPlaceholderValue(readback)) {
    return true;
  }
  const assertions = Array.isArray(item.assertions) ? item.assertions : [];
  return assertions.some((assertion) => isRecord(assertion) && !isPlaceholderValue(assertion.actual));
}

/**
 * 写闭环健康口径（按写用例单一粒度）：
 * - 有账本条目：全部条目 residue=false，每条为 applied（无需清理）或 cleanup.attempted&&ok，
 *   存在 cleanup.readback 时必须 passed=true，且该用例 pending=0；写阶段 readback.passed 不参与；
 *   若存在 write-closure 还要求该用例至少有一项 completed=true 的运行。
 * - 零账本条目：需 write-closure 中该用例存在 completed=true 项、用例声明了 expect_rejection、
 *   完成运行 ledger_totals.writes===0、post_cleanup_total>=1，且全部清理回读条目已执行并有有效观测
 *   （result 为 passed/failed、未 skipped、readback/assertions 非空非占位）；回读断言通过与否不单独决定成功，
 *   与 verdict 无关。
 */
function computeWriteMetrics(snapshot: TaskOutputSnapshot): { total: number; succeeded: number } {
  const entries = (snapshot.ledger?.entries ?? []).filter((entry) => entry.status !== 'aborted');
  const plannedCaseIds = new Set<string>();
  for (const caseDef of snapshot.cases) {
    if (isWriteCase(caseDef)) {
      plannedCaseIds.add(caseDef.id);
    }
  }
  const writePoints = (snapshot.plan?.test_points ?? []).filter((point) => point.needs_write === true).length;
  const byCase = new Map<string, CleanupLedgerEntry[]>();
  for (const entry of entries) {
    const list = byCase.get(entry.case_id) ?? [];
    list.push(entry);
    byCase.set(entry.case_id, list);
  }
  const closure = snapshot.writeClosure;
  const closureByCase = new Map<string, WriteClosureCase[]>();
  for (const item of closure?.cases ?? []) {
    const list = closureByCase.get(item.case_id) ?? [];
    list.push(item);
    closureByCase.set(item.case_id, list);
  }
  const allCaseIds = new Set<string>([...plannedCaseIds, ...byCase.keys()]);
  let succeeded = 0;
  for (const caseId of allCaseIds) {
    const list = byCase.get(caseId) ?? [];
    const completedRuns = closure
      ? (closureByCase.get(caseId) ?? []).filter((item) => item.completed === true)
      : [];
    if (closure && completedRuns.length === 0) {
      continue;
    }
    if (list.length > 0) {
      if (list.some(isPendingCleanupEntry)) {
        continue;
      }
      if (list.every(entrySucceeded)) {
        succeeded += 1;
      }
      continue;
    }
    if (!closure) {
      continue;
    }
    const caseDef = snapshot.cases.find((item) => item.id === caseId);
    if (!caseHasExpectRejection(caseDef)) {
      continue;
    }
    if (!completedRuns.every((item) => item.ledger_totals?.writes === 0)) {
      continue;
    }
    if (!(closure.readback && closure.readback.post_cleanup_total >= 1)) {
      continue;
    }
    const readbacks = completedRuns
      .flatMap((item) =>
        Array.isArray(item.post_cleanup_readback) ? item.post_cleanup_readback : [],
      )
      .filter(
        (item) =>
          !(
            isRecord(item.readback) &&
            item.readback.skipped === true
          ),
      );
    if (readbacks.length === 0) {
      continue;
    }
    if (
      !readbacks.every(
        (item) =>
          (item.result === 'passed' || item.result === 'failed') &&
          hasEffectivePostCleanupObservation(item as unknown as Record<string, unknown>),
      )
    ) {
      continue;
    }
    succeeded += 1;
  }
  const total = allCaseIds.size === 0 && writePoints > 0 ? writePoints : allCaseIds.size;
  return { total, succeeded };
}

function residueCountOf(snapshot: TaskOutputSnapshot): number {
  const ledger = snapshot.ledger;
  if (!ledger) {
    return 0;
  }
  if (typeof ledger.totals?.residue === 'number') {
    return ledger.totals.residue;
  }
  if (Array.isArray(ledger.residue)) {
    return ledger.residue.length;
  }
  return (ledger.entries ?? []).filter((entry) => entry.residue === true).length;
}

function knowledgeCounts(snapshot: TaskOutputSnapshot): {
  hits: number;
  stale: number;
  updated: number;
} {
  const knowledge = isRecord(snapshot.doc.knowledge) ? snapshot.doc.knowledge : {};
  const count = (key: string): number => {
    const value = knowledge[key];
    return Array.isArray(value) ? value.length : 0;
  };
  return { hits: count('hits'), stale: count('stale'), updated: count('updated') };
}

const VALID_HUMAN_VERDICTS = new Set(['pass', 'fail', 'blocked', 'unverified']);

/** 按 task_id → fixture_id → 夹具内嵌顺序查找人工复核结论；非法值忽略。 */
export function findHumanVerdict(
  fixture: EvaluationFixture,
  taskId: string,
  humanReview: HumanReviewRecords,
): string | undefined {
  const candidates = [
    humanReview.cases[taskId]?.verdict,
    humanReview.cases[fixture.fixture_id]?.verdict,
    fixture.human_review?.verdict,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && VALID_HUMAN_VERDICTS.has(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

export interface BuildRowDetailParams {
  fixture: EvaluationFixture;
  repeat: number;
  snapshot: TaskOutputSnapshot;
  humanReview: HumanReviewRecords;
}

export function buildRowDetail(params: BuildRowDetailParams): EvaluationRowDetail {
  const { fixture, repeat, snapshot, humanReview } = params;
  const verdictStatus = aggregateVerdictStatus(snapshot.verdicts);
  const runStatus = aggregateRunStatus(snapshot.runs, verdictStatus, snapshot.taskState);
  const groundTruth = fixture.ground_truth;
  const attributionCategory = selectAttributionCategory(snapshot.verdicts, groundTruth.defects);
  const defectExpected = groundTruth.expected_verdict !== 'pass' || groundTruth.defects.length > 0;
  const match = computeCaseMatch({
    expectedVerdict: groundTruth.expected_verdict,
    defectExpected,
    verdictStatus,
    ...(attributionCategory !== undefined ? { attributionCategory } : {}),
    defects: groundTruth.defects,
  });
  const row: EvaluationReportCase = {
    fixture_id: fixture.fixture_id,
    function_point_ids: [...fixture.function_point_ids],
    variant: fixture.variant,
    repeat,
    task_id: snapshot.taskId,
    expected: groundTruth.expected_verdict,
    verdict_status: verdictStatus,
    run_status: runStatus,
    ...(attributionCategory !== undefined ? { attribution_category: attributionCategory } : {}),
    matched: match.matched,
    evidence_refs: evidenceRefsOf(snapshot),
    cost: readCost(snapshot),
  };
  const acceptance = computeAcceptanceCriteriaCoverage(fixture, snapshot);
  const testPoints = computeTestPointCoverage(snapshot);
  const expectedSource = computeExpectedSourceCoverage(snapshot);
  const write = computeWriteMetrics(snapshot);
  const knowledge = knowledgeCounts(snapshot);
  const evidenceRequired = snapshot.verdicts.reduce(
    (total, verdict) => total + Math.max(0, verdict.evidence_gate?.required ?? 0),
    0,
  );
  const evidencePresent = snapshot.verdicts.reduce(
    (total, verdict) => total + Math.max(0, verdict.evidence_gate?.present ?? 0),
    0,
  );
  const humanVerdict = findHumanVerdict(fixture, snapshot.taskId, humanReview);
  const humanDetectedFalsePass =
    verdictStatus === 'pass' && (humanVerdict === 'fail' || humanVerdict === 'blocked');
  return {
    row,
    expectsDefect: defectExpected,
    falsePass: match.falsePass || humanDetectedFalsePass,
    acceptanceCriteriaTotal: acceptance.total,
    acceptanceCriteriaCovered: acceptance.covered,
    testPointsTotal: testPoints.total,
    testPointsCovered: testPoints.covered,
    expectedItemsTotal: expectedSource.total,
    expectedItemsWithSource: expectedSource.withSource,
    evidenceRequired,
    evidencePresent,
    verdictCount: snapshot.verdicts.length,
    writeClosuresTotal: write.total,
    writeClosuresSucceeded: write.succeeded,
    residueCount: residueCountOf(snapshot),
    knowledgeHits: knowledge.hits,
    knowledgeStale: knowledge.stale,
    knowledgeUpdated: knowledge.updated,
    ...(humanVerdict !== undefined ? { humanVerdict } : {}),
  };
}
