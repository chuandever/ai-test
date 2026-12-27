import { capabilityProblems, loadCapabilities } from '../core/capability.js';
import {
  capabilityStepTemplateRoots,
  validateCapabilityStepExpect,
  validateCapabilityStepInput,
  validateCapabilityStepTemplates,
  type CapabilityStepRuleIssue,
} from '../core/capabilityStepRules.js';
import { ALLOWED_WRITE_EVIDENCE_TYPES } from '../core/evidenceTypeRules.js';
import { sha256File } from '../core/fsx.js';
import type {
  CapabilityCheckSpec,
  CapabilityLoadResult,
  CapabilitySpec,
  EnvironmentSpec,
  ExpectRejectionSpec,
  LoadedProject,
  WritePlan,
  WritePlanStep,
} from '../types.js';

export interface WriteCaseCompileError {
  path: string;
  code: string;
  message: string;
  /** 能力相关错误关联的能力 ID；供编排层映射为 capability_missing:<id>。 */
  capability?: string;
}

export interface WriteCaseCompileOutcomeFailure {
  ok: false;
  reasonCode: 'case_static_invalid' | 'capability_missing' | 'out_of_phase_write' | 'write_approval_required';
  message: string;
  details?: Record<string, unknown>;
}

/** 把编译器错误清单收敛为编排层预检阻塞描述；能力类错误统一映射为 capability_missing。 */
export function compileFailureToOutcome(
  errors: WriteCaseCompileError[],
): WriteCaseCompileOutcomeFailure {
  const capabilityError = errors.find(
    (error) => error.code === 'case_capability_unknown' || error.code.startsWith('capability_missing:'),
  );
  if (capabilityError) {
    const fromCode = capabilityError.code.startsWith('capability_missing:')
      ? capabilityError.code.slice('capability_missing:'.length)
      : undefined;
    const capability = capabilityError.capability ?? (fromCode && fromCode.length > 0 ? fromCode : undefined);
    return {
      ok: false,
      reasonCode: 'capability_missing',
      message: capabilityError.message,
      ...(capability ? { details: { capability } } : {}),
    };
  }
  return {
    ok: false,
    reasonCode: 'case_static_invalid',
    message: errors.map((error) => `${error.path}: ${error.message}`).join('；') || '写用例编译失败',
  };
}

export interface WriteCaseCapabilityHash {
  capability_id: string;
  sha256: string;
}

export interface WriteCaseCompileSuccess {
  ok: true;
  plan: WritePlan;
  capabilityIds: string[];
  capabilityHashes: WriteCaseCapabilityHash[];
}

export interface WriteCaseCompileFailure {
  ok: false;
  errors: WriteCaseCompileError[];
}

export type WriteCaseCompileResult = WriteCaseCompileSuccess | WriteCaseCompileFailure;

export interface WriteCaseStepRecord {
  id?: unknown;
  action?: unknown;
  capability?: unknown;
  handle?: unknown;
  input?: unknown;
  expect?: unknown;
  expect_rejection?: unknown;
  idempotency_key?: unknown;
  [key: string]: unknown;
}

export interface WriteCaseDefinitionInput {
  id: string;
  title: string;
  description?: string;
  read_only?: boolean;
  write?: boolean;
  phase?: 1 | 2;
  steps: Array<Record<string, unknown>>;
  cleanup?: unknown;
  [key: string]: unknown;
}

export interface CompileWriteCaseInput {
  definition: WriteCaseDefinitionInput;
  project: LoadedProject;
  environment: EnvironmentSpec;
  taskId?: string;
  now?: () => Date;
}

const HANDLE_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
const RESERVED_HANDLES = new Set(['input', 'result', 'before', 'run', 'env', 'project']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function asNonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function pushError(
  errors: WriteCaseCompileError[],
  path: string,
  code: string,
  message: string,
  capability?: string,
): void {
  errors.push({ path, code, message, ...(capability ? { capability } : {}) });
}

function pushRuleIssues(errors: WriteCaseCompileError[], issues: CapabilityStepRuleIssue[]): void {
  for (const issue of issues) {
    errors.push({ path: issue.path, code: issue.code, message: issue.message });
  }
}

function validateTemplates(
  value: unknown,
  path: string,
  allowedHandles: ReadonlySet<string>,
  errors: WriteCaseCompileError[],
): void {
  pushRuleIssues(errors, validateCapabilityStepTemplates(value, path, allowedHandles));
}

function parseExpectRejection(
  value: unknown,
  path: string,
  errors: WriteCaseCompileError[],
): ExpectRejectionSpec | undefined {
  if (!isRecord(value)) {
    pushError(errors, path, 'case_static_invalid', 'expect_rejection 必须是对象');
    return undefined;
  }
  const status = value.status;
  if (
    !Array.isArray(status) ||
    status.length === 0 ||
    status.some(
      (code) => typeof code !== 'number' || !Number.isInteger(code) || code < 400 || code > 499,
    )
  ) {
    pushError(errors, path, 'case_static_invalid', 'expect_rejection.status 必须是非空数组且每项为 400–499 整数');
    return undefined;
  }
  const bodyContains = value.body_contains;
  if (bodyContains !== undefined && asNonEmptyString(bodyContains) === undefined) {
    pushError(errors, `${path}.body_contains`, 'case_static_invalid', 'expect_rejection.body_contains 必须是非空字符串');
    return undefined;
  }
  return {
    status: [...(status as number[])],
    ...(bodyContains !== undefined ? { body_contains: bodyContains as string } : {}),
  };
}

function validateCapabilityInput(
  capability: CapabilitySpec,
  rawInput: unknown,
  path: string,
  errors: WriteCaseCompileError[],
): Record<string, unknown> {
  pushRuleIssues(errors, validateCapabilityStepInput(capability.inputs, capability.id, rawInput, path));
  return isRecord(rawInput) ? structuredClone(rawInput) : {};
}

function resolveCapability(
  loaded: CapabilityLoadResult,
  capabilityId: string,
  path: string,
  errors: WriteCaseCompileError[],
): CapabilitySpec | undefined {
  const capability = loaded.capabilities.get(capabilityId);
  if (!capability) {
    pushError(errors, path, 'case_capability_unknown', `引用了未登记能力：${capabilityId}`, capabilityId);
    return undefined;
  }
  const problems = capabilityProblems(capability);
  if (problems.length > 0) {
    pushError(
      errors,
      path,
      `capability_missing:${capabilityId}`,
      `能力定义不可用：${capabilityId}：${problems.join('；')}`,
      capabilityId,
    );
    return undefined;
  }
  return capability;
}

function parseStepExpect(
  rawExpect: unknown,
  path: string,
  errors: WriteCaseCompileError[],
): CapabilityCheckSpec | undefined {
  if (rawExpect === undefined) {
    return undefined;
  }
  const validation = validateCapabilityStepExpect(rawExpect, path);
  pushRuleIssues(errors, validation.issues);
  return validation.check;
}

function normalizeDefinitionCleanup(
  definition: WriteCaseDefinitionInput,
  errors: WriteCaseCompileError[],
): { alwaysRun: boolean; steps: unknown[] } {
  const cleanup = definition.cleanup;
  if (!isRecord(cleanup)) {
    pushError(errors, 'cleanup', 'case_static_invalid', '写用例缺少 cleanup 声明');
    return { alwaysRun: false, steps: [] };
  }
  if (cleanup.always_run !== true) {
    pushError(errors, 'cleanup.always_run', 'case_static_invalid', '写用例 cleanup.always_run 必须为 true');
  }
  const steps = Array.isArray(cleanup.steps) ? cleanup.steps : [];
  if (!Array.isArray(cleanup.steps) || steps.length === 0) {
    pushError(errors, 'cleanup.steps', 'case_static_invalid', '写用例 cleanup.steps 必须是非空数组');
  }
  return { alwaysRun: cleanup.always_run === true, steps };
}

export function compileWriteCase(input: CompileWriteCaseInput): WriteCaseCompileResult {
  const { definition, project, environment } = input;
  const errors: WriteCaseCompileError[] = [];
  const declaredWrite =
    definition.write === true ||
    definition.phase === 2 ||
    definition.read_only === false ||
    (Array.isArray(definition.steps) && definition.steps.some((step) => step.write === true));
  if (!declaredWrite) {
    pushError(errors, 'write', 'case_static_invalid', '用例不是写用例，无法编译写计划');
    return { ok: false, errors };
  }
  const mainSteps = Array.isArray(definition.steps) ? definition.steps : [];
  if (mainSteps.length === 0) {
    pushError(errors, 'steps', 'case_static_invalid', '写用例 steps 必须是非空数组');
  }
  const cleanup = normalizeDefinitionCleanup(definition, errors);

  const loaded = loadCapabilities(project);
  const seenIds = new Set<string>();
  const declaredHandles = new Set<string>();
  const handleCapability = new Map<string, string>();
  const capabilityIds = new Set<string>();
  const planSteps: WritePlanStep[] = [];
  const cleanupPlanSteps: WritePlanStep[] = [];
  const cleanupHandles = new Set<string>();
  const writeScopes = new Set<string>();
  const mainStepIndexById = new Map<string, number>();
  const conditionalHandles = new Set<string>();
  let firstExpectRejectionIndex = -1;
  let validCleanupReadbacks = 0;

  const registerStepId = (rawId: unknown, path: string): string | undefined => {
    const stepId = asNonEmptyString(rawId);
    if (!stepId) {
      pushError(errors, `${path}.id`, 'case_static_invalid', '能力步骤缺少 id');
      return undefined;
    }
    if (seenIds.has(stepId)) {
      pushError(errors, `${path}.id`, 'case_static_invalid', `步骤 id 重复：${stepId}`);
      return undefined;
    }
    seenIds.add(stepId);
    return stepId;
  };

  mainSteps.forEach((rawStep, index) => {
    const path = `steps[${index}]`;
    const step = isRecord(rawStep) ? rawStep : undefined;
    if (!step) {
      pushError(errors, path, 'case_static_invalid', '步骤必须是对象');
      return;
    }
    const stepId = registerStepId(step.id, path) ?? `steps[${index}]`;
    mainStepIndexById.set(stepId, index);
    if (step.expect_rejection !== undefined) {
      if (firstExpectRejectionIndex < 0) {
        firstExpectRejectionIndex = index;
      }
      const conditionalHandle = asNonEmptyString(step.handle);
      if (conditionalHandle) {
        conditionalHandles.add(conditionalHandle);
      }
    }
    const action = asNonEmptyString(step.action);
    if (action !== 'seed_data') {
      pushError(errors, `${path}.action`, 'case_static_invalid', `写用例 steps 只允许 seed_data：${String(step.action)}`);
      return;
    }
    const capabilityId = asNonEmptyString(step.capability);
    if (!capabilityId) {
      pushError(errors, `${path}.capability`, 'case_static_invalid', `写用例 seed_data 步骤缺少 capability：${stepId}`);
      return;
    }
    capabilityIds.add(capabilityId);
    const capability = resolveCapability(loaded, capabilityId, `${path}.capability`, errors);
    const input = capability ? validateCapabilityInput(capability, step.input, `${path}.input`, errors) : {};
    validateTemplates(step.input, `${path}.input`, declaredHandles, errors);
    validateTemplates(step.expect, `${path}.expect`, declaredHandles, errors);
    validateTemplates(step.idempotency_key, `${path}.idempotency_key`, declaredHandles, errors);
    if (step.idempotency_key !== undefined && asNonEmptyString(step.idempotency_key) === undefined) {
      pushError(errors, `${path}.idempotency_key`, 'case_static_invalid', 'idempotency_key 必须是非空字符串');
    }
    if (!capability) {
      return;
    }
    const rawHandle = step.handle;
    const handle = rawHandle === undefined ? undefined : asNonEmptyString(rawHandle);
    if (rawHandle !== undefined) {
      if (!handle || !HANDLE_PATTERN.test(handle) || RESERVED_HANDLES.has(handle)) {
        pushError(errors, `${path}.handle`, 'case_static_invalid', `步骤 ${stepId} 的 handle 不合法或为保留字：${String(rawHandle)}`);
      }
    }
    if (capability.effect === 'read') {
      if (rawHandle !== undefined) {
        pushError(errors, `${path}.handle`, 'case_static_invalid', `只读能力步骤禁止声明 handle：${stepId}`);
      }
      if (step.expect_rejection !== undefined) {
        pushError(errors, `${path}.expect_rejection`, 'case_static_invalid', `expect_rejection 仅写能力步骤可用：${stepId}`);
      }
      const expect = parseStepExpect(step.expect, `${path}.expect`, errors);
      if (step.expect === undefined && !capability.readback) {
        pushError(errors, `${path}.expect`, 'case_static_invalid', `只读能力步骤既无 expect 且能力未声明 readback：${stepId}`);
      }
      const planStep: WritePlanStep = {
        id: stepId,
        action: 'query',
        capability: capability.id,
        input,
        ...(expect ? { expect } : {}),
        ...(asNonEmptyString(step.idempotency_key) ? { idempotency_key: asNonEmptyString(step.idempotency_key) } : {}),
      };
      planSteps.push(planStep);
      return;
    }
    // 写能力步骤
    if (capability.reversible !== 'none' && !handle) {
      pushError(errors, `${path}.handle`, 'case_static_invalid', `reversible=${capability.reversible} 的写能力步骤必须声明 handle：${stepId}`);
    }
    if (handle) {
      if (declaredHandles.has(handle)) {
        pushError(errors, `${path}.handle`, 'case_static_invalid', `句柄重复声明：${handle}`);
      } else {
        declaredHandles.add(handle);
        handleCapability.set(handle, capability.id);
      }
    }
    if (step.expect !== undefined) {
      pushError(errors, `${path}.expect`, 'case_static_invalid', `写能力步骤不得声明 expect：${stepId}`);
    }
    let expectRejection: ExpectRejectionSpec | undefined;
    if (step.expect_rejection !== undefined) {
      expectRejection = parseExpectRejection(step.expect_rejection, `${path}.expect_rejection`, errors);
    }
    writeScopes.add(capability.scope);
    const planStep: WritePlanStep = {
      id: stepId,
      action: 'seed',
      capability: capability.id,
      input,
      ...(handle ? { handle } : {}),
      ...(expectRejection ? { expect_rejection: expectRejection } : {}),
      ...(asNonEmptyString(step.idempotency_key) ? { idempotency_key: asNonEmptyString(step.idempotency_key) } : {}),
    };
    planSteps.push(planStep);
  });

  cleanup.steps.forEach((rawStep, index) => {
    const path = `cleanup.steps[${index}]`;
    const step = isRecord(rawStep) ? rawStep : undefined;
    if (!step) {
      pushError(errors, path, 'case_static_invalid', '清理步骤必须是对象');
      return;
    }
    const stepId = registerStepId(step.id, path) ?? `${path}`;
    const action = asNonEmptyString(step.action);
    if (action !== 'cleanup_data' && action !== 'seed_data') {
      pushError(errors, `${path}.action`, 'case_static_invalid', `cleanup.steps 只允许 cleanup_data 或只读 seed_data 回读：${String(step.action)}`);
      return;
    }
    if (step.expect_rejection !== undefined) {
      pushError(errors, `${path}.expect_rejection`, 'case_static_invalid', `清理阶段步骤不得声明 expect_rejection：${stepId}`);
    }
    if (action === 'cleanup_data') {
      validateTemplates(step.input, `${path}.input`, declaredHandles, errors);
      if (step.expect !== undefined) {
        pushError(errors, `${path}.expect`, 'case_static_invalid', `清理能力步骤不得声明 expect：${stepId}`);
      }
      if (step.idempotency_key !== undefined) {
        pushError(errors, `${path}.idempotency_key`, 'case_static_invalid', `cleanup_data 步骤不得声明 idempotency_key：${stepId}`);
      }
      if (step.input !== undefined && !isRecord(step.input)) {
        pushError(errors, `${path}.input`, 'case_static_invalid', '能力步骤 input 必须是对象');
      }
      const rawHandle = step.handle;
      const handle = rawHandle === undefined ? undefined : asNonEmptyString(rawHandle);
      if (!handle) {
        pushError(errors, `${path}.handle`, 'case_static_invalid', `cleanup_data 必须声明 handle：${stepId}`);
        return;
      }
      if (!declaredHandles.has(handle)) {
        pushError(errors, `${path}.handle`, 'case_static_invalid', `cleanup_data 引用了未声明句柄：${handle}`);
        return;
      }
      if (cleanupHandles.has(handle)) {
        pushError(errors, `${path}.handle`, 'case_static_invalid', `同一句柄只允许声明一次 cleanup_data：${handle}`);
        return;
      }
      cleanupHandles.add(handle);
      const rawCapability = step.capability;
      let capabilityId: string | undefined;
      if (rawCapability !== undefined) {
        capabilityId = asNonEmptyString(rawCapability);
        if (!capabilityId) {
          pushError(errors, `${path}.capability`, 'case_static_invalid', 'cleanup_data 的 capability 必须是非空字符串');
        } else {
          capabilityIds.add(capabilityId);
          resolveCapability(loaded, capabilityId, `${path}.capability`, errors);
          const handleCap = handleCapability.get(handle);
          if (handleCap !== undefined && handleCap !== capabilityId) {
            pushError(errors, `${path}.capability`, 'case_static_invalid', `cleanup_data 的 capability 必须等于被清理句柄的能力：${capabilityId} ≠ ${handleCap}`);
          }
        }
      } else {
        const handleCap = handleCapability.get(handle);
        if (handleCap) {
          capabilityIds.add(handleCap);
        }
      }
      cleanupPlanSteps.push({
        id: stepId,
        action: 'cleanup',
        handle,
        ...(capabilityId ? { capability: capabilityId } : {}),
      });
      return;
    }
    // cleanup 只读回读 seed_data
    const capabilityId = asNonEmptyString(step.capability);
    if (!capabilityId) {
      pushError(errors, `${path}.capability`, 'case_static_invalid', `cleanup.steps 的只读 seed_data 回读缺少 capability：${stepId}`);
      return;
    }
    capabilityIds.add(capabilityId);
    const capability = resolveCapability(loaded, capabilityId, `${path}.capability`, errors);
    const input = capability ? validateCapabilityInput(capability, step.input, `${path}.input`, errors) : {};
    validateTemplates(step.input, `${path}.input`, declaredHandles, errors);
    validateTemplates(step.expect, `${path}.expect`, declaredHandles, errors);
    validateTemplates(step.idempotency_key, `${path}.idempotency_key`, declaredHandles, errors);
    if (step.idempotency_key !== undefined && asNonEmptyString(step.idempotency_key) === undefined) {
      pushError(errors, `${path}.idempotency_key`, 'case_static_invalid', 'idempotency_key 必须是非空字符串');
    }
    if (!capability) {
      return;
    }
    if (capability.effect !== 'read') {
      pushError(errors, `${path}.capability`, 'case_static_invalid', `cleanup 中不得发起写：seed_data 只允许 effect=read 能力：${capabilityId}`);
      return;
    }
    if (step.handle !== undefined) {
      pushError(errors, `${path}.handle`, 'case_static_invalid', `只读能力步骤禁止声明 handle：${stepId}`);
    }
    const expect = parseStepExpect(step.expect, `${path}.expect`, errors);
    if (step.expect === undefined && !capability.readback) {
      pushError(errors, `${path}.expect`, 'case_static_invalid', `只读能力步骤既无 expect 且能力未声明 readback：${stepId}`);
    }
    if (
      ![...capabilityStepTemplateRoots(step.input)].some((root) => conditionalHandles.has(root))
    ) {
      validCleanupReadbacks += 1;
    }
    cleanupPlanSteps.push({
      id: stepId,
      action: 'query',
      capability: capability.id,
      input,
      ...(expect ? { expect } : {}),
      ...(asNonEmptyString(step.idempotency_key) ? { idempotency_key: asNonEmptyString(step.idempotency_key) } : {}),
    });
  });

  if (validCleanupReadbacks === 0) {
    pushError(
      errors,
      'cleanup.steps',
      'case_static_invalid',
      '写用例 cleanup.steps 必须至少包含 1 个只读能力回读步骤（action: seed_data 且能力 effect=read，且不得仅依赖 expect_rejection 条件句柄）',
    );
  }

  const evidencePlan = isRecord(definition.evidence_plan) ? definition.evidence_plan : undefined;
  if (evidencePlan && Array.isArray(evidencePlan.items)) {
    evidencePlan.items.forEach((rawItem, itemIndex) => {
      const path = `evidence_plan.items[${itemIndex}]`;
      if (!isRecord(rawItem)) {
        pushError(errors, path, 'case_static_invalid', '证据项必须是对象');
        return;
      }
      const evidenceId = typeof rawItem.evidence_id === 'string' ? rawItem.evidence_id : '';
      const rawStepId = typeof rawItem.step_id === 'string' ? rawItem.step_id : '';
      if (firstExpectRejectionIndex >= 0) {
        const boundMainIndex = mainStepIndexById.get(rawStepId);
        if (boundMainIndex !== undefined && boundMainIndex > firstExpectRejectionIndex) {
          pushError(
            errors,
            `${path}.step_id`,
            'case_static_invalid',
            `写用例证据项 ${evidenceId} 不得绑定位于 expect_rejection 步骤之后的主步骤：${rawStepId}`,
          );
        }
      }
      const type = rawItem.type;
      if (
        typeof type !== 'string' ||
        !['dom', 'api', 'data', 'screenshot', 'file', 'manual'].includes(type)
      ) {
        pushError(errors, `${path}.type`, 'case_static_invalid', '证据类型不合法');
        return;
      }
      if (!ALLOWED_WRITE_EVIDENCE_TYPES.has(type as Parameters<typeof ALLOWED_WRITE_EVIDENCE_TYPES.has>[0])) {
        pushError(
          errors,
          `${path}.type`,
          'case_static_invalid',
          `写用例能力步骤证据类型不允许 ${type}（仅允许 data/api/screenshot/manual）：${evidenceId}`,
        );
      }
    });
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  const capabilityIdList = [...capabilityIds].sort();
  const capabilityHashes: WriteCaseCapabilityHash[] = [];
  for (const capabilityId of capabilityIdList) {
    const capability = loaded.capabilities.get(capabilityId);
    if (!capability?.file) {
      pushError(errors, `capability_hashes.${capabilityId}`, 'case_static_invalid', `缺少能力定义文件，无法计算哈希：${capabilityId}`);
      continue;
    }
    try {
      capabilityHashes.push({ capability_id: capabilityId, sha256: sha256File(capability.file) });
    } catch (error) {
      pushError(errors, `capability_hashes.${capabilityId}`, 'case_static_invalid', `能力文件哈希失败：${(error as Error).message}`);
    }
  }
  if (errors.length > 0) {
    return { ok: false, errors };
  }

  const policy = project.data.write_policy;
  const approvalRef = asNonEmptyString(policy?.approval_ref);
  const scope = writeScopes.size === 1 ? [...writeScopes][0] : undefined;
  const plan: WritePlan = {
    id: `write-plan-${definition.id}`,
    title: definition.title,
    ...(definition.description ? { description: definition.description } : {}),
    read_only: false,
    environment: environment.id,
    ...(scope ? { scope } : {}),
    ...(approvalRef ? { approval_ref: approvalRef } : {}),
    steps: planSteps,
    cleanup_steps: cleanupPlanSteps,
  };
  return { ok: true, plan, capabilityIds: capabilityIdList, capabilityHashes };
}
