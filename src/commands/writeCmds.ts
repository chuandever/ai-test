import os from 'node:os';
import type { Command } from 'commander';

import { AuditLog } from '../core/audit.js';
import { usageError } from '../core/errors.js';
import { timestampId } from '../core/fsx.js';
import { saveProject } from '../core/project.js';
import { checkWriteWindow } from '../core/writeAuth.js';
import type { WritePolicySpec, WritePolicyStatus, RollbackMode } from '../types.js';
import { emit, jsonMode, projectOf, type CliContext } from './context.js';
import { optionalEnum, optionalPositiveInt } from './options.js';

function collect(value: string, previous: string[]): string[] {
  return [...previous, value];
}

function describePolicy(policy: WritePolicySpec): string[] {
  const window = policy.window
    ? `${policy.window.from ?? '不限'} ~ ${policy.window.to ?? '不限'}`
    : '不限';
  return [
    `状态：${policy.status}`,
    `允许操作：${policy.allowed_ops.join(', ') || '（空）'}`,
    `允许环境：${policy.allowed_environments.join(', ') || '（空）'}`,
    `允许作用域：${policy.allowed_scopes.join(', ') || '（空）'}`,
    `禁止操作：${policy.forbidden_ops.join(', ') || '（空）'}`,
    `授权时间窗：${window}`,
    `授权引用：${policy.approval_ref ?? '（未填写）'}`,
    `回滚方式：${policy.rollback}`,
    `单次运行写入上限：${policy.max_writes_per_run}`,
    `允许不可逆操作：${policy.allow_irreversible ? '是' : '否'}`,
  ];
}

function recordPolicyAudit(
  project: { dir: string; data: { write_policy: WritePolicySpec } },
  action: 'write.policy.show' | 'write.policy.set',
  before: WritePolicySpec,
  after: WritePolicySpec | undefined,
  reason: string,
): void {
  const audit = new AuditLog(project as never, timestampId('policy'));
  audit.record({
    kind: 'policy',
    action,
    effect: 'metadata',
    decision: 'allow',
    actor: os.userInfo().username,
    auth_ref: after?.approval_ref ?? before.approval_ref,
    reason,
    detail: JSON.stringify({ before, after: after ?? null }),
  });
}

function validateApproved(policy: WritePolicySpec): void {
  if (policy.status !== 'approved') {
    return;
  }
  if (!policy.approval_ref || policy.approval_ref.trim().length === 0) {
    throw usageError('授权为 approved 时必须提供 --approval-ref', '写授权必须有可追溯的审批引用。');
  }
  if (policy.allowed_ops.length === 0) {
    throw usageError('授权为 approved 时必须至少提供一个 --allow-op');
  }
  if (policy.allowed_environments.length === 0) {
    throw usageError('授权为 approved 时必须至少提供一个 --allow-env');
  }
  if (policy.allowed_scopes.length === 0) {
    throw usageError('授权为 approved 时必须至少提供一个 --allow-scope');
  }
  if (policy.rollback === 'none') {
    throw usageError('授权为 approved 时 rollback 不能是 none', '没有回滚路径的项目不允许写。');
  }
  if (policy.max_writes_per_run <= 0) {
    throw usageError('--max-writes 必须大于 0');
  }
}

export function registerWriteCommands(program: Command, context: CliContext): void {
  const write = program.command('write').description('写授权：查看或设置项目 write_policy');
  const policy = write.command('policy').description('项目写授权策略');

  policy
    .command('show')
    .description('查看当前写授权策略')
    .action(() => {
      const json = jsonMode(program);
      const project = projectOf(context, program);
      const current = project.data.write_policy;
      recordPolicyAudit(project, 'write.policy.show', current, undefined, '查看写授权');
      const window = checkWriteWindow(current.window, new Date());
      emit(context, json, describePolicy(current), {
        status: 'ok',
        write_policy: current,
        window_open: window.open,
        window_reason: window.reason ?? null,
      });
    });

  policy
    .command('set')
    .description('修改写授权策略（默认仍拒绝写，需显式设为 approved）')
    .option('--status <status>', 'denied / pending_authorization / approved')
    .option('--allow-op <op>', '允许的操作，可重复', collect, [])
    .option('--allow-env <env>', '允许的环境 id，可重复', collect, [])
    .option('--allow-scope <scope>', '允许的作用域，可重复', collect, [])
    .option('--forbid-op <op>', '禁止的操作，可重复', collect, [])
    .option('--approval-ref <ref>', '授权引用（工单、审批记录或人工确认时间）')
    .option('--window-from <iso>', '授权时间窗起点（ISO 时间）')
    .option('--window-to <iso>', '授权时间窗终点（ISO 时间）')
    .option('--clear-window', '清除授权时间窗', false)
    .option('--rollback <mode>', 'auto / manual / none')
    .option('--max-writes <n>', '单次运行最多写入次数')
    .option('--allow-irreversible', '允许不可逆操作（仍需在 allowed_ops 中逐项列名）', false)
    .option('--revoke-irreversible', '重新禁止不可逆操作', false)
    .option('--note <text>', '备注')
    .action((options: Record<string, unknown>) => {
      const json = jsonMode(program);
      const project = projectOf(context, program);
      const current = project.data.write_policy;
      const status = optionalEnum(options.status, ['denied', 'pending_authorization', 'approved'] as const, '--status');
      const rollback = optionalEnum(options.rollback, ['auto', 'manual', 'none'] as const, '--rollback');
      const maxWrites = optionalPositiveInt(options.maxWrites, '--max-writes');
      const split = (value: string[]): string[] =>
        value.flatMap((item) => item.split(',')).map((item) => item.trim()).filter(Boolean);
      const allowOps = split(options.allowOp as string[]);
      const allowEnvs = split(options.allowEnv as string[]);
      const allowScopes = split(options.allowScope as string[]);
      const forbidOps = split(options.forbidOp as string[]);
      const touched =
        status !== undefined ||
        rollback !== undefined ||
        maxWrites !== undefined ||
        allowOps.length > 0 ||
        allowEnvs.length > 0 ||
        allowScopes.length > 0 ||
        forbidOps.length > 0 ||
        options.approvalRef !== undefined ||
        options.windowFrom !== undefined ||
        options.windowTo !== undefined ||
        options.clearWindow === true ||
        options.allowIrreversible === true ||
        options.revokeIrreversible === true ||
        options.note !== undefined;
      if (!touched) {
        throw usageError('没有提供要修改的字段', '示例：aitest write policy set --status approved --allow-op data.seed --allow-env local --allow-scope data --approval-ref 工单-123');
      }
      const windowFrom = options.windowFrom !== undefined ? String(options.windowFrom) : current.window?.from;
      const windowTo = options.windowTo !== undefined ? String(options.windowTo) : current.window?.to;
      if (options.windowFrom !== undefined && (windowFrom === undefined || Number.isNaN(Date.parse(windowFrom)))) {
        throw usageError(`--window-from 无法解析：${String(options.windowFrom)}`, '使用 ISO 时间，例如 2026-12-07T10:00:00+08:00');
      }
      if (options.windowTo !== undefined && (windowTo === undefined || Number.isNaN(Date.parse(windowTo)))) {
        throw usageError(`--window-to 无法解析：${String(options.windowTo)}`, '使用 ISO 时间，例如 2026-12-07T12:00:00+08:00');
      }
      if (
        windowFrom !== undefined &&
        windowTo !== undefined &&
        Date.parse(windowFrom) > Date.parse(windowTo)
      ) {
        throw usageError('授权时间窗起点晚于终点', '检查 --window-from 与 --window-to。');
      }
      const next: WritePolicySpec = {
        ...current,
        status: (status as WritePolicyStatus | undefined) ?? current.status,
        allowed_ops: allowOps.length > 0 ? allowOps : current.allowed_ops,
        allowed_environments: allowEnvs.length > 0 ? allowEnvs : current.allowed_environments,
        allowed_scopes: allowScopes.length > 0 ? allowScopes : current.allowed_scopes,
        forbidden_ops: forbidOps.length > 0 ? forbidOps : current.forbidden_ops,
        approval_ref:
          options.approvalRef !== undefined ? String(options.approvalRef) : current.approval_ref,
        rollback: (rollback as RollbackMode | undefined) ?? current.rollback,
        max_writes_per_run: maxWrites ?? current.max_writes_per_run,
        allow_irreversible: options.revokeIrreversible
          ? false
          : options.allowIrreversible
            ? true
            : current.allow_irreversible,
        note: options.note !== undefined ? String(options.note) : current.note,
        window: options.clearWindow ? undefined : windowFrom || windowTo ? { from: windowFrom, to: windowTo } : undefined,
      };
      validateApproved(next);
      recordPolicyAudit(project, 'write.policy.set', current, next, '更新写授权');
      project.data.write_policy = next;
      saveProject(project);
      emit(context, json, ['写授权已更新：', ...describePolicy(next)], {
        status: 'ok',
        write_policy: next,
      });
    });
}