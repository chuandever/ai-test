import { describe, expect, it } from 'vitest';

import { AitestError } from '../../../src/core/errors.js';
import {
  DEFAULT_TASK_BUDGET_LIMITS,
  TaskBudget,
  isBudgetExceededError,
} from '../../../src/execute/budget.js';

describe('任务预算', () => {
  it('默认上限与初始快照符合任务预算字段', () => {
    const budget = new TaskBudget({ now: () => 0 });
    expect(budget.snapshot()).toEqual({
      brain_calls: { used: 0, max: 12 },
      tokens: { used: 0, max: 200_000 },
      cost_usd: { used: 0, max: 5 },
      seconds: { used: 0, max: 3600 },
      writes: { used: 0, max: 10 },
      pages: { used: 0, max: 50 },
      cases: { used: 0, max: 50 },
    });
    expect(DEFAULT_TASK_BUDGET_LIMITS.max_cases).toBe(50);
    expect(budget.toJSON()).toEqual(budget.snapshot());
    const snapshot = budget.snapshot();
    snapshot.cases.used = 99;
    snapshot.tokens.max = 1;
    expect(budget.snapshot().cases.used).toBe(0);
    expect(budget.snapshot().tokens.max).toBe(200_000);
  });

  it('支持自定义上限与恢复初始用量，非法值回退默认', () => {
    const budget = new TaskBudget({
      limits: {
        max_brain_calls: -1,
        max_tokens: Number.NaN,
        max_cost_usd: 2,
        max_seconds: 10,
        max_writes: 3,
        max_pages: 4,
        max_cases: 5,
      },
      initial: {
        brain_calls: 1,
        tokens: 100,
        cost_usd: 0.5,
        seconds: 2,
        writes: 1,
        pages: 1,
        cases: 2,
      },
      now: () => 1000,
    });
    expect(budget.snapshot()).toEqual({
      brain_calls: { used: 1, max: 12 },
      tokens: { used: 100, max: 200_000 },
      cost_usd: { used: 0.5, max: 2 },
      seconds: { used: 2, max: 10 },
      writes: { used: 1, max: 3 },
      pages: { used: 1, max: 4 },
      cases: { used: 2, max: 5 },
    });
    const weird = new TaskBudget({
      limits: { max_cases: Number.POSITIVE_INFINITY, max_writes: -5 },
      initial: { cases: -3, seconds: -1 },
      now: () => 0,
    });
    expect(weird.snapshot().cases).toEqual({ used: 0, max: 50 });
    expect(weird.snapshot().writes.max).toBe(10);
    expect(weird.snapshot().seconds.used).toBe(0);
  });

  it('时间预算按注入时钟累加已用秒数并拦截超限', () => {
    let now = 0;
    const budget = new TaskBudget({
      limits: { max_seconds: 5 },
      initial: { seconds: 1 },
      now: () => now,
    });
    expect(budget.elapsedSeconds()).toBe(0);
    now = 2500;
    expect(budget.elapsedSeconds()).toBe(2);
    expect(budget.snapshot().seconds.used).toBe(3);
    budget.assertTime();
    now = 4000;
    expect(budget.secondsUsed()).toBe(5);
    expect(() => budget.assertTime()).toThrow('时间预算耗尽');
    try {
      budget.assertTime();
    } catch (error) {
      expect(isBudgetExceededError(error)).toBe(true);
      expect((error as AitestError).details?.reason_code).toBe('time_budget_exceeded');
    }
    now = 1000;
    expect(budget.elapsedSeconds()).toBe(1);
  });

  it('用例/写/页面/Brain 调用按上限拦截并累计', () => {
    const budget = new TaskBudget({
      limits: { max_cases: 1, max_writes: 2, max_pages: 1, max_brain_calls: 1 },
      now: () => 0,
    });
    budget.assertCase();
    budget.recordCase();
    expect(() => budget.assertCase()).toThrow('用例预算耗尽');
    expect(() => budget.recordCase()).toThrow('用例预算超限');

    budget.assertWrite();
    budget.recordWrite();
    budget.assertWrite();
    budget.recordWrite();
    expect(() => budget.assertWrite()).toThrow('写预算耗尽');
    expect(() => budget.recordWrite()).toThrow('写预算超限');

    budget.assertPage();
    budget.recordPage();
    expect(() => budget.assertPage()).toThrow('页面预算耗尽');
    expect(() => budget.recordPage()).toThrow('页面预算超限');

    budget.assertBrainCall();
    budget.recordBrainCall();
    expect(() => budget.assertBrainCall()).toThrow('Brain 调用预算耗尽');
    expect(() => budget.recordBrainCall()).toThrow('Brain 调用超限');
  });

  it('Token 与成本预算累计并在超过上限时抛错', () => {
    const budget = new TaskBudget({
      limits: { max_tokens: 100, max_cost_usd: 1 },
      now: () => 0,
    });
    budget.recordTokens(0);
    budget.recordTokens(-5);
    budget.recordTokens(100);
    expect(budget.snapshot().tokens.used).toBe(100);
    expect(() => budget.recordTokens(1)).toThrow('Token 预算超限');
    budget.recordCost(0);
    budget.recordCost(-1);
    budget.recordCost(1);
    expect(budget.snapshot().cost_usd.used).toBe(1);
    expect(() => budget.recordCost(0.01)).toThrow('成本预算超限');
  });

  it('上限为 0 时禁止开始任何一项', () => {
    const zero = new TaskBudget({
      limits: { max_cases: 0, max_writes: 0, max_seconds: 0, max_brain_calls: 0, max_pages: 0 },
      now: () => 0,
    });
    expect(() => zero.assertCase()).toThrow('用例预算耗尽');
    expect(() => zero.assertWrite()).toThrow('写预算耗尽');
    expect(() => zero.assertTime()).toThrow('时间预算耗尽');
    expect(() => zero.assertBrainCall()).toThrow('Brain 调用预算耗尽');
    expect(() => zero.assertPage()).toThrow('页面预算耗尽');
  });

  it('isBudgetExceededError 只识别预算类 BLOCKED 错误', () => {
    const budgetError = new AitestError('BLOCKED', 'x', {
      details: { reason_code: 'case_budget_exceeded' },
    });
    expect(isBudgetExceededError(budgetError)).toBe(true);
    expect(
      isBudgetExceededError(new AitestError('BLOCKED', 'x', { details: { reason_code: 'task_locked' } })),
    ).toBe(false);
    expect(isBudgetExceededError(new AitestError('FAILED', 'x', { details: { reason_code: 'budget_exceeded' } }))).toBe(false);
    expect(isBudgetExceededError(new Error('x'))).toBe(false);
    expect(isBudgetExceededError({ code: 'BLOCKED' })).toBe(false);
    expect(isBudgetExceededError(new AitestError('BLOCKED', 'x'))).toBe(false);
  });
});
