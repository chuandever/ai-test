import { nowIso } from '../core/fsx.js';
import { usageError } from '../core/errors.js';
import { VERDICT_REASON_CODES, VERDICT_STATUSES } from '../contracts/constants.js';
import type { Verdict } from '../contracts/types.js';

export interface HumanOverrideInput {
  by: string;
  reason: string;
  at?: string;
  status?: Verdict['status'];
  reason_code?: Verdict['reason_code'];
}

/**
 * 人工改判：保留原判定事实，在 overridden_by 记录操作者、时间与理由并保留审计依据。
 * 改判为 pass 时 reason 即人工豁免理由，必须非空；改判为 pass/unverified 时清空归因。
 */
export function overrideVerdict(verdict: Verdict, input: HumanOverrideInput): Verdict {
  const by = input.by.trim();
  const reason = input.reason.trim();
  if (!by) {
    throw usageError('人工改判需要操作者 by');
  }
  if (!reason) {
    throw usageError('人工改判需要理由 reason');
  }
  const status = input.status ?? verdict.status;
  if (!(VERDICT_STATUSES as readonly string[]).includes(status)) {
    throw usageError(`未知的判定状态：${String(status)}`);
  }
  const reasonCode = input.reason_code ?? 'human_override';
  if (!(VERDICT_REASON_CODES as readonly string[]).includes(reasonCode)) {
    throw usageError(`未知的判定原因码：${String(reasonCode)}`);
  }
  const clearsAttribution = status === 'pass' || status === 'unverified';
  return {
    ...verdict,
    status,
    reason_code: reasonCode,
    decided_by: 'human',
    attribution: clearsAttribution ? null : verdict.attribution,
    triage_source: clearsAttribution ? 'none' : verdict.triage_source,
    overridden_by: {
      by,
      at: input.at ?? nowIso(),
      reason,
    },
  };
}
