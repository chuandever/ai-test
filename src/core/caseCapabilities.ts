/**
 * 用例能力注册表：用例可以声明判定所需的能力，执行前统一对账。
 * 未实现的能力必须在执行任何步骤之前收口为 capability_missing，
 * 不能把“读不到”退化成页面可达或断言通过。
 */
export const CASE_CAPABILITIES = [
  'cell_series_read',
  'icon_segment_read',
  'cross_source_compare',
  'temporal_compare',
  'trend_compare',
  'export_read',
] as const;

export type CaseCapability = (typeof CASE_CAPABILITIES)[number];

export interface CapabilityDefinition {
  /** 当前版本是否具备真实产出点。 */
  available: boolean;
  /** 能力语义；写入报告与阻塞消息，便于判定侧追溯。 */
  summary: string;
}

export const CAPABILITY_REGISTRY: Record<CaseCapability, CapabilityDefinition> = {
  cell_series_read: {
    available: true,
    summary: '整列单元格序列读取（含跨页合并、空值与未知档单列）',
  },
  icon_segment_read: {
    available: true,
    summary: '按行读取行内图标格数并与档位文案比对',
  },
  cross_source_compare: {
    available: false,
    summary: '跨来源字段比对（页面列表与资产模型/接口双侧读数）',
  },
  temporal_compare: {
    available: false,
    summary: '同一对象前后两个时点的取值比对',
  },
  trend_compare: {
    available: false,
    summary: '趋势序列与预览图形/数值的比对',
  },
  export_read: {
    available: false,
    summary: '导出报告内容读取与页面数据比对',
  },
};

export function isCaseCapability(value: string): value is CaseCapability {
  return (CASE_CAPABILITIES as readonly string[]).includes(value);
}

/** 返回声明中当前版本不具备的能力；未登记名称由调用方先行拦截为校验错误。 */
export function missingCapabilities(requires: readonly string[] | undefined): CaseCapability[] {
  if (!requires || requires.length === 0) {
    return [];
  }
  return requires.filter(
    (name): name is CaseCapability => isCaseCapability(name) && !CAPABILITY_REGISTRY[name].available,
  );
}