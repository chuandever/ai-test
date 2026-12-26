import YAML from 'yaml';

import { canonicalJson, sha256Hex, validateWithSchema } from '../contracts/loader.js';
import type { ConfigV1, InputBundle, SystemModel, TestPlan } from '../contracts/types.js';
import { capabilityAvailability, registeredCapabilityNames, type CapabilityTableEntry } from './capability.js';
import { isExcludedTestPoint } from './coverage.js';
import { executionModeAllowsWrite } from './risk.js';

export type PlanErrorCode =
  | 'plan_uncovered_acceptance_criterion'
  | 'plan_missing_oracle'
  | 'plan_invalid_ref'
  | 'plan_write_out_of_phase'
  | 'plan_incomplete';

export interface PlanValidationError {
  path: string;
  code: PlanErrorCode;
  message: string;
}

export interface PlanValidationResult {
  valid: boolean;
  errors: PlanValidationError[];
}

export interface PlanValidationOptions {
  taskId?: string;
  bundle?: InputBundle;
  model?: SystemModel;
  acceptanceCriteria?: readonly string[];
  config?: ConfigV1;
  capabilityTable?: readonly string[];
  capabilityTableEntries?: readonly CapabilityTableEntry[];
  expectedModelHash?: string;
}

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((item): item is string => typeof item === 'string' && item.length > 0);
}

function idSetFrom(model: SystemModel | undefined, key: string, idKey: string): Set<string> {
  const raw = model ? (model as unknown as JsonRecord)[key] : undefined;
  const ids = new Set<string>();
  if (!Array.isArray(raw)) {
    return ids;
  }
  for (const item of raw) {
    if (isRecord(item) && typeof item[idKey] === 'string') {
      ids.add(item[idKey] as string);
    }
  }
  return ids;
}

function sourceRefIds(raw: unknown): Set<string> {
  const ids = new Set<string>();
  if (!Array.isArray(raw)) {
    return ids;
  }
  for (const item of raw) {
    if (isRecord(item) && typeof item.ref_id === 'string') {
      ids.add(item.ref_id);
    }
  }
  return ids;
}

/** 旧用例材料可证明的 oracle 来源引用（legacy_case:<case_id>）。 */
function collectLegacyMaterialOracleRefs(bundle: InputBundle | undefined): Set<string> {
  const refs = new Set<string>();
  for (const material of bundle?.materials ?? []) {
    if (material.kind !== 'legacy_case') {
      continue;
    }
    const structuredRef = material.extracted?.structured_ref;
    if (typeof structuredRef === 'string' && structuredRef.startsWith('legacy_case:')) {
      refs.add(structuredRef);
    }
    const text = material.extracted?.text;
    if (typeof text !== 'string' || text.trim().length === 0) {
      continue;
    }
    try {
      const parsed = YAML.parse(text) as unknown;
      if (isRecord(parsed) && typeof parsed.id === 'string' && parsed.id.length > 0) {
        refs.add(`legacy_case:${parsed.id}`);
      }
    } catch {
      // 旧用例材料无法解析时由设计阶段记录缺口，此处不补充来源。
    }
  }
  return refs;
}

export function computeModelHash(model: SystemModel | undefined): string {
  return `sha256:${sha256Hex(canonicalJson(model ?? {}))}`;
}

function schemaErrorsFor(plan: unknown): PlanValidationError[] {
  const result = validateWithSchema('test-plan', plan);
  return result.errors.map((error) => ({
    path: error.path,
    code: 'plan_incomplete' as const,
    message: error.message,
  }));
}

/**
 * 校验测试计划不变量：验收标准覆盖、oracle 来源、引用闭合、写阶段约束、
 * 能力与预算上限。只校验调用方给出上下文的维度，便于独立复用。
 */
export function validateTestPlan(
  plan: TestPlan,
  options: PlanValidationOptions = {},
): PlanValidationResult {
  const errors: PlanValidationError[] = schemaErrorsFor(plan);
  if (!isRecord(plan)) {
    return { valid: false, errors };
  }

  if (typeof plan.plan_id !== 'string' || !/^plan-[A-Za-z0-9._-]+$/.test(plan.plan_id)) {
    errors.push({
      path: '$.plan_id',
      code: 'plan_incomplete',
      message: `plan_id 不合法：${String(plan.plan_id)}`,
    });
  }
  if (options.taskId !== undefined && plan.task_id !== options.taskId) {
    errors.push({
      path: '$.task_id',
      code: 'plan_incomplete',
      message: `计划 task_id 与当前任务不一致：${String(plan.task_id)}`,
    });
  }
  if (options.model?.model_id !== undefined && plan.system_model_id !== options.model.model_id) {
    errors.push({
      path: '$.system_model_id',
      code: 'plan_invalid_ref',
      message: `计划 system_model_id 与当前模型不一致：${String(plan.system_model_id)}`,
    });
  }
  const expectedModelHash = options.expectedModelHash ?? (options.model ? computeModelHash(options.model) : undefined);
  if (expectedModelHash !== undefined && plan.model_hash !== expectedModelHash) {
    errors.push({
      path: '$.model_hash',
      code: 'plan_invalid_ref',
      message: '计划 model_hash 与当前系统模型不一致',
    });
  }

  const points = Array.isArray(plan.test_points) ? plan.test_points : [];
  const acceptanceCriteria = options.acceptanceCriteria ??
    (options.bundle?.task?.acceptance_criteria ?? []).map((item) => item.id);
  const acIds = new Set(acceptanceCriteria);
  const acTexts = new Map<string, string>();
  for (const criterion of options.bundle?.task?.acceptance_criteria ?? []) {
    acTexts.set(criterion.id, criterion.text ?? '');
  }
  const outOfScopeTexts: string[] = [];
  for (const entry of plan.scope?.out_of_scope ?? []) {
    if (isRecord(entry)) {
      if (typeof entry.item === 'string') outOfScopeTexts.push(entry.item);
      if (typeof entry.reason === 'string') outOfScopeTexts.push(entry.reason);
    } else if (typeof entry === 'string') {
      outOfScopeTexts.push(entry);
    }
  }
  const isExcused = (criterionId: string): boolean => {
    const text = acTexts.get(criterionId) ?? '';
    return outOfScopeTexts.some(
      (entry) => entry.includes(criterionId) || (text.length > 0 && entry.includes(text)),
    );
  };

  const phaseEntries = Array.isArray(plan.strategy?.phases) ? plan.strategy.phases : [];
  const writePointIds = new Set<string>();
  const nonWritePointIds = new Set<string>();
  const phasePointIds = new Set<string>();
  const seenPoints = new Set<string>();
  const coveredCriteria = new Set<string>();

  phaseEntries.forEach((phase, phaseIndex) => {
    const ids = asStringArray(phase?.test_point_ids);
    for (const pointId of ids) {
      phasePointIds.add(pointId);
      if (phase?.phase === 'write_sandbox') {
        writePointIds.add(pointId);
      } else {
        nonWritePointIds.add(pointId);
      }
    }
    if (!isRecord(phase) || typeof phase.phase !== 'string') {
      errors.push({
        path: `$.strategy.phases[${phaseIndex}]`,
        code: 'plan_incomplete',
        message: '阶段缺少 phase 或 test_point_ids',
      });
    }
  });

  const pointIds = new Set<string>();
  points.forEach((point, index) => {
    const base = `$.test_points[${index}]`;
    const pointId = point.test_point_id;
    if (typeof pointId !== 'string' || pointId.length === 0) {
      errors.push({ path: `${base}.test_point_id`, code: 'plan_incomplete', message: '测试点缺少 test_point_id' });
      return;
    }
    if (seenPoints.has(pointId)) {
      errors.push({ path: `${base}.test_point_id`, code: 'plan_incomplete', message: `测试点 ID 重复：${pointId}` });
    }
    seenPoints.add(pointId);
    pointIds.add(pointId);

    if (
      !Number.isInteger(point.risk_score) ||
      point.risk_score < 1 ||
      point.risk_score > 25
    ) {
      errors.push({
        path: `${base}.risk_score`,
        code: 'plan_incomplete',
        message: `测试点风险分必须在 1–25：${pointId}`,
      });
    }

    const excludedPoint = isExcludedTestPoint(point);
    const acIdsOfPoint = Array.isArray(point.acceptance_criterion_ids)
      ? point.acceptance_criterion_ids
      : [];
    for (const acId of acIdsOfPoint) {
      if (options.bundle && acIds.size > 0 && !acIds.has(acId)) {
        errors.push({
          path: `${base}.acceptance_criterion_ids`,
          code: 'plan_invalid_ref',
          message: `验收标准不存在：${acId}`,
        });
      }
      if (!excludedPoint) {
        coveredCriteria.add(acId);
      }
    }

    const oracle = point.oracle;
    const oracleRefs = asStringArray(oracle?.source_refs);
    if (!isRecord(oracle) || oracleRefs.length === 0) {
      errors.push({
        path: `${base}.oracle`,
        code: 'plan_missing_oracle',
        message: `测试点缺少 oracle 来源：${pointId}`,
      });
    }

    const model = options.model;
    if (model) {
      const entityRefs: Array<[keyof typeof point, Set<string>, string]> = [
        ['page_ids', idSetFrom(model, 'pages', 'page_id'), '页面'],
        ['field_ids', idSetFrom(model, 'fields', 'field_id'), '字段'],
        ['rule_ids', idSetFrom(model, 'rules', 'rule_id'), '规则'],
        ['permission_ids', idSetFrom(model, 'permissions', 'permission_id'), '权限'],
        ['interface_ids', idSetFrom(model, 'interfaces', 'interface_id'), '接口'],
      ];
      for (const [field, allowed, label] of entityRefs) {
        for (const ref of asStringArray((point as unknown as JsonRecord)[field as string])) {
          if (!allowed.has(ref)) {
            errors.push({
              path: `${base}.${String(field)}`,
              code: 'plan_invalid_ref',
              message: `${label}引用不存在：${ref}`,
            });
          }
        }
      }
    }

    if (point.needs_write === true && !excludedPoint) {
      if (!writePointIds.has(pointId) || nonWritePointIds.has(pointId)) {
        errors.push({
          path: `${base}.needs_write`,
          code: 'plan_write_out_of_phase',
          message: `写测试点只能出现在 write_sandbox 阶段：${pointId}`,
        });
      }
      if (options.bundle && !executionModeAllowsWrite(options.bundle)) {
        errors.push({
          path: `${base}.needs_write`,
          code: 'plan_write_out_of_phase',
          message: `执行模式为只读，不允许写测试点：${pointId}`,
        });
      }
    }

    if (excludedPoint && phasePointIds.has(pointId)) {
      errors.push({
        path: `${base}.test_point_id`,
        code: 'plan_invalid_ref',
        message: `被排除的测试点不能出现在执行阶段：${pointId}`,
      });
    }
    if (!phasePointIds.has(pointId) && !excludedPoint) {
      errors.push({
        path: `${base}.test_point_id`,
        code: 'plan_incomplete',
        message: `测试点未归入任何执行阶段：${pointId}`,
      });
    }
  });

  for (const pointId of phasePointIds) {
    if (!pointIds.has(pointId)) {
      errors.push({
        path: '$.strategy.phases',
        code: 'plan_invalid_ref',
        message: `阶段引用了不存在的测试点：${pointId}`,
      });
    }
  }
  if (options.bundle && !executionModeAllowsWrite(options.bundle) && writePointIds.size > 0) {
    errors.push({
      path: '$.strategy.phases',
      code: 'plan_write_out_of_phase',
      message: '执行模式为只读，不允许声明 write_sandbox 阶段',
    });
  }

  // 验收标准覆盖：每条未被 out_of_scope 说明的标准至少由 1 个测试点覆盖。
  if (acceptanceCriteria.length > 0) {
    for (const criterionId of acceptanceCriteria) {
      if (coveredCriteria.has(criterionId) || isExcused(criterionId)) {
        continue;
      }
      errors.push({
        path: '$.test_points',
        code: 'plan_uncovered_acceptance_criterion',
        message: `验收标准未被测试点覆盖：${criterionId}`,
      });
    }
  }

  // oracle 来源闭合：模型来源 ∪ 输入材料可证明的旧用例来源；不接受计划中 Brain 自报的任意来源。
  const modelSourceIds = sourceRefIds(options.model?.sources);
  const legacyOracleRefs = collectLegacyMaterialOracleRefs(options.bundle);
  const allowedOracleRefs = new Set([...modelSourceIds, ...legacyOracleRefs]);
  if (options.model !== undefined && allowedOracleRefs.size > 0) {
    for (const point of points) {
      for (const ref of asStringArray(point.oracle?.source_refs)) {
        if (!allowedOracleRefs.has(ref)) {
          errors.push({
            path: `$.test_points[${point.test_point_id}].oracle.source_refs`,
            code: 'plan_invalid_ref',
            message: `oracle 来源不存在：${ref}`,
          });
        }
      }
    }
  }

  const capabilityEntries = new Map<string, CapabilityTableEntry>();
  for (const entry of options.capabilityTableEntries ?? []) {
    capabilityEntries.set(entry.capability, entry);
  }
  const capabilityTable = new Set([
    ...registeredCapabilityNames(),
    ...(options.capabilityTable ?? []),
    ...capabilityEntries.keys(),
  ]);
  const capabilityTruth = (capability: string): boolean | undefined => {
    const entry = capabilityEntries.get(capability);
    if (entry !== undefined) {
      return entry.available;
    }
    return capabilityAvailability(capability);
  };
  const capabilityPlanRaw = isRecord(plan.capability_plan) ? plan.capability_plan.required : undefined;
  if (Array.isArray(capabilityPlanRaw)) {
    capabilityPlanRaw.forEach((entry, index) => {
      const base = `$.capability_plan.required[${index}]`;
      if (!isRecord(entry) || typeof entry.capability !== 'string') {
        errors.push({ path: base, code: 'plan_incomplete', message: '能力计划条目缺少 capability' });
        return;
      }
      const capability = entry.capability;
      if (!capabilityTable.has(capability)) {
        errors.push({
          path: `${base}.capability`,
          code: 'plan_invalid_ref',
          message: `能力不在能力表中：${capability}`,
        });
      }
      const truth = capabilityTruth(capability);
      if (truth !== undefined && entry.available !== truth) {
        errors.push({
          path: `${base}.available`,
          code: 'plan_invalid_ref',
          message: `能力计划 available 与能力表不一致：${capability}`,
        });
      }
      for (const pointId of asStringArray(entry.test_point_ids)) {
        if (!pointIds.has(pointId)) {
          errors.push({
            path: `${base}.test_point_ids`,
            code: 'plan_invalid_ref',
            message: `能力计划引用了不存在的测试点：${pointId}`,
          });
        }
      }
    });
  }

  for (const point of points) {
    for (const capability of asStringArray(point.capability_requirements)) {
      if (!capabilityTable.has(capability)) {
        errors.push({
          path: `$.test_points[${point.test_point_id}].capability_requirements`,
          code: 'plan_invalid_ref',
          message: `测试点引用了能力表之外的能力：${capability}`,
        });
      } else if (capabilityTruth(capability) === false) {
        errors.push({
          path: `$.test_points[${point.test_point_id}].capability_requirements`,
          code: 'plan_invalid_ref',
          message: `测试点引用了当前不可用的能力：${capability}`,
        });
      }
    }
  }

  // 覆盖目标：验收标准目标不低于 0.9；提供输入验收标准时，范围内标准必须有覆盖目标。
  if (Array.isArray(plan.coverage_targets)) {
    const targetRefs = new Set<string>();
    plan.coverage_targets.forEach((target, index) => {
      if (!isRecord(target)) {
        return;
      }
      if (target.dimension === 'acceptance_criterion' && typeof target.target_ref === 'string') {
        targetRefs.add(target.target_ref);
        if (options.bundle && acIds.size > 0 && !acIds.has(target.target_ref)) {
          errors.push({
            path: `$.coverage_targets[${index}].target_ref`,
            code: 'plan_invalid_ref',
            message: `覆盖目标引用了不存在的验收标准：${target.target_ref}`,
          });
        }
        if (typeof target.target === 'number' && target.target < 0.9) {
          errors.push({
            path: `$.coverage_targets[${index}].target`,
            code: 'plan_incomplete',
            message: `验收标准覆盖目标必须不小于 0.9：${target.target_ref}`,
          });
        }
      }
    });
    if (options.bundle) {
      for (const criterionId of acceptanceCriteria) {
        if (!isExcused(criterionId) && !targetRefs.has(criterionId)) {
          errors.push({
            path: '$.coverage_targets',
            code: 'plan_incomplete',
            message: `缺少验收标准的覆盖目标：${criterionId}`,
          });
        }
      }
    }
  }

  if (options.config) {
    const limits: Array<[string, unknown, number]> = [
      ['brain_calls', plan.budgets?.brain_calls, options.config.brain.budget.max_calls_per_task],
      ['tokens', plan.budgets?.tokens, options.config.brain.budget.max_tokens_per_task],
      ['cost_usd', plan.budgets?.cost_usd, options.config.brain.budget.max_cost_usd_per_task],
      ['seconds', plan.budgets?.seconds, options.config.orchestrator.budgets.max_seconds_per_task],
      ['pages', plan.budgets?.pages, options.config.orchestrator.budgets.max_pages],
      ['cases', plan.budgets?.cases, options.config.orchestrator.budgets.max_cases],
      ['writes', plan.budgets?.writes, options.config.orchestrator.budgets.max_writes],
    ];
    for (const [name, declared, max] of limits) {
      if (typeof declared === 'number' && Number.isFinite(declared) && declared > max) {
        errors.push({
          path: '$.budgets',
          code: 'plan_incomplete',
          message: `计划预算 ${name}=${declared} 超过配置上限 ${max}`,
        });
      }
    }
  }

  return { valid: errors.length === 0, errors };
}
