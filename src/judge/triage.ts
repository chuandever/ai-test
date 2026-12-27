import {
  buildBrainRequest,
  materialGapWarnings,
  prepareUntrustedMaterials,
} from '../brain/contextBuilder.js';
import type { MaterialInput, MaterialLimits } from '../brain/contextBuilder.js';
import { errorMessage } from '../core/errors.js';
import { redactDeep } from '../core/redact.js';
import { ATTRIBUTION_CATEGORIES, PROMPT_VERSION } from '../contracts/constants.js';
import { loadSchema } from '../contracts/loader.js';
import type {
  Attribution,
  BrainAdapter,
  BrainRequest,
  BrainRequestOutputSpec,
  BrainResponse,
  Gap,
  Verdict,
} from '../contracts/types.js';
import type { RunResult } from '../types.js';
import { judgeCase, type JudgeInput } from './verdictEngine.js';

type TriageSource = Verdict['triage_source'];
const ATTRIBUTION_CONFIDENCES = ['high', 'medium', 'low'] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 展开 `#/$defs/...` 引用，保证输出 Schema 与契约 Schema 同源。 */
function resolveSchemaRefs(value: unknown, defs: Record<string, unknown>): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => resolveSchemaRefs(item, defs));
  }
  if (isRecord(value)) {
    const ref = typeof value.$ref === 'string' ? value.$ref : undefined;
    if (ref?.startsWith('#/$defs/')) {
      const target = defs[ref.slice('#/$defs/'.length)];
      if (isRecord(target)) {
        return resolveSchemaRefs(structuredClone(target), defs);
      }
    }
    const resolved: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      resolved[key] = resolveSchemaRefs(item, defs);
    }
    return resolved;
  }
  return value;
}

/** triage 输出 Schema 从契约 brain-response Schema 单源派生，避免字段/枚举漂移。 */
function triageOutputSpec(): BrainRequestOutputSpec {
  const schema = loadSchema('brain-response');
  const defs = isRecord(schema.$defs) ? schema.$defs : {};
  const properties = isRecord(schema.properties) ? schema.properties : {};
  const outputSchema = isRecord(properties.output) ? properties.output : {};
  const outputProps = isRecord(outputSchema.properties) ? outputSchema.properties : {};
  const branches = Array.isArray(schema.allOf) ? schema.allOf : [];
  const triageBranch = branches.find((entry) => {
    if (!isRecord(entry) || !isRecord(entry.if)) {
      return false;
    }
    const conditionProps = isRecord(entry.if.properties) ? entry.if.properties : {};
    const task = isRecord(conditionProps.task) ? conditionProps.task : {};
    return task.const === 'triage';
  });
  const required: string[] = [];
  if (isRecord(triageBranch) && isRecord(triageBranch.then)) {
    const thenProps = isRecord(triageBranch.then.properties) ? triageBranch.then.properties : {};
    const thenOutput = isRecord(thenProps.output) ? thenProps.output : {};
    if (Array.isArray(thenOutput.required)) {
      for (const item of thenOutput.required) {
        if (typeof item === 'string') {
          required.push(item);
        }
      }
    }
  }
  const resolvedProperties: Record<string, unknown> = {};
  for (const key of required) {
    const raw = outputProps[key];
    resolvedProperties[key] = resolveSchemaRefs(raw ?? { type: 'object' }, defs);
  }
  return {
    schema_id: 'aitest/brain-response@1#triage',
    json_schema: {
      type: 'object',
      required,
      properties: resolvedProperties,
    },
  };
}

export interface TriageCaseSummary {
  id: string;
  title?: string;
  test_point_ids?: string[];
  expected_items?: Array<{ id: string; description?: string; criterion?: string }>;
}

export interface TriageOptions {
  taskId: string;
  caseDefinition: TriageCaseSummary;
  run: RunResult;
  verdict: Verdict;
  adapter: BrainAdapter;
  systemModelRefs?: string[];
  historyLessons?: string[];
  evidenceRefs?: string[];
  untrustedMaterials?: MaterialInput[];
  materialLimits?: Partial<MaterialLimits>;
  language?: string;
  now?: Date;
  seed?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  promptVersion?: string;
  toolVersion?: string;
}

export interface TriageOutcome {
  invoked: boolean;
  attribution: Attribution | null;
  triage_source: TriageSource;
  warnings: string[];
  /** 材料截断/超限等输入缺口，汇总进 warnings 供判定与交付报告呈现。 */
  gaps?: Gap[];
  request?: BrainRequest;
  error?: string;
}

function collectEvidenceRefs(options: TriageOptions): string[] {
  const refs = new Set<string>(options.evidenceRefs ?? []);
  for (const item of options.verdict.expected_items) {
    for (const ref of item.evidence_refs) {
      if (typeof ref === 'string' && ref.length > 0) {
        refs.add(ref);
      }
    }
  }
  for (const step of options.run.steps ?? []) {
    if (step.status !== 'failed' && step.status !== 'blocked') {
      continue;
    }
    for (const ref of step.evidence ?? []) {
      if (ref.path) {
        refs.add(ref.path);
      }
    }
  }
  if (options.run.network_file) {
    refs.add(options.run.network_file);
  }
  if (options.run.evidence_dir) {
    refs.add(`${options.run.evidence_dir}/result.json`);
  }
  return [...refs];
}

function buildTriageContext(
  options: TriageOptions,
  evidenceRefs: readonly string[],
): Record<string, unknown> {
  const caseInfo: Record<string, unknown> = { id: options.caseDefinition.id };
  if (options.caseDefinition.title) {
    caseInfo.title = options.caseDefinition.title;
  }
  if (options.caseDefinition.test_point_ids) {
    caseInfo.test_point_ids = options.caseDefinition.test_point_ids;
  }
  const failedSteps = (options.run.steps ?? [])
    .filter((step) => step.status === 'failed' || step.status === 'blocked')
    .map((step) => ({
      id: step.id,
      action: step.action,
      status: step.status,
      assertions: redactDeep(step.assertions ?? []),
      ...(step.error ? { error: redactDeep(step.error) } : {}),
      ...(step.readback ? { readback: redactDeep(step.readback) } : {}),
      evidence: (step.evidence ?? []).map((ref) => ref.path),
    }));
  return {
    case: caseInfo,
    expected_items: options.verdict.expected_items.map((item) => ({
      id: item.expected_item_id,
      status: item.status,
      criterion: item.criterion,
      ...(item.reason ? { reason: item.reason } : {}),
    })),
    run_result_summary: {
      run_id: options.run.run_id,
      status: options.run.status,
      summary: options.run.summary,
    },
    failed_steps: failedSteps,
    evidence_refs: evidenceRefs,
    system_model_refs: options.systemModelRefs ?? [],
    history_lessons: options.historyLessons ?? [],
    output_guidance: {
      attribution_rule:
        'attributions[] 每项必须严格使用字段 attribution_id、case_id、category、hypothesis、evidence_refs、confidence、suggested_next_action（可选 supporting_expected_item_ids），不得添加其他字段；category 取英文枚举 product_defect/environment/data/test_defect/tool_capability/flaky/unknown，confidence 取 high/medium/low；evidence_refs 只能引用本次上下文 evidence_refs 中出现的引用，case_id 必须等于当前用例 id。',
      category_rule:
        '归因判断须以 failed_steps 的断言期望/实际值与证据为准：① 若列表/查询结果本身与需求预期一致（如筛选返回 3 行、数据内容正确），但汇总/计数字段（articlesCount、total 等）与列表长度或需求期望计数矛盾（例如 articlesCount=14 而列表 3 行且需求期望 3）→ category=product_defect（产品计数/列表不一致），不要归因为 data；② 只有当实际数据内容本身缺失/被改写/偏离种子基线（列表行数或字段值也错误、明显被前次写入污染）才归因 data；③ 页面/接口按需求本应重定向或拦截却未发生 → product_defect；④ 响应状态符合拒绝期望但响应体缺少约定的校验提示文本（body_contains 未命中，failed_steps[].readback.expect_rejection 与 body_preview 可证）→ product_defect（产品校验提示缺失）；⑤ 用例预期写法、选择器、断言口径与页面/接口实际不符 → test_defect；⑥ 浏览器/凭据/网络超时或能力缺失 → environment/tool_capability；⑦ 多次重复结果不一致 → flaky。',
    },
  };
}

function normalizeAttribution(
  raw: unknown,
  caseId: string,
  evidenceRefs: ReadonlySet<string>,
  expectedItemIds: ReadonlySet<string>,
): Attribution | null {
  if (!isRecord(raw)) {
    return null;
  }
  const attributionId = raw.attribution_id;
  const rawCaseId = raw.case_id;
  const category = raw.category;
  const hypothesis = raw.hypothesis;
  const confidence = raw.confidence;
  const nextAction = raw.suggested_next_action;
  if (
    typeof attributionId !== 'string' ||
    attributionId.trim().length === 0 ||
    rawCaseId !== caseId ||
    typeof category !== 'string' ||
    !(ATTRIBUTION_CATEGORIES as readonly string[]).includes(category) ||
    typeof hypothesis !== 'string' ||
    hypothesis.trim().length === 0 ||
    typeof confidence !== 'string' ||
    !(ATTRIBUTION_CONFIDENCES as readonly string[]).includes(confidence) ||
    typeof nextAction !== 'string' ||
    nextAction.trim().length === 0
  ) {
    return null;
  }
  if (!Array.isArray(raw.evidence_refs) || raw.evidence_refs.some((ref) => typeof ref !== 'string')) {
    return null;
  }
  const refs = raw.evidence_refs as string[];
  if (refs.some((ref) => !evidenceRefs.has(ref))) {
    return null;
  }
  let supporting: string[] = [];
  if (raw.supporting_expected_item_ids !== undefined) {
    if (
      !Array.isArray(raw.supporting_expected_item_ids) ||
      raw.supporting_expected_item_ids.some((id) => typeof id !== 'string')
    ) {
      return null;
    }
    supporting = raw.supporting_expected_item_ids as string[];
    if (supporting.some((id) => !expectedItemIds.has(id))) {
      return null;
    }
  }
  const attribution: Attribution = {
    attribution_id: attributionId,
    case_id: caseId,
    category: category as Attribution['category'],
    hypothesis,
    evidence_refs: [...refs],
    confidence: confidence as Attribution['confidence'],
    suggested_next_action: nextAction,
  };
  if (supporting.length > 0) {
    attribution.supporting_expected_item_ids = [...supporting];
  }
  return attribution;
}

/**
 * 失败归因：仅当判定为 fail 或 blocked 时调用 Brain。
 * 归因只作为辅助信息，不改写判定；调用失败或输出不可用时降级为无归因并记录警告。
 */
export async function runTriage(options: TriageOptions): Promise<TriageOutcome> {
  const { verdict } = options;
  if (verdict.status !== 'fail' && verdict.status !== 'blocked') {
    return {
      invoked: false,
      attribution: null,
      triage_source: 'none',
      warnings: [],
    };
  }
  const evidenceRefs = collectEvidenceRefs(options);
  const context = buildTriageContext(options, evidenceRefs);
  const preparedMaterials = prepareUntrustedMaterials(
    options.untrustedMaterials ?? [],
    options.materialLimits ?? {},
  );
  const materialWarnings = materialGapWarnings(preparedMaterials.gaps);
  const materialGaps = preparedMaterials.gaps;
  const request = buildBrainRequest({
    task: 'triage',
    context,
    untrusted_materials: preparedMaterials.materials,
    output: triageOutputSpec(),
    prompt_version: options.promptVersion ?? PROMPT_VERSION,
    language: options.language ?? 'zh-CN',
    tool_version: options.toolVersion,
    now: options.now,
    seed: options.seed ?? `triage:${verdict.verdict_id}`,
  });

  let response: BrainResponse;
  try {
    response = await options.adapter.invoke(request, {
      timeout_ms: options.timeoutMs,
      signal: options.signal,
      idempotency_key: request.request_id,
    });
  } catch (error) {
    return {
      invoked: true,
      attribution: null,
      triage_source: 'none',
      warnings: ['triage_failed', ...materialWarnings],
      gaps: materialGaps,
      request,
      error: errorMessage(error),
    };
  }

  const output = response.output;
  if (!isRecord(output) || !Array.isArray(output.attributions)) {
    return {
      invoked: true,
      attribution: null,
      triage_source: 'none',
      warnings: ['triage_failed', ...materialWarnings],
      gaps: materialGaps,
      request,
      error: 'triage 输出缺少 attributions 数组',
    };
  }
  const expectedItemIds = new Set(verdict.expected_items.map((item) => item.expected_item_id));
  const evidenceRefSet = new Set(evidenceRefs);
  const attributions = output.attributions
    .map((raw) => normalizeAttribution(raw, options.caseDefinition.id, evidenceRefSet, expectedItemIds))
    .filter((item): item is Attribution => item !== null);
  if (output.attributions.length > 0 && attributions.length === 0) {
    return {
      invoked: true,
      attribution: null,
      triage_source: 'none',
      warnings: ['triage_failed', ...materialWarnings],
      gaps: materialGaps,
      request,
      error: 'triage 归因不符合契约形状',
    };
  }
  const chosen = attributions[0] ?? null;
  return {
    invoked: true,
    attribution: chosen,
    triage_source: chosen ? 'brain' : 'none',
    warnings: [...materialWarnings],
    gaps: materialGaps,
    request,
  };
}

/** 把归因写入判定结果；归因不参与状态与原因码。 */
export function applyTriage(verdict: Verdict, outcome: TriageOutcome): Verdict {
  if (verdict.status !== 'fail' && verdict.status !== 'blocked') {
    return {
      ...verdict,
      attribution: null,
      triage_source: 'none',
    };
  }
  const attribution = outcome.attribution;
  const triageSource: TriageSource = attribution
    ? outcome.triage_source === 'none'
      ? 'brain'
      : outcome.triage_source
    : 'none';
  const warnings = new Set<string>([...(verdict.warnings ?? []), ...outcome.warnings]);
  return {
    ...verdict,
    attribution,
    triage_source: triageSource,
    ...(warnings.size > 0 ? { warnings: [...warnings] } : {}),
  };
}

export interface JudgeWithTriageInput extends JudgeInput {
  adapter: BrainAdapter;
  triageCase?: Partial<TriageCaseSummary>;
  systemModelRefs?: string[];
  historyLessons?: string[];
  evidenceRefs?: string[];
  untrustedMaterials?: MaterialInput[];
  materialLimits?: Partial<MaterialLimits>;
  language?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  promptVersion?: string;
  seed?: string;
}

export interface JudgeWithTriageResult {
  verdict: Verdict;
  triage: TriageOutcome;
}

/** 判定 + 按需归因：pass/unverified 不调用 Brain；fail/blocked 才触发 triage。 */
export async function judgeCaseWithTriage(
  input: JudgeWithTriageInput,
): Promise<JudgeWithTriageResult> {
  const verdict = judgeCase(input);
  const prepared = input.untrustedMaterials && input.untrustedMaterials.length > 0
    ? prepareUntrustedMaterials(input.untrustedMaterials, input.materialLimits ?? {})
    : null;
  const materialWarnings = prepared ? materialGapWarnings(prepared.gaps) : [];
  const baseVerdict: Verdict =
    materialWarnings.length > 0
      ? {
          ...verdict,
          warnings: [...new Set([...(verdict.warnings ?? []), ...materialWarnings])],
        }
      : verdict;
  const caseSummary: TriageCaseSummary = {
    id: input.caseDefinition.id,
    ...(input.caseDefinition.title ? { title: input.caseDefinition.title } : {}),
    ...(input.caseDefinition.test_point_ids
      ? { test_point_ids: input.caseDefinition.test_point_ids }
      : {}),
    ...(input.caseDefinition.expected_items
      ? {
          expected_items: input.caseDefinition.expected_items.map((item) => ({
            id: item.id,
            ...(item.description ? { description: item.description } : {}),
            criterion: item.criterion,
          })),
        }
      : {}),
    ...(input.triageCase ?? {}),
  };
  const triage = await runTriage({
    taskId: input.taskId,
    caseDefinition: caseSummary,
    run: input.run,
    verdict: baseVerdict,
    adapter: input.adapter,
    systemModelRefs: input.systemModelRefs,
    historyLessons: input.historyLessons,
    evidenceRefs: input.evidenceRefs,
    untrustedMaterials: input.untrustedMaterials,
    materialLimits: input.materialLimits,
    language: input.language,
    timeoutMs: input.timeoutMs,
    signal: input.signal,
    promptVersion: input.promptVersion,
    seed: input.seed,
  });
  return { verdict: applyTriage(baseVerdict, triage), triage };
}
