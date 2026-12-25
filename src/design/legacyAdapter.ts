import type {
  CaseStepV1,
  EvidenceType,
  ExpectedItemV1,
  TestCaseV1,
  TestPlan,
  TestPoint,
} from '../contracts/types.js';
import { parseCaseDefinition } from '../core/caseRunner.js';

export interface LegacyAdapterIssue {
  path: string;
  code: 'case_schema_invalid' | 'case_static_invalid' | 'case_expected_item_without_source';
  message: string;
}

export interface LegacyAdapterOptions {
  plan?: TestPlan | null;
  planId?: string;
  sourceFile?: string;
  sourceSha256?: string;
  /** 当前任务已知的需求/验收标准 ID；提供时过滤旧用例中无法解析的历史 requirement_ids。 */
  knownRequirementIds?: readonly string[];
  now?: Date;
}

export interface LegacyAdapterResult {
  ok: boolean;
  case?: TestCaseV1;
  testPoint?: TestPoint;
  syntheticTestPoint: boolean;
  errors: LegacyAdapterIssue[];
}

const DOM_ACTIONS = new Set([
  'expect_visible',
  'expect_text',
  'expect_value',
  'expect_count',
  'expect_url',
  'assert_data_distinct',
  'assert_series_order',
  'assert_row_pattern',
  'assert_rows_in_set',
  'assert_row_set',
  'expect_no_request',
]);
const API_ACTIONS = new Set(['expect_response', 'http_get', 'wait_for_response']);
const FILE_ACTIONS = new Set(['expect_file', 'expect_document']);

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}…`;
}

/** 按旧用例覆盖步骤的动作推导证据类型；人工项只记 manual。 */
export function inferEvidenceTypes(
  item: Pick<ExpectedItemV1, 'id' | 'criterion' | 'step_ids'> | { id: string; criterion?: string; step_ids?: string[] },
  steps: readonly CaseStepV1[],
): EvidenceType[] {
  if (item.criterion === 'manual') {
    return ['manual'];
  }
  const explicit = new Set(item.step_ids ?? []);
  const covering = steps.filter(
    (step) => (step.covers ?? []).includes(item.id) || (step.id !== undefined && explicit.has(step.id)),
  );
  const considered = covering.length > 0 ? covering : steps;
  const types: EvidenceType[] = [];
  const add = (type: EvidenceType): void => {
    if (!types.includes(type)) {
      types.push(type);
    }
  };
  for (const step of considered) {
    const action = typeof step.action === 'string' ? step.action : '';
    if (API_ACTIONS.has(action)) {
      add('api');
    } else if (FILE_ACTIONS.has(action)) {
      add('file');
    } else if (action === 'screenshot') {
      add('screenshot');
    } else if (DOM_ACTIONS.has(action) || step.readback !== undefined) {
      add('dom');
    }
  }
  if (types.length === 0) {
    types.push('dom');
  }
  return types;
}

function coveringStepId(item: ExpectedItemV1, steps: readonly CaseStepV1[]): string {
  const explicit = new Set(item.step_ids ?? []);
  const covering = steps.find(
    (step) => explicit.has(step.id ?? '') || (step.covers ?? []).includes(item.id),
  );
  return covering?.id ?? steps[0]?.id ?? '';
}

function synthesizeEvidencePlan(expectedItems: readonly ExpectedItemV1[], steps: readonly CaseStepV1[]): TestCaseV1['evidence_plan'] {
  const items: TestCaseV1['evidence_plan']['items'] = [];
  let index = 0;
  for (const item of expectedItems) {
    index += 1;
    if (item.criterion !== 'machine') {
      continue;
    }
    const primaryType =
      item.evidence_type.find((type) => type !== 'manual') ?? item.evidence_type[0] ?? 'dom';
    items.push({
      evidence_id: `ev-${index}`,
      type: primaryType,
      step_id: coveringStepId(item, steps),
      expected_item_ids: [item.id],
      purpose: truncate(`证明预期项 ${item.id}：${item.description}`, 160),
      required: true,
    });
  }
  const screenshotTargetId =
    expectedItems.find((item) => item.criterion === 'machine')?.id ?? expectedItems[0]?.id;
  items.push({
    evidence_id: 'ev-screenshot',
    type: 'screenshot',
    step_id: steps[0]?.id ?? '',
    ...(screenshotTargetId !== undefined ? { expected_item_ids: [screenshotTargetId] } : {}),
    purpose: '失败/阻塞时页面截图取证',
    required: false,
  });
  return { items, min_completeness: 0.95 };
}

function buildSyntheticTestPoint(
  caseId: string,
  definition: {
    title: string;
    description?: string;
    read_only: boolean;
    write?: boolean;
    phase?: 1 | 2;
    requirement_ids?: string[];
    requires?: string[];
  },
  expectedItems: readonly ExpectedItemV1[],
): TestPoint {
  const expectedSummary = expectedItems
    .map((item) => item.description)
    .filter((text) => text.trim().length > 0)
    .join('；');
  const evidenceTypes: EvidenceType[] = [];
  for (const item of expectedItems) {
    for (const type of item.evidence_type) {
      if (!evidenceTypes.includes(type)) {
        evidenceTypes.push(type);
      }
    }
  }
  if (evidenceTypes.length === 0) {
    evidenceTypes.push('dom');
  }
  const writeDeclared = definition.write === true || definition.phase === 2 || !definition.read_only;
  return {
    test_point_id: `tp-legacy-${caseId}`,
    title: definition.title,
    description: definition.description ?? `旧用例导入：${definition.title}`,
    kind: 'exploratory',
    method: 'scenario',
    priority: 'P1',
    risk_score: 6,
    acceptance_criterion_ids: definition.requirement_ids ?? [],
    oracle: {
      expected_summary: truncate(expectedSummary || definition.title, 240),
      evidence_types: evidenceTypes,
      source_refs: [`legacy_case:${caseId}`],
    },
    preconditions: [],
    needs_write: writeDeclared,
    capability_requirements: definition.requires ?? [],
    estimated_cases: 1,
  };
}

/**
 * 把旧版 `aitest/case@1` 用例规范化为 v1 用例：补齐 plan_id/test_point_ids/source、
 * 预期来源与证据类型，缺少证据计划时按机器预期项合成，并为无对应测试点的用例生成
 * 合成测试点 `tp-legacy-<case_id>`。规范化失败不产生半成品用例。
 */
export function adaptLegacyCase(
  raw: unknown,
  options: LegacyAdapterOptions = {},
): LegacyAdapterResult {
  const errors: LegacyAdapterIssue[] = [];
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return {
      ok: false,
      syntheticTestPoint: false,
      errors: [{ path: '$', code: 'case_schema_invalid', message: '旧用例内容必须是对象' }],
    };
  }
  const record = raw as Record<string, unknown>;
  if (record.schema !== undefined && record.schema !== 'aitest/case@1') {
    return {
      ok: false,
      syntheticTestPoint: false,
      errors: [
        {
          path: '$.schema',
          code: 'case_schema_invalid',
          message: `不支持的用例 schema：${String(record.schema)}`,
        },
      ],
    };
  }
  const validation = parseCaseDefinition(raw);
  if (validation.errors.length > 0 || !validation.definition) {
    return {
      ok: false,
      syntheticTestPoint: false,
      errors: validation.errors.map((message) => ({
        path: '$',
        code: 'case_schema_invalid' as const,
        message,
      })),
    };
  }
  const definition = validation.definition;
  const caseId = definition.id;
  const planId = options.plan?.plan_id ?? options.planId ?? 'plan-legacy';
  const existingSource = definition.source;
  const sourceFile =
    asString(options.sourceFile) ??
    asString(existingSource?.source_file) ??
    `legacy_case:${caseId}`;
  const sourceSha256 =
    asString(options.sourceSha256) ??
    asString(existingSource?.source_sha256) ??
    '';
  const knownRequirements =
    options.knownRequirementIds !== undefined ? new Set(options.knownRequirementIds) : undefined;
  const filterRequirementIds = (ids: readonly string[] | undefined): string[] | undefined => {
    if (ids === undefined || knownRequirements === undefined) {
      return ids === undefined ? undefined : [...ids];
    }
    const filtered = ids.filter((id) => knownRequirements.has(id));
    return filtered.length > 0 ? filtered : undefined;
  };
  const steps = (definition.steps as unknown as CaseStepV1[]).map((step) => {
    if (step.requirement_ids === undefined) {
      return step;
    }
    const requirementIds = filterRequirementIds(step.requirement_ids);
    const next = { ...step };
    if (requirementIds !== undefined) {
      next.requirement_ids = requirementIds;
    } else {
      delete next.requirement_ids;
    }
    return next;
  });
  const caseRequirementIds = filterRequirementIds(definition.requirement_ids);
  const rawExpected = definition.expected_items ?? [];
  const expectedItems: ExpectedItemV1[] = rawExpected.map((item) => ({
    id: item.id,
    description: item.description,
    criterion: item.criterion,
    source:
      item.source ??
      ({ kind: 'legacy_case', ref: `legacy_case:${caseId}#${item.id}` } as const),
    evidence_type:
      item.evidence_type && item.evidence_type.length > 0
        ? item.evidence_type
        : inferEvidenceTypes(item, steps),
    ...(item.step_ids && item.step_ids.length > 0 ? { step_ids: item.step_ids } : {}),
    ...(item.acceptance_criterion_ids && item.acceptance_criterion_ids.length > 0
      ? { acceptance_criterion_ids: item.acceptance_criterion_ids }
      : {}),
    ...(item.manual_evidence ? { manual_evidence: item.manual_evidence } : {}),
  }));
  if (expectedItems.length === 0) {
    errors.push({
      path: '$.expected_items',
      code: 'case_expected_item_without_source',
      message: `旧用例 ${caseId} 缺少 expected_items，无法规范化`,
    });
    return { ok: false, syntheticTestPoint: false, errors };
  }
  const rawEvidencePlan =
    definition.evidence_plan && Array.isArray(definition.evidence_plan.items) &&
    definition.evidence_plan.items.length > 0
      ? definition.evidence_plan
      : undefined;
  const evidencePlan = rawEvidencePlan
    ? {
        ...rawEvidencePlan,
        min_completeness: rawEvidencePlan.min_completeness ?? 0.95,
      }
    : synthesizeEvidencePlan(expectedItems, steps);
  const testPointId = `tp-legacy-${caseId}`;
  const planPointIds = new Set((options.plan?.test_points ?? []).map((point) => point.test_point_id));
  const syntheticTestPoint = !planPointIds.has(testPointId);
  const testPoint = syntheticTestPoint
    ? buildSyntheticTestPoint(caseId, definition, expectedItems)
    : undefined;
  const normalized = {
    schema: 'aitest/case@1',
    id: caseId,
    title: definition.title,
    ...(definition.description !== undefined ? { description: definition.description } : {}),
    read_only: definition.read_only,
    ...(definition.write === true ? { write: true } : {}),
    ...(definition.phase === 1 || definition.phase === 2 ? { phase: definition.phase } : {}),
    plan_id: planId,
    test_point_ids: [testPointId],
    ...(definition.risk_refs ? { risk_refs: definition.risk_refs } : {}),
    ...(caseRequirementIds ? { requirement_ids: caseRequirementIds } : {}),
    ...(definition.knowledge_refs ? { knowledge_refs: definition.knowledge_refs } : {}),
    ...(definition.requires ? { requires: definition.requires } : {}),
    source: {
      kind: 'legacy_import',
      source_file: sourceFile,
      source_sha256: sourceSha256,
    },
    ...(definition.preconditions ? { preconditions: definition.preconditions } : {}),
    ...(definition.data_preconditions
      ? { data_preconditions: definition.data_preconditions as unknown as unknown[] }
      : {}),
    ...(definition.capability_claims ? { capability_claims: definition.capability_claims } : {}),
    expected_items: expectedItems,
    evidence_plan: evidencePlan,
    ...(definition.cleanup
      ? { cleanup: definition.cleanup as unknown as TestCaseV1['cleanup'] }
      : {}),
    ...(definition.metadata
      ? { metadata: definition.metadata as unknown as TestCaseV1['metadata'] }
      : {}),
    ...(definition.capture ? { capture: definition.capture } : {}),
    ...(definition.on_failure ? { on_failure: definition.on_failure } : {}),
    steps,
  } as unknown as TestCaseV1;
  return {
    ok: errors.length === 0,
    case: normalized,
    ...(testPoint ? { testPoint } : {}),
    syntheticTestPoint,
    errors,
  };
}
