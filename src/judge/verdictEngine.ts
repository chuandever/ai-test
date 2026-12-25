import { usageError } from '../core/errors.js';
import { shortHash8 } from '../contracts/loader.js';
import { VERDICT_STATUSES } from '../contracts/constants.js';
import type { ExpectedItemVerdict, Verdict } from '../contracts/types.js';
import type { Blocker, RunResult } from '../types.js';
import { splitBlockers } from '../core/blocked.js';
import {
  detectDualChannelConflicts,
  type DualChannelObservation,
  type VerdictContradiction,
} from './dualChannel.js';
import {
  evaluateEvidenceGate,
  type EvaluatedExpectedItem,
  type EvidenceResolver,
  type JudgeCase,
} from './evidenceGate.js';

type VerdictReasonCode = Verdict['reason_code'];

export interface JudgeInput {
  taskId: string;
  caseDefinition: JudgeCase & { id: string };
  run: RunResult;
  decidedAt?: string;
  decidedBy?: Verdict['decided_by'];
  minCompleteness?: number;
  resolver?: EvidenceResolver;
  projectDir?: string;
  contradictions?: VerdictContradiction[];
  dualChannel?: {
    primary: DualChannelObservation;
    secondary: DualChannelObservation;
  };
  warnings?: string[];
}

const WRITE_AUTH_REASON_TOKENS = [
  'no_write_auth',
  'write_scope',
  'irreversible_not_allowed',
  'out_of_phase_write',
  'write_approval_required',
  'write_not_authorized',
];

function toVerdictExpectedItem(item: EvaluatedExpectedItem): ExpectedItemVerdict {
  return {
    expected_item_id: item.expected_item_id,
    status: item.status,
    criterion: item.criterion,
    step_ids: item.step_ids,
    assertions: item.assertions,
    evidence_refs: item.evidence_refs,
    ...(item.reason ? { reason: item.reason } : {}),
  };
}

function blockerReasonToken(blocker: Blocker): string {
  return `${blocker.reason_code ?? ''} ${blocker.code ?? ''}`.toLowerCase();
}

function isCapabilityMissingBlocker(blocker: Blocker): boolean {
  return blockerReasonToken(blocker).includes('capability_missing');
}

function isWriteAuthBlocker(blocker: Blocker): boolean {
  const token = blockerReasonToken(blocker);
  return WRITE_AUTH_REASON_TOKENS.some((candidate) => token.includes(candidate));
}

function isCleanupResidueBlocker(blocker: Blocker): boolean {
  const token = blockerReasonToken(blocker);
  return blocker.code === 'cleanup' || token.includes('residue');
}

function blockedReasonFor(run: RunResult, blockers: readonly Blocker[]): VerdictReasonCode {
  if (blockers.some(isCapabilityMissingBlocker)) {
    return 'capability_missing';
  }
  if (blockers.some(isWriteAuthBlocker)) {
    return 'write_not_authorized';
  }
  if (blockers.some(isCleanupResidueBlocker)) {
    return 'blocked_irreversible';
  }
  const primary = run.primary_blocker ?? splitBlockers([...blockers]).primary;
  if (!primary) {
    return 'blocked_tool';
  }
  switch (primary.category) {
    case 'environment':
      return 'blocked_environment';
    case 'data':
      return 'blocked_data';
    case 'irreversible':
      return 'blocked_irreversible';
    case 'tool':
    default:
      return 'blocked_tool';
  }
}

function unverifiedReasonFor(
  expectedItems: readonly EvaluatedExpectedItem[],
  gatePassed: boolean,
  requirementWithoutExpectations = false,
): VerdictReasonCode {
  if (requirementWithoutExpectations) {
    return 'expected_item_uncovered';
  }
  const machineUnverified = expectedItems.filter(
    (item) => item.criterion === 'machine' && item.status === 'unverified',
  );
  if (machineUnverified.some((item) => item.reason_code === 'expected_item_uncovered')) {
    return 'expected_item_uncovered';
  }
  if (!gatePassed || machineUnverified.length > 0) {
    return 'evidence_insufficient';
  }
  const manualUnverified = expectedItems.filter(
    (item) => item.criterion === 'manual' && item.status === 'unverified',
  );
  if (manualUnverified.length > 0) {
    return 'expected_item_manual_missing';
  }
  return 'evidence_insufficient';
}

function buildWarnings(input: JudgeInput, run: RunResult, status: Verdict['status'], gatePassed: boolean, gateCompleteness: number, required: number, present: number, requirementWithoutExpectations: boolean): string[] {
  const warnings = new Set<string>(input.warnings ?? []);
  if (status !== 'pass' && run.status !== 'passed') {
    warnings.add(`RunResult.status=${run.status}，不得判定为 pass`);
  }
  if (!gatePassed) {
    warnings.add(
      `证据门禁未通过：required=${required}，present=${present}，completeness=${gateCompleteness}；不得判定为 pass`,
    );
  }
  if (requirementWithoutExpectations) {
    warnings.add('需求驱动用例未声明 expected_items；不得判定为 pass');
  }
  return [...warnings];
}

/**
 * 确定性判定：仅依据 RunResult、证据门禁与预期项核验计算四态结论。
 * 判定按 fail → blocked → unverified → pass 的优先级收敛；双路复核冲突进入 blocked 交人工。
 * 本函数不调用 Brain，归因由调用方在 fail/blocked 后单独附加。
 */
export function judgeCase(input: JudgeInput): Verdict {
  const run = input.run;
  const decidedAt = input.decidedAt ?? new Date().toISOString();
  const caseId = input.caseDefinition.id || run.case?.id;
  if (!caseId) {
    throw usageError('判定缺少用例 ID');
  }
  if (input.decidedBy && !['deterministic_judge', 'human', 'hybrid'].includes(input.decidedBy)) {
    throw usageError(`未知的判定主体：${String(input.decidedBy)}`);
  }
  const evaluation = evaluateEvidenceGate({
    caseDefinition: input.caseDefinition,
    run,
    resolver: input.resolver,
    projectDir: input.projectDir,
    minCompleteness: input.minCompleteness,
  });
  const gate = evaluation.result;
  const expectedItems = evaluation.expected_items;
  const contradictions: VerdictContradiction[] = [
    ...(input.contradictions ?? []),
    ...(input.dualChannel
      ? detectDualChannelConflicts(input.dualChannel.primary, input.dualChannel.secondary)
      : []),
  ];

  const caseRequirementIds = input.caseDefinition.requirement_ids ?? [];
  const requirementIds =
    caseRequirementIds.length > 0 ? caseRequirementIds : run.case?.requirement_ids ?? [];
  const requirementWithoutExpectations =
    requirementIds.length > 0 && expectedItems.length === 0;
  const failedItems = expectedItems.filter((item) => item.status === 'failed');
  const anyFailedAssertion =
    expectedItems.some((item) => item.assertions.some((assertion) => !assertion.passed)) ||
    (run.steps ?? []).some((step) =>
      (step.assertions ?? []).some((assertion) => !assertion.passed),
    );
  const anyFailedStep = (run.steps ?? []).some((step) => step.status === 'failed');
  const blockers = run.blockers ?? [];

  let status: Verdict['status'];
  let reasonCode: VerdictReasonCode;
  if (run.status === 'failed' || failedItems.length > 0 || anyFailedStep) {
    status = 'fail';
    reasonCode = anyFailedAssertion ? 'assertion_failed' : 'step_failed';
  } else if (blockers.length > 0 || run.status === 'blocked') {
    status = 'blocked';
    reasonCode = blockedReasonFor(run, blockers);
  } else if (contradictions.length > 0) {
    status = 'blocked';
    reasonCode = 'dual_channel_conflict';
  } else {
    const allMachineVerified = expectedItems
      .filter((item) => item.criterion === 'machine')
      .every((item) => item.status === 'verified');
    const allManualVerified = expectedItems
      .filter((item) => item.criterion === 'manual')
      .every((item) => item.status === 'verified');
    const passReady =
      run.status === 'passed' &&
      gate.passed &&
      allMachineVerified &&
      allManualVerified &&
      !requirementWithoutExpectations;
    if (passReady) {
      status = 'pass';
      reasonCode = 'all_expected_items_verified';
    } else {
      status = 'unverified';
      reasonCode = unverifiedReasonFor(
        expectedItems,
        gate.passed,
        requirementWithoutExpectations,
      );
    }
  }

  if (!VERDICT_STATUSES.includes(status)) {
    throw usageError(`未知的判定状态：${String(status)}`);
  }

  const warnings = buildWarnings(
    input,
    run,
    status,
    gate.passed,
    gate.completeness,
    gate.required,
    gate.present,
    requirementWithoutExpectations,
  );

  const verdict: Verdict = {
    schema: 'aitest/verdict@1',
    verdict_id: `vrd-${shortHash8(`${input.taskId}:${caseId}:${run.run_id}`)}`,
    task_id: input.taskId,
    case_id: caseId,
    run_id: run.run_id,
    decided_at: decidedAt,
    decided_by: input.decidedBy ?? 'deterministic_judge',
    status,
    reason_code: reasonCode,
    expected_items: expectedItems.map(toVerdictExpectedItem),
    evidence_gate: gate,
    summary: evaluation.summary,
    attribution: null,
    triage_source: 'none',
    ...(contradictions.length > 0 ? { contradictions } : {}),
    ...(warnings.length > 0 ? { warnings } : {}),
  };
  return verdict;
}
