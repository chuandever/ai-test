import { AitestError } from '../core/errors.js';

export type BudgetKind =
  | 'brain_calls'
  | 'tokens'
  | 'cost_usd'
  | 'seconds'
  | 'writes'
  | 'pages'
  | 'cases';

export const BUDGET_REASON_CODES = [
  'budget_exceeded',
  'time_budget_exceeded',
  'case_budget_exceeded',
  'write_budget_exceeded',
  'brain_calls_exceeded',
  'token_budget_exceeded',
  'cost_budget_exceeded',
] as const;

export type BudgetReasonCode = (typeof BUDGET_REASON_CODES)[number];

export interface BudgetCounter {
  used: number;
  max: number;
}

export interface TaskBudgetSnapshot {
  brain_calls: BudgetCounter;
  tokens: BudgetCounter;
  cost_usd: BudgetCounter;
  seconds: BudgetCounter;
  writes: BudgetCounter;
  pages: BudgetCounter;
  cases: BudgetCounter;
}

export interface TaskBudgetLimits {
  max_brain_calls?: number;
  max_tokens?: number;
  max_cost_usd?: number;
  max_seconds?: number;
  max_writes?: number;
  max_pages?: number;
  max_cases?: number;
}

export const DEFAULT_TASK_BUDGET_LIMITS = {
  max_brain_calls: 12,
  max_tokens: 200_000,
  max_cost_usd: 5,
  max_seconds: 3600,
  max_writes: 10,
  max_pages: 50,
  max_cases: 50,
} as const;

export interface TaskBudgetOptions {
  limits?: TaskBudgetLimits;
  initial?: Partial<Record<BudgetKind, number>>;
  now?: () => number;
}

function nonNegative(value: number | undefined, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return fallback;
  }
  return value;
}

function budgetExceededError(reasonCode: BudgetReasonCode, message: string): AitestError {
  return new AitestError('BLOCKED', message, {
    hint: '提高任务预算或缩窄任务范围后重试；预算耗尽时不得跳过检查继续执行。',
    details: { category: 'tool', reason_code: reasonCode },
  });
}

export function isBudgetExceededError(error: unknown): error is AitestError {
  if (!(error instanceof AitestError) || error.code !== 'BLOCKED') {
    return false;
  }
  const reasonCode = error.details?.reason_code;
  return (
    typeof reasonCode === 'string' &&
    (BUDGET_REASON_CODES as readonly string[]).includes(reasonCode)
  );
}

/**
 * 任务级预算：记录调用/令牌/成本/时间/写/页面/用例用量。
 * 计数上限用 used >= max 判定“不可再开始下一项”，已发生资源超过 max 时立即抛错。
 */
export class TaskBudget {
  private readonly counters: Record<Exclude<BudgetKind, 'seconds'>, BudgetCounter>;
  private readonly secondsMax: number;
  private readonly initialSeconds: number;
  private readonly now: () => number;
  private readonly startedAt: number;

  constructor(options: TaskBudgetOptions = {}) {
    const limits = options.limits ?? {};
    const initial = options.initial ?? {};
    this.now = options.now ?? (() => Date.now());
    this.startedAt = this.now();
    this.counters = {
      brain_calls: {
        used: nonNegative(initial.brain_calls, 0),
        max: nonNegative(limits.max_brain_calls, DEFAULT_TASK_BUDGET_LIMITS.max_brain_calls),
      },
      tokens: {
        used: nonNegative(initial.tokens, 0),
        max: nonNegative(limits.max_tokens, DEFAULT_TASK_BUDGET_LIMITS.max_tokens),
      },
      cost_usd: {
        used: nonNegative(initial.cost_usd, 0),
        max: nonNegative(limits.max_cost_usd, DEFAULT_TASK_BUDGET_LIMITS.max_cost_usd),
      },
      writes: {
        used: nonNegative(initial.writes, 0),
        max: nonNegative(limits.max_writes, DEFAULT_TASK_BUDGET_LIMITS.max_writes),
      },
      pages: {
        used: nonNegative(initial.pages, 0),
        max: nonNegative(limits.max_pages, DEFAULT_TASK_BUDGET_LIMITS.max_pages),
      },
      cases: {
        used: nonNegative(initial.cases, 0),
        max: nonNegative(limits.max_cases, DEFAULT_TASK_BUDGET_LIMITS.max_cases),
      },
    };
    this.secondsMax = nonNegative(limits.max_seconds, DEFAULT_TASK_BUDGET_LIMITS.max_seconds);
    this.initialSeconds = nonNegative(initial.seconds, 0);
  }

  elapsedSeconds(): number {
    return Math.max(0, Math.floor((this.now() - this.startedAt) / 1000));
  }

  secondsUsed(): number {
    return this.initialSeconds + this.elapsedSeconds();
  }

  snapshot(): TaskBudgetSnapshot {
    return {
      brain_calls: { ...this.counters.brain_calls },
      tokens: { ...this.counters.tokens },
      cost_usd: { ...this.counters.cost_usd },
      seconds: { used: this.secondsUsed(), max: this.secondsMax },
      writes: { ...this.counters.writes },
      pages: { ...this.counters.pages },
      cases: { ...this.counters.cases },
    };
  }

  toJSON(): TaskBudgetSnapshot {
    return this.snapshot();
  }

  assertTime(): void {
    const used = this.secondsUsed();
    if (used >= this.secondsMax) {
      throw budgetExceededError(
        'time_budget_exceeded',
        `时间预算耗尽：已用 ${used}s，上限 ${this.secondsMax}s`,
      );
    }
  }

  assertCase(): void {
    const counter = this.counters.cases;
    if (counter.used >= counter.max) {
      throw budgetExceededError(
        'case_budget_exceeded',
        `用例预算耗尽：已执行 ${counter.used}，上限 ${counter.max}`,
      );
    }
  }

  assertWrite(): void {
    const counter = this.counters.writes;
    if (counter.used >= counter.max) {
      throw budgetExceededError(
        'write_budget_exceeded',
        `写预算耗尽：已写 ${counter.used}，上限 ${counter.max}`,
      );
    }
  }

  assertPage(): void {
    const counter = this.counters.pages;
    if (counter.used >= counter.max) {
      throw budgetExceededError('budget_exceeded', `页面预算耗尽：已访问 ${counter.used}，上限 ${counter.max}`);
    }
  }

  assertBrainCall(): void {
    const counter = this.counters.brain_calls;
    if (counter.used >= counter.max) {
      throw budgetExceededError(
        'brain_calls_exceeded',
        `Brain 调用预算耗尽：已调用 ${counter.used}，上限 ${counter.max}`,
      );
    }
  }

  recordCase(count = 1): void {
    this.counters.cases.used += count;
    if (this.counters.cases.used > this.counters.cases.max) {
      throw budgetExceededError(
        'case_budget_exceeded',
        `用例预算超限：${this.counters.cases.used}/${this.counters.cases.max}`,
      );
    }
  }

  recordWrite(count = 1): void {
    this.counters.writes.used += count;
    if (this.counters.writes.used > this.counters.writes.max) {
      throw budgetExceededError(
        'write_budget_exceeded',
        `写预算超限：${this.counters.writes.used}/${this.counters.writes.max}`,
      );
    }
  }

  recordPage(count = 1): void {
    this.counters.pages.used += count;
    if (this.counters.pages.used > this.counters.pages.max) {
      throw budgetExceededError(
        'budget_exceeded',
        `页面预算超限：${this.counters.pages.used}/${this.counters.pages.max}`,
      );
    }
  }

  recordBrainCall(count = 1): void {
    this.counters.brain_calls.used += count;
    if (this.counters.brain_calls.used > this.counters.brain_calls.max) {
      throw budgetExceededError(
        'brain_calls_exceeded',
        `Brain 调用超限：${this.counters.brain_calls.used}/${this.counters.brain_calls.max}`,
      );
    }
  }

  recordTokens(count: number): void {
    if (count <= 0) {
      return;
    }
    this.counters.tokens.used += count;
    if (this.counters.tokens.used > this.counters.tokens.max) {
      throw budgetExceededError(
        'token_budget_exceeded',
        `Token 预算超限：${this.counters.tokens.used}/${this.counters.tokens.max}`,
      );
    }
  }

  recordCost(usd: number): void {
    if (usd <= 0) {
      return;
    }
    this.counters.cost_usd.used += usd;
    if (this.counters.cost_usd.used > this.counters.cost_usd.max) {
      throw budgetExceededError(
        'cost_budget_exceeded',
        `成本预算超限：${this.counters.cost_usd.used}/${this.counters.cost_usd.max}`,
      );
    }
  }
}
