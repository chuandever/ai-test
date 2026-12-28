import {
  TaskBudget,
  type TaskBudgetLimits,
  type TaskBudgetSnapshot,
} from '../execute/budget.js';
import type { ConfigV1 } from '../contracts/types.js';

export interface RetryCounter {
  used: number;
  max: number;
}

export interface RetriesSnapshot {
  brain: RetryCounter;
  step: RetryCounter;
  case: RetryCounter;
}

export function budgetLimitsFromConfig(config: ConfigV1): TaskBudgetLimits {
  return {
    max_brain_calls: config.brain.budget.max_calls_per_task,
    max_tokens: config.brain.budget.max_tokens_per_task,
    max_cost_usd: config.brain.budget.max_cost_usd_per_task,
    max_seconds: config.orchestrator.budgets.max_seconds_per_task,
    max_writes: config.orchestrator.budgets.max_writes,
    max_pages: config.orchestrator.budgets.max_pages,
    max_cases: config.orchestrator.budgets.max_cases,
  };
}

export function initialBudgets(config: ConfigV1): TaskBudgetSnapshot {
  const limits = budgetLimitsFromConfig(config);
  return {
    brain_calls: { used: 0, max: limits.max_brain_calls ?? 0 },
    tokens: { used: 0, max: limits.max_tokens ?? 0 },
    cost_usd: { used: 0, max: limits.max_cost_usd ?? 0 },
    seconds: { used: 0, max: limits.max_seconds ?? 0 },
    writes: { used: 0, max: limits.max_writes ?? 0 },
    pages: { used: 0, max: limits.max_pages ?? 0 },
    cases: { used: 0, max: limits.max_cases ?? 0 },
  };
}

export function initialRetries(config: ConfigV1): RetriesSnapshot {
  return {
    brain: { used: 0, max: config.orchestrator.retry.brain_attempts },
    step: { used: 0, max: config.orchestrator.retry.step_retries },
    case: { used: 0, max: config.orchestrator.retry.case_retries },
  };
}

/** 从任务文档已落账的用量恢复预算计数器，保证 resume 不重置历史消耗。 */
export function budgetFromSnapshot(
  snapshot: TaskBudgetSnapshot,
  config: ConfigV1,
  now: () => number,
): TaskBudget {
  return new TaskBudget({
    limits: budgetLimitsFromConfig(config),
    initial: {
      brain_calls: snapshot.brain_calls.used,
      tokens: snapshot.tokens.used,
      cost_usd: snapshot.cost_usd.used,
      seconds: snapshot.seconds.used,
      writes: snapshot.writes.used,
      pages: snapshot.pages.used,
      cases: snapshot.cases.used,
    },
    now,
  });
}
