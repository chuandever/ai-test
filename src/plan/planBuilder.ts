import { buildBrainRequest, type BuildBrainRequestInput } from '../brain/contextBuilder.js';
import { capabilityStepContractText } from '../core/capabilityStepRules.js';
import { SCHEMA_IDS } from '../contracts/constants.js';
import { canonicalJson, loadSchema, sha256Hex, shortHash8 } from '../contracts/loader.js';
import type {
  ConfigV1,
  Gap,
  InputBundle,
  QuestionV1,
  SystemModel,
  TestPlan,
  TestPoint,
} from '../contracts/types.js';
import { buildCapabilityTable, capabilityAvailability, type CapabilityTableView } from './capability.js';
import { isExcludedTestPoint } from './coverage.js';
import {
  DEFAULT_HIGH_RISK_THRESHOLD,
  RISK_FORMULA,
  buildCoverageTargets,
  collectModelRisks,
  executionModeAllowsWrite,
  highRiskPoints,
  mergeCoverageTargets,
  normalizeScope,
  priorityForRisk,
} from './risk.js';

type JsonRecord = Record<string, unknown>;

const PHASES = ['readonly', 'write_sandbox', 'api_data', 'visual_a11y'] as const;
type StrategyPhase = (typeof PHASES)[number];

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
  return value.filter((item): item is string => typeof item === 'string' && item.length > 0);
}

function isIsoTimestamp(value: unknown): value is string {
  return typeof value === 'string' && !Number.isNaN(Date.parse(value));
}

function cloneRecord(value: unknown): JsonRecord {
  return isRecord(value) ? (structuredClone(value) as JsonRecord) : {};
}

function clampNumber(value: unknown, fallback: number, min: number, max: number): number {
  const base = typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  return Math.min(max, Math.max(min, base));
}

function capNumber(value: unknown, fallback: number, max: number): number {
  const base = typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  return Math.min(max, Math.max(0, Math.floor(base)));
}

function capDecimal(value: unknown, fallback: number, max: number): number {
  const base = typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  return Math.min(max, Math.max(0, base));
}

export interface PlanBuildContext {
  bundle: InputBundle;
  model: SystemModel;
  taskId: string;
  config: ConfigV1;
  now: Date;
  capabilityTable?: CapabilityTableView;
}

export interface NormalizePlanOptions extends PlanBuildContext {
  topQuestions?: readonly QuestionV1[];
  topGaps?: readonly Gap[];
}

/** 构造 Brain plan 输出 Schema：TestPlan + questions + gaps。 */
export function buildPlanOutputSchema(): { schema_id: string; json_schema: Record<string, unknown> } {
  const planSchema = loadSchema('test-plan');
  const modelSchema = loadSchema('system-model');
  const planDefs = isRecord(planSchema.$defs) ? planSchema.$defs : {};
  const modelDefs = isRecord(modelSchema.$defs) ? modelSchema.$defs : {};
  return {
    schema_id: `${SCHEMA_IDS.brainResponse}#plan`,
    json_schema: {
      type: 'object',
      required: ['test_plan', 'questions', 'gaps'],
      properties: {
        test_plan: {
          type: 'object',
          required: Array.isArray(planSchema.required) ? planSchema.required : [],
          properties: isRecord(planSchema.properties) ? planSchema.properties : {},
        },
        questions: { type: 'array', items: { $ref: '#/$defs/question' } },
        gaps: { type: 'array', items: { $ref: '#/$defs/gap' } },
      },
      $defs: {
        ...planDefs,
        ...(isRecord(modelDefs.gap) ? { gap: modelDefs.gap } : {}),
      },
    },
  };
}

/** 组装 Brain plan 上下文：系统模型、任务目标、验收标准、预算上限、能力表与风险摘要。 */
export function buildPlanContext(context: PlanBuildContext): Record<string, unknown> {
  const capabilityTable = context.capabilityTable ?? buildCapabilityTable(context.bundle);
  const writeAllowed = executionModeAllowsWrite(context.bundle);
  const risks = collectModelRisks(context.model);
  const acceptanceCriteria = context.bundle.task?.acceptance_criteria ?? [];
  const highRisk = highRiskPoints(risks);
  const budgetMax = context.config.brain.budget;
  const orchestratorBudget = context.config.orchestrator.budgets;
  return {
    objective: '基于系统模型产出风险驱动的测试计划',
    task_goal: context.bundle.task?.goal ?? '',
    scope: context.bundle.task?.scope ?? { in_scope: [], out_of_scope: [] },
    acceptance_criteria: acceptanceCriteria,
    budgets: {
      brain_calls: budgetMax.max_calls_per_task,
      tokens: budgetMax.max_tokens_per_task,
      cost_usd: budgetMax.max_cost_usd_per_task,
      seconds: orchestratorBudget.max_seconds_per_task,
      pages: orchestratorBudget.max_pages,
      writes: orchestratorBudget.max_writes,
      cases: orchestratorBudget.max_cases,
      retries_per_step: context.config.orchestrator.retry.step_retries,
    },
    capability_table: capabilityTable.entries,
    execution_mode: context.bundle.task?.execution_mode ?? 'readonly',
    execution_guidance: {
      execution_mode: context.bundle.task?.execution_mode ?? 'readonly',
      write_allowed: writeAllowed,
      rule: `execution_mode=readonly 时不得规划任何 needs_write=true 的测试点或 write_sandbox 阶段，也不得包含写操作探测（包括空输入保存、越权编辑、删除后回读等需要发起写请求的测试点）；写场景只能通过只读 GET / 页面展示观察。只有 execution_mode 为 readonly_then_write 或 full 时才允许 needs_write=true 且必须放入 write_sandbox 阶段。相位不变量：write_sandbox 阶段仅包含 needs_write=true 测试点；非写阶段（readonly/api_data/visual_a11y）仅包含 needs_write=false 测试点；needs_write=true 仅在 execution_mode 允许写时规划。若某验收标准与 execution_mode 冲突或依赖不可用能力，不要提 blocking=true 的问题；改用 default 自行决断并把该测试点标记为 out_of_scope_reason 或写入非阻塞 gaps，只规划当前能力可执行的部分。blocking=true 的问题会阻塞任务且无法自动答复。\n${capabilityStepContractText()}`,
    },
    output_guidance: {
      rule: '可选字段缺省时省略字段而不是写 null（如 gaps[].question_id）；test_points[].oracle.source_refs 只能引用 system_model.sources[].ref_id 或输入材料中 legacy_case 的引用，不要填写 AC-1 等验收标准 ID（验收标准关联请填 test_points[].acceptance_criterion_ids），也不要使用 ctx:* 等占位引用。',
    },
    capability_guidance: {
      rule: `${writeAllowed
        ? 'capability_requirements 只能填写 capability_table 中列出的 capability 名称，不得编造能力名。普通浏览器只读操作与 GET 接口回读不需要声明任何能力：http_get 是既有只读动作（status/json_path/equals/contains/min_length），校验 GET /api/* 请使用 http_get，不要声明 api_data_assert（该能力只对应 http_request/assert_json/assert_data 扩展动作且当前不可用）。available=false 的能力不要作为测试点的能力需求（否则用例执行前会被判 blocked）。execution_mode=readonly_then_write 或 full 时可规划 needs_write=true 测试点与 write_sandbox 阶段；capability_requirements 可引用 capability_table 中 available=true 的项目写能力 ID（项目 capabilities/ 定义），不得引用 available=false 或未登记名称；write_sandbox 测试点应把该测试点写用例会使用的项目能力全部列入 capability_requirements。data_prepare_cleanup 仅作为写用例 seed_data/cleanup_data 动作门控，不写入 requires 或 capability_claims；requires 仅接受内置 6 项用例能力。'
        : 'capability_requirements 只能填写 capability_table 中列出的 capability 名称，不得编造能力名。普通浏览器只读操作与 GET 接口回读不需要声明任何能力：http_get 是既有只读动作（status/json_path/equals/contains/min_length），校验 GET /api/* 请使用 http_get，不要声明 api_data_assert（该能力只对应 http_request/assert_json/assert_data 扩展动作且当前不可用）。available=false 的能力不要作为测试点的能力需求（否则用例执行前会被判 blocked）。execution_mode=readonly 时不得规划 needs_write=true 测试点或 write_sandbox 阶段，capability_requirements 不得引用写能力。data_prepare_cleanup 仅作为写用例 seed_data/cleanup_data 动作门控，不写入 requires。'} plan 的 capability_requirements 含项目读能力时仅表示计划/能力可见性，不改写只读批次的表达方式：非写批次（readonly/api_data/visual_a11y）的 design 仍使用只读动作表达读能力（http_get/http_request 配 path/url 与 expect），不得因读能力出现在 capability_requirements 中而在只读批次生成 seed_data/cleanup_data 能力步骤或给只读动作附加 capability/input/handle/expect_rejection/idempotency_key。\n${capabilityStepContractText()}\n相位规则：write_sandbox 阶段仅包含 needs_write=true 测试点；非写阶段（readonly/api_data/visual_a11y）仅包含 needs_write=false 测试点；needs_write=true 仅在 execution_mode 允许写时规划；write_sandbox 测试点的 capability_requirements 应列全该测试点写用例将使用的项目写能力。`,
      available_capabilities: capabilityTable.entries
        .filter((entry) => entry.available)
        .map((entry) => entry.capability),
      capability_step_rule: capabilityStepContractText(),
    },
    coverage_targets: buildCoverageTargets(acceptanceCriteria),
    risk_scale: '1..5',
    risk_formula: RISK_FORMULA,
    high_risk_threshold: DEFAULT_HIGH_RISK_THRESHOLD,
    risk_points: risks,
    high_risk_points: highRisk,
    system_model: context.model,
    ...(context.bundle.project?.name ? { system_name: context.bundle.project.name } : {}),
    task_id: context.taskId,
    language: context.bundle.task?.delivery?.language ?? context.bundle.project?.language ?? 'zh-CN',
  };
}

export function buildPlanRequest(input: NormalizePlanOptions, options: { promptVersion?: string } = {}): ReturnType<typeof buildBrainRequest> {
  const context = buildPlanContext(input);
  const output = buildPlanOutputSchema();
  const requestInput: BuildBrainRequestInput = {
    task: 'plan',
    context,
    output,
    prompt_version: options.promptVersion ?? input.config.brain.prompt_version ?? 'brain.v1',
    language: input.bundle.task?.delivery?.language ?? input.bundle.project?.language ?? 'zh-CN',
    metadata: { correlation_id: input.taskId },
    now: input.now,
    seed: `${input.taskId}:plan`,
  };
  return buildBrainRequest(requestInput);
}

function normalizeStrategyPhases(
  raw: unknown,
  points: readonly TestPoint[],
  writeAllowed: boolean,
): TestPlan['strategy']['phases'] {
  const order: StrategyPhase[] = [];
  const idsByPhase = new Map<StrategyPhase, string[]>();
  const seen = new Set<string>();
  const pointById = new Map(points.map((point) => [point.test_point_id, point]));
  const excludedIds = new Set(
    points.filter((point) => isExcludedTestPoint(point)).map((point) => point.test_point_id),
  );
  const targetPhaseFor = (point: TestPoint, rawPhase: StrategyPhase | undefined): StrategyPhase => {
    if (point.needs_write === true) {
      if (writeAllowed) {
        return 'write_sandbox';
      }
      return rawPhase ?? 'write_sandbox';
    }
    return rawPhase === undefined || rawPhase === 'write_sandbox' ? 'readonly' : rawPhase;
  };
  const add = (phase: StrategyPhase, pointId: string): void => {
    if (seen.has(pointId) || excludedIds.has(pointId) || !pointById.has(pointId)) {
      return;
    }
    if (!idsByPhase.has(phase)) {
      order.push(phase);
      idsByPhase.set(phase, []);
    }
    idsByPhase.get(phase)!.push(pointId);
    seen.add(pointId);
  };
  if (Array.isArray(raw)) {
    for (const entry of raw) {
      if (!isRecord(entry) || typeof entry.phase !== 'string') {
        continue;
      }
      if (!(PHASES as readonly string[]).includes(entry.phase)) {
        continue;
      }
      for (const pointId of asStringArray(entry.test_point_ids)) {
        const point = pointById.get(pointId);
        if (!point) {
          continue;
        }
        add(targetPhaseFor(point, entry.phase as StrategyPhase), pointId);
      }
    }
  }
  for (const point of points) {
    if (seen.has(point.test_point_id) || isExcludedTestPoint(point)) {
      continue;
    }
    add(targetPhaseFor(point, undefined), point.test_point_id);
  }
  return order
    .map((phase) => ({ phase, test_point_ids: idsByPhase.get(phase) ?? [] }))
    .filter((entry) => entry.test_point_ids.length > 0);
}

function normalizeCapabilityPlan(
  raw: unknown,
  points: readonly TestPoint[],
  capabilityTable?: CapabilityTableView,
): TestPlan['capability_plan'] {
  const entries = new Map<string, JsonRecord>();
  const rawRequired = isRecord(raw) && Array.isArray(raw.required) ? raw.required : [];
  for (const entry of rawRequired) {
    if (!isRecord(entry)) {
      continue;
    }
    const capability = asString(entry.capability);
    if (!capability) {
      continue;
    }
    const pointIds = new Set(asStringArray(entry.test_point_ids));
    entries.set(capability, {
      ...entry,
      capability,
      test_point_ids: [...pointIds],
      fallback:
        entry.fallback === 'blocked' || entry.fallback === 'manual' || entry.fallback === 'skip'
          ? entry.fallback
          : 'blocked',
    });
  }
  for (const point of points) {
    for (const capability of point.capability_requirements ?? []) {
      if (typeof capability !== 'string' || capability.length === 0) {
        continue;
      }
      if (!entries.has(capability)) {
        entries.set(capability, {
          capability,
          fallback: 'blocked',
          test_point_ids: [],
        });
      }
      const entry = entries.get(capability)!;
      const pointIds = new Set(asStringArray(entry.test_point_ids));
      pointIds.add(point.test_point_id);
      entry.test_point_ids = [...pointIds];
    }
  }
  const required = [...entries.values()].map((entry) => {
    const truth = capabilityAvailability(String(entry.capability), capabilityTable);
    return {
      capability: String(entry.capability),
      available: truth ?? false,
      fallback: entry.fallback,
      test_point_ids: asStringArray(entry.test_point_ids),
    };
  });
  return { required };
}

function normalizeBudgets(raw: unknown, config: ConfigV1): JsonRecord {
  const record = isRecord(raw) ? raw : {};
  const brain = config.brain.budget;
  const orchestrator = config.orchestrator.budgets;
  const retryMax = Math.max(0, config.orchestrator.retry.step_retries);
  return {
    brain_calls: capNumber(record.brain_calls, brain.max_calls_per_task, brain.max_calls_per_task),
    tokens: capNumber(record.tokens, brain.max_tokens_per_task, brain.max_tokens_per_task),
    cost_usd: capDecimal(record.cost_usd, brain.max_cost_usd_per_task, brain.max_cost_usd_per_task),
    seconds: capNumber(record.seconds, orchestrator.max_seconds_per_task, orchestrator.max_seconds_per_task),
    pages: capNumber(record.pages, orchestrator.max_pages, orchestrator.max_pages),
    writes: capNumber(record.writes, 0, orchestrator.max_writes),
    cases: capNumber(record.cases, orchestrator.max_cases, orchestrator.max_cases),
    retries_per_step: capNumber(record.retries_per_step, retryMax, retryMax),
  };
}

function normalizeGates(
  raw: unknown,
  config: ConfigV1,
  autonomy: 'L1' | 'L2' | 'L3',
  hasWritePoint: boolean,
): JsonRecord {
  const record = isRecord(raw) ? raw : {};
  const policy = isRecord(record.evidence_policy) ? record.evidence_policy : {};
  const defaults = config.orchestrator.gates;
  return {
    require_human_confirmation:
      typeof record.require_human_confirmation === 'boolean'
        ? record.require_human_confirmation
        : autonomy !== 'L3',
    require_write_authorization:
      typeof record.require_write_authorization === 'boolean'
        ? record.require_write_authorization
        : autonomy === 'L1' || hasWritePoint || autonomy === 'L2',
    evidence_policy: {
      expected_source_coverage: clampNumber(
        policy.expected_source_coverage,
        defaults.expected_source_coverage,
        0,
        1,
      ),
      expected_coverage: clampNumber(policy.expected_coverage, defaults.expected_coverage, 0, 1),
      evidence_completeness: clampNumber(
        policy.evidence_completeness,
        defaults.evidence_completeness,
        0,
        1,
      ),
      allow_manual_evidence:
        typeof policy.allow_manual_evidence === 'boolean' ? policy.allow_manual_evidence : false,
    },
  };
}

function mergeSources(raw: unknown, model: SystemModel): TestPlan['sources'] {
  const merged: TestPlan['sources'] = [];
  const seen = new Set<string>();
  const push = (item: unknown): void => {
    if (!isRecord(item) || typeof item.ref_id !== 'string' || item.ref_id.length === 0) {
      return;
    }
    if (seen.has(item.ref_id)) {
      return;
    }
    seen.add(item.ref_id);
    merged.push(structuredClone(item) as unknown as TestPlan['sources'][number]);
  };
  if (Array.isArray(raw)) {
    for (const item of raw) {
      push(item);
    }
  }
  if (Array.isArray(model.sources)) {
    for (const item of model.sources) {
      push(item);
    }
  }
  return merged;
}

function mergeQuestions(
  planQuestions: unknown,
  topQuestions: readonly QuestionV1[] | undefined,
): QuestionV1[] {
  const merged: QuestionV1[] = [];
  const seen = new Set<string>();
  const push = (item: unknown): void => {
    if (!isRecord(item)) {
      return;
    }
    const key = typeof item.question_id === 'string' ? item.question_id : canonicalJson(item);
    if (seen.has(key)) {
      return;
    }
    seen.add(key);
    merged.push(structuredClone(item) as unknown as QuestionV1);
  };
  if (Array.isArray(planQuestions)) {
    for (const item of planQuestions) {
      push(item);
    }
  }
  for (const item of topQuestions ?? []) {
    push(item);
  }
  return merged;
}

export function normalizeTestPoints(raw: unknown): TestPoint[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  return raw
    .filter(isRecord)
    .map((item) => structuredClone(item) as unknown as TestPoint);
}

/**
 * 把 Brain 返回的计划补齐为完整 TestPlan：绑定任务/模型、补覆盖目标与阶段归属、
 * 预算按配置上限收敛、能力计划对齐能力表，保留 Brain 给出的测试点与问题。
 */
export function normalizeTestPlan(raw: unknown, options: NormalizePlanOptions): TestPlan {
  const record = cloneRecord(raw);
  const { bundle, model, taskId, config, now } = options;
  const testPoints = normalizeTestPoints(record.test_points);
  const acceptanceCriteria = bundle.task?.acceptance_criteria ?? [];
  const autonomy: 'L1' | 'L2' | 'L3' =
    bundle.task?.autonomy_level === 'L1' ||
    bundle.task?.autonomy_level === 'L2' ||
    bundle.task?.autonomy_level === 'L3'
      ? bundle.task.autonomy_level
      : 'L1';
  const hasWritePoint = testPoints.some((point) => point.needs_write === true);
  const rawPlanId = asString(record.plan_id);
  const planId =
    rawPlanId && /^plan-[A-Za-z0-9._-]+$/.test(rawPlanId)
      ? rawPlanId
      : `plan-${shortHash8(canonicalJson({ task_id: taskId, test_points: testPoints }))}`;
  const rawStrategy = isRecord(record.strategy) ? record.strategy : {};
  const thresholdRaw = rawStrategy.high_risk_threshold;
  const highRiskThreshold =
    typeof thresholdRaw === 'number' && Number.isFinite(thresholdRaw)
      ? Math.min(25, Math.max(1, Math.round(thresholdRaw)))
      : DEFAULT_HIGH_RISK_THRESHOLD;
  const rawDataPlan = isRecord(record.data_plan) ? record.data_plan : {};
  const datasets = Array.isArray(rawDataPlan.datasets)
    ? rawDataPlan.datasets.filter(isRecord).map((item) => structuredClone(item))
    : [];
  const accounts = Array.isArray(rawDataPlan.accounts)
    ? rawDataPlan.accounts.filter(isRecord).map((item) => structuredClone(item))
    : [];
  const unknowns = Array.isArray(record.unknowns)
    ? record.unknowns.filter(isRecord).map((item) => structuredClone(item))
    : [];
  const questions = mergeQuestions(record.questions, options.topQuestions);

  const plan: TestPlan = {
    schema: 'aitest/test-plan@1',
    plan_id: planId,
    task_id: taskId,
    system_model_id: model.model_id,
    model_hash: `sha256:${sha256Hex(canonicalJson(model))}`,
    version:
      typeof record.version === 'number' && Number.isInteger(record.version) && record.version >= 1
        ? record.version
        : 1,
    created_at: isIsoTimestamp(record.created_at) ? record.created_at : now.toISOString(),
    objective: asString(record.objective) ?? (bundle.task?.goal || '测试计划'),
    scope: normalizeScope(record.scope, bundle.task?.scope),
    strategy: {
      risk_formula: asString(rawStrategy.risk_formula) ?? RISK_FORMULA,
      scale: '1-5',
      high_risk_threshold: highRiskThreshold,
      autonomy_level: autonomy,
      phases: normalizeStrategyPhases(
        rawStrategy.phases,
        testPoints,
        executionModeAllowsWrite(bundle),
      ),
    },
    coverage_targets: mergeCoverageTargets(record.coverage_targets, acceptanceCriteria),
    test_points: testPoints,
    data_plan: { ...rawDataPlan, datasets, accounts },
    capability_plan: normalizeCapabilityPlan(record.capability_plan, testPoints, options.capabilityTable),
    budgets: normalizeBudgets(record.budgets, config),
    gates: normalizeGates(record.gates, config, autonomy, hasWritePoint),
    unknowns: unknowns as unknown as TestPlan['unknowns'],
    questions,
    sources: mergeSources(record.sources, model),
  };
  return plan;
}

export function severityPriority(score: number): 'P0' | 'P1' | 'P2' {
  return priorityForRisk(score);
}
