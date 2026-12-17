import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';

import { AitestError, blockedToolError, configError, usageError } from './errors.js';
import {
  containsAssertion,
  countAssertion,
  equalsAssertion,
  getJsonPath,
  jsonPathExistsAssertion,
  lengthAssertion,
  regexAssertion,
  urlAssertion,
} from './assertions.js';
import { nowIso, relativePosix, sha256File } from './fsx.js';
import { previewSafe } from './redact.js';
import { pollUntil } from './poll.js';
import type { PollOptions, PollOutcome } from './poll.js';
import { computeResourceHash, environmentMeta, versionMeta } from './runMeta.js';
import { evaluateStateRule } from './stateRule.js';
import { effectiveDeclarations, isBlockedActionText } from './policy.js';
import {
  classifyBlockedCode,
  countBlockedByCategory,
  normalizeBlocker,
  splitBlockers,
} from './blocked.js';
import { isSecretRef, resolveSecretRef } from './secrets.js';
import { parseDocument } from './document.js';
import type {
  AssertionResult,
  BlockedCategory,
  CaseCaptureSpec,
  CaseDefinition,
  CaseMigrationInfo,
  CaseStep,
  CaptureInterfaceSpec,
  ConsoleEntry,
  DataPrecondition,
  DataProbeSpec,
  DownloadRecord,
  EvidenceRef,
  ExchangeEvidence,
  ExpectedItem,
  ExpectedItemEvidence,
  GuardViolation,
  LoadedProject,
  RunResult,
  ScreenshotOptions,
  ScreenshotOutcome,
  StepResult,
  StepStatus,
  VerificationInfo,
} from '../types.js';

export const CASE_ACTIONS = [
  'goto',
  'login',
  'click_link',
  'click',
  'select',
  'choose',
  'fill',
  'hover',
  'press',
  'auth_prompt',
  'expect_visible',
  'expect_text',
  'expect_value',
  'expect_count',
  'expect_url',
  'assert_data_distinct',
  'http_get',
  'wait_for_response',
  'expect_response',
  'screenshot',
  'download',
  'expect_file',
  'expect_document',
] as const;

export type CaseAction = (typeof CASE_ACTIONS)[number];

export const DEFAULT_ASSERTION_TIMEOUT_MS = 5_000;
export const DEFAULT_POLL_INTERVAL_MS = 100;

export interface PageQuery {
  visible: boolean;
  text: string;
  count: number;
}

export interface HttpResponse {
  status: number;
  body: unknown;
  raw: string;
}

export interface SelectOptionInput {
  selector: string;
  text?: string;
  value?: string;
  /** 多选：逐项勾选；提供时忽略 text/value。 */
  values?: string[];
  option_selector?: string;
  /** 等待选项展开的超时；默认 5000ms，打开失败重试一次。 */
  option_timeout_ms?: number;
}

export interface ResponseWindow {
  /** 只匹配该序号之后捕获的响应（交互窗口起点）。 */
  sinceIndex?: number;
  /** 消费匹配到的响应，避免后续断言复用同一条。 */
  consume?: boolean;
}

export interface FieldValue {
  value: string;
  tag: string;
  count: number;
  visible: boolean;
}

export interface AuthPromptInput {
  container?: string;
  username_selector: string;
  password_selector: string;
  submit_selector: string;
  username: string;
  password: string;
  success_selector?: string;
  failure_selector?: string;
  timeout_ms?: number;
}

export interface DownloadInput {
  selector?: string;
  text?: string;
  url?: string;
  path?: string;
  name?: string;
  timeout_ms?: number;
  max_bytes?: number;
}

export interface DownloadOutcome {
  record: {
    filename: string;
    content_type?: string;
    size: number;
    sha256: string;
    /** 相对项目目录的证据路径。 */
    evidence_path: string;
  };
  /** 绝对路径，仅供本进程内读取；不写入结果。 */
  file: string;
  evidence: EvidenceRef;
}

export interface AuthPromptOutcome {
  submitted: boolean;
  success?: boolean;
  failure?: boolean;
  message?: string;
  url: string;
}

export interface ResponseMatcher {
  interfaceId?: string;
  url_contains?: string;
  url_equals?: string;
  url_regex?: string;
  method?: string;
  timeout_ms?: number;
}

export interface CaseDriver {
  goto: (url: string) => Promise<string>;
  login: () => Promise<string>;
  clickLink: (text: string) => Promise<string>;
  click: (selector: string, text?: string) => Promise<string>;
  select: (input: SelectOptionInput) => Promise<string[] | void>;
  fill: (selector: string, value: string) => Promise<void>;
  /** 悬停到元素上，用于展开提示浮层或子菜单。 */
  hover?: (selector: string, options?: { timeout_ms?: number }) => Promise<void>;
  /** 读取输入框/下拉框当前值；用于输入回读断言。 */
  value?: (selector: string) => Promise<FieldValue>;
  /** 按键；带 selector 时先聚焦该元素。 */
  press?: (key: string, selector?: string) => Promise<void>;
  /** 在页面内二次认证弹窗中注入凭据并提交。 */
  authPrompt?: (input: AuthPromptInput) => Promise<AuthPromptOutcome>;
  /** 触发浏览器下载或按声明地址拉取文件，落到证据目录。 */
  download?: (input: DownloadInput) => Promise<DownloadOutcome>;
  /** 按模式截图；支持元素截图以完整保留固定定位弹窗。 */
  screenshotWithOptions?: (
    name: string,
    options: ScreenshotOptions,
  ) => Promise<ScreenshotOutcome | undefined>;
  query: (selector: string) => Promise<PageQuery>;
  /** 批量读取同一选择器命中的文本，用于数据区分力探测。 */
  texts: (selector: string) => Promise<string[]>;
  httpGet: (url: string) => Promise<HttpResponse>;
  /** 当前已捕获响应数量，用于限定 expect_response 的匹配窗口。 */
  responseMark?: () => number;
  waitForResponse: (
    matcher: ResponseMatcher,
    window?: ResponseWindow,
  ) => Promise<ExchangeEvidence | undefined>;
  lastResponse: (
    matcher: ResponseMatcher,
    window?: ResponseWindow,
  ) => ExchangeEvidence | undefined;
  screenshot: (name: string) => Promise<EvidenceRef | undefined>;
  guardViolations: () => Promise<GuardViolation[]>;
  currentUrl: () => string;
  /** 当前运行已采集的控制台错误；浏览器驱动实现，测试驱动可省略。 */
  consoleErrors?: () => ConsoleEntry[];
}

export interface ReadbackSpec {
  url_contains?: string;
  url_equals?: string;
  visible?: string;
  text_contains?: { selector: string; contains: string };
  count?: { selector: string; equals?: number; min?: number; max?: number };
}

export interface CaseValidation {
  definition?: CaseDefinition;
  errors: string[];
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value : undefined;
}

export function parseIdList(
  value: unknown,
  field: string,
  errors: string[],
  scope: string,
): string[] | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!Array.isArray(value)) {
    errors.push(`${scope} 的 ${field} 必须是字符串数组`);
    return undefined;
  }
  const result: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string' || item.trim().length === 0) {
      errors.push(`${scope} 的 ${field} 只能包含非空字符串`);
      continue;
    }
    const trimmed = item.trim();
    if (!result.includes(trimmed)) {
      result.push(trimmed);
    }
  }
  return result;
}

function asNumberValue(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** 断言步骤可用的轮询参数；未声明时使用默认 5s / 100ms。 */
export function assertionPollOptions(step: CaseStep): PollOptions {
  const timeout = asNumberValue(step.timeout_ms);
  const interval = asNumberValue(step.poll_interval);
  return {
    timeoutMs: timeout ?? DEFAULT_ASSERTION_TIMEOUT_MS,
    intervalMs: interval ?? DEFAULT_POLL_INTERVAL_MS,
  };
}

function withPollMeta(
  assertion: AssertionResult,
  selector: string | undefined,
  outcome: PollOutcome<unknown>,
): AssertionResult {
  return {
    ...assertion,
    ...(selector ? { selector } : {}),
    attempts: outcome.attempts,
    elapsed_ms: outcome.elapsedMs,
  };
}

/** 失败信息必须能说明：选择器、期望、最后观测值、耗时与轮询次数。 */
export function describeAssertionFailure(assertion: AssertionResult): string {
  const parts = [`期望 ${assertion.expected}`, `最后观测 ${assertion.actual}`];
  if (assertion.selector) {
    parts.push(`选择器 ${assertion.selector}`);
  }
  if (assertion.elapsed_ms !== undefined) {
    parts.push(`耗时 ${assertion.elapsed_ms}ms`);
  }
  if (assertion.attempts !== undefined) {
    parts.push(`轮询 ${assertion.attempts} 次`);
  }
  return parts.join('，');
}

/** readback 允许的键；未列出的键一律视为配置错误，避免拼错后静默不观测。 */
export const READBACK_KEYS = ['url_contains', 'url_equals', 'visible', 'text_contains', 'count'] as const;

/** 会改变页面状态的交互动作；其效果必须由后续观测步骤承担。 */
export const INTERACTION_ACTIONS = new Set([
  'click',
  'click_link',
  'select',
  'choose',
  'fill',
  'hover',
  'press',
  'auth_prompt',
]);

/** 该步骤是否声明了可复核的断言或回读；证据门禁与覆盖率校验共用。 */
export function stepHasExpectation(step: CaseStep): boolean {
  const readback = step.readback as ReadbackSpec | undefined;
  if (
    readback &&
    typeof readback === 'object' &&
    READBACK_KEYS.some((key) => readback[key] !== undefined)
  ) {
    return true;
  }
  if (
    [
      'expect_visible',
      'expect_text',
      'expect_value',
      'expect_count',
      'expect_url',
      'expect_file',
      'expect_document',
      'assert_data_distinct',
    ].includes(step.action)
  ) {
    return true;
  }
  if (step.action === 'auth_prompt' && (step.success_selector || step.failure_selector)) {
    return true;
  }
  if (step.data_probe) {
    return true;
  }
  // http_get / wait_for_response / expect_response 即使未写 expect，也会断言 2xx 状态。
  return ['http_get', 'wait_for_response', 'expect_response'].includes(step.action);
}

const NON_OBSERVING_ACTIONS = new Set(['goto', 'login', 'screenshot', 'download']);

/**
 * 交互步骤的效果只能由其后、且中间没有其他交互步骤的第一个观测步骤承担。
 * 两个交互之间没有观测时，前一个交互视为未观测；导航/登录/截图不打断归属。
 */
export function stepWithoutEvidence(steps: CaseStep[], index: number): boolean {
  const step = steps[index];
  if (!step || NON_OBSERVING_ACTIONS.has(step.action) || stepHasExpectation(step)) {
    return false;
  }
  if (!INTERACTION_ACTIONS.has(step.action)) {
    return true;
  }
  for (let cursor = index + 1; cursor < steps.length; cursor += 1) {
    const next = steps[cursor];
    if (!next) {
      continue;
    }
    if (INTERACTION_ACTIONS.has(next.action)) {
      return true;
    }
    if (stepHasExpectation(next)) {
      return false;
    }
  }
  return true;
}

function parseReadback(value: unknown, errors: string[], stepId: string): ReadbackSpec | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    errors.push(`步骤 ${stepId} 的 readback 必须是对象`);
    return undefined;
  }
  const raw = value as Record<string, unknown>;
  const errorsBefore = errors.length;
  const unknownKeys = Object.keys(raw).filter(
    (key) => !(READBACK_KEYS as readonly string[]).includes(key),
  );
  if (unknownKeys.length > 0) {
    errors.push(
      `步骤 ${stepId} 的 readback 含未知键：${unknownKeys.join(', ')}（可用：${READBACK_KEYS.join(' / ')}）`,
    );
  }
  const spec: ReadbackSpec = {};
  if (raw.url_contains !== undefined) {
    const text = asString(raw.url_contains);
    if (!text) {
      errors.push(`步骤 ${stepId} 的 readback.url_contains 必须是非空字符串`);
    } else {
      spec.url_contains = text;
    }
  }
  if (raw.url_equals !== undefined) {
    const text = asString(raw.url_equals);
    if (!text) {
      errors.push(`步骤 ${stepId} 的 readback.url_equals 必须是非空字符串`);
    } else {
      spec.url_equals = text;
    }
  }
  if (raw.visible !== undefined) {
    const text = asString(raw.visible);
    if (!text) {
      errors.push(`步骤 ${stepId} 的 readback.visible 必须是选择器字符串`);
    } else {
      spec.visible = text;
    }
  }
  if (raw.text_contains !== undefined) {
    const item = raw.text_contains;
    const record = item && typeof item === 'object' ? (item as Record<string, unknown>) : undefined;
    const selector = record ? asString(record.selector) : undefined;
    const contains = record ? asString(record.contains) : undefined;
    if (!selector || !contains) {
      errors.push(`步骤 ${stepId} 的 readback.text_contains 需要 selector 与 contains`);
    } else {
      spec.text_contains = { selector, contains };
    }
  }
  if (raw.count !== undefined) {
    const item = raw.count;
    const record = item && typeof item === 'object' ? (item as Record<string, unknown>) : undefined;
    const selector = record ? asString(record.selector) : undefined;
    const equals = record ? asNumberValue(record.equals) : undefined;
    const min = record ? asNumberValue(record.min) : undefined;
    const max = record ? asNumberValue(record.max) : undefined;
    if (!selector || (equals === undefined && min === undefined && max === undefined)) {
      errors.push(`步骤 ${stepId} 的 readback.count 需要 selector 以及 equals/min/max 之一`);
    } else {
      spec.count = { selector, equals, min, max };
    }
  }
  if (errors.length === errorsBefore && Object.keys(spec).length === 0) {
    errors.push(
      `步骤 ${stepId} 的 readback 不能为空：至少需要 ${READBACK_KEYS.join(' / ')} 之一，否则不会产生任何观测`,
    );
  }
  return spec;
}

const COVER_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

function parseExpectedItems(value: unknown, errors: string[]): ExpectedItem[] | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!Array.isArray(value)) {
    errors.push('expected_items 必须是数组');
    return undefined;
  }
  const items: ExpectedItem[] = [];
  const seen = new Set<string>();
  value.forEach((raw, index) => {
    const record = raw && typeof raw === 'object' && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : undefined;
    if (!record) {
      errors.push(`expected_items[${index}] 必须是对象`);
      return;
    }
    const id = asString(record.id);
    if (!id || !COVER_ID_PATTERN.test(id)) {
      errors.push(`expected_items[${index}] 的 id 不合法：${String(record.id)}`);
      return;
    }
    if (seen.has(id)) {
      errors.push(`expected_items 的 id 重复：${id}`);
      return;
    }
    seen.add(id);
    const description = asString(record.description);
    if (!description) {
      errors.push(`预期项 ${id} 缺少 description`);
    }
    const criterion =
      record.criterion === undefined || record.criterion === 'machine'
        ? 'machine'
        : record.criterion === 'manual'
          ? 'manual'
          : undefined;
    if (!criterion) {
      errors.push(`预期项 ${id} 的 criterion 只能是 machine 或 manual`);
    }
    let manualEvidence: ExpectedItem['manual_evidence'];
    if (record.manual_evidence !== undefined) {
      const evidenceRaw = record.manual_evidence;
      const evidenceRecord =
        evidenceRaw && typeof evidenceRaw === 'object' && !Array.isArray(evidenceRaw)
          ? (evidenceRaw as Record<string, unknown>)
          : undefined;
      const by = evidenceRecord ? asString(evidenceRecord.confirmed_by) : undefined;
      const at = evidenceRecord ? asString(evidenceRecord.confirmed_at) : undefined;
      if (!by || !at) {
        errors.push(`预期项 ${id} 的 manual_evidence 需要 confirmed_by 与 confirmed_at`);
      } else {
        manualEvidence = {
          confirmed_by: by,
          confirmed_at: at,
          evidence: evidenceRecord ? asString(evidenceRecord.evidence) : undefined,
        };
      }
    }
    if (criterion === 'machine' && manualEvidence) {
      errors.push(`预期项 ${id} 是 machine，不应提供 manual_evidence`);
    }
    const stepIds = parseIdList(record.step_ids, 'step_ids', errors, `预期项 ${id}`);
    items.push({
      id,
      description: description ?? '',
      criterion: criterion ?? 'machine',
      ...(manualEvidence ? { manual_evidence: manualEvidence } : {}),
      ...(stepIds && stepIds.length > 0 ? { step_ids: stepIds } : {}),
    });
  });
  return items;
}

function parseDataPreconditions(value: unknown, errors: string[]): DataPrecondition[] | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!Array.isArray(value)) {
    errors.push('data_preconditions 必须是数组');
    return undefined;
  }
  const items: DataPrecondition[] = [];
  const seen = new Set<string>();
  value.forEach((raw, index) => {
    const record = raw && typeof raw === 'object' && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : undefined;
    if (!record) {
      errors.push(`data_preconditions[${index}] 必须是对象`);
      return;
    }
    const id = asString(record.id);
    if (!id || !COVER_ID_PATTERN.test(id)) {
      errors.push(`data_preconditions[${index}] 的 id 不合法：${String(record.id)}`);
      return;
    }
    if (seen.has(id)) {
      errors.push(`data_preconditions 的 id 重复：${id}`);
      return;
    }
    seen.add(id);
    const description = asString(record.description);
    if (!description) {
      errors.push(`数据前提 ${id} 缺少 description`);
    }
    const minDistinct = record.min_distinct === undefined ? undefined : asNumberValue(record.min_distinct);
    if (record.min_distinct !== undefined && (minDistinct === undefined || minDistinct < 2)) {
      errors.push(`数据前提 ${id} 的 min_distinct 必须是不小于 2 的整数`);
    }
    items.push({
      id,
      description: description ?? '',
      ...(minDistinct !== undefined ? { min_distinct: Math.floor(minDistinct) } : {}),
      ...(asString(record.dimension) ? { dimension: asString(record.dimension) } : {}),
    });
  });
  return items;
}

function parseCaptureInterface(
  raw: unknown,
  index: number,
  errors: string[],
): CaptureInterfaceSpec | undefined {
  const record = raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : undefined;
  if (!record) {
    errors.push(`capture.interfaces[${index}] 必须是对象`);
    return undefined;
  }
  const id = asString(record.id);
  if (!id || !COVER_ID_PATTERN.test(id)) {
    errors.push(`capture.interfaces[${index}] 的 id 不合法：${String(record.id)}`);
    return undefined;
  }
  const urlContains = asString(record.url_contains);
  const urlEquals = asString(record.url_equals);
  const urlRegex = asString(record.url_regex);
  if (!urlContains && !urlEquals && !urlRegex) {
    errors.push(`capture 接口 ${id} 需要 url_contains、url_equals 或 url_regex 之一`);
  }
  if (urlRegex) {
    try {
      new RegExp(urlRegex);
    } catch (error) {
      errors.push(`capture 接口 ${id} 的 url_regex 不合法：${(error as Error).message}`);
    }
  }
  const method = asString(record.method);
  return {
    id,
    ...(urlContains ? { url_contains: urlContains } : {}),
    ...(urlEquals ? { url_equals: urlEquals } : {}),
    ...(urlRegex ? { url_regex: urlRegex } : {}),
    ...(method ? { method: method.toUpperCase() } : {}),
  };
}

function parseCapture(value: unknown, errors: string[]): CaseCaptureSpec | undefined {
  if (value === undefined) {
    return undefined;
  }
  const record = value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
  if (!record) {
    errors.push('capture 必须是对象');
    return undefined;
  }
  const mode =
    record.response === undefined
      ? 'declared'
      : record.response === 'declared' || record.response === 'all' || record.response === 'none'
        ? record.response
        : undefined;
  if (!mode) {
    errors.push('capture.response 只能是 declared、all 或 none');
  }
  const maxBody = record.max_body_bytes === undefined
    ? 256 * 1024
    : asNumberValue(record.max_body_bytes);
  if (maxBody === undefined || maxBody <= 0) {
    errors.push('capture.max_body_bytes 必须是正数');
  }
  const interfaces: CaptureInterfaceSpec[] = [];
  const seen = new Set<string>();
  if (record.interfaces !== undefined) {
    if (!Array.isArray(record.interfaces)) {
      errors.push('capture.interfaces 必须是数组');
    } else {
      record.interfaces.forEach((item, index) => {
        const parsed = parseCaptureInterface(item, index, errors);
        if (!parsed) {
          return;
        }
        if (seen.has(parsed.id)) {
          errors.push(`capture.interfaces 的 id 重复：${parsed.id}`);
          return;
        }
        seen.add(parsed.id);
        interfaces.push(parsed);
      });
    }
  }
  if (mode === 'declared' && interfaces.length === 0) {
    errors.push('capture.response=declared 时必须在 capture.interfaces 中声明至少一个接口');
  }
  return {
    response: mode ?? 'declared',
    max_body_bytes: maxBody && maxBody > 0 ? Math.floor(maxBody) : 256 * 1024,
    interfaces,
  };
}

/** 用例未声明 capture 时沿用项目档案的默认捕获范围（默认只抓声明接口）。 */
export function effectiveCaseCapture(
  project: LoadedProject,
  definition: CaseDefinition,
): CaseCaptureSpec {
  if (definition.capture) {
    return definition.capture;
  }
  const projectCapture = project.data.network?.capture;
  return {
    response: projectCapture?.response ?? 'declared',
    max_body_bytes: projectCapture?.max_body_bytes ?? 256 * 1024,
    interfaces: [],
  };
}

function parseDataProbe(
  value: unknown,
  errors: string[],
  stepId: string,
  action: string,
): DataProbeSpec | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!['select', 'choose', 'click'].includes(action)) {
    errors.push(`步骤 ${stepId} 的 data_probe 只能用于 select、choose 或 click`);
    return undefined;
  }
  const record =
    value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  if (!record) {
    errors.push(`步骤 ${stepId} 的 data_probe 必须是对象`);
    return undefined;
  }
  const target = asString(record.value);
  const valueSelector = asString(record.value_selector);
  const rowSelector = asString(record.row_selector);
  if (!target) {
    errors.push(`步骤 ${stepId} 的 data_probe.value 必须是非空字符串`);
  }
  if (!valueSelector) {
    errors.push(`步骤 ${stepId} 的 data_probe.value_selector 必须是非空字符串`);
  }
  if (!rowSelector) {
    errors.push(`步骤 ${stepId} 的 data_probe.row_selector 必须是非空字符串`);
  }
  const minDistinct =
    record.min_distinct === undefined ? undefined : asNumberValue(record.min_distinct);
  if (record.min_distinct !== undefined && (minDistinct === undefined || minDistinct < 2)) {
    errors.push(`步骤 ${stepId} 的 data_probe.min_distinct 必须是不小于 2 的整数`);
  }
  if (!target || !valueSelector || !rowSelector) {
    return undefined;
  }
  return {
    value: target,
    value_selector: valueSelector,
    row_selector: rowSelector,
    ...(minDistinct !== undefined ? { min_distinct: Math.floor(minDistinct) } : {}),
  };
}

function parseMigration(value: unknown, errors: string[]): CaseMigrationInfo | undefined {
  if (value === undefined) {
    return undefined;
  }
  const record =
    value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  if (!record) {
    errors.push('migration 必须是对象');
    return undefined;
  }
  if (record.schema !== 'aitest/case-migration@1') {
    errors.push('migration.schema 必须为 aitest/case-migration@1');
  }
  if (record.status !== 'draft') {
    errors.push('migration.status 只能为 draft');
  }
  const generatedAt = asString(record.generated_at);
  const generatedBy = asString(record.generated_by);
  const sourceFile = asString(record.source_file);
  const sourceSha = asString(record.source_sha256);
  if (!generatedAt) {
    errors.push('migration.generated_at 必须是非空字符串');
  }
  if (!generatedBy) {
    errors.push('migration.generated_by 必须是非空字符串');
  }
  if (!sourceFile) {
    errors.push('migration.source_file 必须是非空字符串');
  }
  if (!sourceSha) {
    errors.push('migration.source_sha256 必须是非空字符串');
  }
  if (!generatedAt || !generatedBy || !sourceFile || !sourceSha) {
    return undefined;
  }
  return {
    schema: 'aitest/case-migration@1',
    status: 'draft',
    generated_at: generatedAt,
    generated_by: generatedBy,
    source_file: sourceFile,
    source_sha256: sourceSha,
  };
}

export function parseCaseDefinition(raw: unknown): CaseValidation {
  const errors: string[] = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { errors: ['用例内容必须是 YAML 对象'] };
  }
  const record = raw as Record<string, unknown>;
  const id = asString(record.id);
  if (!id) {
    errors.push('缺少用例 id');
  }
  if (id && !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id)) {
    errors.push(`用例 id 不合法：${id}（只能包含字母、数字、点、下划线和短横线）`);
  }
  const title = asString(record.title);
  if (!title) {
    errors.push('缺少用例 title');
  }
  if (record.schema !== undefined && record.schema !== 'aitest/case@1') {
    errors.push('schema 必须为 aitest/case@1（或省略）');
  }
  const requirementIds = parseIdList(record.requirement_ids, 'requirement_ids', errors, '用例');
  const knowledgeRefs = parseIdList(record.knowledge_refs, 'knowledge_refs', errors, '用例');
  const readOnly = record.read_only;
  if (readOnly !== undefined && readOnly !== true) {
    errors.push('阶段一只支持只读用例，read_only 必须为 true（或省略）');
  }
  const rawSteps = record.steps;
  if (!Array.isArray(rawSteps) || rawSteps.length === 0) {
    errors.push('steps 必须是非空数组');
    return { errors };
  }
  const steps: CaseStep[] = [];
  const seenIds = new Set<string>();
  rawSteps.forEach((item, index) => {
    const stepRecord =
      item && typeof item === 'object' && !Array.isArray(item)
        ? (item as Record<string, unknown>)
        : undefined;
    if (!stepRecord) {
      errors.push(`步骤 #${index + 1} 必须是对象`);
      return;
    }
    const action = asString(stepRecord.action);
    if (!action || !(CASE_ACTIONS as readonly string[]).includes(action)) {
      errors.push(`步骤 #${index + 1} 的 action 不支持：${String(stepRecord.action)}，可选：${CASE_ACTIONS.join(', ')}`);
      return;
    }
    const stepId = asString(stepRecord.id) ?? `s${index + 1}`;
    if (seenIds.has(stepId)) {
      errors.push(`步骤 id 重复：${stepId}`);
    }
    seenIds.add(stepId);
    const step: CaseStep = { ...stepRecord, id: stepId, action };
    const stepRequirementIds = parseIdList(
      stepRecord.requirement_ids,
      'requirement_ids',
      errors,
      `步骤 ${stepId}`,
    );
    const stepKnowledgeRefs = parseIdList(
      stepRecord.knowledge_refs,
      'knowledge_refs',
      errors,
      `步骤 ${stepId}`,
    );
    if (stepRequirementIds) {
      step.requirement_ids = stepRequirementIds;
    }
    if (stepKnowledgeRefs) {
      step.knowledge_refs = stepKnowledgeRefs;
    }
    if (action === 'goto' && !asString(step.url) && !asString(step.path)) {
      errors.push(`步骤 ${stepId} 需要 url 或 path`);
    }
    if (action === 'click_link' && !asString(step.text)) {
      errors.push(`步骤 ${stepId} 需要 text`);
    }
    if (action === 'click' && !asString(step.selector)) {
      errors.push(`步骤 ${stepId} 需要 selector`);
    }
    if (action === 'select' || action === 'choose') {
      if (!asString(step.selector)) {
        errors.push(`步骤 ${stepId} 需要 selector`);
      }
      const values = step.values;
      if (values !== undefined) {
        if (!Array.isArray(values) || values.length === 0 || values.some((item) => !asString(item))) {
          errors.push(`步骤 ${stepId} 的 values 必须是非空的字符串数组`);
        }
        if (asString(step.text) || asString(step.value)) {
          errors.push(`步骤 ${stepId} 不能同时声明 values 与 text/value`);
        }
      } else if (!asString(step.text) && !asString(step.value)) {
        errors.push(`步骤 ${stepId} 需要 text、value 或 values（下拉选项）`);
      }
    }
    if (action === 'fill') {
      const valueRef = asString(step.value_ref);
      if (!asString(step.selector)) {
        errors.push(`步骤 ${stepId} 需要 selector`);
      }
      if (valueRef !== undefined) {
        if (!isSecretRef(valueRef)) {
          errors.push(
            `步骤 ${stepId} 的 value_ref 必须是凭据引用（env:变量名 或 file:路径#键），不能写明文`,
          );
        }
        if (typeof step.value === 'string') {
          errors.push(`步骤 ${stepId} 不能同时声明 value 与 value_ref`);
        }
      } else if (typeof step.value !== 'string') {
        errors.push(`步骤 ${stepId} 需要字符串 value 或 value_ref`);
      }
    }
    if (action === 'hover' && !asString(step.selector)) {
      errors.push(`步骤 ${stepId} 需要 selector`);
    }
    if (action === 'press') {
      const key = asString(step.key);
      if (!key) {
        errors.push(`步骤 ${stepId} 需要 key（Enter / Escape / Tab）`);
      } else if (!['Enter', 'Escape', 'Tab'].includes(key)) {
        errors.push(`步骤 ${stepId} 的 key 只支持 Enter、Escape、Tab，当前为 ${key}`);
      }
    }
    if (action === 'expect_value') {
      if (!asString(step.selector)) {
        errors.push(`步骤 ${stepId} 需要 selector`);
      }
      if (!asString(step.contains) && step.equals === undefined && !asString(step.regex)) {
        errors.push(`步骤 ${stepId} 需要 contains、equals 或 regex 之一`);
      }
    }
    if (action === 'auth_prompt') {
      for (const field of [
        'username_selector',
        'password_selector',
        'submit_selector',
        'username_ref',
        'password_ref',
      ]) {
        if (!asString(step[field])) {
          errors.push(`步骤 ${stepId} 需要 ${field}`);
        }
      }
      for (const field of ['username_ref', 'password_ref']) {
        const ref = asString(step[field]);
        if (ref && !isSecretRef(ref)) {
          errors.push(`步骤 ${stepId} 的 ${field} 必须是凭据引用（env:… 或 file:…），不能写明文`);
        }
      }
      const expectOutcome = asString(step.expect_outcome);
      if (expectOutcome && !['success', 'failure', 'either'].includes(expectOutcome)) {
        errors.push(`步骤 ${stepId} 的 expect_outcome 只支持 success、failure、either`);
      }
    }
    if (['expect_visible', 'expect_text', 'expect_count'].includes(action) && !asString(step.selector)) {
      errors.push(`步骤 ${stepId} 需要 selector`);
    }
    if (action === 'expect_text' && !asString(step.contains) && step.equals === undefined && !asString(step.regex)) {
      errors.push(`步骤 ${stepId} 需要 contains、equals 或 regex 之一`);
    }
    if (action === 'expect_count') {
      const equals = asNumberValue(step.equals);
      const min = asNumberValue(step.min);
      const max = asNumberValue(step.max);
      if (equals === undefined && min === undefined && max === undefined) {
        errors.push(`步骤 ${stepId} 需要 equals、min 或 max 之一`);
      }
    }
    if (action === 'expect_url' && !asString(step.contains) && !asString(step.equals)) {
      errors.push(`步骤 ${stepId} 需要 contains 或 equals`);
    }
    if (step.option_timeout_ms !== undefined) {
      const optionTimeout = asNumberValue(step.option_timeout_ms);
      if (optionTimeout === undefined || optionTimeout < 1) {
        errors.push(`步骤 ${stepId} 的 option_timeout_ms 必须是不小于 1 的数字（毫秒）`);
      }
    }
    if (step.timeout_ms !== undefined) {
      const timeout = asNumberValue(step.timeout_ms);
      if (timeout === undefined || timeout < 0) {
        errors.push(`步骤 ${stepId} 的 timeout_ms 必须是不小于 0 的数字`);
      }
    }
    if (step.poll_interval !== undefined) {
      const interval = asNumberValue(step.poll_interval);
      if (interval === undefined || interval < 1) {
        errors.push(`步骤 ${stepId} 的 poll_interval 必须是不小于 1 的数字（毫秒）`);
      }
    }
    if (action === 'http_get' && !asString(step.url) && !asString(step.path)) {
      errors.push(`步骤 ${stepId} 需要 url 或 path`);
    }
    if (action === 'download') {
      const hasTrigger = Boolean(asString(step.selector));
      const hasUrl = Boolean(asString(step.url) ?? asString(step.path));
      if (hasTrigger === hasUrl) {
        errors.push(`步骤 ${stepId} 需要 selector（点击下载）或 url/path（直接拉取）二选一`);
      }
      const maxBytes = asNumberValue(step.max_bytes);
      if (step.max_bytes !== undefined && (maxBytes === undefined || maxBytes < 1)) {
        errors.push(`步骤 ${stepId} 的 max_bytes 必须是不小于 1 的数字`);
      }
    }
    if (action === 'expect_file' || action === 'expect_document') {
      if (!asString(step.file_from) && !asString(step.path)) {
        errors.push(`步骤 ${stepId} 需要 file_from（下载步骤 id）或 path`);
      }
      const sha = asString(step.sha256);
      if (sha && !/^[a-f0-9]{64}$/i.test(sha)) {
        errors.push(`步骤 ${stepId} 的 sha256 必须是 64 位十六进制`);
      }
    }
    if (action === 'expect_document') {
      const format = asString(step.format);
      if (format && !['auto', 'csv', 'json', 'text', 'txt', 'docx'].includes(format)) {
        errors.push(`步骤 ${stepId} 的 format 只支持 auto、csv、json、text、docx`);
      }
      const hasCondition =
        (Array.isArray(step.contains) && step.contains.length > 0) ||
        (Array.isArray(step.not_contains) && step.not_contains.length > 0) ||
        Boolean(asString(step.json_path)) ||
        Boolean(asString(step.table_selector));
      if (!hasCondition) {
        errors.push(
          `步骤 ${stepId} 需要 contains、not_contains、json_path 或 table_selector 之一`,
        );
      }
      if (step.has_header !== undefined && typeof step.has_header !== 'boolean') {
        errors.push(`步骤 ${stepId} 的 has_header 必须是布尔值`);
      }
      for (const field of ['contains', 'not_contains']) {
        const value = step[field];
        if (value !== undefined) {
          if (!Array.isArray(value) || value.some((item) => !asString(item))) {
            errors.push(`步骤 ${stepId} 的 ${field} 必须是字符串数组`);
          }
        }
      }
    }
    if (action === 'screenshot') {
      const mode = asString(step.mode);
      if (mode && !['viewport', 'full', 'element'].includes(mode)) {
        errors.push(`步骤 ${stepId} 的 mode 只支持 viewport、full、element`);
      }
      if (mode === 'element' && !asString(step.selector)) {
        errors.push(`步骤 ${stepId} 使用 element 截图时必须声明 selector`);
      }
    }
    if (action === 'assert_data_distinct') {
      if (!asString(step.selector)) {
        errors.push(`步骤 ${stepId} 需要 selector`);
      }
      const minDistinct = asNumberValue(step.min_distinct);
      if (minDistinct === undefined || minDistinct < 2) {
        errors.push(`步骤 ${stepId} 的 min_distinct 必须是不小于 2 的整数`);
      }
    }
    if (action === 'wait_for_response' || action === 'expect_response') {
      const hasMatcher =
        asString(step.interface) ||
        asString(step.url_contains) ||
        asString(step.url_equals) ||
        asString(step.url_regex);
      if (!hasMatcher) {
        errors.push(
          `步骤 ${stepId} 需要 interface、url_contains、url_equals 或 url_regex 之一`,
        );
      }
      if (asString(step.url_regex)) {
        try {
          new RegExp(String(step.url_regex));
        } catch (error) {
          errors.push(`步骤 ${stepId} 的 url_regex 不合法：${(error as Error).message}`);
        }
      }
      if (step.expect !== undefined && parseHttpExpectation(step.expect) === undefined) {
        errors.push(`步骤 ${stepId} 的 expect 必须是对象`);
      }
    }
    const covers = parseIdList(stepRecord.covers, 'covers', errors, `步骤 ${stepId}`);
    if (covers && covers.length > 0) {
      step.covers = covers;
    }
    if (stepRecord.data_precondition !== undefined) {
      const dataPrecondition = asString(stepRecord.data_precondition);
      if (!dataPrecondition) {
        errors.push(`步骤 ${stepId} 的 data_precondition 必须是非空字符串`);
      } else if (
        action !== 'assert_data_distinct' &&
        !['select', 'choose', 'click'].includes(action)
      ) {
        errors.push(
          `步骤 ${stepId} 的 data_precondition 只能用于 assert_data_distinct、select、choose 或 click`,
        );
      } else {
        step.data_precondition = dataPrecondition;
      }
    }
    const dataProbe = parseDataProbe(stepRecord.data_probe, errors, stepId, action);
    if (dataProbe) {
      step.data_probe = dataProbe;
    }
    if (action === 'assert_data_distinct' && stepRecord.data_probe !== undefined) {
      errors.push(`步骤 ${stepId} 的 data_probe 不能用于 assert_data_distinct`);
    }
    if (
      ['select', 'choose', 'click'].includes(action) &&
      stepRecord.data_precondition !== undefined &&
      stepRecord.data_probe === undefined
    ) {
      errors.push(`步骤 ${stepId} 绑定 data_precondition 时必须同时声明 data_probe`);
    }
    if (stepRecord.data_probe !== undefined && stepRecord.data_precondition === undefined) {
      errors.push(`步骤 ${stepId} 的 data_probe 必须同时声明 data_precondition`);
    }
    step.readback = parseReadback(stepRecord.readback, errors, stepId) as CaseStep['readback'];
    steps.push(step);
  });

  const onFailureRaw = record.on_failure;
  let onFailure: CaseDefinition['on_failure'];
  if (onFailureRaw !== undefined) {
    if (onFailureRaw === 'stop' || onFailureRaw === 'continue_readonly') {
      onFailure = onFailureRaw;
    } else {
      errors.push('on_failure 只支持 stop 或 continue_readonly');
    }
  }
  const migration = parseMigration(record.migration, errors);
  const expectedItems = parseExpectedItems(record.expected_items, errors);
  const dataPreconditions = parseDataPreconditions(record.data_preconditions, errors);
  const capture = parseCapture(record.capture, errors);
  const expectedIds = new Set((expectedItems ?? []).map((item) => item.id));
  const preconditionIds = new Set((dataPreconditions ?? []).map((item) => item.id));
  for (const step of steps) {
    for (const coverId of step.covers ?? []) {
      if (!expectedIds.has(coverId)) {
        errors.push(`步骤 ${step.id} 的 covers 引用了不存在的预期项：${coverId}`);
      }
    }
    if (step.data_precondition && !preconditionIds.has(step.data_precondition)) {
      errors.push(
        `步骤 ${step.id} 的 data_precondition 引用了不存在的数据前提：${step.data_precondition}`,
      );
    }
    const interfaceId = asString(step.interface);
    if (
      interfaceId &&
      capture?.response === 'declared' &&
      !capture.interfaces.some((item) => item.id === interfaceId)
    ) {
      errors.push(`步骤 ${step.id} 引用了未在 capture.interfaces 声明的接口：${interfaceId}`);
    }
  }

  if (errors.length > 0) {
    return { errors };
  }
  return {
    definition: {
      id: id as string,
      title: title as string,
      description: asString(record.description),
      read_only: true,
      ...(requirementIds && requirementIds.length > 0 ? { requirement_ids: requirementIds } : {}),
      ...(knowledgeRefs && knowledgeRefs.length > 0 ? { knowledge_refs: knowledgeRefs } : {}),
      ...(expectedItems && expectedItems.length > 0 ? { expected_items: expectedItems } : {}),
      ...(dataPreconditions && dataPreconditions.length > 0
        ? { data_preconditions: dataPreconditions }
        : {}),
      ...(capture ? { capture } : {}),
      ...(onFailure ? { on_failure: onFailure } : {}),
      ...(migration ? { migration } : {}),
      steps,
    },
    errors,
  };
}

export function loadCaseFile(file: string): CaseDefinition {
  const resolved = path.resolve(file);
  if (!fs.existsSync(resolved)) {
    throw configError(`用例文件不存在：${resolved}`);
  }
  let raw: unknown;
  try {
    raw = YAML.parse(fs.readFileSync(resolved, 'utf8'));
  } catch (error) {
    throw configError(`用例 YAML 解析失败：${resolved}`, (error as Error).message);
  }
  const validation = parseCaseDefinition(raw);
  if (validation.errors.length > 0 || !validation.definition) {
    throw configError(`用例校验失败：${resolved}`, validation.errors.join('；'));
  }
  return validation.definition;
}

function describeStep(step: CaseStep): string {
  const parts = [step.action];
  if (typeof step.path === 'string') {
    parts.push(step.path);
  } else if (typeof step.url === 'string') {
    parts.push(step.url);
  }
  if (typeof step.text === 'string') {
    parts.push(`"${step.text}"`);
  }
  if (typeof step.selector === 'string') {
    parts.push(step.selector);
  }
  return parts.join(' ');
}

function blockedViolation(violations: GuardViolation[]): boolean {
  return violations.length > 0;
}

async function applyReadback(
  driver: CaseDriver,
  readback: ReadbackSpec | undefined,
  poll: PollOptions,
): Promise<{ assertions: AssertionResult[]; values: Record<string, unknown> }> {
  const assertions: AssertionResult[] = [];
  const values: Record<string, unknown> = {};
  if (!readback) {
    return { assertions, values };
  }
  if (readback.url_contains !== undefined) {
    const outcome = await pollUntil(async () => {
      const url = driver.currentUrl();
      const assertion = urlAssertion(url, { contains: readback.url_contains });
      return { passed: assertion.passed, value: { url, assertion } };
    }, poll);
    values.url = outcome.value.url;
    assertions.push(withPollMeta(outcome.value.assertion, undefined, outcome));
  }
  if (readback.url_equals !== undefined) {
    const outcome = await pollUntil(async () => {
      const url = driver.currentUrl();
      const assertion = urlAssertion(url, { equals: readback.url_equals });
      return { passed: assertion.passed, value: { url, assertion } };
    }, poll);
    values.url = outcome.value.url;
    assertions.push(withPollMeta(outcome.value.assertion, undefined, outcome));
  }
  if (readback.visible !== undefined) {
    const outcome = await pollUntil(async () => {
      const query = await driver.query(readback.visible as string);
      const assertion = equalsAssertion(query.visible, true, 'visible');
      return { passed: assertion.passed, value: { query, assertion } };
    }, poll);
    values.visible = outcome.value.query.visible;
    assertions.push(withPollMeta(outcome.value.assertion, readback.visible, outcome));
  }
  if (readback.text_contains) {
    const outcome = await pollUntil(async () => {
      const query = await driver.query(readback.text_contains?.selector as string);
      const assertion = containsAssertion(query.text, readback.text_contains?.contains as string);
      return { passed: assertion.passed, value: { query, assertion } };
    }, poll);
    values.text = outcome.value.query.text;
    assertions.push(
      withPollMeta(outcome.value.assertion, readback.text_contains.selector, outcome),
    );
  }
  if (readback.count) {
    const outcome = await pollUntil(async () => {
      const query = await driver.query(readback.count?.selector as string);
      const assertion = countAssertion(query.count, {
        equals: readback.count?.equals,
        min: readback.count?.min,
        max: readback.count?.max,
      });
      return { passed: assertion.passed, value: { query, assertion } };
    }, poll);
    values.count = outcome.value.query.count;
    assertions.push(withPollMeta(outcome.value.assertion, readback.count.selector, outcome));
  }
  return { assertions, values };
}

interface HttpExpectation {
  status?: number;
  json_path?: string;
  exists?: boolean;
  equals?: unknown;
  contains?: string;
  min_length?: number;
}

function parseHttpExpectation(value: unknown): HttpExpectation | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  return {
    status: asNumberValue(record.status),
    json_path: asString(record.json_path),
    exists: typeof record.exists === 'boolean' ? record.exists : undefined,
    equals: record.equals,
    contains: asString(record.contains),
    min_length: asNumberValue(record.min_length),
  };
}

function responseMatcherFromStep(step: CaseStep): ResponseMatcher {
  return {
    interfaceId: asString(step.interface),
    url_contains: asString(step.url_contains),
    url_equals: asString(step.url_equals),
    url_regex: asString(step.url_regex),
    method: asString(step.method)?.toUpperCase(),
    timeout_ms: asNumberValue(step.timeout_ms),
  };
}

/** 落盘的交换摘要不含完整响应体，只保留可核对的状态、哈希与预览。 */
function summarizeExchange(exchange: ExchangeEvidence): Record<string, unknown> {
  return {
    interface: exchange.interfaces,
    method: exchange.method,
    url: exchange.url,
    ...(exchange.logical_path ? { logical_path: exchange.logical_path } : {}),
    ...(exchange.logical_method ? { logical_method: exchange.logical_method } : {}),
    ...(exchange.status !== undefined ? { status: exchange.status } : {}),
    ...(exchange.content_type ? { content_type: exchange.content_type } : {}),
    ...(exchange.size !== undefined ? { size: exchange.size } : {}),
    ...(exchange.body_sha256 ? { body_sha256: exchange.body_sha256 } : {}),
    ...(exchange.body_preview !== undefined ? { body_preview: exchange.body_preview } : {}),
    ...(exchange.truncated ? { truncated: true } : {}),
    ...(exchange.body_omitted ? { body_omitted: exchange.body_omitted } : {}),
  };
}

function appendExchangeAssertions(
  result: StepResult,
  exchange: ExchangeEvidence,
  expect: HttpExpectation | undefined,
): void {
  const expectedStatus = expect?.status;
  const statusPassed =
    expectedStatus !== undefined
      ? exchange.status === expectedStatus
      : exchange.status !== undefined && exchange.status >= 200 && exchange.status < 300;
  result.assertions.push({
    kind: 'httpStatus',
    expected: expectedStatus !== undefined ? String(expectedStatus) : '2xx',
    actual: exchange.status !== undefined ? String(exchange.status) : '未知',
    passed: statusPassed,
  });
  if (!expect) {
    return;
  }
  if (expect.json_path) {
    if (exchange.body === undefined) {
      result.assertions.push({
        kind: 'responseBody',
        expected: `可解析的 JSON 响应体（${expect.json_path}）`,
        actual: exchange.body_omitted ?? '无响应体',
        passed: false,
      });
      return;
    }
    const value = getJsonPath(exchange.body, expect.json_path);
    if (expect.exists === false) {
      result.assertions.push(equalsAssertion(value !== undefined, false, 'notExists'));
    } else {
      result.assertions.push(jsonPathExistsAssertion(exchange.body, expect.json_path));
      if (expect.min_length !== undefined) {
        result.assertions.push(lengthAssertion(value, { min: expect.min_length }));
      }
      if (expect.equals !== undefined) {
        result.assertions.push(equalsAssertion(value, expect.equals, 'jsonEquals'));
      }
      if (expect.contains !== undefined) {
        result.assertions.push(containsAssertion(JSON.stringify(value), expect.contains));
      }
    }
    return;
  }
  if (expect.exists !== undefined) {
    result.assertions.push(
      equalsAssertion(exchange.body !== undefined, expect.exists, 'exists'),
    );
  }
}

interface ProbeSnapshot {
  target: string;
  values: string[];
  rows: string[];
  minDistinct?: number;
}

interface ProbeFailure {
  code: string;
  reason_code?: string;
  message: string;
  hint?: string;
}

function normalizeProbeTexts(texts: string[]): string[] {
  return texts
    .map((text) => text.trim().replace(/\s+/g, ' '))
    .filter((text) => text.length > 0);
}

function sameTextSet(left: string[], right: string[]): boolean {
  if (left.length !== right.length) {
    return false;
  }
  const sortedLeft = [...left].sort();
  const sortedRight = [...right].sort();
  return sortedLeft.every((value, index) => value === sortedRight[index]);
}

async function captureDataProbe(
  driver: CaseDriver,
  step: CaseStep,
): Promise<{ snapshot?: ProbeSnapshot; failure?: ProbeFailure }> {
  const probe = step.data_probe;
  if (!probe) {
    return {};
  }
  const values = normalizeProbeTexts(await driver.texts(probe.value_selector));
  const rows = normalizeProbeTexts(await driver.texts(probe.row_selector));
  if (values.length === 0) {
    return {
      failure: {
        code: 'blocked:tool',
        message: `data_probe_unreadable：筛选前列「${probe.value_selector}」没有可读值，无法判定数据区分力`,
        hint: '确认 value_selector 能在筛选前命中数据列；判定不了时不得判通过。',
      },
    };
  }
  if (rows.length === 0) {
    return {
      failure: {
        code: 'blocked:tool',
        message: `data_probe_unreadable：筛选前行集合「${probe.row_selector}」为空，无法判定过滤前后差异`,
        hint: '确认 row_selector 能在筛选前命中行；判定不了时不得判通过。',
      },
    };
  }
  const distinct = [...new Set(values)];
  const target = probe.value.trim().replace(/\s+/g, ' ');
  const minDistinct = probe.min_distinct;
  if (minDistinct !== undefined && distinct.length < minDistinct) {
    return {
      failure: {
        code: 'blocked:data',
        message: `数据不足：列「${probe.value_selector}」只有 ${distinct.length} 个不同值，要求至少 ${minDistinct} 个`,
        hint: '补充多值样本后重跑；不得用单一值的“操作成功”代替数据区分力证明。',
      },
    };
  }
  if (!distinct.includes(target)) {
    return {
      failure: {
        code: 'blocked:data',
        message: `数据无区分力：筛选目标「${probe.value}」不在当前行集合中（可选值：${distinct
          .slice(0, 8)
          .join(' / ')}）`,
        hint: '选择当前数据中真实存在的筛选值；目标值不存在时不能证明筛选生效。',
      },
    };
  }
  return {
    snapshot: {
      target,
      values,
      rows,
      ...(minDistinct !== undefined ? { minDistinct } : {}),
    },
  };
}

async function judgeDataProbe(
  driver: CaseDriver,
  step: CaseStep,
  snapshot: ProbeSnapshot,
  poll: PollOptions,
): Promise<{ assertion: AssertionResult; readback: Record<string, unknown>; failure?: ProbeFailure }> {
  const probe = step.data_probe;
  const rowSelector = probe?.row_selector as string;
  let afterRows: string[];
  try {
    const outcome = await pollUntil(
      async () => {
        const rows = normalizeProbeTexts(await driver.texts(rowSelector));
        return { passed: !sameTextSet(rows, snapshot.rows), value: rows };
      },
      poll,
    );
    afterRows = outcome.value;
  } catch (error) {
    return {
      assertion: {
        kind: 'dataDiscrimination',
        expected: '读取筛选后的行集合',
        actual: error instanceof Error ? error.message : String(error),
        passed: false,
      },
      readback: {
        target: snapshot.target,
        distinct_count: new Set(snapshot.values).size,
        before_rows: snapshot.rows.length,
        before_rows_total: snapshot.rows.length,
        after_rows: [],
        after_rows_total: 0,
        after_rows_unreadable: 'read_error',
      },
      failure: {
        code: 'blocked:tool',
        message: `data_probe_unreadable：无法读取筛选后的行集合「${rowSelector}」`,
        hint: '确认 row_selector 在筛选后仍可读取；判定不了时不得判通过。',
      },
    };
  }
  if (afterRows.length === 0) {
    return {
      assertion: {
        kind: 'dataDiscrimination',
        expected: `筛选「${snapshot.target}」后行集合与筛选前不同`,
        actual: '筛选后行集合为空（0 命中）',
        passed: false,
      },
      readback: {
        target: snapshot.target,
        distinct_count: new Set(snapshot.values).size,
        before_values: [...new Set(snapshot.values)],
        before_rows: snapshot.rows.slice(0, 200),
        before_rows_total: snapshot.rows.length,
        after_rows: [],
        after_rows_total: 0,
        after_rows_unreadable: 'empty',
        rows_changed: false,
      },
      failure: {
        code: 'blocked:tool',
        message: `data_probe_unreadable：筛选后行集合「${rowSelector}」为空（0 命中），无法判定筛选效果`,
        hint: '需要断言空结果时请使用 expect_count: 0；data_probe 不承担判空职责。',
      },
    };
  }
  const changed = !sameTextSet(afterRows, snapshot.rows);
  const assertion: AssertionResult = {
    kind: 'dataDiscrimination',
    expected: `筛选「${snapshot.target}」后行集合与筛选前不同`,
    actual: `筛选前 ${snapshot.rows.length} 行 / 筛选后 ${afterRows.length} 行`,
    passed: changed,
  };
  const rowSampleLimit = 200;
  const readback: Record<string, unknown> = {
    target: snapshot.target,
    distinct_count: new Set(snapshot.values).size,
    before_values: [...new Set(snapshot.values)],
    before_rows: snapshot.rows.slice(0, rowSampleLimit),
    before_rows_total: snapshot.rows.length,
    after_rows: afterRows.slice(0, rowSampleLimit),
    after_rows_total: afterRows.length,
    ...(snapshot.rows.length > rowSampleLimit || afterRows.length > rowSampleLimit
      ? { rows_truncated: true }
      : {}),
    rows_changed: changed,
  };
  if (!changed) {
    return {
      assertion,
      readback,
      failure: {
        code: 'blocked:data',
        message: `数据无区分力：筛选「${snapshot.target}」前后行集合一致（${afterRows.length} 行），无法证明筛选生效`,
        hint: '补充能让筛选结果变化的样本，或换一个真实可区分的筛选值。',
      },
    };
  }
  return { assertion, readback };
}

interface StepContext {
  /** 本次运行已下载的文件，按步骤 id 索引；绝对路径只在进程内使用。 */
  downloads: Map<string, { record: DownloadRecord; file: string }>;
}

function normalizeTableRow(text: string): string[] {
  const cells = text
    .split(/\t|\n/)
    .map((cell) => cell.trim().replace(/\s+/g, ' '));
  if (cells.length > 1 && cells[cells.length - 1] === '') {
    cells.pop();
  }
  return cells;
}

async function executeStep(
  driver: CaseDriver,
  project: LoadedProject,
  step: CaseStep,
  index: number,
  optionsEnv: NodeJS.ProcessEnv,
  stepContext: StepContext,
  interactionMark = 0,
): Promise<StepResult> {
  const startedAt = Date.now();
  const stepId = step.id ?? `s${index + 1}`;
  const result: StepResult = {
    index,
    id: stepId,
    action: step.action,
    status: 'passed',
    started_at: new Date(startedAt).toISOString(),
    duration_ms: 0,
    target: describeStep(step),
    assertions: [],
    evidence: [],
  };
  const fail = (message: string, hint?: string): never => {
    throw new AitestError('FAILED', message, { hint });
  };
  const blockWith = (failure: ProbeFailure): StepResult => {
    result.status = 'blocked';
    const classification = classifyBlockedCode(failure.code, failure.reason_code);
    result.error = {
      code: failure.code,
      category: classification.category,
      reason_code: classification.reason_code,
      message: failure.message,
      hint: failure.hint,
    };
    result.duration_ms = Date.now() - startedAt;
    return result;
  };

  const finish = async (extraAssertions: AssertionResult[] = []): Promise<StepResult> => {
    result.assertions = [...result.assertions, ...extraAssertions];
    const failedAssertion = result.assertions.find((assertion) => !assertion.passed);
    if (failedAssertion) {
      result.status = 'failed';
      result.error = {
        code: 'ASSERTION_FAILED',
        message: `断言失败：${describeAssertionFailure(failedAssertion)}`,
      };
    }
    const readback = await applyReadback(
      driver,
      step.readback as ReadbackSpec | undefined,
      assertionPollOptions(step),
    );
    result.assertions.push(...readback.assertions);
    if (Object.keys(readback.values).length > 0) {
      result.readback = readback.values;
    }
    const failedReadback = readback.assertions.find((assertion) => !assertion.passed);
    if (!failedAssertion && failedReadback) {
      result.status = 'failed';
      result.error = {
        code: 'READBACK_MISMATCH',
        message: `回读不一致：${describeAssertionFailure(failedReadback)}`,
        hint: '回读必须重新取值，不能依赖操作前的缓存或页面提示。',
      };
    }
    const violations = await driver.guardViolations().catch(() => []);
    if (blockedViolation(violations)) {
      result.status = 'blocked';
      const classification = classifyBlockedCode('READ_ONLY_GUARD');
      result.error = {
        code: 'READ_ONLY_GUARD',
        category: classification.category,
        reason_code: classification.reason_code,
        message: `只读守卫拦截了动作：${violations.map((item) => `${item.type}:${item.text ?? item.detail}`).join(', ')}`,
        hint: '阶段一不执行写操作；如确需该动作，应放入写能力阶段并显式授权。',
      };
    }
    result.duration_ms = Date.now() - startedAt;
    return result;
  };

  const resolveFile = (): { file: string; record?: DownloadRecord } => {
    const from = asString(step.file_from);
    if (from) {
      const item = stepContext.downloads.get(from);
      if (!item) {
        throw new AitestError('FAILED', `找不到下载步骤：${from}`, {
          hint: '先执行 download 步骤，file_from 必须是该步骤的 id。',
        });
      }
      return { file: item.file, record: item.record };
    }
    const relative = asString(step.path) as string;
    const file = path.resolve(project.dir, relative);
    const root = path.resolve(project.dir);
    if (file !== root && !file.startsWith(`${root}${path.sep}`)) {
      throw new AitestError('CONFIG', `文件路径越出项目目录：${relative}`, {
        hint: 'path 只能是项目目录内的相对路径。',
      });
    }
    return { file };
  };

  switch (step.action) {
    case 'goto': {
      const target = (step.url ?? step.path) as string;
      const finalUrl = await driver.goto(target);
      result.readback = { url: finalUrl };
      return finish();
    }
    case 'login': {
      if (!project.data.auth.enabled) {
        throw new AitestError('BLOCKED', '项目未启用登录，无法执行 login 步骤', {
          hint: '执行 aitest auth set 配置登录信息，或从用例中移除 login 步骤。',
        });
      }
      try {
        const finalUrl = await driver.login();
        result.readback = { url: finalUrl };
        return finish();
      } catch (error) {
        // 缺少凭据属于“等人补输入”，不是用例失败：判 blocked 并给出稳定原因码。
        if (error instanceof AitestError && error.code === 'CONFIG_MISSING_INPUT') {
          result.status = 'blocked';
          result.duration_ms = Date.now() - startedAt;
          const classification = classifyBlockedCode('credentials_missing');
          result.error = {
            code: 'credentials_missing',
            category: classification.category,
            reason_code: classification.reason_code,
            message: error.message,
            hint: error.hint,
          };
          return result;
        }
        throw error;
      }
    }
    case 'click_link': {
      const text = step.text as string;
      if (isBlockedActionText(text, project.data.policy)) {
        throw blockedToolError(
          'write_guard',
          `链接文案属于写操作，已拒绝点击："${text}"`,
          '只读用例只能点击读取类链接；写操作需在写能力阶段授权。',
        );
      }
      const finalUrl = await driver.clickLink(text);
      result.readback = { url: finalUrl };
      return finish();
    }
    case 'click': {
      const probeBefore = step.data_probe ? await captureDataProbe(driver, step) : undefined;
      if (probeBefore?.failure) {
        return blockWith(probeBefore.failure);
      }
      const finalUrl = await driver.click(
        step.selector as string,
        asString(step.text),
      );
      result.readback = { url: finalUrl };
      if (probeBefore?.snapshot) {
        const probeAfter = await judgeDataProbe(
          driver,
          step,
          probeBefore.snapshot,
          assertionPollOptions(step),
        );
        result.assertions.push(probeAfter.assertion);
        result.readback = { ...result.readback, data_probe: probeAfter.readback };
        if (probeAfter.failure) {
          return blockWith(probeAfter.failure);
        }
      }
      return finish();
    }
    case 'select':
    case 'choose': {
      const probeBefore = step.data_probe ? await captureDataProbe(driver, step) : undefined;
      if (probeBefore?.failure) {
        return blockWith(probeBefore.failure);
      }
      const requested = Array.isArray(step.values)
        ? (step.values as unknown[]).filter((item): item is string => typeof item === 'string')
        : undefined;
      const selected = await driver.select({
        selector: step.selector as string,
        text: asString(step.text),
        value: asString(step.value),
        ...(requested && requested.length > 0 ? { values: requested } : {}),
        option_selector: asString(step.option_selector),
        option_timeout_ms: asNumberValue(step.option_timeout_ms),
      });
      result.readback = requested
        ? {
            selected_values: Array.isArray(selected) && selected.length > 0 ? selected : requested,
          }
        : {
            selected_text: asString(step.text) ?? null,
            selected_value: asString(step.value) ?? null,
            ...(Array.isArray(selected) && selected.length > 0 ? { selected_labels: selected } : {}),
          };
      if (probeBefore?.snapshot) {
        const probeAfter = await judgeDataProbe(
          driver,
          step,
          probeBefore.snapshot,
          assertionPollOptions(step),
        );
        result.assertions.push(probeAfter.assertion);
        result.readback = { ...result.readback, data_probe: probeAfter.readback };
        if (probeAfter.failure) {
          return blockWith(probeAfter.failure);
        }
      }
      return finish();
    }
    case 'fill': {
      const selector = step.selector as string;
      const valueRef = asString(step.value_ref);
      let value = step.value as string;
      if (valueRef) {
        try {
          value = resolveSecretRef(valueRef, {
            env: optionsEnv,
            baseDir: project.dir,
          });
        } catch (error) {
          if (error instanceof AitestError && error.code === 'CONFIG_MISSING_INPUT') {
            const classification = classifyBlockedCode('credentials_missing');
            result.status = 'blocked';
            result.duration_ms = Date.now() - startedAt;
            result.error = {
              code: 'blocked:environment',
              category: classification.category,
              reason_code: classification.reason_code,
              message: error.message,
              hint: error.hint,
            };
            return result;
          }
          throw error;
        }
      }
      await driver.fill(selector, value);
      // 凭据只记引用与长度，不把解析后的明文写进证据。
      result.readback = valueRef
        ? { filled: selector, value_ref: valueRef, value_length: value.length, masked: true }
        : { filled: selector, value_length: value.length };
      return finish();
    }
    case 'hover': {
      if (!driver.hover) {
        throw new AitestError('BLOCKED', '当前浏览器驱动不支持 hover', {
          hint: '确认工具版本；hover 需要 Playwright 驱动。',
        });
      }
      const selector = step.selector as string;
      await driver.hover(selector, { timeout_ms: asNumberValue(step.timeout_ms) });
      result.readback = { hovered: selector };
      const tooltipSelector = asString(step.tooltip_selector);
      if (tooltipSelector) {
        const outcome = await pollUntil(async () => {
          const query = await driver.query(tooltipSelector);
          return { passed: query.visible, value: query };
        }, assertionPollOptions(step));
        // 浮层文本只作运行记录；是否满足需求由后续 expect_text 断言承担。
        result.readback = {
          ...result.readback,
          tooltip_selector: tooltipSelector,
          tooltip_text: outcome.value.text,
        };
      }
      const evidence = await driver.screenshot(`hover-${stepId}`).catch(() => undefined);
      if (evidence) {
        result.evidence.push(evidence);
      }
      return finish();
    }
    case 'press': {
      if (!driver.press) {
        throw new AitestError('BLOCKED', '当前浏览器驱动不支持 press', {
          hint: '确认工具版本；press 需要 Playwright 驱动。',
        });
      }
      const key = step.key as string;
      const selector = asString(step.selector);
      await driver.press(key, selector);
      result.readback = { pressed: key, ...(selector ? { selector } : {}) };
      return finish();
    }
    case 'auth_prompt': {
      const usernameRef = step.username_ref as string;
      const passwordRef = step.password_ref as string;
      let username: string;
      let password: string;
      try {
        username = resolveSecretRef(usernameRef, { env: optionsEnv, baseDir: project.dir });
        password = resolveSecretRef(passwordRef, { env: optionsEnv, baseDir: project.dir });
      } catch (error) {
        if (error instanceof AitestError && error.code === 'CONFIG_MISSING_INPUT') {
          const classification = classifyBlockedCode('credentials_missing');
          result.status = 'blocked';
          result.duration_ms = Date.now() - startedAt;
          result.error = {
            code: 'blocked:environment',
            category: classification.category,
            reason_code: classification.reason_code,
            message: error.message,
            hint: error.hint,
          };
          return result;
        }
        throw error;
      }
      if (!driver.authPrompt) {
        throw new AitestError('BLOCKED', '当前浏览器驱动不支持 auth_prompt', {
          hint: '确认工具版本；页面内二次认证注入需要 Playwright 驱动。',
        });
      }
      const expectOutcome =
        asString(step.expect_outcome) ?? (asString(step.success_selector) ? 'success' : 'either');
      const outcome = await driver.authPrompt({
        container: asString(step.container),
        username_selector: step.username_selector as string,
        password_selector: step.password_selector as string,
        submit_selector: step.submit_selector as string,
        username,
        password,
        success_selector: asString(step.success_selector),
        failure_selector: asString(step.failure_selector),
        timeout_ms: asNumberValue(step.timeout_ms),
      });
      result.readback = {
        submitted: outcome.submitted,
        ...(outcome.success !== undefined ? { success: outcome.success } : {}),
        ...(outcome.failure !== undefined ? { failure: outcome.failure } : {}),
        ...(outcome.message ? { message: outcome.message } : {}),
        username_ref: usernameRef,
        password_ref: '[redacted]',
        url: outcome.url,
      };
      if (expectOutcome === 'success') {
        result.assertions.push({
          kind: 'authOutcome',
          expected: '认证通过',
          actual: outcome.success ? '通过' : outcome.failure ? '被拒绝' : '未观察到结果标志',
          passed: outcome.success === true,
          selector: asString(step.success_selector),
        });
      } else if (expectOutcome === 'failure') {
        result.assertions.push({
          kind: 'authOutcome',
          expected: '认证被拒绝',
          actual: outcome.failure ? '被拒绝' : outcome.success ? '通过' : '未观察到结果标志',
          passed: outcome.failure === true,
          selector: asString(step.failure_selector),
        });
      }
      return finish();
    }
    case 'expect_visible': {
      const selector = step.selector as string;
      const outcome = await pollUntil(async () => {
        const query = await driver.query(selector);
        const assertion = equalsAssertion(query.visible, true, 'visible');
        return { passed: assertion.passed, value: { query, assertion } };
      }, assertionPollOptions(step));
      result.readback = { visible: outcome.value.query.visible, count: outcome.value.query.count };
      result.assertions.push(withPollMeta(outcome.value.assertion, selector, outcome));
      return finish();
    }
    case 'expect_text': {
      const selector = step.selector as string;
      const check = (text: string): AssertionResult => {
        if (step.contains !== undefined) {
          return containsAssertion(text, String(step.contains));
        }
        if (step.equals !== undefined) {
          return equalsAssertion(text, step.equals, 'textEquals');
        }
        return regexAssertion(text, String(step.regex));
      };
      const outcome = await pollUntil(async () => {
        const query = await driver.query(selector);
        const assertion = check(query.text);
        return { passed: assertion.passed, value: { query, assertion } };
      }, assertionPollOptions(step));
      result.readback = { text: outcome.value.query.text };
      result.assertions.push(withPollMeta(outcome.value.assertion, selector, outcome));
      return finish();
    }
    case 'expect_value': {
      const readValue = driver.value?.bind(driver);
      if (!readValue) {
        throw new AitestError('BLOCKED', '当前浏览器驱动不支持 expect_value', {
          hint: '确认工具版本；输入值回读需要 Playwright 驱动。',
        });
      }
      const selector = step.selector as string;
      const sensitive = step.sensitive === true;
      const check = (value: string): AssertionResult => {
        if (step.contains !== undefined) {
          return containsAssertion(value, String(step.contains));
        }
        if (step.equals !== undefined) {
          return equalsAssertion(value, step.equals, 'valueEquals');
        }
        return regexAssertion(value, String(step.regex));
      };
      const outcome = await pollUntil(async () => {
        const field = await readValue(selector);
        const assertion = check(field.value);
        return { passed: assertion.passed, value: { field, assertion } };
      }, assertionPollOptions(step));
      const shown = sensitive
        ? `***（长度 ${outcome.value.field.value.length}）`
        : outcome.value.field.value;
      const assertion = sensitive
        ? {
            ...outcome.value.assertion,
            expected: '***（敏感值不记录）',
            actual: shown,
          }
        : outcome.value.assertion;
      result.readback = { value: shown, tag: outcome.value.field.tag };
      result.assertions.push(withPollMeta(assertion, selector, outcome));
      return finish();
    }
    case 'expect_count': {
      const selector = step.selector as string;
      const outcome = await pollUntil(async () => {
        const query = await driver.query(selector);
        const assertion = countAssertion(query.count, {
          equals: asNumberValue(step.equals),
          min: asNumberValue(step.min),
          max: asNumberValue(step.max),
        });
        return { passed: assertion.passed, value: { query, assertion } };
      }, assertionPollOptions(step));
      result.readback = { count: outcome.value.query.count };
      result.assertions.push(withPollMeta(outcome.value.assertion, selector, outcome));
      return finish();
    }
    case 'expect_url': {
      const outcome = await pollUntil(async () => {
        const url = driver.currentUrl();
        const assertion = urlAssertion(url, {
          contains: asString(step.contains),
          equals: asString(step.equals),
        });
        return { passed: assertion.passed, value: { url, assertion } };
      }, assertionPollOptions(step));
      result.readback = { url: outcome.value.url };
      result.assertions.push(withPollMeta(outcome.value.assertion, undefined, outcome));
      return finish();
    }
    case 'assert_data_distinct': {
      const selector = step.selector as string;
      const minDistinct = asNumberValue(step.min_distinct) as number;
      const texts = await driver.texts(selector);
      const normalized = texts
        .map((text) => text.trim().replace(/\s+/g, ' '))
        .filter((text) => text.length > 0);
      const distinct = [...new Set(normalized)];
      const passed = distinct.length >= minDistinct;
      result.assertions.push({
        kind: 'dataDistinct',
        expected: `至少 ${minDistinct} 个不同值`,
        actual: `${distinct.length} 个（${distinct.slice(0, 8).join(' / ')}）`,
        passed,
        selector,
      });
      result.readback = {
        selector,
        row_count: normalized.length,
        distinct_count: distinct.length,
        samples: distinct.slice(0, 8),
      };
      if (!passed) {
        result.status = 'blocked';
        result.error = {
          code: 'blocked:data',
          category: 'data',
          reason_code: 'data_insufficient',
          message: `数据不足：${selector} 只有 ${distinct.length} 个不同值，要求至少 ${minDistinct} 个`,
          hint: '补充多值样本后重跑；不得用单一值的“操作成功”代替数据区分力证明。',
        };
        result.duration_ms = Date.now() - startedAt;
        return result;
      }
      return finish();
    }
    case 'wait_for_response': {
      const matcher = responseMatcherFromStep(step);
      const exchange = await driver.waitForResponse(matcher, { sinceIndex: interactionMark });
      if (!exchange) {
        return fail(
          `未在超时内捕获到匹配响应：${describeStep(step)}`,
          '确认接口已在 capture.interfaces 声明，或把 capture.response 设为 all；未捕获到响应不得判通过。',
        );
      }
      result.readback = { response: summarizeExchange(exchange) };
      appendExchangeAssertions(result, exchange, parseHttpExpectation(step.expect));
      return finish();
    }
    case 'expect_response': {
      const exchange = driver.lastResponse(responseMatcherFromStep(step), {
        sinceIndex: interactionMark,
        consume: true,
      });
      if (!exchange) {
        return fail(
          `没有可核对的响应：${describeStep(step)}`,
          '先执行 wait_for_response，或确认接口在本次运行中已被捕获。',
        );
      }
      result.readback = { response: summarizeExchange(exchange) };
      appendExchangeAssertions(result, exchange, parseHttpExpectation(step.expect));
      return finish();
    }
    case 'http_get': {
      const target = (step.url ?? step.path) as string;
      const expect = parseHttpExpectation(step.expect);
      const response = await driver.httpGet(target);
      result.readback = {
        status: response.status,
        body_preview: previewSafe(response.raw),
      };
      const expectedStatus = expect?.status;
      // 用例未声明期望状态码时，4xx/5xx 说明接口尚未就绪，不是被测产品失败；
      // 声明了期望码的用例仍按断言比对，避免把「期望 400」改判成 blocked。
      if (expectedStatus === undefined && response.status >= 400) {
        return blockWith({
          code: 'interface_not_ready',
          reason_code: 'interface_not_ready',
          message: `接口不可用：HTTP ${response.status}（用例未声明 expect.status）`,
          hint: '确认接口已部署、路径与权限正确；需要断言异常状态时在用例中显式声明 expect.status。',
        });
      }
      const statusPassed =
        expectedStatus !== undefined
          ? response.status === expectedStatus
          : response.status >= 200 && response.status < 300;
      result.assertions.push({
        kind: 'httpStatus',
        expected: expectedStatus !== undefined ? String(expectedStatus) : '2xx',
        actual: String(response.status),
        passed: statusPassed,
      });
      if (expect?.json_path) {
        const value = getJsonPath(response.body, expect.json_path);
        if (expect.exists === false) {
          result.assertions.push(equalsAssertion(value !== undefined, false, 'notExists'));
        } else {
          result.assertions.push(jsonPathExistsAssertion(response.body, expect.json_path));
          if (expect.min_length !== undefined) {
            result.assertions.push(lengthAssertion(value, { min: expect.min_length }));
          }
          if (expect.equals !== undefined) {
            result.assertions.push(equalsAssertion(value, expect.equals, 'jsonEquals'));
          }
          if (expect.contains !== undefined) {
            result.assertions.push(containsAssertion(JSON.stringify(value), expect.contains));
          }
        }
      } else if (expect?.exists !== undefined) {
        result.assertions.push(equalsAssertion(response.body !== undefined, expect.exists, 'exists'));
      }
      return finish();
    }
    case 'download': {
      const download = driver.download?.bind(driver);
      if (!download) {
        throw new AitestError('BLOCKED', '当前浏览器驱动不支持 download', {
          hint: '确认工具版本；文件下载需要 Playwright 驱动。',
        });
      }
      const outcome = await download({
        ...(asString(step.selector) ? { selector: asString(step.selector) } : {}),
        ...(asString(step.text) ? { text: asString(step.text) } : {}),
        ...(asString(step.url) ? { url: asString(step.url) } : {}),
        ...(asString(step.path) ? { path: asString(step.path) } : {}),
        ...(asString(step.name) ? { name: asString(step.name) } : {}),
        ...(asNumberValue(step.timeout_ms) !== undefined
          ? { timeout_ms: asNumberValue(step.timeout_ms) }
          : {}),
        ...(asNumberValue(step.max_bytes) !== undefined
          ? { max_bytes: asNumberValue(step.max_bytes) }
          : {}),
      });
      const record: DownloadRecord = { step_id: stepId, ...outcome.record };
      stepContext.downloads.set(stepId, { record, file: outcome.file });
      result.download = record;
      result.readback = { ...record };
      result.evidence.push(outcome.evidence);
      return finish();
    }
    case 'expect_file': {
      const resolved = resolveFile();
      const expectedExists = step.exists !== false;
      const exists = fs.existsSync(resolved.file);
      const size = exists ? fs.statSync(resolved.file).size : 0;
      const digest = exists ? sha256File(resolved.file) : '';
      const filename = resolved.record?.filename ?? path.basename(resolved.file);
      result.assertions.push({
        kind: 'fileExists',
        expected: String(expectedExists),
        actual: String(exists),
        passed: exists === expectedExists,
      });
      if (expectedExists && exists) {
        const filenameContains = asString(step.filename_contains);
        if (filenameContains) {
          result.assertions.push({
            kind: 'filenameContains',
            expected: `文件名包含 "${filenameContains}"`,
            actual: filename,
            passed: filename.toLowerCase().includes(filenameContains.toLowerCase()),
          });
        }
        const minSize = asNumberValue(step.min_size);
        const maxSize = asNumberValue(step.max_size);
        if (minSize !== undefined || maxSize !== undefined) {
          const passed =
            (minSize === undefined || size >= minSize) &&
            (maxSize === undefined || size <= maxSize);
          result.assertions.push({
            kind: 'fileSize',
            expected: [
              ...(minSize !== undefined ? [`不小于 ${minSize}`] : []),
              ...(maxSize !== undefined ? [`不大于 ${maxSize}`] : []),
            ].join('，'),
            actual: String(size),
            passed,
          });
        }
        const digestExpected = asString(step.sha256);
        if (digestExpected) {
          result.assertions.push({
            kind: 'fileSha256',
            expected: digestExpected.toLowerCase(),
            actual: digest,
            passed: digest.toLowerCase() === digestExpected.toLowerCase(),
          });
        }
        const mimeContains = asString(step.mime_contains);
        if (mimeContains) {
          const contentType = resolved.record?.content_type ?? '';
          result.assertions.push({
            kind: 'fileMime',
            expected: `MIME 包含 "${mimeContains}"`,
            actual: contentType || '未记录',
            passed: contentType.toLowerCase().includes(mimeContains.toLowerCase()),
          });
        }
      }
      result.readback = {
        file: relativePosix(project.dir, resolved.file),
        exists,
        size,
        ...(digest ? { sha256: digest } : {}),
        filename,
        ...(resolved.record?.content_type
          ? { content_type: resolved.record.content_type }
          : {}),
        ...(resolved.record?.mime_source ? { mime_source: resolved.record.mime_source } : {}),
      };
      return finish();
    }
    case 'expect_document': {
      const resolved = resolveFile();
      const exists = fs.existsSync(resolved.file);
      const size = exists ? fs.statSync(resolved.file).size : 0;
      if (!exists) {
        result.assertions.push({
          kind: 'fileExists',
          expected: 'true',
          actual: 'false',
          passed: false,
        });
        return finish();
      }
      let parsed;
      try {
        parsed = parseDocument(resolved.file, asString(step.format));
      } catch (error) {
        if (error instanceof AitestError && error.code === 'BLOCKED') {
          return blockWith({
            code: 'blocked:tool',
            reason_code:
              typeof error.details?.reason_code === 'string'
                ? error.details.reason_code
                : 'document_parse_failed',
            message: error.message,
            hint: error.hint,
          });
        }
        throw error;
      }
      const containsList = Array.isArray(step.contains)
        ? (step.contains as unknown[]).filter((item): item is string => typeof item === 'string')
        : [];
      for (const needle of containsList) {
        const found = parsed.text.includes(needle);
        result.assertions.push({
          kind: 'documentContains',
          expected: `包含 "${needle}"`,
          actual: found ? '包含' : '未包含',
          passed: found,
        });
      }
      const notContainsList = Array.isArray(step.not_contains)
        ? (step.not_contains as unknown[])
            .filter((item): item is string => typeof item === 'string')
        : [];
      for (const needle of notContainsList) {
        const found = parsed.text.includes(needle);
        result.assertions.push({
          kind: 'documentNotContains',
          expected: `不包含 "${needle}"`,
          actual: found ? '包含' : '未包含',
          passed: !found,
        });
      }
      const jsonPath = asString(step.json_path);
      if (jsonPath) {
        const value = parsed.json === undefined ? undefined : getJsonPath(parsed.json, jsonPath);
        result.assertions.push(equalsAssertion(value, step.equals, 'documentJsonEquals'));
      }
      const tableSelector = asString(step.table_selector);
      if (tableSelector) {
        const rowSelector = asString(step.row_selector) ?? `${tableSelector} tbody tr`;
        const pageRows = (await driver.texts(rowSelector))
          .map((text) => text.trim())
          .filter((text) => text.length > 0);
        const pageCells = pageRows.map(normalizeTableRow);
        const headerRows = step.has_header === true ? 1 : 0;
        const docCells = parsed.rows
          .slice(headerRows)
          .map((row) => row.map((cell) => cell.trim().replace(/\s+/g, ' ')));
        let mismatch: string | undefined;
        if (docCells.length !== pageCells.length) {
          mismatch = `行数不一致：文档 ${docCells.length} 行，页面 ${pageCells.length} 行`;
        } else {
          for (let rowIndex = 0; rowIndex < docCells.length && !mismatch; rowIndex += 1) {
            const docRow = docCells[rowIndex] ?? [];
            const pageRow = pageCells[rowIndex] ?? [];
            if (docRow.length !== pageRow.length) {
              mismatch = `第 ${rowIndex + 1} 行列数不一致：文档 ${docRow.length} 列，页面 ${pageRow.length} 列`;
              break;
            }
            for (let column = 0; column < docRow.length; column += 1) {
              if (docRow[column] !== pageRow[column]) {
                mismatch = `第 ${rowIndex + 1} 行第 ${column + 1} 列不一致：文档 "${docRow[column]}"，页面 "${pageRow[column]}"`;
                break;
              }
            }
          }
        }
        result.assertions.push({
          kind: 'tableEquals',
          expected: `文档 ${docCells.length} 行与页面表格逐行一致`,
          actual: mismatch ?? '一致',
          passed: mismatch === undefined,
          selector: rowSelector,
        });
      }
      result.readback = {
        file: relativePosix(project.dir, resolved.file),
        format: parsed.format,
        size,
        sha256: sha256File(resolved.file),
        row_count: parsed.rows.length,
        text_length: parsed.text.length,
      };
      return finish();
    }
    case 'screenshot': {
      const name = asString(step.name) ?? `${stepId}`;
      const mode = (asString(step.mode) ?? 'viewport') as ScreenshotOptions['mode'];
      const selector = asString(step.selector);
      if (driver.screenshotWithOptions) {
        const outcome = await driver.screenshotWithOptions(name, {
          mode,
          ...(selector ? { selector } : {}),
        });
        if (!outcome) {
          throw new AitestError('FAILED', '截图未生成', {
            hint: '检查证据目录是否可写。',
          });
        }
        result.evidence.push(outcome.evidence);
        result.readback = {
          screenshot_mode: outcome.mode,
          ...(outcome.selector ? { selector: outcome.selector } : {}),
          ...(outcome.bounding_box ? { bounding_box: outcome.bounding_box } : {}),
        };
      } else {
        const evidence = await driver.screenshot(name);
        if (evidence) {
          result.evidence.push(evidence);
        } else {
          fail('截图未生成', '检查证据目录是否可写。');
        }
      }
      return finish();
    }
    default: {
      throw usageError(`不支持的用例动作：${step.action}`);
    }
  }
}

export interface RunCaseOptions {
  project: LoadedProject;
  definition: CaseDefinition;
  caseFile: string;
  driver: CaseDriver;
  runId: string;
  startedAt?: string;
  now?: () => number;
  /** 严格判定（默认开启）：预期未覆盖或步骤缺证据时不得判 passed。 */
  strict?: boolean;
  /** 失败后继续执行只读步骤并取证；用例级 on_failure 同样生效。 */
  continueOnFailure?: boolean;
  /** 凭据引用解析使用的环境变量；默认 process.env。 */
  env?: NodeJS.ProcessEnv;
}

function caseRequirementIds(definition: CaseDefinition): string[] {
  const ids = new Set<string>(definition.requirement_ids ?? []);
  for (const step of definition.steps) {
    for (const id of step.requirement_ids ?? []) {
      ids.add(id);
    }
  }
  return [...ids];
}

function evaluateCaseVerification(
  definition: CaseDefinition,
  results: StepResult[],
  strict: boolean,
): VerificationInfo {
  const byId = new Map(results.map((result) => [result.id, result]));
  const items = definition.expected_items ?? [];
  const uncovered: string[] = [];
  const evidenceItems: ExpectedItemEvidence[] = [];
  let covered = 0;
  for (const item of items) {
    const declaredStepIds = [
      ...new Set<string>([
        ...(item.step_ids ?? []),
        ...definition.steps
          .filter((step) => (step.covers ?? []).includes(item.id))
          .map((step) => step.id ?? ''),
      ]),
    ];
    if (item.criterion === 'manual') {
      const isCovered = Boolean(item.manual_evidence);
      if (isCovered) {
        covered += 1;
      } else {
        uncovered.push(item.id);
      }
      evidenceItems.push({
        id: item.id,
        description: item.description,
        criterion: 'manual',
        step_ids: declaredStepIds,
        assertions: [],
        ...(item.manual_evidence ? { manual_evidence: item.manual_evidence } : {}),
        covered: isCovered,
        ...(isCovered ? {} : { reason: 'manual_evidence_missing' }),
      });
      continue;
    }
    // 机器预期项的覆盖证据只能来自 assertions[]；自动回显与回读不参与判定。
    const executed = declaredStepIds
      .map((id) => byId.get(id))
      .filter((result): result is StepResult => Boolean(result));
    const evidenceStep = executed.find(
      (result) => result.status === 'passed' && result.assertions.length > 0,
    );
    const isCovered = Boolean(evidenceStep);
    if (isCovered) {
      covered += 1;
    } else {
      uncovered.push(item.id);
    }
    const reason = isCovered
      ? undefined
      : executed.length === 0
        ? 'step_not_executed'
        : executed.every((result) => result.assertions.length === 0)
          ? 'assertion_missing'
          : 'step_not_passed';
    const assertions = executed.flatMap((result) => result.assertions);
    const readback = evidenceStep?.readback ?? executed.find((result) => result.readback)?.readback;
    evidenceItems.push({
      id: item.id,
      description: item.description,
      criterion: 'machine',
      step_ids: declaredStepIds,
      assertions,
      ...(readback ? { readback } : {}),
      covered: isCovered,
      ...(reason ? { reason } : {}),
    });
  }
  const evidenceGaps = definition.steps
    .filter((_step, index) => stepWithoutEvidence(definition.steps, index))
    .map((step) => step.id ?? '')
    .filter((id) => {
      const result = byId.get(id);
      return Boolean(result && result.status === 'passed');
    });
  const warnings: string[] = [];
  if (items.length === 0) {
    warnings.push(
      caseRequirementIds(definition).length > 0
        ? '需求驱动用例未声明 expected_items；严格模式下不得判通过'
        : '用例未声明 expected_items（独立用例，不阻断，但无法核对预期覆盖）',
    );
  }
  if (!strict) {
    if (uncovered.length > 0) {
      warnings.push(`未覆盖的预期项：${uncovered.join(', ')}`);
    }
    if (evidenceGaps.length > 0) {
      warnings.push(`缺断言/回读的步骤：${evidenceGaps.join(', ')}`);
    }
  }
  return {
    mode: strict ? 'strict' : 'lenient',
    expected_items_declared: items.length,
    expected_items: evidenceItems,
    expected_coverage: { total: items.length, covered, uncovered },
    evidence_gaps: evidenceGaps,
    warnings,
    forced_status: false,
  };
}

export interface RunCaseOutcome {
  result: RunResult;
  runDir?: string;
}

export async function runCase(options: RunCaseOptions): Promise<RunResult> {
  const { project, definition, caseFile, driver, runId } = options;
  const optionsEnv = options.env ?? process.env;
  const startedAt = options.startedAt ?? nowIso();
  const steps: StepResult[] = [];
  const blockers: RunResult['blockers'] = [];
  const stepContext: StepContext = { downloads: new Map() };
  let hasFailed = false;
  let hasBlocked = false;
  const continueOnFailure =
    options.continueOnFailure === true || definition.on_failure === 'continue_readonly';
  const failurePolicy: 'stop' | 'continue_readonly' = continueOnFailure
    ? 'continue_readonly'
    : 'stop';
  let continuedAfterFailure = false;
  let stopRequested = false;

  const recordOutcome = (result: StepResult): void => {
    if (result.status === 'failed') {
      hasFailed = true;
      return;
    }
    if (result.status !== 'blocked') {
      return;
    }
    hasBlocked = true;
    blockers.push(
      normalizeBlocker({
        step_id: result.id,
        code: result.error?.code ?? 'BLOCKED',
        ...(result.error?.reason_code ? { reason_code: result.error.reason_code } : {}),
        ...(result.error?.category ? { category: result.error.category } : {}),
        message: result.error?.message ?? '步骤被阻塞',
        ...(result.error?.hint ? { hint: result.error.hint } : {}),
      }),
    );
  };

  /**
   * 失败后继续只用于补齐可读取证的证据；认证失效、页面不可用或写拦截时页面状态不可预测，
   * 继续执行只会制造误导性证据，因此立即停止。
   */
  const unrecoverable = (result: StepResult, step: CaseStep): boolean => {
    if (step.action === 'login') {
      return true;
    }
    const code = result.error?.code ?? '';
    if (
      [
        'READ_ONLY_GUARD',
        'NAVIGATION_BLOCKED',
        'NAVIGATION_FAILED',
        'PAGE_UNAVAILABLE',
        'credentials_missing',
        'HOST_NOT_ALLOWED',
      ].includes(code)
    ) {
      return true;
    }
    // 导航、登录与接口不可用都会让后续页面/接口处于不可信状态，
    // 继续取证只会产出误导证据，因此一律停止。
    return [
      'navigation_failed',
      'navigation_blocked',
      'page_unavailable',
      'login_unavailable',
      'credentials_invalid',
      'credentials_missing',
      'interface_not_ready',
      'host_not_allowed',
    ].includes(result.error?.reason_code ?? '');
  };

  let interactionMark = 0;
  for (let index = 0; index < definition.steps.length; index += 1) {
    if (stopRequested) {
      break;
    }
    const step = definition.steps[index];
    if (!step) {
      continue;
    }
    if (INTERACTION_ACTIONS.has(step.action)) {
      interactionMark = driver.responseMark?.() ?? 0;
    }
    let result: StepResult;
    try {
      result = await executeStep(
        driver,
        project,
        step,
        index + 1,
        optionsEnv,
        stepContext,
        interactionMark,
      );
      steps.push(result);
      recordOutcome(result);
    } catch (error) {
      const code = error instanceof AitestError ? error.code : 'FAILED';
      const message = error instanceof Error ? error.message : String(error);
      const hint = error instanceof AitestError ? error.hint : undefined;
      const detailCategory: BlockedCategory | undefined =
        error instanceof AitestError && typeof error.details?.category === 'string'
          ? (error.details.category as BlockedCategory)
          : undefined;
      const detailReason =
        error instanceof AitestError && typeof error.details?.reason_code === 'string'
          ? error.details.reason_code
          : undefined;
      const stepStatus: StepStatus =
        code === 'BLOCKED' || detailCategory ? 'blocked' : 'failed';
      const classification = classifyBlockedCode(code, detailReason);
      result = {
        index: index + 1,
        id: step.id ?? `s${index + 1}`,
        action: step.action,
        status: stepStatus,
        started_at: new Date().toISOString(),
        duration_ms: 0,
        target: describeStep(step),
        assertions: [],
        evidence: [],
        error: {
          code,
          ...(stepStatus === 'blocked'
            ? {
                category: detailCategory ?? classification.category,
                reason_code: classification.reason_code,
              }
            : {}),
          message,
          hint,
        },
      };
      steps.push(result);
      recordOutcome(result);
    }
    if (result.status === 'passed') {
      continue;
    }
    const evidence = await driver.screenshot(`failure-${result.id}`).catch(() => undefined);
    if (evidence) {
      result.evidence.push(evidence);
    }
    if (!continueOnFailure || unrecoverable(result, step)) {
      stopRequested = true;
      continue;
    }
    continuedAfterFailure = true;
  }

  const status: StepStatus = hasFailed ? 'failed' : hasBlocked ? 'blocked' : 'passed';
  const strict = options.strict !== false;
  const verification = evaluateCaseVerification(definition, steps, strict);
  const expectedItemsMissing =
    strict &&
    caseRequirementIds(definition).length > 0 &&
    verification.expected_items_declared === 0;
  if (expectedItemsMissing) {
    blockers.push(
      normalizeBlocker({
        code: 'blocked:tool',
        reason_code: 'expected_items_missing',
        message:
          'expected_items_missing：需求驱动用例必须声明 expected_items；没有预期模型时不能判通过',
        hint: '按需求逐条补充 expected_items 并绑定断言；过渡期可显式使用 --lenient。',
      }),
    );
  }
  if (strict && verification.expected_coverage.uncovered.length > 0) {
    const manualMissing = (definition.expected_items ?? [])
      .filter((item) => item.criterion === 'manual' && !item.manual_evidence)
      .map((item) => item.id);
    const uncoveredMachine = verification.expected_coverage.uncovered.filter(
      (id) => !manualMissing.includes(id),
    );
    if (uncoveredMachine.length > 0) {
      blockers.push(
        normalizeBlocker({
          code: 'blocked:tool',
          reason_code: 'expected_item_uncovered',
          message: `expected_item_uncovered：预期项未被任何通过步骤的断言覆盖：${uncoveredMachine.join(', ')}`,
          hint: '补齐覆盖这些预期项的断言；回显或自动回读不能作为预期证据。',
        }),
      );
    }
    if (manualMissing.length > 0) {
      blockers.push(
        normalizeBlocker({
          code: 'blocked:tool',
          reason_code: 'manual_verification_required',
          message: `manual_verification_required：人工预期项缺少 manual_evidence：${manualMissing.join(', ')}`,
          hint: '人工确认必须记录 confirmed_by / confirmed_at；工具不能代替人工判定。',
        }),
      );
    }
  }
  if (strict && verification.evidence_gaps.length > 0) {
    blockers.push(
      normalizeBlocker({
        code: 'blocked:tool',
        reason_code: 'evidence_insufficient',
        message: `evidence_insufficient：步骤通过但没有断言/回读：${verification.evidence_gaps.join(', ')}`,
        hint: '为每个非导航步骤补断言或回读；否则不能把观察当成通过。',
      }),
    );
  }
  if (
    strict &&
    status === 'passed' &&
    (verification.expected_coverage.uncovered.length > 0 ||
      verification.evidence_gaps.length > 0 ||
      expectedItemsMissing)
  ) {
    hasBlocked = true;
    verification.forced_status = true;
  }
  const finalStatus: StepStatus = hasFailed ? 'failed' : hasBlocked ? 'blocked' : 'passed';

  const summary: RunResult['summary'] = {
    total: steps.length,
    passed: steps.filter((step) => step.status === 'passed').length,
    failed: steps.filter((step) => step.status === 'failed').length,
    blocked: steps.filter((step) => step.status === 'blocked').length,
    blocked_by_category: countBlockedByCategory(blockers),
  };
  const consoleErrors = driver.consoleErrors?.() ?? [];
  if (consoleErrors.length > 0) {
    for (const step of steps) {
      if (step.status !== 'passed') {
        step.readback = {
          ...(step.readback ?? {}),
          console_errors: consoleErrors.slice(-5).map((item) => item.text),
        };
      }
    }
  }
  const finalUrl = driver.currentUrl();
  const environment = environmentMeta(project);
  const version = versionMeta(project);
  const stateRule = project.data.explore.state_rule;
  const stateText = stateRule?.selector
    ? (await driver.query(stateRule.selector)).text
    : undefined;
  const state = evaluateStateRule(stateRule, { url: finalUrl, text: stateText });
  const { primary: primaryBlocker, secondary: secondaryBlockers } = splitBlockers(blockers);
  const result: RunResult = {
    run_id: runId,
    kind: 'case',
    project: project.data.identity.name,
    started_at: startedAt,
    finished_at: nowIso(),
    status: finalStatus as RunResult['status'],
    state,
    environment,
    version,
    tool_version: version.tool,
    resource_hash: computeResourceHash({
      url: finalUrl,
      environment: environment?.base_url ?? null,
      steps: steps.map((step) => ({
        action: step.action,
        target: step.target,
        assertions: step.assertions,
        readback: step.readback,
      })),
    }),
    summary,
    case: {
      id: definition.id,
      title: definition.title,
      file: caseFile,
      read_only: definition.read_only,
      ...(definition.requirement_ids && definition.requirement_ids.length > 0
        ? { requirement_ids: definition.requirement_ids }
        : {}),
    },
    steps,
    blockers,
    ...(primaryBlocker ? { primary_blocker: primaryBlocker } : {}),
    secondary_blockers: secondaryBlockers,
    policy: effectiveDeclarations(project.data.policy),
    evidence_dir: '',
    audit_file: '',
    verification,
    failure_policy: failurePolicy,
    ...(continuedAfterFailure ? { continued_after_failure: true } : {}),
    ...(stepContext.downloads.size > 0
      ? { downloads: [...stepContext.downloads.values()].map((item) => item.record) }
      : {}),
    ...(consoleErrors.length > 0
      ? { console_errors: consoleErrors.slice(-50) }
      : {}),
  };
  return result;
}