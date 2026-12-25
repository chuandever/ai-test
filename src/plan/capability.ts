import { CAPABILITY_TABLE_V1 } from '../execute/capabilityOutlet.js';
import type { InputBundle } from '../contracts/types.js';

export interface CapabilityTableEntry {
  capability: string;
  available: boolean;
  summary: string;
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

/**
 * 能力表视图：以能力注册表为唯一事实源；输入清单里未登记的命名只如实展示为不可用，
 * 不因调用方声明而虚报可用。
 */
export function buildCapabilityTable(bundle?: InputBundle): CapabilityTableView {
  const entries: CapabilityTableEntry[] = Object.entries(CAPABILITY_TABLE_V1).map(
    ([capability, entry]) => ({
      capability,
      available: entry.available,
      summary: entry.summary,
    }),
  );
  const known = new Set(entries.map((entry) => entry.capability));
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

/** 查询能力在注册表中的真实可用性；未登记名称返回 undefined。 */
export function capabilityAvailability(name: string): boolean | undefined {
  return CAPABILITY_TABLE_V1[name]?.available;
}
