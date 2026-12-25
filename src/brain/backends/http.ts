import http from 'node:http';
import https from 'node:https';

import { previewSafe } from '../../core/redact.js';
import { CONTRACT_VERSION } from '../../contracts/constants.js';
import { V1Error } from '../../contracts/errors.js';
import type { ErrorCodeV1, ReasonCode } from '../../contracts/errorRegistry.js';
import { parseRetryAfter, BrainTransportError } from '../retry.js';
import {
  createEngine,
  type BrainEngineOptions,
  type BrainTransport,
} from '../adapter.js';
import type {
  BrainAdapter,
  BrainBackendInfo,
  BrainInvokeOptions,
  BrainRequest,
  BrainResponse,
} from '../../contracts/types.js';

export const HTTP_CONNECT_TIMEOUT_MS = 10_000;

export interface HttpBrainAdapterOptions extends BrainEngineOptions {
  baseUrl: string;
  token: string;
  tokenRef?: string;
  model?: string | null;
  promptVersion?: string;
  connectTimeoutMs?: number;
}

interface RawHttpResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}

function normaliseHeader(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) {
    return value[0];
  }
  return value;
}

function postJson(
  url: URL,
  payload: string,
  headers: Record<string, string>,
  options: { timeoutMs: number; connectTimeoutMs: number; signal: AbortSignal },
): Promise<RawHttpResponse> {
  return new Promise<RawHttpResponse>((resolve, reject) => {
    const lib = url.protocol === 'https:' ? https : http;
    let settled = false;
    let request: http.ClientRequest | undefined;
    const timers: { total?: NodeJS.Timeout; connect?: NodeJS.Timeout } = {};

    const cleanup = (): void => {
      if (timers.total) {
        clearTimeout(timers.total);
      }
      if (timers.connect) {
        clearTimeout(timers.connect);
      }
      options.signal.removeEventListener('abort', onAbort);
    };
    const fail = (error: Error): void => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      request?.destroy();
      reject(error);
    };
    const onAbort = (): void => {
      fail(
        new BrainTransportError('BRAIN_TIMEOUT', 'Brain HTTP 调用已取消', {
          reasonCode: 'request_timeout',
          retryable: false,
        }),
      );
    };
    if (options.signal.aborted) {
      onAbort();
      return;
    }
    options.signal.addEventListener('abort', onAbort, { once: true });
    timers.total = setTimeout(() => {
      fail(
        new BrainTransportError('BRAIN_TIMEOUT', `Brain HTTP 调用超时（${options.timeoutMs}ms）`, {
          reasonCode: 'request_timeout',
          retryable: true,
        }),
      );
    }, Math.max(1, options.timeoutMs));

    try {
      request = lib.request(
        url,
        {
          method: 'POST',
          headers: {
            ...headers,
            'content-length': Buffer.byteLength(payload, 'utf8'),
          },
        },
        (response) => {
          const chunks: Buffer[] = [];
          response.on('data', (chunk: Buffer) => {
            chunks.push(chunk);
          });
          response.on('end', () => {
            if (settled) {
              return;
            }
            settled = true;
            cleanup();
            resolve({
              status: response.statusCode ?? 0,
              headers: response.headers,
              body: Buffer.concat(chunks).toString('utf8'),
            });
          });
          response.on('error', (error: Error) => {
            fail(
              new BrainTransportError('BRAIN_UNAVAILABLE', `读取 Brain HTTP 响应失败：${error.message}`, {
                reasonCode: 'backend_unreachable',
                retryable: true,
              }),
            );
          });
        },
      );
    } catch (error) {
      fail(
        new BrainTransportError('BRAIN_UNAVAILABLE', `创建 Brain HTTP 请求失败：${(error as Error).message}`, {
          reasonCode: 'backend_unreachable',
          retryable: true,
        }),
      );
      return;
    }

    request.on('socket', (socket) => {
      if (!socket.connecting) {
        return;
      }
      timers.connect = setTimeout(() => {
        fail(
          new BrainTransportError(
            'BRAIN_TIMEOUT',
            `Brain HTTP 连接超时（${options.connectTimeoutMs}ms）`,
            { reasonCode: 'request_timeout', retryable: true },
          ),
        );
      }, Math.max(1, Math.min(options.connectTimeoutMs, options.timeoutMs)));
      const clearConnectTimer = (): void => {
        if (timers.connect) {
          clearTimeout(timers.connect);
          timers.connect = undefined;
        }
      };
      socket.once('connect', clearConnectTimer);
      socket.once('secureConnect', clearConnectTimer);
    });

    request.on('error', (error: Error) => {
      fail(
        new BrainTransportError('BRAIN_UNAVAILABLE', `Brain HTTP 请求失败：${error.message}`, {
          reasonCode: 'backend_unreachable',
          retryable: true,
        }),
      );
    });

    request.write(payload);
    request.end();
  });
}

function extractErrorMessage(body: string): string | null {
  if (body.trim() === '') {
    return null;
  }
  try {
    const parsed = JSON.parse(body) as unknown;
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      !Array.isArray(parsed) &&
      typeof (parsed as Record<string, unknown>).error === 'object' &&
      (parsed as Record<string, unknown>).error !== null
    ) {
      const error = (parsed as Record<string, unknown>).error as Record<string, unknown>;
      if (typeof error.message === 'string') {
        return previewSafe(error.message, 240);
      }
    }
  } catch {
    // 非 JSON 错误体不直接透传原文，避免把响应里的敏感信息写入错误消息。
  }
  return null;
}

interface HttpErrorMapping {
  code: ErrorCodeV1;
  reasonCode: ReasonCode;
  retryable: boolean;
}

function mapStatus(status: number): HttpErrorMapping {
  if (status === 400) {
    return { code: 'BRAIN_REQUEST_INVALID', reasonCode: 'invalid_request', retryable: false };
  }
  if (status === 401 || status === 403) {
    return { code: 'BRAIN_AUTH_FAILED', reasonCode: 'token_rejected', retryable: false };
  }
  if (status === 404) {
    return { code: 'BRAIN_UNAVAILABLE', reasonCode: 'backend_unreachable', retryable: false };
  }
  if (status === 408) {
    return { code: 'BRAIN_TIMEOUT', reasonCode: 'request_timeout', retryable: true };
  }
  if (status === 429) {
    return { code: 'BRAIN_RATE_LIMITED', reasonCode: 'too_many_requests', retryable: true };
  }
  if (status === 500 || status === 502 || status === 503 || status === 504) {
    return { code: 'BRAIN_UNAVAILABLE', reasonCode: 'backend_unreachable', retryable: true };
  }
  return { code: 'BRAIN_UNAVAILABLE', reasonCode: 'backend_unreachable', retryable: false };
}

function httpErrorFor(response: RawHttpResponse): BrainTransportError {
  const mapping = mapStatus(response.status);
  const detail = extractErrorMessage(response.body);
  const message = detail
    ? `Brain HTTP 请求失败：HTTP ${response.status}：${detail}`
    : `Brain HTTP 请求失败：HTTP ${response.status}`;
  return new BrainTransportError(mapping.code, message, {
    reasonCode: mapping.reasonCode,
    retryable: mapping.retryable,
    httpStatus: response.status,
    retryAfterMs: parseRetryAfter(normaliseHeader(response.headers['retry-after'])),
  });
}

export function buildInvokeUrl(baseUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    throw new V1Error('CONFIG', `brain.base_url 不是合法 URL：${baseUrl}`, {
      reasonCode: 'validation_failed',
    });
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new V1Error('CONFIG', `brain.base_url 只支持 http/https：${baseUrl}`, {
      reasonCode: 'validation_failed',
    });
  }
  const path = `${parsed.pathname.replace(/\/+$/, '')}/v1/brain/invoke`;
  return new URL(path, parsed.origin);
}

export class HttpBrainAdapter implements BrainAdapter {
  readonly backend = 'http' as const;
  private readonly info: BrainBackendInfo;
  private readonly engine;

  constructor(options: HttpBrainAdapterOptions) {
    if (typeof options.token !== 'string' || options.token.trim() === '') {
      throw new V1Error('CONFIG_MISSING_INPUT', 'HTTP Brain 后端缺少可解析的凭据', {
        reasonCode: 'credentials_missing',
      });
    }
    const url = buildInvokeUrl(options.baseUrl);
    const promptVersion = options.promptVersion ?? 'brain.v1';
    const model = options.model ?? null;
    const connectTimeoutMs = options.connectTimeoutMs ?? HTTP_CONNECT_TIMEOUT_MS;
    this.info = {
      backend: 'http',
      model,
      agent_id: null,
      prompt_version: promptVersion,
      contract_version: 'contract-v1',
    };
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      authorization: `Bearer ${options.token}`,
      'x-aitest-contract': CONTRACT_VERSION,
    };
    const transport: BrainTransport = async (request, context) => {
      const response = await postJson(url, JSON.stringify(request), headers, {
        timeoutMs: context.timeoutMs,
        connectTimeoutMs,
        signal: context.signal,
      });
      if (response.status >= 200 && response.status < 300) {
        return {
          rawText: response.body,
          httpStatus: response.status,
          retryAfterMs: parseRetryAfter(normaliseHeader(response.headers['retry-after'])),
        };
      }
      throw httpErrorFor(response);
    };
    this.engine = createEngine({
      ...options,
      backend: 'http',
      info: this.info,
      transport,
      promptVersion,
      model,
      agentId: null,
    });
  }

  describe(): BrainBackendInfo {
    return { ...this.info };
  }

  invoke(request: BrainRequest, options?: BrainInvokeOptions): Promise<BrainResponse> {
    return this.engine.invoke(request, options);
  }

  invokeSingleAttempt(request: BrainRequest, options?: BrainInvokeOptions): Promise<BrainResponse> {
    return this.engine.invokeOnce(request, options);
  }
}

export { postJson };
export type { RawHttpResponse };
