import { shortHash8 } from '../contracts/loader.js';
import type { InputBundle, SystemModel, TestPlan } from '../contracts/types.js';

export const DEFAULT_HIGH_RISK_THRESHOLD = 12;
export const RISK_FORMULA = 'likelihood(1..5) * impact(1..5)';

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
}

/** 把 1..5 的风险维度规整为整数；非法值按 1 处理。 */
export function clampRiskDimension(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return 1;
  }
  return Math.min(5, Math.max(1, Math.round(value)));
}

/** 风险分 = likelihood × impact，取值范围 1..25。 */
export function riskScoreOf(likelihood: unknown, impact: unknown): number {
  return clampRiskDimension(likelihood) * clampRiskDimension(impact);
}

export interface RiskPoint {
  risk_id?: string;
  title: string;
  area?: string;
  likelihood: number;
  impact: number;
  score: number;
  rationale?: string;
  test_point_hint?: string;
  source_refs: string[];
}

/** 从系统模型的风险条目计算风险分，忽略无法识别的条目。 */
export function collectModelRisks(model: SystemModel | undefined): RiskPoint[] {
  if (!model || !Array.isArray(model.risks)) {
    return [];
  }
  const points: RiskPoint[] = [];
  model.risks.forEach((raw, index) => {
    if (!isRecord(raw)) {
      return;
    }
    const likelihood = clampRiskDimension(raw.likelihood);
    const impact = clampRiskDimension(raw.impact);
    const declared = typeof raw.score === 'number' && Number.isFinite(raw.score) ? raw.score : undefined;
    const score = Math.min(25, Math.max(1, declared ?? riskScoreOf(likelihood, impact)));
    const title = asString(raw.title) ?? asString(raw.risk_id) ?? `risk-${index + 1}`;
    points.push({
      ...(asString(raw.risk_id) ? { risk_id: asString(raw.risk_id) } : {}),
      title,
      ...(asString(raw.area) ? { area: asString(raw.area) } : {}),
      likelihood,
      impact,
      score,
      ...(asString(raw.rationale) ? { rationale: asString(raw.rationale) } : {}),
      ...(asString(raw.test_point_hint) ? { test_point_hint: asString(raw.test_point_hint) } : {}),
      source_refs: asStringArray(raw.source_refs),
    });
  });
  return points;
}

export function highRiskPoints(
  risks: readonly RiskPoint[],
  threshold: number = DEFAULT_HIGH_RISK_THRESHOLD,
): RiskPoint[] {
  return risks.filter((risk) => risk.score >= threshold);
}

export function priorityForRisk(
  score: number,
  threshold: number = DEFAULT_HIGH_RISK_THRESHOLD,
): 'P0' | 'P1' | 'P2' {
  if (score >= threshold) {
    return 'P0';
  }
  if (score >= Math.ceil(threshold / 2)) {
    return 'P1';
  }
  return 'P2';
}

function targetIdFor(dimension: string, ref: string): string {
  return `cov-${shortHash8(`${dimension}:${ref}`)}`;
}

export interface CoverageTargetOptions {
  target?: number;
  rationale?: string;
}

/** 为每条验收标准生成覆盖目标（默认 100%）。 */
export function buildCoverageTargets(
  acceptanceCriteria: ReadonlyArray<{ id: string; text?: string }> | undefined,
  options: CoverageTargetOptions = {},
): TestPlan['coverage_targets'] {
  const target = Math.min(1, Math.max(0, options.target ?? 1.0));
  const targets: TestPlan['coverage_targets'] = [];
  const seen = new Set<string>();
  for (const criterion of acceptanceCriteria ?? []) {
    const id = asString(criterion.id);
    if (!id || seen.has(id)) {
      continue;
    }
    seen.add(id);
    targets.push({
      target_id: targetIdFor('acceptance_criterion', id),
      dimension: 'acceptance_criterion',
      target_ref: id,
      target,
      rationale: options.rationale ?? `覆盖验收标准 ${id}${criterion.text ? `：${criterion.text}` : ''}`,
    });
  }
  return targets;
}

/** 补全缺失的验收标准覆盖目标，保留已有目标。 */
export function mergeCoverageTargets(
  existing: unknown,
  acceptanceCriteria: ReadonlyArray<{ id: string; text?: string }> | undefined,
  options: CoverageTargetOptions = {},
): TestPlan['coverage_targets'] {
  const merged: TestPlan['coverage_targets'] = [];
  const covered = new Set<string>();
  if (Array.isArray(existing)) {
    for (const item of existing) {
      if (!isRecord(item)) {
        continue;
      }
      const dimension = asString(item.dimension);
      const ref = asString(item.target_ref);
      if (!dimension || !ref) {
        continue;
      }
      if (dimension === 'acceptance_criterion') {
        covered.add(ref);
      }
      merged.push({
        target_id: asString(item.target_id) ?? targetIdFor(dimension, ref),
        dimension: item.dimension as TestPlan['coverage_targets'][number]['dimension'],
        target_ref: ref,
        target: typeof item.target === 'number' && Number.isFinite(item.target)
          ? Math.min(1, Math.max(0, item.target))
          : options.target ?? 1.0,
        rationale: asString(item.rationale) ?? `覆盖 ${dimension} ${ref}`,
      });
    }
  }
  for (const target of buildCoverageTargets(acceptanceCriteria, options)) {
    if (!covered.has(target.target_ref)) {
      merged.push(target);
    }
  }
  return merged;
}

export interface NormalizedScope {
  in_scope: string[];
  out_of_scope: Array<{ item: string; reason: string }>;
}

/** 归一范围：兼容字符串与对象两种 out_of_scope 写法。 */
export function normalizeScope(
  raw: unknown,
  fallback: { in_scope?: string[]; out_of_scope?: string[] } | undefined,
): NormalizedScope {
  const record = isRecord(raw) ? raw : {};
  const inScopeRaw = asStringArray(record.in_scope);
  const inScope = inScopeRaw.length > 0 ? inScopeRaw : asStringArray(fallback?.in_scope);
  const outOfScope: Array<{ item: string; reason: string }> = [];
  const rawOut = record.out_of_scope;
  if (Array.isArray(rawOut)) {
    for (const entry of rawOut) {
      if (typeof entry === 'string' && entry.trim().length > 0) {
        outOfScope.push({ item: entry.trim(), reason: '不在本次测试范围' });
      } else if (isRecord(entry)) {
        const item = asString(entry.item);
        if (item) {
          outOfScope.push({ item, reason: asString(entry.reason) ?? '不在本次测试范围' });
        }
      }
    }
  }
  if (outOfScope.length === 0 && Array.isArray(fallback?.out_of_scope)) {
    for (const item of fallback.out_of_scope) {
      if (typeof item === 'string' && item.trim().length > 0) {
        outOfScope.push({ item: item.trim(), reason: '不在本次测试范围' });
      }
    }
  }
  return { in_scope: inScope, out_of_scope: outOfScope };
}

export function executionModeAllowsWrite(bundle: InputBundle): boolean {
  const mode = bundle.task?.execution_mode;
  return mode === 'readonly_then_write' || mode === 'full';
}
