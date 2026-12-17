import { AitestError } from './errors.js';
import type {
  CapabilityEffect,
  EnvironmentSpec,
  WritePlan,
  WritePolicySpec,
  WriteWindow,
} from '../types.js';

export type WriteDenyCode = 'no_write_auth' | 'write_scope';

export function writeBlockedError(code: WriteDenyCode, message: string, hint?: string): AitestError {
  return new AitestError('BLOCKED', message, {
    hint,
    details: { reason_code: code, area: 'write_authorization' },
  });
}

export function writeReasonCode(error: unknown): string | undefined {
  if (error instanceof AitestError && error.details) {
    const code = error.details.reason_code;
    return typeof code === 'string' ? code : undefined;
  }
  return undefined;
}

export function opMatches(operation: string, pattern: string): boolean {
  const trimmed = pattern.trim();
  if (!trimmed) {
    return false;
  }
  if (trimmed === '*' || trimmed === operation) {
    return true;
  }
  if (trimmed.length > 2 && trimmed.startsWith('/') && trimmed.endsWith('/')) {
    try {
      return new RegExp(trimmed.slice(1, -1), 'i').test(operation);
    } catch {
      return false;
    }
  }
  return false;
}

export function isOperationAllowed(operation: string, allowed: string[]): boolean {
  return allowed.some((pattern) => opMatches(operation, pattern));
}

export function isOperationForbidden(operation: string, forbidden: string[]): boolean {
  return forbidden.some((pattern) => opMatches(operation, pattern));
}

export interface WindowCheck {
  open: boolean;
  reason?: string;
}

export function checkWriteWindow(window: WriteWindow | undefined, now: Date): WindowCheck {
  if (!window || (!window.from && !window.to)) {
    return { open: true };
  }
  const from = window.from ? Date.parse(window.from) : undefined;
  const to = window.to ? Date.parse(window.to) : undefined;
  if (window.from && (from === undefined || Number.isNaN(from))) {
    return { open: false, reason: `时间窗起点无法解析：${window.from}` };
  }
  if (window.to && (to === undefined || Number.isNaN(to))) {
    return { open: false, reason: `时间窗终点无法解析：${window.to}` };
  }
  const current = now.getTime();
  if (from !== undefined && current < from) {
    return { open: false, reason: `当前时间早于授权时间窗（${window.from} 起）` };
  }
  if (to !== undefined && current > to) {
    return { open: false, reason: `当前时间晚于授权时间窗（${window.to} 止）` };
  }
  return { open: true };
}

export interface WriteAuthInput {
  policy: WritePolicySpec;
  environment: EnvironmentSpec;
  capabilityId: string;
  operation: string;
  scope: string;
  effect: CapabilityEffect;
  irreversible: boolean;
  approvalRef?: string;
  writesSoFar: number;
  now?: Date;
}

export interface WriteGrant {
  authRef: string;
  environment: string;
  operation: string;
  scope: string;
  maxWrites: number;
  destructive: boolean;
}

function environmentAllowed(environment: EnvironmentSpec, allowed: string[]): boolean {
  return allowed.some(
    (item) =>
      item === '*' ||
      item === environment.id ||
      item === environment.base_url ||
      item === new URL(environment.base_url).hostname,
  );
}

/**
 * 写授权闸门。所有写能力在发出任何请求前都必须经过这里；
 * 拒绝时抛出 BLOCKED，details.reason_code 区分“未授权”与“越界”。
 */
export function authorizeWrite(input: WriteAuthInput): WriteGrant {
  const { policy, environment, operation, scope } = input;
  if (policy.status !== 'approved') {
    throw writeBlockedError(
      'no_write_auth',
      `写操作未授权：write_policy.status=${policy.status}`,
      '由项目负责人在 project.yaml 中把 write_policy.status 设为 approved，并补齐 allowed_ops、allowed_scopes、approval_ref。',
    );
  }
  if (!policy.approval_ref || policy.approval_ref.trim().length === 0) {
    throw writeBlockedError(
      'no_write_auth',
      '写操作未授权：缺少 approval_ref',
      '在 write_policy.approval_ref 写入可追溯的授权引用（工单、审批记录或人工确认时间）。',
    );
  }
  if (input.approvalRef && input.approvalRef !== policy.approval_ref) {
    throw writeBlockedError(
      'no_write_auth',
      `写计划声明的授权引用与项目不一致：${input.approvalRef}`,
      `项目当前 approval_ref 为 ${policy.approval_ref}；两者必须完全相同。`,
    );
  }
  if (policy.rollback === 'none') {
    throw writeBlockedError(
      'no_write_auth',
      '项目未声明回滚方式（write_policy.rollback=none）',
      '把 rollback 设为 auto 或 manual；没有回滚路径的项目不允许写。',
    );
  }
  if (isOperationForbidden(operation, policy.forbidden_ops)) {
    throw writeBlockedError(
      'no_write_auth',
      `操作在禁止列表中：${operation}`,
      'write_policy.forbidden_ops 优先于 allowed_ops；如需放行必须先移除该项。',
    );
  }
  if (!isOperationAllowed(operation, policy.allowed_ops)) {
    throw writeBlockedError(
      'no_write_auth',
      `操作未授权：${operation}`,
      `把 ${operation} 加入 write_policy.allowed_ops（或用 * 授权全部非不可逆操作）。`,
    );
  }
  if (input.irreversible || input.effect === 'destructive') {
    const explicitlyAllowed = policy.allowed_ops.some((item) => item === operation);
    if (!policy.allow_irreversible || !explicitlyAllowed) {
      throw writeBlockedError(
        'no_write_auth',
        `不可逆操作默认拒绝：${operation}`,
        '不可逆操作需要 write_policy.allow_irreversible: true，且在 allowed_ops 中逐项列名（* 不覆盖不可逆操作）。',
      );
    }
  }
  if (policy.allowed_environments.length === 0 || !environmentAllowed(environment, policy.allowed_environments)) {
    throw writeBlockedError(
      'write_scope',
      `越界：环境 ${environment.id} 不在允许列表内`,
      `write_policy.allowed_environments 当前为 [${policy.allowed_environments.join(', ') || '空'}]。`,
    );
  }
  if (policy.allowed_scopes.length === 0 || !policy.allowed_scopes.some((item) => item === '*' || item === scope)) {
    throw writeBlockedError(
      'write_scope',
      `越界：作用域 ${scope} 不在允许列表内`,
      `write_policy.allowed_scopes 当前为 [${policy.allowed_scopes.join(', ') || '空'}]。`,
    );
  }
  const window = checkWriteWindow(policy.window, input.now ?? new Date());
  if (!window.open) {
    throw writeBlockedError('no_write_auth', `写操作不在授权时间窗内：${window.reason}`, '调整 write_policy.window 或等待授权时间窗。');
  }
  if (input.writesSoFar >= policy.max_writes_per_run) {
    throw writeBlockedError(
      'write_scope',
      `越界：本次运行写入次数已达上限 ${policy.max_writes_per_run}`,
      '减少计划中的写步骤，或由授权人显式提高 max_writes_per_run。',
    );
  }
  return {
    authRef: policy.approval_ref,
    environment: environment.id,
    operation,
    scope,
    maxWrites: policy.max_writes_per_run,
    destructive: input.irreversible || input.effect === 'destructive',
  };
}

export function assertPlanAuthorized(plan: WritePlan, policy: WritePolicySpec, environment: EnvironmentSpec): void {
  if (plan.environment && plan.environment !== environment.id) {
    throw writeBlockedError(
      'write_scope',
      `越界：写计划面向环境 ${plan.environment}，当前环境是 ${environment.id}`,
      '切换环境或修改计划中的 environment。',
    );
  }
  if (plan.scope && policy.allowed_scopes.length > 0) {
    const allowed = policy.allowed_scopes.some((item) => item === '*' || item === plan.scope);
    if (!allowed) {
      throw writeBlockedError(
        'write_scope',
        `越界：计划作用域 ${plan.scope} 不在允许列表内`,
        `write_policy.allowed_scopes 当前为 [${policy.allowed_scopes.join(', ')}]。`,
      );
    }
  }
}