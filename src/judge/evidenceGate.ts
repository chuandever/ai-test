import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import type { EvidenceGateResult, EvidenceType } from '../contracts/types.js';
import {
  API_EVIDENCE_ACTIONS,
  DATA_EVIDENCE_ACTIONS,
  isEvidenceTypeCompatibleWithStep,
  isWriteCapabilityAction,
} from '../core/evidenceTypeRules.js';
import type { AssertionResult, EvidenceRef, RunResult, StepResult } from '../types.js';

export const EVIDENCE_GATE_FORMULA_VERSION = 'evidence_gate@1' as const;
export const DEFAULT_MIN_COMPLETENESS = 0.95;

const TEXT_EXTENSIONS = new Set([
  '.json',
  '.jsonl',
  '.ndjson',
  '.txt',
  '.md',
  '.html',
  '.htm',
  '.log',
  '.yaml',
  '.yml',
  '.xml',
  '.csv',
]);

const PLACEHOLDER_PATTERNS = [
  /^\*+$/,
  /^\[?redacted\]?$/i,
  /^\*+（长度 \d+）$/,
];

export interface EvidencePlanItem {
  evidence_id: string;
  type: EvidenceType;
  step_id: string;
  expected_item_ids?: string[];
  purpose: string;
  required: boolean;
}

export interface JudgeExpectedItem {
  id: string;
  description?: string;
  criterion: 'machine' | 'manual';
  step_ids?: string[];
  manual_evidence?: { confirmed_by: string; confirmed_at: string; evidence?: string };
}

export interface JudgeStep {
  id?: string;
  action?: string;
  covers?: string[];
  evidence?: { types?: string[]; on?: 'always' | 'failure' };
  [key: string]: unknown;
}

export interface JudgeCase {
  id?: string;
  title?: string;
  test_point_ids?: string[];
  requirement_ids?: string[];
  expected_items?: JudgeExpectedItem[];
  evidence_plan?: { items: EvidencePlanItem[]; min_completeness?: number };
  steps: JudgeStep[];
}

export interface EvaluatedExpectedItem {
  expected_item_id: string;
  status: 'verified' | 'failed' | 'unverified';
  criterion: 'machine' | 'manual';
  step_ids: string[];
  assertions: AssertionResult[];
  evidence_refs: string[];
  reason?: string;
  reason_code?: string;
}

export interface EvidenceFileState {
  exists: boolean;
  empty?: boolean;
  sha256?: string;
}

export interface EvidenceResolver {
  inspect(refPath: string): EvidenceFileState;
}

export interface EvidenceGateInput {
  caseDefinition: JudgeCase;
  run: RunResult;
  resolver?: EvidenceResolver;
  projectDir?: string;
  minCompleteness?: number;
}

export interface EvidenceGateEvaluation {
  result: EvidenceGateResult;
  expected_items: EvaluatedExpectedItem[];
  summary: { total: number; verified: number; failed: number; unverified: number };
  counted_ids: string[];
  present_ids: string[];
  missing_ids: string[];
  binding_errors: string[];
}

function isPlaceholderText(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length === 0) {
    return true;
  }
  return PLACEHOLDER_PATTERNS.some((pattern) => pattern.test(trimmed));
}

/** 空值、空容器与全脱敏占位不算有效观测或有效证据。 */
export function isPlaceholderValue(value: unknown): boolean {
  if (value === null || value === undefined) {
    return true;
  }
  if (typeof value === 'string') {
    return isPlaceholderText(value);
  }
  if (Array.isArray(value)) {
    return value.length === 0 || value.every(isPlaceholderValue);
  }
  if (typeof value === 'object') {
    const entries = Object.values(value as Record<string, unknown>);
    return entries.length === 0 || entries.every(isPlaceholderValue);
  }
  return false;
}

function isEmptyOrPlaceholderFile(text: string): boolean {
  if (isPlaceholderText(text)) {
    return true;
  }
  try {
    const parsed = JSON.parse(text) as unknown;
    return isPlaceholderValue(parsed);
  } catch {
    return false;
  }
}

export function createEvidenceResolver(baseDir: string): EvidenceResolver {
  return {
    inspect(refPath: string): EvidenceFileState {
      if (!refPath || refPath.trim().length === 0) {
        return { exists: false };
      }
      const absolute = path.isAbsolute(refPath) ? refPath : path.resolve(baseDir, refPath);
      let stat: fs.Stats;
      try {
        stat = fs.statSync(absolute);
      } catch {
        return { exists: false };
      }
      if (!stat.isFile()) {
        return { exists: false };
      }
      if (stat.size === 0) {
        return { exists: true, empty: true };
      }
      let buffer: Buffer;
      try {
        buffer = fs.readFileSync(absolute);
      } catch {
        return { exists: false };
      }
      const sha256 = createHash('sha256').update(buffer).digest('hex');
      const extension = path.extname(absolute).toLowerCase();
      if (TEXT_EXTENSIONS.has(extension)) {
        const text = buffer.toString('utf8');
        if (isEmptyOrPlaceholderFile(text)) {
          return { exists: true, empty: true, sha256 };
        }
      }
      return { exists: true, empty: false, sha256 };
    },
  };
}

function inspectSafely(resolver: EvidenceResolver, refPath: string): EvidenceFileState {
  try {
    return resolver.inspect(refPath);
  } catch {
    return { exists: false };
  }
}

function roundedCompleteness(present: number, required: number): number {
  if (required === 0) {
    return 1;
  }
  return Math.round((present / required) * 10_000) / 10_000;
}

export function normalizeMinCompleteness(value: number | undefined): number {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1) {
    return value;
  }
  return DEFAULT_MIN_COMPLETENESS;
}

function hasMeaningfulAssertion(assertions: readonly AssertionResult[] | undefined): boolean {
  if (!assertions || assertions.length === 0) {
    return false;
  }
  return assertions.some((assertion) => !isPlaceholderValue(assertion.actual));
}

function hasMeaningfulReadback(readback: Record<string, unknown> | undefined): boolean {
  if (!readback || typeof readback !== 'object') {
    return false;
  }
  return !isPlaceholderValue(readback);
}

function hasMeaningfulObservation(step: StepResult): boolean {
  return hasMeaningfulAssertion(step.assertions) || hasMeaningfulReadback(step.readback);
}

function evidenceRefPresent(ref: EvidenceRef, resolver: EvidenceResolver): boolean {
  const state = inspectSafely(resolver, ref.path);
  if (!state.exists || state.empty) {
    return false;
  }
  const recorded = (ref as EvidenceRef & { sha256?: string }).sha256;
  if (recorded && state.sha256 && recorded.toLowerCase() !== state.sha256.toLowerCase()) {
    return false;
  }
  return true;
}

function hasMatchingEvidenceRef(
  step: StepResult,
  type: 'screenshot' | 'file',
  resolver: EvidenceResolver,
): boolean {
  const refs = step.evidence ?? [];
  return refs.some((ref) => {
    if (ref.kind !== type) {
      return false;
    }
    return evidenceRefPresent(ref, resolver);
  });
}

function isManualEvidenceValid(
  item: JudgeExpectedItem | undefined,
): boolean {
  if (!item?.manual_evidence) {
    return false;
  }
  return (
    item.manual_evidence.confirmed_by.trim().length > 0 &&
    item.manual_evidence.confirmed_at.trim().length > 0
  );
}

function uniqueStrings(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    if (value.length > 0 && !seen.has(value)) {
      seen.add(value);
      result.push(value);
    }
  }
  return result;
}

interface GateContext {
  run: RunResult;
  runSteps: Map<string, StepResult>;
  caseStepsById: Map<string, JudgeStep>;
  expectedById: Map<string, JudgeExpectedItem>;
  steps: JudgeStep[];
  resolver: EvidenceResolver;
  countedBinding: Map<string, string[]>;
}

function stepExecuted(step: StepResult | undefined): step is StepResult {
  return Boolean(step && step.status !== 'blocked' && step.status !== 'skipped');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stepEvidenceTypes(step: JudgeStep | undefined): string[] {
  const evidence = isRecord(step?.evidence) ? step.evidence : undefined;
  const types = evidence?.types;
  return Array.isArray(types)
    ? types.filter((item): item is string => typeof item === 'string')
    : [];
}

function numericStatus(value: unknown): boolean {
  return typeof value === 'number' && Number.isFinite(value);
}

function writeCapabilityEvidencePresent(
  item: EvidencePlanItem,
  step: StepResult,
  action: string,
  context: GateContext,
): boolean {
  const readback = isRecord(step.readback) ? step.readback : undefined;
  if (readback?.skipped === true) {
    return false;
  }
  switch (item.type) {
    case 'api': {
      if (!readback) {
        return false;
      }
      if (action === 'cleanup') {
        return numericStatus(readback.status);
      }
      const request = isRecord(readback.request) ? readback.request : undefined;
      if (numericStatus(request?.status)) {
        return true;
      }
      if (action === 'seed') {
        const rejection = isRecord(readback.expect_rejection) ? readback.expect_rejection : undefined;
        return numericStatus(rejection?.status);
      }
      return false;
    }
    case 'data':
      if (step.status !== 'passed' && step.status !== 'failed') {
        return false;
      }
      return hasMeaningfulReadback(step.readback) || hasMeaningfulAssertion(step.assertions);
    case 'screenshot':
      return hasMatchingEvidenceRef(step, 'screenshot', context.resolver);
    default:
      return false;
  }
}

function isEvidenceItemPresent(item: EvidencePlanItem, context: GateContext): boolean {
  const step = context.runSteps.get(item.step_id);
  if (!stepExecuted(step)) {
    return false;
  }
  if (item.type === 'manual') {
    const bound = context.countedBinding.get(item.evidence_id) ?? [];
    return bound.some((expectedId) =>
      isManualEvidenceValid(context.expectedById.get(expectedId)),
    );
  }
  const action = typeof step.action === 'string' ? step.action : '';
  if (isWriteCapabilityAction(action)) {
    return writeCapabilityEvidencePresent(item, step, action, context);
  }
  const caseStep = context.caseStepsById.get(step.id ?? item.step_id);
  if (
    !isEvidenceTypeCompatibleWithStep(
      item.type,
      action,
      stepEvidenceTypes(caseStep),
    )
  ) {
    return false;
  }
  switch (item.type) {
    case 'dom':
      return hasMeaningfulObservation(step);
    case 'data':
      return DATA_EVIDENCE_ACTIONS.has(action) && hasMeaningfulObservation(step);
    case 'api': {
      const httpRefs = (step.evidence ?? []).filter((ref) => ref.kind === 'http');
      if (httpRefs.some((ref) => evidenceRefPresent(ref, context.resolver))) {
        return true;
      }
      if (!API_EVIDENCE_ACTIONS.has(action)) {
        return false;
      }
      if (hasMeaningfulObservation(step)) {
        return true;
      }
      if (!context.run.network_file) {
        return false;
      }
      const network = inspectSafely(context.resolver, context.run.network_file);
      return network.exists && !network.empty;
    }
    case 'screenshot':
    case 'file':
      return hasMatchingEvidenceRef(step, item.type, context.resolver);
    default:
      return false;
  }
}

function coveringStepIds(item: JudgeExpectedItem, steps: readonly JudgeStep[]): string[] {
  const ids = new Set<string>(item.step_ids ?? []);
  for (const step of steps) {
    if (step.id && (step.covers ?? []).includes(item.id)) {
      ids.add(step.id);
    }
  }
  return [...ids];
}

function evaluateExpectedItem(
  item: JudgeExpectedItem,
  context: GateContext,
  presentIds: ReadonlySet<string>,
  countedByExpected: ReadonlyMap<string, string[]>,
): EvaluatedExpectedItem {
  const stepIds = coveringStepIds(item, context.steps);
  const covering = stepIds
    .map((stepId) => context.runSteps.get(stepId))
    .filter((step): step is StepResult => Boolean(step));
  const assertions = covering.flatMap((step) => step.assertions ?? []);
  const evidenceRefs = uniqueStrings([
    ...covering.flatMap((step) => (step.evidence ?? []).map((ref) => ref.path)),
    ...(context.run.network_file &&
    covering.some((step) => API_EVIDENCE_ACTIONS.has(step.action))
      ? [context.run.network_file]
      : []),
  ]);
  const failedAssertion = assertions.some((assertion) => !assertion.passed);
  const failedSteps = covering.filter((step) => step.status === 'failed');
  const passedSteps = covering.filter((step) => step.status === 'passed');
  const base = {
    expected_item_id: item.id,
    criterion: item.criterion,
    step_ids: stepIds,
    assertions,
    evidence_refs: evidenceRefs,
  };

  if (item.criterion === 'manual') {
    if (failedAssertion || failedSteps.length > 0) {
      return {
        ...base,
        status: 'failed',
        reason_code: failedAssertion ? 'assertion_failed' : 'step_failed',
        reason: failedAssertion
          ? '覆盖人工预期项的断言失败'
          : `覆盖步骤失败：${failedSteps.map((step) => step.id).join(', ')}`,
      };
    }
    if (isManualEvidenceValid(item)) {
      return { ...base, status: 'verified' };
    }
    return {
      ...base,
      status: 'unverified',
      reason_code: 'expected_item_manual_missing',
      reason: '人工预期项缺少有效的 manual_evidence',
    };
  }

  if (failedAssertion || failedSteps.length > 0) {
    return {
      ...base,
      status: 'failed',
      reason_code: failedAssertion ? 'assertion_failed' : 'step_failed',
      reason: failedAssertion
        ? '预期项覆盖的断言未通过'
        : `覆盖步骤失败：${failedSteps.map((step) => step.id).join(', ')}`,
    };
  }
  if (assertions.length === 0 || passedSteps.length === 0) {
    return {
      ...base,
      status: 'unverified',
      reason_code: 'expected_item_uncovered',
      reason: '预期项未被已执行步骤的断言覆盖',
    };
  }
  const boundIds = countedByExpected.get(item.id) ?? [];
  if (boundIds.length === 0) {
    return {
      ...base,
      status: 'unverified',
      reason_code: 'no_evidence_item',
      reason: '没有计入证据门禁的证据项绑定到该预期项',
    };
  }
  const presentBound = boundIds.filter((evidenceId) => presentIds.has(evidenceId));
  if (presentBound.length === 0) {
    return {
      ...base,
      status: 'unverified',
      reason_code: 'evidence_missing',
      reason: `绑定的证据项缺失：${boundIds.join(', ')}`,
    };
  }
  return { ...base, status: 'verified' };
}

/**
 * 证据门禁唯一公式：按计数集合、绑定关系、存在判定计算 required/present/completeness/passed/gaps，
 * 并据此给出逐预期项状态。任何缺失或绑定错误都不得被解释为通过。
 */
export function evaluateEvidenceGate(input: EvidenceGateInput): EvidenceGateEvaluation {
  const caseDefinition = input.caseDefinition;
  const planItems = caseDefinition.evidence_plan?.items ?? [];
  const expectedItems = caseDefinition.expected_items ?? [];
  const steps = caseDefinition.steps ?? [];
  const minCompleteness = normalizeMinCompleteness(
    input.minCompleteness ?? caseDefinition.evidence_plan?.min_completeness,
  );
  const resolver = input.resolver ?? createEvidenceResolver(input.projectDir ?? '');

  const expectedById = new Map(expectedItems.map((item) => [item.id, item]));
  const runSteps = new Map<string, StepResult>();
  for (const step of input.run.steps ?? []) {
    if (!runSteps.has(step.id)) {
      runSteps.set(step.id, step);
    }
  }
  const caseStepsById = new Map<string, JudgeStep>();
  const cleanupSteps = Array.isArray((caseDefinition as { cleanup?: { steps?: unknown } }).cleanup?.steps)
    ? ((caseDefinition as { cleanup?: { steps?: unknown[] } }).cleanup?.steps ?? [])
    : [];
  for (const step of [...steps, ...(cleanupSteps.filter(isRecord) as unknown as JudgeStep[])]) {
    if (typeof step.id === 'string' && step.id.length > 0) {
      caseStepsById.set(step.id, step);
    }
  }
  const stepCovers = new Map<string, string[]>();
  for (const step of steps) {
    if (step.id) {
      stepCovers.set(step.id, [...new Set(step.covers ?? [])]);
    }
  }

  const counted = planItems.filter(
    (item) => item.required === true || input.run.status !== 'passed',
  );
  const countedBinding = new Map<string, string[]>();
  const bindingErrors: string[] = [];
  for (const item of counted) {
    const rawTargets = [
      ...(item.expected_item_ids ?? []),
      ...(stepCovers.get(item.step_id) ?? []),
    ];
    const knownTargets = [...new Set(rawTargets.filter((id) => expectedById.has(id)))];
    if (rawTargets.length === 0 || knownTargets.length === 0) {
      bindingErrors.push(`binding:${item.evidence_id}:no_expected_item`);
      countedBinding.set(item.evidence_id, []);
    } else {
      countedBinding.set(item.evidence_id, knownTargets);
    }
  }

  const gateContext: GateContext = {
    run: input.run,
    runSteps,
    caseStepsById,
    expectedById,
    steps,
    resolver,
    countedBinding,
  };
  const presentIds = new Set<string>();
  const countedByExpected = new Map<string, string[]>();
  for (const item of counted) {
    const bound = countedBinding.get(item.evidence_id) ?? [];
    for (const expectedId of bound) {
      const list = countedByExpected.get(expectedId) ?? [];
      list.push(item.evidence_id);
      countedByExpected.set(expectedId, list);
    }
    if (isEvidenceItemPresent(item, gateContext)) {
      presentIds.add(item.evidence_id);
    }
  }

  const gaps = [...bindingErrors];
  for (const item of counted) {
    if (!presentIds.has(item.evidence_id)) {
      gaps.push(`missing:${item.evidence_id}:${item.type}`);
    }
  }
  let noEvidenceBinding = false;
  for (const item of expectedItems) {
    if (item.criterion !== 'machine') {
      continue;
    }
    if ((countedByExpected.get(item.id)?.length ?? 0) === 0) {
      gaps.push(`binding:${item.id}:no_evidence_item`);
      noEvidenceBinding = true;
    }
  }

  const required = counted.length;
  const present = presentIds.size;
  const completeness = roundedCompleteness(present, required);
  const ratioPassed = required === 0 || present / required >= minCompleteness;
  const passed = ratioPassed && bindingErrors.length === 0 && !noEvidenceBinding;

  const expectedItemsEvaluation = expectedItems.map((item) =>
    evaluateExpectedItem(item, gateContext, presentIds, countedByExpected),
  );
  const summary = {
    total: expectedItemsEvaluation.length,
    verified: expectedItemsEvaluation.filter((item) => item.status === 'verified').length,
    failed: expectedItemsEvaluation.filter((item) => item.status === 'failed').length,
    unverified: expectedItemsEvaluation.filter((item) => item.status === 'unverified').length,
  };

  return {
    result: {
      formula_version: EVIDENCE_GATE_FORMULA_VERSION,
      required,
      present,
      completeness,
      passed,
      gaps,
    },
    expected_items: expectedItemsEvaluation,
    summary,
    counted_ids: counted.map((item) => item.evidence_id),
    present_ids: [...presentIds],
    missing_ids: counted
      .filter((item) => !presentIds.has(item.evidence_id))
      .map((item) => item.evidence_id),
    binding_errors: bindingErrors,
  };
}
