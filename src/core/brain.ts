import fs from 'node:fs';

import { AitestError } from './errors.js';
import { validateJsonSchema, type SchemaValidationError } from './brainSchema.js';

export const BRAIN_TASKS = ['understand', 'plan', 'design', 'triage'] as const;
export type BrainTask = (typeof BRAIN_TASKS)[number];

export const DEFAULT_BRAIN_TIMEOUT_MS = 120_000;
export const DEFAULT_BRAIN_MAX_RETRIES = 2;
export const DEFAULT_BRAIN_RETRY_DELAY_MS = 500;
export const DEFAULT_BRAIN_MAX_TOKENS = 16_384;
export const DEFAULT_ANTHROPIC_VERSION = '2023-06-01';

/** 最小大脑请求：任务类型 + 本次输出 Schema + 本次上下文材料。 */
export interface BrainRequest<TContext = unknown> {
  task: BrainTask;
  schema: Record<string, unknown>;
  context: TContext;
}

export interface BrainUsage {
  input_tokens: number;
  output_tokens: number;
}

/** 通过 schema 校验后的大脑结果；`output` 是已解析的 JSON 值。 */
export interface BrainResponse<T = unknown> {
  task: BrainTask;
  output: T;
  rawText: string;
  model: string;
  attempts: number;
  durationMs: number;
  usage?: BrainUsage;
}

export type BrainFailureCode =
  | 'INVALID_REQUEST'
  | 'CONFIG'
  | 'TIMEOUT'
  | 'NETWORK'
  | 'HTTP'
  | 'EMPTY_RESPONSE'
  | 'TRUNCATED'
  | 'INVALID_JSON'
  | 'SCHEMA_INVALID';

/** 从 Multica agent 档案导出的模型与提示词配置。 */
export interface BrainAgentProfile {
  agentId?: string;
  name?: string;
  model: string;
  instructions: string;
}

export interface BrainClient {
  call<T = unknown>(request: BrainRequest): Promise<BrainResponse<T>>;
}

export interface HttpBrainClientOptions {
  /** Anthropic 兼容端点根路径；适配器在其后追加 `/v1/messages`。 */
  endpoint: string;
  /** 凭据只放在请求头，不进入日志、错误信息或响应对象。 */
  apiKey: string;
  model: string;
  /** 纯净 agent 的指令原文，作为 system 提示词；不得包含项目或团队信息。 */
  instructions: string;
  timeoutMs?: number;
  maxRetries?: number;
  retryDelayMs?: number;
  maxTokens?: number;
  anthropicVersion?: string;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function brainFailure(
  code: BrainFailureCode,
  message: string,
  options: {
    hint?: string;
    retryable?: boolean;
    attempts?: number;
    status?: number;
    schemaErrors?: SchemaValidationError[];
  } = {},
): AitestError {
  const details: Record<string, unknown> = {
    category: 'brain',
    brain_code: code,
    retryable: options.retryable ?? false,
    attempts: options.attempts ?? 0,
  };
  if (options.status !== undefined) {
    details.status = options.status;
  }
  if (options.schemaErrors) {
    details.schema_errors = options.schemaErrors;
  }
  const errorCode = code === 'INVALID_REQUEST' ? 'USAGE' : code === 'CONFIG' ? 'CONFIG' : 'FAILED';
  return new AitestError(errorCode, message, { hint: options.hint, details });
}

export function assertBrainRequest(request: unknown): asserts request is BrainRequest {
  if (!isRecord(request)) {
    throw brainFailure('INVALID_REQUEST', 'BrainRequest 必须是 JSON 对象', {
      hint: '提供 { task, schema, context } 三项内容。',
    });
  }
  if (
    typeof request.task !== 'string' ||
    !(BRAIN_TASKS as readonly string[]).includes(request.task)
  ) {
    throw brainFailure('INVALID_REQUEST', `不支持的 Brain 任务：${String(request.task)}`, {
      hint: 'task 必须是 understand、plan、design 或 triage。',
    });
  }
  if (!isRecord(request.schema) || Object.keys(request.schema).length === 0) {
    throw brainFailure('INVALID_REQUEST', 'BrainRequest.schema 必须是非空 JSON Schema 对象', {
      hint: 'schema 用于约束本次输出，必须是 JSON Schema 对象。',
    });
  }
  if (!('context' in request) || request.context === undefined) {
    throw brainFailure('INVALID_REQUEST', 'BrainRequest.context 不能为空', {
      hint: 'context 只放本次任务的输入材料；没有上下文时也需给出空对象或空数组。',
    });
  }
}

export function parseAgentProfile(raw: unknown): BrainAgentProfile {
  if (!isRecord(raw)) {
    throw brainFailure('CONFIG', 'agent 档案必须是 JSON 对象', {
      hint: '使用 multica agent get <agent-id> --output json 导出后解析。',
    });
  }
  if (typeof raw.model !== 'string' || raw.model.trim() === '') {
    throw brainFailure('CONFIG', 'agent 档案缺少有效的 model', {
      hint: '确认导出的 agent 记录包含非空 model 字段。',
    });
  }
  if (typeof raw.instructions !== 'string' || raw.instructions.trim() === '') {
    throw brainFailure('CONFIG', 'agent 档案缺少有效的 instructions', {
      hint: '确认导出的 agent 记录包含非空 instructions 字段。',
    });
  }
  const profile: BrainAgentProfile = {
    model: raw.model.trim(),
    instructions: raw.instructions,
  };
  const agentId = typeof raw.agent_id === 'string' ? raw.agent_id : raw.id;
  if (typeof agentId === 'string' && agentId.trim() !== '') {
    profile.agentId = agentId.trim();
  }
  if (typeof raw.name === 'string' && raw.name.trim() !== '') {
    profile.name = raw.name.trim();
  }
  return profile;
}

export function loadAgentProfile(filePath: string): BrainAgentProfile {
  let text: string;
  try {
    text = fs.readFileSync(filePath, 'utf8');
  } catch (error) {
    throw brainFailure('CONFIG', `无法读取 agent 档案：${filePath}`, {
      hint: `确认文件存在且可读：${describeError(error)}`,
    });
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw brainFailure('CONFIG', `agent 档案不是合法 JSON：${filePath}`, {
      hint: describeError(error),
    });
  }
  return parseAgentProfile(parsed);
}

function requireNonEmpty(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw brainFailure('CONFIG', `HttpBrainClient 的 ${label} 不能为空`, {
      hint: '检查 endpoint、apiKey、model、instructions 等配置来源。',
    });
  }
  return value;
}

function requirePositiveInt(value: number | undefined, fallback: number, label: string): number {
  const resolved = value ?? fallback;
  if (!Number.isInteger(resolved) || resolved <= 0) {
    throw brainFailure('CONFIG', `HttpBrainClient 的 ${label} 必须是正整数`, {
      hint: `不传时默认为 ${fallback}。`,
    });
  }
  return resolved;
}

function requireNonNegativeInt(
  value: number | undefined,
  fallback: number,
  label: string,
): number {
  const resolved = value ?? fallback;
  if (!Number.isInteger(resolved) || resolved < 0) {
    throw brainFailure('CONFIG', `HttpBrainClient 的 ${label} 必须是非负整数`, {
      hint: `不传时默认为 ${fallback}。`,
    });
  }
  return resolved;
}

function normalizeEndpoint(endpoint: string): string {
  const trimmed = endpoint.trim();
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw brainFailure('CONFIG', '大脑 endpoint 不是合法 URL', {
      hint: 'endpoint 必须是 http:// 或 https:// 地址。',
    });
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw brainFailure('CONFIG', `大脑 endpoint 协议不受支持：${url.protocol}`, {
      hint: 'endpoint 必须是 http:// 或 https:// 地址。',
    });
  }
  return trimmed.replace(/\/+$/, '');
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
}

function describeError(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError');
}

function createAbortError(): Error {
  const error = new Error('The operation was aborted.');
  error.name = 'AbortError';
  return error;
}

/** 即使底层请求实现忽略 AbortSignal，也要让超时/异常在外部可观测。 */
function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    return Promise.reject(createAbortError());
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      reject(createAbortError());
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

function collectText(content: unknown[]): string {
  let text = '';
  for (const block of content) {
    if (isRecord(block) && block.type === 'text' && typeof block.text === 'string') {
      text += block.text;
    }
  }
  return text;
}

/** 模型偶尔用 Markdown 代码围栏包住 JSON；只剥掉最外层围栏，不做模糊抽取。 */
function stripCodeFence(text: string): string {
  const trimmed = text.trim();
  if (!trimmed.startsWith('```') || !trimmed.endsWith('```')) {
    return trimmed;
  }
  const firstNewline = trimmed.indexOf('\n');
  if (firstNewline === -1) {
    return trimmed;
  }
  return trimmed.slice(firstNewline + 1, trimmed.length - 3);
}

function clip(text: string): string {
  const singleLine = text.replace(/\s+/g, ' ').trim();
  return singleLine.length > 200 ? `${singleLine.slice(0, 200)}…` : singleLine;
}

function extractHttpError(bodyText: string): string {
  const trimmed = bodyText.trim();
  if (trimmed === '') {
    return '';
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (isRecord(parsed)) {
      if (isRecord(parsed.error) && typeof parsed.error.message === 'string') {
        return clip(parsed.error.message);
      }
      if (typeof parsed.error === 'string') {
        return clip(parsed.error);
      }
      if (typeof parsed.message === 'string') {
        return clip(parsed.message);
      }
    }
  } catch {
    // 非 JSON 错误体按纯文本截断
  }
  return clip(trimmed);
}

function parseUsage(envelope: Record<string, unknown>): BrainUsage | undefined {
  const raw = envelope.usage;
  if (!isRecord(raw)) {
    return undefined;
  }
  if (typeof raw.input_tokens !== 'number' || typeof raw.output_tokens !== 'number') {
    return undefined;
  }
  return { input_tokens: raw.input_tokens, output_tokens: raw.output_tokens };
}

type AttemptFailureCode =
  | 'TIMEOUT'
  | 'NETWORK'
  | 'HTTP'
  | 'EMPTY_RESPONSE'
  | 'TRUNCATED'
  | 'INVALID_JSON'
  | 'SCHEMA_INVALID';

interface AttemptFailure {
  code: AttemptFailureCode;
  message: string;
  retryable: boolean;
  status?: number;
  schemaErrors?: SchemaValidationError[];
}

type AttemptOutcome =
  | { ok: true; value: unknown; rawText: string; model: string; usage?: BrainUsage }
  | { ok: false; failure: AttemptFailure };

function hintForFailure(failure: AttemptFailure): string {
  switch (failure.code) {
    case 'TIMEOUT':
      return '确认模型端点可达且未限流，必要时增大 timeoutMs；超时不会回退到 Mock。';
    case 'NETWORK':
      return '检查模型端点地址与网络连通性；请求异常不会回退到 Mock。';
    case 'HTTP':
      if (failure.status === 401 || failure.status === 403) {
        return '检查凭据是否有效；适配器不会记录或回显凭据。';
      }
      return '接口返回非成功状态；已按配置重试，可检查限流、服务端状态或增大 maxRetries。';
    case 'EMPTY_RESPONSE':
      return '模型未返回文本内容；已按配置重试，请检查模型端点。';
    case 'TRUNCATED':
      return '模型输出因 max_tokens 上限被截断；增大 maxTokens 后重试，不会使用残缺输出。';
    case 'INVALID_JSON':
      return '模型输出不是合法 JSON；已按配置重试，未通过时不会返回伪造结果。';
    case 'SCHEMA_INVALID':
      return '模型输出未通过 JSON Schema 校验；已按配置重试，未通过时不会返回伪造结果。';
  }
}

export class HttpBrainClient implements BrainClient {
  private readonly messagesUrl: string;
  private readonly apiKey: string;
  private readonly model: string;
  private readonly instructions: string;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly retryDelayMs: number;
  private readonly maxTokens: number;
  private readonly anthropicVersion: string;
  private readonly fetchImpl: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;

  constructor(options: HttpBrainClientOptions) {
    this.messagesUrl = `${normalizeEndpoint(options.endpoint)}/v1/messages`;
    this.apiKey = requireNonEmpty(options.apiKey, 'apiKey').trim();
    this.model = requireNonEmpty(options.model, 'model').trim();
    this.instructions = requireNonEmpty(options.instructions, 'instructions');
    this.timeoutMs = requirePositiveInt(
      options.timeoutMs,
      DEFAULT_BRAIN_TIMEOUT_MS,
      'timeoutMs',
    );
    this.maxRetries = requireNonNegativeInt(
      options.maxRetries,
      DEFAULT_BRAIN_MAX_RETRIES,
      'maxRetries',
    );
    this.retryDelayMs = requireNonNegativeInt(
      options.retryDelayMs,
      DEFAULT_BRAIN_RETRY_DELAY_MS,
      'retryDelayMs',
    );
    this.maxTokens = requirePositiveInt(options.maxTokens, DEFAULT_BRAIN_MAX_TOKENS, 'maxTokens');
    this.anthropicVersion = requireNonEmpty(
      options.anthropicVersion ?? DEFAULT_ANTHROPIC_VERSION,
      'anthropicVersion',
    ).trim();
    const fetchImpl = options.fetchImpl ?? globalThis.fetch;
    if (typeof fetchImpl !== 'function') {
      throw brainFailure('CONFIG', '当前环境没有可用的 fetch 实现', {
        hint: '传入 fetchImpl，或使用自带 fetch 的 Node.js 22+ 运行环境。',
      });
    }
    this.fetchImpl = fetchImpl;
    this.sleep = options.sleep ?? defaultSleep;
    this.now = options.now ?? Date.now;
  }

  /**
   * 每次调用只构造一条包含本次 `{ task, schema, context }` 的用户消息，
   * 不保留上一轮消息或模型输出，确保上下文不会跨调用串入。
   */
  async call<T = unknown>(request: BrainRequest): Promise<BrainResponse<T>> {
    assertBrainRequest(request);
    const startedAt = this.now();
    const messageBody = JSON.stringify(
      { task: request.task, schema: request.schema, context: request.context },
      null,
      2,
    );
    let retriesUsed = 0;
    let outcome = await this.attempt(request, messageBody);
    while (!outcome.ok && outcome.failure.retryable && retriesUsed < this.maxRetries) {
      await this.sleep(this.retryDelayMs * 2 ** retriesUsed);
      retriesUsed += 1;
      outcome = await this.attempt(request, messageBody);
    }
    const attempts = retriesUsed + 1;
    if (outcome.ok) {
      return {
        task: request.task,
        output: outcome.value as T,
        rawText: outcome.rawText,
        model: outcome.model,
        attempts,
        durationMs: Math.max(0, this.now() - startedAt),
        ...(outcome.usage ? { usage: outcome.usage } : {}),
      };
    }
    const failure = outcome.failure;
    throw brainFailure(failure.code, failure.message, {
      hint: hintForFailure(failure),
      retryable: failure.retryable,
      attempts,
      status: failure.status,
      schemaErrors: failure.schemaErrors,
    });
  }

  private sanitize(text: string): string {
    return text.split(this.apiKey).join('<redacted>');
  }

  private fail(
    code: AttemptFailureCode,
    message: string,
    retryable: boolean,
    extra: { status?: number; schemaErrors?: SchemaValidationError[] } = {},
  ): AttemptOutcome {
    const failure: AttemptFailure = { code, message, retryable };
    if (extra.status !== undefined) {
      failure.status = extra.status;
    }
    if (extra.schemaErrors) {
      failure.schemaErrors = extra.schemaErrors;
    }
    return { ok: false, failure };
  }

  private async attempt(request: BrainRequest, messageBody: string): Promise<AttemptOutcome> {
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.timeoutMs);
    const timeoutOutcome = (): AttemptOutcome =>
      this.fail('TIMEOUT', `调用大脑超时（${this.timeoutMs}ms 未完成）`, true);
    try {
      let response: Response;
      try {
        response = await abortable(
          this.fetchImpl(this.messagesUrl, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              'x-api-key': this.apiKey,
              'anthropic-version': this.anthropicVersion,
            },
            body: JSON.stringify({
              model: this.model,
              max_tokens: this.maxTokens,
              system: this.instructions,
              messages: [{ role: 'user', content: messageBody }],
            }),
            signal: controller.signal,
          }),
          controller.signal,
        );
      } catch (error) {
        if (timedOut || controller.signal.aborted || isAbortError(error)) {
          return timeoutOutcome();
        }
        return this.fail('NETWORK', `调用大脑网络失败：${this.sanitize(describeError(error))}`, true);
      }
      if (timedOut) {
        return timeoutOutcome();
      }
      let bodyText: string;
      try {
        bodyText = await abortable(response.text(), controller.signal);
      } catch (error) {
        if (timedOut || controller.signal.aborted || isAbortError(error)) {
          return timeoutOutcome();
        }
        return this.fail('NETWORK', `读取大脑响应失败：${this.sanitize(describeError(error))}`, true);
      }
      if (!response.ok) {
        const detail = this.sanitize(extractHttpError(bodyText));
        const suffix = detail === '' ? '' : `：${detail}`;
        const retryable =
          response.status === 408 ||
          response.status === 409 ||
          response.status === 429 ||
          response.status >= 500;
        return this.fail('HTTP', `大脑接口返回 HTTP ${response.status}${suffix}`, retryable, {
          status: response.status,
        });
      }
      let envelope: unknown;
      try {
        envelope = JSON.parse(bodyText);
      } catch {
        return this.fail('HTTP', `大脑接口返回非 JSON 响应（HTTP ${response.status}）`, true, {
          status: response.status,
        });
      }
      if (!isRecord(envelope) || !Array.isArray(envelope.content)) {
        return this.fail('HTTP', '大脑接口响应缺少 content 数组', true, {
          status: response.status,
        });
      }
      if (envelope.stop_reason === 'max_tokens') {
        return this.fail(
          'TRUNCATED',
          `大脑输出达到 max_tokens 上限（${this.maxTokens}）被截断`,
          false,
          { status: response.status },
        );
      }
      const text = stripCodeFence(collectText(envelope.content)).trim();
      if (text === '') {
        return this.fail('EMPTY_RESPONSE', '大脑返回的文本内容为空', true, {
          status: response.status,
        });
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch (error) {
        return this.fail(
          'INVALID_JSON',
          `大脑输出不是合法 JSON：${this.sanitize(describeError(error))}`,
          true,
          { status: response.status },
        );
      }
      const schemaErrors = validateJsonSchema(request.schema, parsed);
      if (schemaErrors.length > 0) {
        return this.fail(
          'SCHEMA_INVALID',
          `大脑输出不符合 schema（${schemaErrors.length} 项）`,
          true,
          { status: response.status, schemaErrors },
        );
      }
      const responseModel =
        typeof envelope.model === 'string' && envelope.model.trim() !== ''
          ? envelope.model.trim()
          : this.model;
      const usage = parseUsage(envelope);
      return usage
        ? { ok: true, value: parsed, rawText: text, model: responseModel, usage }
        : { ok: true, value: parsed, rawText: text, model: responseModel };
    } finally {
      clearTimeout(timer);
    }
  }
}
