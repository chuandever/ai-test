import path from 'node:path';
import type { Command } from 'commander';

import { runApplyPlan } from '../core/applyRunner.js';
import { AuditLog, createRunDirectory } from '../core/audit.js';
import {
  assertNavigationAllowed,
  isLoginLandingPage,
  loginStatePath,
  openSession,
  performLogin,
  type BrowserSession,
} from '../core/browser.js';
import {
  capabilityExecutability,
  loadCapabilities,
  requireCapability,
} from '../core/capability.js';
import { usageError } from '../core/errors.js';
import { exists, isoMonth, relativePosix, timestampId } from '../core/fsx.js';
import { acquireWriteLock } from '../core/lock.js';
import { requireEnvironment } from '../core/project.js';
import { listRuns, loadRun, writeRunArtifacts } from '../core/report.js';
import { loadWritePlan } from '../core/writePlan.js';
import { PlaywrightWriteDriver } from '../core/writeDriver.js';
import type { LoadedProject } from '../types.js';
import {
  emit,
  exitCodeForRunStatus,
  jsonMode,
  projectOf,
  relativeToProject,
  type CliContext,
} from './context.js';
import { optionalPositiveNumber } from './options.js';

async function prepareSession(
  session: BrowserSession,
  project: LoadedProject,
  audit: AuditLog,
  environment: { base_url: string },
  relogin: boolean,
  env: NodeJS.ProcessEnv,
): Promise<void> {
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

export function registerApplyCommands(program: Command, context: CliContext): void {
  const apply = program.command('apply').description('写计划：校验、执行与查看生效/清理结果');

  apply
    .command('validate')
    .description('校验写计划与引用的能力')
    .argument('<file>', '写计划 YAML 路径')
    .action((file: string) => {
      const json = jsonMode(program);
      const project = projectOf(context, program);
      const plan = loadWritePlan(path.resolve(context.cwd, file));
      const loaded = loadCapabilities(project);
      const problems: string[] = [];
      for (const step of plan.steps) {
        if (!step.capability) {
          continue;
        }
        try {
          const capability = requireCapability(loaded, step.capability);
          if (step.action === 'query' && capability.effect !== 'read') {
            problems.push(`步骤 ${step.id}：查询动作引用了非只读能力 ${capability.id}`);
          }
          if (['seed', 'save', 'invoke'].includes(step.action) && capability.effect === 'read') {
            problems.push(`步骤 ${step.id}：写动作引用了只读能力 ${capability.id}`);
          }
          if (['seed', 'save', 'invoke'].includes(step.action)) {
            const verdict = capabilityExecutability(capability, project.data.write_policy);
            problems.push(...verdict.problems.map((item) => `步骤 ${step.id}：${item}`));
            if (capability.reversible !== 'none' && !step.handle) {
              problems.push(
                `步骤 ${step.id}：能力 ${capability.id} 声明可清理/恢复，写步骤必须声明 handle（否则无法登记清理）`,
              );
            }
          }
        } catch (error) {
          problems.push(`步骤 ${step.id}：${(error as Error).message}`);
        }
      }
      emit(
        context,
        json,
        [
          problems.length === 0
            ? `写计划校验通过：${plan.id} — ${plan.title}（${plan.steps.length} 步）`
            : `写计划校验未通过：${plan.id}`,
          ...problems.map((item) => `- ${item}`),
        ],
        { status: problems.length === 0 ? 'ok' : 'error', plan, problems },
      );
      context.exitCode = problems.length === 0 ? 0 : 1;
    });

  apply
    .command('run')
    .description('执行写计划：授权检查 → 写入 → 回读 → 清理/回滚 → 审计')
    .argument('<file>', '写计划 YAML 路径')
    .option('--headed', '显示浏览器窗口', false)
    .option('--timeout <seconds>', '页面操作超时（秒），默认 30')
    .option('--relogin', '即使有登录态也强制重新登录', false)
    .action(async (file: string, options: Record<string, unknown>) => {
      const json = jsonMode(program);
      const project = projectOf(context, program);
      const plan = loadWritePlan(path.resolve(context.cwd, file));
      const environment = requireEnvironment(project);
      const loaded = loadCapabilities(project);
      const timeoutSeconds = optionalPositiveNumber(options.timeout, '--timeout') ?? 30;
      const runId = timestampId('apply');
      const startedAt = new Date().toISOString();
      const lock = acquireWriteLock(project, runId);
      let session: BrowserSession | undefined;
      try {
        const { runDir, evidenceDir } = createRunDirectory(
          project,
          isoMonth(new Date(startedAt)),
          runId,
        );
        const audit = new AuditLog(project, runId, runDir);
        session = await openSession(project, {
          headed: options.headed === true,
          runId,
          audit,
          evidenceDir,
          env: context.env,
          timeoutMs: timeoutSeconds * 1000,
        });
        await prepareSession(session, project, audit, environment, options.relogin === true, context.env);
        const driver = new PlaywrightWriteDriver(session, project, environment.base_url, audit);
        const result = await runApplyPlan({
          project,
          plan,
          planFile: relativeToProject(project, path.resolve(context.cwd, file)),
          capabilities: loaded,
          driver,
          audit,
          runId,
          environment,
          startedAt,
        });
        result.evidence_dir = relativePosix(project.dir, evidenceDir);
        result.audit_file = relativePosix(project.dir, path.join(runDir, 'audit.jsonl'));
        writeRunArtifacts(project, runDir, result);
        const reportFile = path.join(runDir, 'report.md');
        const lines: string[] = [
          `写计划：${plan.id} — ${plan.title}`,
          `结果：${result.status}（步骤 ${result.summary.passed}/${result.summary.total} 通过）`,
        ];
        for (const step of result.steps) {
          lines.push(
            `- [${step.status}] ${step.id} ${step.action}${step.error ? `：${step.error.message}` : ''}`,
          );
        }
        if (result.write) {
          lines.push(
            '',
            `写入：${result.write.writes} 次（授权：${result.write.authorized ? result.write.auth_ref ?? '是' : '否'}）`,
            `清理：${result.write.cleanup.ok ? '完成' : `失败，残留 ${result.write.cleanup.residue.length} 项`}`,
          );
        }
        if (result.blockers.length > 0) {
          lines.push('', '阻塞项：');
          for (const blocker of result.blockers) {
            lines.push(`- ${blocker.code}：${blocker.message}`);
          }
        }
        lines.push('', `报告：${reportFile}`);
        emit(context, json, lines, {
          status: result.status,
          report: reportFile,
          run: result,
        });
        context.exitCode = exitCodeForRunStatus(result.status);
      } finally {
        await session?.close();
        lock.release();
      }
    });

  apply
    .command('status')
    .description('查看写计划的生效与清理结果（默认最近一次）')
    .argument('[run-id]', '运行 ID，可传前缀')
    .action((runId: string | undefined) => {
      const json = jsonMode(program);
      const project = projectOf(context, program);
      let reference = runId;
      if (!reference) {
        const latestApply = listRuns(project).find((item) => item.kind === 'apply');
        if (!latestApply) {
          throw usageError('还没有写计划运行记录', '先执行 aitest apply run <plan.yaml>。');
        }
        reference = latestApply.run_id;
      }
      const loaded = loadRun(project, reference);
      if (loaded.result.kind !== 'apply') {
        throw usageError(
          `最近一次运行不是写计划：${loaded.result.run_id}（${loaded.result.kind}）`,
          '传入写计划运行 ID，或先执行 aitest apply run <plan.yaml>。',
        );
      }
      const result = loaded.result;
      const write = result.write;
      const lines = [
        `运行：${result.run_id}（${result.status}）`,
        `写计划：${result.apply?.plan.id ?? '未知'} — ${result.apply?.plan.title ?? ''}`,
        write
          ? `写入：${write.writes}/${write.max_writes_per_run}；授权：${write.authorized ? write.auth_ref ?? '是' : '否'}`
          : '写入：无记录',
        write
          ? `清理：${write.cleanup.ok ? '完成' : `失败（残留 ${write.cleanup.residue.length} 项）`}`
          : '清理：无记录',
        ...(write?.cleanup.residue ?? []).map(
          (record) => `- 残留 ${record.residue ?? record.handle}：${record.message ?? ''}`,
        ),
      ];
      emit(context, json, lines, { status: 'ok', run: result });
    });
}