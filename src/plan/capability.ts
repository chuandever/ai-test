import { capabilityProblems, loadCapabilities } from '../core/capability.js';
import { CAPABILITY_TABLE_V1 } from '../execute/capabilityOutlet.js';
import type { InputBundle } from '../contracts/types.js';
import type {
  CapabilityCheckSpec,
  CapabilityCleanupSpec,
  CapabilityEffect,
  CapabilityInputSpec,
  LoadedProject,
} from '../types.js';

export interface CapabilityInputEntry {
  type: 'string' | 'number' | 'boolean' | 'object' | 'array';
  required: boolean;
  default?: unknown;
  description?: string;
}

export interface CapabilityReadbackSummary {
  declared: boolean;
  path?: string;
  status?: number;
  json_path?: string;
}

export interface CapabilityActionSummary {
  declared: boolean;
  method?: string;
  path?: string;
  readback: boolean;
}

export interface CapabilityTableEntry {
  capability: string;
  available: boolean;
  summary: string;
  effect?: CapabilityEffect;
  reversible?: 'cleanup' | 'restore' | 'none';
  scope?: string;
  /** 项目能力输入声明（字段名即允许输入键；无输入能力为 `{}`）。 */
  inputs?: Record<string, CapabilityInputEntry>;
  /** 回读摘要（是否声明以及路径/状态码/字段路径）。 */
  readback?: CapabilityReadbackSummary;
  /** 清理摘要（是否声明、请求方法/路径、是否带回读）。 */
  cleanup?: CapabilityActionSummary;
  /** 恢复摘要，形状同 cleanup。 */
  restore?: CapabilityActionSummary;
}

export interface CapabilityTableView {
  entries: CapabilityTableEntry[];
  names: string[];
}

function bundleAvailableCapabilities(bundle: InputBundle | undefined): string[] {
  const execution = bundle?.execution as { capabilities_available?: unknown } | undefined;
  const raw = execution?.capabilities_available;
  if (!Array.isArray(raw)) {
    return [];
  }
  return raw.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
}

function projectCapabilitySummary(title: string, description: string | undefined): string {
  return description && description.trim().length > 0 ? `${title}：${description}` : title;
}

function summarizeInputs(
  inputs: Readonly<Record<string, CapabilityInputSpec>>,
): Record<string, CapabilityInputEntry> {
  const result: Record<string, CapabilityInputEntry> = {};
  for (const [name, spec] of Object.entries(inputs)) {
    result[name] = {
      type: spec.type ?? 'string',
      required: spec.required === true,
      ...(spec.default !== undefined ? { default: structuredClone(spec.default) } : {}),
      ...(spec.description ? { description: spec.description } : {}),
    };
  }
  return result;
}

function summarizeReadback(readback: CapabilityCheckSpec | undefined): CapabilityReadbackSummary {
  if (!readback) {
    return { declared: false };
  }
  const path = readback.request?.path ?? readback.path;
  return {
    declared: true,
    ...(path ? { path } : {}),
    ...(readback.status !== undefined ? { status: readback.status } : {}),
    ...(readback.json_path ? { json_path: readback.json_path } : {}),
  };
}

function summarizeAction(action: CapabilityCleanupSpec | undefined): CapabilityActionSummary {
  if (!action) {
    return { declared: false, readback: false };
  }
  const method = action.request?.method ?? action.method;
  const path = action.request?.path ?? action.path;
  return {
    declared: true,
    ...(method ? { method } : {}),
    ...(path ? { path } : {}),
    readback: action.readback !== undefined,
  };
}

/**
 * 读取项目 `capabilities/` 定义并生成能力表条目：定义无问题即 available=true；
 * 与内置能力重名的项目能力不进入表，避免覆盖内置语义。
 */
export function loadProjectCapabilityEntries(project: LoadedProject): CapabilityTableEntry[] {
  const loaded = loadCapabilities(project);
  const builtin = new Set(Object.keys(CAPABILITY_TABLE_V1));
  const seen = new Set<string>();
  const entries: CapabilityTableEntry[] = [];
  for (const [id, capability] of loaded.capabilities) {
    if (builtin.has(id) || seen.has(id)) {
      continue;
    }
    seen.add(id);
    entries.push({
      capability: id,
      available: capabilityProblems(capability).length === 0,
      summary: projectCapabilitySummary(capability.title, capability.description),
      effect: capability.effect,
      reversible: capability.reversible,
      scope: capability.scope,
      inputs: summarizeInputs(capability.inputs),
      readback: summarizeReadback(capability.readback),
      cleanup: summarizeAction(capability.cleanup),
      restore: summarizeAction(capability.restore),
    });
  }
  return entries;
}

/**
 * 能力表视图：以能力注册表为唯一事实源，并合并项目 `capabilities/` 中校验通过的条目；
 * 输入清单里未登记的命名只如实展示为不可用，不因调用方声明而虚报可用。
 */
export function buildCapabilityTable(
  bundle?: InputBundle,
  project?: LoadedProject,
): CapabilityTableView {
  const entries: CapabilityTableEntry[] = Object.entries(CAPABILITY_TABLE_V1).map(
    ([capability, entry]) => ({
      capability,
      available: entry.available,
      summary: entry.summary,
    }),
  );
  const known = new Set(entries.map((entry) => entry.capability));
  if (project) {
    for (const entry of loadProjectCapabilityEntries(project)) {
      if (known.has(entry.capability)) {
        continue;
      }
      known.add(entry.capability);
      entries.push(entry);
    }
  }
  for (const name of bundleAvailableCapabilities(bundle)) {
    const trimmed = name.trim();
    if (known.has(trimmed)) {
      continue;
    }
    known.add(trimmed);
    entries.push({
      capability: trimmed,
      available: false,
      summary: '未登记能力，当前版本不可用',
    });
  }
  return { entries, names: entries.map((entry) => entry.capability) };
}

/** 能力注册表中的全部能力名，独立调用校验时作为默认能力表。 */
export function registeredCapabilityNames(): string[] {
  return Object.keys(CAPABILITY_TABLE_V1);
}

/** 查询能力在注册表或合并能力表中的真实可用性；未登记名称返回 undefined。 */
export function capabilityAvailability(
  name: string,
  table?: CapabilityTableView,
): boolean | undefined {
  if (table) {
    const entry = table.entries.find((item) => item.capability === name);
    if (entry) {
      return entry.available;
    }
  }
  return CAPABILITY_TABLE_V1[name]?.available;
}

/** 在合并能力表中查找条目，用于读取 effect/reversible/scope 等定义信息。 */
export function findCapabilityEntry(
  table: CapabilityTableView | undefined,
  name: string,
): CapabilityTableEntry | undefined {
  return table?.entries.find((entry) => entry.capability === name);
}
