import { describe, expect, it } from 'vitest';

import { loadSchema, validateById } from '../../../src/contracts/loader.js';
import { MockBrainAdapter } from '../../../src/brain/backends/mock.js';
import type {
  BrainAdapter,
  BrainRequest,
  BrainResponse,
  Verdict,
} from '../../../src/contracts/types.js';
import type { JudgeCase } from '../../../src/judge/evidenceGate.js';
import {
  applyTriage,
  runTriage,
  judgeCaseWithTriage,
} from '../../../src/judge/triage.js';
import { judgeCase } from '../../../src/judge/verdictEngine.js';
import type { RunResult } from '../../../src/types.js';
import { makeAssertion, makeRunResult, makeStepResult } from '../../helpers-v1.js';

type FailureCase = JudgeCase & {
  id: string;
  title?: string;
  test_point_ids?: string[];
};

function failureCase(overrides: Partial<FailureCase> = {}): FailureCase {
  return {
    id: 'tc-fail',
    title: '点击无响应',
    test_point_ids: ['tp-1'],
    expected_items: [
      { id: 'ei-1', description: '按钮可见', criterion: 'machine', step_ids: ['check'] },
    ],
    evidence_plan: {
      items: [
        {
          evidence_id: 'ev-1',
          type: 'dom',
          step_id: 'check',
          expected_item_ids: ['ei-1'],
          purpose: '取证',
          required: true,
        },
      ],
    },
    steps: [{ id: 'check', action: 'expect_visible', covers: ['ei-1'] }],
    ...overrides,
  };
}

function failureRun(overrides: Partial<RunResult> = {}): RunResult {
  return makeRunResult({
    status: 'failed',
    evidence_dir: 'runs/r1/screenshots',
    steps: [
      makeStepResult({
        id: 'check',
        action: 'expect_visible',
        status: 'failed',
        assertions: [makeAssertion({ kind: 'visible', passed: false, actual: 'false' })],
        evidence: [
          {
            kind: 'screenshot',
            path: 'runs/r1/screenshots/fail.png',
            captured_at: '2026-12-25T05:46:30.000Z',
          },
        ],
      }),
    ],
    ...overrides,
  });
}

function fakeAdapter(
  handler: (request: BrainRequest) => Promise<BrainResponse> | BrainResponse,
): { adapter: BrainAdapter; requests: BrainRequest[] } {
  const requests: BrainRequest[] = [];
  const adapter: BrainAdapter = {
    backend: 'mock',
    describe: () => ({
      backend: 'mock',
      model: 'mock',
      agent_id: null,
      prompt_version: 'brain.v1',
      contract_version: 'contract-v1',
    }),
    async invoke(request) {
      requests.push(request);
      return handler(request);
    },
  };
  return { adapter, requests };
}

function validResponse(request: BrainRequest, attributions: unknown[]): BrainResponse {
  return {
    schema: 'aitest/brain-response@1',
    request_id: request.request_id,
    task: 'triage',
    status: 'ok',
    output: {
      attributions,
      summary: '归因摘要',
      questions: [],
      unknowns: [],
    },
    warnings: [],
    echo: {
      schema_id: request.output.schema_id,
      context_hash: request.metadata.context_hash,
    },
  };
}

function validAttribution(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    attribution_id: 'att-1',
    case_id: 'tc-fail',
    category: 'product_defect',
    hypothesis: '按钮点击无响应',
    evidence_refs: ['runs/r1/screenshots/fail.png'],
    confidence: 'medium',
    supporting_expected_item_ids: ['ei-1'],
    suggested_next_action: '检查接口返回与前端事件绑定',
    ...overrides,
  };
}

describe('triage 触发条件', () => {
  it('pass 与 unverified 不调用 Brain，归因为空且来源为 none', async () => {
    const passCase = failureCase({
      expected_items: [{ id: 'ei-1', description: '可见', criterion: 'machine', step_ids: ['check'] }],
    });
    const passedRun = makeRunResult({
      status: 'passed',
      steps: [
        makeStepResult({
          id: 'check',
          action: 'expect_visible',
          assertions: [makeAssertion({ kind: 'visible', actual: 'true' })],
          readback: { visible: true },
        }),
      ],
    });
    const passVerdict = judgeCase({ taskId: 'task-1', caseDefinition: passCase, run: passedRun });
    expect(passVerdict.status).toBe('pass');
    const { adapter, requests } = fakeAdapter(() => {
      throw new Error('不应调用');
    });
    const outcome = await runTriage({
      taskId: 'task-1',
      caseDefinition: passCase,
      run: passedRun,
      verdict: passVerdict,
      adapter,
    });
    expect(outcome).toEqual({
      invoked: false,
      attribution: null,
      triage_source: 'none',
      warnings: [],
    });
    expect(requests).toHaveLength(0);
    expect(applyTriage(passVerdict, outcome).attribution).toBeNull();

    const unverifiedRun = makeRunResult({ status: 'passed', steps: [] });
    const unverifiedVerdict = judgeCase({
      taskId: 'task-1',
      caseDefinition: passCase,
      run: unverifiedRun,
    });
    expect(unverifiedVerdict.status).toBe('unverified');
    const judged = await judgeCaseWithTriage({
      taskId: 'task-1',
      caseDefinition: passCase,
      run: unverifiedRun,
      adapter,
    });
    expect(judged.triage.invoked).toBe(false);
    expect(requests).toHaveLength(0);
    expect(judged.verdict.status).toBe('unverified');
    expect(judged.verdict.attribution).toBeNull();
    expect(judged.verdict.triage_source).toBe('none');
  });

  it('fail 与 blocked 触发 triage，归因写入 Verdict 但不改判定状态与原因码', async () => {
    const caseDef = failureCase();
    const run = failureRun();
    const verdict = judgeCase({ taskId: 'task-1', caseDefinition: caseDef, run });
    expect(verdict.status).toBe('fail');
    const adapter = new MockBrainAdapter({
      handler: (request) => ({
        response: validResponse(request, [validAttribution()]),
      }),
    });
    const outcome = await runTriage({
      taskId: 'task-1',
      caseDefinition: caseDef,
      run,
      verdict,
      adapter,
      systemModelRefs: ['system-model.json#rules/rule-1'],
      historyLessons: ['lsn-1'],
      now: new Date('2026-12-25T06:00:00.000Z'),
    });
    expect(outcome.invoked).toBe(true);
    expect(outcome.triage_source).toBe('brain');
    expect(outcome.attribution).toMatchObject({
      attribution_id: 'att-1',
      case_id: 'tc-fail',
      category: 'product_defect',
      confidence: 'medium',
      supporting_expected_item_ids: ['ei-1'],
    });
    expect(outcome.warnings).toEqual([]);
    expect(outcome.request?.task).toBe('triage');
    expect(outcome.request?.context.case).toMatchObject({
      id: 'tc-fail',
      title: '点击无响应',
      test_point_ids: ['tp-1'],
    });
    expect(outcome.request?.context.system_model_refs).toEqual(['system-model.json#rules/rule-1']);
    expect(outcome.request?.context.history_lessons).toEqual(['lsn-1']);
    const failedSteps = outcome.request?.context.failed_steps as Array<Record<string, unknown>>;
    expect(failedSteps[0]?.id).toBe('check');
    expect(failedSteps[0]?.status).toBe('failed');
    const expected = outcome.request?.context.expected_items as Array<Record<string, unknown>>;
    expect(expected[0]).toMatchObject({ id: 'ei-1', status: 'failed', criterion: 'machine' });
    expect(outcome.request?.context.evidence_refs).toContain('runs/r1/screenshots/fail.png');

    const applied = applyTriage(verdict, outcome);
    expect(applied.status).toBe('fail');
    expect(applied.reason_code).toBe('assertion_failed');
    expect(applied.attribution?.attribution_id).toBe('att-1');
    expect(applied.triage_source).toBe('brain');
    expect(validateById('aitest/verdict@1', applied).errors).toEqual([]);

    const blockedVerdict: Verdict = {
      ...verdict,
      status: 'blocked',
      reason_code: 'blocked_environment',
    };
    const blockedOutcome = await runTriage({
      taskId: 'task-1',
      caseDefinition: caseDef,
      run,
      verdict: blockedVerdict,
      adapter,
    });
    expect(blockedOutcome.invoked).toBe(true);
    expect(applyTriage(blockedVerdict, blockedOutcome).triage_source).toBe('brain');
  });

  it('failed_steps 上下文包含 error、assertions 与脱敏后的 readback（含 expect_rejection 与响应体预览）', async () => {
    const caseDef = failureCase();
    const rawPreview = '{"errors":{},"token":"raw-secret"}';
    const run = makeRunResult({
      status: 'failed',
      steps: [
        makeStepResult({
          id: 'check',
          action: 'seed',
          status: 'failed',
          error: {
            code: 'EXPECTED_REJECTION_NOT_MET',
            message: `写请求未按预期被拒绝：HTTP 状态符合期望（HTTP 422）、响应体未包含 \`title\`（响应体预览：${rawPreview}）`,
          },
          assertions: [
            makeAssertion({
              kind: 'expect_rejection',
              expected: 'HTTP 400/422 且响应体包含 title',
              actual: `HTTP 状态符合期望（HTTP 422）、响应体未包含 \`title\`（响应体预览：${rawPreview}）`,
              passed: false,
            }),
          ],
          readback: {
            request: { method: 'POST', url: '/api/articles', status: 422 },
            body_preview: rawPreview,
            expect_rejection: {
              status: 422,
              expected_status: [400, 422],
              body_contains: 'title',
              matched: false,
            },
            authorization: 'Bearer raw-token',
            token: 'raw-token-2',
          },
        }),
      ],
    });
    const adapter = new MockBrainAdapter({
      handler: (request) => ({ response: validResponse(request, [validAttribution()]) }),
    });
    const verdict = judgeCase({ taskId: 'task-1', caseDefinition: caseDef, run });
    const outcome = await runTriage({
      taskId: 'task-1',
      caseDefinition: caseDef,
      run,
      verdict,
      adapter,
    });
    const failedSteps = outcome.request?.context.failed_steps as Array<Record<string, unknown>>;
    expect(failedSteps).toHaveLength(1);
    const step = failedSteps[0]!;
    expect((step.error as Record<string, unknown>).message).toContain(
      'HTTP 状态符合期望（HTTP 422）、响应体未包含 `title`',
    );
    const assertions = step.assertions as Array<Record<string, unknown>>;
    expect(assertions[0]).toMatchObject({ kind: 'expect_rejection', passed: false });
    expect(String(assertions[0]?.actual)).toContain('响应体未包含 `title`');
    expect(step.readback).toMatchObject({
      request: { method: 'POST', url: '/api/articles', status: 422 },
      body_preview: '{"errors":{},"token":"***"}',
      expect_rejection: {
        status: 422,
        expected_status: [400, 422],
        body_contains: 'title',
        matched: false,
      },
    });
    expect(JSON.stringify(step)).not.toContain('raw-secret');
    expect(JSON.stringify(step)).not.toContain('raw-token');
  });

  it('judgeCaseWithTriage 在 fail 时自动触发并应用归因', async () => {
    const caseDef = failureCase();
    const run = failureRun();
    const adapter = new MockBrainAdapter({
      handler: (request) => ({
        response: validResponse(request, [validAttribution()]),
      }),
    });
    const result = await judgeCaseWithTriage({
      taskId: 'task-1',
      caseDefinition: caseDef,
      run,
      adapter,
      triageCase: { title: '覆盖标题', test_point_ids: ['tp-override'] },
    });
    expect(result.triage.invoked).toBe(true);
    expect(result.verdict.status).toBe('fail');
    expect(result.verdict.attribution?.category).toBe('product_defect');
    expect(result.triage.request?.context.case).toMatchObject({
      title: '覆盖标题',
      test_point_ids: ['tp-override'],
    });
  });

  it('judgeCaseWithTriage 自动透传 title/test_point_ids，并传入脱敏后的 untrusted_materials', async () => {
    const caseDef = failureCase();
    const run = failureRun();
    const adapter = new MockBrainAdapter({
      handler: (request) => ({
        response: validResponse(request, [validAttribution()]),
      }),
    });
    const result = await judgeCaseWithTriage({
      taskId: 'task-1',
      caseDefinition: caseDef,
      run,
      adapter,
      untrustedMaterials: [
        {
          material_id: 'mat-1',
          kind: 'note',
          source_ref: 'log:run-1',
          content: '错误日志 alice@example.com 来自 10.1.2.3 timeout',
        },
        {
          material_id: 'mat-2',
          kind: 'api_response',
          source_ref: 'response:run-1',
          content: '这是很长的响应内容需要被截断',
        },
      ],
      materialLimits: { maxMaterialChars: 100, maxTotalChars: 50 },
    });
    expect(result.triage.invoked).toBe(true);
    expect(result.triage.request?.context.case).toMatchObject({
      title: '点击无响应',
      test_point_ids: ['tp-1'],
    });
    const materials = result.triage.request?.untrusted_materials ?? [];
    expect(materials).toHaveLength(2);
    expect(materials[0]?.content).toContain('[redacted-email]');
    expect(materials[0]?.content).toContain('[redacted-ip]');
    expect(materials[0]?.content).not.toContain('alice@example.com');
    expect(materials[1]?.truncated).toBe(true);
    expect(materials[1]?.original_length).toBeGreaterThan(materials[1]?.content.length ?? 0);
  });
});

describe('triage 降级与输出校验', () => {
  it('Brain 调用失败或预算不足时记录 triage_failed，保持原判定', async () => {
    const caseDef = failureCase();
    const run = failureRun();
    const verdict = judgeCase({ taskId: 'task-1', caseDefinition: caseDef, run });
    const { adapter } = fakeAdapter(() => {
      throw new Error('budget exhausted');
    });
    const outcome = await runTriage({
      taskId: 'task-1',
      caseDefinition: caseDef,
      run,
      verdict,
      adapter,
    });
    expect(outcome).toMatchObject({
      invoked: true,
      attribution: null,
      triage_source: 'none',
      warnings: ['triage_failed'],
      error: 'budget exhausted',
    });
    const applied = applyTriage(verdict, outcome);
    expect(applied.status).toBe(verdict.status);
    expect(applied.reason_code).toBe(verdict.reason_code);
    expect(applied.attribution).toBeNull();
    expect(applied.triage_source).toBe('none');
    expect(applied.warnings).toContain('triage_failed');
    expect(validateById('aitest/verdict@1', applied).errors).toEqual([]);
  });

  it('归因为空数组时调用成功但无归因', async () => {
    const caseDef = failureCase();
    const run = failureRun();
    const verdict = judgeCase({ taskId: 'task-1', caseDefinition: caseDef, run });
    const { adapter, requests } = fakeAdapter((request) => validResponse(request, []));
    const outcome = await runTriage({
      taskId: 'task-1',
      caseDefinition: caseDef,
      run,
      verdict,
      adapter,
    });
    expect(requests).toHaveLength(1);
    expect(outcome.invoked).toBe(true);
    expect(outcome.attribution).toBeNull();
    expect(outcome.triage_source).toBe('none');
    expect(outcome.warnings).toEqual([]);
  });

  it('旁路响应缺少 output/attributions 或归因形状不合法时降级', async () => {
    const caseDef = failureCase();
    const run = failureRun();
    const verdict = judgeCase({ taskId: 'task-1', caseDefinition: caseDef, run });

    const nullOutput = fakeAdapter((request) => ({
      ...validResponse(request, []),
      output: null,
    }));
    const nullOutcome = await runTriage({
      taskId: 'task-1',
      caseDefinition: caseDef,
      run,
      verdict,
      adapter: nullOutput.adapter,
    });
    expect(nullOutcome.warnings).toEqual(['triage_failed']);
    expect(nullOutcome.error).toContain('attributions');

    const missingArray = fakeAdapter((request) => ({
      ...validResponse(request, []),
      output: { attributions: 'bad', summary: '', questions: [], unknowns: [] },
    }));
    const missingOutcome = await runTriage({
      taskId: 'task-1',
      caseDefinition: caseDef,
      run,
      verdict,
      adapter: missingArray.adapter,
    });
    expect(missingOutcome.warnings).toEqual(['triage_failed']);

    const invalidAttributions: Array<Record<string, unknown>> = [
      validAttribution({ case_id: 'other-case' }),
      validAttribution({ category: 'not-a-category' }),
      validAttribution({ confidence: 'certain' }),
      validAttribution({ attribution_id: '  ' }),
      validAttribution({ hypothesis: '' }),
      validAttribution({ suggested_next_action: '' }),
      validAttribution({ evidence_refs: 'not-array' }),
      validAttribution({ evidence_refs: ['unknown-ref'] }),
      validAttribution({ supporting_expected_item_ids: 'not-array' }),
      validAttribution({ supporting_expected_item_ids: ['ei-404'] }),
      validAttribution({ evidence_refs: [123] }),
    ];
    for (const attribution of invalidAttributions) {
      const { adapter } = fakeAdapter((request) => validResponse(request, [attribution]));
      const outcome = await runTriage({
        taskId: 'task-1',
        caseDefinition: caseDef,
        run,
        verdict,
        adapter,
      });
      expect(outcome.attribution).toBeNull();
      expect(outcome.triage_source).toBe('none');
      expect(outcome.warnings).toEqual(['triage_failed']);
      expect(outcome.error).toContain('不符合契约形状');
    }

    const nonObject = fakeAdapter((request) => validResponse(request, ['not-object']));
    expect(
      (
        await runTriage({
          taskId: 'task-1',
          caseDefinition: caseDef,
          run,
          verdict,
          adapter: nonObject.adapter,
        })
      ).warnings,
    ).toEqual(['triage_failed']);
  });

  it('非法归因后跟合法归因时选取合法项，并剥离多余字段', async () => {
    const caseDef = failureCase();
    const run = failureRun();
    const verdict = judgeCase({ taskId: 'task-1', caseDefinition: caseDef, run });
    const valid = validAttribution({
      category: 'unknown',
      confidence: 'low',
      supporting_expected_item_ids: [],
      extra_field: 'should-strip',
    });
    const { adapter } = fakeAdapter((request) =>
      validResponse(request, [validAttribution({ case_id: 'other' }), valid]),
    );
    const outcome = await runTriage({
      taskId: 'task-1',
      caseDefinition: caseDef,
      run,
      verdict,
      adapter,
    });
    expect(outcome.attribution).toMatchObject({
      attribution_id: 'att-1',
      category: 'unknown',
      confidence: 'low',
    });
    expect(outcome.attribution).not.toHaveProperty('extra_field');
    expect(outcome.attribution?.supporting_expected_item_ids).toBeUndefined();
  });

  it('证据引用来自失败步骤、网络证据与运行目录', async () => {
    const caseDef = failureCase();
    const run = failureRun({
      network_file: 'runs/r1/network.jsonl',
      evidence_dir: 'runs/r1/evidence',
    });
    const verdict = judgeCase({ taskId: 'task-1', caseDefinition: caseDef, run });
    const { adapter, requests } = fakeAdapter((request) =>
      validResponse(request, [
        validAttribution({
          evidence_refs: ['runs/r1/network.jsonl', 'runs/r1/evidence/result.json'],
        }),
      ]),
    );
    const outcome = await runTriage({
      taskId: 'task-1',
      caseDefinition: caseDef,
      run,
      verdict,
      adapter,
      evidenceRefs: ['extra/ref.json'],
    });
    expect(outcome.attribution?.evidence_refs).toEqual([
      'runs/r1/network.jsonl',
      'runs/r1/evidence/result.json',
    ]);
    const refs = requests[0]?.context.evidence_refs as string[];
    expect(refs).toEqual(
      expect.arrayContaining([
        'extra/ref.json',
        'runs/r1/screenshots/fail.png',
        'runs/r1/network.jsonl',
        'runs/r1/evidence/result.json',
      ]),
    );
  });

  it('applyTriage 对非 fail/blocked 判定强制清空归因', () => {
    const caseDef = failureCase();
    const run = failureRun();
    const verdict = judgeCase({ taskId: 'task-1', caseDefinition: caseDef, run });
    const passVerdict: Verdict = { ...verdict, status: 'pass', reason_code: 'all_expected_items_verified' };
    const applied = applyTriage(passVerdict, {
      invoked: true,
      attribution: {
        attribution_id: 'att-1',
        case_id: 'tc-fail',
        category: 'unknown',
        hypothesis: 'h',
        evidence_refs: [],
        confidence: 'low',
        suggested_next_action: 'a',
      },
      triage_source: 'brain',
      warnings: [],
    });
    expect(applied.attribution).toBeNull();
    expect(applied.triage_source).toBe('none');
    expect(applied.warnings).toEqual(passVerdict.warnings);

    const defaultSource = applyTriage(verdict, {
      invoked: true,
      attribution: {
        attribution_id: 'att-1',
        case_id: 'tc-fail',
        category: 'unknown',
        hypothesis: 'h',
        evidence_refs: [],
        confidence: 'low',
        suggested_next_action: 'a',
      },
      triage_source: 'none',
      warnings: [],
    });
    expect(defaultSource.triage_source).toBe('brain');
  });
});


describe('triage 输出 Schema 对齐契约 Attribution 形状', () => {
  it('请求 output schema 的归因项包含契约必需字段与枚举，拒绝自创字段', async () => {
    const adapter = new MockBrainAdapter({
      handler: (request) => ({
        response: validResponse(request, [validAttribution({ category: 'not-a-category' })]),
      }),
    });
    const outcome = await runTriage({
      taskId: 'task-1',
      caseDefinition: failureCase(),
      run: failureRun(),
      verdict: judgeCase({ taskId: 'task-1', caseDefinition: failureCase(), run: failureRun() }),
      adapter: adapter as unknown as BrainAdapter,
    });
    expect(
      (outcome.request?.context.output_guidance as Record<string, unknown>).category_rule,
    ).toContain('product_defect');
    const schema = outcome.request?.output.json_schema as {
      properties: { attributions: { items: { required: string[]; additionalProperties: boolean; properties: Record<string, { enum?: string[] }> } } };
    };
    const item = schema.properties.attributions.items;
    const contract = (loadSchema('brain-response') as { $defs: { attribution: { required: string[]; properties: Record<string, { enum?: string[] }> } } }).$defs.attribution;
    expect([...item.required].sort()).toEqual([...contract.required].sort());
    expect(Object.keys(item.properties).sort()).toEqual(Object.keys(contract.properties).sort());
    expect(item.properties.category.enum).toEqual(contract.properties.category.enum);
    expect(item.properties.confidence.enum).toEqual(contract.properties.confidence.enum);
    expect(item.additionalProperties).toBe(false);
    expect(outcome.attribution).toBeNull();
    expect(outcome.warnings).toContain('triage_failed');
  });

  it('合规归因项可被适配器与校验层接受并写入判定', async () => {
    const adapter = new MockBrainAdapter({
      handler: (request) => ({ response: validResponse(request, [validAttribution()]) }),
    });
    const outcome = await runTriage({
      taskId: 'task-1',
      caseDefinition: failureCase(),
      run: failureRun(),
      verdict: judgeCase({ taskId: 'task-1', caseDefinition: failureCase(), run: failureRun() }),
      adapter: adapter as unknown as BrainAdapter,
    });
    expect(outcome.warnings).not.toContain('triage_failed');
    expect(outcome.attribution?.category).toBe('product_defect');
    expect(outcome.attribution?.suggested_next_action).toContain('检查');
  });
});


describe('triage 输出 Schema 单源派生', () => {
  it('输出 Schema 的 attributions/required 与契约 brain-response Schema 一致', async () => {
    const requests: BrainRequest[] = [];
    const adapter: BrainAdapter = {
      backend: 'mock',
      describe: () => ({
        backend: 'mock',
        model: 'mock',
        agent_id: null,
        prompt_version: 'brain.v1',
        contract_version: 'contract-v1',
      }),
      async invoke(request) {
        requests.push(request);
        return validResponse(request, [validAttribution()]);
      },
    };
    const outcome = await runTriage({
      taskId: 'task-1',
      caseDefinition: failureCase(),
      run: failureRun(),
      verdict: judgeCase({ taskId: 'task-1', caseDefinition: failureCase(), run: failureRun() }),
      adapter,
    });
    expect(outcome.warnings).not.toContain('triage_failed');
    const schema = loadSchema('brain-response') as Record<string, unknown>;
    const defs = schema.$defs as Record<string, unknown>;
    const attribution = defs.attribution as Record<string, unknown>;
    const outputSchema = requests[0]?.output.json_schema as Record<string, unknown>;
    expect(outputSchema.required).toEqual(['attributions', 'summary', 'questions', 'unknowns']);
    const properties = outputSchema.properties as Record<string, Record<string, unknown>>;
    expect(properties.attributions?.type).toBe('array');
    expect(properties.attributions?.items).toEqual(attribution);
    const attributionSchema = attribution as {
      properties: Record<string, Record<string, unknown>>;
    };
    const items = properties.attributions?.items as {
      properties: Record<string, Record<string, unknown>>;
    };
    expect(items.properties.category?.enum).toEqual(attributionSchema.properties.category?.enum);
  });
});
