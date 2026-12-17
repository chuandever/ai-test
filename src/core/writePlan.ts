import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';

import { configError } from './errors.js';
import { parseCheckSpec } from './checkSpec.js';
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
    } else if (handle) {
      if (handles.has(handle)) {
        errors.push(`句柄名重复：${handle}`);
      }
      handles.add(handle);
    }
    const inputRaw = stepRecord.input;
    if (inputRaw !== undefined && (typeof inputRaw !== 'object' || Array.isArray(inputRaw) || inputRaw === null)) {
      errors.push(`步骤 ${stepId} 的 input 必须是对象`);
    }
    steps.push({
      id: stepId,
      action: typedAction,
      capability,
      input: inputRaw === undefined ? {} : asRecord(inputRaw),
      handle,
      expect: parseCheckSpec(stepRecord.expect, errors, `步骤 ${stepId} 的 expect`),
      idempotency_key: asString(stepRecord.idempotency_key),
      path: asString(stepRecord.path),
      url: asString(stepRecord.url),
    });
  });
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