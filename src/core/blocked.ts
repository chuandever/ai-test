import type { Blocker, BlockedCategory } from '../types.js';

export const BLOCKED_CATEGORIES: BlockedCategory[] = [
  'tool',
  'environment',
  'data',
  'irreversible',
];

interface Classification {
  category: BlockedCategory;
  reason_code: string;
}

/**
 * 已知错误码到阻塞来源的映射。分类只说明“为什么没做成”，
 * 不用于评价被测系统；未登记的错误码统一归到 tool，并保留原错误码作为原因码。
 */
const CODE_CLASSIFICATION: Record<string, Classification> = {
  'blocked:tool': { category: 'tool', reason_code: 'tool_limitation' },
  'blocked:environment': { category: 'environment', reason_code: 'environment_unavailable' },
  // 数据类不再产出笼统的 data_insufficient：未回填 / 无区分力 / 缺档位各有专码。
  'blocked:data': { category: 'data', reason_code: 'data_not_distinct' },
  'blocked:irreversible': { category: 'irreversible', reason_code: 'irreversible_action' },
  READ_ONLY_GUARD: { category: 'tool', reason_code: 'write_guard' },
  credentials_missing: { category: 'environment', reason_code: 'credentials_missing' },
  credentials_invalid: { category: 'environment', reason_code: 'credentials_invalid' },
  NAVIGATION_BLOCKED: { category: 'environment', reason_code: 'navigation_blocked' },
  NAVIGATION_FAILED: { category: 'environment', reason_code: 'navigation_failed' },
  PAGE_UNAVAILABLE: { category: 'environment', reason_code: 'page_unavailable' },
  HOST_NOT_ALLOWED: { category: 'environment', reason_code: 'host_not_allowed' },
  login_unavailable: { category: 'environment', reason_code: 'login_unavailable' },
  interface_not_ready: { category: 'environment', reason_code: 'interface_not_ready' },
  IRREVERSIBLE_ACTION: { category: 'irreversible', reason_code: 'irreversible_action' },
  IRREVERSIBLE_DENIED: { category: 'irreversible', reason_code: 'irreversible_action' },
  expected_items_missing: { category: 'tool', reason_code: 'expected_items_missing' },
  expected_item_uncovered: { category: 'tool', reason_code: 'expected_item_uncovered' },
  manual_verification_required: { category: 'tool', reason_code: 'manual_verification_required' },
  evidence_insufficient: { category: 'tool', reason_code: 'evidence_insufficient' },
  data_not_distinctive: { category: 'data', reason_code: 'data_not_distinctive' },
  data_precondition_unmet: { category: 'data', reason_code: 'data_precondition_unmet' },
  data_not_backfilled: { category: 'data', reason_code: 'data_not_backfilled' },
  data_not_distinct: { category: 'data', reason_code: 'data_not_distinct' },
  data_missing_tier: { category: 'data', reason_code: 'data_missing_tier' },
  data_missing_threshold: { category: 'data', reason_code: 'data_missing_threshold' },
  data_missing_account: { category: 'data', reason_code: 'data_missing_account' },
  DATA_MISSING_ACCOUNT: { category: 'data', reason_code: 'data_missing_account' },
  OUT_OF_PHASE_WRITE: { category: 'tool', reason_code: 'out_of_phase_write' },
  CAPABILITY_MISSING: { category: 'tool', reason_code: 'capability_missing' },
  download_failed: { category: 'tool', reason_code: 'download_failed' },
  document_parse_failed: { category: 'tool', reason_code: 'document_parse_failed' },
  document_format_unsupported: { category: 'tool', reason_code: 'document_format_unsupported' },
  BLOCKED: { category: 'tool', reason_code: 'blocked' },
};

function slugReason(code: string): string {
  return code
    .replace(/^blocked:/i, '')
    .replace(/[^A-Za-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toLowerCase();
}

export function classifyBlockedCode(
  code: string,
  reasonCode?: string,
): Classification {
  const known = CODE_CLASSIFICATION[code];
  if (known) {
    return {
      category: known.category,
      reason_code: reasonCode ?? known.reason_code,
    };
  }
  return {
    category: 'tool',
    reason_code: reasonCode ?? (slugReason(code) || 'tool_limitation'),
  };
}

export interface BlockerInput {
  step_id?: string;
  code: string;
  message: string;
  hint?: string;
  reason_code?: string;
  category?: BlockedCategory;
}

/** 生成带分类与稳定原因码的阻塞项；显式声明优先于错误码映射。 */
export function normalizeBlocker(input: BlockerInput): Blocker {
  const classified = classifyBlockedCode(input.code, input.reason_code);
  return {
    ...(input.step_id ? { step_id: input.step_id } : {}),
    code: input.code,
    category: input.category ?? classified.category,
    reason_code: classified.reason_code,
    message: input.message,
    ...(input.hint ? { hint: input.hint } : {}),
  };
}

/** 多类阻断并存时的主因优先级；不可逆风险最高，数据缺口最低。 */
const CATEGORY_PRIORITY: Record<BlockedCategory, number> = {
  irreversible: 4,
  environment: 3,
  tool: 2,
  data: 1,
};

/**
 * 按固定优先级挑选主因：`irreversible > environment > tool > data`。
 * 同类并列时取最先出现的阻断，其余按原顺序进入次要项；次要项不改变主类。
 */
export function splitBlockers(blockers: Blocker[]): { primary?: Blocker; secondary: Blocker[] } {
  if (blockers.length === 0) {
    return { secondary: [] };
  }
  let primaryIndex = 0;
  let primaryRank = CATEGORY_PRIORITY[blockers[0]?.category ?? 'tool'] ?? 0;
  for (let index = 1; index < blockers.length; index += 1) {
    const blocker = blockers[index];
    if (!blocker) {
      continue;
    }
    const rank = CATEGORY_PRIORITY[blocker.category ?? 'tool'] ?? 0;
    if (rank > primaryRank) {
      primaryIndex = index;
      primaryRank = rank;
    }
  }
  return {
    primary: blockers[primaryIndex],
    secondary: blockers.filter((_, index) => index !== primaryIndex),
  };
}

/**
 * 按分类统计阻塞项。传入 blockedStepIds 时只统计真正让步骤进入 blocked 的阻断，
 * 运行期证据门禁（如 expected_item_uncovered）不会混进分类计数。
 */
export function countBlockedByCategory(
  blockers: Blocker[],
  blockedStepIds?: Set<string>,
): Partial<Record<BlockedCategory, number>> {
  const counts: Partial<Record<BlockedCategory, number>> = {};
  for (const blocker of blockers) {
    if (blockedStepIds && (!blocker.step_id || !blockedStepIds.has(blocker.step_id))) {
      continue;
    }
    const category = blocker.category;
    if (!category) {
      continue;
    }
    counts[category] = (counts[category] ?? 0) + 1;
  }
  return counts;
}

/** 分类计数必须与 blocked 步骤数一致；不一致说明有阻断项没有归属。 */
export function categoryCountsMatch(
  counts: Partial<Record<BlockedCategory, number>>,
  blocked: number,
): boolean {
  const sum = Object.values(counts).reduce((total, value) => total + (value ?? 0), 0);
  return sum === blocked;
}