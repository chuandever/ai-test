import type { Verdict } from '../contracts/types.js';

export type VerdictContradiction = NonNullable<Verdict['contradictions']>[number];

export type DualChannelStatus = 'pass' | 'fail' | 'blocked' | 'unverified' | 'unknown';

export interface DualChannelObservation {
  channel: string;
  status: DualChannelStatus;
  expected_item_id?: string;
  evidence_refs?: string[];
  detail?: string;
}

function isDecisive(status: DualChannelStatus): boolean {
  return status === 'pass' || status === 'fail';
}

/**
 * 双路判定冲突：两路复核对同一结论给出相反结果（一路通过、另一路未通过）时记录冲突。
 * 任一路未知不算冲突；冲突只影响判定出口，不修改任一附路自己的原始结论。
 */
export function detectDualChannelConflicts(
  primary: DualChannelObservation,
  secondary: DualChannelObservation,
): VerdictContradiction[] {
  if (primary.status === 'unknown' || secondary.status === 'unknown') {
    return [];
  }
  if (
    primary.expected_item_id &&
    secondary.expected_item_id &&
    primary.expected_item_id !== secondary.expected_item_id
  ) {
    return [];
  }
  if (primary.status === secondary.status) {
    return [];
  }
  const conflict =
    (isDecisive(primary.status) && isDecisive(secondary.status)) ||
    (primary.status === 'pass' && secondary.status !== 'pass') ||
    (secondary.status === 'pass' && primary.status !== 'pass');
  if (!conflict) {
    return [];
  }
  const scope = primary.expected_item_id ?? secondary.expected_item_id;
  const detailParts = [
    `${primary.channel}=${primary.status} 与 ${secondary.channel}=${secondary.status} 结论相反`,
  ];
  if (scope) {
    detailParts.push(`预期项 ${scope}`);
  }
  if (primary.detail || secondary.detail) {
    detailParts.push([primary.detail, secondary.detail].filter(Boolean).join('；'));
  }
  return [
    {
      channel_a: primary.channel,
      channel_b: secondary.channel,
      detail: detailParts.join('；'),
    },
  ];
}

/** 两路判定结果一致或任一路未知时返回空数组。 */
export function evaluateDualChannel(
  primary: DualChannelObservation,
  secondaries: readonly DualChannelObservation[],
): VerdictContradiction[] {
  return secondaries.flatMap((secondary) => detectDualChannelConflicts(primary, secondary));
}
