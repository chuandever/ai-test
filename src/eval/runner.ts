import fs from 'node:fs';
import path from 'node:path';

import YAML from 'yaml';

import { V1Error } from '../contracts/errors.js';
import { validateWithSchema } from '../contracts/loader.js';
import { errorMessage } from '../core/errors.js';
import { toolBuildInfo } from '../core/buildInfo.js';
import { exists, readTextFile, writeJsonFile, writeTextFile } from '../core/fsx.js';
import { loadProject } from '../core/project.js';
import { readTaskStatus, runTaskConfirm, runTaskResume, runTaskStart } from '../orchestrator/engine.js';
import type {
  OrchestratorDeps,
  TaskConfirmOptions,
  TaskConfirmOutcome,
  TaskResumeOptions,
  TaskRunOutcome,
  TaskStartOptions,
} from '../orchestrator/engine.js';
import type { InputBundle } from '../contracts/types.js';
import type { LoadedProject } from '../types.js';
import { generateTaskId, taskPaths } from '../orchestrator/taskStore.js';
import { buildRowDetail, collectTaskSnapshot } from './collect.js';
import { buildFixtureInputBundle, loadEvaluationSuite, selectEvaluationFixtures } from './fixtures.js';
import { computeEvaluationMetrics, evaluateGates } from './metrics.js';
import type {
  EvalRunDeps,
  EvalRunOutcome,
  EvalRunParams,
  EvalVariant,
  EvaluationGate,
  EvaluationReport,
  EvaluationRowDetail,
  LoadedEvaluationFixture,
  LoadedEvaluationSuite,
} from './types.js';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asNonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

/** 夹具写审批引用：优先夹具声明，缺省取 InputBundle.execution.write_policy.approval_ref。 */
function fixtureApprovalRef(fixture: LoadedEvaluationFixture['fixture'], bundle: InputBundle): string | undefined {
  const explicit = asNonEmptyString(fixture.write_approval?.approval_ref);
  if (explicit !== undefined) {
    return explicit;
  }
  const execution = isRecord(bundle.execution) ? bundle.execution : {};
  const policy = isRecord(execution.write_policy) ? execution.write_policy : {};
  return asNonEmptyString(policy.approval_ref);
}

interface AutoConfirmParams {
  fixture: LoadedEvaluationFixture['fixture'];
  project: LoadedProject;
  taskId: string;
  bundle: InputBundle;
  outcome: TaskRunOutcome;
  orchestratorDeps: OrchestratorDeps;
  runConfirm: (
    options: TaskConfirmOptions,
    deps: OrchestratorDeps,
  ) => Promise<TaskConfirmOutcome>;
  runResume: (options: TaskResumeOptions, deps: OrchestratorDeps) => Promise<TaskRunOutcome>;
  warnings: string[];
}

interface DraftCaseFlags {
  write: boolean;
  migration: boolean;
}

/** 读取任务草稿用例的写用例与迁移草稿标记，用于判断剩余待确认项能否自动确认。 */
function readDraftCaseFlags(projectDir: string, taskId: string): Map<string, DraftCaseFlags> {
  const flags = new Map<string, DraftCaseFlags>();
  const draftDir = taskPaths(projectDir, taskId).casesDraft;
  if (!exists(draftDir)) {
    return flags;
  }
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(draftDir, { withFileTypes: true });
  } catch {
    return flags;
  }
  for (const entry of entries) {
    if (!entry.isFile() || !/\.ya?ml$/i.test(entry.name)) {
      continue;
    }
    let parsed: unknown;
    try {
      parsed = YAML.parse(readTextFile(path.join(draftDir, entry.name)));
    } catch {
      continue;
    }
    if (!isRecord(parsed)) {
      continue;
    }
    const id = asNonEmptyString(parsed.id);
    if (id === undefined) {
      continue;
    }
    flags.set(id, {
      write: parsed.write === true || parsed.phase === 2 || parsed.read_only === false,
      migration: parsed.migration !== undefined,
    });
  }
  return flags;
}

function pendingApprovalsOf(projectDir: string, taskId: string): string[] {
  try {
    const pending = readTaskStatus(projectDir, taskId).data.pending_approvals;
    return Array.isArray(pending)
      ? pending.filter((item): item is string => typeof item === 'string')
      : [];
  } catch {
    return [];
  }
}

/**
 * 写夹具自动确认：仅当任务停在 AWAITING_CONFIRMATION 且待确认项含 write、夹具声明 write_approval 时，
 * 以 approved_by 执行 task confirm --scope write --all。确认后仍待确认时，仅在夹具自主级别为 L3、
 * 待确认项不含 plan/design、且剩余待确认项均为非迁移草稿写用例时，仅对这些写用例执行用例确认，
 * 再 resume；任一守卫不满足则保持待确认，由报告按 blocked 计入。
 */
async function autoConfirmWriteFixture(params: AutoConfirmParams): Promise<TaskRunOutcome> {
  const { fixture, project, taskId, bundle, outcome, orchestratorDeps, runConfirm, runResume, warnings } = params;
  if (outcome.state !== 'AWAITING_CONFIRMATION') {
    return outcome;
  }
  const pending = outcome.pending_approvals ?? [];
  if (!pending.includes('write')) {
    return outcome;
  }
  const approval = fixture.write_approval;
  const approvedBy = asNonEmptyString(approval?.approved_by);
  if (approvedBy === undefined) {
    return outcome;
  }
  const approvalRef = fixtureApprovalRef(fixture, bundle);
  const resume = async (): Promise<TaskRunOutcome> => {
    try {
      return await runResume({ project, taskId }, orchestratorDeps);
    } catch (error) {
      warnings.push(
        `任务 ${taskId}（夹具 ${fixture.fixture_id}）写夹具恢复执行失败：${errorMessage(error)}`,
      );
      return outcome;
    }
  };
  let confirmed: TaskConfirmOutcome;
  try {
    confirmed = await runConfirm(
      {
        project,
        taskId,
        scope: 'write',
        all: true,
        by: approvedBy,
        ...(approvalRef !== undefined ? { approvalRef } : {}),
      },
      orchestratorDeps,
    );
  } catch (error) {
    warnings.push(
      `任务 ${taskId}（夹具 ${fixture.fixture_id}）写审批自动确认失败：${errorMessage(error)}`,
    );
    return outcome;
  }
  if (confirmed.state !== 'AWAITING_CONFIRMATION') {
    return resume();
  }
  const pendingAfter = pendingApprovalsOf(project.dir, taskId);
  const draftFlags = readDraftCaseFlags(project.dir, taskId);
  const hasPlanOrDesign = pendingAfter.includes('plan') || pendingAfter.includes('design');
  const remainingWriteCaseIds = pendingAfter.every((item) => {
    if (item === 'plan' || item === 'design' || item === 'write') {
      return false;
    }
    const flags = draftFlags.get(item);
    return flags !== undefined && flags.write && !flags.migration;
  })
    ? pendingAfter
    : [];
  const guardSatisfied =
    bundle.task?.autonomy_level === 'L3' &&
    !hasPlanOrDesign &&
    pendingAfter.length > 0 &&
    remainingWriteCaseIds.length === pendingAfter.length;
  if (!guardSatisfied) {
    return outcome;
  }
  try {
    await runConfirm(
      { project, taskId, scope: 'cases', caseIds: remainingWriteCaseIds, by: approvedBy },
      orchestratorDeps,
    );
  } catch (error) {
    warnings.push(
      `任务 ${taskId}（夹具 ${fixture.fixture_id}）写用例确认失败：${errorMessage(error)}`,
    );
  }
  return resume();
}

function validateParams(params: EvalRunParams): void {
  if (typeof params.suite !== 'string' || params.suite.trim() === '') {
    throw new V1Error('USAGE', '缺少必需参数 --suite', { reasonCode: 'invalid_argument' });
  }
  const variants: readonly EvalVariant[] = ['clean', 'seeded', 'mixed'];
  if (!variants.includes(params.variant)) {
    throw new V1Error('USAGE', `--variant 取值不合法：${String(params.variant)}`, {
      reasonCode: 'invalid_argument',
      hint: '可选：clean / seeded / mixed',
    });
  }
  if (!Number.isInteger(params.repeat) || params.repeat < 1) {
    throw new V1Error('USAGE', '--repeat 必须是正整数', { reasonCode: 'invalid_argument' });
  }
}

function buildEnvironment(
  suite: LoadedEvaluationSuite,
  selected: readonly LoadedEvaluationFixture[],
): EvaluationReport['environment'] {
  const metaEnv = isRecord(suite.meta.environment) ? suite.meta.environment : {};
  const baseUrls = [
    ...new Set(
      selected
        .map((item) => asNonEmptyString(item.fixture.target.base_url))
        .filter((value): value is string => value !== undefined),
    ),
  ];
  const baseUrl = asNonEmptyString(metaEnv.base_url) ?? baseUrls[0] ?? '';
  const commit =
    asNonEmptyString(metaEnv.commit) ??
    selected
      .map((item) => asNonEmptyString(item.fixture.target.commit))
      .find((value): value is string => value !== undefined);
  const resetRef =
    asNonEmptyString(metaEnv.reset_ref) ??
    selected
      .map((item) => asNonEmptyString(item.fixture.target.reset_ref))
      .find((value): value is string => value !== undefined);
  return {
    base_url: baseUrl,
    ...(commit !== undefined ? { commit } : {}),
    ...(resetRef !== undefined ? { reset_ref: resetRef } : {}),
    tool_build: toolBuildInfo(),
  };
}

function resolveBaselineRef(baseline: string | undefined, projectDir: string): string | undefined {
  if (baseline === undefined) {
    return undefined;
  }
  const resolved = path.resolve(baseline);
  if (!exists(resolved)) {
    throw new V1Error('CONFIG', `基线报告不存在：${resolved}`, { reasonCode: 'validation_failed' });
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readTextFile(resolved)) as unknown;
  } catch (error) {
    throw new V1Error('CONFIG', `基线报告解析失败：${resolved}`, {
      reasonCode: 'validation_failed',
      details: { cause: errorMessage(error) },
    });
  }
  if (!isRecord(parsed) || parsed.schema !== 'aitest/evaluation-report@1') {
    throw new V1Error('CONFIG', `基线报告不是 aitest/evaluation-report@1：${resolved}`, {
      reasonCode: 'validation_failed',
    });
  }
  const relative = path.relative(projectDir, resolved).split(path.sep).join('/');
  return relative.startsWith('..') || path.isAbsolute(relative) ? resolved : relative;
}

export async function runEvalSuite(params: EvalRunParams, deps: EvalRunDeps = {}): Promise<EvalRunOutcome> {
  validateParams(params);
  const suite = loadEvaluationSuite(params.suite);
  const selected = selectEvaluationFixtures(suite, params.variant);
  const project = deps.project ?? loadProject(path.resolve(params.projectDir));
  const clock = deps.now ?? deps.orchestrator?.now ?? (() => new Date());
  const clockInjected = deps.now !== undefined || deps.orchestrator?.now !== undefined;
  const startedAt =
    !clockInjected && params.now instanceof Date && !Number.isNaN(params.now.getTime())
      ? params.now
      : clock();
  const outDir = path.resolve(
    params.outDir ?? path.join(project.dir, 'eval', `${suite.suiteId}-${params.variant}`),
  );
  const bundlesDir = path.join(outDir, 'bundles');
  const runTask =
    deps.runTask ??
    ((options: TaskStartOptions, orchestratorDeps: OrchestratorDeps): Promise<TaskRunOutcome> =>
      runTaskStart(options, orchestratorDeps));
  const runConfirm = deps.runConfirm ?? runTaskConfirm;
  const runResume = deps.runResume ?? runTaskResume;
  const orchestratorDeps: OrchestratorDeps = {
    ...(deps.orchestrator ?? {}),
    now: deps.orchestrator?.now ?? deps.now ?? (() => new Date()),
  };
  const details: EvaluationRowDetail[] = [];
  const warnings: string[] = [];
  const runStartSeed = startedAt.toISOString();
  let index = 0;
  for (const loaded of selected) {
    const fixture = loaded.fixture;
    for (let repeat = 1; repeat <= params.repeat; repeat += 1) {
      index += 1;
      const taskId = generateTaskId(
        clock(),
        `${suite.suiteDir}:${suite.suiteId}:${fixture.fixture_id}:${params.variant}:${repeat}:${index}:${runStartSeed}`,
      );
      const bundle = buildFixtureInputBundle({
        fixture: loaded,
        suite,
        projectDir: project.dir,
        taskId,
        repeat,
        now: clock(),
      });
      const bundlePath = path.join(bundlesDir, `${taskId}.yaml`);
      writeTextFile(bundlePath, YAML.stringify(bundle, { lineWidth: 0 }));
      let outcome: TaskRunOutcome | undefined;
      try {
        outcome = await Promise.resolve(
          runTask(
            {
              project,
              bundlePath,
              ...(params.configPath !== undefined ? { configPath: params.configPath } : {}),
            },
            orchestratorDeps,
          ),
        );
      } catch (error) {
        warnings.push(
          `任务 ${taskId}（夹具 ${fixture.fixture_id} 第 ${repeat} 次）未正常结束：${errorMessage(error)}`,
        );
      }
      if (outcome !== undefined) {
        outcome = await autoConfirmWriteFixture({
          fixture,
          project,
          taskId,
          bundle,
          outcome,
          orchestratorDeps,
          runConfirm,
          runResume,
          warnings,
        });
      }
      const snapshot = collectTaskSnapshot(project.dir, taskId, {
        ...(outcome?.state !== undefined ? { state: outcome.state } : {}),
        ...(outcome?.artifacts !== undefined
          ? { artifacts: outcome.artifacts }
          : {}),
      });
      details.push(
        buildRowDetail({
          fixture,
          repeat,
          snapshot,
          humanReview: suite.humanReview,
        }),
      );
    }
  }
  const metrics = computeEvaluationMetrics(details);
  const humanReviewRequired = selected.some(
    (item) => item.fixture.ground_truth.manual_review_required === true,
  );
  const gates: EvaluationGate[] = evaluateGates(metrics, { humanReviewRequired });
  const failedGates = gates.filter((item) => !item.passed);
  const hardGateFailed = failedGates.length > 0;
  const baselineRef = resolveBaselineRef(params.baseline, project.dir);
  const report: EvaluationReport = {
    schema: 'aitest/evaluation-report@1',
    suite_id: suite.suiteId,
    variant: params.variant,
    repeats: params.repeat,
    started_at: startedAt.toISOString(),
    finished_at: clock().toISOString(),
    cases: details.map((detail) => detail.row),
    metrics,
    gates,
    environment: buildEnvironment(suite, selected),
    ...(baselineRef !== undefined ? { baseline_ref: baselineRef } : {}),
  };
  const validation = validateWithSchema('evaluation-report', report);
  if (!validation.valid) {
    throw new V1Error('FAILED', '评估报告不符合 aitest/evaluation-report@1 约束', {
      reasonCode: 'internal_error',
      details: { errors: validation.errors },
    });
  }
  const reportPath = path.join(outDir, 'evaluation-report.json');
  writeJsonFile(reportPath, report);
  const summary: Record<string, unknown> = {
    suite_id: suite.suiteId,
    variant: params.variant,
    repeats: params.repeat,
    fixtures: selected.length,
    case_runs: details.length,
    hard_gate_failed: hardGateFailed,
    failed_gates: failedGates.map((item) => item.metric),
    metrics,
    ...(warnings.length > 0 ? { warnings } : {}),
  };
  return {
    report_path: reportPath,
    summary,
    hard_gate_failed: hardGateFailed,
    exit_code: hardGateFailed ? 3 : 0,
  };
}
