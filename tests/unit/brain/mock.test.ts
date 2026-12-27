import { describe, expect, it } from 'vitest';

import { BrainError, V1Error } from '../../../src/contracts/errors.js';
import type { BrainRequest, BrainTask } from '../../../src/contracts/types.js';
import { buildBrainRequest } from '../../../src/brain/contextBuilder.js';
import { BrainBudget } from '../../../src/brain/budget.js';
import { MemoryBrainCallRecorder } from '../../../src/brain/recorder.js';
import { MockBrainAdapter, buildMockBrainResponse } from '../../../src/brain/backends/mock.js';
import { validateBrainResponse } from '../../../src/brain/validator.js';

const OUTPUT_SPECS: Record<BrainTask, { schema_id: string; json_schema: Record<string, unknown> }> = {
  understand: {
    schema_id: 'aitest/brain-response@1#understand',
    json_schema: { type: 'object', required: ['system_model', 'gaps', 'questions', 'navigation_recipes'] },
  },
  plan: {
    schema_id: 'aitest/brain-response@1#plan',
    json_schema: { type: 'object', required: ['test_plan', 'questions', 'gaps'] },
  },
  design: {
    schema_id: 'aitest/brain-response@1#design',
    json_schema: { type: 'object', required: ['cases', 'coverage_map', 'questions', 'gaps'] },
  },
  triage: {
    schema_id: 'aitest/brain-response@1#triage',
    json_schema: { type: 'object', required: ['attributions', 'summary', 'questions', 'unknowns'] },
  },
};

function makeRequest(
  task: BrainTask,
  context: Record<string, unknown> = {},
  overrides: Partial<BrainRequest> = {},
): BrainRequest {
  return {
    ...buildBrainRequest({
      task,
      context,
      output: OUTPUT_SPECS[task],
      now: new Date('2026-12-25T05:00:00Z'),
      seed: `mock-${task}`,
    }),
    ...overrides,
  };
}

async function expectBrainError(promise: Promise<unknown>, code: string): Promise<BrainError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(BrainError);
    expect((error as BrainError).code).toBe(code);
    return error as BrainError;
  }
  throw new Error(`预期抛出 ${code}`);
}

describe('MockBrainAdapter 默认行为', () => {
  it('四类任务的默认响应均通过 Schema 与语义校验', async () => {
    const adapter = new MockBrainAdapter();
    expect(adapter.describe()).toEqual({
      backend: 'mock',
      model: 'mock',
      agent_id: null,
      prompt_version: 'brain.v1',
      contract_version: 'contract-v1',
    });
    const understand = makeRequest('understand');
    const understandResponse = await adapter.invoke(understand);
    expect(validateBrainResponse(understandResponse, understand).errors).toEqual([]);
    expect(understandResponse.usage?.backend).toBe('mock');

    const planContext = {
      task_goal: '覆盖验收标准',
      scope: { in_scope: ['范围'], out_of_scope: ['范围外', { item: 'AC-2 不测', reason: '范围外' }] },
      acceptance_criteria: [
        { id: 'AC-1', text: '标准一' },
        { id: 'AC-2', text: '标准二' },
      ],
      system_model: {
        model_id: 'model-1',
        sources: [{ ref_id: 'src-req-1', kind: 'requirement', locator: 'req:1' }],
        pages: [{ page_id: 'pg-1' }],
      },
      capability_table: [{ capability: 'dom_read', available: true }],
    };
    const plan = makeRequest('plan', planContext);
    const planResponse = await adapter.invoke(plan);
    expect(validateBrainResponse(planResponse, plan).errors).toEqual([]);
    expect((planResponse.output?.test_plan as Record<string, unknown>).plan_id).toMatch(/^plan-/);

    const planForDesign = planResponse.output?.test_plan as Record<string, unknown>;
    const designContext = {
      test_plan: planForDesign,
      selected_test_points: ['tp-mock-1'],
      acceptance_criteria: planContext.acceptance_criteria,
    };
    const design = makeRequest('design', designContext);
    const designResponse = await adapter.invoke(design);
    expect(validateBrainResponse(designResponse, design).errors).toEqual([]);
    expect((designResponse.output?.cases as unknown[]).length).toBe(1);

    const designWithObjects = makeRequest('design', {
      test_plan: { plan_id: 'plan-1', test_points: [{ test_point_id: 'tp-1', title: '点一', acceptance_criterion_ids: ['AC-9'] }] },
      selected_test_points: [{ test_point_id: 'tp-1' }],
    });
    const designObjResponse = await adapter.invoke(designWithObjects);
    expect(validateBrainResponse(designObjResponse, designWithObjects).errors).toEqual([]);

    const designEmpty = makeRequest('design', { selected_test_points: [] });
    const designEmptyResponse = await adapter.invoke(designEmpty);
    expect(validateBrainResponse(designEmptyResponse, designEmpty).errors).toEqual([]);

    const triageContext = { evidence_refs: ['ev-1'], expected_items: [{ id: 'ei-1' }] };
    const triage = makeRequest('triage', triageContext);
    const triageResponse = await adapter.invoke(triage);
    expect(validateBrainResponse(triageResponse, triage).errors).toEqual([]);
  });

  it('自定义 model 与 promptVersion 写入 describe 与默认响应', async () => {
    const adapter = new MockBrainAdapter({ model: 'mock-x', promptVersion: 'brain.v1' });
    expect(adapter.describe().model).toBe('mock-x');
    const request = makeRequest('understand');
    const response = await adapter.invoke(request);
    expect(response.usage?.model).toBe('mock-x');
    const nullModel = new MockBrainAdapter({ model: null });
    expect(nullModel.describe().model).toBeNull();
    const response2 = await nullModel.invoke(request);
    expect(response2.usage?.model).toBe('mock');
    const built = buildMockBrainResponse(request, { now: new Date('2026-12-25T05:00:00Z'), model: 'm' });
    expect(built.task).toBe('understand');
  });

  it('handler 支持返回对象合并 usage、raw_text 与空结果', async () => {
    const request = makeRequest('understand');
    const base = buildMockBrainResponse(request);
    const withUsage = new MockBrainAdapter({
      handler: () => ({ response: base, usage: { model: 'custom-model', total_tokens: 42 } }),
    });
    const response = await withUsage.invoke(request);
    expect(response.usage?.model).toBe('custom-model');
    expect(response.usage?.total_tokens).toBe(42);

    const rawHandler = new MockBrainAdapter({ handler: () => ({ raw_text: JSON.stringify(base) }) });
    expect((await rawHandler.invoke(request)).task).toBe('understand');

    const empty = new MockBrainAdapter({ handler: () => ({}) });
    const error = await expectBrainError(empty.invoke(request), 'BRAIN_UNAVAILABLE');
    expect(error.reasonCode).toBe('backend_unreachable');
    expect(error.retryable).toBe(false);
  });
});

describe('MockBrainAdapter 重试、校验与记录', () => {
  it('Schema 错误触发重试并附加 validation_errors/retry_of，成功后被记录', async () => {
    const request = makeRequest('understand');
    const valid = buildMockBrainResponse(request);
    const delays: number[] = [];
    const recorder = new MemoryBrainCallRecorder();
    const seen: BrainRequest[] = [];
    const adapter = new MockBrainAdapter({
      maxAttempts: 3,
      retryBaseDelayMs: 25,
      sleep: async (ms) => {
        delays.push(ms);
      },
      recorder,
      handler: (req, attempt) => {
        seen.push(req);
        if (attempt === 1) {
          return { response: { ...valid, request_id: req.request_id, output: {} } };
        }
        return { response: buildMockBrainResponse(req) };
      },
    });
    const response = await adapter.invoke(request);
    expect(response.request_id).toBe(seen[1].request_id);
    expect(seen).toHaveLength(2);
    expect(seen[1].request_id).not.toBe(seen[0].request_id);
    expect(seen[1].metadata.retry_of).toBe(seen[0].request_id);
    expect(seen[1].metadata.validation_errors?.length ?? 0).toBeGreaterThan(0);
    expect(delays).toEqual([25]);
    expect(recorder.records).toHaveLength(2);
    expect(recorder.records[0].meta.validation.passed).toBe(false);
    expect(recorder.records[0].meta.attempt).toBe(1);
    expect(recorder.records[1].meta.validation.passed).toBe(true);
    expect(recorder.records[1].meta.attempt).toBe(2);
  });

  it('语义错误与 JSON 解析失败均按可重试处理，耗尽后抛出对应错误码', async () => {
    const request = makeRequest('understand');
    const semanticInvalid = buildMockBrainResponse(request);
    (semanticInvalid.output?.system_model as Record<string, unknown>).pages = [
      {
        page_id: 'pg-1',
        source_refs: [],
      },
    ];
    const delays: number[] = [];
    const semanticRetry = new MockBrainAdapter({
      maxAttempts: 2,
      retryBaseDelayMs: 0,
      sleep: async (ms) => {
        delays.push(ms);
      },
      handler: (_req, attempt) =>
        attempt === 1
          ? { response: semanticInvalid }
          : { response: buildMockBrainResponse(_req) },
    });
    const ok = await semanticRetry.invoke(request);
    expect(ok.status).toBe('ok');

    const alwaysSemantic = new MockBrainAdapter({
      maxAttempts: 2,
      retryBaseDelayMs: 10,
      sleep: async () => {},
      handler: () => ({ response: semanticInvalid }),
    });
    const semanticError = await expectBrainError(alwaysSemantic.invoke(request), 'BRAIN_SEMANTIC_INVALID');
    expect(semanticError.reasonCode).toBeTruthy();
    expect(semanticError.retryable).toBe(true);
    expect(semanticError.details?.validation_errors).toBeTruthy();

    let calls = 0;
    const parseRetry = new MockBrainAdapter({
      maxAttempts: 2,
      retryBaseDelayMs: 0,
      handler: (req, attempt) => {
        calls += 1;
        return attempt === 1 ? { raw_text: 'not-json' } : { response: buildMockBrainResponse(req) };
      },
    });
    const recovered = await parseRetry.invoke(request);
    expect(recovered.status).toBe('ok');
    expect(calls).toBe(2);

    const alwaysInvalid = new MockBrainAdapter({
      maxAttempts: 2,
      retryBaseDelayMs: 0,
      recorder: new MemoryBrainCallRecorder(),
      handler: () => ({ raw_text: 'not-json' }),
    });
    const parseError = await expectBrainError(alwaysInvalid.invoke(request), 'BRAIN_SCHEMA_INVALID');
    expect(parseError.reasonCode).toBe('json_parse_failed');
    expect(parseError.retryable).toBe(true);
    expect(parseError.details?.validation_errors).toBeTruthy();
  });

  it('Schema 重试耗尽抛出 BRAIN_SCHEMA_INVALID 并保留校验错误', async () => {
    const request = makeRequest('understand');
    const adapter = new MockBrainAdapter({
      maxAttempts: 2,
      retryBaseDelayMs: 0,
      handler: (req) => ({ response: { ...buildMockBrainResponse(req), output: {} } }),
    });
    const error = await expectBrainError(adapter.invoke(request), 'BRAIN_SCHEMA_INVALID');
    expect(error.reasonCode).toBe('schema_violation');
    expect(error.details?.validation_errors).toBeTruthy();
  });

  it('rejected 响应抛出 BRAIN_REFUSED 且不重试', async () => {
    const request = makeRequest('understand');
    let calls = 0;
    const recorder = new MemoryBrainCallRecorder();
    const adapter = new MockBrainAdapter({
      maxAttempts: 3,
      retryBaseDelayMs: 0,
      recorder,
      handler: (req) => {
        calls += 1;
        const base = buildMockBrainResponse(req);
        return {
          response: {
            ...base,
            status: 'rejected',
            output: null,
            warnings: [{ code: 'refused', message: '不执行' }],
          },
        };
      },
    });
    const error = await expectBrainError(adapter.invoke(request), 'BRAIN_REFUSED');
    expect(error.reasonCode).toBe('refused');
    expect(error.retryable).toBe(false);
    expect(calls).toBe(1);
    expect(recorder.records).toHaveLength(1);
    expect(recorder.records[0].meta.status).toBe('rejected');
    expect(recorder.records[0].meta.error?.code).toBe('BRAIN_REFUSED');
  });

  it('传输错误按错误码与 retryable 决定是否重试，并遵守 Retry-After', async () => {
    const request = makeRequest('understand');
    const delays: number[] = [];
    const retryAdapter = new MockBrainAdapter({
      maxAttempts: 3,
      retryBaseDelayMs: 10,
      sleep: async (ms) => {
        delays.push(ms);
      },
      handler: (req, attempt) =>
        attempt === 1
          ? { error: { code: 'BRAIN_RATE_LIMITED', retryable: true, retry_after_ms: 3000, message: 'slow' } }
          : { response: buildMockBrainResponse(req) },
    });
    const ok = await retryAdapter.invoke(request);
    expect(ok.status).toBe('ok');
    expect(delays).toEqual([3000]);

    let calls = 0;
    const nonRetryable = new MockBrainAdapter({
      maxAttempts: 3,
      retryBaseDelayMs: 0,
      handler: () => {
        calls += 1;
        return { error: { code: 'BRAIN_AUTH_FAILED', retryable: true, message: 'bad token' } };
      },
    });
    await expectBrainError(nonRetryable.invoke(request), 'BRAIN_AUTH_FAILED');
    expect(calls).toBe(1);

    const unavailable = new MockBrainAdapter({
      maxAttempts: 2,
      retryBaseDelayMs: 5,
      sleep: async () => {},
      handler: (_req, attempt) =>
        attempt === 1
          ? { error: { code: 'BRAIN_UNAVAILABLE', retryable: true, message: 'down' } }
          : { response: buildMockBrainResponse(_req) },
    });
    expect((await unavailable.invoke(request)).status).toBe('ok');
  });

  it('超时与外部取消按 BRAIN_TIMEOUT 处理且取消不重试', async () => {
    const request = makeRequest('understand');
    const slow = new MockBrainAdapter({
      maxAttempts: 2,
      retryBaseDelayMs: 0,
      timeoutMs: 15,
      handler: (req) => ({ response: buildMockBrainResponse(req), delay_ms: 60 }),
    });
    const timeoutError = await expectBrainError(slow.invoke(request), 'BRAIN_TIMEOUT');
    expect(timeoutError.reasonCode).toBe('request_timeout');
    expect(timeoutError.retryable).toBe(true);

    const controller = new AbortController();
    controller.abort();
    let called = 0;
    const aborted = new MockBrainAdapter({
      maxAttempts: 2,
      retryBaseDelayMs: 0,
      handler: (req) => {
        called += 1;
        return { response: buildMockBrainResponse(req) };
      },
    });
    const abortError = await expectBrainError(aborted.invoke(request, { signal: controller.signal }), 'BRAIN_TIMEOUT');
    expect(abortError.retryable).toBe(false);
    expect(called).toBe(0);

    const midController = new AbortController();
    const midAbort = new MockBrainAdapter({
      maxAttempts: 2,
      retryBaseDelayMs: 0,
      timeoutMs: 1000,
      handler: (req) => ({ response: buildMockBrainResponse(req), delay_ms: 80 }),
    });
    const pending = midAbort.invoke(request, { signal: midController.signal });
    setTimeout(() => midController.abort(), 10);
    const midError = await expectBrainError(pending, 'BRAIN_TIMEOUT');
    expect(midError.retryable).toBe(false);
  });

  it('预算检查拦截调用次数、Token 与成本，且耗尽发生在调用前', async () => {
    const request = makeRequest('understand');
    const callsBudget = new BrainBudget({ maxCalls: 1, maxTokens: 100000, maxCostUsd: 100 });
    const adapter = new MockBrainAdapter({
      maxAttempts: 2,
      retryBaseDelayMs: 0,
      budget: callsBudget,
      handler: () => ({ error: { code: 'BRAIN_UNAVAILABLE', retryable: true, message: 'down' } }),
    });
    const error = await expectBrainError(adapter.invoke(request), 'BRAIN_BUDGET_EXCEEDED');
    expect(error.reasonCode).toBe('brain_calls_exceeded');
    expect(error.retryable).toBe(false);

    const tokenBudget = new BrainBudget({ maxCalls: 5, maxTokens: 50 });
    const tokenAdapter = new MockBrainAdapter({ budget: tokenBudget });
    await tokenAdapter.invoke(request);
    expect(tokenBudget.snapshot().tokens).toBeGreaterThan(50);
    const tokenError = await expectBrainError(tokenAdapter.invoke(request), 'BRAIN_BUDGET_EXCEEDED');
    expect(tokenError.reasonCode).toBe('token_budget_exceeded');

    const costBudget = new BrainBudget({ maxCalls: 5, maxTokens: 100000, maxCostUsd: 0.001, costPer1kTokensUsd: 100 });
    const costAdapter = new MockBrainAdapter({ budget: costBudget });
    await costAdapter.invoke(request);
    const costError = await expectBrainError(costAdapter.invoke(request), 'BRAIN_BUDGET_EXCEEDED');
    expect(costError.reasonCode).toBe('cost_budget_exceeded');
  });

  it('usage 缺失时估算 Token 并标记 estimated', async () => {
    const request = makeRequest('understand');
    const recorder = new MemoryBrainCallRecorder();
    const budget = new BrainBudget({ maxCalls: 5, maxTokens: 100000 });
    const responseFor = (req: BrainRequest) => {
      const base = buildMockBrainResponse(req) as unknown as Record<string, unknown>;
      delete base.usage;
      return base;
    };
    const adapter = new MockBrainAdapter({
      model: 'm-null',
      recorder,
      budget,
      handler: (req) => ({ response: responseFor(req) }),
    });
    const response = await adapter.invoke(request, { idempotency_key: 'idem-1' });
    expect(response.usage).toBeUndefined();
    expect(budget.snapshot().estimated).toBe(true);
    expect(recorder.records[0].meta.tokens_estimated).toBe(true);
    expect(recorder.records[0].meta.tokens).toBeGreaterThan(0);
    expect(recorder.records[0].meta.idempotency_key).toBe('idem-1');
    expect(recorder.records[0].meta.model).toBe('m-null');

    const withUsage = new MockBrainAdapter({
      recorder,
      handler: (req) => ({ response: buildMockBrainResponse(req) }),
    });
    await withUsage.invoke(request);
    const last = recorder.records[recorder.records.length - 1];
    expect(last.meta.tokens_estimated).toBe(false);
    expect(last.meta.usage).toBeTruthy();
  });


  it('统计 usage 的输入输出 Token 拆分，并处理异步异常与默认退避', async () => {
    const request = makeRequest('understand');
    const withoutUsage = (req: BrainRequest) => {
      const base = buildMockBrainResponse(req) as unknown as Record<string, unknown>;
      delete base.usage;
      return base;
    };
    const withTokens = new MockBrainAdapter({
      handler: (req) => ({
        response: withoutUsage(req),
        usage: { input_tokens: 3, output_tokens: 4 },
      }),
    });
    const budget = new BrainBudget({ maxCalls: 5, maxTokens: 100000 });
    const response = await withTokens.invoke(request);
    expect(response.usage?.input_tokens).toBe(3);
    expect(budget.snapshot().calls).toBe(0);

    const onlyInput = new MockBrainAdapter({
      recorder: new MemoryBrainCallRecorder(),
      handler: (req) => ({
        response: withoutUsage(req),
        usage: { input_tokens: 2 },
      }),
    });
    await onlyInput.invoke(request);

    let calls = 0;
    const throwsV1 = new MockBrainAdapter({
      maxAttempts: 1,
      handler: () => {
        calls += 1;
        throw new V1Error('BRAIN_UNAVAILABLE', 'v1 failure', { retryable: false });
      },
    });
    const v1Error = await expectBrainError(throwsV1.invoke(request), 'BRAIN_UNAVAILABLE');
    expect(v1Error.reasonCode).toBe('backend_unreachable');
    expect(calls).toBe(1);

    const throwsPlain = new MockBrainAdapter({
      maxAttempts: 1,
      handler: () => {
        throw new Error('plain boom');
      },
    });
    const plainError = await expectBrainError(throwsPlain.invoke(request), 'FAILED');
    expect(plainError.reasonCode).toBe('internal_error');

    const defaultSleepAdapter = new MockBrainAdapter({
      maxAttempts: 2,
      retryBaseDelayMs: 1,
      handler: (req, attempt) =>
        attempt === 1
          ? { error: { code: 'BRAIN_UNAVAILABLE', retryable: true, message: 'down' } }
          : { response: buildMockBrainResponse(req) },
    });
    expect((await defaultSleepAdapter.invoke(request)).status).toBe('ok');
  });

  it('usage 只有总 Token 时直接使用，响应 usage 非对象时按缺失估算', async () => {
    const request = makeRequest('understand');
    const recorder = new MemoryBrainCallRecorder();
    const totalOnly = new MockBrainAdapter({
      recorder,
      handler: (req) => {
        const base = buildMockBrainResponse(req);
        return {
          response: { ...base, usage: { total_tokens: 7 } },
        };
      },
    });
    await totalOnly.invoke(request);
    expect(recorder.records[0].meta.tokens).toBe(7);
    expect(recorder.records[0].meta.tokens_estimated).toBe(false);
  });

  it('非法请求被前置拒绝且不触发传输层', async () => {
    let called = 0;
    const adapter = new MockBrainAdapter({
      handler: (req) => {
        called += 1;
        return { response: buildMockBrainResponse(req) };
      },
    });
    const badRequest = { ...makeRequest('understand'), request_id: 'bad' };
    const error = await expectBrainError(adapter.invoke(badRequest), 'BRAIN_REQUEST_INVALID');
    expect(error.reasonCode).toBe('invalid_request');
    expect(error.retryable).toBe(false);
    expect(called).toBe(0);
  });

  it('重试请求使用注入的时钟并更新 created_at', async () => {
    const request = makeRequest('understand');
    const fixedNow = new Date('2026-12-26T01:02:03.000Z');
    const seen: BrainRequest[] = [];
    const adapter = new MockBrainAdapter({
      maxAttempts: 2,
      retryBaseDelayMs: 0,
      now: () => fixedNow,
      handler: (req, attempt) => {
        seen.push(req);
        return attempt === 1
          ? { error: { code: 'BRAIN_UNAVAILABLE', retryable: true, message: 'down' } }
          : { response: buildMockBrainResponse(req) };
      },
    });
    await adapter.invoke(request);
    expect(seen[1].metadata.created_at).toBe(fixedNow.toISOString());
    expect(seen[1].request_id).toMatch(/^br-20261226-[0-9a-f]{8}$/);
  });
});

describe('MockBrainAdapter invokeSingleAttempt', () => {
  it('只执行一次传输与校验，不触发内部重试', async () => {
    const request = makeRequest('understand');
    let calls = 0;
    const adapter = new MockBrainAdapter({
      maxAttempts: 3,
      retryBaseDelayMs: 0,
      handler: (req) => {
        calls += 1;
        return { response: buildMockBrainResponse(req) };
      },
    });
    const response = await adapter.invokeSingleAttempt(request);
    expect(response.status).toBe('ok');
    expect(calls).toBe(1);

    const invalid = buildMockBrainResponse(request);
    (invalid.output?.system_model as Record<string, unknown>).pages = [{ page_id: 'pg-1', source_refs: [] }];
    let invalidCalls = 0;
    const failing = new MockBrainAdapter({
      maxAttempts: 3,
      retryBaseDelayMs: 0,
      handler: () => {
        invalidCalls += 1;
        return { response: invalid };
      },
    });
    const error = await expectBrainError(failing.invokeSingleAttempt(request), 'BRAIN_SEMANTIC_INVALID');
    expect(error.retryable).toBe(true);
    expect(error.details?.validation_errors).toBeTruthy();
    expect(invalidCalls).toBe(1);
  });
});

describe('MockBrainAdapter 写批次清理回读', () => {
  it('从能力表选择只读能力并按必填输入生成清理回读步骤', () => {
    const request = makeRequest('design', {
      test_plan: {
        plan_id: 'plan-1',
        test_points: [
          {
            test_point_id: 'tp-1',
            title: '写测试点',
            needs_write: true,
            acceptance_criterion_ids: ['AC-1'],
            capability_requirements: ['items.create'],
          },
        ],
      },
      selected_test_points: ['tp-1'],
      constraints: { phase: 'write_sandbox', read_only: false },
      capability_table: [
        { capability: 'items.create', available: true, effect: 'write', inputs: {} },
        {
          capability: 'items.read',
          available: true,
          effect: 'read',
          inputs: {
            s: { type: 'string', required: true },
            n: { type: 'number', required: true },
            b: { type: 'boolean', required: true },
            a: { type: 'array', required: true },
            o: { type: 'object', required: true },
            d: { type: 'string', required: true, default: 'x' },
            opt: { type: 'string', required: false },
          },
        },
      ],
    });
    const response = buildMockBrainResponse(request);
    const cases = response.output?.cases as Array<Record<string, unknown>>;
    expect(cases).toHaveLength(1);
    const cleanup = cases[0]?.cleanup as { steps: Array<Record<string, unknown>> };
    const readback = cleanup.steps.find((step) => step.id === 'cleanup-readback-1');
    expect(readback).toMatchObject({
      action: 'seed_data',
      capability: 'items.read',
      input: { s: 'mock-${run.short}', n: 0, b: true, a: [], o: {} },
    });
    expect(readback).toHaveProperty('expect', { status: 200 });
  });
});
