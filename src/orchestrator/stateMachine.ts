import { TASK_STATES } from '../contracts/constants.js';
import { V1Error } from '../contracts/errors.js';

export type TaskState = (typeof TASK_STATES)[number];

export const TERMINAL_STATES: ReadonlySet<TaskState> = new Set<TaskState>([
  'COMPLETED',
  'FAILED',
  'CANCELLED',
]);

export const RESUMABLE_STATES: readonly TaskState[] = [
  'CREATED',
  'INTAKEN',
  'UNDERSTANDING',
  'MODEL_READY',
  'PLANNING',
  'PLAN_READY',
  'DESIGNING',
  'CASES_DRAFTED',
  'VALIDATING',
  'AWAITING_CONFIRMATION',
  'READY_TO_EXECUTE',
  'EXECUTING',
  'JUDGING',
  'DELIVERING',
];

const BLOCK_EXIT: readonly TaskState[] = [...RESUMABLE_STATES, 'CANCELLED', 'FAILED'];

/** 显式状态迁移表：只有登记在表的边允许通过，其余一律拒绝。 */
export const ALLOWED_TRANSITIONS: Readonly<Record<TaskState, readonly TaskState[]>> = {
  CREATED: ['INTAKEN', 'BLOCKED', 'FAILED', 'CANCELLED'],
  INTAKEN: ['UNDERSTANDING', 'BLOCKED', 'FAILED', 'CANCELLED'],
  UNDERSTANDING: ['MODEL_READY', 'BLOCKED', 'FAILED', 'CANCELLED'],
  MODEL_READY: ['PLANNING', 'BLOCKED', 'FAILED', 'CANCELLED'],
  PLANNING: ['PLAN_READY', 'BLOCKED', 'FAILED', 'CANCELLED'],
  PLAN_READY: ['AWAITING_CONFIRMATION', 'DESIGNING', 'BLOCKED', 'FAILED', 'CANCELLED'],
  DESIGNING: ['CASES_DRAFTED', 'BLOCKED', 'FAILED', 'CANCELLED'],
  CASES_DRAFTED: ['VALIDATING', 'BLOCKED', 'FAILED', 'CANCELLED'],
  VALIDATING: [
    'AWAITING_CONFIRMATION',
    'READY_TO_EXECUTE',
    'DESIGNING',
    'BLOCKED',
    'FAILED',
    'CANCELLED',
  ],
  AWAITING_CONFIRMATION: [
    'READY_TO_EXECUTE',
    'DESIGNING',
    'BLOCKED',
    'FAILED',
    'CANCELLED',
  ],
  READY_TO_EXECUTE: ['EXECUTING', 'AWAITING_CONFIRMATION', 'BLOCKED', 'FAILED', 'CANCELLED'],
  EXECUTING: ['JUDGING', 'BLOCKED', 'FAILED', 'CANCELLED'],
  JUDGING: ['DELIVERING', 'AWAITING_CONFIRMATION', 'BLOCKED', 'FAILED', 'CANCELLED'],
  DELIVERING: ['COMPLETED', 'BLOCKED', 'FAILED', 'CANCELLED'],
  COMPLETED: [],
  BLOCKED: BLOCK_EXIT,
  FAILED: [],
  CANCELLED: [],
};

export function isTaskState(value: unknown): value is TaskState {
  return typeof value === 'string' && (TASK_STATES as readonly string[]).includes(value);
}

export function canTransition(from: TaskState, to: TaskState): boolean {
  return ALLOWED_TRANSITIONS[from]?.includes(to) === true;
}

export function assertTransition(from: TaskState, to: TaskState): void {
  if (!canTransition(from, to)) {
    throw new V1Error('CONFIG', `非法任务状态迁移：${from} → ${to}`, {
      reasonCode: 'validation_failed',
      details: { from, to },
    });
  }
}

export function isTerminalState(state: TaskState): boolean {
  return TERMINAL_STATES.has(state);
}

/** 任务状态映射到进程退出码；用例判定结果不影响 COMPLETED。 */
export function exitCodeForTaskState(state: TaskState): number {
  if (state === 'FAILED') {
    return 1;
  }
  if (state === 'AWAITING_CONFIRMATION' || state === 'BLOCKED') {
    return 3;
  }
  return 0;
}

export type TaskNextAction = 'continue' | 'confirm' | 'input' | 'none';

export function nextActionForTaskState(state: TaskState): TaskNextAction {
  switch (state) {
    case 'AWAITING_CONFIRMATION':
      return 'confirm';
    case 'BLOCKED':
      return 'input';
    case 'COMPLETED':
    case 'FAILED':
    case 'CANCELLED':
      return 'none';
    default:
      return 'continue';
  }
}
