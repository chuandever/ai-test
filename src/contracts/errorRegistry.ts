export const REASON_CODE_GROUPS = {
  general: [
    'invalid_argument',
    'task_not_found',
    'task_locked',
    'validation_failed',
    'schema_invalid',
    'checkpoint_mismatch',
    'internal_error',
    'unrecoverable_io',
    'browser_unavailable',
  ],
  input: [
    'input_missing_target',
    'input_missing_goal',
    'credentials_missing',
    'input_missing_approval_ref',
    'brain_config_missing',
    'material_unreadable',
    'material_unsupported',
    'material_truncated',
    'untrusted_material_too_large',
  ],
  model: [
    'model_missing_required_section',
    'model_missing_source',
    'model_unknown_ref',
    'model_duplicate_id',
    'model_invalid',
  ],
  plan: [
    'plan_uncovered_acceptance_criterion',
    'plan_missing_oracle',
    'plan_invalid_ref',
    'plan_write_out_of_phase',
    'plan_incomplete',
  ],
  case: [
    'case_schema_invalid',
    'case_action_unsupported',
    'case_expected_item_without_source',
    'case_expected_item_uncovered',
    'case_empty_assertion',
    'case_unknown_test_point',
    'case_write_not_allowed',
    'case_capability_unknown',
    'case_static_invalid',
  ],
  confirmation: [
    'confirmation_required',
    'confirmation_hash_mismatch',
    'write_approval_required',
  ],
  verdict: [
    'all_expected_items_verified',
    'assertion_failed',
    'step_failed',
    'expected_item_uncovered',
    'expected_item_manual_missing',
    'evidence_insufficient',
    'capability_missing',
    'blocked_environment',
    'blocked_data',
    'blocked_tool',
    'blocked_irreversible',
    'write_not_authorized',
    'dual_channel_conflict',
    'manual_review_required',
    'human_override',
  ],
  write: [
    'no_write_auth',
    'write_scope',
    'irreversible_not_allowed',
    'out_of_phase_write',
    'data_missing_account',
  ],
  brain: [
    'invalid_request',
    'backend_unreachable',
    'token_missing',
    'token_rejected',
    'request_timeout',
    'too_many_requests',
    'json_parse_failed',
    'schema_violation',
    'missing_source',
    'unknown_ref',
    'missing_binding',
    'instruction_echo',
    'refused',
    'brain_invalid_after_retries',
    'brain_calls_exceeded',
    'token_budget_exceeded',
    'cost_budget_exceeded',
  ],
  task: [
    'gate_failed',
    'budget_exceeded',
    'time_budget_exceeded',
    'case_budget_exceeded',
    'write_budget_exceeded',
    'triage_failed',
    'internal_error',
  ],
  knowledge: [
    'knowledge_stale',
    'knowledge_version_mismatch',
    'recipe_invalid',
    'knowledge_not_found',
  ],
  evaluation: ['suite_schema_invalid', 'gate_failed'],
} as const;

export type ReasonCodeGroup = keyof typeof REASON_CODE_GROUPS;

export type ReasonCode =
  (typeof REASON_CODE_GROUPS)[ReasonCodeGroup][number];

export const ALL_REASON_CODES: readonly ReasonCode[] = Array.from(
  new Set<ReasonCode>(Object.values(REASON_CODE_GROUPS).flatMap((group) => [...group])),
).sort() as ReasonCode[];

const REASON_CODE_SET = new Set<string>(ALL_REASON_CODES);

export function isReasonCode(value: unknown): value is ReasonCode {
  return typeof value === 'string' && REASON_CODE_SET.has(value);
}

export interface ErrorCodeSpec {
  readonly exitCode: number;
  readonly typicalReasonCodes: readonly ReasonCode[];
}

export const ERROR_CODES = {
  USAGE: { exitCode: 2, typicalReasonCodes: ['invalid_argument'] },
  NOT_FOUND: { exitCode: 1, typicalReasonCodes: ['task_not_found', 'knowledge_not_found'] },
  CONFIG: {
    exitCode: 1,
    typicalReasonCodes: ['validation_failed', 'schema_invalid', 'checkpoint_mismatch'],
  },
  CONFIG_MISSING_INPUT: {
    exitCode: 3,
    typicalReasonCodes: [
      'input_missing_target',
      'input_missing_goal',
      'credentials_missing',
      'brain_config_missing',
    ],
  },
  BLOCKED: {
    exitCode: 3,
    typicalReasonCodes: [
      'no_write_auth',
      'write_scope',
      'write_approval_required',
      'capability_missing',
      'evidence_insufficient',
      'gate_failed',
      'budget_exceeded',
      'task_locked',
      'model_invalid',
      'plan_incomplete',
      'case_static_invalid',
      'brain_invalid_after_retries',
      'instruction_echo',
    ],
  },
  IRREVERSIBLE_DENIED: { exitCode: 3, typicalReasonCodes: ['irreversible_not_allowed'] },
  DATA_MISSING_ACCOUNT: { exitCode: 3, typicalReasonCodes: ['data_missing_account'] },
  OUT_OF_PHASE_WRITE: { exitCode: 3, typicalReasonCodes: ['out_of_phase_write'] },
  FAILED: { exitCode: 1, typicalReasonCodes: ['internal_error', 'unrecoverable_io'] },
  ENV: { exitCode: 1, typicalReasonCodes: ['browser_unavailable'] },
  INPUT_INVALID: {
    exitCode: 2,
    typicalReasonCodes: ['untrusted_material_too_large', 'material_unreadable'],
  },
  BRAIN_REQUEST_INVALID: { exitCode: 2, typicalReasonCodes: ['invalid_request'] },
  BRAIN_UNAVAILABLE: { exitCode: 1, typicalReasonCodes: ['backend_unreachable'] },
  BRAIN_AUTH_FAILED: { exitCode: 1, typicalReasonCodes: ['token_missing', 'token_rejected'] },
  BRAIN_TIMEOUT: { exitCode: 1, typicalReasonCodes: ['request_timeout'] },
  BRAIN_RATE_LIMITED: { exitCode: 1, typicalReasonCodes: ['too_many_requests'] },
  BRAIN_SCHEMA_INVALID: {
    exitCode: 1,
    typicalReasonCodes: ['json_parse_failed', 'schema_violation'],
  },
  BRAIN_SEMANTIC_INVALID: {
    exitCode: 1,
    typicalReasonCodes: ['missing_source', 'unknown_ref', 'instruction_echo'],
  },
  BRAIN_REFUSED: { exitCode: 3, typicalReasonCodes: ['refused'] },
  BRAIN_BUDGET_EXCEEDED: {
    exitCode: 3,
    typicalReasonCodes: ['brain_calls_exceeded', 'token_budget_exceeded'],
  },
  KNOWLEDGE_STALE: {
    exitCode: 3,
    typicalReasonCodes: ['knowledge_version_mismatch', 'recipe_invalid'],
  },
  EVAL_INVALID: { exitCode: 2, typicalReasonCodes: ['suite_schema_invalid'] },
} as const satisfies Record<string, ErrorCodeSpec>;

export type ErrorCodeV1 = keyof typeof ERROR_CODES;

export const ALL_ERROR_CODES: readonly ErrorCodeV1[] = Object.keys(ERROR_CODES) as ErrorCodeV1[];

export function isErrorCode(value: unknown): value is ErrorCodeV1 {
  return typeof value === 'string' && value in ERROR_CODES;
}

export function exitCodeForErrorCode(code: ErrorCodeV1): number {
  return ERROR_CODES[code].exitCode;
}

export function typicalReasonCodes(code: ErrorCodeV1): readonly ReasonCode[] {
  return ERROR_CODES[code].typicalReasonCodes;
}

export function defaultReasonCodeForErrorCode(code: ErrorCodeV1): ReasonCode | undefined {
  return ERROR_CODES[code].typicalReasonCodes[0];
}
