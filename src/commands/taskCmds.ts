import fs from 'node:fs';
import path from 'node:path';
import type { Command } from 'commander';

import { V1Error } from '../contracts/errors.js';
import { exists } from '../core/fsx.js';
import {
  defaultOptionalModuleLoader,
  exitCodeForTaskState,
  isTaskState,
  parseFailOn,
  readTaskList,
  readTaskStatus,
  readTaskWithPaths,
  runTaskCancel,
  runTaskConfirm,
  runTaskResume,
  runTaskStart,
  type OrchestratorDeps,
  type TaskRunOutcome,
} from '../orchestrator/index.js';
import type { LoadedProject } from '../types.js';
import { requireOptionalExport } from '../orchestrator/stages.js';
import { AUTONOMY_LEVELS, isAutonomyLevel, type AutonomyLevel } from '../orchestrator/autonomy.js';
import { jsonMode, projectOf, type CliContext } from './context.js';
import { optionalPositiveInt } from './options.js';
import { emitV1Error, emitV1Ok } from './v1Response.js';
import { buildWriteExecutionDeps } from './writeExecutionDeps.js';

type AnyOptions = Record<string, unknown>;

function stringOption(options: AnyOptions, name: string): string | undefined {
  const value = options[name];
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}

function requiredOption(options: AnyOptions, name: string, flag: string): string {
  const value = stringOption(options, name);
  if (!value) {
    throw new V1Error('USAGE', `缺少必需参数 ${flag}`, {
      reasonCode: 'invalid_argument',
      hint: `执行 aitest task --help 查看用法`,
    });
  }
  return value;
}

function taskOutcomeData(outcome: TaskRunOutcome): Record<string, unknown> {
  return {
    task_id: outcome.task_id,
    task_dir: outcome.task_dir,
    state: outcome.state,
    gaps: outcome.gaps,
    blockers: outcome.blockers,
    artifacts: outcome.artifacts,
    next_action: outcome.next_action,
    ...(outcome.pending_approvals && outcome.pending_approvals.length > 0
      ? { pending_approvals: outcome.pending_approvals }
      : {}),
    ...(outcome.warnings && outcome.warnings.length > 0 ? { warnings: outcome.warnings } : {}),
  };
}

function outcomeLines(outcome: TaskRunOutcome): string[] {
  const lines = [
    `任务 ${outcome.task_id}：${outcome.state}（next_action=${outcome.next_action}）`,
    `任务目录：${outcome.task_dir}`,
  ];
  if (outcome.gaps.length > 0) {
    lines.push(`输入缺口：${outcome.gaps.length} 项`);
  }
  if (outcome.blockers.length > 0) {
    for (const blocker of outcome.blockers) {
      lines.push(`阻塞：${blocker.reason_code ?? blocker.code} — ${blocker.message}`);
    }
  }
  if (outcome.pending_approvals && outcome.pending_approvals.length > 0) {
    lines.push(`待确认：${outcome.pending_approvals.join(', ')}`);
  }
  for (const warning of outcome.warnings ?? []) {
    lines.push(`警告：${warning}`);
  }
  return lines;
}

function parseAutonomyOption(value: string | undefined): AutonomyLevel | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!isAutonomyLevel(value)) {
    throw new V1Error('USAGE', `--autonomy 取值不合法：${value}`, {
      reasonCode: 'invalid_argument',
      hint: `可选：${AUTONOMY_LEVELS.join(' / ')}`,
    });
  }
  return value;
}

function resolveReportFile(
  deliveryDir: string,
  format: 'json' | 'markdown',
): string {
  return format === 'json'
    ? path.join(deliveryDir, '05-delivery-report', 'delivery-report.json')
    : path.join(deliveryDir, '05-delivery-report', 'delivery-report.md');
}

function taskOrchestratorDeps(
  context: CliContext,
  project: LoadedProject,
  taskId?: string,
): { deps: OrchestratorDeps; dispose: () => Promise<void> } {
  return buildWriteExecutionDeps({
    project,
    base: context.orchestrator,
    ...(taskId ? { taskId } : {}),
    env: context.env,
  });
}

export function registerTaskCommands(program: Command, context: CliContext): void {
  const task = program.command('task').description('测试任务：启动、查询、恢复、确认、取消、列表、报告与导出');

  task
    .command('start')
    .description('从 InputBundle 创建并推进任务至需人工确认或完成')
    .option('--bundle <path>', 'InputBundle（YAML/JSON）路径')
    .option('--config <path>', 'aitest.yaml 路径')
    .option('--autonomy <level>', '覆盖自主级别（不得高于 InputBundle 声明）')
    .option('--out <task-dir>', '自定义任务目录')
    .option('--dry-run', '只做输入归一、缺口计算与静态校验，不调用 Brain、不执行', false)
    .option('--fail-on <values>', '任务完成后按判定状态设置退出码 3：fail|blocked|unverified')
    .action(async (options: AnyOptions) => {
      const json = jsonMode(program);
      try {
        const project = projectOf(context, program);
        const bundlePath = requiredOption(options, 'bundle', '--bundle');
        const resolvePath = (value: string): string => path.resolve(context.cwd, value);
        const autonomy = parseAutonomyOption(stringOption(options, 'autonomy'));
        const failOn = parseFailOn(stringOption(options, 'failOn'));
        const configPath = stringOption(options, 'config');
        const outDir = stringOption(options, 'out');
        const resolved = taskOrchestratorDeps(context, project);
        let outcome: TaskRunOutcome;
        try {
          outcome = await runTaskStart(
            {
              project,
              bundlePath: resolvePath(bundlePath),
              ...(configPath ? { configPath: resolvePath(configPath) } : {}),
              ...(autonomy ? { autonomy } : {}),
              ...(outDir ? { outDir: resolvePath(outDir) } : {}),
              dryRun: options.dryRun === true,
              failOn,
            },
            resolved.deps,
          );
        } finally {
          await resolved.dispose();
        }
        context.exitCode = exitCodeForTaskState(outcome.state);
        emitV1Ok(context, json, 'task.start', taskOutcomeData(outcome), outcomeLines(outcome));
      } catch (error) {
        emitV1Error(context, json, 'task.start', error);
      }
    });

  task
    .command('status')
    .description('读取 task.json 摘要与当前门禁')
    .argument('[task_id]', '任务 ID')
    .action((taskId: string | undefined) => {
      const json = jsonMode(program);
      try {
        const project = projectOf(context, program);
        if (!taskId || taskId.trim() === '') {
          throw new V1Error('USAGE', '缺少任务 ID', { reasonCode: 'invalid_argument' });
        }
        const status = readTaskStatus(project.dir, taskId);
        context.exitCode = status.exit_code;
        emitV1Ok(context, json, 'task.status', status.data, [
          `任务 ${status.data.task_id}：${status.data.state}（next_action=${status.data.next_action}）`,
          `自主级别：${status.data.autonomy}`,
          ...(status.data.status_reason ? [`说明：${status.data.status_reason}`] : []),
          `门禁：${status.data.gates.map((gate) => `${gate.gate_id}:${gate.status}`).join(' ') || '无'}`,
          `审批：${status.data.approvals.length} 条`,
          ...(status.data.pending_approvals && status.data.pending_approvals.length > 0
            ? [`待确认：${status.data.pending_approvals.join(', ')}`]
            : []),
        ]);
      } catch (error) {
        emitV1Error(context, json, 'task.status', error);
      }
    });

  task
    .command('resume')
    .description('从断点恢复任务')
    .argument('[task_id]', '任务 ID')
    .option('--fail-on <values>', '任务完成后按判定状态设置退出码 3：fail|blocked|unverified')
    .action(async (taskId: string | undefined, options: AnyOptions) => {
      const json = jsonMode(program);
      try {
        const project = projectOf(context, program);
        if (!taskId || taskId.trim() === '') {
          throw new V1Error('USAGE', '缺少任务 ID', { reasonCode: 'invalid_argument' });
        }
        const failOn = parseFailOn(stringOption(options, 'failOn'));
        const resolved = taskOrchestratorDeps(context, project, taskId);
        let outcome: TaskRunOutcome;
        try {
          outcome = await runTaskResume({ project, taskId, failOn }, resolved.deps);
        } finally {
          await resolved.dispose();
        }
        context.exitCode = exitCodeForTaskState(outcome.state);
        emitV1Ok(context, json, 'task.resume', taskOutcomeData(outcome), outcomeLines(outcome));
      } catch (error) {
        emitV1Error(context, json, 'task.resume', error);
      }
    });

  task
    .command('confirm')
    .description('人工确认计划/用例/写授权范围，写确认记录')
    .argument('[task_id]', '任务 ID')
    .option('--scope <scope>', '确认范围：plan|cases|write')
    .option('--case <case_id>', '指定用例（可重复）', (value: string, previous: string[]) => [...previous, value], [])
    .option('--all', '确认全部用例或全部写测试点', false)
    .option('--approval-ref <ref>', '写审批引用')
    .option('--by <name>', '确认人（必填，不得代填）')
    .option('--note <text>', '确认备注')
    .option('--accept-migration', '显式接受迁移草稿（仅用例确认）', false)
    .action(async (taskId: string | undefined, options: AnyOptions) => {
      const json = jsonMode(program);
      try {
        const project = projectOf(context, program);
        if (!taskId || taskId.trim() === '') {
          throw new V1Error('USAGE', '缺少任务 ID', { reasonCode: 'invalid_argument' });
        }
        const scope = stringOption(options, 'scope');
        if (!scope) {
          throw new V1Error('USAGE', '缺少必需参数 --scope', {
            reasonCode: 'invalid_argument',
            hint: '--scope 可选 plan / cases / write',
          });
        }
        const by = stringOption(options, 'by');
        if (!by) {
          throw new V1Error('USAGE', '确认必须提供 --by', {
            reasonCode: 'invalid_argument',
            hint: '确认必须由用户本人执行，用 --by 填写真实姓名；程序不提供默认值',
          });
        }
        const caseIds = Array.isArray(options.case) ? (options.case as string[]) : [];
        const approvalRef = stringOption(options, 'approvalRef');
        const note = stringOption(options, 'note');
        const outcome = await runTaskConfirm(
          {
            project,
            taskId,
            scope: scope as 'plan' | 'cases' | 'write',
            caseIds,
            all: options.all === true,
            ...(approvalRef ? { approvalRef } : {}),
            by,
            ...(note ? { note } : {}),
            ...(options.acceptMigration === true ? { acceptMigration: true } : {}),
          },
          context.orchestrator ?? {},
        );
        emitV1Ok(context, json, 'task.confirm', outcome, [
          `任务 ${outcome.task_id}：已确认 ${outcome.approval_type}`,
          `确认记录：${outcome.confirmation_refs.join(', ')}`,
          `当前状态：${outcome.state}（next_action=${outcome.next_action}）`,
        ]);
      } catch (error) {
        emitV1Error(context, json, 'task.confirm', error);
      }
    });

  task
    .command('cancel')
    .description('安全取消任务并记录清理账本残留')
    .argument('[task_id]', '任务 ID')
    .option('--reason <text>', '取消原因')
    .option('--resumable', '可恢复取消（仅含写用例且已进入执行阶段的任务）', false)
    .action(async (taskId: string | undefined, options: AnyOptions) => {
      const json = jsonMode(program);
      try {
        const project = projectOf(context, program);
        if (!taskId || taskId.trim() === '') {
          throw new V1Error('USAGE', '缺少任务 ID', { reasonCode: 'invalid_argument' });
        }
        const reason = stringOption(options, 'reason');
        const resolved = taskOrchestratorDeps(context, project, taskId);
        let outcome: Awaited<ReturnType<typeof runTaskCancel>>;
        try {
          outcome = await runTaskCancel(
            {
              project,
              taskId,
              ...(reason ? { reason } : {}),
              ...(options.resumable === true ? { resumable: true } : {}),
            },
            resolved.deps,
          );
        } finally {
          await resolved.dispose();
        }
        context.exitCode = outcome.state === 'CANCELLED' ? 0 : 3;
        emitV1Ok(context, json, 'task.cancel', outcome, [
          `任务 ${outcome.task_id}：${outcome.state}`,
          `清理账本：attempted=${outcome.cleanup.attempted} ok=${outcome.cleanup.ok} residue=${outcome.cleanup.residue.length}`,
          ...(outcome.cancellation?.requested
            ? [`取消请求：mode=${outcome.cancellation.mode}${outcome.cancellation.request_ref ? ` ref=${outcome.cancellation.request_ref}` : ''}`]
            : []),
        ]);
      } catch (error) {
        emitV1Error(context, json, 'task.cancel', error);
      }
    });

  task
    .command('list')
    .description('列任务（分页排序）')
    .option('--status <state>', '按任务状态过滤')
    .option('--limit <n>', '每页数量，1–200，默认 20')
    .option('--cursor <opaque>', '分页游标')
    .option('--sort <order>', 'created_at:desc 或 created_at:asc')
    .action((options: AnyOptions) => {
      const json = jsonMode(program);
      try {
        const project = projectOf(context, program);
        const status = stringOption(options, 'status');
        if (status !== undefined && !isTaskState(status)) {
          throw new V1Error('USAGE', `未知任务状态：${status}`, { reasonCode: 'invalid_argument' });
        }
        const limit = optionalPositiveInt(options.limit, '--limit');
        if (limit !== undefined && limit > 200) {
          throw new V1Error('USAGE', '--limit 范围为 1–200', { reasonCode: 'invalid_argument' });
        }
        const sortRaw = stringOption(options, 'sort');
        if (
          sortRaw !== undefined &&
          sortRaw !== 'created_at:desc' &&
          sortRaw !== 'created_at:asc'
        ) {
          throw new V1Error('USAGE', `不支持的排序方式：${sortRaw}`, {
            reasonCode: 'invalid_argument',
          });
        }
        const cursor = stringOption(options, 'cursor');
        const result = readTaskList(project.dir, {
          ...(status ? { status } : {}),
          ...(limit !== undefined ? { limit } : {}),
          ...(cursor ? { cursor } : {}),
          ...(sortRaw ? { sort: sortRaw as 'created_at:desc' | 'created_at:asc' } : {}),
        });
        emitV1Ok(context, json, 'task.list', result, [
          `任务：${result.items.length} 条`,
          ...result.items.map(
            (item) => `  - ${item.task_id}  ${item.state}  ${item.autonomy}  ${item.goal}`,
          ),
          ...(result.next_cursor ? [`下一页游标：${result.next_cursor}`] : []),
        ]);
      } catch (error) {
        emitV1Error(context, json, 'task.list', error);
      }
    });

  task
    .command('report')
    .description('输出交付报告（Markdown/JSON）')
    .argument('[task_id]', '任务 ID')
    .option('--format <format>', 'markdown 或 json，默认 markdown')
    .action((taskId: string | undefined, options: AnyOptions) => {
      const json = jsonMode(program);
      try {
        const project = projectOf(context, program);
        if (!taskId || taskId.trim() === '') {
          throw new V1Error('USAGE', '缺少任务 ID', { reasonCode: 'invalid_argument' });
        }
        const format = stringOption(options, 'format') ?? 'markdown';
        if (format !== 'markdown' && format !== 'json') {
          throw new V1Error('USAGE', `--format 取值不合法：${format}`, {
            reasonCode: 'invalid_argument',
            hint: '可选：markdown / json',
          });
        }
        const { doc, paths } = readTaskWithPaths(project.dir, taskId);
        const file = resolveReportFile(paths.delivery, format);
        if (!exists(file)) {
          throw new V1Error('CONFIG', '任务尚未产出交付报告', {
            reasonCode: 'validation_failed',
            hint: '任务完成交付（state=COMPLETED）后再查看报告',
            details: { task_id: doc.task_id, state: doc.state },
          });
        }
        const text = fs.readFileSync(file, 'utf8');
        let report: unknown = text;
        if (format === 'json') {
          try {
            report = JSON.parse(text) as unknown;
          } catch {
            throw new V1Error('CONFIG', '交付报告 JSON 解析失败', {
              reasonCode: 'schema_invalid',
              details: { task_id: doc.task_id },
            });
          }
        }
        emitV1Ok(
          context,
          json,
          'task.report',
          { task_id: doc.task_id, format, report },
          [format === 'markdown' ? text.replace(/\n$/, '') : JSON.stringify(report, null, 2)],
        );
      } catch (error) {
        emitV1Error(context, json, 'task.report', error);
      }
    });

  task
    .command('export')
    .description('导出交付格式（当前支持 json / markdown）')
    .argument('[task_id]', '任务 ID')
    .option('--format <format>', 'json|markdown（xmind/xlsx/bug/自定义模板属后续阶段）')
    .option('--out <path>', '导出目录')
    .option('--template <path>', '自定义模板路径（预留）')
    .action(async (taskId: string | undefined, options: AnyOptions) => {
      const json = jsonMode(program);
      try {
        const project = projectOf(context, program);
        if (!taskId || taskId.trim() === '') {
          throw new V1Error('USAGE', '缺少任务 ID', { reasonCode: 'invalid_argument' });
        }
        const format = requiredOption(options, 'format', '--format');
        if (format !== 'json' && format !== 'markdown') {
          throw new V1Error('USAGE', `当前阶段仅支持 json / markdown 导出：${format}`, {
            reasonCode: 'invalid_argument',
            hint: 'xmind / xlsx / bug / 自定义模板在后续阶段实现',
          });
        }
        const out = requiredOption(options, 'out', '--out');
        const { doc, paths } = readTaskWithPaths(project.dir, taskId);
        const loader = context.orchestrator?.moduleLoader ?? defaultOptionalModuleLoader;
        const loadBundle = await requireOptionalExport(loader, '../deliver/index.js', 'loadDeliveryBundle');
        const exportFn = await requireOptionalExport(loader, '../deliver/index.js', 'exportDelivery');
        const bundle = await Promise.resolve(loadBundle(paths.delivery));
        const result = (await Promise.resolve(
          exportFn(bundle, { format, outDir: path.resolve(context.cwd, out) }),
        )) as { format?: string; exporter?: string; files?: string[] };
        const files = Array.isArray(result?.files) ? result.files : [];
        emitV1Ok(
          context,
          json,
          'task.export',
          { task_id: doc.task_id, format: result?.format ?? format, files },
          [`导出完成：${doc.task_id} → ${format}`, ...files.map((file) => `  - ${file}`)],
        );
      } catch (error) {
        emitV1Error(context, json, 'task.export', error);
      }
    });
}
