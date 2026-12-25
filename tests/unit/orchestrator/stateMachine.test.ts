import { describe, expect, it } from 'vitest';

import { TASK_STATES } from '../../../src/contracts/constants.js';
import { V1Error } from '../../../src/contracts/errors.js';
import {
  ALLOWED_TRANSITIONS,
  RESUMABLE_STATES,
  assertTransition,
  canTransition,
  exitCodeForTaskState,
  isTaskState,
  isTerminalState,
  nextActionForTaskState,
  type TaskState,
} from '../../../src/orchestrator/stateMachine.js';

describe('orchestrator/stateMachine', () => {
  it('登记全部任务状态与合法迁移边', () => {
    expect(Object.keys(ALLOWED_TRANSITIONS).sort()).toEqual([...TASK_STATES].sort());
    expect(canTransition('CREATED', 'INTAKEN')).toBe(true);
    expect(canTransition('CREATED', 'COMPLETED')).toBe(false);
    expect(canTransition('UNDERSTANDING', 'MODEL_READY')).toBe(true);
    expect(canTransition('PLAN_READY', 'AWAITING_CONFIRMATION')).toBe(true);
    expect(canTransition('PLAN_READY', 'DESIGNING')).toBe(true);
    expect(canTransition('AWAITING_CONFIRMATION', 'DESIGNING')).toBe(true);
    expect(canTransition('VALIDATING', 'DESIGNING')).toBe(true);
    expect(canTransition('COMPLETED', 'EXECUTING')).toBe(false);
    expect(canTransition('CANCELLED', 'CREATED')).toBe(false);
    for (const state of RESUMABLE_STATES) {
      expect(ALLOWED_TRANSITIONS.BLOCKED).toContain(state);
    }
  });

  it('拒绝非法迁移并返回 CONFIG/validation_failed', () => {
    expect(() => assertTransition('CREATED', 'COMPLETED')).toThrow(V1Error);
    try {
      assertTransition('COMPLETED', 'EXECUTING');
      throw new Error('expected failure');
    } catch (error) {
      expect(error).toBeInstanceOf(V1Error);
      const v1 = error as V1Error;
      expect(v1.code).toBe('CONFIG');
      expect(v1.reasonCode).toBe('validation_failed');
      expect(v1.details).toEqual({ from: 'COMPLETED', to: 'EXECUTING' });
    }
    expect(() => assertTransition('BLOCKED', 'MODEL_READY')).not.toThrow();
  });

  it('终端状态、退出码与 next_action 映射', () => {
    expect(isTerminalState('COMPLETED')).toBe(true);
    expect(isTerminalState('FAILED')).toBe(true);
    expect(isTerminalState('CANCELLED')).toBe(true);
    expect(isTerminalState('EXECUTING')).toBe(false);

    const exitCodes: Record<string, number> = {
      COMPLETED: 0,
      CANCELLED: 0,
      CREATED: 0,
      INTAKEN: 0,
      AWAITING_CONFIRMATION: 3,
      BLOCKED: 3,
      FAILED: 1,
      EXECUTING: 0,
    };
    for (const [state, expected] of Object.entries(exitCodes)) {
      expect(exitCodeForTaskState(state as TaskState)).toBe(expected);
    }

    expect(nextActionForTaskState('AWAITING_CONFIRMATION')).toBe('confirm');
    expect(nextActionForTaskState('BLOCKED')).toBe('input');
    expect(nextActionForTaskState('COMPLETED')).toBe('none');
    expect(nextActionForTaskState('FAILED')).toBe('none');
    expect(nextActionForTaskState('CANCELLED')).toBe('none');
    expect(nextActionForTaskState('READY_TO_EXECUTE')).toBe('continue');
    expect(nextActionForTaskState('INTAKEN')).toBe('continue');
  });

  it('isTaskState 校验枚举值', () => {
    expect(isTaskState('CREATED')).toBe(true);
    expect(isTaskState('NOPE')).toBe(false);
    expect(isTaskState(undefined)).toBe(false);
    expect(isTaskState(123)).toBe(false);
  });
});
