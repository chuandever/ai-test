import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';

import { MATERIAL_GAP_CODES, parseMaterialGapWarning } from '../brain/contextBuilder.js';
import { shortHash8, validateWithSchema } from '../contracts/loader.js';
import { formatValidationErrors } from '../contracts/schemaValidator.js';
import type { Verdict } from '../contracts/types.js';
import { blockedError, configError, errorMessage, usageError } from '../core/errors.js';
import { ensureDir, exists, isDirectory, nowIso, sha256File } from '../core/fsx.js';
import { isSensitiveKey, normalizeKeyName, redactDeep } from '../core/redact.js';
import { TOOL_VERSION } from '../core/version.js';
import type { RunResult } from '../types.js';
import { prepareEvidencePack } from './evidencePack.js';
import { renderDeliveryReportMarkdown } from './render.js';
import { buildReproSteps } from './repro.js';
import {
  DELIVERY_PIECES,
  type DeliveryBundle,
  type DeliveryCaseExpectedItem,
  type DeliveryCaseInput,
  type DeliveryCasePiece,
  type DeliveryCoverageSummary,
  type DeliveryDefectCandidate,
  type DeliveryEvidencePiece,
  type DeliveryEvidenceScanInfo,
  type DeliveryInput,
  type DeliveryMaterialGapInput,
  type DeliveryMetrics,
  type DeliveryOpenQuestion,
  type DeliveryOpenQuestionInput,
  type DeliveryPlanPiece,
  type DeliveryReport,
  type DeliveryRunInput,
  type DeliveryRunRecord,
  type DeliveryValidationResult,
  type PieceValidation,
  type WriteDeliveryResult,
} from './types.js';

const REQUIRED_FILES: Record<string, string[]> = {
  '01-test-plan': ['01-test-plan/test-plan.yaml', '01-test-plan/summary.md'],
  '02-cases': ['02-cases/cases.yaml', '02-cases/coverage-map.json'],
  '03-run-results': ['03-run-results/run-results.json'],
  '04-evidence-pack': ['04-evidence-pack/evidence.zip', '04-evidence-pack/scan.json'],
  '05-delivery-report': [
    '05-delivery-report/delivery-report.json',
    '05-delivery-report/delivery-report.md',
  ],
  metrics: ['metrics.json'],
  'delivery-manifest': ['delivery-manifest.json'],
};

interface PlanInfo {
  planId: string;
  objective: string;
  testPointIds: string[];
}

interface PreparedDelivery {
  generatedAt: string;
  language: string;
  planPiece: DeliveryPlanPiece;
  planTestPointIds: string[];
  cases: DeliveryCasePiece[];
  records: DeliveryRunRecord[];
  coverage: DeliveryCoverageSummary;
  defects: DeliveryDefectCandidate[];
  openQuestions: DeliveryOpenQuestion[];
  warnings: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function stringArray(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
}

function uniqueStrings(values: readonly string[]): string[] {
  return [...new Set(values)];
}

function atomicWrite(file: string, content: string): void {
  ensureDir(path.dirname(file));
  const temporary = `${file}.tmp-${process.pid}-${shortHash8(`${file}:${Date.now()}`)}`;
  try {
    fs.writeFileSync(temporary, content, 'utf8');
    fs.renameSync(temporary, file);
  } catch (error) {
    fs.rmSync(temporary, { force: true });
    throw error;
  }
}

function normalizeGeneratedAt(value: Date | string | undefined): string {
  if (value instanceof Date) {
    return nowIso(value);
  }
  if (typeof value === 'string') {
    const timestamp = Date.parse(value);
    if (!Number.isNaN(timestamp)) {
      return new Date(timestamp).toISOString();
    }
  }
  return nowIso();
}

function isSensitiveDeliveryKey(rawKey: string): boolean {
  const normalized = normalizeKeyName(rawKey);
  return normalized !== 'code' && isSensitiveKey(rawKey);
}

/**
 * 交付包脱敏：字符串统一做文本脱敏，敏感键的字符串值按掩码处理；
 * 布尔、数值与容器保持原类型，避免破坏契约结构字段（例如 gating 开关）。
 */
function redactDeliveryValue<T>(value: T): T {
  if (typeof value === 'string') {
    return redactDeep(value) as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactDeliveryValue(item)) as T;
  }
  if (isRecord(value)) {
    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      if (isSensitiveDeliveryKey(key)) {
        if (typeof item === 'boolean' || item === null) {
          result[key] = item;
        } else if (typeof item === 'string') {
          result[key] = redactDeep({ [key]: item })[key];
        } else {
          result[key] = '***';
        }
      } else {
        result[key] = redactDeliveryValue(item);
      }
    }
    return result as T;
  }
  return value;
}

function isMaterialGapCode(code: unknown): boolean {
  return typeof code === 'string' && (MATERIAL_GAP_CODES as readonly string[]).includes(code);
}

function inspectPlan(plan: unknown): PlanInfo {
  if (!isRecord(plan)) {
    throw blockedError('交付缺少测试计划（01-test-plan）', '固定五件套缺一不可');
  }
  if (plan.schema !== 'aitest/test-plan@1') {
    throw configError(
      '测试计划 schema 必须为 aitest/test-plan@1',
      `实际：${String(plan.schema ?? '缺失')}`,
    );
  }
  const result = validateWithSchema('test-plan', plan);
  if (!result.valid) {
    throw configError('测试计划不符合 aitest/test-plan@1', formatValidationErrors(result.errors));
  }
  const planId = asString(plan.plan_id);
  const objective = asString(plan.objective);
  if (!planId || !objective) {
    throw configError('测试计划缺少 plan_id 或 objective');
  }
  const testPoints = Array.isArray(plan.test_points) ? plan.test_points : [];
  const testPointIds = testPoints
    .map((item) => (isRecord(item) ? asString(item.test_point_id) : undefined))
    .filter((item): item is string => item !== undefined);
  return { planId, objective, testPointIds: uniqueStrings(testPointIds) };
}

function normalizeExpectedItems(rawItems: unknown[]): DeliveryCaseExpectedItem[] {
  return rawItems.map((raw, index) => {
    if (!isRecord(raw)) {
      return { id: `ei-${index + 1}` };
    }
    const item: DeliveryCaseExpectedItem = {
      id: asString(raw.id) ?? asString(raw.expected_item_id) ?? `ei-${index + 1}`,
    };
    const description = asString(raw.description);
    if (description) {
      item.description = description;
    }
    const criterion = asString(raw.criterion);
    if (criterion) {
      item.criterion = criterion;
    }
    if (isRecord(raw.source)) {
      item.source = raw.source;
    }
    if (Array.isArray(raw.evidence_type)) {
      item.evidence_type = stringArray(raw.evidence_type);
    }
    return item;
  });
}

function normalizeCases(input: DeliveryCaseInput[]): DeliveryCasePiece[] {
  if (!Array.isArray(input) || input.length === 0) {
    throw blockedError('交付缺少用例集（02-cases）', '固定五件套缺一不可');
  }
  const seen = new Set<string>();
  const cases: DeliveryCasePiece[] = [];
  input.forEach((rawCase, index) => {
    if (!isRecord(rawCase)) {
      throw configError(`用例 #${index + 1} 不是对象`);
    }
    const rawDoc = isRecord(rawCase.raw) ? rawCase.raw : {};
    const caseId = asString(rawCase.case_id) ?? asString(rawDoc.id);
    if (!caseId) {
      throw configError(`用例 #${index + 1} 缺少 case_id`);
    }
    if (seen.has(caseId)) {
      throw configError(`用例 ID 重复：${caseId}`);
    }
    seen.add(caseId);
    if (rawCase.confirmed !== true) {
      throw blockedError(
        `用例未确认或缺少 confirmed: true，不能进入交付：${caseId}`,
        '确认用例后再生成五件套',
      );
    }
    const title = asString(rawCase.title) ?? asString(rawDoc.title) ?? caseId;
    const testPointIds = uniqueStrings(
      stringArray(
        rawCase.test_point_ids ??
          (Array.isArray(rawDoc.test_point_ids) ? rawDoc.test_point_ids : []),
      ),
    );
    const expectedRaw = rawCase.expected_items ??
      (Array.isArray(rawDoc.expected_items) ? rawDoc.expected_items : []);
    const expectedItems = normalizeExpectedItems(expectedRaw);
    const source = isRecord(rawCase.source)
      ? rawCase.source
      : isRecord(rawDoc.source)
        ? rawDoc.source
        : undefined;
    const steps = rawCase.steps ??
      (Array.isArray(rawDoc.steps) ? rawDoc.steps : undefined);
    const caseFile =
      asString(rawCase.case_file) ?? asString(rawDoc.case_file);
    const readOnly =
      typeof rawCase.read_only === 'boolean'
        ? rawCase.read_only
        : typeof rawDoc.read_only === 'boolean'
          ? rawDoc.read_only
          : undefined;
    const write =
      typeof rawCase.write === 'boolean'
        ? rawCase.write
        : typeof rawDoc.write === 'boolean'
          ? rawDoc.write
          : undefined;
    const raw: Record<string, unknown> = rawCase.raw ?? {
      id: caseId,
      title,
      ...(source ? { source } : {}),
      ...(testPointIds.length > 0 ? { test_point_ids: testPointIds } : {}),
      ...(steps ? { steps } : {}),
    };
    cases.push({
      case_id: caseId,
      title,
      ...(caseFile ? { case_file: caseFile } : {}),
      confirmed: true,
      test_point_ids: testPointIds,
      expected_items: expectedItems,
      ...(source ? { source } : {}),
      ...(readOnly !== undefined ? { read_only: readOnly } : {}),
      ...(write !== undefined ? { write } : {}),
      raw,
    });
  });
  return cases;
}

function collectRecordEvidenceRefs(verdict: Verdict, run: RunResult): string[] {
  const refs = new Set<string>();
  for (const item of verdict.expected_items ?? []) {
    for (const ref of item.evidence_refs ?? []) {
      if (typeof ref === 'string' && ref.length > 0) {
        refs.add(ref);
      }
    }
  }
  for (const step of run.steps ?? []) {
    for (const ref of step.evidence ?? []) {
      if (typeof ref.path === 'string' && ref.path.length > 0) {
        refs.add(ref.path);
      }
    }
  }
  if (typeof run.network_file === 'string' && run.network_file.length > 0) {
    refs.add(run.network_file);
  }
  if (typeof run.evidence_dir === 'string' && run.evidence_dir.length > 0) {
    refs.add(`${run.evidence_dir}/result.json`);
  }
  return [...refs];
}

function normalizeRuns(
  taskId: string,
  input: DeliveryRunInput[],
  cases: DeliveryCasePiece[],
): DeliveryRunRecord[] {
  if (!Array.isArray(input) || input.length === 0) {
    throw blockedError('交付缺少运行结果与判定（03-run-results）', '固定五件套缺一不可');
  }
  const caseMap = new Map(cases.map((item) => [item.case_id, item] as const));
  const seen = new Set<string>();
  const records: DeliveryRunRecord[] = [];
  for (const rawRun of input) {
    if (!isRecord(rawRun)) {
      throw configError('运行结果记录不是对象');
    }
    const caseId = asString(rawRun.case_id);
    if (!caseId) {
      throw configError('运行结果缺少 case_id');
    }
    const casePiece = caseMap.get(caseId);
    if (!casePiece) {
      throw configError(`运行结果引用了未知用例：${caseId}`);
    }
    if (seen.has(caseId)) {
      throw configError(`用例运行结果重复：${caseId}`);
    }
    seen.add(caseId);
    const verdictRaw = rawRun.verdict;
    if (!isRecord(verdictRaw)) {
      throw configError(`用例 ${caseId} 缺少判定结果`);
    }
    const verdictValidation = validateWithSchema('verdict', verdictRaw);
    if (!verdictValidation.valid) {
      throw configError(
        `用例 ${caseId} 的判定结果不符合 aitest/verdict@1`,
        formatValidationErrors(verdictValidation.errors),
      );
    }
    if (verdictRaw.case_id !== caseId) {
      throw configError(`判定结果 case_id 不一致：${caseId}`);
    }
    const runRaw = rawRun.run;
    if (!isRecord(runRaw)) {
      throw configError(`用例 ${caseId} 缺少 RunResult`);
    }
    const runId = asString(runRaw.run_id) ?? asString(rawRun.run_id);
    if (!runId) {
      throw configError(`用例 ${caseId} 的 RunResult 缺少 run_id`);
    }
    const runStatus = asString(runRaw.status);
    if (runStatus !== 'passed' && runStatus !== 'failed' && runStatus !== 'blocked') {
      throw configError(`用例 ${caseId} 的 RunResult.status 不合法：${String(runRaw.status)}`);
    }
    if (!Array.isArray(runRaw.steps)) {
      throw configError(`用例 ${caseId} 的 RunResult 缺少 steps 数组`);
    }
    if (!isRecord(runRaw.summary)) {
      throw configError(`用例 ${caseId} 的 RunResult 缺少 summary`);
    }
    if (verdictRaw.run_id !== runId) {
      throw configError(`判定结果 run_id 不一致：${caseId}`);
    }
    if (verdictRaw.task_id !== taskId) {
      throw configError(`判定结果 task_id 不一致：${caseId}`);
    }
    const verdict = verdictRaw as unknown as Verdict;
    const run = runRaw as unknown as RunResult;
    const runDir = asString(rawRun.run_dir);
    records.push({
      case_id: caseId,
      case_title: casePiece.title,
      run_id: runId,
      run_status: runStatus,
      verdict_status: verdict.status,
      reason_code: verdict.reason_code,
      decision: verdict.decided_by,
      ...(verdict.attribution
        ? { attribution_category: verdict.attribution.category }
        : {}),
      evidence_refs: collectRecordEvidenceRefs(verdict, run),
      run,
      verdict,
      ...(runDir ? { run_dir: runDir } : {}),
    });
  }
  const missing = cases
    .filter((item) => !seen.has(item.case_id))
    .map((item) => item.case_id);
  if (missing.length > 0) {
    throw blockedError(
      `运行结果未覆盖用例：${missing.join(', ')}`,
      '每个用例都必须有 RunResult 与 Verdict',
    );
  }
  return records;
}

function computeCoverage(
  planTestPointIds: string[],
  cases: DeliveryCasePiece[],
  records: DeliveryRunRecord[],
): DeliveryCoverageSummary {
  const totalPoints = uniqueStrings(planTestPointIds);
  const coveredPoints = new Set(cases.flatMap((item) => item.test_point_ids));
  const covered = totalPoints.filter((id) => coveredPoints.has(id)).length;
  const expectedItems = cases.flatMap((item) => item.expected_items);
  const expectedTotal = expectedItems.length;
  const withSource = expectedItems.filter(
    (item) =>
      isRecord(item.source) &&
      typeof item.source.kind === 'string' &&
      item.source.kind.length > 0 &&
      typeof item.source.ref === 'string' &&
      item.source.ref.length > 0,
  ).length;
  const verdictCounts = { pass: 0, fail: 0, blocked: 0, unverified: 0 };
  let verified = 0;
  let failed = 0;
  let unverified = 0;
  let completenessSum = 0;
  for (const record of records) {
    verdictCounts[record.verdict.status] += 1;
    verified += record.verdict.summary?.verified ?? 0;
    failed += record.verdict.summary?.failed ?? 0;
    unverified += record.verdict.summary?.unverified ?? 0;
    const completeness = record.verdict.evidence_gate?.completeness;
    completenessSum +=
      typeof completeness === 'number' && Number.isFinite(completeness) ? completeness : 0;
  }
  return {
    test_points_total: totalPoints.length,
    test_points_covered: covered,
    coverage_ratio: totalPoints.length === 0 ? 1 : covered / totalPoints.length,
    cases_total: cases.length,
    expected_items_total: expectedTotal,
    expected_items_with_source: withSource,
    expected_source_coverage: expectedTotal === 0 ? 1 : withSource / expectedTotal,
    expected_items_verified: verified,
    expected_items_failed: failed,
    expected_items_unverified: unverified,
    verdict_counts: verdictCounts,
    evidence_completeness: records.length === 0 ? null : completenessSum / records.length,
  };
}

function buildDefectCandidates(
  taskId: string,
  records: DeliveryRunRecord[],
  cases: DeliveryCasePiece[],
  baseUrl: string | undefined,
): DeliveryDefectCandidate[] {
  const caseMap = new Map(cases.map((item) => [item.case_id, item] as const));
  const defects: DeliveryDefectCandidate[] = [];
  for (const record of records) {
    const isCandidate =
      record.verdict.status === 'fail' ||
      (record.verdict.status === 'blocked' &&
        record.verdict.attribution?.category === 'product_defect');
    if (!isCandidate) {
      continue;
    }
    const casePiece = caseMap.get(record.case_id);
    const attribution = record.verdict.attribution;
    defects.push({
      defect_id: `def-${shortHash8(`${taskId}:${record.case_id}:${record.verdict.verdict_id}`)}`,
      case_id: record.case_id,
      title: casePiece?.title ?? record.case_id,
      verdict_status: record.verdict.status === 'blocked' ? 'blocked' : 'fail',
      reason_code: record.verdict.reason_code,
      ...(attribution?.hypothesis ? { hypothesis: attribution.hypothesis } : {}),
      ...(attribution?.category ? { attribution_category: attribution.category } : {}),
      ...(attribution?.confidence
        ? { attribution_confidence: attribution.confidence }
        : {}),
      repro_steps: buildReproSteps(
        record.case_id,
        { raw: casePiece?.raw ?? {} },
        baseUrl,
      ),
      evidence_refs: record.evidence_refs,
      expected_items_failed: record.verdict.expected_items
        .filter((item) => item.status === 'failed')
        .map((item) => item.expected_item_id),
    });
  }
  return defects;
}

function buildOpenQuestions(
  input: DeliveryInput,
  planRaw: Record<string, unknown>,
  records: DeliveryRunRecord[],
): DeliveryOpenQuestion[] {
  const questions: DeliveryOpenQuestion[] = [];
  const seen = new Set<string>();
  const push = (
    kind: string,
    question: string,
    options: { source?: string; blocking?: boolean } = {},
  ): void => {
    const trimmed = question.trim();
    if (trimmed.length === 0) {
      return;
    }
    const key = kind === 'material_truncated' ? `material_truncated|${trimmed}` : `${kind}|${trimmed}`;
    if (seen.has(key)) {
      return;
    }
    seen.add(key);
    questions.push({
      id: `oq-${shortHash8(key)}`,
      kind,
      question: trimmed,
      ...(options.source ? { source: options.source } : {}),
      blocking: options.blocking === true,
    });
  };

  for (const item of input.open_questions ?? []) {
    if (typeof item === 'string') {
      push('other', item);
    } else if (isRecord(item)) {
      const typed = item as unknown as DeliveryOpenQuestionInput;
      if (asString(typed.question)) {
        push(asString(typed.kind) ?? 'other', typed.question, {
          source: asString(typed.source),
          blocking: typed.blocking === true,
        });
      }
    }
  }
  const planQuestions = Array.isArray(planRaw.questions) ? planRaw.questions : [];
  for (const item of planQuestions) {
    if (typeof item === 'string') {
      push('plan_question', item, { source: 'plan' });
    } else if (isRecord(item)) {
      const question = asString(item.question) ?? asString(item.text);
      if (question) {
        push('plan_question', question, {
          source: 'plan',
          blocking: item.blocking === true,
        });
      }
    }
  }
  for (const gap of input.material_gaps ?? []) {
    const typed = gap as DeliveryMaterialGapInput;
    const code = asString(typed.code) ?? 'material_truncated';
    push(
      isMaterialGapCode(code) ? 'material_truncated' : 'material_gap',
      typed.message,
      { source: typed.needed_from ?? 'input', blocking: false },
    );
  }
  for (const record of records) {
    for (const warning of record.verdict.warnings ?? []) {
      const parsed = parseMaterialGapWarning(warning);
      if (parsed) {
        push('material_truncated', parsed.message, {
          source: `verdict:${record.case_id}`,
          blocking: false,
        });
      } else {
        push('verdict_warning', warning, {
          source: `verdict:${record.case_id}`,
          blocking: false,
        });
      }
    }
    if (record.verdict.status === 'blocked' || record.verdict.status === 'unverified') {
      if (
        record.verdict.status === 'blocked' &&
        record.verdict.attribution?.category === 'product_defect'
      ) {
        continue;
      }
      push(
        'manual_review',
        `用例 ${record.case_id} 判定为 ${record.verdict.status}（${record.verdict.reason_code}），需人工确认`,
        {
          source: `verdict:${record.case_id}`,
          blocking: record.verdict.status === 'blocked',
        },
      );
    }
  }
  return questions;
}

function collectWarnings(
  input: DeliveryInput,
  records: DeliveryRunRecord[],
): string[] {
  const warnings: string[] = [];
  const seen = new Set<string>();
  const add = (value: unknown): void => {
    if (typeof value !== 'string' || value.trim().length === 0) {
      return;
    }
    const trimmed = value.trim();
    const parsed = parseMaterialGapWarning(trimmed);
    const key = parsed ? `material|${parsed.message}` : `raw|${trimmed}`;
    if (seen.has(key)) {
      return;
    }
    seen.add(key);
    warnings.push(trimmed);
  };
  for (const warning of input.warnings ?? []) {
    add(warning);
  }
  for (const warning of input.evidence?.warnings ?? []) {
    add(warning);
  }
  for (const record of records) {
    for (const warning of record.verdict.warnings ?? []) {
      add(warning);
    }
  }
  for (const gap of input.material_gaps ?? []) {
    const code = asString(gap.code) ?? 'material_truncated';
    if (isMaterialGapCode(code)) {
      const gapId = asString(gap.gap_id) ?? `gap-${shortHash8(gap.message)}`;
      add(`${code}:${gapId}:${gap.message}`);
    }
  }
  return warnings;
}

function buildPlanSummary(planRaw: Record<string, unknown>, info: PlanInfo): string {
  const lines: string[] = [
    '# 测试计划摘要',
    '',
    `- 计划 ID：${info.planId}`,
    `- 目标：${info.objective}`,
    `- 测试点数量：${info.testPointIds.length}`,
  ];
  const testPoints = Array.isArray(planRaw.test_points) ? planRaw.test_points : [];
  if (testPoints.length > 0) {
    lines.push('', '## 测试点', '');
    for (const item of testPoints) {
      if (!isRecord(item)) {
        continue;
      }
      const id = asString(item.test_point_id) ?? '';
      const title = asString(item.title);
      lines.push(`- ${id}${title ? `：${title}` : ''}`);
    }
  }
  lines.push('');
  return lines.join('\n');
}

function prepareDeliveryInput(input: DeliveryInput): PreparedDelivery {
  if (!isRecord(input)) {
    throw usageError('交付输入必须是对象');
  }
  const taskId = asString(input.task_id);
  if (!taskId) {
    throw usageError('交付需要 task_id');
  }
  const generatedAt = normalizeGeneratedAt(input.generated_at);
  const language = asString(input.language) ?? 'zh-CN';
  const planRaw = input.plan;
  const planInfo = inspectPlan(planRaw);
  const planRecord = planRaw as Record<string, unknown>;
  const planPiece: DeliveryPlanPiece = {
    plan_id: planInfo.planId,
    objective: planInfo.objective,
    summary: asString(input.plan_summary) ?? buildPlanSummary(planRecord, planInfo),
    raw: planRecord,
  };
  const cases = normalizeCases(input.cases);
  const records = normalizeRuns(taskId, input.runs, cases);
  const coverage = computeCoverage(planInfo.testPointIds, cases, records);
  const defects = buildDefectCandidates(taskId, records, cases, input.base_url);
  const openQuestions = buildOpenQuestions(input, planRecord, records);
  const warnings = collectWarnings(input, records);
  return {
    generatedAt,
    language,
    planPiece,
    planTestPointIds: planInfo.testPointIds,
    cases,
    records,
    coverage,
    defects,
    openQuestions,
    warnings,
  };
}

function totalDurationMs(records: DeliveryRunRecord[]): number | null {
  let total = 0;
  let measured = 0;
  for (const record of records) {
    const started = Date.parse(record.run.started_at ?? '');
    const finished = Date.parse(record.run.finished_at ?? '');
    if (!Number.isNaN(started) && !Number.isNaN(finished) && finished >= started) {
      total += finished - started;
      measured += 1;
    }
  }
  return measured > 0 ? total : null;
}

function buildReport(
  prepared: PreparedDelivery,
  taskId: string,
  input: DeliveryInput,
  evidencePiece: DeliveryEvidencePiece,
  warnings: string[],
): DeliveryReport {
  const verdictCounts = prepared.coverage.verdict_counts;
  let overall: DeliveryReport['overall_status'] = 'empty';
  if (prepared.records.length > 0) {
    if (verdictCounts.fail > 0) {
      overall = 'fail';
    } else if (verdictCounts.blocked > 0) {
      overall = 'blocked';
    } else if (verdictCounts.unverified > 0) {
      overall = 'unverified';
    } else {
      overall = 'pass';
    }
  }
  return {
    task_id: taskId,
    generated_at: prepared.generatedAt,
    language: prepared.language,
    overall_status: overall,
    plan: {
      plan_id: prepared.planPiece.plan_id,
      objective: prepared.planPiece.objective,
      test_point_ids: prepared.planTestPointIds,
    },
    summary: {
      total_cases: prepared.cases.length,
      verdict_counts: verdictCounts,
      total_defect_candidates: prepared.defects.length,
      total_open_questions: prepared.openQuestions.length,
      total_warnings: warnings.length,
    },
    coverage: prepared.coverage,
    defect_candidates: prepared.defects,
    open_questions: prepared.openQuestions,
    warnings,
    evidence_pack: {
      zip: evidencePiece.zip_path,
      ...(evidencePiece.zip_sha256 ? { sha256: evidencePiece.zip_sha256 } : {}),
      files: evidencePiece.files,
      scans: evidencePiece.scans,
    },
    case_results: prepared.records.map((record) => ({
      case_id: record.case_id,
      title: record.case_title ?? record.case_id,
      verdict_status: record.verdict_status,
      reason_code: record.reason_code,
      run_id: record.run_id,
      ...(record.attribution_category
        ? { attribution_category: record.attribution_category }
        : {}),
    })),
    ...(input.target_commit ? { target_commit: input.target_commit } : {}),
  };
}

function buildMetrics(
  prepared: PreparedDelivery,
  taskId: string,
  evidencePiece: DeliveryEvidencePiece,
  warnings: string[],
): DeliveryMetrics {
  const totalHits = evidencePiece.scans.reduce((sum, scan) => sum + scan.hits, 0);
  return {
    task_id: taskId,
    generated_at: prepared.generatedAt,
    tool_version: TOOL_VERSION,
    counts: {
      cases: prepared.cases.length,
      verdicts: prepared.coverage.verdict_counts,
      defect_candidates: prepared.defects.length,
      open_questions: prepared.openQuestions.length,
      warnings: warnings.length,
    },
    coverage: prepared.coverage,
    evidence: {
      files: evidencePiece.files,
      ...(evidencePiece.zip_sha256 ? { zip_sha256: evidencePiece.zip_sha256 } : {}),
      scans: evidencePiece.scans.length,
      hits: totalHits,
    },
    duration_ms: totalDurationMs(prepared.records),
  };
}

function assembleBundle(
  input: DeliveryInput,
  prepared: PreparedDelivery,
  evidencePiece: DeliveryEvidencePiece,
): DeliveryBundle {
  const taskId = asString(input.task_id) as string;
  const warnings = uniqueStrings([
    ...prepared.warnings,
    ...evidencePiece.warnings.filter((item) => item.trim().length > 0),
  ]);
  const report = buildReport(prepared, taskId, input, evidencePiece, warnings);
  const metrics = buildMetrics(prepared, taskId, evidencePiece, warnings);
  return redactDeliveryValue<DeliveryBundle>({
    bundle_version: 'v1',
    task_id: taskId,
    generated_at: prepared.generatedAt,
    language: prepared.language,
    test_plan: prepared.planPiece,
    cases: prepared.cases,
    coverage: prepared.coverage,
    run_results: prepared.records,
    evidence_pack: evidencePiece,
    delivery_report: report,
    metrics,
    warnings,
  });
}

function resolveDeliveryDir(input: DeliveryInput): string {
  const explicit = asString(input.delivery_dir);
  if (explicit) {
    return path.resolve(explicit);
  }
  const taskDir = asString(input.task_dir);
  if (taskDir) {
    return path.join(path.resolve(taskDir), 'delivery');
  }
  throw usageError('交付需要 delivery_dir 或 task_dir');
}

function buildCoverageMap(
  bundle: DeliveryBundle,
  planTestPointIds: string[],
): Record<string, unknown> {
  const map = new Map<string, string[]>();
  for (const id of planTestPointIds) {
    map.set(id, []);
  }
  for (const casePiece of bundle.cases) {
    for (const pointId of casePiece.test_point_ids) {
      const list = map.get(pointId);
      if (list && !list.includes(casePiece.case_id)) {
        list.push(casePiece.case_id);
      }
    }
  }
  return {
    task_id: bundle.task_id,
    generated_at: bundle.generated_at,
    test_points: planTestPointIds.map((testPointId) => ({
      test_point_id: testPointId,
      case_ids: map.get(testPointId) ?? [],
    })),
    uncovered_test_point_ids: planTestPointIds.filter(
      (testPointId) => (map.get(testPointId) ?? []).length === 0,
    ),
  };
}

function buildManifest(
  deliveryDir: string,
  bundle: DeliveryBundle,
  files: string[],
): Record<string, unknown> {
  const hashes: Record<string, string> = {};
  for (const relative of [...new Set(files)].sort()) {
    const absolute = path.join(deliveryDir, relative);
    if (exists(absolute)) {
      hashes[relative] = sha256File(absolute);
    }
  }
  return {
    task_id: bundle.task_id,
    generated_at: bundle.generated_at,
    pieces: [...DELIVERY_PIECES, 'metrics'].map((id) => ({
      id,
      required_files: REQUIRED_FILES[id] ?? [],
    })),
    metrics_file: 'metrics.json',
    hashes,
  };
}

function parseYamlRecord(file: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = YAML.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    throw configError(`YAML 解析失败：${file}`, errorMessage(error));
  }
  if (!isRecord(parsed)) {
    throw configError(`YAML 根节点不是对象：${file}`);
  }
  return parsed;
}

function parseJsonRecord(file: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
  } catch (error) {
    throw configError(`JSON 解析失败：${file}`, errorMessage(error));
  }
  if (!isRecord(parsed)) {
    throw configError(`JSON 根节点不是对象：${file}`);
  }
  return parsed;
}

/** 生成固定五件套、指标与交付清单，并做结构校验；任一必需项缺失则拒绝交付。 */
export function writeDelivery(input: DeliveryInput): WriteDeliveryResult {
  const prepared = prepareDeliveryInput(input);
  const deliveryDir = resolveDeliveryDir(input);
  ensureDir(deliveryDir);
  const evidence = prepareEvidencePack({
    deliveryDir,
    ...(input.evidence ?? {}),
  });
  const bundle = assembleBundle(input, prepared, evidence.piece);
  const files: string[] = [];
  const writeFile = (relative: string, content: string): void => {
    atomicWrite(path.join(deliveryDir, relative), content);
    files.push(relative);
  };
  writeFile(
    '01-test-plan/test-plan.yaml',
    YAML.stringify(bundle.test_plan.raw, { lineWidth: 0 }),
  );
  writeFile(
    '01-test-plan/summary.md',
    bundle.test_plan.summary.endsWith('\n')
      ? bundle.test_plan.summary
      : `${bundle.test_plan.summary}\n`,
  );
  writeFile(
    '02-cases/cases.yaml',
    YAML.stringify(
      {
        task_id: bundle.task_id,
        generated_at: bundle.generated_at,
        cases: bundle.cases.map((item) => ({
          case_id: item.case_id,
          title: item.title,
          ...(item.case_file ? { case_file: item.case_file } : {}),
          confirmed: item.confirmed,
          test_point_ids: item.test_point_ids,
          expected_items: item.expected_items,
          ...(item.source ? { source: item.source } : {}),
          ...(item.read_only !== undefined ? { read_only: item.read_only } : {}),
          ...(item.write !== undefined ? { write: item.write } : {}),
          case: item.raw,
        })),
      },
      { lineWidth: 0 },
    ),
  );
  writeFile(
    '02-cases/coverage-map.json',
    `${JSON.stringify(buildCoverageMap(bundle, prepared.planTestPointIds), null, 2)}\n`,
  );
  writeFile(
    '03-run-results/run-results.json',
    `${JSON.stringify(
      {
        task_id: bundle.task_id,
        generated_at: bundle.generated_at,
        results: bundle.run_results,
      },
      null,
      2,
    )}\n`,
  );
  writeFile(
    '04-evidence-pack/scan.json',
    `${JSON.stringify(
      {
        task_id: bundle.task_id,
        generated_at: bundle.generated_at,
        scans: evidence.piece.scans,
        hits: evidence.hits,
        packed: {
          zip_path: evidence.piece.zip_path,
          zip_sha256: evidence.piece.zip_sha256,
          zip_size: evidence.piece.zip_size,
          files: evidence.piece.files,
          manifest: evidence.piece.manifest,
          index: evidence.piece.index,
          warnings: evidence.piece.warnings,
        },
      },
      null,
      2,
    )}\n`,
  );
  files.push('04-evidence-pack/evidence.zip');
  writeFile(
    '05-delivery-report/delivery-report.json',
    `${JSON.stringify(bundle.delivery_report, null, 2)}\n`,
  );
  writeFile('05-delivery-report/delivery-report.md', renderDeliveryReportMarkdown(bundle));
  writeFile('metrics.json', `${JSON.stringify(bundle.metrics, null, 2)}\n`);
  writeFile(
    'delivery-manifest.json',
    `${JSON.stringify(buildManifest(deliveryDir, bundle, files), null, 2)}\n`,
  );
  const validation = validateDelivery(deliveryDir);
  if (!validation.valid) {
    throw blockedError('交付包结构校验未通过', validation.errors.join('；'));
  }
  return {
    delivery_dir: deliveryDir,
    bundle,
    validation,
    files: [...new Set(files)].sort(),
  };
}

/** 校验已落盘交付目录的五件套、指标与清单完整性。 */
export function validateDelivery(deliveryDirInput: string): DeliveryValidationResult {
  const deliveryDir = path.resolve(deliveryDirInput);
  const errorsById = new Map<string, string[]>();
  const presentById = new Map<string, boolean>();
  const allErrors: string[] = [];
  const addError = (id: string, message: string): void => {
    const list = errorsById.get(id) ?? [];
    list.push(message);
    errorsById.set(id, list);
    allErrors.push(`${id}: ${message}`);
  };
  const checkRequired = (id: string, required: string[]): boolean => {
    let allPresent = true;
    for (const relative of required) {
      if (!exists(path.join(deliveryDir, relative))) {
        allPresent = false;
        addError(id, `缺少 ${relative}`);
      }
    }
    presentById.set(id, allPresent);
    return allPresent;
  };
  if (!isDirectory(deliveryDir)) {
    return {
      valid: false,
      delivery_dir: deliveryDir,
      pieces: Object.entries(REQUIRED_FILES).map(([id]) => ({
        id,
        present: false,
        errors: ['交付目录不存在'],
      })),
      errors: ['交付目录不存在'],
    };
  }
  for (const id of [...DELIVERY_PIECES, 'metrics', 'delivery-manifest']) {
    checkRequired(id, REQUIRED_FILES[id] ?? []);
  }

  let caseIds: string[] | null = null;
  let casesTaskId: string | undefined;
  if (exists(path.join(deliveryDir, '01-test-plan/test-plan.yaml'))) {
    try {
      inspectPlan(parseYamlRecord(path.join(deliveryDir, '01-test-plan/test-plan.yaml')));
      const summaryPath = path.join(deliveryDir, '01-test-plan/summary.md');
      if (exists(summaryPath) && fs.readFileSync(summaryPath, 'utf8').trim().length === 0) {
        addError('01-test-plan', 'summary.md 内容为空');
      }
    } catch (error) {
      addError('01-test-plan', errorMessage(error));
    }
  }
  if (exists(path.join(deliveryDir, '02-cases/cases.yaml'))) {
    try {
      const doc = parseYamlRecord(path.join(deliveryDir, '02-cases/cases.yaml'));
      casesTaskId = asString(doc.task_id);
      if (!casesTaskId) {
        addError('02-cases', 'cases.yaml 缺少 task_id');
      }
      const rawCases = Array.isArray(doc.cases) ? doc.cases : [];
      if (rawCases.length === 0) {
        addError('02-cases', 'cases 不能为空');
      }
      const seen = new Set<string>();
      const ids: string[] = [];
      for (const item of rawCases) {
        if (!isRecord(item)) {
          addError('02-cases', '用例条目不是对象');
          continue;
        }
        const caseId = asString(item.case_id);
        if (!caseId) {
          addError('02-cases', '用例条目缺少 case_id');
          continue;
        }
        if (seen.has(caseId)) {
          addError('02-cases', `用例 ID 重复：${caseId}`);
        }
        seen.add(caseId);
        ids.push(caseId);
        if (item.confirmed !== true) {
          addError('02-cases', `用例未确认：${caseId}`);
        }
      }
      caseIds = ids;
      const coveragePath = path.join(deliveryDir, '02-cases/coverage-map.json');
      if (exists(coveragePath)) {
        const map = parseJsonRecord(coveragePath);
        if (!Array.isArray(map.test_points)) {
          addError('02-cases', 'coverage-map.json 缺少 test_points 数组');
        }
        if (!Array.isArray(map.uncovered_test_point_ids)) {
          addError('02-cases', 'coverage-map.json 缺少 uncovered_test_point_ids 数组');
        }
      }
    } catch (error) {
      addError('02-cases', errorMessage(error));
    }
  }
  if (exists(path.join(deliveryDir, '03-run-results/run-results.json'))) {
    try {
      const doc = parseJsonRecord(path.join(deliveryDir, '03-run-results/run-results.json'));
      const runTaskId = asString(doc.task_id);
      if (!runTaskId) {
        addError('03-run-results', 'run-results.json 缺少 task_id');
      } else if (casesTaskId && runTaskId !== casesTaskId) {
        addError('03-run-results', `task_id 与用例集不一致：${runTaskId}`);
      }
      const results = Array.isArray(doc.results) ? doc.results : [];
      if (results.length === 0) {
        addError('03-run-results', 'results 不能为空');
      }
      const resultCaseIds = new Set<string>();
      for (const item of results) {
        if (!isRecord(item)) {
          addError('03-run-results', '结果条目不是对象');
          continue;
        }
        const caseId = asString(item.case_id);
        if (!caseId) {
          addError('03-run-results', '结果条目缺少 case_id');
          continue;
        }
        if (resultCaseIds.has(caseId)) {
          addError('03-run-results', `运行结果重复：${caseId}`);
        }
        resultCaseIds.add(caseId);
        const verdict = item.verdict;
        if (!isRecord(verdict)) {
          addError('03-run-results', `用例 ${caseId} 缺少 verdict`);
        } else {
          const validation = validateWithSchema('verdict', verdict);
          if (!validation.valid) {
            addError(
              '03-run-results',
              `用例 ${caseId} 的 verdict 不符合 Schema：${formatValidationErrors(validation.errors)}`,
            );
          }
          if (verdict.case_id !== caseId) {
            addError('03-run-results', `用例 ${caseId} 的 verdict.case_id 不一致`);
          }
          if (runTaskId && verdict.task_id !== runTaskId) {
            addError('03-run-results', `用例 ${caseId} 的 verdict.task_id 不一致`);
          }
        }
        const run = item.run;
        const runId = isRecord(run) ? asString(run.run_id) : undefined;
        if (
          !isRecord(run) ||
          !runId ||
          !['passed', 'failed', 'blocked'].includes(asString(run.status) ?? '')
        ) {
          addError('03-run-results', `用例 ${caseId} 的 RunResult 不完整`);
        } else if (isRecord(verdict) && verdict.run_id !== runId) {
          addError('03-run-results', `用例 ${caseId} 的 verdict.run_id 与 RunResult 不一致`);
        }
      }
      if (caseIds) {
        for (const caseId of caseIds) {
          if (!resultCaseIds.has(caseId)) {
            addError('03-run-results', `缺少用例运行结果：${caseId}`);
          }
        }
        for (const caseId of resultCaseIds) {
          if (!caseIds.includes(caseId)) {
            addError('03-run-results', `运行结果引用了未知用例：${caseId}`);
          }
        }
      }
    } catch (error) {
      addError('03-run-results', errorMessage(error));
    }
  }
  if (exists(path.join(deliveryDir, '04-evidence-pack/evidence.zip'))) {
    const zipPath = path.join(deliveryDir, '04-evidence-pack/evidence.zip');
    let header = Buffer.alloc(0);
    const fd = fs.openSync(zipPath, 'r');
    try {
      const buffer = Buffer.alloc(2);
      const bytes = fs.readSync(fd, buffer, 0, 2, 0);
      header = buffer.subarray(0, bytes);
    } finally {
      fs.closeSync(fd);
    }
    if (header.length < 2 || header.toString('utf8') !== 'PK') {
      addError('04-evidence-pack', 'evidence.zip 不是有效的 ZIP 文件');
    }
    const scanPath = path.join(deliveryDir, '04-evidence-pack/scan.json');
    if (exists(scanPath)) {
      try {
        const scan = parseJsonRecord(scanPath);
        if (!Array.isArray(scan.hits) || scan.hits.length > 0) {
          addError('04-evidence-pack', '脱敏扫描存在命中');
        }
        if (!Array.isArray(scan.scans)) {
          addError('04-evidence-pack', 'scan.json 缺少 scans 数组');
        } else {
          for (const entry of scan.scans) {
            if (!isRecord(entry) || (typeof entry.hits === 'number' && entry.hits > 0)) {
              addError('04-evidence-pack', '扫描记录存在命中或字段不合法');
            }
          }
        }
        const packed = isRecord(scan.packed) ? scan.packed : {};
        const expectedSha = asString(packed.zip_sha256);
        if (expectedSha && expectedSha !== sha256File(zipPath)) {
          addError('04-evidence-pack', 'evidence.zip 哈希与 scan.json 不一致');
        }
      } catch (error) {
        addError('04-evidence-pack', errorMessage(error));
      }
    }
  }
  if (exists(path.join(deliveryDir, '05-delivery-report/delivery-report.json'))) {
    try {
      const report = parseJsonRecord(
        path.join(deliveryDir, '05-delivery-report/delivery-report.json'),
      );
      for (const field of ['task_id', 'generated_at']) {
        if (!asString(report[field])) {
          addError('05-delivery-report', `交付报告缺少 ${field}`);
        }
      }
      if (casesTaskId && asString(report.task_id) && report.task_id !== casesTaskId) {
        addError('05-delivery-report', '交付报告 task_id 与用例集不一致');
      }
      if (!isRecord(report.coverage)) {
        addError('05-delivery-report', '交付报告缺少 coverage');
      }
      for (const field of ['defect_candidates', 'open_questions', 'warnings']) {
        if (!Array.isArray(report[field])) {
          addError('05-delivery-report', `交付报告缺少 ${field} 数组`);
        }
      }
      const markdownPath = path.join(deliveryDir, '05-delivery-report/delivery-report.md');
      if (exists(markdownPath) && fs.readFileSync(markdownPath, 'utf8').trim().length === 0) {
        addError('05-delivery-report', 'delivery-report.md 内容为空');
      }
    } catch (error) {
      addError('05-delivery-report', errorMessage(error));
    }
  }
  if (exists(path.join(deliveryDir, 'metrics.json'))) {
    try {
      const metrics = parseJsonRecord(path.join(deliveryDir, 'metrics.json'));
      if (!asString(metrics.task_id) || !asString(metrics.generated_at)) {
        addError('metrics', 'metrics.json 缺少 task_id 或 generated_at');
      } else if (casesTaskId && metrics.task_id !== casesTaskId) {
        addError('metrics', 'metrics.json task_id 与用例集不一致');
      }
      if (!isRecord(metrics.counts) || !isRecord(metrics.coverage)) {
        addError('metrics', 'metrics.json 缺少 counts 或 coverage');
      }
    } catch (error) {
      addError('metrics', errorMessage(error));
    }
  }
  const manifestPath = path.join(deliveryDir, 'delivery-manifest.json');
  if (exists(manifestPath)) {
    try {
      const manifest = parseJsonRecord(manifestPath);
      if (isRecord(manifest.hashes)) {
        const requiredFiles = [...DELIVERY_PIECES, 'metrics'].flatMap(
          (id) => REQUIRED_FILES[id] ?? [],
        );
        for (const required of requiredFiles) {
          if (!Object.hasOwn(manifest.hashes, required)) {
            addError('delivery-manifest', `清单缺少必需文件：${required}`);
          }
        }
        for (const [relative, expected] of Object.entries(manifest.hashes)) {
          const absolute = path.join(deliveryDir, relative);
          if (!exists(absolute)) {
            addError('delivery-manifest', `清单文件不存在：${relative}`);
          } else if (typeof expected === 'string' && sha256File(absolute) !== expected) {
            addError('delivery-manifest', `文件哈希不一致：${relative}`);
          }
        }
      } else {
        addError('delivery-manifest', '清单缺少 hashes');
      }
    } catch (error) {
      addError('delivery-manifest', errorMessage(error));
    }
  }

  const pieceIds = [...DELIVERY_PIECES, 'metrics', 'delivery-manifest'];
  const pieces: PieceValidation[] = pieceIds.map((id) => ({
    id,
    present: presentById.get(id) ?? false,
    errors: errorsById.get(id) ?? [],
  }));
  return {
    valid: allErrors.length === 0,
    delivery_dir: deliveryDir,
    pieces,
    errors: allErrors,
  };
}

/** 从已落盘的交付目录还原只读交付包，供导出器复用。 */
export function loadDeliveryBundle(deliveryDirInput: string): DeliveryBundle {
  const deliveryDir = path.resolve(deliveryDirInput);
  const validation = validateDelivery(deliveryDir);
  if (!validation.valid) {
    throw blockedError('交付包结构校验未通过，无法加载', validation.errors.join('；'));
  }
  const planRaw = parseYamlRecord(path.join(deliveryDir, '01-test-plan/test-plan.yaml'));
  const summary = fs
    .readFileSync(path.join(deliveryDir, '01-test-plan/summary.md'), 'utf8')
    .trim();
  const casesDoc = parseYamlRecord(path.join(deliveryDir, '02-cases/cases.yaml'));
  const rawCases = Array.isArray(casesDoc.cases) ? casesDoc.cases : [];
  const cases: DeliveryCasePiece[] = rawCases.map((item) => {
    const record = isRecord(item) ? item : {};
    const raw = isRecord(record.case) ? record.case : {};
    const caseFile = asString(record.case_file);
    return {
      case_id: asString(record.case_id) ?? '',
      title: asString(record.title) ?? '',
      ...(caseFile ? { case_file: caseFile } : {}),
      confirmed: record.confirmed === true,
      test_point_ids: stringArray(record.test_point_ids),
      expected_items: normalizeExpectedItems(
        Array.isArray(record.expected_items) ? record.expected_items : [],
      ),
      ...(isRecord(record.source) ? { source: record.source } : {}),
      ...(typeof record.read_only === 'boolean' ? { read_only: record.read_only } : {}),
      ...(typeof record.write === 'boolean' ? { write: record.write } : {}),
      raw,
    };
  });
  const resultsDoc = parseJsonRecord(path.join(deliveryDir, '03-run-results/run-results.json'));
  const runResults = (Array.isArray(resultsDoc.results) ? resultsDoc.results : []) as DeliveryRunRecord[];
  const scanDoc = parseJsonRecord(path.join(deliveryDir, '04-evidence-pack/scan.json'));
  const packed = isRecord(scanDoc.packed) ? scanDoc.packed : {};
  const scans: DeliveryEvidenceScanInfo[] = (Array.isArray(scanDoc.scans) ? scanDoc.scans : [])
    .filter(isRecord)
    .map((item) => ({
      dir: asString(item.dir) ?? '',
      files_scanned: typeof item.files_scanned === 'number' ? item.files_scanned : 0,
      hits: typeof item.hits === 'number' ? item.hits : 0,
    }));
  const zipSha = asString(packed.zip_sha256);
  const evidencePack: DeliveryEvidencePiece = {
    packed: true,
    zip_path: asString(packed.zip_path) ?? '04-evidence-pack/evidence.zip',
    ...(zipSha ? { zip_sha256: zipSha } : {}),
    ...(typeof packed.zip_size === 'number' ? { zip_size: packed.zip_size } : {}),
    files: typeof packed.files === 'number' ? packed.files : 0,
    manifest: asString(packed.manifest) ?? 'MANIFEST.sha256',
    index: asString(packed.index) ?? 'index.md',
    scans,
    warnings: stringArray(packed.warnings),
  };
  const report = parseJsonRecord(
    path.join(deliveryDir, '05-delivery-report/delivery-report.json'),
  ) as unknown as DeliveryReport;
  const metrics = parseJsonRecord(path.join(deliveryDir, 'metrics.json')) as unknown as DeliveryMetrics;
  return {
    bundle_version: 'v1',
    task_id: report.task_id,
    generated_at: report.generated_at,
    language: report.language ?? 'zh-CN',
    test_plan: {
      plan_id: report.plan.plan_id,
      objective: report.plan.objective,
      summary,
      raw: planRaw,
    },
    cases,
    coverage: report.coverage,
    run_results: runResults,
    evidence_pack: evidencePack,
    delivery_report: report,
    metrics,
    warnings: stringArray(report.warnings),
  };
}
