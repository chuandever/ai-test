import { AuditLog } from '../core/audit.js';
import {
  assertNavigationAllowed,
  isLoginLandingPage,
  loginStatePath,
  openSession,
  performLogin,
  type BrowserSession,
} from '../core/browser.js';
import { capabilityExecutability, loadCapabilities } from '../core/capability.js';
import { exists } from '../core/fsx.js';
import { acquireWriteLock, type ProjectLock } from '../core/lock.js';
import { requireEnvironment } from '../core/project.js';
import { redactUrl } from '../core/redact.js';
import { resolveSecretRef } from '../core/secrets.js';
import { templateValue, type TemplateScope } from '../core/template.js';
import { authorizeWrite } from '../core/writeAuth.js';
import { PlaywrightWriteDriver, type WriteDriver } from '../core/writeDriver.js';
import {
  evaluateCheck,
  isSuccessStatus,
  recordableValues,
  renderRequestSpec,
} from '../core/applyRunner.js';
import type { LedgerCleanupResult, CleanupLedgerEntry } from './cleanupLedger.js';
import type {
  CapabilityCleanupSpec,
  CapabilityLoadResult,
  CapabilitySpec,
  EnvironmentSpec,
  LoadedProject,
  WriteActionCleanupContext,
} from '../types.js';

export interface WriteCleanupDriverHandle {
  driver: WriteDriver;
  close?: () => Promise<void>;
}

export interface WriteCleanupOptions {
  project: LoadedProject;
  taskId?: string;
  env?: NodeJS.ProcessEnv;
  headed?: boolean;
  timeoutMs?: number;
  relogin?: boolean;
  now?: () => Date;
  capabilities?: CapabilityLoadResult;
  driver?: WriteDriver;
  environment?: EnvironmentSpec;
  audit?: AuditLog;
  createDriver?: (input: {
    project: LoadedProject;
    environment: EnvironmentSpec;
    audit: AuditLog;
    env: NodeJS.ProcessEnv;
    runId: string;
  }) => Promise<WriteCleanupDriverHandle> | WriteCleanupDriverHandle;
}

export interface WriteCleanupHandler {
  handler: (entry: CleanupLedgerEntry) => Promise<LedgerCleanupResult>;
  close: () => Promise<void>;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function prepareSession(
  session: BrowserSession,
  project: LoadedProject,
  audit: AuditLog,
  env: NodeJS.ProcessEnv,
  relogin: boolean,
  environmentOverride?: EnvironmentSpec,
): Promise<void> {
  const environment = environmentOverride ?? requireEnvironment(project);
  await session.page.goto(environment.base_url, { waitUntil: 'domcontentloaded' });
  assertNavigationAllowed(session, project, session.page.url());
  if (!project.data.auth.enabled) {
    return;
  }
  const statePath = loginStatePath(project);
  const hasState = Boolean(statePath && exists(statePath));
  if (relogin || !hasState || (await isLoginLandingPage(project, session.page))) {
    await performLogin(session, project, audit, env);
    await session.page.goto(environment.base_url, { waitUntil: 'domcontentloaded' });
    assertNavigationAllowed(session, project, session.page.url());
  }
}

async function openDefaultDriver(
  options: WriteCleanupOptions,
  environment: EnvironmentSpec,
  audit: AuditLog,
  runId: string,
  env: NodeJS.ProcessEnv,
): Promise<WriteCleanupDriverHandle> {
  const session = await openSession(options.project, {
    headed: options.headed === true,
    runId,
    audit,
    env,
    timeoutMs: options.timeoutMs ?? 30_000,
  });
  try {
    await prepareSession(session, options.project, audit, env, options.relogin === true);
    const driver = new PlaywrightWriteDriver(session, options.project, environment.base_url, audit);
    return {
      driver,
      close: async () => {
        driver.revoke();
        await session.close();
      },
    };
  } catch (error) {
    await session.close().catch(() => undefined);
    throw error;
  }
}

function resolveCapability(
  entry: CleanupLedgerEntry,
  loaded: CapabilityLoadResult,
): { capability?: CapabilitySpec; problem?: string } {
  const contextId = entry.cleanup_context?.capability;
  if (contextId) {
    const byContext = loaded.capabilities.get(contextId);
    if (byContext) {
      return { capability: byContext };
    }
  }
  const byId = loaded.capabilities.get(entry.operation);
  if (byId) {
    return { capability: byId };
  }
  const matches = [...loaded.capabilities.values()].filter(
    (item) =>
      item.operation === entry.operation &&
      (entry.scope === undefined || item.scope === entry.scope),
  );
  if (matches.length === 1) {
    return { capability: matches[0] };
  }
  if (matches.length > 1) {
    return { problem: `清理能力匹配不唯一：operation=${entry.operation}` };
  }
  return { problem: `未找到匹配的写能力：${contextId ?? entry.operation}` };
}

const TEMPLATE_EXPRESSION = /\$\{([A-Za-z0-9_.-]+)\}/g;
const ACCOUNT_TOKEN = /^u_[0-9a-f]{8}$/;

function collectTemplateExpressions(value: unknown, paths: Set<string>): void {
  if (typeof value === 'string') {
    for (const match of value.matchAll(TEMPLATE_EXPRESSION)) {
      if (match[1]) {
        paths.add(match[1]);
      }
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      collectTemplateExpressions(item, paths);
    }
    return;
  }
  if (value && typeof value === 'object') {
    for (const item of Object.values(value as Record<string, unknown>)) {
      collectTemplateExpressions(item, paths);
    }
  }
}

function containsRedactedValue(value: unknown): boolean {
  if (typeof value === 'string') {
    return value === '***' || ACCOUNT_TOKEN.test(value);
  }
  if (Array.isArray(value)) {
    return value.some((item) => containsRedactedValue(item));
  }
  if (value && typeof value === 'object') {
    return Object.values(value as Record<string, unknown>).some((item) =>
      containsRedactedValue(item),
    );
  }
  return false;
}

function isRedactedTemplateValue(
  path: string,
  value: unknown,
  context: WriteActionCleanupContext | undefined,
): boolean {
  if ((path === 'before' || path.startsWith('before.')) && context?.before?.sensitive === true) {
    return true;
  }
  return containsRedactedValue(value);
}

function redactedTemplatePaths(
  spec: CapabilityCleanupSpec,
  scope: TemplateScope,
  context: WriteActionCleanupContext | undefined,
): string[] {
  const paths = new Set<string>();
  collectTemplateExpressions(spec.request, paths);
  collectTemplateExpressions(spec.readback, paths);
  const redacted: string[] = [];
  for (const path of paths) {
    let value: unknown;
    try {
      value = templateValue(scope, path);
    } catch {
      continue;
    }
    if (isRedactedTemplateValue(path, value, context)) {
      redacted.push(path);
    }
  }
  return redacted.sort();
}

function cleanupScope(
  entry: CleanupLedgerEntry,
  environment: EnvironmentSpec,
  project: LoadedProject,
  env: NodeJS.ProcessEnv,
): TemplateScope {
  const context = entry.cleanup_context;
  const result = context?.result !== undefined ? context.result : entry.after;
  const before =
    context?.before !== undefined
      ? context.before
      : entry.before !== undefined && entry.before !== null
        ? { value: entry.before, body: null }
        : undefined;
  const input = context?.input ?? {};
  const record =
    result && typeof result === 'object' && !Array.isArray(result)
      ? (result as Record<string, unknown>)
      : {};
  const handleScope = { ...record, result, before, input };
  return {
    ...handleScope,
    ...(context?.handle ? { [context.handle]: handleScope } : {}),
    ...(context?.run ? { run: context.run } : {}),
    env: { id: environment.id, base_url: environment.base_url },
    project: { id: project.data.identity.id, name: project.data.identity.name },
    $secret: (ref: string) => resolveSecretRef(ref, { env, baseDir: project.dir }),
  };
}

/**
 * 根据清理账本条目重建写能力上下文并执行清理/恢复与回读。
 * 返回结构化结果供账本更新 attempted/ok/residue；失败或异常都如实返回原因，不吞错。
 */
export function createWriteCleanupHandler(options: WriteCleanupOptions): WriteCleanupHandler {
  const env = options.env ?? process.env;
  const runId = `task-cleanup:${options.taskId ?? 'task'}`;
  const audit = options.audit ?? new AuditLog(options.project, runId);
  let capabilities = options.capabilities;
  let handle: WriteCleanupDriverHandle | undefined;
  let opening: Promise<WriteCleanupDriverHandle> | undefined;

  const ensureHandle = async (): Promise<WriteCleanupDriverHandle> => {
    if (handle) {
      return handle;
    }
    if (!opening) {
      opening = (async () => {
        if (options.driver) {
          return { driver: options.driver };
        }
        const environment = options.environment ?? requireEnvironment(options.project);
        if (options.createDriver) {
          return await options.createDriver({
            project: options.project,
            environment,
            audit,
            env,
            runId,
          });
        }
        return await openDefaultDriver(options, environment, audit, runId, env);
      })();
    }
    try {
      handle = await opening;
      return handle;
    } catch (error) {
      opening = undefined;
      throw error;
    }
  };

  const handler = async (entry: CleanupLedgerEntry): Promise<LedgerCleanupResult> => {
    const loaded = capabilities ?? loadCapabilities(options.project);
    capabilities = loaded;
    const resolved = resolveCapability(entry, loaded);
    if (!resolved.capability) {
      const message = resolved.problem ?? `未找到匹配的写能力：${entry.operation}`;
      audit.record({
        kind: 'apply',
        action: `cleanup.${entry.operation}`,
        effect: 'write',
        decision: 'deny',
        category: 'internal_error',
        ...(entry.target ? { url: entry.target } : {}),
        reason: `清理账本 ${entry.ledger_id}：${message}`,
        op: entry.operation,
        destructive: true,
      });
      return { ok: false, message };
    }
    const capability = resolved.capability;
    const kind: 'cleanup' | 'restore' =
      entry.cleanup_context?.kind ??
      (capability.reversible === 'restore' ? 'restore' : 'cleanup');
    const spec = kind === 'restore' ? capability.restore : capability.cleanup;
    let authRef: string | undefined;
    let result: LedgerCleanupResult;
    if (!spec?.request) {
      result = {
        ok: false,
        kind,
        message: `能力 ${capability.id} 未声明${kind === 'restore' ? '恢复' : '清理'}动作`,
      };
    } else {
      let writeLock: ProjectLock | undefined;
      try {
        const policy = options.project.data.write_policy;
        const verdict = capabilityExecutability(capability, policy);
        if (!verdict.executable) {
          result = {
            ok: false,
            kind,
            message: `清理未授权：能力 ${capability.id} 不可执行：${verdict.problems.join('；')}`,
          };
        } else {
          const environment = options.environment ?? requireEnvironment(options.project);
          const scope = cleanupScope(entry, environment, options.project, env);
          if (kind === 'restore' && entry.cleanup_context?.before?.sensitive === true) {
            result = {
              ok: false,
              kind,
              message: `恢复拒绝自动执行：原值已脱敏，需要人工恢复`,
            };
          } else {
            const redacted = redactedTemplatePaths(spec, scope, entry.cleanup_context);
            if (redacted.length > 0) {
              result = {
                ok: false,
                kind,
                message: `${kind === 'restore' ? '恢复' : '清理'}拒绝自动执行：引用了已脱敏字段（${redacted.join('、')}），需要人工处理`,
              };
            } else {
              const grant = authorizeWrite({
                policy,
                environment,
                capabilityId: capability.id,
                operation: capability.operation,
                scope: capability.scope,
                effect: capability.effect,
                irreversible: capability.irreversible,
                writesSoFar: 0,
                now: (options.now ?? (() => new Date()))(),
              });
              authRef = grant.authRef;
              const request = renderRequestSpec(spec.request, scope);
              writeLock = acquireWriteLock(options.project, `${runId}:${entry.ledger_id}`);
              const target = await ensureHandle();
              const token = target.driver.authorize(request, {
                reason: `${capability.id}:${kind}`,
                op: capability.operation,
                authRef: grant.authRef,
                scope: capability.scope,
              });
              const response = await target.driver.request(request, token);
              const method = request.method;
              const url = redactUrl(request.url);
              if (!isSuccessStatus(response.status)) {
                result = {
                  ok: false,
                  kind,
                  method,
                  url,
                  status: response.status,
                  message: `${kind === 'restore' ? '恢复' : '清理'}请求返回 HTTP ${response.status}`,
                };
              } else if (spec.readback) {
                const outcome = await evaluateCheck(
                  spec.readback,
                  target.driver,
                  scope,
                  undefined,
                  `${capability.id}:${kind}.readback`,
                );
                const readback = { passed: outcome.passed, values: recordableValues(outcome) };
                result = outcome.passed
                  ? {
                      ok: true,
                      kind,
                      method,
                      url,
                      status: response.status,
                      readback,
                      message: `${kind === 'restore' ? '恢复' : '清理'}完成`,
                    }
                  : {
                      ok: false,
                      kind,
                      method,
                      url,
                      status: response.status,
                      readback,
                      message: outcome.message ?? `${kind} 回读不一致`,
                    };
              } else {
                result = {
                  ok: true,
                  kind,
                  method,
                  url,
                  status: response.status,
                  message: `${kind === 'restore' ? '恢复' : '清理'}完成`,
                };
              }
            }
          }
        }
      } catch (error) {
        result = {
          ok: false,
          kind,
          message: `${kind === 'restore' ? '恢复' : '清理'}失败：${errorMessage(error)}`,
        };
      } finally {
        writeLock?.release();
      }
    }
    audit.record({
      kind: 'apply',
      action: `${kind}.${capability.operation}`,
      effect: 'write',
      decision: result.ok ? 'allow' : 'deny',
      ...(result.ok ? {} : { category: 'internal_error' }),
      ...(result.method ? { method: result.method } : {}),
      ...(result.url ? { url: result.url } : {}),
      ...(result.status !== undefined ? { status: result.status } : {}),
      reason: `清理账本 ${entry.ledger_id}：${result.message ?? (result.ok ? '完成' : '失败')}`,
      op: capability.operation,
      ...(authRef ? { auth_ref: authRef } : {}),
      scope: capability.scope,
      destructive: true,
      ...(result.readback ? { readback: result.readback } : {}),
    });
    return result;
  };

  const close = async (): Promise<void> => {
    const current = handle ?? (opening ? await opening.catch(() => undefined) : undefined);
    handle = undefined;
    opening = undefined;
    if (!current?.close) {
      return;
    }
    try {
      await current.close();
    } catch {
      // 会话释放失败不应覆盖已落账的清理结果；残余资源交由进程回收。
    }
  };

  return { handler, close };
}
