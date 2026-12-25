import { V1Error } from '../contracts/errors.js';
import type { QuestionV1, TestCaseV1, TestPlan } from '../contracts/types.js';

export type AutonomyLevel = 'L1' | 'L2' | 'L3';

export const AUTONOMY_LEVELS: readonly AutonomyLevel[] = ['L1', 'L2', 'L3'];

const AUTONOMY_RANK: Record<AutonomyLevel, number> = { L1: 1, L2: 2, L3: 3 };

export const DEFAULT_HIGH_RISK_THRESHOLD = 12;

export interface AutonomyDecision {
  required: boolean;
  auto: boolean;
  reason: string;
}

export interface CaseAutonomyDecision extends AutonomyDecision {
  write: boolean;
  high_risk: boolean;
  manual_expected: boolean;
  unresolved_test_points: string[];
}

export function isAutonomyLevel(value: unknown): value is AutonomyLevel {
  return typeof value === 'string' && (AUTONOMY_LEVELS as readonly string[]).includes(value);
}

/** --autonomy 只能收紧、不能超出 InputBundle 声明的自主级别。 */
export function resolveAutonomyLevel(
  declared: AutonomyLevel,
  override?: AutonomyLevel,
): AutonomyLevel {
  if (!override) {
    return declared;
  }
  if (AUTONOMY_RANK[override] > AUTONOMY_RANK[declared]) {
    throw new V1Error(
      'USAGE',
      `--autonomy ${override} 不得高于 InputBundle 声明的 ${declared}`,
      {
        reasonCode: 'invalid_argument',
        hint: '自主级别只能收紧；如需更高自主级别，请修改 InputBundle.task.autonomy_level',
        details: { declared, override },
      },
    );
  }
  return override;
}

function thresholdOf(plan: TestPlan): number {
  const raw = plan.strategy?.high_risk_threshold;
  return typeof raw === 'number' && Number.isFinite(raw)
    ? raw
    : DEFAULT_HIGH_RISK_THRESHOLD;
}

function hasBlockingQuestions(plan: TestPlan): boolean {
  const questions = Array.isArray(plan.questions) ? plan.questions : [];
  const unknowns = Array.isArray(plan.unknowns) ? plan.unknowns : [];
  return (
    questions.some((item) => item.blocking === true && !item.answer) ||
    unknowns.some((item) => item.blocking === true)
  );
}

export function planHasWritePhase(plan: TestPlan): boolean {
  const phases = Array.isArray(plan.strategy?.phases) ? plan.strategy.phases : [];
  return (
    phases.some((phase) => phase.phase === 'write_sandbox' && (phase.test_point_ids ?? []).length > 0) ||
    (plan.test_points ?? []).some((point) => point.needs_write === true)
  );
}

export function planHasHighRisk(plan: TestPlan): boolean {
  const threshold = thresholdOf(plan);
  return (plan.test_points ?? []).some(
    (point) => typeof point.risk_score === 'number' && point.risk_score >= threshold,
  );
}

/** 计划确认门禁：L1 人工；L2 仅高风险/写/阻塞问题时人工；L3 自动。 */
export function decidePlanApproval(level: AutonomyLevel, plan: TestPlan): AutonomyDecision {
  if (level === 'L1') {
    return { required: true, auto: false, reason: 'L1：计划需人工确认' };
  }
  if (level === 'L3') {
    return { required: false, auto: true, reason: 'L3：计划自动确认' };
  }
  if (planHasWritePhase(plan)) {
    return { required: true, auto: false, reason: 'L2：含写操作的计划需人工确认' };
  }
  if (planHasHighRisk(plan)) {
    return { required: true, auto: false, reason: 'L2：含高风险测试点的计划需人工确认' };
  }
  if (hasBlockingQuestions(plan)) {
    return { required: true, auto: false, reason: 'L2：计划存在阻塞问题需人工确认' };
  }
  return { required: false, auto: true, reason: 'L2：低风险只读计划自动确认' };
}

export function isWriteCase(candidate: TestCaseV1): boolean {
  return candidate.write === true || candidate.phase === 2 || candidate.read_only === false;
}

/**
 * 用例确认门禁：
 * - L1 全部人工；
 * - L2 低风险只读自动，高风险/写/含人工预期/引用缺失人工；
 * - L3 只读自动；写用例仍需人工审批（L3 不自动放行写操作）；不可逆另需人工。
 */
export function decideCaseConfirmation(
  level: AutonomyLevel,
  candidate: TestCaseV1,
  plan: TestPlan,
): CaseAutonomyDecision {
  const write = isWriteCase(candidate);
  const threshold = thresholdOf(plan);
  const pointsById = new Map((plan.test_points ?? []).map((point) => [point.test_point_id, point]));
  const pointIds = Array.isArray(candidate.test_point_ids) ? candidate.test_point_ids : [];
  const unresolved = pointIds.filter((id) => !pointsById.has(id));
  const highRisk = pointIds.some((id) => {
    const point = pointsById.get(id);
    return point !== undefined && typeof point.risk_score === 'number' && point.risk_score >= threshold;
  });
  const manualExpected = (candidate.expected_items ?? []).some((item) => item.criterion === 'manual');
  const migration =
    typeof candidate === 'object' &&
    candidate !== null &&
    (candidate as unknown as Record<string, unknown>).migration !== undefined;
  const base = { write, high_risk: highRisk, manual_expected: manualExpected, unresolved_test_points: unresolved };
  if (migration) {
    return {
      ...base,
      required: true,
      auto: false,
      reason: `${level}：迁移草稿需人工确认并显式接受`,
    };
  }
  if (write) {
    return {
      ...base,
      required: true,
      auto: false,
      reason: `${level}：写用例仍需人工确认与写审批`,
    };
  }
  if (level === 'L1') {
    return { ...base, required: true, auto: false, reason: 'L1：用例需逐条人工确认' };
  }
  if (level === 'L3') {
    return { ...base, required: false, auto: true, reason: 'L3：只读用例自动确认' };
  }
  if (highRisk) {
    return { ...base, required: true, auto: false, reason: 'L2：高风险用例需人工确认' };
  }
  if (manualExpected) {
    return { ...base, required: true, auto: false, reason: 'L2：含人工确认预期项的用例需人工确认' };
  }
  if (unresolved.length > 0) {
    return { ...base, required: true, auto: false, reason: 'L2：引用未解析测试点的用例需人工确认' };
  }
  return { ...base, required: false, auto: true, reason: 'L2：低风险只读用例自动确认' };
}

/** 写用例与写计划在任何自主级别（含 L3）都必须有任务级写审批。 */
export function requiresWriteApproval(_level: AutonomyLevel): boolean {
  return true;
}

/** 不可逆操作在 L1/L2/L3 均需任务级人工审批且写策略允许。 */
export function requiresIrreversibleApproval(_level: AutonomyLevel): boolean {
  return true;
}

export function blockingQuestions(plan: TestPlan): QuestionV1[] {
  const questions = Array.isArray(plan.questions) ? plan.questions : [];
  return questions.filter((item) => item.blocking === true && !item.answer);
}
