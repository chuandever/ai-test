import { capabilityProblems, loadCapabilities } from '../core/capability.js';
import { CAPABILITY_TABLE_V1 } from '../execute/capabilityOutlet.js';
import type { InputBundle } from '../contracts/types.js';
import type { CapabilityEffect, LoadedProject } from '../types.js';

export interface CapabilityTableEntry {
  capability: string;
  available: boolean;
  summary: string;
  effect?: CapabilityEffect;
  reversible?: 'cleanup' | 'restore' | 'none';
  scope?: string;
  /** 能力是否声明了可独立判定的 readback（只读能力步骤省略 expect 时依赖它产生断言）。 */
  readback?: boolean;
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
      readback: capability.readback !== undefined,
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
