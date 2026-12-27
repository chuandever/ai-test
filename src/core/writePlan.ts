import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';

import { configError } from './errors.js';
import { parseCheckSpec } from './checkSpec.js';
import { containsSecretReference } from './template.js';
import type { WriteActionName, WritePlan, WritePlanStep } from '../types.js';

export const WRITE_ACTIONS: WriteActionName[] = [
  'seed',
  'save',
  'invoke',
  'query',
  'cleanup',
  'goto',
  'login',
];

const WRITE_EFFECT_ACTIONS: WriteActionName[] = ['seed', 'save', 'invoke'];

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

export function isWriteAction(action: WriteActionName): boolean {
  return WRITE_EFFECT_ACTIONS.includes(action);
}

const CLEANUP_PHASE_ACTIONS: WriteActionName[] = ['cleanup', 'query'];

function parseExpectRejection(
  raw: unknown,
  errors: string[],
  context: string,
): WritePlanStep['expect_rejection'] {
  if (raw === undefined) {
    return undefined;
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    errors.push(`${context} 必须是对象`);
    return undefined;
  }
  const record = raw as Record<string, unknown>;
  const errorsBefore = errors.length;
  const status = record.status;
  if (
    !Array.isArray(status) ||
    status.length === 0 ||
    status.some(
      (code) => typeof code !== 'number' || !Number.isInteger(code) || code < 400 || code > 499,
    )
  ) {
    errors.push(`${context}.status 必须是非空数组且每项为 400–499 整数`);
  }
  const bodyContains = record.body_contains;
  if (bodyContains !== undefined && asString(bodyContains) === undefined) {
    errors.push(`${context}.body_contains 必须是非空字符串`);
  }
  if (errors.length > errorsBefore) {
    return undefined;
  }
  return {
    status: [...(status as number[])],
    ...(typeof bodyContains === 'string' ? { body_contains: bodyContains } : {}),
  };
}

export function parseWritePlan(raw: unknown): { plan?: WritePlan; errors: string[] } {
  const errors: string[] = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { errors: ['写计划必须是 YAML 对象'] };
  }
  const record = raw as Record<string, unknown>;
  const id = asString(record.id);
  const title = asString(record.title);
  if (!id) {
    errors.push('缺少 id');
  }
  if (!title) {
    errors.push('缺少 title');
  }
  if (record.read_only !== false) {
    errors.push('写计划必须显式声明 read_only: false');
  }
  const rawSteps = record.steps;
  if (!Array.isArray(rawSteps) || rawSteps.length === 0) {
    errors.push('steps 必须是非空数组');
    return { errors };
  }
  const steps: WritePlanStep[] = [];
  const seen = new Set<string>();
  const handles = new Set<string>();
  const handleCapabilities = new Map<string, string>();
  rawSteps.forEach((item, index) => {
    const stepRecord = asRecord(item);
    if (!stepRecord || Object.keys(stepRecord).length === 0) {
      errors.push(`步骤 #${index + 1} 必须是对象`);
      return;
    }
    const action = asString(stepRecord.action);
    if (!action || !(WRITE_ACTIONS as string[]).includes(action)) {
      errors.push(
        `步骤 #${index + 1} 的 action 不支持：${String(stepRecord.action)}，可选：${WRITE_ACTIONS.join(', ')}`,
      );
      return;
    }
    const stepId = asString(stepRecord.id) ?? `s${index + 1}`;
    if (seen.has(stepId)) {
      errors.push(`步骤 id 重复：${stepId}`);
    }
    seen.add(stepId);
    const typedAction = action as WriteActionName;
    const capability = asString(stepRecord.capability);
    const handle = asString(stepRecord.handle);
    if ((isWriteAction(typedAction) || typedAction === 'query') && !capability) {
      errors.push(`步骤 ${stepId} 需要 capability`);
    }
    if (typedAction === 'cleanup' && !handle) {
      errors.push(`步骤 ${stepId} 需要 handle（要清理的句柄）`);
    }
    if (typedAction === 'goto' && !asString(stepRecord.url) && !asString(stepRecord.path)) {
      errors.push(`步骤 ${stepId} 需要 url 或 path`);
    }
    if (handle && typedAction === 'cleanup') {
      if (!handles.has(handle)) {
        errors.push(`清理步骤 ${stepId} 引用了未声明的句柄：${handle}`);
      }
      if (capability && handleCapabilities.has(handle) && handleCapabilities.get(handle) !== capability) {
        errors.push(`步骤 ${stepId} 的 capability 与被清理句柄的能力不一致：${capability}`);
      }
    } else if (handle) {
      if (handles.has(handle)) {
        errors.push(`句柄名重复：${handle}`);
      }
      handles.add(handle);
      if (capability) {
        handleCapabilities.set(handle, capability);
      }
    }
    const inputRaw = stepRecord.input;
    if (inputRaw !== undefined && (typeof inputRaw !== 'object' || Array.isArray(inputRaw) || inputRaw === null)) {
      errors.push(`步骤 ${stepId} 的 input 必须是对象`);
    }
    if (inputRaw !== undefined && containsSecretReference(inputRaw)) {
      errors.push(`步骤 ${stepId} 的 input 不得包含 \${secret:...} 凭据引用`);
    }
    if (stepRecord.expect !== undefined && containsSecretReference(stepRecord.expect)) {
      errors.push(`步骤 ${stepId} 的 expect 不得包含 \${secret:...} 凭据引用`);
    }
    if (stepRecord.idempotency_key !== undefined && containsSecretReference(stepRecord.idempotency_key)) {
      errors.push(`步骤 ${stepId} 的 idempotency_key 不得包含 \${secret:...} 凭据引用`);
    }
    const expectRejection = parseExpectRejection(
      stepRecord.expect_rejection,
      errors,
      `步骤 ${stepId} 的 expect_rejection`,
    );
    if (stepRecord.expect_rejection !== undefined && !isWriteAction(typedAction)) {
      errors.push(`步骤 ${stepId} 不是写步骤，不能声明 expect_rejection`);
    }
    steps.push({
      id: stepId,
      action: typedAction,
      capability,
      input: inputRaw === undefined ? {} : asRecord(inputRaw),
      handle,
      expect: parseCheckSpec(stepRecord.expect, errors, `步骤 ${stepId} 的 expect`),
      ...(expectRejection ? { expect_rejection: expectRejection } : {}),
      idempotency_key: asString(stepRecord.idempotency_key),
      path: asString(stepRecord.path),
      url: asString(stepRecord.url),
    });
  });

  let cleanupSteps: WritePlanStep[] | undefined;
  if (record.cleanup_steps !== undefined) {
    if (!Array.isArray(record.cleanup_steps)) {
      errors.push('cleanup_steps 必须是数组');
    } else {
      cleanupSteps = [];
      const cleanupHandles = new Set<string>();
      record.cleanup_steps.forEach((item, index) => {
        const stepRecord = asRecord(item);
        if (!stepRecord || Object.keys(stepRecord).length === 0) {
          errors.push(`清理步骤 #${index + 1} 必须是对象`);
          return;
        }
        const action = asString(stepRecord.action);
        if (!action || !(CLEANUP_PHASE_ACTIONS as string[]).includes(action)) {
          errors.push(
            `清理步骤 #${index + 1} 的 action 只允许 ${CLEANUP_PHASE_ACTIONS.join(', ')}：${String(stepRecord.action)}`,
          );
          return;
        }
        const typedAction = action as WriteActionName;
        const stepId = asString(stepRecord.id) ?? `c${index + 1}`;
        if (seen.has(stepId)) {
          errors.push(`步骤 id 重复：${stepId}`);
        }
        seen.add(stepId);
        const capability = asString(stepRecord.capability);
        const handle = asString(stepRecord.handle);
        if (stepRecord.expect_rejection !== undefined) {
          errors.push(`清理步骤 ${stepId} 不能声明 expect_rejection`);
        }
        if (typedAction === 'cleanup') {
          if (!handle) {
            errors.push(`清理步骤 ${stepId} 需要 handle（要清理的句柄）`);
          } else {
            if (!handles.has(handle)) {
              errors.push(`清理步骤 ${stepId} 引用了未声明的句柄：${handle}`);
            }
            if (cleanupHandles.has(handle)) {
              errors.push(`清理阶段同一句柄不允许重复 cleanup：${handle}`);
            }
            cleanupHandles.add(handle);
            if (capability && handleCapabilities.has(handle) && handleCapabilities.get(handle) !== capability) {
              errors.push(`清理步骤 ${stepId} 的 capability 与被清理句柄的能力不一致：${capability}`);
            }
          }
        } else {
          if (!capability) {
            errors.push(`清理回读步骤 ${stepId} 需要 capability`);
          }
          if (handle) {
            errors.push(`清理回读步骤 ${stepId} 不得声明 handle`);
          }
        }
        const inputRaw = stepRecord.input;
        if (
          inputRaw !== undefined &&
          (typeof inputRaw !== 'object' || Array.isArray(inputRaw) || inputRaw === null)
        ) {
          errors.push(`清理步骤 ${stepId} 的 input 必须是对象`);
        }
        if (inputRaw !== undefined && containsSecretReference(inputRaw)) {
          errors.push(`清理步骤 ${stepId} 的 input 不得包含 \${secret:...} 凭据引用`);
        }
        if (stepRecord.expect !== undefined && containsSecretReference(stepRecord.expect)) {
          errors.push(`清理步骤 ${stepId} 的 expect 不得包含 \${secret:...} 凭据引用`);
        }
        if (
          stepRecord.idempotency_key !== undefined &&
          containsSecretReference(stepRecord.idempotency_key)
        ) {
          errors.push(`清理步骤 ${stepId} 的 idempotency_key 不得包含 \${secret:...} 凭据引用`);
        }
        cleanupSteps?.push({
          id: stepId,
          action: typedAction,
          capability,
          input: inputRaw === undefined ? {} : asRecord(inputRaw),
          handle,
          expect: parseCheckSpec(stepRecord.expect, errors, `清理步骤 ${stepId} 的 expect`),
          idempotency_key: asString(stepRecord.idempotency_key),
        });
      });
    }
  }
  if (errors.length > 0) {
    return { errors };
  }
  return {
    plan: {
      id: id as string,
      title: title as string,
      description: asString(record.description),
      read_only: false,
      environment: asString(record.environment),
      scope: asString(record.scope),
      approval_ref: asString(record.approval_ref),
      steps,
      ...(cleanupSteps ? { cleanup_steps: cleanupSteps } : {}),
    },
    errors,
  };
}

export function loadWritePlan(file: string): WritePlan {
  const resolved = path.resolve(file);
  if (!fs.existsSync(resolved)) {
    throw configError(`写计划文件不存在：${resolved}`, '检查路径；示例计划位于 examples/demo-app/plans/。');
  }
  let raw: unknown;
  try {
    raw = YAML.parse(fs.readFileSync(resolved, 'utf8'));
  } catch (error) {
    throw configError(`写计划 YAML 解析失败：${resolved}`, (error as Error).message);
  }
  const parsed = parseWritePlan(raw);
  if (parsed.errors.length > 0 || !parsed.plan) {
    throw configError(`写计划校验失败：${resolved}`, parsed.errors.join('；'));
  }
  return parsed.plan;
}