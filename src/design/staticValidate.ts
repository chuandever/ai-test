import { CASE_ACTIONS_V1, OBSERVATION_ACTIONS } from '../contracts/constants.js';
import { validateWithSchema } from '../contracts/loader.js';
import type {
  CaseStepV1,
  ExpectedItemV1,
  TestCaseV1,
  TestPlan,
  TestPoint,
} from '../contracts/types.js';
import {
  capabilityStepTemplateRoots,
  validateCapabilityStepExpect,
  validateCapabilityStepInput,
  validateCapabilityStepTemplates,
  type CapabilityStepRuleIssue,
} from '../core/capabilityStepRules.js';
import { CASE_ACTIONS, stepWithoutEvidence } from '../core/caseRunner.js';
import { CASE_CAPABILITIES } from '../core/caseCapabilities.js';
import { validateStepRequiredFields } from '../core/caseStepRules.js';
import {
  ALLOWED_WRITE_EVIDENCE_TYPES,
  isEvidenceTypeCompatibleWithStep,
} from '../core/evidenceTypeRules.js';
import { CAPABILITY_TABLE_V1 } from '../execute/capabilityOutlet.js';
import { checkExpectedItemKnowledgeSource } from '../knowledge/sourceGuard.js';
import type { KnowledgeStore } from '../knowledge/store.js';
import {
  capabilityAvailability,
  registeredCapabilityNames,
  type CapabilityTableEntry,
} from '../plan/capability.js';
import type { CaseStaticGateOptions, TraceabilityIndex } from './traceability.js';

export type CaseStaticIssueCode =
  | 'case_schema_invalid'
  | 'case_action_unsupported'
  | 'case_expected_item_without_source'
  | 'case_expected_item_uncovered'
  | 'case_empty_assertion'
  | 'case_unknown_test_point'
  | 'case_write_not_allowed'
  | 'case_capability_unknown'
  | 'case_static_invalid';

export interface CaseStaticIssue {
  path: string;
  code: CaseStaticIssueCode;
  message: string;
}

export interface CaseStaticValidationResult {
  passed: boolean;
  errors: CaseStaticIssue[];
}

export type StaticValidateOptions = CaseStaticGateOptions & {
  /** 合并能力表条目（含项目能力的 effect/reversible/scope 与可用性）。 */
  capabilityTableEntries?: readonly CapabilityTableEntry[];
};

const CASE_ACTION_SET = new Set<string>(CASE_ACTIONS);
const EXTENSION_ACTIONS = new Set<string>(CASE_ACTIONS_V1);
const EXPECTED_SOURCE_KINDS = new Set<string>([
  'requirement',
  'rule',
  'interface_contract',
  'permission',
  'state',
  'ui_design',
  'legacy_case',
  'knowledge',
]);
const EVIDENCE_TYPE_SET = new Set<string>(['dom', 'api', 'data', 'screenshot', 'file', 'manual']);
const READ_ONLY_ACTION_CAPABILITY: Record<string, string> = {
  http_request: 'api_data_assert',
  assert_json: 'api_data_assert',
  assert_data: 'api_data_assert',
  seed_data: 'data_prepare_cleanup',
  cleanup_data: 'data_prepare_cleanup',
  interact: 'complex_interaction',
  expect_visual: 'visual_compare',
  expect_a11y: 'a11y_check',
};
const WRITE_CAPABILITY_ACTIONS = new Set<string>(['seed_data', 'cleanup_data']);
const BUILTIN_CASE_CAPABILITIES = new Set<string>(CASE_CAPABILITIES);
const RESERVED_HANDLES = new Set<string>(['input', 'result', 'before', 'run', 'env', 'project']);
const HANDLE_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
const WRITE_EVIDENCE_TYPES = new Set<string>(ALLOWED_WRITE_EVIDENCE_TYPES);
const CAPABILITY_STEP_ONLY_FIELDS = [
  'capability',
  'input',
  'handle',
  'expect_rejection',
  'idempotency_key',
] as const;

/** 当前阶段实际可用的动作名；写批次只暴露写能力动作，只读批次保持只读动作集。 */
export function allowedDesignActions(phase: string = 'readonly'): string[] {
  if (phase === 'write_sandbox') {
    return [...WRITE_CAPABILITY_ACTIONS];
  }
  return CASE_ACTIONS_V1.filter(
    (action) =>
      !WRITE_CAPABILITY_ACTIONS.has(action) &&
      (CASE_ACTION_SET.has(action) || (EXTENSION_ACTIONS.has(action) && actionCapabilityAvailable(action))),
  );
}

/** 扩展动作与所需能力的对应关系；用于向设计侧说明能力声明口径。 */
export function extensionActionCapabilityMap(): Record<string, string> {
  return { ...READ_ONLY_ACTION_CAPABILITY };
}

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((item): item is string => typeof item === 'string' && item.length > 0);
}

function push(
  errors: CaseStaticIssue[],
  path: string,
  code: CaseStaticIssueCode,
  message: string,
): void {
  errors.push({ path, code, message });
}

function isWriteCase(candidate: TestCaseV1): boolean {
  return candidate.write === true || candidate.phase === 2 || candidate.read_only === false;
}

function isExpectedItemSource(value: unknown): value is ExpectedItemV1['source'] {
  if (!isRecord(value)) {
    return false;
  }
  return (
    typeof value.kind === 'string' &&
    value.kind.length > 0 &&
    typeof value.ref === 'string' &&
    value.ref.trim().length > 0
  );
}

function resolveRef(ref: string): string {
  return ref.split('#')[0]?.split('?')[0] ?? ref;
}

function matchesSet(ref: string, set: ReadonlySet<string>): boolean {
  if (set.size === 0) {
    return true;
  }
  return set.has(ref) || set.has(resolveRef(ref));
}

function refSetForKind(kind: string, index: TraceabilityIndex): ReadonlySet<string> {
  switch (kind) {
    case 'requirement':
      return index.requirementRefs;
    case 'rule':
      return index.ruleRefs;
    case 'interface_contract':
      return index.interfaceRefs;
    case 'permission':
      return index.permissionRefs;
    case 'state':
      return index.stateRefs;
    case 'ui_design':
      return index.pageRefs;
    default:
      return index.sourceRefs;
  }
}

function actionCapabilityAvailable(action: string): boolean {
  const capability = READ_ONLY_ACTION_CAPABILITY[action];
  if (!capability) {
    return false;
  }
  return CAPABILITY_TABLE_V1[capability]?.available === true;
}

function readOnlyActionAllowed(action: string): boolean {
  return CASE_ACTION_SET.has(action) || (EXTENSION_ACTIONS.has(action) && actionCapabilityAvailable(action));
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function collectKnowledgeIds(store: KnowledgeStore): {
  ids: Set<string>;
  lessonIds: Set<string>;
} {
  const ids = new Set<string>();
  const lessonIds = new Set<string>();
  try {
    const profile = store.readProfile();
    if (profile) {
      ids.add(profile.profile_id);
      ids.add('profile');
      ids.add(`profile:${profile.profile_id}`);
      ids.add('knowledge/v1/profile.yaml');
    }
  } catch {
    // 知识文件不可读时按“不存在”处理，由调用方的错误信息暴露引用无法解析。
  }
  try {
    const map = store.readMap();
    if (map) {
      ids.add(map.map_id);
      ids.add('map');
      ids.add(`map:${map.map_id}`);
      ids.add('knowledge/v1/map.json');
    }
  } catch {
    // 同上。
  }
  try {
    for (const recipe of store.readRecipes()) {
      ids.add(recipe.recipe_id);
      ids.add(`recipe:${recipe.recipe_id}`);
      ids.add(`knowledge/v1/recipes/${recipe.recipe_id}.yaml`);
    }
  } catch {
    // 同上。
  }
  try {
    for (const lesson of store.readLessons()) {
      lessonIds.add(lesson.lesson_id);
      ids.add(lesson.lesson_id);
      ids.add(`lesson:${lesson.lesson_id}`);
      ids.add(`lessons:${lesson.lesson_id}`);
      ids.add(`lessons/${lesson.lesson_id}`);
    }
    ids.add('knowledge/v1/lessons.jsonl');
    ids.add('lessons');
  } catch {
    // 同上。
  }
  return { ids, lessonIds };
}

function knowledgeRefExists(ref: string, ids: ReadonlySet<string>): boolean {
  const trimmed = ref.trim();
  if (trimmed.length === 0) {
    return false;
  }
  if (ids.has(trimmed) || ids.has(resolveRef(trimmed))) {
    return true;
  }
  const withoutFile = trimmed.replace(/^knowledge\/v1\//, '');
  return ids.has(withoutFile);
}

function syntheticTestPointId(caseId: string): string {
  return `tp-legacy-${caseId}`;
}


type CaptureResponseMode = 'declared' | 'all' | 'none';

interface ResolvedCaseCapture {
  /** 未显式声明 capture 且无项目捕获范围上下文时为 undefined（仅执行 interface 声明校验，不推断内联匹配）。 */
  response: CaptureResponseMode | undefined;
  interfaces: Array<Record<string, unknown>>;
}

function resolveCaseCapture(
  candidate: TestCaseV1,
  defaultResponse: CaptureResponseMode | undefined,
): ResolvedCaseCapture {
  const raw = isRecord(candidate.capture) ? candidate.capture : undefined;
  if (!raw) {
    return { response: defaultResponse, interfaces: [] };
  }
  const response = raw.response === 'all' || raw.response === 'none' || raw.response === 'declared'
    ? raw.response
    : 'declared';
  const interfaces = Array.isArray(raw.interfaces)
    ? raw.interfaces.filter((item): item is Record<string, unknown> => isRecord(item))
    : [];
  return { response, interfaces };
}

/** 内联地址是否被已声明捕获接口覆盖；规则与运行期一致，只接受等于或更窄的匹配。 */
function matchesDeclaredCaptureInterface(
  item: Record<string, unknown>,
  step: Record<string, unknown>,
): boolean {
  const itemMethod = typeof item.method === 'string' ? item.method.toUpperCase() : undefined;
  const stepMethod = typeof step.method === 'string' ? step.method.toUpperCase() : undefined;
  if (itemMethod && stepMethod && itemMethod !== stepMethod) {
    return false;
  }
  const stepContains = typeof step.url_contains === 'string' ? step.url_contains : undefined;
  const stepEquals = typeof step.url_equals === 'string' ? step.url_equals : undefined;
  const stepRegex = typeof step.url_regex === 'string' ? step.url_regex : undefined;
  if (typeof item.url_equals === 'string' && item.url_equals.length > 0) {
    return stepEquals === item.url_equals;
  }
  if (typeof item.url_contains === 'string' && item.url_contains.length > 0) {
    if (stepEquals) {
      return stepEquals.includes(item.url_contains);
    }
    if (stepContains) {
      return stepContains.includes(item.url_contains);
    }
    return false;
  }
  if (typeof item.url_regex === 'string' && item.url_regex.length > 0) {
    if (stepRegex) {
      return stepRegex === item.url_regex;
    }
    if (stepContains) {
      try {
        return new RegExp(item.url_regex).test(stepContains);
      } catch {
        return false;
      }
    }
  }
  return false;
}

/** 只读用例里点击登出/退出类动作会被只读守卫拒绝，生成用例应在 G4 提前拦截。 */
const LOGOUT_ACTION_TEXT_PATTERN = /登出|退出登录|退出|注销|logout|log\s*out|sign\s*out|signout/i;

const NEGATED_LOGIN_STATE_PATTERN =
  /无已登录|未登录|无登录态|没有已登录|没有登录态|非登录态|匿名(?:existing)?会话|匿名状态|未认证|登录前|logged[- ]?out|anonymous/i;
const LOGGED_IN_STATE_PATTERN = /已登录|登录后|登录成功|登录态|logged[- ]?in/i;
const LOGIN_RECOVERY_PATTERN = /登录后重试|重新登录|重新认证|再登录|登录后再次/;
const CONDITIONAL_MARKER_PATTERN = /若|如果|如|当/;
const CONDITIONAL_RECOVERY_HINT_PATTERN = /重试|重新|401|403|未认证|失效/;

/**
 * 判断用例文本是否假设执行前已处于登录态。
 * 否定/对照表述（如同一句里同时出现未登录与已登录）以及条件恢复语句
 * （如“若运行时返回 401 需登录后重试”）不代表用例依赖预置登录会话，不触发拦截。
 */
function assumesPresetLoginState(texts: readonly string[]): boolean {
  for (const text of texts) {
    if (!text) {
      continue;
    }
    if (NEGATED_LOGIN_STATE_PATTERN.test(text)) {
      continue;
    }
    for (const segment of text.split(/[。！？!?\n]+/)) {
      if (LOGIN_RECOVERY_PATTERN.test(segment)) {
        continue;
      }
      if (CONDITIONAL_MARKER_PATTERN.test(segment) && CONDITIONAL_RECOVERY_HINT_PATTERN.test(segment)) {
        continue;
      }
      if (LOGGED_IN_STATE_PATTERN.test(segment)) {
        return true;
      }
    }
  }
  return false;
}

function responseMatcherMethod(step: Record<string, unknown>): string | undefined {
  return isNonEmptyString(step.method) ? step.method.trim().toUpperCase() : undefined;
}

function inlineResponseMatchersOverlap(
  left: Record<string, unknown>,
  right: Record<string, unknown>,
): boolean {
  const leftMethod = responseMatcherMethod(left);
  const rightMethod = responseMatcherMethod(right);
  if (leftMethod && rightMethod && leftMethod !== rightMethod) {
    return false;
  }
  const leftEquals = isNonEmptyString(left.url_equals) ? left.url_equals.trim() : undefined;
  const rightEquals = isNonEmptyString(right.url_equals) ? right.url_equals.trim() : undefined;
  const leftContains = isNonEmptyString(left.url_contains) ? left.url_contains.trim() : undefined;
  const rightContains = isNonEmptyString(right.url_contains) ? right.url_contains.trim() : undefined;
  const leftRegex = isNonEmptyString(left.url_regex) ? left.url_regex.trim() : undefined;
  const rightRegex = isNonEmptyString(right.url_regex) ? right.url_regex.trim() : undefined;
  if (leftEquals && rightEquals) {
    return leftEquals === rightEquals;
  }
  if (leftEquals && rightContains) {
    return leftEquals.includes(rightContains);
  }
  if (rightEquals && leftContains) {
    return rightEquals.includes(leftContains);
  }
  if (leftContains && rightContains) {
    return leftContains.includes(rightContains) || rightContains.includes(leftContains);
  }
  if (leftRegex || rightRegex) {
    if (leftRegex && rightRegex) {
      return leftRegex === rightRegex;
    }
    const sample = leftEquals ?? rightEquals ?? leftContains ?? rightContains;
    if (!sample) {
      return false;
    }
    try {
      return new RegExp((leftRegex ?? rightRegex) as string).test(sample);
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * 判断两个 expect_response 是否指向同一响应来源：相同 interface、声明接口与内联地址重叠、
 * 或内联地址匹配条件互相覆盖。用于跨步骤拦截同一响应的重复消费。
 */
function responseConsumptionOverlaps(
  left: Record<string, unknown>,
  right: Record<string, unknown>,
  captureInterfaces: readonly Record<string, unknown>[],
): boolean {
  const leftInterface = isNonEmptyString(left.interface) ? left.interface.trim() : undefined;
  const rightInterface = isNonEmptyString(right.interface) ? right.interface.trim() : undefined;
  if (leftInterface && rightInterface) {
    return leftInterface === rightInterface;
  }
  if (leftInterface || rightInterface) {
    const interfaceId = (leftInterface ?? rightInterface) as string;
    const inlineStep = leftInterface ? right : left;
    const declared = captureInterfaces.find((item) => item.id === interfaceId);
    return declared ? matchesDeclaredCaptureInterface(declared, inlineStep) : false;
  }
  return inlineResponseMatchersOverlap(left, right);
}

/**
 * G4 用例静态校验：契约 Schema、动作白名单、预期来源与追溯、预期覆盖与空断言、
 * 证据计划绑定、能力声明与写操作阶段限制。仅校验已规范化的 v1 用例。
 */
function validateReadOnlyStepFields(
  step: Record<string, unknown>,
  action: string,
  stepId: string,
  stepPath: string,
  caseId: string,
  errors: CaseStaticIssue[],
): void {
  for (const field of CAPABILITY_STEP_ONLY_FIELDS) {
    if (step[field] !== undefined) {
      push(
        errors,
        `${stepPath}.${field}`,
        'case_static_invalid',
        `用例 ${caseId} 的步骤 ${stepId} 为只读动作 ${action}，不得携带能力步骤专属字段 ${field}`,
      );
    }
  }
  for (const issue of validateStepRequiredFields(step, action, stepId)) {
    push(
      errors,
      issue.field ? `${stepPath}.${issue.field}` : stepPath,
      'case_static_invalid',
      `用例 ${caseId} 的${issue.message}`,
    );
  }
}

export function validateCasesStatic(
  cases: readonly TestCaseV1[],
  plan: TestPlan,
  options: StaticValidateOptions = {},
): CaseStaticValidationResult {
  const errors: CaseStaticIssue[] = [];
  if (cases.length === 0) {
    push(errors, '$.cases', 'case_static_invalid', '用例集为空，无法进入执行');
    return { passed: false, errors };
  }
  const traceability = options.traceability;
  const store = options.knowledgeStore ?? traceability?.knowledgeStore ?? null;
  const now = options.now ?? traceability?.now ?? new Date();
  const currentVersionRef = options.currentVersionRef ?? traceability?.currentVersionRef;
  const planPoints = new Map<string, TestPoint>();
  for (const point of plan.test_points ?? []) {
    if (typeof point?.test_point_id === 'string') {
      planPoints.set(point.test_point_id, point);
    }
  }
  const writePhaseIds = new Set<string>();
  for (const phase of plan.strategy?.phases ?? []) {
    if (phase?.phase === 'write_sandbox') {
      for (const pointId of phase.test_point_ids ?? []) {
        writePhaseIds.add(pointId);
      }
    }
  }
  const planAllowsWrite = writePhaseIds.size > 0 ||
    (plan.strategy?.phases ?? []).some((phase) => phase?.phase === 'write_sandbox');
  const capabilityEntries = new Map<string, CapabilityTableEntry>();
  for (const entry of options.capabilityTableEntries ?? []) {
    capabilityEntries.set(entry.capability, entry);
  }
  const capabilityKnown = new Set([
    ...registeredCapabilityNames(),
    ...(options.capabilityTable ?? []),
    ...capabilityEntries.keys(),
  ]);
  const capabilityTruth = (capability: string): boolean | undefined => {
    const entry = capabilityEntries.get(capability);
    if (entry !== undefined) {
      return entry.available;
    }
    return capabilityAvailability(capability) ?? CAPABILITY_TABLE_V1[capability]?.available;
  };
  const knowledgeIds = store ? collectKnowledgeIds(store) : null;

  const seenCaseIds = new Set<string>();
  const coveredTestPoints = new Set<string>();
  const checkRequirementIds = (
    ids: readonly string[],
    path: string,
    caseId: string,
  ): void => {
    if (!traceability) {
      return;
    }
    for (const id of ids) {
      const known =
        traceability.requirementRefs.has(id) ||
        traceability.acceptanceCriteria.has(id) ||
        matchesSet(id, traceability.requirementRefs);
      if (!known) {
        push(errors, path, 'case_static_invalid', `用例 ${caseId} 引用了未知需求：${id}`);
      }
    }
  };
  const checkKnowledgeRefs = (ids: readonly string[], path: string, caseId: string): void => {
    if (!knowledgeIds) {
      return;
    }
    for (const id of ids) {
      if (!knowledgeRefExists(id, knowledgeIds.ids)) {
        push(errors, path, 'case_static_invalid', `用例 ${caseId} 引用了未知知识条目：${id}`);
      }
    }
  };

  cases.forEach((candidate, index) => {
    const basePath = `$.cases[${index}]`;
    const schema = validateWithSchema('test-case-v1', candidate);
    for (const error of schema.errors) {
      push(
        errors,
        `${basePath}${error.path.replace(/^\$/, '')}`,
        'case_schema_invalid',
        error.message,
      );
    }
    const caseId = typeof candidate.id === 'string' ? candidate.id : `<${index}>`;
    if (seenCaseIds.has(caseId)) {
      push(errors, `${basePath}.id`, 'case_static_invalid', `用例 ID 重复：${caseId}`);
    }
    seenCaseIds.add(caseId);
    if (typeof candidate.plan_id === 'string' && candidate.plan_id !== plan.plan_id) {
      push(
        errors,
        `${basePath}.plan_id`,
        'case_static_invalid',
        `用例 plan_id 与当前计划不一致：${candidate.plan_id}`,
      );
    }

    const testPointIds = asStringArray(candidate.test_point_ids);
    if (testPointIds.length === 0) {
      push(
        errors,
        `${basePath}.test_point_ids`,
        'case_unknown_test_point',
        `用例未声明测试点：${caseId}`,
      );
    }
    for (const pointId of testPointIds) {
      coveredTestPoints.add(pointId);
      const syntheticAllowed =
        candidate.source?.kind === 'legacy_import' &&
        pointId === syntheticTestPointId(caseId) &&
        !planPoints.has(pointId);
      if (!planPoints.has(pointId) && !syntheticAllowed) {
        push(
          errors,
          `${basePath}.test_point_ids`,
          'case_unknown_test_point',
          `用例引用了计划之外的测试点：${pointId}`,
        );
      }
    }

    if (candidate.requirement_ids) {
      checkRequirementIds(candidate.requirement_ids, `${basePath}.requirement_ids`, caseId);
    }
    if (candidate.knowledge_refs) {
      checkKnowledgeRefs(candidate.knowledge_refs, `${basePath}.knowledge_refs`, caseId);
    }

    const steps = Array.isArray(candidate.steps) ? candidate.steps : [];
    const writeCase = isWriteCase(candidate);
    const cleanupSteps = Array.isArray(candidate.cleanup?.steps) ? candidate.cleanup.steps : [];
    const capture = resolveCaseCapture(candidate, options.projectCaptureResponse);
    const generatedCase = candidate.source?.kind === 'generated';
    const declaredCaptureIds = new Set(
      capture.interfaces
        .map((item) => (typeof item.id === 'string' ? item.id.trim() : ''))
        .filter((id) => id.length > 0),
    );
    const seenStepIds = new Set<string>();
    const stepById = new Map<string, CaseStepV1>();
    const mainStepIndexById = new Map<string, number>();
    const conditionalHandles = new Set<string>();
    const observedActions = new Set<string>();
    const consumedExpectResponses: Array<{ stepId: string; step: Record<string, unknown> }> = [];
    cleanupSteps.forEach((step, cleanupIndex) => {
      const stepPath = `${basePath}.cleanup.steps[${cleanupIndex}]`;
      const stepId = typeof step.id === 'string' ? step.id : '';
      if (stepId.length === 0) {
        push(errors, stepPath, 'case_static_invalid', `用例 ${caseId} 存在缺少 id 的清理步骤`);
      } else if (seenStepIds.has(stepId)) {
        push(errors, stepPath, 'case_static_invalid', `用例 ${caseId} 步骤 ID 重复：${stepId}`);
      } else {
        seenStepIds.add(stepId);
        stepById.set(stepId, step);
      }
      const action = typeof step.action === 'string' ? step.action : '';
      if (!writeCase && WRITE_CAPABILITY_ACTIONS.has(action)) {
        push(
          errors,
          stepPath,
          'case_write_not_allowed',
          `只读用例的清理步骤不得包含写动作：${action}`,
        );
      }
      if (!WRITE_CAPABILITY_ACTIONS.has(action)) {
        validateReadOnlyStepFields(
          step as unknown as Record<string, unknown>,
          action,
          stepId,
          stepPath,
          caseId,
          errors,
        );
      }
    });
    steps.forEach((step, stepIndex) => {
      const stepPath = `${basePath}.steps[${stepIndex}]`;
      const stepId = typeof step.id === 'string' ? step.id : '';
      if (stepId.length === 0) {
        push(errors, stepPath, 'case_static_invalid', `用例 ${caseId} 存在缺少 id 的步骤`);
      } else if (seenStepIds.has(stepId)) {
        push(errors, stepPath, 'case_static_invalid', `用例 ${caseId} 步骤 ID 重复：${stepId}`);
      } else {
        seenStepIds.add(stepId);
        stepById.set(stepId, step);
        mainStepIndexById.set(stepId, stepIndex);
        const stepRecord = step as unknown as Record<string, unknown>;
        if (stepRecord.expect_rejection !== undefined) {
          const rawHandle = stepRecord.handle;
          if (typeof rawHandle === 'string' && rawHandle.trim().length > 0) {
            conditionalHandles.add(rawHandle.trim());
          }
        }
      }
      const action = typeof step.action === 'string' ? step.action : '';
      if (writeCase) {
        if (action !== 'seed_data') {
          push(
            errors,
            stepPath,
            'case_static_invalid',
            `写用例 steps[] 只允许 seed_data 能力步骤：${action}`,
          );
        }
      } else if (WRITE_CAPABILITY_ACTIONS.has(action)) {
        push(
          errors,
          stepPath,
          'case_write_not_allowed',
          `只读用例不得包含写动作：${action}`,
        );
      } else if (!readOnlyActionAllowed(action)) {
        push(
          errors,
          stepPath,
          'case_action_unsupported',
          `用例 ${caseId} 使用了当前阶段不可用动作：${action}`,
        );
      }
      if (!WRITE_CAPABILITY_ACTIONS.has(action)) {
        validateReadOnlyStepFields(
          step as unknown as Record<string, unknown>,
          action,
          stepId,
          stepPath,
          caseId,
          errors,
        );
      }
      if (OBSERVATION_ACTIONS.has(action)) {
        observedActions.add(action);
      }
      if (action === 'assert_series_order') {
        const stepRecord = step as unknown as Record<string, unknown>;
        const order = stepRecord.order;
        const allowedOrders = ['asc', 'desc', 'non-increasing', 'non-decreasing'];
        if (typeof order !== 'string' || !allowedOrders.includes(order)) {
          push(
            errors,
            `${stepPath}.order`,
            'case_static_invalid',
            `步骤 ${stepId} 的 order 只支持 asc、desc、non-increasing、non-decreasing`,
          );
        }
        if (generatedCase) {
          const selector = stepRecord.selector;
          const trimmedSelector = typeof selector === 'string' ? selector.trim() : '';
          const looksLikeJsonPath =
            typeof selector !== 'string' ||
            trimmedSelector.length === 0 ||
            trimmedSelector.startsWith('$') ||
            trimmedSelector.includes('[]') ||
            /\[\d+\]/.test(trimmedSelector);
          if (looksLikeJsonPath) {
            push(
              errors,
              `${stepPath}.selector`,
              'case_static_invalid',
              `步骤 ${stepId} 的 assert_series_order.selector 必须是页面 DOM 的 CSS 选择器，不能使用 JSON 路径/接口字段：${String(selector)}`,
            );
          }
        }
      }
      if (action === 'expect_url' && generatedCase) {
        const equals = (step as unknown as Record<string, unknown>).equals;
        if (equals !== undefined && (typeof equals !== 'string' || !/^https?:\/\//i.test(equals.trim()))) {
          push(
            errors,
            `${stepPath}.equals`,
            'case_static_invalid',
            `步骤 ${stepId} 的 expect_url.equals 必须为完整 URL（含 http:// 或 https://）；路径匹配请使用 contains`,
          );
        }
      }
      if (
        generatedCase &&
        !writeCase &&
        stepWithoutEvidence(steps as unknown as Parameters<typeof stepWithoutEvidence>[0], stepIndex)
      ) {
        push(
          errors,
          stepPath,
          'case_static_invalid',
          `步骤 ${stepId} 为交互动作且其后没有观测断言（或紧跟另一交互动作）；需要登录态的用例请改用 action: login，或在每个交互步骤后紧跟 expect_* 观测断言`,
        );
      }
      if (
        generatedCase &&
        !writeCase &&
        (action === 'click' || action === 'click_link') &&
        isNonEmptyString((step as unknown as Record<string, unknown>).text) &&
        LOGOUT_ACTION_TEXT_PATTERN.test(
          String((step as unknown as Record<string, unknown>).text),
        )
      ) {
        push(
          errors,
          stepPath,
          'case_static_invalid',
          `步骤 ${stepId} 在只读用例中点击登出/退出动作：${String((step as unknown as Record<string, unknown>).text)}（只读守卫会拒绝；登出流程属已登记限制）`,
        );
      }
      if (action === 'expect_response') {
        if (generatedCase) {
          const stepRecord = step as unknown as Record<string, unknown>;
          const duplicate = consumedExpectResponses.find((item) =>
            responseConsumptionOverlaps(item.step, stepRecord, capture.interfaces),
          );
          if (duplicate) {
            push(
              errors,
              stepPath,
              'case_static_invalid',
              `步骤 ${stepId} 与步骤 ${duplicate.stepId} 重复消费同一捕获响应：同一捕获响应只能被一个 expect_response 断言消费（consume:true），多字段断言请拆分为独立用例并重新请求，或改用 http_get 分别回读`,
            );
          }
          consumedExpectResponses.push({ stepId, step: stepRecord });
        }
      }
      if (action === 'wait_for_response' || action === 'expect_response') {
        const stepRecord = step as unknown as Record<string, unknown>;
        const interfaceId = typeof stepRecord.interface === 'string' ? stepRecord.interface.trim() : '';
        if (capture.response === 'none') {
          push(
            errors,
            stepPath,
            'case_static_invalid',
            `用例 ${caseId} 步骤 ${stepId} 需要响应捕获，但捕获范围为 none`,
          );
        } else if (interfaceId) {
          if (!declaredCaptureIds.has(interfaceId)) {
            push(
              errors,
              `${stepPath}.interface`,
              'case_static_invalid',
              `步骤 ${stepId} 引用了未声明的捕获接口：${interfaceId}（需在用例 capture.interfaces 声明同 id 接口，或改用内联 url_contains/url_equals/url_regex）`,
            );
          }
        } else if (capture.response === 'declared') {
          const matched = capture.interfaces.some((item) => matchesDeclaredCaptureInterface(item, stepRecord));
          if (!matched) {
            push(
              errors,
              stepPath,
              'case_static_invalid',
              `步骤 ${stepId} 的内联地址未在 capture.interfaces 声明（默认只捕获声明接口）`,
            );
          }
        }
      }
      if (step.requirement_ids) {
        checkRequirementIds(step.requirement_ids, `${stepPath}.requirement_ids`, caseId);
      }
      if (step.knowledge_refs) {
        checkKnowledgeRefs(step.knowledge_refs, `${stepPath}.knowledge_refs`, caseId);
      }
    });
    const firstExpectRejectionIndex = steps.findIndex(
      (step) => (step as unknown as Record<string, unknown>).expect_rejection !== undefined,
    );
    if (observedActions.size === 0 && !writeCase) {
      push(errors, `${basePath}.steps`, 'case_empty_assertion', `用例 ${caseId} 不含任何断言或观测动作`);
    }

    const expectedItems = Array.isArray(candidate.expected_items) ? candidate.expected_items : [];
    if (expectedItems.length === 0) {
      push(
        errors,
        `${basePath}.expected_items`,
        'case_expected_item_without_source',
        `用例 ${caseId} 缺少 expected_items`,
      );
    }
    const itemIds = new Set<string>();
    expectedItems.forEach((item, itemIndex) => {
      const itemPath = `${basePath}.expected_items[${itemIndex}]`;
      const itemId = typeof item.id === 'string' ? item.id : `<${itemIndex}>`;
      if (typeof item.id !== 'string' || item.id.length === 0) {
        push(errors, itemPath, 'case_static_invalid', `用例 ${caseId} 的预期项缺少 id`);
      } else if (itemIds.has(item.id)) {
        push(errors, itemPath, 'case_static_invalid', `用例 ${caseId} 预期项 ID 重复：${item.id}`);
      }
      if (typeof item.id === 'string') {
        itemIds.add(item.id);
      }

      if (!isExpectedItemSource(item.source)) {
        push(
          errors,
          itemPath,
          'case_expected_item_without_source',
          `预期项缺少 source 或 ref：${itemId}`,
        );
      } else {
        const source = item.source;
        if (!EXPECTED_SOURCE_KINDS.has(source.kind)) {
          push(
            errors,
            `${itemPath}.source.kind`,
            'case_expected_item_without_source',
            `来源类型不合法：${source.kind}`,
          );
        } else if (source.kind === 'knowledge') {
          let check: ReturnType<typeof checkExpectedItemKnowledgeSource>;
          try {
            check = checkExpectedItemKnowledgeSource(source, store, {
              now,
              currentVersionRef,
            });
          } catch (error) {
            check = {
              allowed: false,
              reason_code: 'case_static_invalid',
              message: `知识资产无法读取：${error instanceof Error ? error.message : String(error)}`,
            };
          }
          if (!check.allowed) {
            push(
              errors,
              `${itemPath}.source`,
              check.reason_code === 'case_expected_item_without_source'
                ? 'case_expected_item_without_source'
                : 'case_static_invalid',
              check.message,
            );
          }
        } else if (source.kind === 'legacy_case') {
          const match = /^legacy_case:([^#]+)#(.+)$/.exec(source.ref);
          if (!match) {
            push(
              errors,
              `${itemPath}.source`,
              'case_expected_item_without_source',
              `legacy_case 来源格式不合法：${source.ref}`,
            );
          } else {
            const legacyId = match[1];
            const ownLegacy = candidate.source?.kind === 'legacy_import' && legacyId === caseId;
            if (candidate.source?.kind === 'legacy_import' && !ownLegacy) {
              push(
                errors,
                `${itemPath}.source`,
                'case_expected_item_without_source',
                `legacy_case 来源与当前用例不一致：${source.ref}`,
              );
            } else if (traceability && !ownLegacy) {
              const known =
                traceability.legacyCaseRefs.has(legacyId) ||
                traceability.legacyCaseRefs.has(`legacy_case:${legacyId}`);
              if (!known) {
                push(
                  errors,
                  `${itemPath}.source`,
                  'case_expected_item_without_source',
                  `legacy_case 来源无法在输入材料中找到：${source.ref}`,
                );
              }
            }
          }
        } else if (traceability) {
          const allowed = refSetForKind(source.kind, traceability);
          if (!matchesSet(source.ref, allowed)) {
            push(
              errors,
              `${itemPath}.source`,
              'case_expected_item_without_source',
              `预期来源无法在系统模型/需求/知识中找到：${source.ref}`,
            );
          }
        }
      }

      const evidenceTypes = asStringArray(item.evidence_type);
      if (evidenceTypes.length === 0) {
        push(
          errors,
          itemPath,
          'case_static_invalid',
          `预期项缺少 evidence_type：${itemId}`,
        );
      } else {
        for (const evidenceType of evidenceTypes) {
          if (!EVIDENCE_TYPE_SET.has(evidenceType)) {
            push(
              errors,
              `${itemPath}.evidence_type`,
              'case_static_invalid',
              `证据类型不合法：${evidenceType}`,
            );
          }
        }
        if (item.criterion === 'machine' && !evidenceTypes.some((type) => type !== 'manual')) {
          push(
            errors,
            `${itemPath}.evidence_type`,
            'case_static_invalid',
            `machine 预期项不能只依赖 manual 证据：${itemId}`,
          );
        }
        if (writeCase) {
          for (const evidenceType of evidenceTypes) {
            if (!WRITE_EVIDENCE_TYPES.has(evidenceType)) {
              push(
                errors,
                `${itemPath}.evidence_type`,
                'case_static_invalid',
                `写用例能力步骤只允许 data/api/screenshot/manual 证据类型：${evidenceType}`,
              );
            }
          }
        }
      }

      if (item.acceptance_criterion_ids && traceability && traceability.acceptanceCriteria.size > 0) {
        for (const criterionId of item.acceptance_criterion_ids) {
          if (!traceability.acceptanceCriteria.has(criterionId)) {
            push(
              errors,
              `${itemPath}.acceptance_criterion_ids`,
              'case_static_invalid',
              `预期项关联了未知验收标准：${criterionId}`,
            );
          }
        }
      }

      if (item.criterion === 'machine') {
        const stepIds = asStringArray(item.step_ids);
        const coveringSteps: CaseStepV1[] = [];
        for (const stepId of stepIds) {
          const step = stepById.get(stepId);
          if (!step) {
            push(
              errors,
              `${itemPath}.step_ids`,
              'case_static_invalid',
              `预期项 ${itemId} 的 step_ids 引用了不存在的步骤：${stepId}`,
            );
          } else {
            coveringSteps.push(step);
          }
        }
        for (const step of [...steps, ...cleanupSteps]) {
          if (asStringArray(step.covers).includes(item.id) && !coveringSteps.includes(step)) {
            coveringSteps.push(step);
          }
        }
        if (coveringSteps.length === 0) {
          push(
            errors,
            itemPath,
            'case_expected_item_uncovered',
            `machine 预期项未被任何断言/回读步骤覆盖：${itemId}`,
          );
        } else if (
          !coveringSteps.some((step) => {
            const action = typeof step.action === 'string' ? step.action : '';
            return writeCase
              ? action === 'seed_data'
              : OBSERVATION_ACTIONS.has(action);
          })
        ) {
          push(
            errors,
            itemPath,
            'case_empty_assertion',
            `machine 预期项缺少断言/回读步骤：${itemId}`,
          );
        }
      }
    });

    for (const step of [...steps, ...cleanupSteps]) {
      for (const covered of asStringArray(step.covers)) {
        if (!itemIds.has(covered)) {
          push(
            errors,
            `${basePath}.steps`,
            'case_static_invalid',
            `用例 ${caseId} 的步骤 ${String(step.id)} covers 引用了不存在的预期项：${covered}`,
          );
        }
      }
    }

    if (generatedCase && !writeCase) {
      const hasLoginIntent = steps.some((step) => {
        const record = step as unknown as Record<string, unknown>;
        if (record.action === 'login') {
          return true;
        }
        return (
          record.action === 'fill' &&
          typeof record.value_ref === 'string' &&
          record.value_ref.startsWith('env:')
        );
      });
      if (!hasLoginIntent) {
        const texts = [
          candidate.title,
          candidate.description,
          ...(Array.isArray(candidate.preconditions)
            ? candidate.preconditions.map((item) =>
                typeof item?.description === 'string' ? item.description : '',
              )
            : []),
          ...expectedItems.map((item) =>
            typeof item?.description === 'string' ? item.description : '',
          ),
          ...steps.map((step) => {
            const record = step as unknown as Record<string, unknown>;
            return typeof record.description === 'string' ? record.description : '';
          }),
        ].filter((text): text is string => typeof text === 'string' && text.length > 0);
        if (assumesPresetLoginState(texts)) {
          push(
            errors,
            `${basePath}.steps`,
            'case_static_invalid',
            `用例 ${caseId} 假设了预置登录会话或登录后状态但步骤中没有登录（action: login 或 env 凭据登录表单）；用例之间不共享登录态，请补充登录步骤`,
          );
        }
      }
    }

    const evidencePlan = candidate.evidence_plan;
    if (isRecord(evidencePlan) && Array.isArray(evidencePlan.items)) {
      const evidenceIds = new Set<string>();
      const requiredBindings = new Map<string, Set<string>>();
      const stepIndexById = new Map(
        [...steps, ...cleanupSteps].map((step, index) => [
          typeof step.id === 'string' ? step.id : '',
          index,
        ]),
      );
      const firstObservationIndex = steps.findIndex(
        (step) => typeof step.action === 'string' && OBSERVATION_ACTIONS.has(step.action),
      );
      const continueOnFailure = candidate.on_failure === 'continue_readonly';
      const expectedById = new Map(
        expectedItems
          .filter((item) => typeof item.id === 'string')
          .map((item) => [item.id as string, item] as const),
      );
      if (
        evidencePlan.min_completeness !== undefined &&
        (typeof evidencePlan.min_completeness !== 'number' ||
          !Number.isFinite(evidencePlan.min_completeness) ||
          evidencePlan.min_completeness < 0 ||
          evidencePlan.min_completeness > 1)
      ) {
        push(
          errors,
          `${basePath}.evidence_plan.min_completeness`,
          'case_static_invalid',
          'evidence_plan.min_completeness 必须在 0..1',
        );
      }
      evidencePlan.items.forEach((rawEvidence, evidenceIndex) => {
        const evidencePath = `${basePath}.evidence_plan.items[${evidenceIndex}]`;
        if (!isRecord(rawEvidence)) {
          push(errors, evidencePath, 'case_static_invalid', '证据项必须是对象');
          return;
        }
        const evidenceId = typeof rawEvidence.evidence_id === 'string' ? rawEvidence.evidence_id : '';
        if (evidenceId.length === 0) {
          push(errors, evidencePath, 'case_static_invalid', '证据项缺少 evidence_id');
        } else if (evidenceIds.has(evidenceId)) {
          push(errors, evidencePath, 'case_static_invalid', `证据项 ID 重复：${evidenceId}`);
        } else {
          evidenceIds.add(evidenceId);
        }
        if (typeof rawEvidence.type !== 'string' || !EVIDENCE_TYPE_SET.has(rawEvidence.type)) {
          push(errors, `${evidencePath}.type`, 'case_static_invalid', '证据类型不合法');
        }
        if (typeof rawEvidence.purpose !== 'string' || rawEvidence.purpose.trim().length === 0) {
          push(errors, `${evidencePath}.purpose`, 'case_static_invalid', '证据项缺少 purpose');
        }
        if (typeof rawEvidence.required !== 'boolean') {
          push(errors, `${evidencePath}.required`, 'case_static_invalid', '证据项 required 必须为布尔值');
        }
        const stepId = typeof rawEvidence.step_id === 'string' ? rawEvidence.step_id : '';
        const boundStep = stepById.get(stepId);
        if (!boundStep) {
          push(
            errors,
            `${evidencePath}.step_id`,
            'case_static_invalid',
            `证据项引用了不存在的步骤：${stepId}`,
          );
        }
        if (writeCase && firstExpectRejectionIndex >= 0) {
          const boundMainIndex = mainStepIndexById.get(stepId);
          if (boundMainIndex !== undefined && boundMainIndex > firstExpectRejectionIndex) {
            push(
              errors,
              `${evidencePath}.step_id`,
              'case_static_invalid',
              `写用例证据项 ${evidenceId} 不得绑定位于 expect_rejection 步骤之后的主步骤：${stepId}`,
            );
          }
        }
        const boundIds = new Set<string>();
        for (const expectedId of asStringArray(rawEvidence.expected_item_ids)) {
          if (!itemIds.has(expectedId)) {
            push(
              errors,
              `${evidencePath}.expected_item_ids`,
              'case_static_invalid',
              `证据项引用了不存在的预期项：${expectedId}`,
            );
          }
          boundIds.add(expectedId);
        }
        for (const covered of asStringArray(boundStep?.covers)) {
          boundIds.add(covered);
        }
        if (boundIds.size === 0) {
          push(
            errors,
            evidencePath,
            'case_static_invalid',
            `binding:${evidenceId}:no_expected_item`,
          );
        }
        const evidenceType = typeof rawEvidence.type === 'string' ? rawEvidence.type : '';
        const boundStepRecord = boundStep as unknown as Record<string, unknown> | undefined;
        const stepEvidence = isRecord(boundStepRecord?.evidence) ? boundStepRecord?.evidence : undefined;
        const stepEvidenceTypes = asStringArray(stepEvidence?.types);
        const boundStepAction = typeof boundStep?.action === 'string' ? boundStep.action : '';
        const writeEvidenceTypeRejected = writeCase && (evidenceType === 'dom' || evidenceType === 'file');
        if (
          boundStep &&
          typeof rawEvidence.type === 'string' &&
          EVIDENCE_TYPE_SET.has(rawEvidence.type) &&
          !writeEvidenceTypeRejected &&
          !isEvidenceTypeCompatibleWithStep(
            rawEvidence.type as Parameters<typeof isEvidenceTypeCompatibleWithStep>[0],
            boundStepAction,
            stepEvidenceTypes,
          )
        ) {
          push(
            errors,
            `${evidencePath}.type`,
            'case_static_invalid',
            `证据项 ${evidenceId} 的类型 ${evidenceType} 与绑定步骤 ${stepId} 的动作 ${boundStepAction} 不兼容`,
          );
        }
        if (writeCase && (evidenceType === 'dom' || evidenceType === 'file')) {
          push(
            errors,
            `${evidencePath}.type`,
            'case_static_invalid',
            `写用例能力步骤证据类型不允许 ${evidenceType}（仅允许 data/api/screenshot/manual）：${evidenceId}`,
          );
        }
        if (generatedCase && evidenceType === 'manual') {
          if (rawEvidence.required === true) {
            push(
              errors,
              `${evidencePath}.required`,
              'case_static_invalid',
              `证据项 ${evidenceId} 为 manual 类型，不得设为 required:true；机器可断言项必须使用可自动采集证据`,
            );
          }
          const boundToMachine = [...boundIds].some(
            (expectedId) => expectedById.get(expectedId)?.criterion !== 'manual',
          );
          if (boundToMachine) {
            push(
              errors,
              `${evidencePath}.expected_item_ids`,
              'case_static_invalid',
              `manual 证据只能绑定 manual 预期项：${evidenceId}`,
            );
          }
        } else if (writeCase && evidenceType === 'manual') {
          const boundToMachine = [...boundIds].some(
            (expectedId) => expectedById.get(expectedId)?.criterion !== 'manual',
          );
          if (boundToMachine) {
            push(
              errors,
              `${evidencePath}.expected_item_ids`,
              'case_static_invalid',
              `manual 证据只能绑定 manual 预期项：${evidenceId}`,
            );
          }
        }
        if (generatedCase && !writeCase && evidenceType === 'screenshot' && boundStep) {
          if (boundStepAction !== 'screenshot' && !stepEvidenceTypes.includes('screenshot')) {
            push(
              errors,
              `${evidencePath}.step_id`,
              'case_static_invalid',
              `截图证据项 ${evidenceId} 绑定的步骤 ${stepId} 未声明 screenshot 证据采集（需 action=screenshot 或在步骤 evidence.types 包含 screenshot）`,
            );
          }
        }
        if (generatedCase && !writeCase && evidenceType === 'api' && boundStep) {
          const apiActions = new Set(['http_get', 'wait_for_response', 'expect_response', 'http_request']);
          if (!apiActions.has(boundStepAction) && !stepEvidenceTypes.includes('api')) {
            push(
              errors,
              `${evidencePath}.step_id`,
              'case_static_invalid',
              `api 证据项 ${evidenceId} 绑定的步骤 ${stepId} 不产生接口证据（需绑定 http_get/wait_for_response/expect_response 或声明 evidence.types 含 api 的步骤）`,
            );
          }
        }
        if (generatedCase && !writeCase && boundStep && !continueOnFailure && firstObservationIndex >= 0) {
          const boundIndex = stepIndexById.get(stepId) ?? -1;
          if (evidenceType === 'screenshot' && boundStepAction === 'screenshot' && boundIndex > firstObservationIndex) {
            push(
              errors,
              `${evidencePath}.step_id`,
              'case_static_invalid',
              `截图证据项 ${evidenceId} 绑定在首个断言之后的独立截图步骤 ${stepId}；未设置 on_failure: continue_readonly 时前序断言失败会导致截图缺失，请设置 on_failure: continue_readonly 或改用断言步骤的 evidence.types 含 screenshot`,
            );
          }
          const earlierObservation = steps
            .slice(0, Math.max(0, boundIndex))
            .some((step) => {
              const action = typeof step.action === 'string' ? step.action : '';
              return OBSERVATION_ACTIONS.has(action) || action === 'http_get';
            });
          if (evidenceType === 'api' && rawEvidence.required === true && earlierObservation) {
            push(
              errors,
              `${evidencePath}.step_id`,
              'case_static_invalid',
              `必需接口证据项 ${evidenceId} 绑定在步骤 ${stepId}，其前存在断言步骤；未设置 on_failure: continue_readonly 时前序断言失败会导致该证据缺失，请设置 on_failure: continue_readonly 或把必需证据绑定到更早的 http_get 步骤`,
            );
          }
        }
        if (rawEvidence.required === true) {
          for (const bound of boundIds) {
            if (!requiredBindings.has(bound)) {
              requiredBindings.set(bound, new Set());
            }
            requiredBindings.get(bound)!.add(evidenceId);
          }
        }
      });
      for (const item of expectedItems) {
        if (item.criterion !== 'machine' || typeof item.id !== 'string') {
          continue;
        }
        if ((requiredBindings.get(item.id)?.size ?? 0) === 0) {
          push(
            errors,
            `${basePath}.evidence_plan`,
            'case_expected_item_uncovered',
            `machine 预期项缺少必需证据项绑定：${item.id}`,
          );
        }
      }
    }

    (candidate.requires ?? []).forEach((capability, capabilityIndex) => {
      if (!BUILTIN_CASE_CAPABILITIES.has(capability)) {
        push(
          errors,
          `${basePath}.requires[${capabilityIndex}]`,
          'case_capability_unknown',
          `requires 只接受内置 6 项用例能力：${capability}`,
        );
      }
    });
    const claims = Array.isArray(candidate.capability_claims) ? candidate.capability_claims : [];
    claims.forEach((claim, claimIndex) => {
      if (!isRecord(claim) || typeof claim.capability !== 'string') {
        push(errors, `${basePath}.capability_claims`, 'case_static_invalid', '能力声明缺 capability');
        return;
      }
      if (claim.capability === 'data_prepare_cleanup') {
        push(
          errors,
          `${basePath}.capability_claims[${claimIndex}]`,
          'case_static_invalid',
          'data_prepare_cleanup 仅作为 seed_data/cleanup_data 动作门控，不得写入 capability_claims',
        );
        return;
      }
      if (!capabilityKnown.has(claim.capability)) {
        push(
          errors,
          `${basePath}.capability_claims[${claimIndex}]`,
          'case_capability_unknown',
          `能力声明引用了未登记能力：${claim.capability}`,
        );
      }
      const truth = capabilityTruth(claim.capability);
      if (truth !== undefined && claim.available_at_design_time !== truth) {
        push(
          errors,
          `${basePath}.capability_claims[${claimIndex}]`,
          'case_static_invalid',
          `能力声明与能力注册表不一致：${claim.capability}`,
        );
      }
    });
    if (claims.length > 0 && (candidate.requires ?? []).length > 0) {
      const claimed = new Set(
        claims
          .filter(isRecord)
          .map((claim) => (typeof claim.capability === 'string' ? claim.capability : ''))
          .filter((name) => name.length > 0),
      );
      for (const capability of candidate.requires ?? []) {
        if (!claimed.has(capability)) {
          push(
            errors,
            `${basePath}.capability_claims`,
            'case_static_invalid',
            `能力声明未覆盖 requires：${capability}`,
          );
        }
      }
    }

    if (writeCase) {
      if (!planAllowsWrite) {
        push(
          errors,
          `${basePath}.write`,
          'case_write_not_allowed',
          `计划不含写阶段，不允许写用例：${caseId}`,
        );
      }
      for (const pointId of testPointIds) {
        const synthetic =
          candidate.source?.kind === 'legacy_import' &&
          pointId === syntheticTestPointId(caseId) &&
          !planPoints.has(pointId);
        if (synthetic) {
          if (!planAllowsWrite || !writePhaseIds.has(pointId)) {
            push(
              errors,
              `${basePath}.test_point_ids`,
              'case_write_not_allowed',
              `写用例测试点必须位于 write_sandbox 阶段：${pointId}`,
            );
          }
          continue;
        }
        const point = planPoints.get(pointId);
        if (point && point.needs_write !== true) {
          push(
            errors,
            `${basePath}.test_point_ids`,
            'case_write_not_allowed',
            `写用例只能来自 needs_write=true 的测试点：${pointId}`,
          );
        }
        if (point && !writePhaseIds.has(pointId)) {
          push(
            errors,
            `${basePath}.test_point_ids`,
            'case_write_not_allowed',
            `写用例测试点必须位于 write_sandbox 阶段：${pointId}`,
          );
        }
      }
      if (cleanupSteps.length === 0 || candidate.cleanup?.always_run !== true) {
        push(
          errors,
          `${basePath}.cleanup`,
          'case_static_invalid',
          `写用例缺少清理/恢复步骤：${caseId}`,
        );
      }
      if (!expectedItems.some((item) => item.criterion === 'machine')) {
        push(
          errors,
          `${basePath}.expected_items`,
          'case_static_invalid',
          `写用例至少需要 1 个 machine 预期项：${caseId}`,
        );
      }

      const declaredHandles = new Set<string>();
      const handleCapability = new Map<string, string>();
      const requiredClaimCapabilities = new Set<string>();
      const pushRuleIssues = (issues: CapabilityStepRuleIssue[]): void => {
        for (const issue of issues) {
          push(errors, issue.path, issue.code as CaseStaticIssueCode, issue.message);
        }
      };
      const validateInputAgainstEntry = (
        entry: CapabilityTableEntry | undefined,
        capabilityId: string,
        rawInput: unknown,
        path: string,
      ): void => {
        if (!entry || entry.effect === undefined || entry.available !== true) {
          if (rawInput !== undefined && !isRecord(rawInput)) {
            push(errors, path, 'case_static_invalid', '能力步骤 input 必须是对象');
          }
          return;
        }
        pushRuleIssues(validateCapabilityStepInput(entry.inputs ?? {}, capabilityId, rawInput, path));
      };
      const validateExpectRejection = (value: unknown, path: string): void => {
        if (!isRecord(value)) {
          push(errors, path, 'case_static_invalid', 'expect_rejection 必须是对象');
          return;
        }
        const status = value.status;
        if (
          !Array.isArray(status) ||
          status.length === 0 ||
          status.some(
            (code) => typeof code !== 'number' || !Number.isInteger(code) || code < 400 || code > 499,
          )
        ) {
          push(
            errors,
            `${path}.status`,
            'case_static_invalid',
            'expect_rejection.status 必须是非空数组且每项为 400–499 整数',
          );
        }
        if (value.body_contains !== undefined && !isNonEmptyString(value.body_contains)) {
          push(
            errors,
            `${path}.body_contains`,
            'case_static_invalid',
            'expect_rejection.body_contains 必须是非空字符串',
          );
        }
      };
      steps.forEach((step, stepIndex) => {
        const stepPath = `${basePath}.steps[${stepIndex}]`;
        const record = step as unknown as Record<string, unknown>;
        if (typeof step.action !== 'string' || step.action !== 'seed_data') {
          return;
        }
        const capabilityId = isNonEmptyString(record.capability) ? record.capability.trim() : '';
        if (!capabilityId) {
          push(
            errors,
            `${stepPath}.capability`,
            'case_static_invalid',
            `写用例 seed_data 步骤缺少 capability：${String(step.id)}`,
          );
        }
        const entry = capabilityId ? capabilityEntries.get(capabilityId) : undefined;
        if (capabilityId && (!entry || entry.available !== true || entry.effect === undefined)) {
          push(
            errors,
            `${stepPath}.capability`,
            'case_capability_unknown',
            `写用例引用了未登记或不可用的能力：${capabilityId}`,
          );
        }
        const effect = entry?.effect;
        const reversible = entry?.reversible;
        validateInputAgainstEntry(entry, capabilityId, record.input, `${stepPath}.input`);
        pushRuleIssues(
          validateCapabilityStepTemplates(record.input, `${stepPath}.input`, declaredHandles),
        );
        pushRuleIssues(
          validateCapabilityStepTemplates(record.expect, `${stepPath}.expect`, declaredHandles),
        );
        pushRuleIssues(
          validateCapabilityStepTemplates(
            record.idempotency_key,
            `${stepPath}.idempotency_key`,
            declaredHandles,
          ),
        );
        if (record.idempotency_key !== undefined && !isNonEmptyString(record.idempotency_key)) {
          push(
            errors,
            `${stepPath}.idempotency_key`,
            'case_static_invalid',
            'idempotency_key 必须是非空字符串',
          );
        }
        const rawHandle = record.handle;
        const handle = isNonEmptyString(rawHandle) ? rawHandle.trim() : undefined;
        if (rawHandle !== undefined) {
          if (!handle || !HANDLE_PATTERN.test(handle) || RESERVED_HANDLES.has(handle)) {
            push(
              errors,
              `${stepPath}.handle`,
              'case_static_invalid',
              `步骤 ${String(step.id)} 的 handle 不合法或为保留字：${String(rawHandle)}`,
            );
          } else if (effect === 'read') {
            push(
              errors,
              `${stepPath}.handle`,
              'case_static_invalid',
              `只读能力步骤禁止声明 handle：${String(step.id)}`,
            );
          } else if (declaredHandles.has(handle)) {
            push(
              errors,
              `${stepPath}.handle`,
              'case_static_invalid',
              `句柄重复声明：${handle}`,
            );
          } else {
            declaredHandles.add(handle);
            if (capabilityId) {
              handleCapability.set(handle, capabilityId);
            }
          }
        }
        const stepEvidence = isRecord(record.evidence) ? record.evidence : undefined;
        for (const type of asStringArray(stepEvidence?.types)) {
          if (type !== 'data' && type !== 'api' && type !== 'screenshot') {
            push(
              errors,
              `${stepPath}.evidence.types`,
              'case_static_invalid',
              `写用例能力步骤 evidence.types 只允许 data/api/screenshot：${type}`,
            );
          }
        }
        if (effect === 'read') {
          if (record.expect_rejection !== undefined) {
            push(
              errors,
              `${stepPath}.expect_rejection`,
              'case_static_invalid',
              `expect_rejection 仅写能力步骤可用：${String(step.id)}`,
            );
          }
          const expectValidation = validateCapabilityStepExpect(record.expect, `${stepPath}.expect`);
          pushRuleIssues(expectValidation.issues);
          if (record.expect === undefined && entry?.readback?.declared !== true) {
            push(
              errors,
              `${stepPath}.expect`,
              'case_empty_assertion',
              `只读能力步骤既无 expect 且能力未声明 readback，无法产生断言：${String(step.id)}`,
            );
          }
          return;
        }
        if (effect === 'write' || effect === 'destructive') {
          if (reversible !== 'none' && !handle) {
            push(
              errors,
              `${stepPath}.handle`,
              'case_static_invalid',
              `reversible=${String(reversible)} 的写能力步骤必须声明 handle：${String(step.id)}`,
            );
          }
          if (record.expect !== undefined) {
            push(
              errors,
              `${stepPath}.expect`,
              'case_static_invalid',
              `写能力步骤不得声明 expect：${String(step.id)}`,
            );
          }
          if (record.expect_rejection !== undefined) {
            validateExpectRejection(record.expect_rejection, `${stepPath}.expect_rejection`);
          }
          if (capabilityId) {
            requiredClaimCapabilities.add(capabilityId);
          }
        }
      });
      const cleanupHandles = new Set<string>();
      cleanupSteps.forEach((step, cleanupIndex) => {
        const stepPath = `${basePath}.cleanup.steps[${cleanupIndex}]`;
        const record = step as unknown as Record<string, unknown>;
        const action = typeof step.action === 'string' ? step.action : '';
        if (action !== 'cleanup_data' && action !== 'seed_data') {
          push(
            errors,
            stepPath,
            'case_static_invalid',
            `写用例 cleanup.steps 只允许 cleanup_data 或只读 seed_data 回读：${action}`,
          );
          return;
        }
        if (step.requirement_ids) {
          checkRequirementIds(step.requirement_ids, `${stepPath}.requirement_ids`, caseId);
        }
        if (step.knowledge_refs) {
          checkKnowledgeRefs(step.knowledge_refs, `${stepPath}.knowledge_refs`, caseId);
        }
        if (record.expect_rejection !== undefined) {
          push(
            errors,
            `${stepPath}.expect_rejection`,
            'case_static_invalid',
            `清理阶段步骤不得声明 expect_rejection：${String(step.id)}`,
          );
        }
        pushRuleIssues(
          validateCapabilityStepTemplates(record.input, `${stepPath}.input`, declaredHandles),
        );
        if (action === 'cleanup_data') {
          if (record.capability !== undefined && !isNonEmptyString(record.capability)) {
            push(errors, `${stepPath}.capability`, 'case_static_invalid', 'cleanup_data 的 capability 必须是非空字符串');
          }
          if (record.expect !== undefined) {
            push(errors, `${stepPath}.expect`, 'case_static_invalid', `清理能力步骤不得声明 expect：${String(step.id)}`);
          }
          if (record.idempotency_key !== undefined) {
            push(
              errors,
              `${stepPath}.idempotency_key`,
              'case_static_invalid',
              `cleanup_data 步骤不得声明 idempotency_key：${String(step.id)}`,
            );
          }
          if (record.input !== undefined && !isRecord(record.input)) {
            push(errors, `${stepPath}.input`, 'case_static_invalid', '能力步骤 input 必须是对象');
          }
          const rawHandle = record.handle;
          const handle = isNonEmptyString(rawHandle) ? rawHandle.trim() : undefined;
          if (!handle) {
            push(
              errors,
              `${stepPath}.handle`,
              'case_static_invalid',
              `cleanup_data 必须声明 handle：${String(step.id)}`,
            );
            return;
          }
          if (!declaredHandles.has(handle)) {
            push(
              errors,
              `${stepPath}.handle`,
              'case_static_invalid',
              `cleanup_data 引用了未声明句柄：${handle}`,
            );
            return;
          }
          if (cleanupHandles.has(handle)) {
            push(
              errors,
              `${stepPath}.handle`,
              'case_static_invalid',
              `同一句柄只允许声明一次 cleanup_data：${handle}`,
            );
          } else {
            cleanupHandles.add(handle);
          }
          const capabilityId = isNonEmptyString(record.capability) ? record.capability.trim() : undefined;
          if (capabilityId !== undefined) {
            const entry = capabilityEntries.get(capabilityId);
            if (!entry || entry.available !== true || entry.effect === undefined) {
              push(
                errors,
                `${stepPath}.capability`,
                'case_capability_unknown',
                `cleanup_data 引用了未登记或不可用的能力：${capabilityId}`,
              );
            } else {
              const handleCap = handleCapability.get(handle);
              if (handleCap !== undefined && handleCap !== capabilityId) {
                push(
                  errors,
                  `${stepPath}.capability`,
                  'case_static_invalid',
                  `cleanup_data 的 capability 必须等于被清理句柄的能力：${capabilityId} ≠ ${handleCap}`,
                );
              }
            }
          }
          return;
        }
        const capabilityId = isNonEmptyString(record.capability) ? record.capability.trim() : '';
        if (!capabilityId) {
          push(
            errors,
            `${stepPath}.capability`,
            'case_static_invalid',
            `cleanup.steps 的只读 seed_data 回读缺少 capability：${String(step.id)}`,
          );
        }
        const entry = capabilityId ? capabilityEntries.get(capabilityId) : undefined;
        if (capabilityId && (!entry || entry.available !== true || entry.effect === undefined)) {
          push(
            errors,
            `${stepPath}.capability`,
            'case_capability_unknown',
            `cleanup 回读引用了未登记或不可用的能力：${capabilityId}`,
          );
        } else if (entry && entry.effect !== 'read') {
          push(
            errors,
            `${stepPath}.capability`,
            'case_static_invalid',
            `cleanup 中不得发起写：seed_data 只允许 effect=read 能力：${capabilityId}`,
          );
        }
        validateInputAgainstEntry(entry, capabilityId, record.input, `${stepPath}.input`);
        pushRuleIssues(
          validateCapabilityStepTemplates(record.expect, `${stepPath}.expect`, declaredHandles),
        );
        pushRuleIssues(
          validateCapabilityStepTemplates(
            record.idempotency_key,
            `${stepPath}.idempotency_key`,
            declaredHandles,
          ),
        );
        if (record.idempotency_key !== undefined && !isNonEmptyString(record.idempotency_key)) {
          push(
            errors,
            `${stepPath}.idempotency_key`,
            'case_static_invalid',
            'idempotency_key 必须是非空字符串',
          );
        }
        if (record.handle !== undefined) {
          push(
            errors,
            `${stepPath}.handle`,
            'case_static_invalid',
            `只读能力步骤禁止声明 handle：${String(step.id)}`,
          );
        }
        const expectValidation = validateCapabilityStepExpect(record.expect, `${stepPath}.expect`);
        pushRuleIssues(expectValidation.issues);
        if (
          record.expect === undefined &&
          entry !== undefined &&
          entry.effect === 'read' &&
          entry.readback?.declared !== true
        ) {
          push(
            errors,
            `${stepPath}.expect`,
            'case_empty_assertion',
            `只读能力步骤既无 expect 且能力未声明 readback，无法产生断言：${String(step.id)}`,
          );
        }
      });
      const hasCleanupReadback = cleanupSteps.some((step) => {
        const record = step as unknown as Record<string, unknown>;
        if (record.action !== 'seed_data') {
          return false;
        }
        const capabilityId = isNonEmptyString(record.capability) ? record.capability.trim() : '';
        const entry = capabilityId ? capabilityEntries.get(capabilityId) : undefined;
        if (!entry || entry.available !== true || entry.effect !== 'read') {
          return false;
        }
        for (const root of capabilityStepTemplateRoots(record.input)) {
          if (conditionalHandles.has(root)) {
            return false;
          }
        }
        return true;
      });
      if (!hasCleanupReadback) {
        push(
          errors,
          `${basePath}.cleanup.steps`,
          'case_static_invalid',
          `写用例 cleanup.steps 必须至少包含 1 个只读能力回读步骤（action: seed_data 且能力 effect=read，且不得仅依赖 expect_rejection 条件句柄）：${caseId}`,
        );
      }
      const claimedCapabilities = new Set(
        claims
          .filter(isRecord)
          .map((claim) => (typeof claim.capability === 'string' ? claim.capability : ''))
          .filter((name) => name.length > 0),
      );
      for (const capability of requiredClaimCapabilities) {
        if (!claimedCapabilities.has(capability)) {
          push(
            errors,
            `${basePath}.capability_claims`,
            'case_static_invalid',
            `capability_claims 未覆盖写能力：${capability}`,
          );
        }
      }
    }
  });

  if (options.requiredTestPointIds) {
    for (const pointId of options.requiredTestPointIds) {
      if (!coveredTestPoints.has(pointId)) {
        push(
          errors,
          '$.cases',
          'case_expected_item_uncovered',
          `选中测试点未被任何用例覆盖：${pointId}`,
        );
      }
    }
  }

  return { passed: errors.length === 0, errors };
}
