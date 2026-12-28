import { CASE_ACTIONS_V1 } from '../contracts/constants.js';
import type { TestCaseV1 } from '../contracts/types.js';
import { CAPABILITY_TABLE_V1 } from '../execute/capabilityOutlet.js';
import { capabilityAvailability, type CapabilityTableView } from '../plan/capability.js';

type JsonRecord = Record<string, unknown>;

export interface CompileCaseOptions {
  now: Date;
  promptVersion?: string;
  model?: string | null;
  planId?: string;
  capabilityTable?: CapabilityTableView;
}

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value : undefined;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((item): item is string => typeof item === 'string' && item.length > 0);
}

function capabilityTruth(name: string, capabilityTable?: CapabilityTableView): boolean | undefined {
  return capabilityAvailability(name, capabilityTable) ?? CAPABILITY_TABLE_V1[name]?.available;
}

function normalizeCapabilityClaims(raw: JsonRecord, capabilityTable?: CapabilityTableView): void {
  const requires = asStringArray(raw.requires);
  const existing = Array.isArray(raw.capability_claims)
    ? raw.capability_claims.filter(isRecord).map((item) => ({ ...item }))
    : [];
  const merged: JsonRecord[] = [];
  const seen = new Set<string>();
  for (const claim of existing) {
    const capability = asString(claim.capability);
    if (!capability || seen.has(capability)) {
      continue;
    }
    seen.add(capability);
    const truth = capabilityTruth(capability, capabilityTable);
    merged.push({
      ...claim,
      capability,
      available_at_design_time:
        truth !== undefined
          ? truth
          : typeof claim.available_at_design_time === 'boolean'
            ? claim.available_at_design_time
            : false,
      fallback:
        claim.fallback === 'blocked' || claim.fallback === 'manual' || claim.fallback === 'skip'
          ? claim.fallback
          : 'blocked',
    });
  }
  for (const capability of requires) {
    if (seen.has(capability)) {
      continue;
    }
    seen.add(capability);
    const truth = capabilityTruth(capability, capabilityTable);
    merged.push({
      capability,
      available_at_design_time: truth !== undefined ? truth : false,
      fallback: 'blocked',
    });
  }
  if (merged.length > 0) {
    raw.capability_claims = merged;
  }
}

/**
 * 规范化 generated 用例：补齐可选元数据/证据计划默认值与能力声明可用性。
 * 必填业务字段（plan_id、test_point_ids、source、expected_items、evidence_plan、steps）
 * 不做补全，缺失时由 G4 静态校验拦截。
 */
export function compileGeneratedCase(raw: unknown, options: CompileCaseOptions): TestCaseV1 {
  const record = isRecord(raw) ? (structuredClone(raw) as JsonRecord) : {};
  record.schema = 'aitest/case@1';
  if (isRecord(record.source) && record.source.kind === 'generated') {
    const source = record.source;
    source.generator = asString(source.generator) ?? 'aitest-brain';
    source.prompt_version = asString(source.prompt_version) ?? options.promptVersion ?? 'brain.v1';
    if (asString(source.model) === undefined && asString(options.model) !== undefined) {
      source.model = options.model;
    }
    if (asString(source.generated_at) === undefined) {
      source.generated_at = options.now.toISOString();
    }
  }
  if (isRecord(record.evidence_plan)) {
    const evidencePlan = record.evidence_plan;
    if (typeof evidencePlan.min_completeness !== 'number') {
      evidencePlan.min_completeness = 0.95;
    }
  }
  if (isRecord(record.metadata)) {
    const metadata = record.metadata;
    if (!Array.isArray(metadata.tags)) {
      metadata.tags = [];
    }
    if (typeof metadata.version !== 'number') {
      metadata.version = 1;
    }
  } else {
    record.metadata = { created_at: options.now.toISOString(), tags: [], version: 1 };
  }
  normalizeCapabilityClaims(record, options.capabilityTable);
  return record as unknown as TestCaseV1;
}

/** 按来源选择规范化路径：manual / legacy_import 不自动补字段，generated 走编译器。 */
export function compileCase(raw: unknown, options: CompileCaseOptions): TestCaseV1 {
  if (isRecord(raw) && isRecord(raw.source)) {
    const kind = raw.source.kind;
    if (kind === 'manual' || kind === 'legacy_import') {
      return structuredClone(raw) as unknown as TestCaseV1;
    }
  }
  return compileGeneratedCase(raw, options);
}

export function knownActionV1(action: string): boolean {
  return (CASE_ACTIONS_V1 as readonly string[]).includes(action);
}
