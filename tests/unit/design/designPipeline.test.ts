import fs from 'node:fs';
import path from 'node:path';

import YAML from 'yaml';
import { describe, expect, it } from 'vitest';

import {
  MockBrainAdapter,
  buildMockBrainResponse,
} from '../../../src/brain/backends/mock.js';
import { defaultConfigV1 } from '../../../src/contracts/config.js';
import { V1Error } from '../../../src/contracts/errors.js';
import type {
  BrainAdapter,
  BrainRequest,
  BrainResponse,
  InputBundle,
  Material,
  SystemModel,
  TestPlan,
  TestPoint,
} from '../../../src/contracts/types.js';
import {
  DESIGN_BATCH_LIMIT,
  buildDesignOutputSchema,
  planDesignBatches,
  runDesign,
  type RunDesignInput,
} from '../../../src/design/designPipeline.js';
import { validateCasesStatic } from '../../../src/design/staticValidate.js';
import { adaptLegacyCase } from '../../../src/design/legacyAdapter.js';
import { buildCapabilityTable } from '../../../src/plan/capability.js';
import { computeModelHash, validateTestPlan } from '../../../src/plan/planValidator.js';
import { buildCaseStaticGateOptions } from '../../../src/design/traceability.js';
import { validateBrainResponse } from '../../../src/brain/validator.js';
import { createTestProject, cleanup } from '../../helpers.js';

const NOW = new Date('2026-12-25T05:00:00.000Z');

function loadBundle(): InputBundle {
  return YAML.parse(
    fs.readFileSync(path.join(process.cwd(), 'examples', 'input-bundle.example.yaml'), 'utf8'),
  ) as InputBundle;
}

function loadModel(): SystemModel {
  return JSON.parse(
    fs.readFileSync(path.join(process.cwd(), 'examples', 'system-model.example.json'), 'utf8'),
  ) as SystemModel;
}

function loadPlan(): TestPlan {
  return YAML.parse(
    fs.readFileSync(path.join(process.cwd(), 'examples', 'test-plan.example.yaml'), 'utf8'),
  ) as TestPlan;
}

function singlePointPlan(pointCount = 1): TestPlan {
  const base = loadPlan();
  const template = base.test_points[0]!;
  const points: TestPoint[] = [];
  for (let index = 0; index < pointCount; index += 1) {
    points.push(
      structuredClone({
        ...template,
        test_point_id: `tp-${index + 1}`,
        needs_write: false,
        capability_requirements: [],
      }),
    );
  }
  return {
    ...base,
    test_points: points,
    strategy: {
      ...base.strategy,
      phases: points.length > 0 ? [{ phase: 'readonly', test_point_ids: points.map((p) => p.test_point_id) }] : [],
    },
    coverage_targets: [],
    capability_plan: { required: [] },
  };
}

function legacyMaterial(id: string, text: string): Material {
  return {
    material_id: id,
    kind: 'legacy_case',
    adapter: 'legacy-case',
    source: { kind: 'file', locator: `legacy/${id}.yaml` },
    content_ref: `inputs/materials/${id}.yaml`,
    extracted: { status: 'ok', text },
    trust: 'untrusted',
    captured_at: NOW.toISOString(),
  };
}

function bundleWithMaterials(materials: Material[], executionMode: 'readonly' | 'readonly_then_write' = 'readonly'): InputBundle {
  const bundle = loadBundle();
  bundle.materials = materials;
  bundle.task = { ...bundle.task, execution_mode: executionMode };
  return bundle;
}

function designInput(adapter: BrainAdapter, overrides: Partial<RunDesignInput> = {}): RunDesignInput {
  return {
    bundle: loadBundle(),
    model: loadModel(),
    plan: loadPlan(),
    adapter,
    config: defaultConfigV1(),
    taskId: 'task-1',
    taskDir: path.join(process.cwd(), '.tmp-design-task'),
    now: NOW,
    attempt: 1,
    options: { sleep: async () => {}, retryBaseDelayMs: 1 },
    ...overrides,
  };
}

function oldCaseYaml(id = 'legacy-1'): string {
  return YAML.stringify({
    schema: 'aitest/case@1',
    id,
    title: '旧用例',
    read_only: true,
    expected_items: [
      { id: 'ei-1', description: '可见', criterion: 'machine', step_ids: ['s1'] },
    ],
    steps: [{ id: 's1', action: 'expect_visible', selector: '#ok' }],
  });
}

describe('design/designPipeline batches', () => {
  it('被排除测试点不进入设计批次', () => {
    const plan = singlePointPlan(3);
    plan.test_points[1]!.out_of_scope_reason = '本轮不做';
    plan.strategy.phases = [{ phase: 'readonly', test_point_ids: ['tp-1', 'tp-2', 'tp-3'] }];
    expect(planDesignBatches(plan)).toEqual([
      { phase: 'readonly', testPointIds: ['tp-1', 'tp-3'] },
    ]);
  });

  it('按阶段顺序和批次上限切分，并归拢未入阶段测试点', () => {
    const base = loadPlan();
    const plan = structuredClone(base);
    plan.test_points = Array.from({ length: 12 }, (_, index) => ({
      ...structuredClone(base.test_points[0]!),
      test_point_id: `tp-${index + 1}`,
      needs_write: index === 10 || index === 11,
    }));
    plan.strategy.phases = [
      { phase: 'readonly', test_point_ids: ['tp-1', 'tp-2', 'tp-3', 'tp-4', 'tp-5', 'tp-6', 'tp-7', 'tp-8'] },
      { phase: 'write_sandbox', test_point_ids: ['tp-9', 'tp-10'] },
      { phase: 'bad-phase' as never, test_point_ids: ['tp-11'] },
      { phase: 'readonly', test_point_ids: ['tp-missing', 'tp-1'] },
    ];
    const batches = planDesignBatches(plan, 5);
    expect(DESIGN_BATCH_LIMIT).toBe(10);
    expect(batches).toEqual([
      { phase: 'readonly', testPointIds: ['tp-1', 'tp-2', 'tp-3', 'tp-4', 'tp-5'] },
      { phase: 'readonly', testPointIds: ['tp-6', 'tp-7', 'tp-8'] },
      { phase: 'readonly', testPointIds: ['tp-9'] },
      { phase: 'readonly', testPointIds: ['tp-10'] },
      { phase: 'write_sandbox', testPointIds: ['tp-11'] },
      { phase: 'write_sandbox', testPointIds: ['tp-12'] },
    ]);
    expect(planDesignBatches({ ...plan, test_points: [] })).toEqual([]);
    expect(planDesignBatches(plan, 0).every((batch) => batch.testPointIds.length === 1)).toBe(true);
  });

  it('批次按 needs_write 过滤：写批次仅 needs_write=true，非写批次仅 needs_write=false', () => {
    const plan = singlePointPlan(3);
    plan.test_points[0]!.needs_write = true;
    plan.test_points[1]!.needs_write = true;
    plan.strategy.phases = [
      { phase: 'write_sandbox', test_point_ids: ['tp-1', 'tp-3'] },
      { phase: 'readonly', test_point_ids: ['tp-2', 'tp-3'] },
    ];
    expect(planDesignBatches(plan)).toEqual([
      { phase: 'write_sandbox', testPointIds: ['tp-1'] },
      { phase: 'readonly', testPointIds: ['tp-3'] },
      { phase: 'write_sandbox', testPointIds: ['tp-2'] },
    ]);
  });

  it('设计输出 schema 绑定用例、覆盖映射、问题与缺口定义', () => {
    const schema = buildDesignOutputSchema();
    expect(schema.schema_id).toBe('aitest/brain-response@1#design');
    const json = schema.json_schema as { $defs: Record<string, unknown>; properties: Record<string, unknown> };
    expect(json.$defs).toHaveProperty('step');
    expect(json.$defs).toHaveProperty('question');
    expect(json.$defs).toHaveProperty('gap');
    expect(json.properties.cases).toBeDefined();
    const step = json.$defs.step as {
      properties: { action: { enum?: string[]; description?: string }; value_ref?: unknown; covers?: unknown };
    };
    expect(step.properties.action.enum).toEqual(expect.arrayContaining(['goto', 'login', 'fill', 'expect_count']));
    expect(step.properties.action.enum).not.toContain('interact');
    expect(step.properties.action.description).toContain('英文动作名');
    expect(step.properties.value_ref).toBeDefined();
    expect(step.properties.covers).toBeDefined();
    const stepProps = step.properties as unknown as Record<string, { description?: string }>;
    expect(stepProps.input.description).toContain('${<handle>.result.<JSON 字段路径>}');
    expect(stepProps.input.description).not.toContain('${handle.path}');
    expect(stepProps.expect.description).toContain('status/path/request/json_path/equals/exists/contains/ui/same_as');
    expect(stepProps.expect.description).toContain('写能力步骤禁止声明 expect');
  });
});

describe('design/runDesign', () => {
  it('MockBrain 设计产出一批用例并通过 G4', async () => {
    const requests: BrainRequest[] = [];
    const adapter = new MockBrainAdapter({
      handler: (request) => {
        requests.push(request);
        return { response: buildMockBrainResponse(request, { now: NOW, model: 'mock-model' }) };
      },
    });
    const result = await runDesign(designInput(adapter));
    expect(result.attempts).toBe(1);
    expect(result.cases).toHaveLength(3);
    expect(result.coverage_map.map((entry) => entry.test_point_id).sort()).toEqual([
      'tp-auth-guard',
      'tp-login-ok',
      'tp-title-boundary',
    ]);
    expect(result.cases.every((item) => item.source.kind === 'generated')).toBe(true);
    expect(result.cases.every((item) => item.source.generated_at !== undefined)).toBe(true);
    expect(result.questions).toEqual([]);
    expect(result.gaps).toEqual([]);
    expect(requests).toHaveLength(1);
    expect((requests[0]?.context.constraints as Record<string, unknown>)).toMatchObject({
      phase: 'readonly',
      read_only: true,
      write_allowed: false,
    });
    expect((requests[0]?.context.selected_test_points as string[]).length).toBe(3);
    const context = requests[0]?.context as Record<string, unknown>;
    expect(Object.keys(context.action_reference as Record<string, unknown>)).toEqual(
      expect.arrayContaining(['goto', 'login', 'fill', 'expect_count', 'http_get']),
    );
    const guidance = context.capability_guidance as {
      unavailable_capabilities: string[];
      rule: string;
      observation_rule: string;
      parser_rule: string;
      requirement_ids_rule: string;
      evidence_plan_rule: string;
      data_rule: string;
      assertion_rule: string;
      extension_action_capability: Record<string, string>;
    };
    expect(guidance.unavailable_capabilities).toContain('complex_interaction');
    expect(guidance.rule).toContain('requires');
    expect(guidance.observation_rule).toContain('expect_response');
    expect(guidance.observation_rule).toContain('equals: 0');
    expect(guidance.parser_rule).toContain('min_distinct');
    expect(guidance.requirement_ids_rule).toContain('AC-1');
    expect(guidance.evidence_plan_rule).toContain('required:true');
    expect(guidance.evidence_plan_rule).toContain('continue_readonly');
    expect(guidance.data_rule).toContain('AITEST_USER');
    expect(guidance.assertion_rule).toContain('expect_response');
    const ref = context.action_reference as Record<string, { note?: string }>;
    expect(ref.http_get?.note).toContain('goto');
    expect(guidance.extension_action_capability.http_request).toBe('api_data_assert');
    const caseSchema = context.case_schema as { $defs: { step: { properties: { action: { enum?: string[] } } } } };
    expect(caseSchema.$defs.step.properties.action.enum).toContain('expect_visible');

    const gateOptions = buildCaseStaticGateOptions({
      plan: loadPlan(),
      bundle: loadBundle(),
      model: loadModel(),
      capabilityTable: ['cell_series_read'],
      now: NOW,
    });
    const gate = validateCasesStatic(result.cases, loadPlan(), gateOptions);
    expect(gate).toEqual({ passed: true, errors: [] });
  });

  it('按批次上限分多次调用并合并覆盖；写阶段约束透传', async () => {
    const plan = singlePointPlan(3);
    plan.test_points[0]!.needs_write = true;
    plan.strategy.phases = [
      { phase: 'write_sandbox', test_point_ids: ['tp-1'] },
      { phase: 'readonly', test_point_ids: ['tp-2', 'tp-3'] },
    ];
    const requests: BrainRequest[] = [];
    const adapter = new MockBrainAdapter({
      handler: (request) => {
        requests.push(request);
        return { response: buildMockBrainResponse(request, { now: NOW }) };
      },
    });
    const bundle = bundleWithMaterials([], 'readonly_then_write');
    const result = await runDesign(
      designInput(adapter, {
        bundle,
        plan,
        options: {
          sleep: async () => {},
          batchLimit: 2,
          capabilityTable: {
            entries: [
              {
                capability: 'mock.create',
                available: true,
                summary: 'mock 写能力',
                effect: 'write',
                reversible: 'cleanup',
                scope: 'data',
                inputs: { name: { type: 'string', required: true } },
                readback: { declared: true },
                cleanup: { declared: true, readback: false },
                restore: { declared: false, readback: false },
              },
              {
                capability: 'mock.list',
                available: true,
                summary: 'mock 读能力',
                effect: 'read',
                reversible: 'none',
                scope: 'data',
                inputs: {},
                readback: { declared: true },
                cleanup: { declared: false, readback: false },
                restore: { declared: false, readback: false },
              },
            ],
            names: ['mock.create', 'mock.list'],
          },
        },
      }),
    );
    expect(result.attempts).toBe(2);
    expect(result.cases).toHaveLength(3);
    expect(requests[0]?.context.constraints).toMatchObject({
      phase: 'write_sandbox',
      read_only: false,
      write_allowed: true,
    });
    expect((requests[0]?.context.constraints as { rule: string }).rule).toContain('needs_write=true');
    expect(requests[1]?.context.constraints).toMatchObject({
      phase: 'readonly',
      read_only: true,
      write_allowed: false,
    });
    expect((requests[1]?.context.constraints as { rule: string }).rule).toContain('needs_write=false');
  });

  it('批次数量超过 Brain 调用上限时以预算错误拒绝', async () => {
    const config = defaultConfigV1();
    config.brain.budget.max_calls_per_task = 1;
    const error = await runDesign(
      designInput(new MockBrainAdapter(), {
        config,
        plan: singlePointPlan(3),
        options: { sleep: async () => {}, batchLimit: 1 },
      }),
    ).catch((err) => err);
    expect(error).toBeInstanceOf(V1Error);
    expect((error as V1Error).code).toBe('BRAIN_BUDGET_EXCEEDED');
    expect((error as V1Error).reasonCode).toBe('brain_calls_exceeded');
  });

  it('G4 校验失败后带 validation_errors 重试成功', async () => {
    const valid = new MockBrainAdapter();
    const requests: BrainRequest[] = [];
    let calls = 0;
    const adapter = new MockBrainAdapter({
      sleep: async () => {},
      handler: async (request) => {
        calls += 1;
        requests.push(request);
        const response = buildMockBrainResponse(request, { now: NOW });
        if (calls === 1) {
          const output = response.output as { cases: Array<{ evidence_plan: { items: unknown[] } }> };
          output.cases[0]!.evidence_plan.items = [];
        }
        return { response };
      },
    });
    const result = await runDesign(designInput(adapter, { plan: singlePointPlan(1) }));
    expect(calls).toBe(2);
    expect(result.attempts).toBe(2);
    expect(result.cases).toHaveLength(1);
    expect(requests[1]?.metadata.retry_of).toBe(requests[0]?.request_id);
    expect(requests[1]?.metadata.validation_errors?.length).toBeGreaterThan(0);
    void valid;
  });

  it('G4 校验重试耗尽后以 case_static_invalid 阻塞', async () => {
    const adapter = new MockBrainAdapter({
      sleep: async () => {},
      handler: (request) => {
        const response = buildMockBrainResponse(request, { now: NOW });
        const output = response.output as { cases: Array<{ evidence_plan: { items: unknown[] } }> };
        output.cases[0]!.evidence_plan.items = [];
        return { response };
      },
    });
    const error = await runDesign(
      designInput(adapter, { plan: singlePointPlan(1), options: { sleep: async () => {}, maxAttempts: 2 } }),
    ).catch((err) => err);
    expect(error).toBeInstanceOf(V1Error);
    expect((error as V1Error).code).toBe('BLOCKED');
    expect((error as V1Error).reasonCode).toBe('case_static_invalid');
    expect((error as V1Error).details?.stage).toBe('design');
    expect((error as V1Error).details?.batch).toEqual(['tp-1']);
  });

  it('非重试错误直接抛出；可重试网络错误退避后成功', async () => {
    const authError = new MockBrainAdapter({
      handler: () => ({
        error: { code: 'BRAIN_AUTH_FAILED', reason_code: 'token_rejected', retryable: false },
      }),
    });
    await expect(runDesign(designInput(authError, { plan: singlePointPlan(1) }))).rejects.toMatchObject({
      code: 'BRAIN_AUTH_FAILED',
    });

    let calls = 0;
    const flaky = new MockBrainAdapter({
      sleep: async () => {},
      handler: (request) => {
        calls += 1;
        if (calls === 1) {
          return {
            error: {
              code: 'BRAIN_TIMEOUT',
              reason_code: 'request_timeout',
              retryable: true,
              retry_after_ms: 1,
            },
          };
        }
        return { response: buildMockBrainResponse(request, { now: NOW }) };
      },
    });
    const result = await runDesign(
      designInput(flaky, { plan: singlePointPlan(1), options: { retryBaseDelayMs: 0 } }),
    );
    expect(result.attempts).toBe(2);

    let timeoutCalls = 0;
    const alwaysTimeout = new MockBrainAdapter({
      sleep: async () => {},
      handler: () => {
        timeoutCalls += 1;
        return {
          error: {
            code: 'BRAIN_TIMEOUT',
            reason_code: 'request_timeout',
            retryable: true,
            retry_after_ms: 1,
          },
        };
      },
    });
    await expect(
      runDesign(
        designInput(alwaysTimeout, {
          plan: singlePointPlan(1),
          options: { sleep: async () => {}, maxAttempts: 2 },
        }),
      ),
    ).rejects.toMatchObject({ code: 'BRAIN_TIMEOUT' });
    expect(timeoutCalls).toBe(2);
  });

  it('仅实现 invoke 的适配器可用；问题/缺口去重并裁剪非选中覆盖声明', async () => {
    const adapter: BrainAdapter = {
      backend: 'mock',
      describe: () => ({
        backend: 'mock',
        model: 'mock-model',
        agent_id: null,
        prompt_version: 'brain.v1',
        contract_version: 'contract-v1',
      }),
      invoke: async (request) => {
        const response = buildMockBrainResponse(request, { now: NOW });
        const output = response.output as {
          coverage_map: unknown[];
          questions: unknown[];
          gaps: unknown[];
        };
        output.coverage_map.push(
          'bad',
          { test_point_id: 123, case_ids: ['x'] },
          { test_point_id: 'tp-missing', case_ids: ['x'] },
          { test_point_id: 'tp-1', case_ids: 'bad' },
        );
        output.questions = [
          { question_id: 'q-1', topic: 't', question: 'q', options: [], blocking: false, ask_at: 'task' },
        ];
        output.gaps = [
          {
            gap_id: 'gap-1',
            code: 'missing_data',
            severity: 'degrading',
            area: 'data',
            message: '缺数据',
            impact: '影响执行',
          },
        ];
        return response;
      },
    };
    const result = await runDesign(
      designInput(adapter, {
        plan: singlePointPlan(2),
        options: { batchLimit: 1, sleep: async () => {} },
      }),
    );
    expect(result.cases).toHaveLength(2);
    expect(result.questions).toEqual([expect.objectContaining({ question_id: 'q-1' })]);
    expect(result.gaps).toEqual([expect.objectContaining({ gap_id: 'gap-1' })]);
  });

  it('Brain 语义校验失败后重试成功，耗尽时以 brain_invalid_after_retries 阻塞', async () => {
    let calls = 0;
    const flaky = new MockBrainAdapter({
      sleep: async () => {},
      handler: (request) => {
        calls += 1;
        const response = buildMockBrainResponse(request, { now: NOW });
        if (calls === 1) {
          const output = response.output as { cases: Array<Record<string, unknown>> };
          delete output.cases[0]!.evidence_plan;
        }
        return { response };
      },
    });
    const recovered = await runDesign(
      designInput(flaky, { plan: singlePointPlan(1), options: { sleep: async () => {} } }),
    );
    expect(recovered.attempts).toBe(2);
    expect(calls).toBe(2);

    const alwaysInvalid = new MockBrainAdapter({
      handler: (request) => {
        const response = buildMockBrainResponse(request, { now: NOW });
        const output = response.output as { cases: Array<Record<string, unknown>> };
        delete output.cases[0]!.evidence_plan;
        return { response };
      },
    });
    const error = await runDesign(
      designInput(alwaysInvalid, {
        plan: singlePointPlan(1),
        options: { sleep: async () => {}, maxAttempts: 1 },
      }),
    ).catch((err) => err);
    expect(error).toBeInstanceOf(V1Error);
    expect((error as V1Error).code).toBe('BLOCKED');
    expect((error as V1Error).reasonCode).toBe('brain_invalid_after_retries');
    expect((error as V1Error).details?.last_error_code).toBe('BRAIN_SCHEMA_INVALID');
  });

  it('输出缺少 cases 时重试并最终阻塞', async () => {
    let calls = 0;
    const stub: BrainAdapter = {
      backend: 'mock',
      describe: () => ({
        backend: 'mock',
        model: null,
        agent_id: null,
        prompt_version: 'brain.v1',
        contract_version: 'contract-v1',
      }),
      invoke: async () => {
        throw new Error('unused');
      },
      invokeSingleAttempt: async (request) => {
        calls += 1;
        return {
          schema: 'aitest/brain-response@1',
          request_id: request.request_id,
          task: 'design',
          status: 'partial',
          output: { coverage_map: [], questions: [], gaps: [] },
          warnings: [],
          echo: {
            schema_id: request.output.schema_id,
            context_hash: request.metadata.context_hash,
          },
        } as unknown as BrainResponse;
      },
    };
    const error = await runDesign(
      designInput(stub, { plan: singlePointPlan(1), options: { sleep: async () => {}, maxAttempts: 2 } }),
    ).catch((err) => err);
    expect(error).toBeInstanceOf(V1Error);
    expect((error as V1Error).code).toBe('BLOCKED');
    expect(calls).toBe(2);
  });
});

describe('design/runDesign legacy & manual materials', () => {
  it('旧用例材料被规范化并生成合成测试点覆盖', async () => {
    const plan = singlePointPlan(0);
    plan.strategy.phases = [];
    const bundle = bundleWithMaterials([legacyMaterial('mat-legacy', oldCaseYaml())]);
    let called = 0;
    const adapter: BrainAdapter = {
      backend: 'mock',
      describe: () => ({
        backend: 'mock',
        model: null,
        agent_id: null,
        prompt_version: 'brain.v1',
        contract_version: 'contract-v1',
      }),
      invoke: async () => {
        throw new Error('unused');
      },
      invokeSingleAttempt: async () => {
        called += 1;
        throw new Error('unexpected brain call');
      },
    };
    const result = await runDesign(designInput(adapter, { bundle, plan }));
    expect(called).toBe(0);
    expect(result.cases).toHaveLength(1);
    expect(result.cases[0]?.source).toEqual({
      kind: 'legacy_import',
      source_file: 'legacy/mat-legacy.yaml',
      source_sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    expect(result.cases[0]?.test_point_ids).toEqual(['tp-legacy-legacy-1']);
    expect(result.coverage_map).toEqual([
      { test_point_id: 'tp-legacy-legacy-1', case_ids: ['legacy-1'] },
    ]);
    expect(result.plan).toBe(plan);
    expect(plan.test_points).toHaveLength(1);
    expect(plan.test_points[0]).toMatchObject({
      test_point_id: 'tp-legacy-legacy-1',
      kind: 'exploratory',
      method: 'scenario',
      needs_write: false,
    });
    expect(plan.strategy.phases).toEqual([
      { phase: 'readonly', test_point_ids: ['tp-legacy-legacy-1'] },
    ]);
    expect(validateCasesStatic(result.cases, plan, {
      capabilityTable: buildCapabilityTable(bundle).names,
    }).passed).toBe(true);
  });

  it('旧用例材料格式或规范化错误时记录缺口而不阻断其余用例', async () => {
    const plan = singlePointPlan(0);
    plan.strategy.phases = [];
    const badJsonLike = legacyMaterial('mat-bad-yaml', 'not: [valid: yaml');
    const nonObject = legacyMaterial('mat-array', '- a\n- b');
    const noExpected = legacyMaterial(
      'mat-no-expected',
      YAML.stringify({ id: 'legacy-bad', title: '坏旧用例', read_only: true, steps: [{ id: 's1', action: 'goto', path: '/' }] }),
    );
    const bundle = bundleWithMaterials([badJsonLike, nonObject, noExpected]);
    const result = await runDesign(designInput(new MockBrainAdapter(), { bundle, plan }));
    expect(result.cases).toEqual([]);
    expect(result.gaps.map((gap) => gap.code)).toEqual([
      'legacy_case_invalid',
      'legacy_case_invalid',
      'legacy_case_invalid',
    ]);
  });

  it('manual 材料原样通过 G4；不完整 manual 用例阻塞', async () => {
    const plan = singlePointPlan(1);
    const manualCase = {
      schema: 'aitest/case@1',
      id: 'tc-manual',
      title: '人工用例',
      read_only: true,
      plan_id: plan.plan_id,
      test_point_ids: ['tp-1'],
      source: { kind: 'manual', generator: 'human' },
      expected_items: [
        {
          id: 'ei-1',
          description: '可见',
          criterion: 'machine',
          source: { kind: 'requirement', ref: 'AC-1' },
          evidence_type: ['dom'],
          step_ids: ['s1'],
        },
      ],
      evidence_plan: {
        items: [
          {
            evidence_id: 'ev-1',
            type: 'dom',
            step_id: 's1',
            expected_item_ids: ['ei-1'],
            purpose: '证明',
            required: true,
          },
        ],
        min_completeness: 0.95,
      },
      steps: [{ id: 's1', action: 'expect_visible', selector: '#ok', covers: ['ei-1'] }],
    };
    const bundle = bundleWithMaterials([legacyMaterial('mat-manual', YAML.stringify(manualCase))]);
    const adapter = new MockBrainAdapter({
      handler: (request) => ({ response: buildMockBrainResponse(request, { now: NOW }) }),
    });
    const result = await runDesign(designInput(adapter, { bundle, plan }));
    const manual = result.cases.find((item) => item.id === 'tc-manual');
    expect(manual).toBeDefined();
    expect(manual?.source.kind).toBe('manual');

    const brokenManual = structuredClone(manualCase);
    brokenManual.id = 'tc-manual-bad';
    delete (brokenManual as Record<string, unknown>).evidence_plan;
    const badBundle = bundleWithMaterials([legacyMaterial('mat-manual-bad', YAML.stringify(brokenManual))]);
    const error = await runDesign(designInput(adapter, { bundle: badBundle, plan })).catch((err) => err);
    expect(error).toBeInstanceOf(V1Error);
    expect((error as V1Error).code).toBe('BLOCKED');
    expect((error as V1Error).reasonCode).toBe('case_static_invalid');
  });

  it('旧用例材料没有 text 时被跳过', async () => {
    const plan = singlePointPlan(0);
    plan.strategy.phases = [];
    const material: Material = {
      ...legacyMaterial('mat-empty', ''),
      extracted: { status: 'degraded', summary: '无法解析' },
    };
    const bundle = bundleWithMaterials([material]);
    const result = await runDesign(designInput(new MockBrainAdapter(), { bundle, plan }));
    expect(result.cases).toEqual([]);
    expect(result.gaps).toEqual([]);
  });
});


describe('design/runDesign synthetic test point plan invariants', () => {
  function oldWriteCaseYaml(id = 'legacy-w'): string {
    return YAML.stringify({
      schema: 'aitest/case@1',
      id,
      title: '旧写用例',
      read_only: false,
      write: true,
      phase: 2,
      cleanup: { steps: [{ id: 'c1', action: 'cleanup_data' }], always_run: true },
      expected_items: [
        { id: 'ei-1', description: '创建后可见', criterion: 'machine', step_ids: ['s1'] },
      ],
      steps: [{ id: 's1', action: 'expect_visible', selector: '#ok' }],
    });
  }

  function oldReadCaseWithRequirements(): string {
    return YAML.stringify({
      schema: 'aitest/case@1',
      id: 'legacy-req',
      title: '带需求引用的旧用例',
      read_only: true,
      requirement_ids: ['R-1', 'AC-1', 'src-req-1'],
      expected_items: [
        { id: 'ei-1', description: '页面可见', criterion: 'machine', step_ids: ['s1'] },
      ],
      steps: [
        {
          id: 's1',
          action: 'expect_visible',
          selector: '#ok',
          requirement_ids: ['R-1', 'src-req-1'],
        },
      ],
    });
  }

  it('只读执行模式下旧写用例被 G4 拒绝且不创建 write_sandbox 阶段', async () => {
    const plan = singlePointPlan(0);
    plan.strategy.phases = [];
    const bundle = bundleWithMaterials([legacyMaterial('mat-legacy-w', oldWriteCaseYaml())], 'readonly');
    const error = await runDesign(designInput(new MockBrainAdapter(), { bundle, plan })).catch(
      (err) => err,
    );
    expect(error).toBeInstanceOf(V1Error);
    expect((error as V1Error).code).toBe('BLOCKED');
    expect((error as V1Error).reasonCode).toBe('case_static_invalid');
    const details = (error as V1Error).details as { validation_errors: Array<{ code: string }> };
    expect(details.validation_errors.some((item) => item.code === 'case_write_not_allowed')).toBe(true);
    expect(plan.test_points).toEqual([]);
    expect(plan.strategy.phases).toEqual([]);

    const adapted = adaptLegacyCase(YAML.parse(oldWriteCaseYaml()), { plan }).case!;
    expect(
      validateCasesStatic([adapted], plan, {
        capabilityTable: buildCapabilityTable(bundle).names,
      }).errors.some((item) => item.code === 'case_write_not_allowed'),
    ).toBe(true);
  });

  it('可写执行模式下旧写用例合成测试点进入 write_sandbox，并按能力步骤规则拒绝旧写用例', async () => {
    const plan = singlePointPlan(0);
    plan.strategy.phases = [];
    const bundle = bundleWithMaterials(
      [legacyMaterial('mat-legacy-w', oldWriteCaseYaml())],
      'readonly_then_write',
    );
    const error = await runDesign(designInput(new MockBrainAdapter(), { bundle, plan })).catch(
      (err) => err,
    );
    expect(error).toBeInstanceOf(V1Error);
    expect((error as V1Error).code).toBe('BLOCKED');
    expect((error as V1Error).reasonCode).toBe('case_static_invalid');
    expect(plan.test_points.map((point) => point.test_point_id)).toEqual(['tp-legacy-legacy-w']);
    expect(plan.strategy.phases).toEqual([
      { phase: 'write_sandbox', test_point_ids: ['tp-legacy-legacy-w'] },
    ]);
    const details = (error as V1Error).details as { validation_errors: Array<{ code: string }> };
    expect(details.validation_errors.some((item) => item.code === 'case_static_invalid')).toBe(true);
  });

  it('合成测试点进入计划后满足 TestPlan 不变量（oracle 来源闭合、验收标准过滤）', async () => {
    const plan = loadPlan();
    const model = loadModel();
    const bundle = bundleWithMaterials([legacyMaterial('mat-legacy-req', oldReadCaseWithRequirements())]);
    plan.task_id = 'task-1';
    plan.system_model_id = model.model_id;
    plan.model_hash = computeModelHash(model);
    const adapter = new MockBrainAdapter({
      handler: (request) => ({ response: buildMockBrainResponse(request, { now: NOW }) }),
    });
    const result = await runDesign(designInput(adapter, { bundle, plan, taskId: 'task-1' }));
    const legacyCase = result.cases.find((item) => item.id === 'legacy-req');
    expect(legacyCase?.requirement_ids).toEqual(['AC-1', 'src-req-1']);
    expect(legacyCase?.steps[0]?.requirement_ids).toEqual(['src-req-1']);
    const synthetic = plan.test_points.find((point) => point.test_point_id === 'tp-legacy-legacy-req');
    expect(synthetic).toBeDefined();
    expect(synthetic?.acceptance_criterion_ids).toEqual(['AC-1']);
    expect(synthetic?.oracle.source_refs).toEqual(['legacy_case:legacy-req']);
    expect(plan.sources.some((source) => source.ref_id === 'legacy_case:legacy-req')).toBe(true);
    expect(validateTestPlan(plan, {
      taskId: 'task-1',
      bundle,
      model,
      config: defaultConfigV1(),
      acceptanceCriteria: (bundle.task.acceptance_criteria ?? []).map((item) => item.id),
    })).toEqual({ valid: true, errors: [] });
    expect(result.plan).toBe(plan);
  });
});

describe('design/designPipeline write_sandbox 项目能力可见性', () => {
  const WRITE_CAPABILITY_YAML = `id: items.create
title: 创建记录
effect: write
operation: data.seed
scope: data
description: 写入一条记录
inputs:
  name:
    type: string
    required: true
request:
  method: POST
  path: /api/items
readback:
  path: /api/items/\${result.id}
  json_path: name
  equals: "\${input.name}"
reversible: cleanup
cleanup:
  method: DELETE
  path: /api/items/\${result.id}
`;

  const LIST_CAPABILITY_YAML = `id: items.list
title: 列表查询
effect: read
operation: data.query
scope: data
inputs:
  tag:
    type: string
request:
  method: GET
  path: /api/items
  query:
    tag: "\${input.tag}"
readback:
  json_path: count
  exists: true
`;

  function writeCaseOutput(plan: TestPlan, capability = 'items.create'): Record<string, unknown> {
    const caseId = 'tc-write-1';
    return {
      cases: [
        {
          schema: 'aitest/case@1',
          id: caseId,
          title: '创建记录并清理',
          read_only: false,
          write: true,
          phase: 2,
          plan_id: plan.plan_id,
          test_point_ids: ['tp-1'],
          source: { kind: 'generated', generator: 'aitest-brain' },
          capability_claims: [
            { capability, available_at_design_time: false, fallback: 'blocked' },
          ],
          expected_items: [
            {
              id: 'ei-1',
              description: '创建后回读一致',
              criterion: 'machine',
              source: { kind: 'requirement', ref: 'AC-1' },
              evidence_type: ['data'],
              step_ids: ['s1'],
            },
          ],
          evidence_plan: {
            items: [
              {
                evidence_id: 'ev-1',
                type: 'data',
                step_id: 's1',
                expected_item_ids: ['ei-1'],
                purpose: '写后回读',
                required: true,
              },
            ],
            min_completeness: 0.95,
          },
          steps: [
            {
              id: 's1',
              action: 'seed_data',
              capability,
              handle: 'record',
              input: { name: '写用例-${run.short}' },
              covers: ['ei-1'],
              evidence: { types: ['data'], on: 'always' },
            },
          ],
          cleanup: {
            steps: [
              { id: 'c1', action: 'cleanup_data', handle: 'record' },
              {
                id: 'q1',
                action: 'seed_data',
                capability: 'items.list',
                input: { tag: '${run.short}' },
                expect: { json_path: 'count', equals: 0 },
              },
            ],
            always_run: true,
          },
        },
      ],
      coverage_map: [{ test_point_id: 'tp-1', case_ids: [caseId] }],
      questions: [],
      gaps: [],
    };
  }

  it('写批次上下文包含项目能力与写动作，自动加载项目 capabilities', async () => {
    const project = createTestProject({ baseUrl: 'http://127.0.0.1:4173' });
    const capDir = path.join(project.dir, 'capabilities');
    fs.mkdirSync(capDir, { recursive: true });
    fs.writeFileSync(path.join(capDir, 'items-create.yaml'), WRITE_CAPABILITY_YAML, 'utf8');
    fs.writeFileSync(path.join(capDir, 'items-list.yaml'), LIST_CAPABILITY_YAML, 'utf8');
    try {
      const plan = singlePointPlan(1);
      plan.test_points[0]!.needs_write = true;
      plan.test_points[0]!.capability_requirements = ['items.create'];
      plan.strategy.phases = [{ phase: 'write_sandbox', test_point_ids: ['tp-1'] }];
      const bundle = bundleWithMaterials([], 'readonly_then_write');
      const requests: BrainRequest[] = [];
      let rawResponse: BrainResponse | undefined;
      const adapter: BrainAdapter = {
        backend: 'mock',
        describe: () => ({
          backend: 'mock',
          model: 'mock-model',
          agent_id: null,
          prompt_version: 'brain.v1',
          contract_version: 'contract-v1',
        }),
        invoke: async () => {
          throw new Error('unused');
        },
        invokeSingleAttempt: async (request) => {
          requests.push(request);
          rawResponse = {
            schema: 'aitest/brain-response@1',
            request_id: request.request_id,
            task: 'design',
            status: 'ok',
            output: writeCaseOutput(plan),
            warnings: [],
            echo: {
              schema_id: request.output.schema_id,
              context_hash: request.metadata.context_hash,
            },
          } as unknown as BrainResponse;
          return rawResponse;
        },
      };
      const result = await runDesign(
        designInput(adapter, {
          bundle,
          plan,
          options: { sleep: async () => {}, projectDir: project.dir },
        }),
      );
      expect(result.cases).toHaveLength(1);
      expect(result.cases[0]?.capability_claims).toEqual([
        { capability: 'items.create', available_at_design_time: true, fallback: 'blocked' },
      ]);
      const context = requests[0]?.context as Record<string, unknown>;
      expect(context.capability_table).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            capability: 'items.create',
            available: true,
            effect: 'write',
            reversible: 'cleanup',
            scope: 'data',
            inputs: { name: { type: 'string', required: true } },
            readback: {
              declared: true,
              path: '/api/items/${result.id}',
              json_path: 'name',
            },
            cleanup: { declared: true, method: 'DELETE', path: '/api/items/${result.id}', readback: false },
            restore: { declared: false, readback: false },
          }),
        ]),
      );
      expect(context.action_reference as Record<string, unknown>).toEqual(
        expect.objectContaining({
          seed_data: expect.any(Object),
          cleanup_data: expect.any(Object),
        }),
      );
      expect(Object.keys(context.action_reference as Record<string, unknown>).sort()).toEqual([
        'cleanup_data',
        'seed_data',
      ]);
      expect(context.constraints).toMatchObject({
        phase: 'write_sandbox',
        read_only: false,
        write_allowed: true,
      });
      const guidance = context.capability_guidance as {
        unavailable_capabilities: string[];
        rule: string;
        evidence_plan_rule: string;
      };
      expect(guidance.unavailable_capabilities).not.toContain('data_prepare_cleanup');
      expect(guidance.rule).toContain('write_sandbox');
      expect(guidance.rule).toContain('seed_data');
      expect(guidance.rule).toContain('status/path/request/json_path/equals/exists/contains/ui/same_as');
      expect(guidance.rule).toContain('${<handle>.result.<JSON 字段路径>}');
      expect(guidance.rule).toContain('写能力步骤不得声明 expect');
      expect(guidance.rule).toContain('expect_rejection 步骤之后的主步骤');
      expect(guidance.rule).toContain('只读能力回读');
      expect(guidance.evidence_plan_rule).toContain('expect_rejection 步骤之后的主步骤');
      expect(guidance.evidence_plan_rule).toContain('只读能力回读');
      const constraintRule = (context.constraints as { rule: string }).rule;
      expect(constraintRule).toContain('needs_write=true');
      expect(constraintRule).toContain('coverage_map');
      expect(constraintRule).toContain('${<handle>.result.<JSON 字段路径>}');
      expect(constraintRule).toContain('expect_rejection 步骤之后的主步骤');
      expect(constraintRule).toContain('只读能力回读');
      const caseStepProps = (
        context.case_schema as {
          $defs: { step: { properties: { input: { description: string }; expect: { description: string } } } };
        }
      ).$defs.step.properties;
      expect(caseStepProps.input.description).toContain('${<handle>.result.<JSON 字段路径>}');
      expect(caseStepProps.expect.description).toContain('json_path');
      const caseSchema = context.case_schema as {
        $defs: { step: { properties: { action: { enum?: string[] } } } };
      };
      expect(caseSchema.$defs.step.properties.action.enum).toEqual(['seed_data', 'cleanup_data']);
      const outputSchema = requests[0]!.output.json_schema as {
        $defs: { step: { properties: { action: { enum?: string[] } } } };
      };
      expect(outputSchema.$defs.step.properties.action.enum).toEqual(['seed_data', 'cleanup_data']);
      const validated = validateBrainResponse(rawResponse!, requests[0]!);
      expect(validated.errors).toEqual([]);
    } finally {
      cleanup(path.dirname(path.dirname(project.dir)));
    }
  });

  it('只读批次不暴露写能力动作且 unavailable 仍列出未启用能力', async () => {
    const requests: BrainRequest[] = [];
    const adapter = new MockBrainAdapter({
      handler: (request) => {
        requests.push(request);
        return { response: buildMockBrainResponse(request, { now: NOW }) };
      },
    });
    await runDesign(designInput(adapter));
    const context = requests[0]?.context as Record<string, unknown>;
    const actionReference = context.action_reference as Record<string, unknown>;
    expect(actionReference).not.toHaveProperty('seed_data');
    expect(actionReference).not.toHaveProperty('cleanup_data');
    expect(actionReference).toHaveProperty('goto');
    const guidance = context.capability_guidance as {
      unavailable_capabilities: string[];
      rule: string;
    };
    expect(guidance.unavailable_capabilities).not.toContain('data_prepare_cleanup');
    expect(guidance.unavailable_capabilities).toContain('complex_interaction');
    expect(guidance.rule).toContain('requires 只接受内置 6 项用例能力');
    expect(guidance.rule).toContain('${<handle>.result.<JSON 字段路径>}');
    expect(guidance.rule).toContain('needs_write=false');
    expect((context.constraints as { rule: string }).rule).toContain('needs_write=false');
  });
});

describe('design/runDesign 只读批次能力表达与证据映射上下文', () => {
  it('只读批次上下文声明只读动作表达读能力、字段边界、必填字段与证据类型映射', async () => {
    const requests: BrainRequest[] = [];
    const adapter = new MockBrainAdapter({
      handler: (request) => {
        requests.push(request);
        return { response: buildMockBrainResponse(request, { now: NOW }) };
      },
    });
    await runDesign(designInput(adapter));
    const context = requests[0]?.context as Record<string, unknown>;
    const guidance = context.capability_guidance as { rule: string; evidence_plan_rule: string };
    for (const fragment of [
      '只读批次',
      '只读动作',
      '不得生成 seed_data/cleanup_data',
      'capability/input/handle/expect_rejection/idempotency_key',
      'http_get/http_request 必须声明 path 或 url',
    ]) {
      expect(guidance.rule).toContain(fragment);
    }
    expect(guidance.evidence_plan_rule).toContain('data 绑定 http_get');
    expect(guidance.evidence_plan_rule).toContain('dom 绑定 assert_*');
    const ref = context.action_reference as Record<string, { required?: string[] }>;
    expect(ref.http_get?.required).toContain('path 或 url');
    const props = (
      context.case_schema as {
        $defs: {
          step: {
            properties: Record<string, { description: string }>;
          };
        };
      }
    ).$defs.step.properties;
    for (const field of ['capability', 'input', 'handle', 'expect_rejection', 'idempotency_key']) {
      expect(props[field]?.description).toContain('只读动作不得携带');
    }
    expect((context.constraints as { rule: string }).rule).toContain('不得给只读动作附加');
  });
});
