import { BrainError } from '../contracts/errors.js';
import type { BrainConfigV1 } from '../contracts/types.js';

export interface BrainBudgetLimits {
  maxCalls: number;
  maxTokens: number;
  maxCostUsd: number;
  costPer1kTokensUsd: number | null;
}

export interface BrainBudgetSnapshot {
  calls: number;
  tokens: number;
  cost_usd: number;
  calls_limit: number;
  tokens_limit: number;
  cost_usd_limit: number;
  cost_per_1k_tokens_usd: number | null;
  estimated: boolean;
}

export function budgetLimitsFromConfig(budget: BrainConfigV1['budget']): BrainBudgetLimits {
  return {
    maxCalls: budget.max_calls_per_task,
    maxTokens: budget.max_tokens_per_task,
    maxCostUsd: budget.max_cost_usd_per_task,
    costPer1kTokensUsd: budget.cost_per_1k_tokens_usd,
  };
}

export function createBudgetFromConfig(budget: BrainConfigV1['budget']): BrainBudget {
  return new BrainBudget(budgetLimitsFromConfig(budget));
}

export interface BrainBudgetInitial {
  calls?: number;
  tokens?: number;
  cost_usd?: number;
}

export class BrainBudget {
  readonly limits: BrainBudgetLimits;
  private calls = 0;
  private tokens = 0;
  private costUsd = 0;
  private estimated = false;

  constructor(limits: Partial<BrainBudgetLimits> = {}, initial: BrainBudgetInitial = {}) {
    this.limits = {
      maxCalls: limits.maxCalls ?? 12,
      maxTokens: limits.maxTokens ?? 200000,
      maxCostUsd: limits.maxCostUsd ?? 5,
      costPer1kTokensUsd: limits.costPer1kTokensUsd ?? null,
    };
    this.calls = Math.max(0, initial.calls ?? 0);
    this.tokens = Math.max(0, initial.tokens ?? 0);
    this.costUsd = Math.max(0, initial.cost_usd ?? 0);
  }

  snapshot(): BrainBudgetSnapshot {
    return {
      calls: this.calls,
      tokens: this.tokens,
      cost_usd: this.costUsd,
      calls_limit: this.limits.maxCalls,
      tokens_limit: this.limits.maxTokens,
      cost_usd_limit: this.limits.maxCostUsd,
      cost_per_1k_tokens_usd: this.limits.costPer1kTokensUsd,
      estimated: this.estimated,
    };
  }

  remaining(): { brain_calls: number; tokens: number } {
    return {
      brain_calls: Math.max(0, this.limits.maxCalls - this.calls),
      tokens: Math.max(0, this.limits.maxTokens - this.tokens),
    };
  }

  assertCanInvoke(): void {
    if (this.calls >= this.limits.maxCalls) {
      throw new BrainError('BRAIN_BUDGET_EXCEEDED', `Brain 调用次数已达上限 ${this.limits.maxCalls}`, {
        reasonCode: 'brain_calls_exceeded',
        details: { budget: this.snapshot() },
      });
    }
    if (this.tokens >= this.limits.maxTokens) {
      throw new BrainError('BRAIN_BUDGET_EXCEEDED', `Brain Token 预算已达上限 ${this.limits.maxTokens}`, {
        reasonCode: 'token_budget_exceeded',
        details: { budget: this.snapshot() },
      });
    }
    if (
      this.limits.costPer1kTokensUsd !== null &&
      this.costUsd >= this.limits.maxCostUsd
    ) {
      throw new BrainError('BRAIN_BUDGET_EXCEEDED', `Brain 成本预算已达上限 ${this.limits.maxCostUsd} USD`, {
        reasonCode: 'cost_budget_exceeded',
        details: { budget: this.snapshot() },
      });
    }
  }

  beginCall(): void {
    this.assertCanInvoke();
    this.calls += 1;
  }

  recordTokens(tokens: number, estimated = false): void {
    if (!Number.isFinite(tokens) || tokens < 0) {
      return;
    }
    this.tokens += tokens;
    if (estimated) {
      this.estimated = true;
    }
    if (this.limits.costPer1kTokensUsd !== null) {
      this.costUsd += (tokens / 1000) * this.limits.costPer1kTokensUsd;
    }
  }
}
