import fs from 'node:fs';
import path from 'node:path';

import YAML from 'yaml';

import { DEFAULT_MAX_ATTEMPTS } from '../brain/adapter.js';
import { buildBrainRequest, nextAttemptRequest } from '../brain/contextBuilder.js';
import { computeRetryDelayMs, isRetryableBrainError, retryAfterMsOf } from '../brain/retry.js';
import { SCHEMA_IDS } from '../contracts/constants.js';
import { V1Error } from '../contracts/errors.js';
import { capabilityStepContractText } from '../core/capabilityStepRules.js';
import { evidenceTypeCompatibilityRuleText } from '../core/evidenceTypeRules.js';
import { loadProject } from '../core/project.js';
import { loadSchema, sha256Hex, shortHash8 } from '../contracts/loader.js';
import type {
  BrainAdapter,
  BrainInvokeOptions,
  BrainRequest,
  BrainResponse,
  ConfigV1,
  Gap,
  InputBundle,
  QuestionV1,
  SystemModel,
  TestCaseV1,
  TestPlan,
  TestPoint,
} from '../contracts/types.js';
import type { KnowledgeStore } from '../knowledge/store.js';
import { buildCapabilityTable, capabilityAvailability, type CapabilityTableView } from '../plan/capability.js';
import { deriveCoverageMap, isExcludedTestPoint, mergeCoverageMaps, type CoverageMapEntry } from '../plan/coverage.js';
import { executionModeAllowsWrite } from '../plan/risk.js';
import { compileCase } from './caseCompiler.js';
import { adaptLegacyCase } from './legacyAdapter.js';
import { validateCasesStatic, allowedDesignActions, extensionActionCapabilityMap } from './staticValidate.js';
import { buildCaseStaticGateOptions, type CaseStaticGateOptions } from './traceability.js';

type StrategyPhase = 'readonly' | 'write_sandbox' | 'api_data' | 'visual_a11y';
type JsonRecord = Record<string, unknown>;

export const DESIGN_BATCH_LIMIT = 10;

const WRITE_CASE_REV8_RULE =
  ' 写用例 evidence_plan.items[].step_id 不得引用位于任一 expect_rejection 步骤之后的主步骤（required=true/false 均禁止）；证据项仅可绑定首个 expect_rejection 步骤自身、位于所有 expect_rejection 之前的主步骤或 cleanup.steps[]（含只读 seed_data 回读）；写用例 cleanup.steps[] 必须至少包含 1 个只读能力回读步骤（action: seed_data 且能力 effect=read，且不得仅依赖 expect_rejection 条件句柄），用于清理后无残留回读；违反由 G4/compileWriteCase 报 case_static_invalid。';

export interface DesignBatch {
  phase: StrategyPhase;
  testPointIds: string[];
}

export interface RunDesignOptions {
  maxAttempts?: number;
  sleep?: (ms: number) => Promise<void>;
  retryBaseDelayMs?: number;
  promptVersion?: string;
  batchLimit?: number;
  projectDir?: string;
  capabilityTable?: CapabilityTableView;
  knowledgeStore?: KnowledgeStore | null;
  now?: Date;
  currentVersionRef?: string;
}

export interface RunDesignInput {
  bundle: InputBundle;
  model: SystemModel;
  plan: TestPlan;
  adapter: BrainAdapter;
  config: ConfigV1;
  taskId: string;
  taskDir?: string;
  now?: Date;
  attempt?: number;
  options?: RunDesignOptions;
}

export interface RunDesignResult {
  cases: TestCaseV1[];
  coverage_map: CoverageMapEntry[];
  questions: QuestionV1[];
  gaps: Gap[];
  attempts: number;
  plan: TestPlan;
}

interface RetryValidationError {
  path: string;
  code: string;
  message: string;
}

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value : undefined;
}

function invokeSingleAttempt(
  adapter: BrainAdapter,
  request: BrainRequest,
  options?: BrainInvokeOptions,
): Promise<BrainResponse> {
  if (typeof adapter.invokeSingleAttempt === 'function') {
    return adapter.invokeSingleAttempt(request, options);
  }
  return adapter.invoke(request, options);
}

function validationErrorsFromError(error: V1Error): RetryValidationError[] {
  const raw = error.details?.validation_errors;
  const errors: RetryValidationError[] = [];
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (
        isRecord(item) &&
        typeof item.path === 'string' &&
        typeof item.code === 'string' &&
        typeof item.message === 'string'
      ) {
        errors.push({ path: item.path, code: item.code, message: item.message });
      }
    }
  }
  if (errors.length === 0) {
    errors.push({ path: '$', code: error.code, message: error.message });
  }
  return errors;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function chunk(values: readonly string[], size: number): string[][] {
  const result: string[][] = [];
  for (let index = 0; index < values.length; index += size) {
    result.push(values.slice(index, index + size));
  }
  return result;
}

/** 按策略阶段的执行顺序把测试点切成设计批次（每批不超过上限）。 */
export function planDesignBatches(
  plan: TestPlan,
  batchLimit: number = DESIGN_BATCH_LIMIT,
): DesignBatch[] {
  const points = new Map<string, { needs_write?: boolean }>();
  const excluded = new Set<string>();
  for (const point of plan.test_points ?? []) {
    if (typeof point?.test_point_id !== 'string') {
      continue;
    }
    if (isExcludedTestPoint(point)) {
      excluded.add(point.test_point_id);
      continue;
    }
    points.set(point.test_point_id, point);
  }
  const limit = Math.max(1, Math.floor(batchLimit));
  const batches: DesignBatch[] = [];
  const seen = new Set<string>();
  const phases = plan.strategy?.phases ?? [];
  const matchesPhase = (phase: StrategyPhase, point: { needs_write?: boolean }): boolean =>
    phase === 'write_sandbox' ? point.needs_write === true : point.needs_write !== true;
  const addPhase = (phase: StrategyPhase, ids: string[]): void => {
    const fresh: string[] = [];
    for (const id of ids) {
      if (!points.has(id) || seen.has(id)) {
        continue;
      }
      const point = points.get(id);
      if (!point || !matchesPhase(phase, point)) {
        continue;
      }
      seen.add(id);
      fresh.push(id);
    }
    for (const part of chunk(fresh, limit)) {
      batches.push({ phase, testPointIds: part });
    }
  };
  for (const entry of phases) {
    const phase = entry?.phase;
    if (phase !== 'readonly' && phase !== 'write_sandbox' && phase !== 'api_data' && phase !== 'visual_a11y') {
      continue;
    }
    addPhase(phase, (entry.test_point_ids ?? []).filter((id): id is string => typeof id === 'string'));
  }
  for (const point of plan.test_points ?? []) {
    if (
      typeof point?.test_point_id !== 'string' ||
      seen.has(point.test_point_id) ||
      excluded.has(point.test_point_id)
    ) {
      continue;
    }
    addPhase(point.needs_write === true ? 'write_sandbox' : 'readonly', [point.test_point_id]);
  }
  return batches;
}

const DESIGN_ACTION_REFERENCE: Record<string, { required: string[]; optional?: string[]; note?: string }> = {
  goto: { required: ['path 或 url'] },
  login: { required: [], note: '使用项目登录配置，不写选择器与凭据值' },
  click_link: { required: ['text'], note: '仅用于 <a> 链接文本；按钮（button）或无 href 的控件请使用 click 配合 selector 或 text；只读用例不要点击登出/退出按钮。' },
  click: { required: ['selector'], optional: ['text', 'force'] },
  fill: { required: ['selector', 'value 或 value_ref'], note: '凭据字段用 value_ref（env:变量名 / file:路径#键）' },
  hover: { required: ['selector'] },
  press: { required: ['selector', 'key'] },
  select: { required: ['selector', 'text 或 value 或 values'] },
  choose: { required: ['selector', 'text 或 value 或 values'] },
  expect_visible: { required: ['selector'], note: '只断言元素可见；判断元素“不显示/不存在”用 expect_count 且 equals: 0' },
  expect_text: { required: ['selector', 'contains 或 equals 或 regex'] },
  expect_value: { required: ['selector', 'contains 或 equals 或 regex'], optional: ['sensitive'] },
  expect_count: { required: ['selector', 'equals 或 min 或 max'] },
  expect_url: { required: ['contains 或 equals'], note: 'equals 必须写完整 URL（含 http:// 或 https://）；仅匹配路径片段请用 contains（如 contains: /login）。' },
  http_get: { required: ['path 或 url', 'expect'], note: 'expect: {status, json_path, equals/contains/min_length/exists}；每个 http_get 用例必须先有 goto 步骤导航到被测站点的同源页面（如 /），否则页面上下文为 about:blank 会因跨源导致 fetch 失败；不要只放 http_get 而无 goto。' },
  expect_no_request: { required: ['path 或 url'], optional: ['contains'] },
  wait_for_response: {
    required: ['url_contains 或 url_equals 或 url_regex 或 interface', 'expect'],
    note: 'URL/方法匹配写在步骤顶层字段 url_contains/url_equals/url_regex/interface（可选 method），不要把匹配条件写进 expect；expect 支持 status/json_path/min_length/equals/contains/exists。若使用 interface，必须在用例顶层声明 capture: { response: declared, interfaces: [{ id: <同 id>, url_contains: <接口路径片段>, method: <方法> }] }，否则 G4 与本步骤都会因未声明接口被拒；只等待/捕获响应，不构成断言；machine 预期项不能用它作为唯一覆盖步骤，需由 expect_response 覆盖。',
  },
  expect_response: {
    required: ['url_contains 或 url_equals 或 url_regex 或 interface', 'expect'],
    note: '同 wait_for_response 的顶层匹配字段与 capture.interfaces 声明要求（用 interface 必须声明同 id 捕获接口）；同一捕获响应只能被 1 个 expect_response 断言消费（consume:true），同用例内对同一接口/响应来源重复使用 expect_response（含跨步骤）会被 G4 拒绝；多字段断言请拆分为独立用例（各自重新请求）或改用 http_get 分别回读；expect 支持 status/json_path/min_length/equals/contains/exists；其 covers 必须覆盖对应的 machine 预期项。',
  },
  screenshot: { required: ['name'], optional: ['mode', 'selector'], note: '只取证，不构成断言；每条用例至少要有 1 个观测动作步骤' },
  assert_data_distinct: { required: ['selector', 'min_distinct'] },
  assert_series_order: { required: ['selector', 'order'], note: 'order 只能取 asc、desc、non-increasing、non-decreasing；selector 必须是页面 DOM 的 CSS 选择器（不接受 JSON 路径/接口字段，如 articles[].createdAt）；接口 JSON 数组排序在 P1 无自动断言动作，不要用本动作，将无法自动化部分写入 gaps/questions。' },
  assert_row_pattern: { required: ['row_selector', 'cell_selector'] },
  assert_rows_in_set: { required: ['selector', 'expected'] },
  assert_row_set: { required: ['selector', 'expected'] },
  expect_file: { required: ['path'] },
  expect_document: { required: ['path'] },
  download: { required: ['trigger_selector 或 url'] },
  auth_prompt: { required: ['username_selector', 'password_selector'] },
  seed_data: {
    required: ['capability'],
    optional: ['handle', 'input', 'expect', 'expect_rejection', 'idempotency_key'],
    note: '写用例能力步骤：capability 必须是 capability_table 中 available=true 的项目能力 ID；写能力（effect=write/destructive）在 reversible!=none 时必须声明 handle，且不得声明 expect；只读能力（effect=read）禁止声明 handle/expect_rejection，可声明 expect；cleanup.steps 中的 seed_data 仅允许 effect=read 回读。',
  },
  cleanup_data: {
    required: ['handle'],
    optional: ['capability'],
    note: '清理句柄步骤：handle 必须引用 steps[] 已声明句柄（含 expect_rejection 条件句柄）；capability 可省略，给出时必须等于被清理句柄的能力 ID；同一句柄只允许清理一次。',
  },
};

function caseSchemaForDesign(phase: StrategyPhase = 'readonly'): Record<string, unknown> {
  const schema = loadSchema('test-case-v1');
  const defs = isRecord(schema.$defs) ? schema.$defs : {};
  const step = isRecord(defs.step) ? defs.step : {};
  const stepProps = isRecord(step.properties) ? step.properties : {};
  const allowed = allowedDesignActions(phase);
  const mergeStepProp = (name: string, extra: JsonRecord): JsonRecord => {
    const existing = isRecord(stepProps[name]) ? (stepProps[name] as JsonRecord) : {};
    const merged: JsonRecord = { ...existing, ...extra };
    if (isRecord(existing.properties) && isRecord(extra.properties)) {
      merged.properties = { ...existing.properties, ...extra.properties };
    }
    return merged;
  };
  const augmentedStep: JsonRecord = {
    ...step,
    properties: {
      ...stepProps,
      action: {
        type: 'string',
        enum: allowed,
        description: '必须是允许动作表中的英文动作名（不是自然语言描述）。',
      },
      covers: {
        type: 'array',
        items: { type: 'string' },
        description: '机器断言步骤必须列出本步骤覆盖的 expected_items[].id。',
      },
      selector: { type: 'string', description: 'CSS 选择器' },
      path: { type: 'string', description: '相对路径，如 /login' },
      url: { type: 'string', description: '完整地址或相对路径' },
      value: { type: 'string', description: '填入的固定文本' },
      value_ref: { type: 'string', description: '敏感输入的凭据引用：env:变量名 或 file:路径#键' },
      contains: { type: 'string', description: '文本/URL 包含断言' },
      equals: { description: '相等断言（文本、数字或 JSON 值）' },
      min: { type: 'number', description: '计数下界' },
      max: { type: 'number', description: '计数上界' },
      capability: mergeStepProp('capability', {
        type: 'string',
        description: '仅写用例能力步骤（seed_data/cleanup_data）可声明，引用的项目能力 ID 须在 capability_table 中 available=true；只读动作不得携带',
      }),
      handle: mergeStepProp('handle', {
        type: 'string',
        description: '仅写用例能力步骤可声明：句柄名；reversible!=none 的写能力步骤必填，只读能力步骤禁止声明；只读动作不得携带',
      }),
      input: mergeStepProp('input', {
        type: 'object',
        description: '仅写用例能力步骤可声明：能力输入；键必须属于能力 inputs；句柄字段模板唯一写法 ${<handle>.result.<JSON 字段路径>}（不支持 ${<handle>.<字段>} 简写），另支持 ${run.id}、${run.short}、${env.id}、${env.base_url}、${project.id}、${project.name}；禁止包含 ${secret:...}；只读动作不得携带',
      }),
      expect: mergeStepProp('expect', {
        type: 'object',
        description: '只读能力步骤的单个断言对象；允许键 status/path/request/json_path/equals/exists/contains/ui/same_as（不支持 json 数组或 assertions 数组，未知键拒绝）；写能力步骤禁止声明 expect',
      }),
      expect_rejection: mergeStepProp('expect_rejection', {
        type: 'object',
        required: ['status'],
        properties: {
          status: { type: 'array', items: { type: 'integer', minimum: 400, maximum: 499 }, minItems: 1 },
          body_contains: { type: 'string', minLength: 1 },
        },
        description: '仅写用例能力步骤可用：预期写请求被 4xx 拒绝；body_contains 为响应体全文大小写敏感子串；只读动作不得携带',
      }),
      idempotency_key: mergeStepProp('idempotency_key', {
        type: 'string',
        description: '仅写用例能力步骤可声明：幂等键模板；禁止包含 ${secret:...}；只读动作不得携带',
      }),
      evidence: {
        type: 'object',
        properties: {
          types: { type: 'array', items: { enum: ['dom', 'api', 'data', 'screenshot', 'file'] } },
          on: { enum: ['always', 'failure'] },
        },
      },
    },
  };
  return {
    ...schema,
    $defs: { ...defs, step: augmentedStep },
  };
}

/** 构造 Brain design 输出 Schema：cases（v1 用例）、coverage_map、questions、gaps。 */
export function buildDesignOutputSchema(
  phase: StrategyPhase = 'readonly',
): { schema_id: string; json_schema: Record<string, unknown> } {
  const planSchema = loadSchema('test-plan');
  const caseSchema = caseSchemaForDesign(phase);
  const modelSchema = loadSchema('system-model');
  const planDefs = isRecord(planSchema.$defs) ? planSchema.$defs : {};
  const caseDefs = isRecord(caseSchema.$defs) ? caseSchema.$defs : {};
  const modelDefs = isRecord(modelSchema.$defs) ? modelSchema.$defs : {};
  const caseItem: JsonRecord = {
    type: 'object',
    required: Array.isArray(caseSchema.required) ? caseSchema.required : [],
    properties: isRecord(caseSchema.properties) ? caseSchema.properties : {},
  };
  if (Array.isArray(caseSchema.allOf)) {
    caseItem.allOf = caseSchema.allOf;
  }
  return {
    schema_id: `${SCHEMA_IDS.brainResponse}#design`,
    json_schema: {
      type: 'object',
      required: ['cases', 'coverage_map', 'questions', 'gaps'],
      properties: {
        cases: { type: 'array', items: caseItem },
        coverage_map: {
          type: 'array',
          items: {
            type: 'object',
            required: ['test_point_id', 'case_ids'],
            properties: {
              test_point_id: { type: 'string' },
              case_ids: { type: 'array', items: { type: 'string' } },
            },
          },
        },
        questions: { type: 'array', items: { $ref: '#/$defs/question' } },
        gaps: { type: 'array', items: { $ref: '#/$defs/gap' } },
      },
      $defs: {
        ...planDefs,
        ...caseDefs,
        ...(isRecord(modelDefs.gap) ? { gap: modelDefs.gap } : {}),
      },
    },
  };
}

function designPhaseRule(phase: StrategyPhase): string {
  return phase === 'write_sandbox'
    ? `写批次：phase=${phase} 的 selected_test_points 仅包含 needs_write=true 测试点，coverage_map 必须覆盖本批次 selected_test_points；只生成 write:true/phase:2/read_only:false 用例，steps[] 仅使用 seed_data 能力步骤，cleanup.steps[] 仅使用 cleanup_data 与只读能力（effect=read）的 seed_data 回读。${WRITE_CASE_REV8_RULE}`
    : `非写批次：phase=${phase} 的 selected_test_points 仅包含 needs_write=false 测试点，coverage_map 必须覆盖本批次 selected_test_points；不得生成 write:true/phase:2/read_only:false 用例，只使用只读动作集；表达项目读能力一律使用只读动作（http_get/http_request 必须声明 path 或 url 并配 expect，路径取自 system_model/接口契约/需求材料，不得硬编码项目名/接口路径），不得生成 seed_data/cleanup_data 能力步骤，也不得给只读动作附加 capability/input/handle/expect_rejection/idempotency_key。`;
}

function designConstraints(
  batch: DesignBatch,
  bundle: InputBundle,
): { phase: StrategyPhase; read_only: boolean; write_allowed: boolean; rule: string } {
  const readOnly = batch.phase !== 'write_sandbox';
  return {
    phase: batch.phase,
    read_only: readOnly,
    write_allowed: !readOnly && executionModeAllowsWrite(bundle),
    rule: `${designPhaseRule(batch.phase)}${capabilityStepContractText()}`,
  };
}

function buildDesignContext(
  input: RunDesignInput,
  batch: DesignBatch,
  capabilityTable: CapabilityTableView,
  language: string,
): Record<string, unknown> {
  const writeBatch = batch.phase === 'write_sandbox';
  const allowedActions = allowedDesignActions(batch.phase);
  const actionReference: Record<string, unknown> = {};
  for (const action of allowedActions) {
    actionReference[action] = DESIGN_ACTION_REFERENCE[action] ?? { required: [] };
  }
  const unavailable = capabilityTable.entries
    .filter((entry) => !entry.available)
    .map((entry) => entry.capability);
  const baseRule =
    '普通动作（goto/login/click_link/click/fill/expect_*/http_get/screenshot 等）不需要在 case.requires 或 capability_claims 中声明任何能力；只有使用扩展动作（http_request/assert_json/assert_data/interact/expect_visual/expect_a11y/assert_*）时才声明对应能力。available=false 的能力不得写入 requires，否则执行前会被判 blocked。requires 只接受内置 6 项用例能力；写用例通过项目写能力步骤表达写调用，不写 requires，capability_claims 声明实际调用的项目能力 ID（available_at_design_time 取 capability_table 真值，不声明 data_prepare_cleanup——它仅作 seed_data/cleanup_data 动作门控）。只读动作（http_get/http_request/goto/login/click*/fill/expect_*/assert_*/screenshot/download/expect_file/expect_document）不得携带 capability/input/handle/expect_rejection/idempotency_key（这五个字段仅允许写用例能力步骤 seed_data/cleanup_data）；http_get 必须声明 path 或 url。';
  const writeRule =
    ' 写用例只在 write_sandbox 批次生成且只能来自 needs_write=true 的测试点；steps[] 只允许 seed_data 能力步骤，cleanup.steps[] 只允许 cleanup_data 与只读能力（effect=read）的 seed_data 回读；写能力（effect=write/destructive）在 reversible!=none 时必须声明 handle，cleanup_data 必须引用 steps[] 已声明句柄（含 expect_rejection 条件句柄）；expect_rejection.status 每项为 400–499 整数、body_contains 非空；写用例至少包含 1 个 machine 预期项，evidence_plan 类型只允许 data/api/screenshot/manual（禁止 dom/file）。';
  const stepContractRule = ` ${capabilityStepContractText()} ${designPhaseRule(batch.phase)}`;
  return {
    system_model: input.model,
    test_plan: input.plan,
    selected_test_points: batch.testPointIds,
    case_schema: caseSchemaForDesign(batch.phase),
    capability_table: capabilityTable.entries,
    action_reference: actionReference,
    capability_guidance: {
      extension_action_capability: extensionActionCapabilityMap(),
      unavailable_capabilities: unavailable,
      rule: `${writeBatch ? `${baseRule}${writeRule}` : baseRule}${stepContractRule}`,
      capability_step_rule: capabilityStepContractText(),
      observation_rule: '每条用例至少有 1 个观测动作步骤；每个 machine 预期项必须被至少一个观测动作步骤的 covers（或 step_ids）覆盖：expect_visible/expect_text/expect_value/expect_count/expect_url/assert_data_distinct/assert_series_order/assert_row_pattern/assert_rows_in_set/assert_row_set/expect_no_request/http_get/expect_response/expect_file/expect_document。断言“元素不显示/不存在/无分页”用 expect_count + equals: 0（selector 指向该元素），不要只用 screenshot。goto/login/fill/click/click_link/wait_for_response/screenshot 不算断言；用 wait_for_response + expect_response 时，expect_response 的 covers 要包含状态码与响应字段对应的全部 machine 预期项。',
      parser_rule: '用例必须同时通过 aitest/case@1 解析与 G4 静态校验：wait_for_response/expect_response 必须在步骤顶层提供 url_contains/url_equals/url_regex/interface 之一；引用 interface 必须在用例顶层 capture.interfaces 声明同 id 接口（含 url_contains/url_equals/url_regex 之一），内联 url 匹配在默认 capture.response=declared 下也需被 capture.interfaces 覆盖；data_preconditions 可省略，若声明则 min_distinct 必须是 >=2 的整数（凭据/环境前提写进 preconditions，不要写 min_distinct: 1）。',
      requirement_ids_rule: 'requirement_ids 与步骤 requirement_ids 只能填写 acceptance_criteria 中出现的 id（如 AC-1..AC-5），不得编造 r-001 等未出现的 ID；来源引用（req:... / 需求片段）只写在 expected_items[].source.ref 与 locator。不确定时省略 requirement_ids 字段。',
      evidence_plan_rule: `只读用例应设置 on_failure: continue_readonly，确保任一断言失败后后续只读断言/截图步骤仍执行并采集证据。evidence_plan.items 每项必须绑定实际产出该证据的步骤：api→http_get/http_request/wait_for_response/expect_response；data→assert_*（含 assert_json）；dom→expect_*/goto/login/click*/fill/select/choose/hover/press/auth_prompt/interact；file→expect_file/expect_document/download；screenshot→action=screenshot 的步骤或步骤 evidence.types 含 screenshot 的断言步骤（失败截图优先用该断言步骤的 evidence.types:[screenshot] on:failure，不要在其后另挂 screenshot 步骤）；写用例能力步骤证据只允许 data/api/screenshot/manual（禁止 dom/file）；manual 仅可绑定 manual 预期项且不得设 required:true；machine 预期项只能用 dom/api/data/screenshot/file 的 required 证据。未设置 on_failure: continue_readonly 时，任何证据项都不得绑定在首个断言之后的步骤。无法机器断言的内容不要生成 manual 预期项，改为 gaps/questions；同一接口的多个字段断言优先拆成多个用例，或设置 on_failure: continue_readonly 让后续步骤仍执行。${evidenceTypeCompatibilityRuleText()}${writeBatch ? WRITE_CASE_REV8_RULE : ''}`,
      data_rule: '登录凭据的 fill 步骤 value_ref 必须使用项目已配置的 env 引用（材料中出现的 env:AITEST_USER、env:AITEST_PASSWORD），不得编造 REALWORLD_LOGIN_* 等未声明环境变量名；http_get 的 expect.json_path 只支持对象字段路径（如 articles、articlesCount、tags、article.title），不支持数组 .length，数组长度用 min_length 或断言 articlesCount/tags 字段。',
      assertion_rule: 'expect_url.equals 必须写完整 URL（含 http:// 或 https://），路径匹配用 contains；assert_series_order 的 selector 必须是页面 DOM 的 CSS 选择器，不接受 JSON 路径/接口字段（如 articles[].createdAt）；接口 JSON 数组排序在 P1 无自动断言动作时不要使用该动作，将无法自动化部分写入 gaps/questions 并仅保留可机器断言的字段；同一捕获响应只能由 1 个 expect_response 断言消费（consume:true），同用例内对同一接口/响应来源重复使用 expect_response（含跨步骤）会被 G4 拒绝，多字段断言请拆分为独立用例（各自重新请求）或改用 http_get 分别回读；click_link 只用于 <a> 链接文本，按钮/无 href 控件使用 click 配合 selector 或 text；只读用例不要点击登出/退出按钮（只读守卫会拦截，属已登记限制）。仅当确实无法机器断言时才声明 criterion=manual 的预期项，且不要为其生成 required:true 或 type=manual 的证据项。每个用例必须自包含登录：需要登录态的用例优先在步骤中使用单一 action: login（项目已配置登录），禁止假设运行环境预置登录会话或前序用例遗留登录态（用例之间不共享登录态，G4 会拒绝无登录步骤却假设已登录会话/登录后状态的用例）；避免 fill/fill/click 手动登录序列（连续交互之间无观测会被 G4 与严格校验拦截，且异步跳转易抖动）；如必须交互，每个交互步骤后紧跟 expect_* 观测断言。',
    },
    data_plan: input.plan.data_plan,
    constraints: designConstraints(batch, input.bundle),
    acceptance_criteria: input.bundle.task?.acceptance_criteria ?? [],
    task_goal: input.bundle.task?.goal ?? '',
    ...(input.bundle.project?.name ? { system_name: input.bundle.project.name } : {}),
    task_id: input.taskId,
    language,
  };
}

function asQuestions(value: unknown): QuestionV1[] {
  return Array.isArray(value) ? (value.filter(isRecord) as unknown as QuestionV1[]) : [];
}

function asGaps(value: unknown): Gap[] {
  return Array.isArray(value) ? (value.filter(isRecord) as unknown as Gap[]) : [];
}

function mergeQuestions(target: QuestionV1[], incoming: readonly QuestionV1[]): void {
  const seen = new Set(target.map((item) => item.question_id));
  for (const item of incoming) {
    const key = typeof item.question_id === 'string' ? item.question_id : JSON.stringify(item);
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    target.push(item);
  }
}

function mergeGaps(target: Gap[], incoming: readonly Gap[]): void {
  const seen = new Set(target.map((item) => item.gap_id));
  for (const item of incoming) {
    if (typeof item.gap_id === 'string' && seen.has(item.gap_id)) {
      continue;
    }
    if (typeof item.gap_id === 'string') {
      seen.add(item.gap_id);
    }
    target.push(item);
  }
}

function legacyGap(materialId: string, message: string): Gap {
  return {
    gap_id: `gap-${shortHash8(`legacy_case:${materialId}:${message}`)}`,
    code: 'legacy_case_invalid',
    severity: 'degrading',
    area: 'requirement',
    message,
    impact: '该旧用例未进入设计结果，其余用例不受影响',
    needed_from: materialId,
  };
}

function selectedCaseList(
  cases: readonly TestCaseV1[],
  selectedIds: ReadonlySet<string>,
): TestCaseV1[] {
  return cases.filter(
    (candidate) => (candidate.test_point_ids ?? []).some((id) => selectedIds.has(id)),
  );
}

function declaredCoverage(
  raw: unknown,
  selectedIds: ReadonlySet<string>,
): CoverageMapEntry[] {
  const entries: CoverageMapEntry[] = [];
  if (!Array.isArray(raw)) {
    return entries;
  }
  for (const item of raw) {
    if (!isRecord(item) || typeof item.test_point_id !== 'string') {
      continue;
    }
    if (!selectedIds.has(item.test_point_id)) {
      continue;
    }
    const caseIds = Array.isArray(item.case_ids)
      ? item.case_ids.filter((id): id is string => typeof id === 'string' && id.length > 0)
      : [];
    entries.push({ test_point_id: item.test_point_id, case_ids: caseIds });
  }
  return entries;
}

interface BatchSuccess {
  cases: TestCaseV1[];
  coverage: CoverageMapEntry[];
  questions: QuestionV1[];
  gaps: Gap[];
}

async function runBatch(
  input: RunDesignInput,
  batch: DesignBatch,
  batchIndex: number,
  context: {
    options: RunDesignOptions;
    capabilityTable: CapabilityTableView;
    staticOptions: CaseStaticGateOptions;
    language: string;
    maxAttempts: number;
    sleep: (ms: number) => Promise<void>;
    baseDelayMs: number;
    now: Date;
  },
): Promise<{ success: BatchSuccess; attempts: number }> {
  const { options, capabilityTable, staticOptions, language, maxAttempts, sleep, baseDelayMs, now } = context;
  const selectedIds = new Set(batch.testPointIds);
  const output = buildDesignOutputSchema(batch.phase);
  const adapterModel =
    typeof input.adapter.describe === 'function' ? input.adapter.describe().model : null;
  const promptVersion = options.promptVersion ?? input.config.brain.prompt_version ?? 'brain.v1';
  let request = buildBrainRequest({
    task: 'design',
    context: buildDesignContext(input, batch, capabilityTable, language),
    output,
    prompt_version: promptVersion,
    language,
    metadata: { correlation_id: `${input.taskId}:design:${batchIndex}` },
    now,
    seed: `${input.taskId}:design:${input.attempt ?? 1}:${batchIndex}`,
  });
  let lastErrors: RetryValidationError[] = [];
  let lastWarnings: string[] = [];
  let attempts = 0;
  let failureOrigin: 'brain' | 'case_static' = 'brain';

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    attempts = attempt;
    let response: BrainResponse;
    try {
      response = await invokeSingleAttempt(input.adapter, request);
    } catch (error) {
      if (!(error instanceof V1Error) || !isRetryableBrainError(error)) {
        throw error;
      }
      const isValidationError =
        error.code === 'BRAIN_SCHEMA_INVALID' || error.code === 'BRAIN_SEMANTIC_INVALID';
      if (!isValidationError) {
        lastErrors = [{ path: '$', code: error.code, message: error.message }];
        if (attempt < maxAttempts) {
          const delay = computeRetryDelayMs(attempt, retryAfterMsOf(error), baseDelayMs);
          if (delay > 0) {
            await sleep(delay);
          }
          request = nextAttemptRequest(request, { attempt: attempt + 1, now });
          continue;
        }
        throw error;
      }
      lastErrors = validationErrorsFromError(error);
      if (attempt < maxAttempts) {
        request = nextAttemptRequest(request, {
          attempt: attempt + 1,
          now,
          validation_errors: lastErrors,
        });
        continue;
      }
      throw new V1Error(
        'BLOCKED',
        `Brain 用例设计在 ${attempts} 次尝试后仍未通过校验：${lastErrors[0]?.message ?? error.message}`,
        {
          reasonCode: 'brain_invalid_after_retries',
          hint: '检查 Brain 输出或补齐测试点上下文后重试',
          details: {
            stage: 'design',
            batch: batch.testPointIds,
            validation_errors: lastErrors,
            attempts,
            warnings: lastWarnings,
            last_error_code: error.code,
          },
        },
      );
    }

    lastWarnings = (response.warnings ?? []).map((warning) => warning.message);
    const body = response.output;
    if (!isRecord(body) || !Array.isArray(body.cases) || !Array.isArray(body.coverage_map)) {
      failureOrigin = 'brain';
      lastErrors = [
        {
          path: '$.output',
          code: 'case_schema_invalid',
          message: `Brain 未返回可用的用例集（status=${response.status}）`,
        },
      ];
    } else {
      const compiled = selectedCaseList(
        body.cases.map((raw) =>
          compileCase(raw, {
            now,
            promptVersion,
            model: adapterModel,
            planId: input.plan.plan_id,
            capabilityTable,
          }),
        ),
        selectedIds,
      );
      const coverage = mergeCoverageMaps([
        declaredCoverage(body.coverage_map, selectedIds),
        deriveCoverageMap(compiled),
      ]);
      const validation = validateCasesStatic(compiled, input.plan, {
        ...staticOptions,
        capabilityTableEntries: capabilityTable.entries,
        requiredTestPointIds: batch.testPointIds,
      });
      if (validation.passed) {
        return {
          success: {
            cases: compiled,
            coverage,
            questions: asQuestions(body.questions),
            gaps: asGaps(body.gaps),
          },
          attempts,
        };
      }
      failureOrigin = 'case_static';
      lastErrors = validation.errors;
    }
    if (attempt < maxAttempts) {
      request = nextAttemptRequest(request, {
        attempt: attempt + 1,
        now,
        validation_errors: lastErrors,
      });
    }
  }

  const caseStaticFailure = failureOrigin === 'case_static';
  throw new V1Error(
    'BLOCKED',
    `用例设计在 ${attempts} 次尝试后仍未通过校验：${lastErrors[0]?.message ?? '未知错误'}`,
    {
      reasonCode: caseStaticFailure ? 'case_static_invalid' : 'brain_invalid_after_retries',
      hint: caseStaticFailure
        ? '按 validation_errors 修正用例生成后重试'
        : '检查 Brain 输出或补齐测试点上下文后重试',
      details: {
        stage: 'design',
        batch: batch.testPointIds,
        validation_errors: lastErrors,
        attempts,
        warnings: lastWarnings,
      },
    },
  );
}

interface LegacyMaterialResult {
  cases: TestCaseV1[];
  coverage: CoverageMapEntry[];
  gaps: Gap[];
  testPoints: TestPoint[];
}

export interface AppendSyntheticOptions {
  /** 是否允许写用例合成测试点进入 write_sandbox；只读执行模式下为 false。 */
  allowWrite?: boolean;
  /** 已知验收标准 ID；提供时只保留命中的验收标准引用，避免把普通需求 ID 写入计划。 */
  acceptanceCriteria?: readonly string[];
  /** 合并能力表；提供时保留其中已登记的项目能力需求。 */
  capabilityTable?: CapabilityTableView;
}

function normalizeSyntheticTestPoint(
  raw: TestPoint,
  knownAcceptanceCriteria: ReadonlySet<string> | undefined,
  capabilityTable?: CapabilityTableView,
): TestPoint {
  const point = structuredClone(raw);
  if (knownAcceptanceCriteria !== undefined) {
    point.acceptance_criterion_ids = (point.acceptance_criterion_ids ?? []).filter((id) =>
      knownAcceptanceCriteria.has(id),
    );
  }
  const tableNames = capabilityTable ? new Set(capabilityTable.names) : undefined;
  point.capability_requirements = (point.capability_requirements ?? []).filter(
    (name) =>
      tableNames?.has(name) === true || capabilityAvailability(name, capabilityTable) !== undefined,
  );
  return point;
}

function appendLegacySourceRefs(plan: TestPlan, point: TestPoint): void {
  const sources = [...(plan.sources ?? [])];
  const seen = new Set(sources.map((source) => source.ref_id));
  for (const ref of point.oracle?.source_refs ?? []) {
    if (typeof ref !== 'string' || !ref.startsWith('legacy_case:') || seen.has(ref)) {
      continue;
    }
    seen.add(ref);
    sources.push({ ref_id: ref, kind: 'doc', locator: ref, trust: 'untrusted' });
  }
  plan.sources = sources;
}

/**
 * 把合成测试点追加到计划并归入对应执行阶段（只读 / 写沙箱），
 * 使计划摘要、覆盖映射与用例追溯链保持一致；只读执行模式下跳过写测试点，
 * 由 G4 按「只读阶段不得含写用例」拒绝。
 */
export function appendSyntheticTestPoints(
  plan: TestPlan,
  testPoints: readonly TestPoint[],
  options: AppendSyntheticOptions = {},
): boolean {
  if (testPoints.length === 0) {
    return false;
  }
  const allowWrite = options.allowWrite !== false;
  const knownAcceptanceCriteria = options.acceptanceCriteria
    ? new Set(options.acceptanceCriteria)
    : undefined;
  const existing = new Set((plan.test_points ?? []).map((point) => point.test_point_id));
  let changed = false;
  for (const rawPoint of testPoints) {
    if (existing.has(rawPoint.test_point_id)) {
      continue;
    }
    if (rawPoint.needs_write === true && !allowWrite) {
      continue;
    }
    const point = normalizeSyntheticTestPoint(rawPoint, knownAcceptanceCriteria, options.capabilityTable);
    appendLegacySourceRefs(plan, point);
    plan.test_points = [...(plan.test_points ?? []), point];
    existing.add(point.test_point_id);
    changed = true;
    const phaseName = point.needs_write === true ? 'write_sandbox' : 'readonly';
    const phases = plan.strategy?.phases ?? [];
    plan.strategy = {
      ...(plan.strategy ?? {
        risk_formula: '',
        scale: '1-5',
        high_risk_threshold: 12,
        autonomy_level: 'L1',
        phases: [],
      }),
      phases,
    };
    let phase = phases.find((entry) => entry.phase === phaseName);
    if (!phase) {
      phase = { phase: phaseName, test_point_ids: [] };
      phases.push(phase);
    }
    if (!phase.test_point_ids.includes(point.test_point_id)) {
      phase.test_point_ids.push(point.test_point_id);
    }
  }
  return changed;
}

function processLegacyMaterials(
  input: RunDesignInput,
  now: Date,
  knownRequirementIds: readonly string[],
): LegacyMaterialResult {
  const cases: TestCaseV1[] = [];
  const coverage: CoverageMapEntry[] = [];
  const gaps: Gap[] = [];
  const testPoints: TestPoint[] = [];
  for (const material of input.bundle.materials ?? []) {
    if (material.kind !== 'legacy_case') {
      continue;
    }
    const text = asString(material.extracted?.text);
    if (!text) {
      continue;
    }
    let parsed: unknown;
    try {
      parsed = YAML.parse(text);
    } catch {
      gaps.push(legacyGap(material.material_id, `旧用例材料 ${material.material_id} 不是可解析的 YAML`));
      continue;
    }
    if (!isRecord(parsed)) {
      gaps.push(legacyGap(material.material_id, `旧用例材料 ${material.material_id} 顶层必须是对象`));
      continue;
    }
    if (isRecord(parsed.source) && parsed.source.kind === 'manual') {
      const manual = structuredClone(parsed) as unknown as TestCaseV1;
      cases.push(manual);
      const pointId = manual.test_point_ids?.[0];
      if (typeof pointId === 'string') {
        coverage.push({ test_point_id: pointId, case_ids: [manual.id] });
      }
      continue;
    }
    const adapted = adaptLegacyCase(parsed, {
      plan: input.plan,
      planId: input.plan.plan_id,
      sourceFile: material.source?.locator,
      sourceSha256: material.source?.sha256 ?? sha256Hex(text),
      knownRequirementIds,
      now,
    });
    if (!adapted.ok || !adapted.case) {
      gaps.push(
        legacyGap(
          material.material_id,
          `旧用例规范化失败：${adapted.errors.map((item) => item.message).join('；')}`,
        ),
      );
      continue;
    }
    cases.push(adapted.case);
    if (adapted.syntheticTestPoint && adapted.testPoint) {
      testPoints.push(adapted.testPoint);
    }
    const pointId = adapted.case.test_point_ids[0];
    coverage.push({ test_point_id: pointId, case_ids: [adapted.case.id] });
  }
  return { cases, coverage, gaps, testPoints };
}

/**
 * 设计阶段入口：按策略阶段分批调用 Brain `design`，编译并静态校验用例；
 * 同时把输入材料中的旧用例规范化（legacy_import）或原样交给 G4（manual）。
 */
export async function runDesign(input: RunDesignInput): Promise<RunDesignResult> {
  const options = input.options ?? {};
  const now = options.now ?? input.now ?? new Date();
  const projectDir =
    options.projectDir ?? (input.taskDir ? path.resolve(input.taskDir, '..', '..') : undefined);
  let capabilityTable = options.capabilityTable;
  if (!capabilityTable) {
    let project: ReturnType<typeof loadProject> | undefined;
    if (projectDir && fs.existsSync(path.join(projectDir, 'project.yaml'))) {
      try {
        project = loadProject(projectDir);
      } catch {
        project = undefined;
      }
    }
    capabilityTable = buildCapabilityTable(input.bundle, project);
  }
  const language =
    input.bundle.task?.delivery?.language ?? input.bundle.project?.language ?? 'zh-CN';
  const batchLimit = options.batchLimit ?? DESIGN_BATCH_LIMIT;
  const batches = planDesignBatches(input.plan, batchLimit);
  const maxCalls = input.config.brain.budget.max_calls_per_task;
  if (maxCalls > 0 && batches.length > maxCalls) {
    throw new V1Error(
      'BRAIN_BUDGET_EXCEEDED',
      `用例设计需要 ${batches.length} 次 Brain 调用，超过任务上限 ${maxCalls}`,
      {
        reasonCode: 'brain_calls_exceeded',
        hint: '合并测试点或调高 brain.budget.max_calls_per_task 后重试',
        details: { batches: batches.length, max_calls: maxCalls },
      },
    );
  }
  const staticOptions = buildCaseStaticGateOptions({
    plan: input.plan,
    bundle: input.bundle,
    model: input.model,
    projectDir,
    knowledgeStore: options.knowledgeStore ?? null,
    capabilityTable: capabilityTable.names,
    now,
    currentVersionRef: options.currentVersionRef,
  });
  const maxAttempts = Math.max(
    1,
    options.maxAttempts ?? input.config.brain.max_attempts ?? DEFAULT_MAX_ATTEMPTS,
  );
  const sleep = options.sleep ?? defaultSleep;
  const baseDelayMs = options.retryBaseDelayMs ?? 500;

  const cases: TestCaseV1[] = [];
  const batchCoverage: CoverageMapEntry[] = [];
  const questions: QuestionV1[] = [];
  const gaps: Gap[] = [];
  let totalAttempts = 0;
  for (let index = 0; index < batches.length; index += 1) {
    const batch = batches[index]!;
    const { success, attempts } = await runBatch(input, batch, index, {
      options,
      capabilityTable,
      staticOptions,
      language,
      maxAttempts,
      sleep,
      baseDelayMs,
      now,
    });
    totalAttempts += attempts;
    cases.push(...success.cases);
    batchCoverage.push(...success.coverage);
    mergeQuestions(questions, success.questions);
    mergeGaps(gaps, success.gaps);
  }

  const knownRequirementIds =
    staticOptions.traceability !== undefined
      ? [...staticOptions.traceability.requirementRefs]
      : (input.bundle.task?.acceptance_criteria ?? []).map((item) => item.id);
  const legacy = processLegacyMaterials(input, now, knownRequirementIds);
  mergeGaps(gaps, legacy.gaps);
  appendSyntheticTestPoints(input.plan, legacy.testPoints, {
    allowWrite: executionModeAllowsWrite(input.bundle),
    acceptanceCriteria: (input.bundle.task?.acceptance_criteria ?? []).map((item) => item.id),
    capabilityTable,
  });
  const allCasesBeforeValidate = [...cases, ...legacy.cases];
  if (legacy.cases.length > 0 || cases.length > 0) {
    const finalValidation = validateCasesStatic(allCasesBeforeValidate, input.plan, {
      ...staticOptions,
      capabilityTableEntries: capabilityTable.entries,
      requiredTestPointIds: undefined,
    });
    if (!finalValidation.passed) {
      throw new V1Error(
        'BLOCKED',
        `用例静态校验失败：${finalValidation.errors[0]?.message ?? '未知错误'}`,
        {
          reasonCode: 'case_static_invalid',
          hint: '修正旧用例材料或人工用例后重试',
          details: { validation_errors: finalValidation.errors },
        },
      );
    }
  }
  const coverageMap = mergeCoverageMaps([
    batchCoverage,
    legacy.coverage,
    deriveCoverageMap(allCasesBeforeValidate),
  ]);
  return {
    cases: allCasesBeforeValidate,
    coverage_map: coverageMap,
    questions,
    gaps,
    attempts: totalAttempts,
    plan: input.plan,
  };
}
