import { createHash } from 'node:crypto';
import path from 'node:path';
import type { Request, Response } from 'playwright';

import { getJsonPath } from './assertions.js';
import { appendJsonLine, ensureDir } from './fsx.js';
import { previewSafe, redactDeep, redactUrl } from './redact.js';
import type { AuditLog } from './audit.js';
import type {
  CaseCaptureSpec,
  CaptureInterfaceSpec,
  ExchangeEvidence,
  LoadedProject,
  TunnelSpec,
} from '../types.js';

export const DEFAULT_RESPONSE_TIMEOUT_MS = 5_000;

export interface NetworkWindow {
  sinceIndex?: number;
  consume?: boolean;
}

export interface NetworkMatcher {
  interfaceId?: string;
  url_contains?: string;
  url_equals?: string;
  url_regex?: string;
  method?: string;
  timeout_ms?: number;
}

interface PendingCapture {
  method: string;
  url: string;
  interfaces: string[];
  logical_path?: string;
  logical_method?: string;
  request_body?: unknown;
  request_body_sha256?: string;
}

export interface NetworkRecorderOptions {
  project: LoadedProject;
  capture: CaseCaptureSpec;
  /** 运行目录；提供时把完整捕获写入 network.jsonl。 */
  runDir?: string;
  audit?: AuditLog;
}

function pathnameOf(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
}

function patternMatches(pattern: string, value: string): boolean {
  const trimmed = pattern.trim();
  if (!trimmed) {
    return false;
  }
  if (trimmed.length > 2 && trimmed.startsWith('/') && trimmed.endsWith('/')) {
    try {
      return new RegExp(trimmed.slice(1, -1), 'i').test(value);
    } catch {
      return false;
    }
  }
  return value.includes(trimmed);
}

/** 隧道地址判定：项目声明的路径模式命中才解包，规则不内置具体业务路径。 */
export function isTunnelRequest(tunnel: TunnelSpec | undefined, url: string): boolean {
  if (!tunnel) {
    return false;
  }
  const pathname = pathnameOf(url);
  return patternMatches(tunnel.path_pattern, pathname) || patternMatches(tunnel.path_pattern, url);
}

export interface TunnelDecoded {
  logical_path: string;
  logical_method: string;
}

function normalizeLogicalPath(raw: string): string {
  if (/^https?:\/\//i.test(raw)) {
    try {
      const parsed = new URL(raw);
      return `${parsed.pathname}${parsed.search}`;
    } catch {
      return raw;
    }
  }
  return raw;
}

/** 从隧道请求体读取逻辑路径与方法；解析失败时返回 undefined，保留原隧道地址。 */
export function decodeTunnelRequest(
  tunnel: TunnelSpec | undefined,
  url: string,
  method: string,
  postData: string | undefined,
): TunnelDecoded | undefined {
  if (!tunnel || !postData || !isTunnelRequest(tunnel, url)) {
    return undefined;
  }
  let body: unknown;
  try {
    body = JSON.parse(postData) as unknown;
  } catch {
    return undefined;
  }
  const logicalPath = getJsonPath(body, tunnel.body_json_path);
  if (typeof logicalPath !== 'string' || logicalPath.trim().length === 0) {
    return undefined;
  }
  const rawMethod = tunnel.method_json_path
    ? getJsonPath(body, tunnel.method_json_path)
    : undefined;
  const logicalMethod =
    typeof rawMethod === 'string' && rawMethod.trim().length > 0
      ? rawMethod.trim().toUpperCase()
      : method.toUpperCase();
  return {
    logical_path: normalizeLogicalPath(logicalPath.trim()),
    logical_method: logicalMethod,
  };
}

function matchesInterface(
  spec: CaptureInterfaceSpec,
  url: string,
  method: string,
  logicalPath: string | undefined,
): boolean {
  if (spec.method && spec.method !== method.toUpperCase()) {
    return false;
  }
  const candidates = [url, pathnameOf(url), ...(logicalPath ? [logicalPath] : [])];
  if (spec.url_equals) {
    return candidates.some(
      (candidate) => candidate === spec.url_equals || pathnameOf(candidate) === spec.url_equals,
    );
  }
  if (spec.url_contains) {
    return candidates.some((candidate) => candidate.includes(spec.url_contains as string));
  }
  if (spec.url_regex) {
    let regex: RegExp;
    try {
      regex = new RegExp(spec.url_regex);
    } catch {
      return false;
    }
    return candidates.some((candidate) => regex.test(candidate));
  }
  return false;
}

function hashBuffer(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}

function parseJsonBody(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/**
 * 按用例声明捕获请求/响应：默认只抓声明接口的 JSON 响应，全量需显式 capture.response=all。
 * 写入证据前统一脱敏；超过上限只保留哈希与预览，不落整包。
 */
export class NetworkRecorder {
  private readonly project: LoadedProject;
  private readonly capture: CaseCaptureSpec;
  private readonly runDir?: string;
  private readonly audit?: AuditLog;
  private readonly records: ExchangeEvidence[] = [];
  private readonly consumed = new Set<string>();
  private readonly pending = new Map<Request, PendingCapture>();
  private nextId = 1;

  constructor(options: NetworkRecorderOptions) {
    this.project = options.project;
    this.capture = options.capture;
    this.runDir = options.runDir;
    this.audit = options.audit;
  }

  get captured(): number {
    return this.records.length;
  }

  get recordsSnapshot(): ExchangeEvidence[] {
    return [...this.records];
  }

  /** 当前响应数量；expect_response 用它限定“当前交互窗口之后”。 */
  mark(): number {
    return this.records.length;
  }

  /**
   * 统计指定窗口内命中的请求数；用于“交互后无新增请求”类断言。
   * 只有全量捕获才能证明“没有发生匹配请求”：声明式捕获会丢弃未声明接口，
   * 此时返回 undefined，由调用方按工具能力缺失收口，避免把未采样当成零请求。
   */
  count(matcher: NetworkMatcher, window: NetworkWindow = {}): number | undefined {
    if (this.capture.response !== 'all') {
      return undefined;
    }
    const since = Math.max(0, window.sinceIndex ?? 0);
    let total = 0;
    for (let index = since; index < this.records.length; index += 1) {
      const record = this.records[index];
      if (record && record.status !== undefined && this.matches(record, matcher)) {
        total += 1;
      }
    }
    return total;
  }

  private tunnel(): TunnelSpec | undefined {
    return this.project.data.network?.tunnel;
  }

  /** 判断一个请求是否属于捕获范围；返回 undefined 表示不记录。 */
  shouldCapture(
    method: string,
    url: string,
    postData: string | undefined,
  ): PendingCapture | undefined {
    if (this.capture.response === 'none') {
      return undefined;
    }
    const decoded = decodeTunnelRequest(this.tunnel(), url, method, postData);
    const logicalPath = decoded?.logical_path;
    const interfaces = this.capture.interfaces
      .filter((spec) => matchesInterface(spec, url, method, logicalPath))
      .map((spec) => spec.id);
    if (this.capture.response === 'declared' && interfaces.length === 0) {
      return undefined;
    }
    return {
      method: method.toUpperCase(),
      url,
      interfaces,
      ...(decoded
        ? { logical_path: decoded.logical_path, logical_method: decoded.logical_method }
        : {}),
      ...(postData !== undefined ? { request_body: this.safeRequestBody(postData) } : {}),
    };
  }

  private safeRequestBody(postData: string): unknown {
    const maxBytes = this.capture.max_body_bytes;
    if (Buffer.byteLength(postData, 'utf8') > maxBytes) {
      return { truncated: true, sha256: hashBuffer(Buffer.from(postData, 'utf8')) };
    }
    const parsed = parseJsonBody(postData);
    if (parsed !== undefined) {
      return redactDeep(parsed);
    }
    return redactDeep(previewSafe(postData, maxBytes));
  }

  registerRequest(request: Request): void {
    const meta = this.shouldCapture(
      request.method(),
      request.url(),
      request.postData() ?? undefined,
    );
    if (meta) {
      this.pending.set(request, meta);
      if (meta.logical_path && meta.request_body !== undefined) {
        meta.request_body_sha256 = hashBuffer(
          Buffer.from(JSON.stringify(meta.request_body), 'utf8'),
        );
      }
    }
  }

  private async readBody(
    response: Response,
  ): Promise<{
    body?: unknown;
    bodyText?: string;
    buffer?: Buffer;
    size?: number;
    truncated?: boolean;
    body_omitted?: 'non_json' | 'over_limit' | 'unavailable';
  }> {
    let buffer: Buffer;
    try {
      buffer = await response.body();
    } catch {
      return { body_omitted: 'unavailable' };
    }
    const size = buffer.length;
    if (size > this.capture.max_body_bytes) {
      return {
        buffer,
        size,
        truncated: true,
        body_omitted: 'over_limit',
        bodyText: buffer.subarray(0, 4096).toString('utf8'),
      };
    }
    const contentType = response.headers()['content-type'] ?? '';
    const text = buffer.toString('utf8');
    const looksJson = contentType.includes('json') || /^\s*[[{]/.test(text);
    if (!looksJson) {
      return { buffer, size, body_omitted: 'non_json' };
    }
    const parsed = parseJsonBody(text);
    if (parsed === undefined) {
      return { buffer, size, body_omitted: 'non_json' };
    }
    return { buffer, size, body: redactDeep(parsed), bodyText: text };
  }

  async recordResponse(response: Response): Promise<void> {
    const request = response.request();
    const meta =
      this.pending.get(request) ??
      this.shouldCapture(
        request.method(),
        request.url(),
        request.postData() ?? undefined,
      );
    if (!meta) {
      return;
    }
    const headers = response.headers();
    const read = await this.readBody(response);
    const exchange: ExchangeEvidence = {
      id: `net-${this.nextId}`,
      interfaces: meta.interfaces,
      method: meta.method,
      url: redactUrl(meta.url),
      ...(meta.logical_path ? { logical_path: meta.logical_path } : {}),
      ...(meta.logical_method ? { logical_method: meta.logical_method } : {}),
      status: response.status(),
      ...(headers['content-type'] ? { content_type: headers['content-type'] } : {}),
      ...(read.size !== undefined ? { size: read.size } : {}),
      ...(read.buffer ? { body_sha256: hashBuffer(read.buffer) } : {}),
      ...(read.body !== undefined
        ? { body: read.body, body_preview: previewSafe(read.body) }
        : read.bodyText !== undefined
          ? { body_preview: previewSafe(read.bodyText) }
          : {}),
      ...(read.truncated ? { truncated: true } : {}),
      ...(read.body_omitted ? { body_omitted: read.body_omitted } : {}),
      ...(meta.request_body !== undefined ? { request_body: meta.request_body } : {}),
      ...(meta.request_body_sha256 ? { request_body_sha256: meta.request_body_sha256 } : {}),
      at: new Date().toISOString(),
    };
    this.nextId += 1;
    this.records.push(exchange);
    if (this.runDir) {
      ensureDir(this.runDir);
      appendJsonLine(path.join(this.runDir, 'network.jsonl'), exchange);
    }
    if (meta.logical_path) {
      this.audit?.record({
        kind: 'case',
        action: 'network.capture',
        effect: 'read',
        decision: 'allow',
        method: exchange.method,
        url: exchange.url,
        detail: `logical=${meta.logical_path}${meta.logical_method ? ` method=${meta.logical_method}` : ''}`,
      });
    }
  }

  private matches(exchange: ExchangeEvidence, matcher: NetworkMatcher): boolean {
    if (matcher.interfaceId && !exchange.interfaces.includes(matcher.interfaceId)) {
      return false;
    }
    if (matcher.method && exchange.method !== matcher.method.toUpperCase()) {
      return false;
    }
    const candidates = [
      exchange.url,
      pathnameOf(exchange.url),
      ...(exchange.logical_path ? [exchange.logical_path] : []),
    ];
    if (matcher.url_equals) {
      const equal = candidates.some(
        (candidate) => candidate === matcher.url_equals || pathnameOf(candidate) === matcher.url_equals,
      );
      if (!equal) {
        return false;
      }
    }
    if (matcher.url_contains) {
      if (!candidates.some((candidate) => candidate.includes(matcher.url_contains as string))) {
        return false;
      }
    }
    if (matcher.url_regex) {
      let regex: RegExp;
      try {
        regex = new RegExp(matcher.url_regex);
      } catch {
        return false;
      }
      if (!candidates.some((candidate) => regex.test(candidate))) {
        return false;
      }
    }
    return true;
  }

  last(matcher: NetworkMatcher, window: NetworkWindow = {}): ExchangeEvidence | undefined {
    const since = Math.max(0, window.sinceIndex ?? 0);
    const matchAt = (index: number): ExchangeEvidence | undefined => {
      const record = this.records[index];
      if (!record || record.status === undefined) {
        return undefined;
      }
      if (window.consume && this.consumed.has(record.id)) {
        return undefined;
      }
      if (!this.matches(record, matcher)) {
        return undefined;
      }
      if (window.consume) {
        this.consumed.add(record.id);
      }
      return record;
    };
    if (window.consume) {
      for (let index = since; index < this.records.length; index += 1) {
        const found = matchAt(index);
        if (found) {
          return found;
        }
      }
      return undefined;
    }
    for (let index = this.records.length - 1; index >= since; index -= 1) {
      const found = matchAt(index);
      if (found) {
        return found;
      }
    }
    return undefined;
  }

  async waitFor(
    matcher: NetworkMatcher,
    window: NetworkWindow = {},
  ): Promise<ExchangeEvidence | undefined> {
    const timeout = matcher.timeout_ms ?? DEFAULT_RESPONSE_TIMEOUT_MS;
    const deadline = Date.now() + timeout;
    for (;;) {
      const found = this.last(matcher, window);
      if (found) {
        return found;
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        return undefined;
      }
      await new Promise((resolve) => setTimeout(resolve, Math.min(100, remaining)));
    }
  }
}