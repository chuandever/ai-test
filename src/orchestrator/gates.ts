import { OBSERVATION_ACTIONS } from '../contracts/constants.js';
import { CASE_ACTIONS } from '../core/caseRunner.js';
import { V1Error } from '../contracts/errors.js';
import { validateWithSchema } from '../contracts/loader.js';
import type {
  ConfigV1,
  InputBundle,
  SystemModel,
  TestCaseV1,
  TestPlan,
  Verdict,
} from '../contracts/types.js';
import { resolveSecretRef } from '../core/secrets.js';
import { validateCredentialRefs } from '../intake/credentials.js';
import { validateModelGate } from '../understand/modelValidator.js';
import { categoryCountsMatch } from '../core/blocked.js';
import type { RunResult } from '../types.js';

export const GATE_DEFS = {
  G1: { gate_id: 'G1', name: 'InputReady' },
  G2: { gate_id: 'G2', name: 'ModelGate' },
  G3: { gate_id: 'G3', name: 'PlanGate' },
  G4: { gate_id: 'G4', name: 'CaseStaticGate' },
  G5: { gate_id: 'G5', name: 'ApprovalGate' },
  G6: { gate_id: 'G6', name: 'VerdictGate' },
} as const;

export type GateId = keyof typeof GATE_DEFS;

export interface GateIssue {
  path: string;
  code: string;
  message: string;
}

export interface GateResult {
  passed: boolean;
  errors: GateIssue[];
}

export interface InputReadyOptions {
  env?: NodeJS.ProcessEnv;
  baseDir?: string;
}

interface EnvironmentLike {
  id?: unknown;
  base_url?: unknown;
  auth?: { credential_refs?: { username?: unknown; password?: unknown } };
}

function asEnvironments(target: unknown): EnvironmentLike[] {
  if (typeof target !== 'object' || target === null) {
    return [];
  }
  const raw = (target as Record<string, unknown>).environments;
  if (!Array.isArray(raw)) {
    return [];
  }
  return raw.filter((item): item is EnvironmentLike => typeof item === 'object' && item !== null);
}

function hasValidBaseUrl(env: EnvironmentLike): boolean {
  if (typeof env.base_url !== 'string' || env.base_url.trim() === '') {
    return false;
  }
  try {
    const parsed = new URL(env.base_url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * G1 InputReady：目标入口、任务目标、自主级别与凭据引用可解析。
 * 缺失必需输入统一抛 CONFIG_MISSING_INPUT，并带稳定 reason_code。
 */
export function validateInputReady(bundle: InputBundle, options: InputReadyOptions = {}): void {
  const goal = typeof bundle.task?.goal === 'string' ? bundle.task.goal.trim() : '';
  if (goal.length === 0) {
    throw new V1Error('CONFIG_MISSING_INPUT', '缺少任务目标（task.goal）', {
      reasonCode: 'input_missing_goal',
      hint: '在 InputBundle.task.goal 填写本次测试目标后重试',
    });
  }
  const environments = asEnvironments(bundle.target);
  if (environments.length === 0 || !environments.some(hasValidBaseUrl)) {
    throw new V1Error('CONFIG_MISSING_INPUT', '缺少被测系统入口（target.environments[].base_url）', {
      reasonCode: 'input_missing_target',
      hint: '在 InputBundle 中补齐 target.environments[].base_url 后重试',
    });
  }
  const autonomy = bundle.task?.autonomy_level;
  if (autonomy !== 'L1' && autonomy !== 'L2' && autonomy !== 'L3') {
    throw new V1Error('CONFIG', 'task.autonomy_level 必须是 L1、L2 或 L3', {
      reasonCode: 'validation_failed',
      details: { autonomy },
    });
  }
  const env = options.env ?? process.env;
  const baseDir = options.baseDir ?? process.cwd();
  for (const environment of environments) {
    const refs = environment.auth?.credential_refs;
    if (!refs) {
      continue;
    }
    try {
      validateCredentialRefs(refs, 'target.environments[].auth.credential_refs');
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new V1Error('CONFIG_MISSING_INPUT', `凭据引用不合法：${message}`, {
        reasonCode: 'credentials_missing',
        hint: '凭据只允许 env:变量名 或 file:路径#键名 引用，不要写入明文',
        details: { refs },
      });
    }
    for (const [field, ref] of Object.entries({
      username: refs.username,
      password: refs.password,
    })) {
      if (typeof ref !== 'string') {
        continue;
      }
      try {
        resolveSecretRef(ref, { env, baseDir });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        throw new V1Error('CONFIG_MISSING_INPUT', `凭据引用无法解析（${field}）：${message}`, {
          reasonCode: 'credentials_missing',
          hint: '补齐对应环境变量或凭据文件后重试',
          details: { field, ref },
        });
      }
    }
  }
}

/** G2 ModelGate：复用理解层的模型不变量与门禁校验。 */
export function evaluateModelGate(
  model: SystemModel | Record<string, unknown>,
  options: { knownMaterialIds?: ReadonlySet<string>; recipeIds?: ReadonlySet<string> } = {},
): GateResult {
  const result = validateModelGate(model, options);
  return {
    passed: result.passed,
    errors: result.errors.map((error) => ({
      path: error.path,
      code: error.code,
      message: error.message,
    })),
  };
}

export interface PlanGateOptions {
  acceptanceCriteria?: readonly string[];
  config?: ConfigV1;
  capabilityTable?: readonly string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function numberField(record: unknown, key: string): number | undefined {
  if (!isRecord(record)) {
    return undefined;
  }
  const value = record[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** G3 PlanGate：验收标准覆盖、oracle 来源、能力与写阶段约束、预算上限。 */
export function evaluatePlanGate(plan: TestPlan, options: PlanGateOptions = {}): GateResult {
  const errors: GateIssue[] = [];
  const schema = validateWithSchema('test-plan', plan);
  for (const error of schema.errors) {
    errors.push({ path: error.path, code: 'plan_incomplete', message: error.message });
  }
  const points = Array.isArray(plan.test_points) ? plan.test_points : [];
  const outOfScope = Array.isArray(plan.scope?.out_of_scope) ? plan.scope.out_of_scope : [];
  const coveredCriteria = new Set<string>();
  for (const point of points) {
    for (const id of point.acceptance_criterion_ids ?? []) {
      coveredCriteria.add(id);
    }
  }
  for (const criterionId of options.acceptanceCriteria ?? []) {
    const excused = outOfScope.some((item) =>
      typeof item?.item === 'string' && item.item.includes(criterionId),
    );
    if (!coveredCriteria.has(criterionId) && !excused) {
      errors.push({
        path: '$.test_points',
        code: 'plan_uncovered_acceptance_criterion',
        message: `验收标准未被测试点覆盖：${criterionId}`,
      });
    }
  }
  const writePointIds = new Set<string>();
  for (const phase of plan.strategy?.phases ?? []) {
    if (phase.phase === 'write_sandbox') {
      for (const id of phase.test_point_ids ?? []) {
        writePointIds.add(id);
      }
    }
  }
  const capabilityTable = options.capabilityTable ? new Set(options.capabilityTable) : undefined;
  for (const point of points) {
    if (
      !point.oracle ||
      !Array.isArray(point.oracle.source_refs) ||
      point.oracle.source_refs.length === 0
    ) {
      errors.push({
        path: `$.test_points[${point.test_point_id}]`,
        code: 'plan_missing_oracle',
        message: `测试点缺少 oracle 来源：${point.test_point_id}`,
      });
    }
    const score = point.risk_score;
    if (!Number.isInteger(score) || score < 1 || score > 25) {
      errors.push({
        path: `$.test_points[${point.test_point_id}]`,
        code: 'plan_incomplete',
        message: `测试点风险分必须在 1–25：${point.test_point_id}`,
      });
    }
    if (point.needs_write === true && !writePointIds.has(point.test_point_id)) {
      errors.push({
        path: `$.test_points[${point.test_point_id}]`,
        code: 'plan_write_out_of_phase',
        message: `写测试点必须出现在 write_sandbox 阶段：${point.test_point_id}`,
      });
    }
    if (capabilityTable) {
      for (const capability of point.capability_requirements ?? []) {
        if (!capabilityTable.has(capability)) {
          errors.push({
            path: `$.test_points[${point.test_point_id}]`,
            code: 'plan_invalid_ref',
            message: `测试点引用了能力表之外的能力：${capability}`,
          });
        }
      }
    }
  }
  if (options.config) {
    const limits: Array<[string, number | undefined, number | undefined]> = [
      ['brain_calls', numberField(plan.budgets, 'brain_calls'), options.config.brain.budget.max_calls_per_task],
      ['tokens', numberField(plan.budgets, 'tokens'), options.config.brain.budget.max_tokens_per_task],
      ['cost_usd', numberField(plan.budgets, 'cost_usd'), options.config.brain.budget.max_cost_usd_per_task],
      ['seconds', numberField(plan.budgets, 'seconds'), options.config.orchestrator.budgets.max_seconds_per_task],
      ['pages', numberField(plan.budgets, 'pages'), options.config.orchestrator.budgets.max_pages],
      ['cases', numberField(plan.budgets, 'cases'), options.config.orchestrator.budgets.max_cases],
      ['writes', numberField(plan.budgets, 'writes'), options.config.orchestrator.budgets.max_writes],
    ];
    for (const [name, declared, max] of limits) {
      if (declared !== undefined && max !== undefined && declared > max) {
        errors.push({
          path: '$.budgets',
          code: 'plan_incomplete',
          message: `计划预算 ${name}=${declared} 超过配置上限 ${max}`,
        });
      }
    }
  }
  return { passed: errors.length === 0, errors };
}

export interface CaseStaticGateOptions {
  capabilityTable?: readonly string[];
}

function isWriteCase(candidate: TestCaseV1): boolean {
  return candidate.write === true || candidate.phase === 2 || candidate.read_only === false;
}

function isExpectedItemSource(value: unknown): boolean {
  if (!isRecord(value)) {
    return false;
  }
  return (
    typeof value.kind === 'string' &&
    value.kind.length > 0 &&
    typeof value.ref === 'string' &&
    value.ref.trim().length > 0
  );
}

/** G4 CaseStaticGate：Schema、动作白名单、预期来源/覆盖、空断言、写限制与清理声明。 */
export function evaluateCaseStaticGate(
  cases: readonly TestCaseV1[],
  plan: TestPlan,
  options: CaseStaticGateOptions = {},
): GateResult {
  const errors: GateIssue[] = [];
  if (cases.length === 0) {
    errors.push({ path: '$.cases', code: 'case_static_invalid', message: '用例集为空，无法进入执行' });
    return { passed: false, errors };
  }
  const pointIds = new Set((plan.test_points ?? []).map((point) => point.test_point_id));
  const planAllowsWrite = (plan.strategy?.phases ?? []).some(
    (phase) => phase.phase === 'write_sandbox',
  );
  const capabilityTable = options.capabilityTable ? new Set(options.capabilityTable) : undefined;
  const seenCaseIds = new Set<string>();
  cases.forEach((candidate, index) => {
    const basePath = `$.cases[${index}]`;
    const schema = validateWithSchema('test-case-v1', candidate);
    for (const error of schema.errors) {
      errors.push({
        path: `${basePath}${error.path.replace(/^\$/, '')}`,
        code: 'case_schema_invalid',
        message: error.message,
      });
    }
    const caseId = typeof candidate.id === 'string' ? candidate.id : `<${index}>`;
    if (seenCaseIds.has(caseId)) {
      errors.push({
        path: `${basePath}.id`,
        code: 'case_static_invalid',
        message: `用例 ID 重复：${caseId}`,
      });
    }
    seenCaseIds.add(caseId);

    const testPointIds = Array.isArray(candidate.test_point_ids) ? candidate.test_point_ids : [];
    if (testPointIds.length === 0) {
      errors.push({
        path: `${basePath}.test_point_ids`,
        code: 'case_unknown_test_point',
        message: `用例未声明测试点：${caseId}`,
      });
    }
    for (const pointId of testPointIds) {
      if (!pointIds.has(pointId)) {
        errors.push({
          path: `${basePath}.test_point_ids`,
          code: 'case_unknown_test_point',
          message: `用例引用了计划之外的测试点：${pointId}`,
        });
      }
    }

    const steps = Array.isArray(candidate.steps) ? candidate.steps : [];
    const seenStepIds = new Set<string>();
    const observedActions = new Set<string>();
    for (const step of steps) {
      const stepId = typeof step.id === 'string' ? step.id : '';
      if (stepId.length === 0) {
        errors.push({
          path: `${basePath}.steps`,
          code: 'case_static_invalid',
          message: `用例 ${caseId} 存在缺少 id 的步骤`,
        });
      } else if (seenStepIds.has(stepId)) {
        errors.push({
          path: `${basePath}.steps`,
          code: 'case_static_invalid',
          message: `用例 ${caseId} 步骤 ID 重复：${stepId}`,
        });
      }
      seenStepIds.add(stepId);
      const action = typeof step.action === 'string' ? step.action : '';
      if (!(CASE_ACTIONS as readonly string[]).includes(action)) {
        errors.push({
          path: `${basePath}.steps`,
          code: 'case_action_unsupported',
          message: `用例 ${caseId} 使用了当前阶段不可用动作：${action}`,
        });
      }
      if (OBSERVATION_ACTIONS.has(action)) {
        observedActions.add(action);
      }
    }
    if (observedActions.size === 0) {
      errors.push({
        path: `${basePath}.steps`,
        code: 'case_empty_assertion',
        message: `用例 ${caseId} 不含任何断言或观测动作`,
      });
    }

    const expectedItems = Array.isArray(candidate.expected_items) ? candidate.expected_items : [];
    if (expectedItems.length === 0) {
      errors.push({
        path: `${basePath}.expected_items`,
        code: 'case_expected_item_without_source',
        message: `用例 ${caseId} 缺少 expected_items`,
      });
    }
    for (const item of expectedItems) {
      if (!isExpectedItemSource(item.source)) {
        errors.push({
          path: `${basePath}.expected_items`,
          code: 'case_expected_item_without_source',
          message: `预期项缺少 source 或 ref：${String(item.id)}`,
        });
      }
      const evidenceTypes = Array.isArray(item.evidence_type) ? item.evidence_type : [];
      if (evidenceTypes.length === 0) {
        errors.push({
          path: `${basePath}.expected_items`,
          code: 'case_static_invalid',
          message: `预期项缺少 evidence_type：${String(item.id)}`,
        });
      } else if (item.criterion === 'machine' && !evidenceTypes.some((type) => type !== 'manual')) {
        errors.push({
          path: `${basePath}.expected_items`,
          code: 'case_static_invalid',
          message: `machine 预期项不能只依赖 manual 证据：${String(item.id)}`,
        });
      }
      if (item.criterion === 'machine') {
        const coveredBySteps = steps.some(
          (step) => Array.isArray(step.covers) && step.covers.includes(item.id),
        );
        const coveredByItem = Array.isArray(item.step_ids) && item.step_ids.length > 0;
        if (!coveredBySteps && !coveredByItem) {
          errors.push({
            path: `${basePath}.expected_items`,
            code: 'case_expected_item_uncovered',
            message: `machine 预期项未被任何断言/回读步骤覆盖：${String(item.id)}`,
          });
        }
      }
    }

    if (isWriteCase(candidate)) {
      if (!planAllowsWrite) {
        errors.push({
          path: `${basePath}.write`,
          code: 'case_write_not_allowed',
          message: `计划不含写阶段，不允许写用例：${caseId}`,
        });
      }
      const cleanupSteps = Array.isArray(candidate.cleanup?.steps) ? candidate.cleanup.steps : [];
      if (cleanupSteps.length === 0) {
        errors.push({
          path: `${basePath}.cleanup`,
          code: 'case_static_invalid',
          message: `写用例缺少清理/恢复步骤：${caseId}`,
        });
      }
    }
    if (capabilityTable) {
      for (const capability of candidate.requires ?? []) {
        if (!capabilityTable.has(capability)) {
          errors.push({
            path: `${basePath}.requires`,
            code: 'case_capability_unknown',
            message: `用例引用了未登记能力：${capability}`,
          });
        }
      }
    }
  });
  return { passed: errors.length === 0, errors };
}

export interface VerdictGateOptions {
  minCompleteness?: number;
  /** 与判定一一对应的运行结果；用于核对四态优先级与 blocked_by_category 统计自洽。 */
  runs?: readonly RunResult[];
}

/** G6 VerdictGate：四态、统计自洽、证据门禁公式、归因约束与四态判定规则。 */
export function evaluateVerdictGate(
  verdicts: readonly Verdict[],
  options: VerdictGateOptions = {},
): GateResult {
  const errors: GateIssue[] = [];
  const passReasons = new Set(['all_expected_items_verified']);
  const failReasons = new Set(['assertion_failed', 'step_failed']);
  const blockedReasons = new Set([
    'capability_missing',
    'blocked_environment',
    'blocked_data',
    'blocked_tool',
    'blocked_irreversible',
    'write_not_authorized',
    'dual_channel_conflict',
    'manual_review_required',
  ]);
  const unverifiedReasons = new Set([
    'expected_item_uncovered',
    'expected_item_manual_missing',
    'evidence_insufficient',
  ]);
  verdicts.forEach((verdict, index) => {
    const basePath = `$.verdicts[${index}]`;
    const schema = validateWithSchema('verdict', verdict);
    for (const error of schema.errors) {
      errors.push({
        path: `${basePath}${error.path.replace(/^\$/, '')}`,
        code: 'gate_failed',
        message: error.message,
      });
    }
    const items = Array.isArray(verdict.expected_items) ? verdict.expected_items : [];
    const verified = items.filter((item) => item.status === 'verified').length;
    const failed = items.filter((item) => item.status === 'failed').length;
    const unverified = items.filter((item) => item.status === 'unverified').length;
    const summary = verdict.summary;
    if (
      summary.total !== items.length ||
      summary.verified !== verified ||
      summary.failed !== failed ||
      summary.unverified !== unverified ||
      verified + failed + unverified !== items.length
    ) {
      errors.push({
        path: `${basePath}.summary`,
        code: 'gate_failed',
        message: `判定统计不自洽：${verdict.case_id}`,
      });
    }
    const run = options.runs?.find((candidate) => candidate.run_id === verdict.run_id);
    if (run?.summary.blocked_by_category !== undefined) {
      const blocked = run.summary.blocked ?? 0;
      if (!categoryCountsMatch(run.summary.blocked_by_category, blocked)) {
        errors.push({
          path: `${basePath}.summary`,
          code: 'gate_failed',
          message: `blocked_by_category 统计与 blocked 步骤数不一致：${verdict.case_id}`,
        });
      }
    }
    const gate = verdict.evidence_gate;
    if (gate?.formula_version !== 'evidence_gate@1') {
      errors.push({
        path: `${basePath}.evidence_gate`,
        code: 'gate_failed',
        message: `证据门禁公式版本不正确：${verdict.case_id}`,
      });
    } else {
      const expectedCompleteness =
        gate.required === 0 ? 1 : gate.present / gate.required;
      if (
        gate.present > gate.required ||
        Math.abs(gate.completeness - expectedCompleteness) > 1e-3
      ) {
        errors.push({
          path: `${basePath}.evidence_gate`,
          code: 'gate_failed',
          message: `证据门禁数值不自洽：${verdict.case_id}`,
        });
      }
    }
    const overridden =
      typeof verdict.overridden_by?.by === 'string' &&
      verdict.overridden_by.by.trim().length > 0 &&
      typeof verdict.overridden_by?.reason === 'string' &&
      verdict.overridden_by.reason.trim().length > 0;
    const contradictions = Array.isArray(verdict.contradictions) ? verdict.contradictions : [];
    if (contradictions.length > 0 && !overridden) {
      if (verdict.status !== 'blocked' || verdict.reason_code !== 'dual_channel_conflict') {
        errors.push({
          path: `${basePath}.contradictions`,
          code: 'gate_failed',
          message: `存在双路判定冲突但未收敛为 blocked/dual_channel_conflict：${verdict.case_id}`,
        });
      }
      if (verdict.status === 'pass') {
        errors.push({
          path: `${basePath}.status`,
          code: 'evidence_insufficient',
          message: `存在双路判定冲突却判定为 pass：${verdict.case_id}`,
        });
      }
    }
    if (verdict.status === 'pass' || verdict.status === 'unverified') {
      if (verdict.attribution !== null || verdict.triage_source !== 'none') {
        errors.push({
          path: `${basePath}.attribution`,
          code: 'gate_failed',
          message: `pass/unverified 必须无归因：${verdict.case_id}`,
        });
      }
    }
    const threshold = options.minCompleteness;
    const belowThreshold =
      gate !== undefined &&
      gate.required > 0 &&
      typeof threshold === 'number' &&
      gate.completeness < threshold;
    if (verdict.status === 'pass') {
      if (!overridden) {
        if (!passReasons.has(verdict.reason_code)) {
          errors.push({
            path: `${basePath}.reason_code`,
            code: 'gate_failed',
            message: `pass 的 reason_code 必须为 all_expected_items_verified：${verdict.case_id}`,
          });
        }
        if (items.some((item) => item.status !== 'verified')) {
          errors.push({
            path: `${basePath}.expected_items`,
            code: 'evidence_insufficient',
            message: `pass 必须所有预期项 verified：${verdict.case_id}`,
          });
        }
        if (run && run.status !== 'passed') {
          errors.push({
            path: `${basePath}.status`,
            code: 'evidence_insufficient',
            message: `RunResult.status=${run.status} 却判定为 pass：${verdict.case_id}`,
          });
        }
        if (!gate?.passed || belowThreshold) {
          errors.push({
            path: `${basePath}.evidence_gate`,
            code: 'evidence_insufficient',
            message: `证据门禁未通过却判定为 pass：${verdict.case_id}`,
          });
        }
      }
    } else if (verdict.status === 'fail') {
      if (!overridden) {
        const hasFailedEvidence =
          failed > 0 ||
          (run !== undefined &&
            (run.status === 'failed' ||
              (run.steps ?? []).some((step) => step.status === 'failed'))) ||
          items.some((item) =>
            (Array.isArray(item.assertions) ? item.assertions : []).some(
              (assertion) =>
                typeof assertion === 'object' &&
                assertion !== null &&
                (assertion as Record<string, unknown>).passed === false,
            ),
          );
        if (!failReasons.has(verdict.reason_code)) {
          errors.push({
            path: `${basePath}.reason_code`,
            code: 'gate_failed',
            message: `fail 的 reason_code 必须为 assertion_failed 或 step_failed：${verdict.case_id}`,
          });
        }
        if (!hasFailedEvidence) {
          errors.push({
            path: `${basePath}.expected_items`,
            code: 'gate_failed',
            message: `fail 必须存在失败预期项、失败断言或失败步骤：${verdict.case_id}`,
          });
        }
      }
    } else if (verdict.status === 'blocked') {
      if (!overridden && !blockedReasons.has(verdict.reason_code)) {
        errors.push({
          path: `${basePath}.reason_code`,
          code: 'gate_failed',
          message: `blocked 的 reason_code 不属于阻塞原因集合：${verdict.case_id}`,
        });
      }
      if (
        !overridden &&
        run !== undefined &&
        run.status === 'passed' &&
        (run.blockers ?? []).length === 0 &&
        contradictions.length === 0
      ) {
        errors.push({
          path: `${basePath}.status`,
          code: 'gate_failed',
          message: `RunResult 无阻塞却判定为 blocked：${verdict.case_id}`,
        });
      }
    } else if (verdict.status === 'unverified' && !overridden) {
      if (run && run.status !== 'passed') {
        errors.push({
          path: `${basePath}.status`,
          code: 'gate_failed',
          message: `RunResult.status=${run.status} 却判定为 unverified：${verdict.case_id}`,
        });
      }
      if (!unverifiedReasons.has(verdict.reason_code)) {
        errors.push({
          path: `${basePath}.reason_code`,
          code: 'gate_failed',
          message: `unverified 的 reason_code 不属于未核验原因集合：${verdict.case_id}`,
        });
      }
      if (gate?.passed === true && unverified === 0) {
        errors.push({
          path: `${basePath}.expected_items`,
          code: 'gate_failed',
          message: `unverified 必须存在未核验预期项或证据门禁未通过：${verdict.case_id}`,
        });
      }
      if (verdict.reason_code === 'evidence_insufficient' && gate?.passed === true) {
        errors.push({
          path: `${basePath}.reason_code`,
          code: 'gate_failed',
          message: `evidence_insufficient 与证据门禁通过不一致：${verdict.case_id}`,
        });
      }
      if (
        verdict.reason_code === 'expected_item_manual_missing' &&
        !items.some((item) => item.criterion === 'manual' && item.status === 'unverified')
      ) {
        errors.push({
          path: `${basePath}.reason_code`,
          code: 'gate_failed',
          message: `expected_item_manual_missing 缺少未核验的人工预期项：${verdict.case_id}`,
        });
      }
    }
  });
  return { passed: errors.length === 0, errors };
}

export function summarizeGateErrors(errors: readonly GateIssue[]): string {
  return errors
    .slice(0, 5)
    .map((error) => `${error.code}: ${error.message}`)
    .join('；');
}

export function gateFailureError(
  gateId: GateId,
  errors: readonly GateIssue[],
  reasonCode: string,
  extra: Record<string, unknown> = {},
): V1Error {
  const def = GATE_DEFS[gateId];
  return new V1Error('BLOCKED', `${def.name} 未通过：${summarizeGateErrors(errors)}`, {
    reasonCode: reasonCode as never,
    hint: '按 details.errors 修复后重试；门禁未通过不得继续推进任务',
    details: { gate_id: def.gate_id, gate_name: def.name, errors, ...extra },
  });
}
