import { getJsonPath } from './assertions.js';
import { BLOCKED_CATEGORIES, normalizeBlocker } from './blocked.js';
import { capabilityExecutability, requireCapability } from './capability.js';
import { AitestError, configError } from './errors.js';
import { nowIso } from './fsx.js';
import { isSensitiveJsonPath, previewSafe, redactDeep, redactUrl } from './redact.js';
import { computeResourceHash, environmentMeta, versionMeta } from './runMeta.js';
import { resolveSecretRef } from './secrets.js';
import { containsSecretReference, renderTemplate, templateValue, type TemplateScope } from './template.js';
import {
  assertPlanAuthorized,
  authorizeWrite,
  writeReasonCode,
  type WriteGrant,
} from './writeAuth.js';
import { READ_ONLY_METHODS } from './specParse.js';
import { isWriteAction } from './writePlan.js';
import type { AuditLog } from './audit.js';
import type { WriteDriver, WriteHttpResult, WriteRequest } from './writeDriver.js';
import type {
  AssertionResult,
  BlockedCategory,
  CapabilityCheckSpec,
  EvidenceRef,
  CapabilityLoadResult,
  CapabilityRequestSpec,
  CapabilitySpec,
  CleanupRecord,
  EnvironmentSpec,
  LoadedProject,
  PostCleanupReadbackRecord,
  RunResult,
  StepResult,
  StepStatus,
  WriteActionRecord,
  WritePlan,
  WritePlanStep,
} from '../types.js';

export interface ApplyRunOptions {
  project: LoadedProject;
  plan: WritePlan;
  planFile: string;
  capabilities: CapabilityLoadResult;
  driver: WriteDriver;
  audit: AuditLog;
  runId: string;
  environment: EnvironmentSpec;
  startedAt?: string;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  /** 写执行进度快照：供编排层在步骤之间持久化清理账本，支持中断恢复。 */
  onProgress?: (run: RunResult, progress: { pendingCleanup: boolean }) => void;
  /** 协作式取消：仅在主步骤边界检查，清理阶段不被取消中断。 */
  shouldCancel?: () => boolean;
}

interface HandleState {
  name: string;
  capability: CapabilitySpec;
  input: Record<string, unknown>;
  result: unknown;
  before?: { value: unknown; body: unknown; sensitive?: boolean };
}

export interface CheckOutcome {
  passed: boolean;
  values: Record<string, unknown>;
  message?: string;
  /** 回读的 json_path 末段命中敏感键：记录前需把标量值替换为 ***。 */
  sensitive?: boolean;
}

const RESERVED_SCOPES = new Set(['input', 'result', 'before', 'run', 'env', 'project']);

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function blockedWithCode(code: string, message: string, hint?: string): AitestError {
  return new AitestError('BLOCKED', message, { hint, details: { reason_code: code } });
}

function sameValue(left: unknown, right: unknown): boolean {
  if (left === right) {
    return true;
  }
  try {
    return JSON.stringify(left) === JSON.stringify(right);
  } catch {
    return false;
  }
}

export function isSuccessStatus(status: number): boolean {
  return status >= 200 && status < 300;
}

function preview(value: unknown): string {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  if (text === undefined) {
    return '';
  }
  return text.length > 300 ? `${text.slice(0, 300)}…` : text;
}

export function recordableValues(outcome: CheckOutcome): Record<string, unknown> {
  const values = redactDeep(outcome.values);
  if (outcome.sensitive && values.value !== undefined && values.value !== null) {
    values.value = '***';
  }
  return values;
}

function recordableScalar(value: unknown, sensitive: boolean | undefined): unknown {
  return sensitive ? '***' : (value ?? null);
}

function handleScope(handle: HandleState): TemplateScope {
  return {
    result: handle.result,
    before: handle.before,
    input: handle.input,
  };
}

const PATH_PLACEHOLDER = /\$\{([A-Za-z0-9_.-]+)\}/g;

/** 提取模板引用的根变量名（`${handle.path}` → `handle`），用于判断未登记句柄。 */
function templateRoots(value: unknown, out: Set<string> = new Set()): Set<string> {
  if (typeof value === 'string') {
    for (const match of value.matchAll(/\$\{([^}]+)\}/g)) {
      const expression = match[1]?.trim() ?? '';
      const root = expression.split('.')[0]?.trim();
      if (root) {
        out.add(root);
      }
    }
    return out;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      templateRoots(item, out);
    }
    return out;
  }
  if (value && typeof value === 'object') {
    for (const item of Object.values(value as Record<string, unknown>)) {
      templateRoots(item, out);
    }
  }
  return out;
}

/**
 * 路径段的动态值必须是单个路径段：先按解码后的形式拒绝 . / .. / 分隔符 / 查询与锚点，
 * 再做 URL 编码，避免 ${input.id} 之类的值改变目标 pathname。
 */
function hasControlChar(text: string): boolean {
  for (const char of text) {
    const code = char.charCodeAt(0);
    if (code < 0x20 || code === 0x7f) {
      return true;
    }
  }
  return false;
}

export function renderPathValue(value: unknown, expression: string): string {
  const text =
    typeof value === 'string'
      ? value
      : typeof value === 'number' || typeof value === 'boolean'
        ? String(value)
        : JSON.stringify(value);
  let decoded = text;
  try {
    decoded = decodeURIComponent(text);
  } catch {
    decoded = text;
  }
  if (
    decoded === '.' ||
    decoded === '..' ||
    /[/\\?#]/.test(decoded) ||
    hasControlChar(decoded)
  ) {
    throw configError(
      `路径模板变量 \${${expression}} 的取值不合法：${text}`,
      '路径变量必须是单个路径段，不能包含 . / \\ ? # 或上级目录引用。',
    );
  }
  return encodeURIComponent(text);
}

export function renderPathTemplate(template: string, scope: TemplateScope): string {
  return template.replace(PATH_PLACEHOLDER, (_match, expression: string) =>
    renderPathValue(templateValue(scope, expression), expression),
  );
}

export function renderRequestSpec(spec: CapabilityRequestSpec, scope: TemplateScope): WriteRequest {
  const renderedPath = renderPathTemplate(spec.path, scope);
  if (typeof renderedPath !== 'string' || renderedPath.length === 0) {
    throw configError('请求路径渲染结果为空', '检查能力文件中的 path 模板变量。');
  }
  let url = renderedPath;
  if (spec.query) {
    const params = new URLSearchParams();
    for (const [key, raw] of Object.entries(spec.query)) {
      const value = renderTemplate(raw, scope);
      params.set(key, typeof value === 'string' ? value : JSON.stringify(value));
    }
    const query = params.toString();
    if (query) {
      url += `${url.includes('?') ? '&' : '?'}${query}`;
    }
  }
  try {
    const parsed = new URL(url, 'http://placeholder.invalid');
    if (/\/\.\.?\//.test(parsed.pathname)) {
      throw configError(
        `请求路径包含上级目录引用：${parsed.pathname}`,
        '路径模板变量不得改写目标路径；检查能力文件与计划输入。',
      );
    }
  } catch (error) {
    if (error instanceof AitestError) {
      throw error;
    }
    throw configError(`请求路径无法解析：${url}`, (error as Error).message);
  }
  const headers: Record<string, string> = {};
  for (const [key, raw] of Object.entries(spec.headers ?? {})) {
    const value = renderTemplate(raw, scope);
    headers[key] = typeof value === 'string' ? value : JSON.stringify(value);
  }
  return {
    method: spec.method,
    url,
    headers: Object.keys(headers).length > 0 ? headers : undefined,
    body: spec.body === undefined ? undefined : renderTemplate(spec.body, scope),
  };
}

function buildInputs(
  capability: CapabilitySpec,
  raw: Record<string, unknown>,
  scope: TemplateScope,
): Record<string, unknown> {
  const inputs: Record<string, unknown> = {};
  for (const [name, spec] of Object.entries(capability.inputs)) {
    let value: unknown;
    if (raw[name] !== undefined) {
      if (containsSecretReference(raw[name])) {
        throw configError(
          `能力 ${capability.id} 的输入 ${name} 不能引用秘密模板`,
          '凭据引用只能写在能力文件的 request/readback/cleanup 模板中，不要放进计划输入或清理上下文。',
        );
      }
      value = renderTemplate(raw[name], scope);
    } else if (spec.default !== undefined) {
      value = spec.default;
    }
    if (value === undefined || value === null || value === '') {
      if (spec.required) {
        throw configError(`能力 ${capability.id} 缺少必填输入：${name}`);
      }
      continue;
    }
    if (spec.type === 'number' && typeof value !== 'number') {
      throw configError(`能力 ${capability.id} 的输入 ${name} 必须是数字`);
    }
    if (spec.type === 'boolean' && typeof value !== 'boolean') {
      throw configError(`能力 ${capability.id} 的输入 ${name} 必须是布尔值`);
    }
    if (spec.type === 'object' && (typeof value !== 'object' || Array.isArray(value))) {
      throw configError(`能力 ${capability.id} 的输入 ${name} 必须是对象`);
    }
    if (spec.type === 'array' && !Array.isArray(value)) {
      throw configError(`能力 ${capability.id} 的输入 ${name} 必须是数组`);
    }
    inputs[name] = value;
  }
  for (const name of Object.keys(raw)) {
    if (!Object.hasOwn(capability.inputs, name)) {
      throw configError(`能力 ${capability.id} 未声明输入：${name}`, '检查计划中的 input 字段是否拼写正确。');
    }
  }
  return inputs;
}

function resolveCheckSpec(
  check: CapabilityCheckSpec,
  before: CapabilityCheckSpec | undefined,
): CapabilityCheckSpec {
  if (check.same_as !== 'before' || !before) {
    return check;
  }
  return {
    ...before,
    ...check,
    request: check.request ?? before.request,
    path: check.path ?? before.path,
    json_path: check.json_path ?? before.json_path,
    same_as: undefined,
  };
}

async function evaluateUiCheck(
  ui: NonNullable<CapabilityCheckSpec['ui']>,
  driver: WriteDriver,
  scope: TemplateScope,
): Promise<CheckOutcome> {
  const selector = renderTemplate(ui.selector, scope);
  if (typeof selector !== 'string') {
    throw configError('ui 回读选择器渲染结果不是字符串');
  }
  const query = await driver.queryUi(selector);
  const values = { visible: query.visible, text: query.text, count: query.count, selector };
  if (ui.visible !== undefined && query.visible !== ui.visible) {
    return { passed: false, values, message: `可见性不一致：期望 ${ui.visible}，实际 ${query.visible}` };
  }
  if (ui.count !== undefined && query.count !== ui.count) {
    return { passed: false, values, message: `数量不一致：期望 ${ui.count}，实际 ${query.count}` };
  }
  if (ui.text_contains !== undefined) {
    const expected = renderTemplate(ui.text_contains, scope);
    const text = String(expected);
    if (!query.text.includes(text)) {
      return { passed: false, values, message: `文本不包含：${text}` };
    }
  }
  return { passed: true, values };
}

async function evaluateHttpCheck(
  check: CapabilityCheckSpec,
  driver: WriteDriver,
  scope: TemplateScope,
  response: WriteHttpResult | undefined,
): Promise<CheckOutcome> {
  let current = response;
  if (check.request || check.path) {
    const spec: CapabilityRequestSpec = check.request ?? {
      method: 'GET',
      path: check.path as string,
    };
    current = await driver.request(renderRequestSpec(spec, scope));
  }
  if (!current) {
    throw configError('回读缺少请求定义', '写能力的 readback 需要 path/request；只读能力可直接检查响应。');
  }
  const sensitive = isSensitiveJsonPath(check.json_path);
  const values: Record<string, unknown> = {
    status: current.status,
    body_preview: previewSafe(current.raw),
  };
  let statusPassed: boolean;
  if (check.status !== undefined) {
    statusPassed = current.status === check.status;
  } else if (check.exists === false) {
    statusPassed = current.status === 404 || isSuccessStatus(current.status);
  } else {
    statusPassed = isSuccessStatus(current.status);
  }
  if (!statusPassed) {
    return {
      passed: false,
      values,
      sensitive,
      message: `HTTP 状态不一致：期望 ${check.status ?? (check.exists === false ? '404/2xx' : '2xx')}，实际 ${current.status}`,
    };
  }
  const path = check.json_path;
  const value = path
    ? getJsonPath(current.body, path)
    : check.exists !== undefined
      ? isSuccessStatus(current.status)
        ? current.body
        : undefined
      : current.body;
  if (path) {
    values.json_path = path;
  }
  // 内部值保持原文用于断言与恢复；落盘前由 recordableValues/recordableScalar 脱敏。
  values.value = value ?? null;
  if (check.exists !== undefined && (value !== undefined) !== check.exists) {
    return {
      passed: false,
      values,
      sensitive,
      message: `存在性不一致：期望 ${check.exists ? '存在' : '不存在'}${path ? `（${path}）` : ''}`,
    };
  }
  if (check.equals !== undefined) {
    const expected = renderTemplate(check.equals, scope);
    if (!sameValue(value, expected)) {
      return {
        passed: false,
        values,
        sensitive,
        message: `值不一致：期望 ${preview(expected)}，实际 ${sensitive ? '***' : preview(value)}`,
      };
    }
  }
  if (check.contains !== undefined) {
    const expected = String(renderTemplate(check.contains, scope));
    const haystack = typeof value === 'string' ? value : preview(value);
    if (!haystack.includes(expected)) {
      return {
        passed: false,
        values,
        sensitive,
        message: `值不包含：${expected}（实际 ${sensitive ? '***' : haystack}）`,
      };
    }
  }
  return { passed: true, values, sensitive };
}

export async function evaluateCheck(
  rawCheck: CapabilityCheckSpec,
  driver: WriteDriver,
  scope: TemplateScope,
  response: WriteHttpResult | undefined,
  reason: string,
  before?: CapabilityCheckSpec,
): Promise<CheckOutcome> {
  const check = resolveCheckSpec(rawCheck, before);
  if (check.request && !READ_ONLY_METHODS.includes(check.request.method)) {
    throw blockedWithCode(
      'check_request_not_readonly',
      `校验请求只允许只读方法：${check.request.method} ${check.request.path}`,
      'expect / before / readback / postconditions / cleanup.readback 只能读，不能携带写方法。',
    );
  }
  if (check.same_as === 'before' && !before) {
    throw configError(
      '回读声明了 same_as: before，但能力没有 before 回读',
      '补充 before 回读（path/request + json_path），或改用显式的 readback.path/readback.request。',
    );
  }
  const uiOutcome = check.ui ? await evaluateUiCheck(check.ui, driver, scope) : undefined;
  // 声明了 request/path（含 same_as: before 解析出的读取对象）时必须执行 HTTP 回读；
  // ui 只能作为附加断言，不能短路服务端值校验。
  if (!check.request && !check.path && uiOutcome) {
    return uiOutcome;
  }
  const httpOutcome = await evaluateHttpCheck(check, driver, scope, response);
  if (!uiOutcome) {
    return httpOutcome;
  }
  return {
    passed: httpOutcome.passed && uiOutcome.passed,
    values: { ...httpOutcome.values, ui: uiOutcome.values },
    sensitive: httpOutcome.sensitive,
    message: httpOutcome.message ?? uiOutcome.message,
  };
}

function assertionFrom(label: string, outcome: CheckOutcome): AssertionResult {
  return {
    kind: 'readback',
    expected: label,
    actual: outcome.message ?? JSON.stringify(recordableValues(outcome)),
    passed: outcome.passed,
  };
}

interface FailureStatus {
  status: StepStatus;
  code: string;
  message: string;
  hint?: string;
  category?: BlockedCategory;
  reason_code?: string;
}

/** 读取错误自带的分类信息；只接受四类合法值，避免把任意字符串带进结果。 */
function blockedCategoryOf(error: AitestError): BlockedCategory | undefined {
  const category = error.details?.category;
  return BLOCKED_CATEGORIES.includes(category as BlockedCategory)
    ? (category as BlockedCategory)
    : undefined;
}

function failureStatus(error: unknown): FailureStatus {
  if (error instanceof AitestError) {
    if (error.code === 'BLOCKED' || error.code === 'IRREVERSIBLE_DENIED') {
      return {
        status: 'blocked',
        code:
          error.code === 'IRREVERSIBLE_DENIED'
            ? 'IRREVERSIBLE_DENIED'
            : writeReasonCode(error) ?? 'blocked',
        message: error.message,
        hint: error.hint,
        ...(blockedCategoryOf(error) ? { category: blockedCategoryOf(error) } : {}),
        ...(writeReasonCode(error) ? { reason_code: writeReasonCode(error) } : {}),
      };
    }
    return { status: 'failed', code: error.code, message: error.message, hint: error.hint };
  }
  return {
    status: 'failed',
    code: 'INTERNAL',
    message: error instanceof Error ? error.message : String(error),
  };
}

const POLICY_DENIAL_CODES = new Set(['no_write_auth', 'write_scope']);

/** 只有策略引擎的真实拒绝记为 denied_by_policy；配置/网络/回读校验失败归入 internal_error。 */
function auditCategory(
  code: string | undefined,
  message?: string,
): 'denied_by_policy' | 'internal_error' {
  if (code && POLICY_DENIAL_CODES.has(code)) {
    return 'denied_by_policy';
  }
  if (code === 'IRREVERSIBLE_DENIED') {
    return 'denied_by_policy';
  }
  if (code === 'capability_invalid' && /不可逆操作未授权/.test(message ?? '')) {
    return 'denied_by_policy';
  }
  return 'internal_error';
}

export class ApplyRunner {
  private readonly options: ApplyRunOptions;
  private readonly handles = new Map<string, HandleState>();
  private readonly openHandles: string[] = [];
  private readonly actions: WriteActionRecord[] = [];
  private readonly cleanupRecords: CleanupRecord[] = [];
  private readonly postCleanupReadbacks: PostCleanupReadbackRecord[] = [];
  private writes = 0;
  private grant: WriteGrant | undefined;
  private readonly now: () => Date;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(options: ApplyRunOptions) {
    this.options = options;
    this.now = options.now ?? (() => new Date());
    this.sleep = options.sleep ?? defaultSleep;
  }

  private baseScope(): TemplateScope {
    const { runId, project, environment } = this.options;
    const scope: TemplateScope = {
      run: {
        id: runId,
        short: runId.replace(/^apply-/, '').slice(0, 18),
      },
      env: { id: environment.id, base_url: environment.base_url },
      project: { id: project.data.identity.id, name: project.data.identity.name },
      $secret: (ref: string) => resolveSecretRef(ref, { env: process.env, baseDir: project.dir }),
    };
    for (const [name, handle] of this.handles) {
      scope[name] = handleScope(handle);
    }
    return scope;
  }

  private scoped(extra: Record<string, unknown>): TemplateScope {
    return { ...this.baseScope(), ...extra };
  }

  private async executeWriteStep(step: WritePlanStep, index: number): Promise<StepResult> {
    const started = Date.now();
    const capability = this.requireStepCapability(step);
    const baseScope = this.baseScope();
    const input = buildInputs(capability, step.input ?? {}, baseScope);
    const grant = authorizeWrite({
      policy: this.options.project.data.write_policy,
      environment: this.options.environment,
      capabilityId: capability.id,
      operation: capability.operation,
      scope: capability.scope,
      effect: capability.effect,
      irreversible: capability.irreversible,
      approvalRef: this.options.plan.approval_ref,
      writesSoFar: this.writes,
      now: this.now(),
    });
    this.grant = grant;
    if (capability.apply.mode === 'manual') {
      throw blockedWithCode(
        'apply_manual',
        `能力 ${capability.id} 需要人工确认生效（apply.mode=manual）`,
        capability.apply.note ?? '人工完成后重新运行查询步骤确认结果；工具不会把人工步骤判为通过。',
      );
    }
    if (capability.apply.mode === 'unknown') {
      throw blockedWithCode(
        'apply_unknown',
        `能力 ${capability.id} 的生效方式未知（apply.mode=unknown）`,
        '补充 apply 声明（direct/two_phase/async_job）后再执行；未知生效方式无法回读确认。',
      );
    }

    const workScope = this.scoped({ input });
    let before: { value: unknown; body: unknown; sensitive?: boolean } | undefined;
    if (capability.before) {
      const outcome = await evaluateCheck(
        capability.before,
        this.options.driver,
        workScope,
        undefined,
        `${capability.id}:before`,
      );
      if (!outcome.passed) {
        return this.finishStep(step, index, started, 'failed', {
          error: { code: 'BEFORE_MISMATCH', message: outcome.message ?? '写前回读失败' },
          readback: recordableValues(outcome),
          assertions: [assertionFrom('写前回读', outcome)],
        });
      }
      before = { value: outcome.values.value, body: null, sensitive: outcome.sensitive };
    }

    const request = renderRequestSpec(capability.request, workScope);
    const idempotencyTemplate = step.idempotency_key ?? capability.idempotency_key;
    let idempotencyKey: string | undefined;
    if (idempotencyTemplate) {
      const rendered = renderTemplate(idempotencyTemplate, workScope);
      idempotencyKey = String(rendered);
      request.headers = { ...(request.headers ?? {}), 'Idempotency-Key': idempotencyKey };
    }
    const token = this.options.driver.authorize(request, {
      reason: `${capability.id}:write`,
      op: capability.operation,
      stepId: step.id,
      authRef: grant.authRef,
      scope: capability.scope,
    });
    const response = await this.options.driver.request(request, token);
    const expectedRejection = step.expect_rejection;
    const expectationLabel = expectedRejection
      ? `HTTP ${expectedRejection.status.join('/')}${
          expectedRejection.body_contains !== undefined
            ? ` 且响应体包含 ${expectedRejection.body_contains}`
            : ''
        }`
      : '';
    const acceptedRejectionMessage = (status: number): string =>
      `写请求未被拒绝：HTTP ${status} 为 2xx 接受响应，期望 ${expectationLabel}`;
    const acceptedRejectionAssertion = (status: number): AssertionResult => ({
      kind: 'expect_rejection',
      expected: expectationLabel,
      actual: `HTTP ${status}（2xx 接受响应，不在期望拒绝状态 ${
        expectedRejection?.status.join('/') ?? ''
      } 内）`,
      passed: false,
    });
    let unexpectedSuccess: { status: number } | undefined;
    let rejectionSummary: Record<string, unknown> | undefined;
    if (expectedRejection) {
      const rawBody = typeof response.raw === 'string' ? response.raw : String(response.raw ?? '');
      const statusMatched = expectedRejection.status.includes(response.status);
      const bodyMatched =
        expectedRejection.body_contains === undefined || rawBody.includes(expectedRejection.body_contains);
      const matched = statusMatched && bodyMatched;
      rejectionSummary = {
        status: response.status,
        expected_status: [...expectedRejection.status],
        ...(expectedRejection.body_contains !== undefined
          ? { body_contains: expectedRejection.body_contains }
          : {}),
        matched,
      };
      if (matched) {
        this.options.audit.record({
          kind: 'apply',
          action: 'write.expected_rejection',
          effect: 'write',
          decision: 'allow',
          op: capability.operation,
          step_id: step.id,
          auth_ref: grant.authRef,
          destructive: grant.destructive,
          method: request.method,
          url: redactUrl(request.url),
          status: response.status,
          reason: `${capability.id}:expected_rejection`,
        });
        return this.finishStep(step, index, started, 'passed', {
          readback: {
            request: { method: request.method, url: redactUrl(request.url), status: response.status },
            body_preview: previewSafe(response.raw),
            expect_rejection: rejectionSummary,
          },
          assertions: [
            {
              kind: 'expect_rejection',
              expected: expectationLabel,
              actual: `HTTP ${response.status}`,
              passed: true,
            },
          ],
        });
      }
      if (isSuccessStatus(response.status)) {
        unexpectedSuccess = { status: response.status };
      } else {
        const bodyPreview = previewSafe(response.raw);
        const failureDetail =
          statusMatched && !bodyMatched
            ? `HTTP 状态符合期望（HTTP ${response.status}）、响应体未包含 \`${expectedRejection.body_contains}\`（响应体预览：${bodyPreview}）`
            : `HTTP 状态不符合期望（期望 ${expectationLabel}，实际 HTTP ${response.status}；响应体预览：${bodyPreview}）`;
        const failureMessage = `写请求未按预期被拒绝：${failureDetail}`;
        this.options.audit.record({
          kind: 'apply',
          action: 'write.expected_rejection',
          effect: 'write',
          decision: 'deny',
          category: 'internal_error',
          op: capability.operation,
          step_id: step.id,
          auth_ref: grant.authRef,
          destructive: grant.destructive,
          method: request.method,
          url: redactUrl(request.url),
          status: response.status,
          reason: failureMessage,
        });
        return this.finishStep(step, index, started, 'failed', {
          error: {
            code: 'EXPECTED_REJECTION_NOT_MET',
            message: failureMessage,
          },
          readback: {
            request: { method: request.method, url: redactUrl(request.url), status: response.status },
            body_preview: bodyPreview,
            expect_rejection: rejectionSummary,
          },
          assertions: [
            {
              kind: 'expect_rejection',
              expected: expectationLabel,
              actual: failureDetail,
              passed: false,
            },
          ],
        });
      }
    } else if (!isSuccessStatus(response.status)) {
      return this.finishStep(step, index, started, 'failed', {
        error: {
          code: 'WRITE_REJECTED',
          message: `写请求返回 ${response.status}：${previewSafe(response.raw)}`,
        },
        readback: { status: response.status, body_preview: previewSafe(response.raw) },
      });
    }
    this.writes += 1;

    const handleName = step.handle;
    if (handleName) {
      const handle: HandleState = {
        name: handleName,
        capability,
        input,
        result: response.body,
        before,
      };
      this.handles.set(handleName, handle);
      if (capability.reversible !== 'none') {
        this.openHandles.push(handleName);
      }
    }

    const applied = await this.applyMode(
      capability,
      response,
      this.scoped({ input, result: response.body }),
      step,
    );
    if (!applied.ok) {
      return this.finishStep(step, index, started, 'failed', {
        error: unexpectedSuccess
          ? {
              code: 'EXPECTED_REJECTION_NOT_MET',
              message: acceptedRejectionMessage(unexpectedSuccess.status),
            }
          : {
              code: 'APPLY_FAILED',
              message: applied.message ?? `生效确认失败（${capability.apply.mode}）`,
              hint: '按生效模型轮询到终态；失败或超时立即停止，已打开的句柄会在结束时清理。',
            },
        ...(unexpectedSuccess
          ? { assertions: [acceptedRejectionAssertion(unexpectedSuccess.status)] }
          : {}),
        readback: {
          request: { method: request.method, url: redactUrl(request.url), status: response.status },
          apply: applied.values,
          ...(rejectionSummary ? { expect_rejection: rejectionSummary } : {}),
        },
      });
    }
    const resultScope = this.scoped({ input, result: response.body, before });
    const readback = capability.readback;
    if (!readback) {
      return this.finishStep(step, index, started, 'blocked', {
        error: { code: 'no_readback', message: '写能力缺少 readback，无法确认生效' },
      });
    }
    const readbackOutcome = await evaluateCheck(
      readback,
      this.options.driver,
      resultScope,
      undefined,
      `${capability.id}:readback`,
      capability.before,
    );
    const postOutcomes: CheckOutcome[] = [];
    for (const [postIndex, postcondition] of capability.postconditions.entries()) {
      postOutcomes.push(
        await evaluateCheck(
          postcondition,
          this.options.driver,
          resultScope,
          undefined,
          `${capability.id}:postcondition-${postIndex}`,
          capability.before,
        ),
      );
    }
    const assertions = [
      assertionFrom('写后回读', readbackOutcome),
      ...postOutcomes.map((outcome, postIndex) => assertionFrom(`后置条件 ${postIndex + 1}`, outcome)),
    ];
    const passed =
      readbackOutcome.passed && postOutcomes.every((outcome) => outcome.passed) && applied.ok;
    const recordedReadback = recordableValues(readbackOutcome);
    const readbackValues: Record<string, unknown> = {
      request: { method: request.method, url: redactUrl(request.url), status: response.status },
      readback: recordedReadback,
      apply: applied.values,
    };
    if (capability.before) {
      readbackValues.before = recordableScalar(before?.value, before?.sensitive);
      readbackValues.after = recordableScalar(readbackOutcome.values.value, readbackOutcome.sensitive);
    }
    if (handleName) {
      readbackValues.handle = handleName;
    }
    if (expectedRejection) {
      readbackValues.expect_rejection = {
        status: response.status,
        expected_status: [...expectedRejection.status],
        ...(expectedRejection.body_contains !== undefined
          ? { body_contains: expectedRejection.body_contains }
          : {}),
        matched: false,
      };
    }
    this.options.audit.record({
      kind: 'apply',
      action: 'write.readback',
      effect: 'metadata',
      decision: passed ? 'allow' : 'deny',
      category: passed ? undefined : 'internal_error',
      op: capability.operation,
      step_id: step.id,
      auth_ref: grant.authRef,
      destructive: grant.destructive,
      readback: { passed, values: recordedReadback },
    });
    this.actions.push({
      step_id: step.id,
      capability: capability.id,
      operation: capability.operation,
      scope: capability.scope,
      effect: capability.effect,
      method: request.method,
      url: redactUrl(request.url),
      status: response.status,
      idempotency_key: idempotencyKey,
      auth_ref: grant.authRef,
      apply_mode: capability.apply.mode,
      destructive: grant.destructive,
      at: nowIso(),
      readback: { passed, values: recordedReadback },
      cleanup_context: {
        capability: capability.id,
        ...(handleName ? { handle: handleName } : {}),
        kind: capability.reversible === 'restore' ? 'restore' : 'cleanup',
        input: redactDeep(input),
        result: redactDeep(response.body),
        run: {
          id: this.options.runId,
          short: this.options.runId.replace(/^apply-/, '').slice(0, 18),
        },
        ...(before
          ? {
              before: {
                value: recordableScalar(before.value, before.sensitive),
                body: redactDeep(before.body),
                ...(before.sensitive ? { sensitive: true } : {}),
              },
            }
          : {}),
      },
    });
    const evidence: EvidenceRef[] = [];
    if (capability.evidence?.screenshot) {
      const shot = await this.options.driver.screenshot(`${step.id}-after`).catch(() => undefined);
      if (shot) {
        evidence.push(shot);
      }
    }
    if (!passed) {
      return this.finishStep(step, index, started, 'failed', {
        error: unexpectedSuccess
          ? {
              code: 'EXPECTED_REJECTION_NOT_MET',
              message: acceptedRejectionMessage(unexpectedSuccess.status),
            }
          : {
              code: 'READBACK_MISMATCH',
              message:
                readbackOutcome.message ??
                postOutcomes.find((outcome) => !outcome.passed)?.message ??
                applied.message ??
                '写后回读不一致',
              hint: '写入是否生效只以回读为准，不以页面提示或接口返回文案为准。',
            },
        readback: readbackValues,
        assertions: unexpectedSuccess
          ? [...assertions, acceptedRejectionAssertion(unexpectedSuccess.status)]
          : assertions,
        evidence,
      });
    }
    if (unexpectedSuccess) {
      return this.finishStep(step, index, started, 'failed', {
        error: {
          code: 'EXPECTED_REJECTION_NOT_MET',
          message: acceptedRejectionMessage(unexpectedSuccess.status),
        },
        readback: readbackValues,
        assertions: [...assertions, acceptedRejectionAssertion(unexpectedSuccess.status)],
        evidence,
      });
    }
    return this.finishStep(step, index, started, 'passed', {
      readback: readbackValues,
      assertions,
      evidence,
    });
  }

  private async applyMode(
    capability: CapabilitySpec,
    response: WriteHttpResult,
    scope: TemplateScope,
    step: WritePlanStep,
  ): Promise<{ ok: boolean; values: Record<string, unknown>; message?: string }> {
    const mode = capability.apply.mode;
    if (mode === 'direct') {
      return { ok: true, values: { mode } };
    }
    if (mode === 'two_phase') {
      const confirm = capability.apply.confirm;
      if (!confirm) {
        return { ok: false, values: { mode }, message: 'two_phase 缺少 confirm 声明' };
      }
      const policy = this.options.project.data.write_policy;
      if (this.writes >= policy.max_writes_per_run) {
        throw blockedWithCode(
          'write_scope',
          `越界：two_phase 的确认请求会让本次运行写入次数超过上限 ${policy.max_writes_per_run}`,
          '减少计划中的写步骤，或由授权人显式提高 max_writes_per_run。',
        );
      }
      const confirmRequest = renderRequestSpec(confirm, scope);
      const confirmToken = this.options.driver.authorize(confirmRequest, {
        reason: `${capability.id}:apply.confirm`,
        op: capability.operation,
        stepId: step.id,
        authRef: this.grant?.authRef,
        scope: capability.scope,
      });
      const confirmResponse = await this.options.driver.request(confirmRequest, confirmToken);
      if (!isSuccessStatus(confirmResponse.status)) {
        return {
          ok: false,
          values: { mode, status: confirmResponse.status },
          message: `二次确认请求失败：HTTP ${confirmResponse.status}`,
        };
      }
      this.writes += 1;
      this.actions.push({
        step_id: step.id,
        capability: capability.id,
        operation: capability.operation,
        scope: capability.scope,
        effect: capability.effect,
        phase: 'confirm',
        method: confirmRequest.method,
        url: redactUrl(confirmRequest.url),
        status: confirmResponse.status,
        auth_ref: this.grant?.authRef ?? '',
        apply_mode: 'two_phase',
        destructive: this.grant?.destructive ?? false,
        at: nowIso(),
        readback: { passed: true, values: { confirm_status: confirmResponse.status } },
      });
      if (!capability.apply.status) {
        return { ok: true, values: { mode, confirm_status: confirmResponse.status } };
      }
      const polled = await this.pollApply(capability, scope);
      return { ...polled, values: { mode, confirm_status: confirmResponse.status, ...polled.values } };
    }
    if (mode === 'async_job') {
      return this.pollApply(capability, scope);
    }
    return {
      ok: false,
      values: { mode },
      message: `未支持的生效方式：${mode}`,
    };
  }

  private async pollApply(
    capability: CapabilitySpec,
    scope: TemplateScope,
  ): Promise<{ ok: boolean; values: Record<string, unknown>; message?: string }> {
    const statusSpec = capability.apply.status;
    if (!statusSpec || !statusSpec.request) {
      return { ok: false, values: { mode: capability.apply.mode }, message: '生效状态缺少 status 请求' };
    }
    const timeoutMs = statusSpec.timeout_ms ?? 30_000;
    const intervalMs = statusSpec.interval_ms ?? 500;
    const deadline = this.now().getTime() + timeoutMs;
    let lastState = '';
    let polls = 0;
    for (;;) {
      const response = await this.options.driver.request(
        renderRequestSpec(statusSpec.request, scope),
      );
      polls += 1;
      if (!isSuccessStatus(response.status)) {
        return {
          ok: false,
          values: { mode: capability.apply.mode, polls, status: response.status },
          message: `状态接口返回 HTTP ${response.status}`,
        };
      }
      const raw = getJsonPath(response.body, statusSpec.json_path ?? 'state');
      lastState = raw === undefined || raw === null ? '' : String(raw);
      if (statusSpec.success.includes(lastState)) {
        return { ok: true, values: { mode: capability.apply.mode, state: lastState, polls } };
      }
      if (statusSpec.terminal.includes(lastState)) {
        return {
          ok: false,
          values: { mode: capability.apply.mode, state: lastState, polls },
          message: `异步任务进入失败终态：${lastState}`,
        };
      }
      if (this.now().getTime() >= deadline) {
        return {
          ok: false,
          values: { mode: capability.apply.mode, state: lastState, polls },
          message: `等待生效超时（${timeoutMs}ms，最后状态：${lastState || '未知'}）`,
        };
      }
      await this.sleep(intervalMs);
    }
  }

  private async executeQueryStep(step: WritePlanStep, index: number): Promise<StepResult> {
    const started = Date.now();
    const capability = this.requireStepCapability(step);
    const baseScope = this.baseScope();
    const input = buildInputs(capability, step.input ?? {}, baseScope);
    const scope = this.scoped({ input });
    const request = renderRequestSpec(capability.request, scope);
    const response = await this.options.driver.request(request);
    const expectedStatus = step.expect?.status;
    const statusOk =
      expectedStatus !== undefined
        ? response.status === expectedStatus
        : isSuccessStatus(response.status);
    const assertions: AssertionResult[] = [];
    const values: Record<string, unknown> = {
      request: { method: request.method, url: redactUrl(request.url), status: response.status },
      body_preview: previewSafe(response.raw),
    };
    if (step.handle) {
      this.handles.set(step.handle, {
        name: step.handle,
        capability,
        input,
        result: response.body,
      });
    }
    if (!statusOk) {
      return this.finishStep(step, index, started, 'failed', {
        error: {
          code: 'READ_FAILED',
          message: `查询返回 HTTP ${response.status}：${previewSafe(response.raw)}`,
        },
        readback: values,
      });
    }
    if (step.expect) {
      const outcome = await evaluateCheck(
        step.expect,
        this.options.driver,
        scope,
        response,
        `${capability.id}:expect`,
      );
      assertions.push(assertionFrom('查询断言', outcome));
      values.expect = recordableValues(outcome);
      if (!outcome.passed) {
        return this.finishStep(step, index, started, 'failed', {
          error: { code: 'READBACK_MISMATCH', message: outcome.message ?? '查询断言失败' },
          readback: values,
          assertions,
        });
      }
    } else if (capability.readback) {
      const outcome = await evaluateCheck(
        capability.readback,
        this.options.driver,
        scope,
        response,
        `${capability.id}:readback`,
      );
      assertions.push(assertionFrom('查询回读', outcome));
      values.readback = recordableValues(outcome);
      if (!outcome.passed) {
        return this.finishStep(step, index, started, 'failed', {
          error: { code: 'READBACK_MISMATCH', message: outcome.message ?? '查询回读失败' },
          readback: values,
          assertions,
        });
      }
    }
    return this.finishStep(step, index, started, 'passed', { readback: values, assertions });
  }

  private async executeCleanupStep(step: WritePlanStep, index: number): Promise<StepResult> {
    const started = Date.now();
    const handleName = step.handle as string;
    const handle = this.handles.get(handleName);
    if (!handle) {
      return this.finishStep(step, index, started, 'failed', {
        error: { code: 'UNKNOWN_HANDLE', message: `未知句柄：${handleName}` },
      });
    }
    const record = await this.teardownHandle(handle, `explicit:${step.id}`);
    this.cleanupRecords.push(record);
    const values: Record<string, unknown> = {
      handle: handleName,
      kind: record.kind,
      method: record.method ?? null,
      url: record.url ?? null,
      status: record.status ?? null,
      ok: record.ok,
      ...(record.readback ? { readback: record.readback } : {}),
    };
    if (record.ok) {
      const openIndex = this.openHandles.indexOf(handleName);
      if (openIndex >= 0) {
        this.openHandles.splice(openIndex, 1);
      }
      return this.finishStep(step, index, started, 'passed', { readback: values });
    }
    return this.finishStep(step, index, started, 'blocked', {
      error: {
        code: 'cleanup',
        category: 'irreversible',
        reason_code: 'blocked_irreversible',
        message: record.message ?? `清理失败：${handleName}`,
        hint: '清理失败会保留句柄并列出残留；修复清理接口后重新运行，不要手工忽略。',
      },
      readback: { ...values, residue: record.residue ?? null },
    });
  }

  private async executeSetupStep(step: WritePlanStep, index: number): Promise<StepResult> {
    const started = Date.now();
    if (step.action === 'login') {
      const url = await this.options.driver.login();
      return this.finishStep(step, index, started, 'passed', { readback: { url } });
    }
    const target = step.url ?? step.path;
    if (!target) {
      return this.finishStep(step, index, started, 'failed', {
        error: { code: 'USAGE', message: 'goto 步骤缺少 url 或 path' },
      });
    }
    const rendered = renderTemplate(target, this.baseScope());
    const url = await this.options.driver.goto(String(rendered));
    return this.finishStep(step, index, started, 'passed', { readback: { url } });
  }

  private requireStepCapability(step: WritePlanStep): CapabilitySpec {
    if (!step.capability) {
      throw configError(`步骤 ${step.id} 缺少 capability`);
    }
    return requireCapability(this.options.capabilities, step.capability);
  }

  private finishStep(
    step: WritePlanStep,
    index: number,
    started: number,
    status: StepStatus,
    extra: {
      error?: { code: string; message: string; hint?: string; category?: BlockedCategory; reason_code?: string };
      readback?: Record<string, unknown>;
      assertions?: AssertionResult[];
      evidence?: EvidenceRef[];
    } = {},
  ): StepResult {
    return {
      index,
      id: step.id,
      action: step.action,
      status,
      started_at: new Date(started).toISOString(),
      duration_ms: Date.now() - started,
      target: step.capability ? `${step.capability}${step.handle ? ` → ${step.handle}` : ''}` : step.action,
      assertions: extra.assertions ?? [],
      readback: extra.readback,
      error: extra.error,
      evidence: extra.evidence ?? [],
    };
  }

  private async teardownHandle(handle: HandleState, reason: string): Promise<CleanupRecord> {
    const capability = handle.capability;
    const kind: 'cleanup' | 'restore' =
      capability.reversible === 'cleanup'
        ? 'cleanup'
        : capability.reversible === 'restore'
          ? 'restore'
          : 'cleanup';
    const spec = kind === 'cleanup' ? capability.cleanup : capability.restore;
    const at = nowIso();
    if (!spec?.request) {
      return {
        handle: handle.name,
        capability: capability.id,
        kind,
        ok: false,
        message: '能力未声明清理或恢复动作',
        residue: `${handle.name}: 无清理声明`,
        at,
      };
    }
    const scope = this.scoped({
      input: handle.input,
      result: handle.result,
      before: handle.before,
    });
    try {
      const request = renderRequestSpec(spec.request, scope);
      const token = this.options.driver.authorize(request, {
        reason: `${capability.id}:${kind}`,
        op: capability.operation,
        authRef: this.grant?.authRef,
        scope: capability.scope,
      });
      const response = await this.options.driver.request(request, token);
      if (!isSuccessStatus(response.status)) {
        return {
          handle: handle.name,
          capability: capability.id,
          kind,
          method: request.method,
          url: redactUrl(request.url),
          status: response.status,
          ok: false,
          message: `${kind === 'cleanup' ? '清理' : '恢复'}请求返回 HTTP ${response.status}：${previewSafe(response.raw)}`,
          residue: `${handle.name}: HTTP ${response.status} ${request.method} ${redactUrl(request.url)}`,
          at,
        };
      }
      let readbackInfo: { passed: boolean; values?: Record<string, unknown>; message?: string } | undefined;
      if (spec.readback) {
        const outcome = await evaluateCheck(
          spec.readback,
          this.options.driver,
          scope,
          undefined,
          `${capability.id}:${kind}.readback`,
        );
        readbackInfo = {
          passed: outcome.passed,
          values: recordableValues(outcome),
          ...(outcome.message ? { message: outcome.message } : {}),
        };
        if (!outcome.passed) {
          this.options.audit.record({
            kind: 'apply',
            action: `${kind}.${capability.operation}`,
            effect: 'write',
            decision: 'deny',
            category: 'internal_error',
            method: request.method,
            url: request.url,
            status: response.status,
            reason: `${reason}: ${outcome.message ?? '回读不一致'}`,
            op: capability.operation,
            auth_ref: this.grant?.authRef,
            scope: capability.scope,
            destructive: true,
            readback: readbackInfo,
          });
          return {
            handle: handle.name,
            capability: capability.id,
            kind,
            method: request.method,
            url: request.url,
            status: response.status,
            ok: false,
            message: outcome.message ?? `${kind} 回读不一致`,
            residue: `${handle.name}: ${kind} 已发出但回读未通过`,
            readback: readbackInfo,
            at,
          };
        }
      }
      this.options.audit.record({
        kind: 'apply',
        action: `${kind}.${capability.operation}`,
        effect: 'write',
        decision: 'allow',
        method: request.method,
        url: request.url,
        status: response.status,
        reason,
        op: capability.operation,
        auth_ref: this.grant?.authRef,
        scope: capability.scope,
        destructive: true,
        readback: readbackInfo,
      });
      return {
        handle: handle.name,
        capability: capability.id,
        kind,
        method: request.method,
        url: redactUrl(request.url),
        status: response.status,
        ok: true,
        ...(readbackInfo ? { readback: readbackInfo } : {}),
        at,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.options.audit.record({
        kind: 'apply',
        action: `${kind}.${capability.operation}`,
        effect: 'write',
        decision: 'deny',
        category: 'internal_error',
        reason: `${reason}: ${message}`,
        op: capability.operation,
        destructive: true,
      });
      return {
        handle: handle.name,
        capability: capability.id,
        kind,
        ok: false,
        message: `${kind} 失败：${message}`,
        residue: `${handle.name}: ${kind} 未完成`,
        at,
      };
    }
  }

  private cleanupPhaseHandles(): Set<string> {
    const covered = new Set<string>();
    for (const step of this.options.plan.cleanup_steps ?? []) {
      if (step.action === 'cleanup' && step.handle) {
        covered.add(step.handle);
      }
    }
    return covered;
  }

  private async teardownAll(): Promise<void> {
    const covered = this.cleanupPhaseHandles();
    const pending = [...this.openHandles].reverse().filter((name) => !covered.has(name));
    for (const name of pending) {
      const handle = this.handles.get(name);
      if (!handle) {
        continue;
      }
      const record = await this.teardownHandle(handle, 'teardown');
      this.cleanupRecords.push(record);
      if (record.ok) {
        const index = this.openHandles.indexOf(name);
        if (index >= 0) {
          this.openHandles.splice(index, 1);
        }
      }
    }
  }

  private notifyProgress(steps: StepResult[], status: RunResult['status']): void {
    const callback = this.options.onProgress;
    if (!callback) {
      return;
    }
    const { project, plan, environment, runId } = this.options;
    const version = versionMeta(project);
    const policy = project.data.write_policy;
    const pendingCleanup = this.openHandles.some(
      (name) => !this.cleanupRecords.some((record) => record.handle === name),
    );
    callback({
      run_id: runId,
      kind: 'apply',
      project: project.data.identity.name,
      started_at: this.options.startedAt ?? nowIso(),
      finished_at: nowIso(),
      status,
      state: { value: 'unknown', source: 'unknown' },
      environment: environmentMeta(project),
      version,
      tool_version: version.tool,
      summary: {
        total: steps.length,
        passed: steps.filter((step) => step.status === 'passed').length,
        failed: steps.filter((step) => step.status === 'failed').length,
        blocked: steps.filter((step) => step.status === 'blocked').length,
      },
      steps: [...steps],
      blockers: [],
      evidence_dir: '',
      audit_file: '',
      apply: {
        plan: { id: plan.id, title: plan.title, file: this.options.planFile },
        read_only: false,
      },
      write: {
        authorized: this.grant !== undefined,
        auth_ref: this.grant?.authRef ?? (policy.status === 'approved' ? policy.approval_ref ?? null : null),
        environment: environment.id,
        scope: plan.scope ?? this.actions[0]?.scope ?? null,
        max_writes_per_run: policy.max_writes_per_run,
        writes: this.writes,
        rollback_mode: policy.rollback,
        actions: [...this.actions],
        cleanup: {
          // 进度快照中文句柄仍在执行中：未清理动作按 pending 记录，由恢复/取消时从账本清理。
          ok: true,
          attempted: this.cleanupRecords.length,
          records: [...this.cleanupRecords],
          residue: [],
        },
        ...(plan.cleanup_steps !== undefined
          ? { post_cleanup_readback: [...this.postCleanupReadbacks] }
          : {}),
      },
    }, { pendingCleanup });
  }

  private residueRecords(): CleanupRecord[] {
    return this.openHandles.map((name) => {
      const records = this.cleanupRecords.filter((record) => record.handle === name);
      const last = records[records.length - 1];
      if (last) {
        return last;
      }
      return {
        handle: name,
        capability: this.handles.get(name)?.capability.id ?? '',
        kind: 'cleanup',
        ok: false,
        message: '未执行清理',
        residue: `${name}: 未执行清理`,
        at: nowIso(),
      };
    });
  }

  private declaredHandleNames(): Set<string> {
    const names = new Set<string>();
    for (const step of this.options.plan.steps) {
      if (step.handle) {
        names.add(step.handle);
      }
    }
    return names;
  }

  private cleanupQueryReferencesUnregisteredHandle(step: WritePlanStep): boolean {
    const declared = this.declaredHandleNames();
    for (const root of templateRoots(step.input)) {
      if (declared.has(root) && !this.handles.has(root)) {
        return true;
      }
    }
    return false;
  }

  private async executeStepSafe(step: WritePlanStep, index: number): Promise<StepResult> {
    try {
      if (step.action === 'query') {
        return await this.executeQueryStep(step, index);
      }
      if (step.action === 'cleanup') {
        return await this.executeCleanupStep(step, index);
      }
      if (step.action === 'goto' || step.action === 'login') {
        return await this.executeSetupStep(step, index);
      }
      return await this.executeWriteStep(step, index);
    } catch (error) {
      const failure = failureStatus(error);
      if (failure.status === 'blocked') {
        this.options.audit.record({
          kind: 'apply',
          action: step.capability ?? step.action,
          effect: 'write',
          decision: 'deny',
          category: auditCategory(failure.code, failure.message),
          reason: failure.message,
          step_id: step.id,
        });
      }
      return this.finishStep(step, index, Date.now(), failure.status, {
        error: {
          code: failure.code,
          message: failure.message,
          hint: failure.hint,
          ...(failure.category ? { category: failure.category } : {}),
          ...(failure.reason_code ? { reason_code: failure.reason_code } : {}),
        },
      });
    }
  }

  private preflight(): void {
    const { plan, capabilities, project } = this.options;
    assertPlanAuthorized(plan, project.data.write_policy, this.options.environment);
    const declaredHandles = new Set<string>();
    const handleCapabilities = new Map<string, string>();
    let writeSteps = 0;
    const allStepIds = new Set<string>();
    for (const step of plan.steps) {
      if (allStepIds.has(step.id)) {
        throw configError(`步骤 id 重复：${step.id}`);
      }
      allStepIds.add(step.id);
      if (step.handle && RESERVED_SCOPES.has(step.handle)) {
        throw configError(`句柄名不能使用保留字：${step.handle}`);
      }
      if (step.action === 'cleanup') {
        if (!step.handle || !declaredHandles.has(step.handle)) {
          throw configError(`清理步骤 ${step.id} 引用了未声明的句柄：${step.handle ?? '（空）'}`);
        }
        continue;
      }
      if (!step.capability) {
        continue;
      }
      const capability = requireCapability(capabilities, step.capability);
      if (isWriteAction(step.action)) {
        if (capability.effect === 'read') {
          throw configError(`写步骤 ${step.id} 引用了只读能力：${capability.id}`);
        }
        if (step.expect_rejection) {
          const expected = step.expect_rejection;
          if (
            !Array.isArray(expected.status) ||
            expected.status.length === 0 ||
            expected.status.some(
              (code) => typeof code !== 'number' || !Number.isInteger(code) || code < 400 || code > 499,
            )
          ) {
            throw configError(`写步骤 ${step.id} 的 expect_rejection.status 必须是非空数组且每项为 400–499 整数`);
          }
          if (
            expected.body_contains !== undefined &&
            (typeof expected.body_contains !== 'string' || expected.body_contains.length === 0)
          ) {
            throw configError(`写步骤 ${step.id} 的 expect_rejection.body_contains 必须是非空字符串`);
          }
        }
        const verdict = capabilityExecutability(capability, project.data.write_policy);
        if (!verdict.executable) {
          // 不可逆能力被策略拒绝时单独归类：它与普通能力缺配置的可追溯口径不同。
          if (verdict.irreversibleDenied) {
            throw new AitestError(
              'IRREVERSIBLE_DENIED',
              `不可逆操作被拒绝：能力 ${capability.id}：${verdict.problems.join('；')}`,
              {
                hint: '不可逆操作需要 write_policy.allow_irreversible: true，并在 allowed_ops 中逐项列名（* 不覆盖不可逆操作）。',
                details: { category: 'irreversible', reason_code: 'irreversible_action' },
              },
            );
          }
          throw blockedWithCode(
            'capability_invalid',
            `能力 ${capability.id} 不可执行：${verdict.problems.join('；')}`,
            '补齐 readback 与 cleanup/restore 声明，或按不可逆操作规则逐项授权后重试。',
          );
        }
        if (capability.reversible !== 'none' && !step.handle) {
          throw blockedWithCode(
            'handle_required',
            `写步骤 ${step.id} 的能力 ${capability.id} 声明可清理/恢复，但步骤未声明 handle`,
            '为写步骤补 handle，或在能力中声明 reversible: none（不可逆操作需单独授权）。',
          );
        }
        writeSteps += capability.apply.mode === 'two_phase' ? 2 : 1;
      }
      if (step.action === 'query' && capability.effect !== 'read') {
        throw configError(`查询步骤 ${step.id} 引用了非只读能力：${capability.id}`);
      }
      if (step.handle) {
        declaredHandles.add(step.handle);
        if (step.capability) {
          handleCapabilities.set(step.handle, step.capability);
        }
      }
    }
    for (const step of plan.cleanup_steps ?? []) {
      if (allStepIds.has(step.id)) {
        throw configError(`步骤 id 重复：${step.id}`);
      }
      allStepIds.add(step.id);
      if (step.expect_rejection) {
        throw configError(`清理步骤 ${step.id} 不能声明 expect_rejection`);
      }
      if (step.action === 'cleanup') {
        if (!step.handle || !declaredHandles.has(step.handle)) {
          throw configError(`清理步骤 ${step.id} 引用了未声明的句柄：${step.handle ?? '（空）'}`);
        }
        if (step.capability !== undefined) {
          const capability = requireCapability(capabilities, step.capability);
          const handleCapability = handleCapabilities.get(step.handle);
          if (handleCapability !== undefined && handleCapability !== capability.id) {
            throw configError(
              `清理步骤 ${step.id} 的 capability 与被清理句柄的能力不一致：${capability.id} ≠ ${handleCapability}`,
            );
          }
        }
        continue;
      }
      if (step.action !== 'query') {
        throw configError(`cleanup_steps 只允许 cleanup 或 query，实际：${step.action}`);
      }
      if (!step.capability) {
        throw configError(`清理回读步骤 ${step.id} 需要 capability`);
      }
      if (step.handle) {
        throw configError(`清理回读步骤 ${step.id} 不得声明 handle`);
      }
      const capability = requireCapability(capabilities, step.capability);
      if (capability.effect !== 'read') {
        throw configError(`清理回读步骤 ${step.id} 引用了非只读能力：${capability.id}`);
      }
      if (!step.expect && !capability.readback) {
        throw configError(`清理回读步骤 ${step.id} 缺少 expect 且能力未声明 readback`);
      }
    }
    const seenCleanupHandles = new Set<string>();
    for (const step of plan.cleanup_steps ?? []) {
      if (step.action === 'cleanup' && step.handle) {
        if (seenCleanupHandles.has(step.handle)) {
          throw configError(`清理阶段同一句柄不允许重复 cleanup：${step.handle}`);
        }
        seenCleanupHandles.add(step.handle);
      }
    }
    const policy = project.data.write_policy;
    if (policy.status === 'approved' && writeSteps > policy.max_writes_per_run) {
      throw blockedWithCode(
        'write_scope',
        `越界：计划包含 ${writeSteps} 个写步骤，超过 max_writes_per_run=${policy.max_writes_per_run}`,
        '拆分计划或由授权人显式提高上限。',
      );
    }
  }

  async run(): Promise<RunResult> {
    const { project, plan, driver, audit, runId, environment } = this.options;
    const startedAt = this.options.startedAt ?? nowIso();
    const steps: StepResult[] = [];
    const blockers: RunResult['blockers'] = [];
    let status: RunResult['status'] = 'passed';

    let preflightFailed = false;
    try {
      this.preflight();
    } catch (error) {
      const failure = failureStatus(error);
      preflightFailed = true;
      status = failure.status === 'blocked' ? 'blocked' : 'failed';
      blockers.push(
        normalizeBlocker({
          code: failure.code,
          message: failure.message,
          ...(failure.hint ? { hint: failure.hint } : {}),
          ...(failure.reason_code ? { reason_code: failure.reason_code } : {}),
          ...(failure.category ? { category: failure.category } : {}),
        }),
      );
      audit.record({
        kind: 'apply',
        action: 'preflight',
        effect: 'write',
        decision: 'deny',
        category: auditCategory(failure.code, failure.message),
        reason: failure.message,
      });
    }
    if (!preflightFailed) {
      let cancelled = false;
      const recordStep = (result: StepResult): void => {
        steps.push(result);
        if (result.status === 'blocked') {
          status = 'blocked';
          blockers.push(
            normalizeBlocker({
              step_id: result.id,
              code: result.error?.code ?? 'blocked',
              message: result.error?.message ?? '步骤被阻塞',
              ...(result.error?.hint ? { hint: result.error.hint } : {}),
              ...(result.error?.category ? { category: result.error.category } : {}),
              ...(result.error?.reason_code ? { reason_code: result.error.reason_code } : {}),
            }),
          );
        } else if (result.status === 'failed') {
          status = status === 'blocked' ? status : 'failed';
        }
      };
      try {
        for (let index = 0; index < plan.steps.length; index += 1) {
          if (this.options.shouldCancel?.()) {
            cancelled = true;
            break;
          }
          const step = plan.steps[index] as WritePlanStep;
          const result = await this.executeStepSafe(step, index + 1);
          recordStep(result);
          this.notifyProgress(steps, status);
          if (result.status !== 'passed') {
            const evidence = await driver
              .screenshot(`failure-${result.id}`)
              .catch(() => undefined);
            if (evidence) {
              result.evidence.push(evidence);
            }
            break;
          }
        }
        const cleanupSteps = plan.cleanup_steps ?? [];
        for (let cleanupIndex = 0; cleanupIndex < cleanupSteps.length; cleanupIndex += 1) {
          const step = cleanupSteps[cleanupIndex] as WritePlanStep;
          const stepIndex = plan.steps.length + cleanupIndex + 1;
          let result: StepResult;
          if (step.action === 'cleanup' && !this.handles.has(step.handle ?? '')) {
            result = this.finishStep(step, stepIndex, Date.now(), 'passed', {
              readback: {
                handle: step.handle ?? null,
                skipped: true,
                reason: 'handle_not_registered',
              },
            });
          } else if (step.action === 'query' && this.cleanupQueryReferencesUnregisteredHandle(step)) {
            result = this.finishStep(step, stepIndex, Date.now(), 'passed', {
              readback: { skipped: true, reason: 'handle_not_registered' },
            });
          } else {
            result = await this.executeStepSafe(step, stepIndex);
            if (
              step.action === 'query' &&
              (result.status === 'passed' || result.status === 'failed' || result.status === 'blocked')
            ) {
              this.postCleanupReadbacks.push({
                step_id: step.id,
                ...(step.capability ? { capability: step.capability } : {}),
                result: result.status,
                ...(result.readback ? { readback: result.readback } : {}),
                ...(result.assertions.length > 0 ? { assertions: result.assertions } : {}),
              });
            }
          }
          recordStep(result);
          this.notifyProgress(steps, status);
        }
        if (cancelled) {
          status = 'blocked';
          blockers.push(
            normalizeBlocker({
              code: 'blocked:tool',
              category: 'tool',
              message: '写阶段取消：主步骤中止，清理阶段已执行',
            }),
          );
        }
      } finally {
        await this.teardownAll();
        this.options.driver.revoke();
        this.notifyProgress(steps, status);
      }
    }

    const residue = this.residueRecords();
    if (residue.length > 0) {
      status = 'blocked';
      blockers.push(
        normalizeBlocker({
          code: 'cleanup',
          category: 'irreversible',
          reason_code: 'blocked_irreversible',
          message: `清理失败，仍有残留：${residue.map((record) => record.residue ?? record.handle).join('；')}`,
          hint: '按残留清单人工处理，并修复能力文件中的 cleanup/restore；本次运行不判定为通过。',
        }),
      );
    }

    const summary: RunResult['summary'] = {
      total: steps.length,
      passed: steps.filter((step) => step.status === 'passed').length,
      failed: steps.filter((step) => step.status === 'failed').length,
      blocked: steps.filter((step) => step.status === 'blocked').length,
      requests_read: audit.events.filter(
        (event) => event.effect === 'read' && event.decision === 'allow' && event.method,
      ).length,
      requests_blocked: audit.events.filter(
        (event) => event.effect === 'write' && event.decision === 'deny' && event.method,
      ).length,
    };
    const version = versionMeta(project);
    const environmentInfo = environmentMeta(project);
    const policy = project.data.write_policy;
    return {
      run_id: runId,
      kind: 'apply',
      project: project.data.identity.name,
      started_at: startedAt,
      finished_at: nowIso(),
      status,
      state: { value: 'unknown', source: 'unknown' },
      environment: environmentInfo,
      version,
      tool_version: version.tool,
      resource_hash: computeResourceHash({
        plan: plan.id,
        steps: steps.map((step) => ({
          id: step.id,
          action: step.action,
          target: step.target,
          readback: step.readback,
          status: step.status,
        })),
        cleanup: this.cleanupRecords,
      }),
      summary,
      apply: {
        plan: { id: plan.id, title: plan.title, file: this.options.planFile },
        read_only: false,
      },
      write: {
        authorized: this.grant !== undefined,
        auth_ref: this.grant?.authRef ?? (policy.status === 'approved' ? policy.approval_ref ?? null : null),
        environment: environment.id,
        scope: plan.scope ?? this.actions[0]?.scope ?? null,
        max_writes_per_run: policy.max_writes_per_run,
        writes: this.writes,
        rollback_mode: policy.rollback,
        actions: this.actions,
        cleanup: {
          ok: residue.length === 0,
          attempted: this.cleanupRecords.length,
          records: this.cleanupRecords,
          residue,
        },
        ...(plan.cleanup_steps !== undefined
          ? { post_cleanup_readback: [...this.postCleanupReadbacks] }
          : {}),
      },
      steps,
      blockers,
      evidence_dir: '',
      audit_file: '',
    };
  }
}

export async function runApplyPlan(options: ApplyRunOptions): Promise<RunResult> {
  return new ApplyRunner(options).run();
}