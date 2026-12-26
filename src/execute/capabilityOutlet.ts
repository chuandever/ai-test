import { CAPABILITY_REGISTRY, CASE_CAPABILITIES } from '../core/caseCapabilities.js';

export interface CapabilityTableEntry {
  available: boolean;
  summary: string;
}

/** 执行期能力对账表：未实现或尚未启用的能力一律不可用，不得虚报可用。 */
export const CAPABILITY_TABLE_V1: Readonly<Record<string, CapabilityTableEntry>> = {
  ...Object.fromEntries(
    CASE_CAPABILITIES.map((name) => [
      name,
      {
        available: CAPABILITY_REGISTRY[name].available,
        summary: CAPABILITY_REGISTRY[name].summary,
      },
    ]),
  ),
  api_data_assert: { available: false, summary: '接口/数据断言能力（尚未启用）' },
  data_prepare_cleanup: { available: true, summary: '数据准备与清理能力（写用例 seed_data/cleanup_data 动作门控）' },
  complex_interaction: { available: false, summary: '复杂交互能力（尚未启用）' },
  visual_compare: { available: false, summary: '视觉/截图比对能力（尚未启用）' },
  a11y_check: { available: false, summary: '可访问性检查能力（尚未启用）' },
  self_heal: { available: false, summary: '测试资产自愈能力（尚未启用）' },
};

export function isCapabilityAvailableV1(name: string): boolean {
  return CAPABILITY_TABLE_V1[name]?.available === true;
}

export interface CapabilityDeclaration {
  requires?: string[];
  capability_claims?: Array<{
    capability: string;
    available_at_design_time: boolean;
    fallback: 'blocked' | 'manual' | 'skip';
  }>;
}

/**
 * 返回用例声明中当前不可用的能力列表：覆盖 requires 与设计期声明为 blocked 回退的能力。
 * 调用方必须在执行任何步骤前收口，不得把缺能力降级为页面可达或断言通过。
 */
export function missingCaseCapabilities(
  definition: CapabilityDeclaration,
  isAvailable: (name: string) => boolean | undefined = isCapabilityAvailableV1,
): string[] {
  const declared = new Set<string>(definition.requires ?? []);
  for (const claim of definition.capability_claims ?? []) {
    if (claim.fallback === 'blocked') {
      declared.add(claim.capability);
    }
  }
  const missing: string[] = [];
  for (const name of declared) {
    if (isAvailable(name) !== true) {
      missing.push(name);
    }
  }
  return missing;
}
