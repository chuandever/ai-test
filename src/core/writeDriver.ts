import { randomUUID } from 'node:crypto';

import { assertNavigationAllowed, performLogin, type BrowserSession } from './browser.js';
import { blockedError, failedError } from './errors.js';
import { isSameSite } from './policy.js';
import { allowedHosts } from './project.js';
import { READ_ONLY_METHODS } from './specParse.js';
import type { AuditLog } from './audit.js';
import type { PageQuery } from './caseRunner.js';
import type { EvidenceRef, HttpMethod, LoadedProject } from '../types.js';

export interface WriteRequest {
  method: HttpMethod;
  url: string;
  headers?: Record<string, string>;
  body?: unknown;
}

export interface WriteHttpResult {
  status: number;
  body: unknown;
  raw: string;
  contentType: string;
  url: string;
}

export interface WritePermitContext {
  reason: string;
  op?: string;
  stepId?: string;
  authRef?: string;
  scope?: string;
}

/**
 * 一次性写令牌：绑定 method + host + 规范化 pathname，用后即废。
 * 只有调用方（写计划执行器）在授权通过后签发，驱动自身不会凭空放行写请求。
 */
export interface WriteToken {
  id: string;
  method: HttpMethod;
  host: string;
  pathname: string;
  permit: WritePermitContext;
  consumed: boolean;
  release: () => void;
}

export interface WriteDriver {
  goto: (url: string) => Promise<string>;
  login: () => Promise<string>;
  /** 为一次写请求签发令牌并安装单次网络许可。 */
  authorize: (request: WriteRequest, permit: WritePermitContext) => WriteToken;
  /** 只读请求直接执行；写请求必须携带 authorize 签发的令牌。 */
  request: (request: WriteRequest, token?: WriteToken) => Promise<WriteHttpResult>;
  queryUi: (selector: string) => Promise<PageQuery>;
  screenshot: (name: string) => Promise<EvidenceRef | undefined>;
  currentUrl: () => string;
  /** 收回所有未使用的写许可（运行结束时调用）。 */
  revoke: () => void;
}

function parseBody(raw: string, contentType: string): unknown {
  if (contentType.includes('json') || /^\s*[[{]/.test(raw)) {
    try {
      return JSON.parse(raw) as unknown;
    } catch {
      return raw;
    }
  }
  return raw;
}

export class PlaywrightWriteDriver implements WriteDriver {
  private readonly session: BrowserSession;
  private readonly project: LoadedProject;
  private readonly baseUrl: string;
  private readonly audit: AuditLog;

  constructor(session: BrowserSession, project: LoadedProject, baseUrl: string, audit: AuditLog) {
    this.session = session;
    this.project = project;
    this.baseUrl = baseUrl;
    this.audit = audit;
  }

  private absolute(raw: string): string {
    let url: URL;
    try {
      url = new URL(raw, this.baseUrl);
    } catch (error) {
      throw failedError(`无法解析地址：${raw}`, (error as Error).message);
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw blockedError(`只支持 http/https 请求：${raw}`);
    }
    if (!isSameSite(url.toString(), allowedHosts(this.project))) {
      throw blockedError(
        `请求地址不在白名单内：${url.hostname}`,
        '把需要的域名加入 environments[].allowed_hosts；写能力不会绕过域名白名单。',
      );
    }
    return url.toString();
  }

  async goto(url: string): Promise<string> {
    const target = this.absolute(url);
    await this.session.page.goto(target, { waitUntil: 'domcontentloaded' });
    await this.session.page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => undefined);
    assertNavigationAllowed(this.session, this.project, this.session.page.url());
    this.audit.record({
      kind: 'apply',
      action: 'goto',
      effect: 'read',
      decision: 'allow',
      url: target,
    });
    return this.session.page.url();
  }

  async login(): Promise<string> {
    await performLogin(this.session, this.project, this.audit);
    return this.session.page.url();
  }

  authorize(request: WriteRequest, permit: WritePermitContext): WriteToken {
    const target = this.absolute(request.url);
    const parsed = new URL(target);
    if (READ_ONLY_METHODS.includes(request.method)) {
      return {
        id: randomUUID(),
        method: request.method,
        host: parsed.host,
        pathname: parsed.pathname,
        permit,
        consumed: false,
        release: () => undefined,
      };
    }
    const release = this.session.grantWrite({
      method: request.method,
      pathname: parsed.pathname,
      reason: permit.reason,
      op: permit.op,
      stepId: permit.stepId,
      authRef: permit.authRef,
      scope: permit.scope,
    });
    return {
      id: randomUUID(),
      method: request.method,
      host: parsed.host,
      pathname: parsed.pathname,
      permit,
      consumed: false,
      release,
    };
  }

  async request(request: WriteRequest, token?: WriteToken): Promise<WriteHttpResult> {
    const target = this.absolute(request.url);
    const parsed = new URL(target);
    const isRead = READ_ONLY_METHODS.includes(request.method);
    if (!isRead) {
      if (!token) {
        throw blockedError(
          `写请求缺少一次性授权令牌：${request.method} ${parsed.pathname}`,
          '写请求只能由写计划执行器在授权通过后签发令牌；驱动不会自行授权。',
        );
      }
      if (token.consumed) {
        throw blockedError(`写令牌已被使用：${token.id}`, '每个令牌只能用于一次请求，需重新授权。');
      }
      if (
        token.method !== request.method ||
        token.host !== parsed.host ||
        token.pathname !== parsed.pathname
      ) {
        throw blockedError(
          `写令牌与请求不匹配：令牌 ${token.method} ${token.host}${token.pathname}，请求 ${request.method} ${parsed.pathname}`,
          '令牌绑定 method + host + 规范化 pathname，任何一项变化都必须重新授权。',
        );
      }
      token.consumed = true;
    }
    const permit = token?.permit;
    const headers: Record<string, string> = { ...(request.headers ?? {}) };
    let body: string | undefined;
    if (request.body !== undefined) {
      if (!Object.keys(headers).some((key) => key.toLowerCase() === 'content-type')) {
        headers['Content-Type'] = 'application/json';
      }
      body = typeof request.body === 'string' ? request.body : JSON.stringify(request.body);
    }
    try {
      const result = await this.session.page.evaluate(
        /* v8 ignore start -- 回调在浏览器页面上下文执行，Node 端覆盖率无法采集 */
        async (input: {
          url: string;
          method: string;
          headers: Record<string, string>;
          body?: string;
        }) => {
          try {
            const response = await fetch(input.url, {
              method: input.method,
              headers: input.headers,
              body: input.body,
              credentials: 'include',
            });
            const text = await response.text();
            return {
              ok: true as const,
              status: response.status,
              text,
              contentType: response.headers.get('content-type') ?? '',
            };
          } catch (error) {
            return { ok: false as const, error: error instanceof Error ? error.message : String(error) };
          }
        },
        /* v8 ignore stop */
        { url: target, method: request.method, headers, body },
      );
      if (!result.ok) {
        throw blockedError(
          `请求被拦截或网络失败：${request.method} ${parsed.pathname}`,
          '写请求必须在授权范围内；未声明的写接口仍会被守卫中止。',
        );
      }
      this.audit.record({
        kind: 'apply',
        action: `http.${request.method.toLowerCase()}`,
        effect: isRead ? 'read' : 'write',
        decision: 'allow',
        method: request.method,
        url: target,
        status: result.status,
        reason: permit?.reason ?? '读取请求',
        op: permit?.op,
        step_id: permit?.stepId,
        auth_ref: permit?.authRef,
        scope: permit?.scope,
      });
      return {
        status: result.status,
        body: parseBody(result.text, result.contentType),
        raw: result.text,
        contentType: result.contentType,
        url: target,
      };
    } finally {
      token?.release();
    }
  }

  revoke(): void {
    this.session.revokeWrites();
  }

  async queryUi(selector: string): Promise<PageQuery> {
    const locator = this.session.page.locator(selector);
    const count = await locator.count();
    if (count === 0) {
      return { visible: false, text: '', count: 0 };
    }
    const first = locator.first();
    const visible = await first.isVisible().catch(() => false);
    const text = await first.innerText().catch(() => '');
    return { visible, text: text.trim(), count };
  }

  screenshot(name: string): Promise<EvidenceRef | undefined> {
    return this.session.screenshot(this.project, name);
  }

  currentUrl(): string {
    return this.session.page.url();
  }
}