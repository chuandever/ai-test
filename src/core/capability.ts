import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';

import { configError } from './errors.js';
import { exists } from './fsx.js';
import { parseCheckSpec } from './checkSpec.js';
import { READ_ONLY_METHODS } from './specParse.js';
import {
  asBoolean,
  asNumber,
  asRecord,
  asString,
  asStringArray,
  parseRequest,
} from './specParse.js';
import type {
  ApplyMode,
  CapabilityApplySpec,
  CapabilityApplyStatusSpec,
  CapabilityCheckSpec,
  CapabilityCleanupSpec,
  CapabilityEffect,
  CapabilityInputSpec,
  CapabilityKind,
  CapabilityLoadResult,
  CapabilitySpec,
  LoadedProject,
  WritePolicySpec,
} from '../types.js';

export const CAPABILITY_DIR = 'capabilities';

const EFFECTS: CapabilityEffect[] = ['read', 'write', 'destructive'];
const KINDS: CapabilityKind[] = ['data', 'config'];
const APPLY_MODES: ApplyMode[] = ['direct', 'two_phase', 'async_job', 'manual', 'unknown'];

function parseCleanup(
  value: unknown,
  errors: string[],
  context: string,
): CapabilityCleanupSpec | undefined {
  if (value === undefined) {
    return undefined;
  }
  const record = asRecord(value);
  const request = parseRequest(record.request, errors, `${context}.request`, { defaultMethod: 'DELETE' });
  const hasShorthand = record.method !== undefined || record.path !== undefined;
  const shorthand =
    !request && hasShorthand
      ? parseRequest(
          {
            method: record.method,
            path: record.path,
            body: record.body,
            headers: record.headers,
          },
          errors,
          context,
          { defaultMethod: 'DELETE' },
        )
      : undefined;
  const readback = parseCheckSpec(record.readback, errors, `${context}.readback`);
  if (!request && !shorthand) {
    errors.push(`${context} 需要 request 或 method/path`);
    return undefined;
  }
  return {
    request: request ?? shorthand,
    readback,
  };
}

function parseStatusSpec(
  value: unknown,
  errors: string[],
  context: string,
): CapabilityApplyStatusSpec | undefined {
  if (value === undefined) {
    return undefined;
  }
  const record = asRecord(value);
  const request = parseRequest(record.request, errors, `${context}.request`, {
    defaultMethod: 'GET',
    readOnly: true,
  });
  const hasShorthand = record.method !== undefined || record.path !== undefined;
  const shorthand =
    !request && hasShorthand
      ? parseRequest(
          { method: record.method, path: record.path, headers: record.headers },
          errors,
          context,
          { defaultMethod: 'GET', readOnly: true },
        )
      : undefined;
  const terminal = asStringArray(record.terminal);
  const success = asStringArray(record.success);
  if (terminal.length === 0) {
    errors.push(`${context} 需要非空 terminal 列表`);
  }
  if (success.length === 0) {
    errors.push(`${context} 需要非空 success 列表`);
  }
  if (!request && !shorthand) {
    return undefined;
  }
  return {
    request: request ?? shorthand,
    json_path: asString(record.json_path) ?? 'state',
    terminal,
    success,
    interval_ms: asNumber(record.interval_ms),
    timeout_ms: asNumber(record.timeout_ms),
  };
}

function parseApply(value: unknown, errors: string[], context: string): CapabilityApplySpec {
  if (value === undefined) {
    return { mode: 'direct' };
  }
  const record = asRecord(value);
  const rawMode = record.mode;
  const mode =
    typeof rawMode === 'string' && (APPLY_MODES as string[]).includes(rawMode)
      ? (rawMode as ApplyMode)
      : undefined;
  if (!mode) {
    errors.push(`${context}.mode 必须是 ${APPLY_MODES.join('/')}`);
    return { mode: 'unknown' };
  }
  const confirm = parseRequest(record.confirm, errors, `${context}.confirm`, { defaultMethod: 'POST' });
  const status = parseStatusSpec(record.status, errors, `${context}.status`);
  if (mode === 'async_job' && !status) {
    errors.push(`${context} 的 async_job 模式需要 status`);
  }
  if (mode === 'two_phase' && !confirm) {
    errors.push(`${context} 的 two_phase 模式需要 confirm`);
  }
  return {
    mode,
    confirm,
    status,
    note: asString(record.note),
  };
}

function parseInputs(value: unknown, errors: string[], context: string): Record<string, CapabilityInputSpec> {
  if (value === undefined) {
    return {};
  }
  const record = asRecord(value);
  const inputs: Record<string, CapabilityInputSpec> = {};
  for (const [name, raw] of Object.entries(record)) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      errors.push(`${context}.${name} 必须是对象`);
      continue;
    }
    const item = asRecord(raw);
    const type = item.type;
    if (
      type !== undefined &&
      !['string', 'number', 'boolean', 'object', 'array'].includes(String(type))
    ) {
      errors.push(`${context}.${name}.type 只能是 string/number/boolean/object/array`);
    }
    inputs[name] = {
      type:
        type === 'number' || type === 'boolean' || type === 'object' || type === 'array'
          ? type
          : 'string',
      required: asBoolean(item.required),
      default: item.default,
      description: asString(item.description),
    };
  }
  return inputs;
}

export function parseCapability(raw: unknown, file?: string): {
  capability?: CapabilitySpec;
  errors: string[];
} {
  const errors: string[] = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { errors: ['能力文件必须是 YAML 对象'] };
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
  const rawEffect = record.effect;
  if (typeof rawEffect !== 'string' || !(EFFECTS as string[]).includes(rawEffect)) {
    errors.push(`effect 必须是 ${EFFECTS.join('/')}`);
  }
  const effect = (typeof rawEffect === 'string' && (EFFECTS as string[]).includes(rawEffect)
    ? rawEffect
    : undefined) as CapabilityEffect | undefined;
  const kind =
    typeof record.kind === 'string' && (KINDS as string[]).includes(record.kind)
      ? (record.kind as CapabilityKind)
      : 'data';
  const operation = asString(record.operation);
  const scope = asString(record.scope);
  if (!operation) {
    errors.push('缺少 operation（与 write_policy.allowed_ops 对应）');
  }
  if (!scope) {
    errors.push('缺少 scope（与 write_policy.allowed_scopes 对应）');
  }
  const request = parseRequest(record.request, errors, 'request');
  if (!request) {
    errors.push('缺少 request（method 与 path）');
  }
  const before = parseCheckSpec(record.before, errors, 'before');
  const readback = parseCheckSpec(record.readback, errors, 'readback');
  const postconditions = Array.isArray(record.postconditions)
    ? record.postconditions.map((item, index) => parseCheckSpec(item, errors, `postconditions[${index}]`))
    : [];
  const reversibleRaw = record.reversible;
  const reversible =
    reversibleRaw === 'cleanup' || reversibleRaw === 'restore' || reversibleRaw === 'none'
      ? reversibleRaw
      : undefined;
  if (reversibleRaw !== undefined && !reversible) {
    errors.push('reversible 只能是 cleanup/restore/none');
  }
  const cleanup = parseCleanup(record.cleanup, errors, 'cleanup');
  const restore = parseCleanup(record.restore, errors, 'restore');
  const apply = parseApply(record.apply, errors, 'apply');
  const irreversible = asBoolean(record.irreversible, effect === 'destructive');

  if (!id || !title || !effect || !operation || !scope || !request) {
    return { errors };
  }

  const capability: CapabilitySpec = {
    id,
    title,
    effect,
    kind,
    operation,
    scope,
    description: asString(record.description),
    preconditions: asStringArray(record.preconditions),
    inputs: parseInputs(record.inputs, errors, 'inputs'),
    request,
    before,
    readback,
    postconditions: postconditions.filter((item): item is CapabilityCheckSpec => Boolean(item)),
    reversible: reversible ?? 'none',
    cleanup,
    restore,
    apply,
    irreversible,
    idempotency_key: asString(record.idempotency_key),
    evidence: asRecord(record.evidence) as CapabilitySpec['evidence'],
    file,
  };
  return { capability, errors };
}

/**
 * 返回导致能力不可执行的原因。结构错误在解析阶段已经记录；
 * 这里只约束运行语义：写能力必须有回读与可清理/可恢复声明，不可逆操作默认拒绝。
 */
export function capabilityProblems(capability: CapabilitySpec): string[] {
  const problems: string[] = [];
  const checks: Array<[string, CapabilityCheckSpec | undefined]> = [
    ['before', capability.before],
    ['readback', capability.readback],
    ...capability.postconditions.map(
      (check, index): [string, CapabilityCheckSpec] => [`postconditions[${index}]`, check],
    ),
    ['cleanup.readback', capability.cleanup?.readback],
    ['restore.readback', capability.restore?.readback],
  ];
  for (const [label, check] of checks) {
    if (check?.request && !READ_ONLY_METHODS.includes(check.request.method)) {
      problems.push(
        `${label} 的校验请求只允许只读方法（${READ_ONLY_METHODS.join('/')}），实际 ${check.request.method}`,
      );
    }
  }
  if (capability.effect === 'read') {
    return problems;
  }
  const needsOwnRequest = (check: CapabilityCheckSpec | undefined): boolean =>
    Boolean(check && !check.request && !check.path && !check.ui && check.same_as !== 'before');
  if (!capability.readback) {
    problems.push('写能力必须声明 readback，否则无法确认写入生效');
  } else if (needsOwnRequest(capability.readback)) {
    problems.push('写能力的 readback 必须发出独立读取请求（path/request/ui）');
  }
  for (const [index, postcondition] of capability.postconditions.entries()) {
    if (needsOwnRequest(postcondition)) {
      problems.push(`postconditions[${index}] 必须发出独立读取请求（path/request/ui）`);
    }
  }
  if (capability.before && needsOwnRequest(capability.before)) {
    problems.push('before 必须发出独立读取请求（path/request/ui）');
  }
  if (capability.cleanup?.readback && needsOwnRequest(capability.cleanup.readback)) {
    problems.push('cleanup.readback 必须发出独立读取请求（path/request/ui）');
  }
  if (capability.restore?.readback && needsOwnRequest(capability.restore.readback)) {
    problems.push('restore.readback 必须发出独立读取请求（path/request/ui）');
  }
  if (capability.irreversible) {
    if (capability.reversible !== 'none') {
      problems.push('不可逆能力不应声明 cleanup/restore');
    }
  } else if (capability.reversible === 'none') {
    problems.push('写能力必须声明 reversible: cleanup 或 restore；不可逆能力需显式设置 irreversible: true');
  } else if (capability.reversible === 'cleanup' && !capability.cleanup) {
    problems.push('reversible: cleanup 需要 cleanup 声明');
  } else if (capability.reversible === 'restore') {
    if (!capability.restore) {
      problems.push('reversible: restore 需要 restore 声明');
    }
    if (!capability.before) {
      problems.push('reversible: restore 需要 before 回读，用于恢复原值');
    }
  }
  const hasValueAssertion = (check: CapabilityCheckSpec | undefined): boolean =>
    Boolean(
      check &&
        (check.equals !== undefined ||
          check.exists !== undefined ||
          check.contains !== undefined ||
          check.ui?.text_contains !== undefined),
    );

  if (capability.kind === 'config' && capability.effect === 'write') {
    if (!capability.before) {
      problems.push('配置写能力必须声明 before 回读，用于对比修改前后');
    } else if (!capability.before.request && !capability.before.path) {
      problems.push('配置写的 before 必须读取服务端值（path/request），不能只用 UI 判断');
    } else if (!capability.before.json_path) {
      problems.push('配置写的 before 必须指定 json_path，用于记录并恢复原值');
    }
    const readback = capability.readback;
    if (readback) {
      const usesBefore = readback.same_as === 'before';
      if (readback.ui) {
        problems.push(
          '配置写的 readback 不能用 ui 回读判定生效，必须重新读取同一服务端对象（不声明 ui）',
        );
      } else if (!usesBefore && !readback.request && !readback.path) {
        problems.push('配置写的 readback 必须声明 path/request 或 same_as: before');
      }
      if (usesBefore && !capability.before) {
        problems.push('readback.same_as: before 需要同时声明 before 回读');
      }
      if (!usesBefore) {
        const beforePath = capability.before?.path ?? capability.before?.request?.path;
        const readbackPath = readback.path ?? readback.request?.path;
        if (beforePath && readbackPath && beforePath !== readbackPath) {
          problems.push(
            `配置写的 readback 必须读取与 before 相同的对象（before: ${beforePath}，readback: ${readbackPath}）`,
          );
        }
        if (capability.before && (capability.before.json_path ?? '') !== (readback.json_path ?? '')) {
          problems.push('配置写的 readback.json_path 必须与 before.json_path 一致，或使用 same_as: before');
        }
      }
      if (!hasValueAssertion(readback)) {
        problems.push('配置写的 readback 必须包含值断言（equals/exists/contains）');
      }
    }
  } else if (capability.readback && !hasValueAssertion(capability.readback)) {
    problems.push(
      '写能力的 readback 必须包含值断言（equals/exists/contains 或 ui.text_contains），不能只凭 HTTP 2xx 或元素可见性判定成功',
    );
  }
  return problems;
}

export interface CapabilityExecutability {
  executable: boolean;
  label: string;
  problems: string[];
  /** 不可逆/破坏性能力因授权不足被拒绝；调用方据此产出 `blocked:irreversible`。 */
  irreversibleDenied?: boolean;
}

/**
 * 结合项目写策略判断能力是否可执行。
 * 不可逆/破坏性能力默认不可执行：需要 allow_irreversible 且在 allowed_ops 中逐项列名（* 不覆盖）。
 */
export function capabilityExecutability(
  capability: CapabilitySpec,
  policy: WritePolicySpec,
): CapabilityExecutability {
  const problems = capabilityProblems(capability);
  if (problems.length > 0) {
    return { executable: false, label: `不可执行：${problems.join('；')}`, problems };
  }
  if (capability.effect === 'read') {
    return { executable: true, label: '可执行', problems };
  }
  if (capability.irreversible || capability.effect === 'destructive') {
    const named = policy.allowed_ops.includes(capability.operation);
    if (!policy.allow_irreversible || !named) {
      const reason = `不可逆操作未授权：需要 write_policy.allow_irreversible: true，且在 allowed_ops 中逐项列名 ${capability.operation}（* 不覆盖不可逆操作）`;
      return {
        executable: false,
        label: `不可执行（不可逆操作未授权）`,
        problems: [reason],
        irreversibleDenied: true,
      };
    }
    return { executable: true, label: '可执行（不可逆，无清理）', problems };
  }
  return { executable: true, label: '可执行', problems };
}

function capabilityFiles(dir: string): string[] {
  if (!exists(dir)) {
    return [];
  }
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.ya?ml$/i.test(entry.name))
    .map((entry) => path.join(dir, entry.name))
    .sort();
}

export function loadCapabilities(project: LoadedProject): CapabilityLoadResult {
  const dir = path.join(project.dir, CAPABILITY_DIR);
  const capabilities = new Map<string, CapabilitySpec>();
  const errors: Array<{ file: string; errors: string[] }> = [];
  for (const file of capabilityFiles(dir)) {
    let parsed: unknown;
    try {
      parsed = YAML.parse(fs.readFileSync(file, 'utf8'));
    } catch (error) {
      errors.push({ file, errors: [`YAML 解析失败：${(error as Error).message}`] });
      continue;
    }
    const result = parseCapability(parsed, file);
    if (!result.capability) {
      errors.push({ file, errors: result.errors });
      continue;
    }
    if (result.errors.length > 0) {
      errors.push({ file, errors: result.errors });
      continue;
    }
    if (capabilities.has(result.capability.id)) {
      errors.push({
        file,
        errors: [`能力 id 重复：${result.capability.id}，已保留先加载的定义`],
      });
      continue;
    }
    capabilities.set(result.capability.id, result.capability);
  }
  return { capabilities, errors };
}

export function requireCapability(loaded: CapabilityLoadResult, id: string): CapabilitySpec {
  const capability = loaded.capabilities.get(id);
  if (!capability) {
    const loadError = loaded.errors.find((item) => item.errors.some((text) => text.includes(id)));
    throw configError(
      `找不到可用的能力：${id}`,
      loadError
        ? `能力文件校验失败：${loadError.errors.join('；')}`
        : `把能力文件放到项目的 ${CAPABILITY_DIR}/ 目录，并确认 id 与计划一致。`,
    );
  }
  return capability;
}