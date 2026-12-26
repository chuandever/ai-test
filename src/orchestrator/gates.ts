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
import { validateCasesStatic, type StaticValidateOptions } from '../design/staticValidate.js';
import { validateTestPlan } from '../plan/planValidator.js';
import type { CapabilityTableEntry } from '../plan/capability.js';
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
  capabilityTableEntries?: readonly CapabilityTableEntry[];
}

/** G3 PlanGate：复用计划校验器的验收标准覆盖、oracle 来源、引用闭合、能力与预算上限。 */
export function evaluatePlanGate(plan: TestPlan, options: PlanGateOptions = {}): GateResult {
  const result = validateTestPlan(plan, {
    acceptanceCriteria: options.acceptanceCriteria,
    config: options.config,
    capabilityTable: options.capabilityTable,
    capabilityTableEntries: options.capabilityTableEntries,
  });
  return {
    passed: result.valid,
    errors: result.errors.map((error) => ({
      path: error.path,
      code: error.code,
      message: error.message,
    })),
  };
}

export type CaseStaticGateOptions = StaticValidateOptions;

/** G4 CaseStaticGate：Schema、动作白名单、预期来源/覆盖、空断言、证据绑定、能力声明与写限制。 */
export function evaluateCaseStaticGate(
  cases: readonly TestCaseV1[],
  plan: TestPlan,
  options: CaseStaticGateOptions = {},
): GateResult {
  return validateCasesStatic(cases, plan, options);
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
