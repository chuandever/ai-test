import type { EvidenceType } from '../contracts/types.js';

/** 只读接口动作：其响应/状态构成 api 证据。 */
export const API_EVIDENCE_ACTIONS: ReadonlySet<string> = new Set([
  'http_get',
  'http_request',
  'expect_response',
  'wait_for_response',
]);

/** 只读数据断言动作：其断言/回读记录构成 data 证据。 */
export const DATA_EVIDENCE_ACTIONS: ReadonlySet<string> = new Set([
  'assert_data',
  'assert_json',
  'assert_data_distinct',
  'assert_series_order',
  'assert_row_pattern',
  'assert_rows_in_set',
  'assert_row_set',
]);

/** 只读 DOM/会话/交互动作：其步骤读值与断言记录构成 dom 证据。 */
export const DOM_EVIDENCE_ACTIONS: ReadonlySet<string> = new Set([
  'expect_visible',
  'expect_text',
  'expect_value',
  'expect_count',
  'expect_url',
  'expect_no_request',
  'expect_visual',
  'expect_a11y',
  'goto',
  'login',
  'click',
  'click_link',
  'fill',
  'select',
  'choose',
  'hover',
  'press',
  'auth_prompt',
  'interact',
]);

/** 文件动作：其产出/断言构成 file 证据。 */
export const FILE_EVIDENCE_ACTIONS: ReadonlySet<string> = new Set([
  'expect_file',
  'expect_document',
  'download',
]);

/** 用例定义中的写用例能力步骤动作。 */
export const WRITE_CAPABILITY_CASE_ACTIONS: ReadonlySet<string> = new Set([
  'seed_data',
  'cleanup_data',
]);

/** 运行结果中的写能力步骤动作（含只读回读 query 与清理 cleanup）。 */
export const WRITE_CAPABILITY_RUNTIME_ACTIONS: ReadonlySet<string> = new Set([
  'seed',
  'query',
  'cleanup',
]);

export const ALLOWED_WRITE_EVIDENCE_TYPES: ReadonlySet<EvidenceType> = new Set([
  'data',
  'api',
  'screenshot',
  'manual',
]);

export const DISALLOWED_WRITE_EVIDENCE_TYPES: ReadonlySet<EvidenceType> = new Set(['dom', 'file']);

/** 是否为写能力步骤动作（用例定义动作或运行结果动作）。 */
export function isWriteCapabilityAction(action: string): boolean {
  return WRITE_CAPABILITY_CASE_ACTIONS.has(action) || WRITE_CAPABILITY_RUNTIME_ACTIONS.has(action);
}

/** 按动作返回允许的证据类型（不含按步骤 evidence.types 条件允许的 screenshot）。 */
export function allowedEvidenceTypesForAction(action: string): EvidenceType[] {
  if (isWriteCapabilityAction(action)) {
    return [...ALLOWED_WRITE_EVIDENCE_TYPES];
  }
  if (API_EVIDENCE_ACTIONS.has(action)) {
    return ['api'];
  }
  if (DATA_EVIDENCE_ACTIONS.has(action)) {
    return ['data'];
  }
  if (DOM_EVIDENCE_ACTIONS.has(action)) {
    return ['dom'];
  }
  if (FILE_EVIDENCE_ACTIONS.has(action)) {
    return ['file'];
  }
  if (action === 'screenshot') {
    return ['screenshot'];
  }
  return [];
}

/** 动作推导的首选证据类型（legacy 归一与展示用，不含 manual）。 */
export function primaryEvidenceTypeForAction(action: string): EvidenceType | undefined {
  if (isWriteCapabilityAction(action)) {
    return 'data';
  }
  return allowedEvidenceTypesForAction(action)[0];
}

/**
 * 判断证据项类型与绑定步骤动作是否兼容。
 * 写能力步骤允许 data/api/screenshot/manual；只读动作按动作类别收敛，
 * screenshot 在只读步骤上沿用既有绑定规则（action=screenshot 或步骤 evidence.types 含 screenshot）；
 * manual 不参与动作互斥（绑定到 manual 预期项的规则另行校验）。
 */
export function isEvidenceTypeCompatibleWithStep(
  type: EvidenceType,
  action: string,
  _stepEvidenceTypes: readonly string[] = [],
): boolean {
  if (type === 'manual') {
    return true;
  }
  if (isWriteCapabilityAction(action)) {
    return ALLOWED_WRITE_EVIDENCE_TYPES.has(type);
  }
  if (type === 'screenshot') {
    // 截图证据沿用既有绑定规则（生成用例由 G4 单独校验 action/evidence.types，运行期按文件存在性判定）。
    return true;
  }
  return allowedEvidenceTypesForAction(action).includes(type);
}

/** 动作→允许证据类型的提示文本（注入 plan/design 上下文）。 */
export function evidenceTypeCompatibilityRuleText(): string {
  return '证据类型必须与绑定步骤动作兼容：http_get/http_request/expect_response/wait_for_response→api（screenshot 需 action=screenshot 或步骤 evidence.types 含 screenshot）；assert_*（含 assert_json）→data；expect_*/goto/login/click*/fill/select/choose/hover/press/auth_prompt/interact→dom；expect_file/expect_document/download→file；screenshot→action=screenshot 或步骤 evidence.types 含 screenshot；写用例能力步骤（seed_data/cleanup_data）只允许 data/api/screenshot/manual（禁止 dom/file）；manual 仅绑定 manual 预期项；data 绑定 http_get 或 dom 绑定 assert_* 会被 G4 以 case_static_invalid 拒绝（改为 api 或拆出 assert_* 步骤）。';
}
