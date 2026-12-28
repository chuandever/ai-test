import { DEFAULT_MAX_ATTEMPTS } from '../brain/adapter.js';
import { nextAttemptRequest } from '../brain/contextBuilder.js';
import { computeRetryDelayMs, isRetryableBrainError, retryAfterMsOf } from '../brain/retry.js';
import { V1Error } from '../contracts/errors.js';
import type {
  BrainAdapter,
  BrainInvokeOptions,
  BrainRequest,
  BrainResponse,
  ConfigV1,
  Gap,
  InputBundle,
  QuestionV1,
  SystemModel,
  TestPlan,
} from '../contracts/types.js';
import { buildCapabilityTable, type CapabilityTableView } from './capability.js';
import {
  buildPlanRequest,
  normalizeTestPlan,
  type PlanBuildContext,
} from './planBuilder.js';
import { validateTestPlan } from './planValidator.js';

export * from './risk.js';
export * from './coverage.js';
export * from './capability.js';
export * from './planBuilder.js';
export * from './planValidator.js';
export * from './outOfScope.js';

interface RetryValidationError {
  path: string;
  code: string;
  message: string;
}

export interface RunPlanOptions {
  maxAttempts?: number;
  sleep?: (ms: number) => Promise<void>;
  retryBaseDelayMs?: number;
  promptVersion?: string;
  language?: string;
  capabilityTable?: CapabilityTableView;
}

export interface RunPlanInput {
  bundle: InputBundle;
  model: SystemModel;
  adapter: BrainAdapter;
  config: ConfigV1;
  taskId: string;
  taskDir?: string;
  now?: Date;
  options?: RunPlanOptions;
}

export interface RunPlanResult {
  plan: TestPlan;
  questions: QuestionV1[];
  gaps: Gap[];
  attempts: number;
  warnings: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function invokeSingleAttempt(
  adapter: BrainAdapter,
  request: BrainRequest,
  options?: BrainInvokeOptions,
): Promise<BrainResponse> {
  if (typeof adapter.invokeSingleAttempt === 'function') {
    return adapter.invokeSingleAttempt(request, options);
  }
  return adapter.invoke(request, options);
}

function validationErrorsFromError(error: V1Error): RetryValidationError[] {
  const raw = error.details?.validation_errors;
  const errors: RetryValidationError[] = [];
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (
        isRecord(item) &&
        typeof item.path === 'string' &&
        typeof item.code === 'string' &&
        typeof item.message === 'string'
      ) {
        errors.push({ path: item.path, code: item.code, message: item.message });
      }
    }
  }
  if (errors.length === 0) {
    errors.push({ path: '$', code: error.code, message: error.message });
  }
  return errors;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function asQuestions(value: unknown): QuestionV1[] {
  return Array.isArray(value) ? (value.filter(isRecord) as unknown as QuestionV1[]) : [];
}

function asGaps(value: unknown): Gap[] {
  return Array.isArray(value) ? (value.filter(isRecord) as unknown as Gap[]) : [];
}

export async function runPlan(input: RunPlanInput): Promise<RunPlanResult> {
  const options = input.options ?? {};
  const now = input.now ?? new Date();
  const capabilityTable = options.capabilityTable ?? buildCapabilityTable(input.bundle);
  const buildContext: PlanBuildContext = {
    bundle: input.bundle,
    model: input.model,
    taskId: input.taskId,
    config: input.config,
    now,
    capabilityTable,
  };
  let request = buildPlanRequest(
    { ...buildContext, now },
    { promptVersion: options.promptVersion ?? input.config.brain.prompt_version },
  );
  const maxAttempts = Math.max(
    1,
    options.maxAttempts ?? input.config.brain.max_attempts ?? DEFAULT_MAX_ATTEMPTS,
  );
  const sleep = options.sleep ?? defaultSleep;
  const baseDelayMs = options.retryBaseDelayMs ?? 500;
  const acceptanceCriteria = (input.bundle.task?.acceptance_criteria ?? []).map((item) => item.id);

  let lastErrors: RetryValidationError[] = [];
  let lastWarnings: string[] = [];
  let attempts = 0;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    attempts = attempt;
    let response: BrainResponse;
    try {
      response = await invokeSingleAttempt(input.adapter, request);
    } catch (error) {
      if (!(error instanceof V1Error) || !isRetryableBrainError(error)) {
        throw error;
      }
      const isValidationError =
        error.code === 'BRAIN_SCHEMA_INVALID' || error.code === 'BRAIN_SEMANTIC_INVALID';
      if (!isValidationError) {
        lastErrors = [{ path: '$', code: error.code, message: error.message }];
        if (attempt < maxAttempts) {
          const delay = computeRetryDelayMs(attempt, retryAfterMsOf(error), baseDelayMs);
          if (delay > 0) {
            await sleep(delay);
          }
          request = nextAttemptRequest(request, { attempt: attempt + 1, now });
          continue;
        }
        throw error;
      }
      lastErrors = validationErrorsFromError(error);
      if (attempt < maxAttempts) {
        request = nextAttemptRequest(request, {
          attempt: attempt + 1,
          now,
          validation_errors: lastErrors,
        });
        continue;
      }
      throw new V1Error(
        'BLOCKED',
        `Brain 测试计划在 ${attempts} 次尝试后仍未通过校验：${lastErrors[0]?.message ?? error.message}`,
        {
          reasonCode: 'brain_invalid_after_retries',
          hint: '检查 Brain 输出或补充系统模型证据后重试',
          details: {
            validation_errors: lastErrors,
            attempts,
            warnings: lastWarnings,
            last_error_code: error.code,
          },
        },
      );
    }

    lastWarnings = (response.warnings ?? []).map((warning) => warning.message);
    const output = response.output;
    if (!isRecord(output) || !isRecord(output.test_plan)) {
      lastErrors = [
        {
          path: '$.output.test_plan',
          code: 'plan_incomplete',
          message: `Brain 未返回可用的测试计划（status=${response.status}）`,
        },
      ];
    } else {
      const candidate = normalizeTestPlan(output.test_plan, {
        ...buildContext,
        topQuestions: asQuestions(output.questions),
        topGaps: asGaps(output.gaps),
      });
      const validation = validateTestPlan(candidate, {
        taskId: input.taskId,
        bundle: input.bundle,
        model: input.model,
        acceptanceCriteria,
        config: input.config,
        capabilityTable: capabilityTable.names,
        capabilityTableEntries: capabilityTable.entries,
      });
      if (validation.valid) {
        return {
          plan: candidate,
          questions: candidate.questions ?? [],
          gaps: asGaps(output.gaps),
          attempts,
          warnings: lastWarnings,
        };
      }
      lastErrors = validation.errors;
    }
    if (attempt < maxAttempts) {
      request = nextAttemptRequest(request, {
        attempt: attempt + 1,
        now,
        validation_errors: lastErrors,
      });
    }
  }

  throw new V1Error(
    'BLOCKED',
    `测试计划在 ${attempts} 次尝试后仍未通过校验：${lastErrors[0]?.message ?? '未知错误'}`,
    {
      reasonCode: 'brain_invalid_after_retries',
      hint: '检查 Brain 输出或补充系统模型证据后重试',
      details: {
        validation_errors: lastErrors,
        attempts,
        warnings: lastWarnings,
      },
    },
  );
}
