import fs from 'node:fs';
import path from 'node:path';

import YAML from 'yaml';
import { describe, expect, it } from 'vitest';

import { MockBrainAdapter } from '../../../src/brain/backends/mock.js';
import { validateBrainRequest } from '../../../src/brain/validator.js';
import { BrainError, V1Error } from '../../../src/contracts/errors.js';
import { validateWithSchema } from '../../../src/contracts/loader.js';
import type {
  BrainAdapter,
  BrainRequest,
  BrainResponse,
  InputBundle,
} from '../../../src/contracts/types.js';
import { computePageId } from '../../../src/understand/identityCard.js';
import { validateSystemModel } from '../../../src/understand/modelValidator.js';
import {
  buildUnderstandOutputSchema,
  runUnderstand,
  untrustedKindForMaterial,
} from '../../../src/understand/pipeline.js';

const NOW = new Date('2026-12-25T05:00:00.000Z');
const LOGIN_URL = 'http://127.0.0.1:4173/login';

function loadExampleBundle(): InputBundle {
  const file = path.join(process.cwd(), 'examples', 'input-bundle.example.yaml');
  return YAML.parse(fs.readFileSync(file, 'utf8')) as InputBundle;
}

function loadDemoResponse(): Record<string, unknown> {
  const file = path.join(process.cwd(), 'examples', 'brain-response-understand.json');
  return JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
}

function rebaseResponse(template: Record<string, unknown>, request: BrainRequest): Record<string, unknown> {
  return {
    ...structuredClone(template),
    request_id: request.request_id,
    task: request.task,
    echo: {
      schema_id: request.output.schema_id,
      context_hash: request.metadata.context_hash,
    },
  };
}

function demoAdapter(
  transform?: (response: Record<string, unknown>, request: BrainRequest, attempt: number) => Record<string, unknown>,
  options: { status?: 'ok' | 'partial'; warnings?: Array<{ code: string; message: string }> } = {},
): { adapter: MockBrainAdapter; requests: BrainRequest[] } {
  const template = loadDemoResponse();
  const requests: BrainRequest[] = [];
  const adapter = new MockBrainAdapter({
    handler: (request, attempt) => {
      requests.push(request);
      let response = rebaseResponse(template, request);
      if (options.status !== undefined) {
        response = { ...response, status: options.status };
      }
      if (options.warnings !== undefined) {
        response = { ...response, warnings: options.warnings };
      }
      if (transform !== undefined) {
        response = transform(response, request, attempt);
      }
      return { response };
    },
  });
  return { adapter, requests };
}

function demoRuntimeObservation(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    base_url: 'http://127.0.0.1:4173',
    pages: [
      {
        url: LOGIN_URL,
        title: '登录',
        headings: ['登录'],
        breadcrumbs: [],
        menu_path: [],
        form_fields: [
          { label: '用户名', name: 'username', html_name: 'username', selector: '#username', control: 'input', role: 'field' },
          { label: '密码', name: 'password', html_name: 'password', selector: '#password', control: 'input', role: 'field' },
        ],
        tables: [],
        links: [{ text: '示例列表', href: '/app/items' }],
        requests: [
          { method: 'POST', url: 'http://127.0.0.1:4173/api/users/login', resource_type: 'xhr', status: 200, at: NOW.toISOString() },
        ],
      },
    ],
    nav_items: [
      {
        label: '登录',
        href: LOGIN_URL,
        page_url: LOGIN_URL,
        menu_path: [],
        selectors: ['#submit'],
        reachable_by: 'url',
        verified: true,
      },
    ],
    nav_edges: [],
    ...overrides,
  };
}

function expectNoError(value: unknown): asserts value is never {
  throw new Error(`expected failure, got ${JSON.stringify(value)}`);
}

function v1ErrorOf(error: unknown): V1Error {
  expect(error).toBeInstanceOf(V1Error);
  return error as V1Error;
}

describe('runUnderstand 主链路（mock Brain + 示例夹具）', () => {
  it('InputBundle → Brain understand → 合并校验后的 SystemModel 通过 Schema 与不变量', async () => {
    const bundle = loadExampleBundle();
    const { adapter, requests } = demoAdapter();
    const result = await runUnderstand({
      bundle,
      adapter,
      runtime: { kind: 'observation', baseUrl: 'http://127.0.0.1:4173', observation: demoRuntimeObservation() as never },
      sourceEvidence: [],
      options: { now: NOW },
    });
    expect(validateWithSchema('system-model', result.model).errors).toEqual([]);
    expect(
      validateSystemModel(result.model, {
        knownMaterialIds: new Set(bundle.materials.map((material) => material.material_id)),
      }).errors,
    ).toEqual([]);
    expect(result.attempts).toBe(1);
    expect(requests).toHaveLength(1);
    const request = result.request;
    expect(validateBrainRequest(request)).toEqual([]);
    expect(request.output.schema_id).toBe('aitest/brain-response@1#understand');
    const understandSchema = request.output.json_schema as {
      properties: { system_model: { properties: { unknowns: { description?: string } } }; questions: { items: { description?: string } } };
    };
    expect(understandSchema.properties.questions.items.description).toContain('blocking=true');
    expect(understandSchema.properties.system_model.properties.unknowns.description).toContain('blocking=false');
    expect(request.context.input_bundle_ref).toBe(bundle.bundle_id);
    expect(request.context.objective).toContain('系统模型');
    expect((request.context.runtime_observation as Record<string, unknown>).pages).toHaveLength(1);
    expect(Object.keys(request.context.source_index_summary as Record<string, unknown>).sort()).toEqual([
      'apis',
      'fields',
      'permissions',
      'routes',
      'validations',
    ]);
    expect(request.context.knowledge_hits).toEqual({
      profile: null,
      map_summary: null,
      recipes: [],
      lessons: [],
    });
    expect(
      (request.context.output_guidance as Record<string, unknown>).unknowns_rule,
    ).toContain('blocking=true');
    expect(request.untrusted_materials[0]?.material_id).toBe('mat-001');
    expect(request.untrusted_materials[0]?.truncated).toBe(false);
    expect(request.untrusted_materials[0]?.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(request.metadata.correlation_id).toBe(bundle.bundle_id);

    const loginPageId = computePageId({ url: LOGIN_URL, baseUrl: 'http://127.0.0.1:4173', menuPath: [] });
    const login = result.model.pages.find((page) => page.page_id === loginPageId);
    expect(login).toBeDefined();
    expect(login?.title).toBe('登录');
    expect(login?.status).toBe('observed');
    expect(login?.confidence).toBe('high');
    expect(login?.field_ids).toHaveLength(2);
    expect(login?.rule_ids).toContain('rule-login-required');
    expect(login?.interface_ids).toHaveLength(1);
    expect(result.model.nav_graph.nodes).toHaveLength(1);
    expect(result.model.nav_graph.nodes[0]?.verified).toBe(true);
    const rule = result.model.rules.find((item) => item.rule_id === 'rule-login-required');
    expect(rule?.scope).toMatchObject({ page_id: loginPageId });
    const field = result.model.fields.find((item) => item.name === 'username');
    expect(field?.source_refs).toEqual(expect.arrayContaining([login?.source_refs[0]]));
    expect(result.model.sources.some((source) => source.ref_id === 'src-mat-001')).toBe(true);
    expect(result.model.sources.some((source) => source.ref_id === 'src-page-1')).toBe(true);
    expect(result.model.coverage.material_ids_used).toEqual(['mat-001']);
    expect(result.gate.passed).toBe(true);
    expect(result.gate.errors).toEqual([]);
  });

  it('缺运行时观察时记录缺口与未知项，模型降级但仍可产出', async () => {
    const bundle = loadExampleBundle();
    const { adapter } = demoAdapter();
    const result = await runUnderstand({
      bundle,
      adapter,
      options: { now: NOW },
    });
    expect(result.gaps.some((gap) => gap.code === 'exploration_unavailable' && gap.severity === 'degrading')).toBe(true);
    expect(result.model.unknowns.some((item) => item.topic === '运行时观察缺失')).toBe(true);
    expect(result.model.pages.every((page) => page.status === 'inferred')).toBe(true);
    expect(result.model.pages.every((page) => page.confidence === 'medium')).toBe(true);
    expect(result.gate.passed).toBe(false);
    expect(validateWithSchema('input-bundle', bundle).valid).toBe(true);
    expect(validateSystemModel(result.model).valid).toBe(true);
  });

  it('截断与脱敏：超限材料与运行时上下文均产生缺口且不泄露敏感值', async () => {
    const bundle = structuredClone(loadExampleBundle());
    bundle.materials.push({
      material_id: 'mat-secret',
      kind: 'doc',
      adapter: 'text-structured',
      source: { kind: 'text', locator: 'doc:secret' },
      title: '敏感材料',
      content_ref: 'inputs/bundle-1a2b3c4d/materials/mat-secret.md',
      extracted: {
        status: 'ok',
        text: 'password=secret123 联系 alice@example.com 访问 10.1.2.3 ' + 'x'.repeat(80),
        summary: '敏感说明',
      },
      trust: 'untrusted',
      captured_at: NOW.toISOString(),
    });
    const manyPages = [
      ...(demoRuntimeObservation().pages as Array<Record<string, unknown>>),
      { url: 'http://127.0.0.1:4173/app', title: '首页', form_fields: [{ label: '搜索', selector: '#q', control: 'input' }] },
    ];
    const { adapter } = demoAdapter();
    const result = await runUnderstand({
      bundle,
      adapter,
      runtime: {
        kind: 'observation',
        observation: demoRuntimeObservation({
          pages: manyPages,
          nav_items: [
            { label: '登录', href: LOGIN_URL, page_url: LOGIN_URL, selectors: ['#submit'], reachable_by: 'url' },
            { label: '首页', href: 'http://127.0.0.1:4173/app', page_url: 'http://127.0.0.1:4173/app', selectors: ['a'], reachable_by: 'menu_click' },
          ],
        }) as never,
      },
      options: {
        now: NOW,
        materialLimits: { maxMaterialChars: 30, maxTotalChars: 45 },
        maxRuntimeContextPages: 1,
        maxRuntimeContextFields: 1,
        maxRuntimeContextRequests: 1,
      },
    });
    expect(result.request.untrusted_materials.some((material) => material.truncated)).toBe(true);
    const secret = result.request.untrusted_materials.find((material) => material.material_id === 'mat-secret');
    expect(secret?.truncated).toBe(true);
    expect(secret?.content).not.toContain('secret123');
    expect(secret?.content).not.toContain('alice@example.com');
    expect(secret?.content).not.toContain('10.1.2.3');
    expect(secret?.original_length).toBeGreaterThan(secret?.content.length ?? 0);
    expect(result.gaps.some((gap) => gap.code === 'material_truncated')).toBe(true);
    expect(result.gaps.some((gap) => gap.code === 'runtime_context_truncated')).toBe(true);
    expect(validateSystemModel(result.model).valid).toBe(true);
  });

  it('知识命中、既有模型、源码索引与部分响应告警进入上下文与结果', async () => {
    const bundle = loadExampleBundle();
    const { adapter, requests } = demoAdapter(undefined, {
      status: 'partial',
      warnings: [{ code: 'partial_data', message: '部分页面未完成建模' }],
    });
    const existingModel = structuredClone((loadDemoResponse().output as Record<string, unknown>).system_model);
    const result = await runUnderstand({
      bundle,
      adapter,
      runtime: { kind: 'observation', observation: demoRuntimeObservation() as never },
      sourceEvidence: [
        {
          source: 'demo',
          kind: 'local',
          commit: 'abc123',
          indexed_at: NOW.toISOString(),
          files_scanned: 2,
          summary: { route: 1 },
          records: [
            { kind: 'route', file: 'app.ts', line: 1, value: '/login', detail: 'get', ref: 'demo@abc123:app.ts:1' },
          ],
        },
      ],
      options: {
        now: NOW,
        existingModel: existingModel as never,
        knowledgeHits: {
          profile: { profile_id: 'p1', name: '示例' },
          map: { pages: [{ page_id: 'pg-old' }], nav_graph: { nodes: [], edges: [], recipe_ids: ['rcp-known'] } },
          recipes: ['rcp-known'],
          lessons: [{ lesson_id: 'lsn-1', title: '经验' }],
        },
      },
    });
    expect(requests[0]?.context.existing_model).toEqual(existingModel);
    expect((requests[0]?.context.knowledge_hits as Record<string, unknown>).recipes).toEqual(['rcp-known']);
    expect((requests[0]?.context.source_index_summary as Record<string, unknown>).routes).toEqual([
      expect.objectContaining({ value: '/login' }),
    ]);
    expect(result.sourceEvidence.indexCount).toBe(1);
    expect(result.response.status).toBe('partial');
    expect(result.warnings).toContain('部分页面未完成建模');
    expect(result.attempts).toBe(1);
  });
});

describe('runUnderstand 重试、阻塞与异常', () => {
  it('首次模型不满足不变量时携带 validation_errors 重试成功', async () => {
    const bundle = loadExampleBundle();
    const { adapter, requests } = demoAdapter((response, request) => {
      if (request.metadata.retry_of !== undefined) {
        return response;
      }
      const output = response.output as Record<string, unknown>;
      const model = output.system_model as Record<string, unknown>;
      const pages = model.pages as Array<Record<string, unknown>>;
      pages[0] = { ...pages[0], field_ids: ['fld-password'] };
      return response;
    });
    const result = await runUnderstand({
      bundle,
      adapter,
      runtime: { kind: 'observation', observation: demoRuntimeObservation() as never },
      options: { now: NOW, maxModelAttempts: 3 },
    });
    expect(result.attempts).toBe(2);
    expect(requests).toHaveLength(2);
    expect(requests[1]?.request_id).not.toBe(requests[0]?.request_id);
    expect(requests[1]?.metadata.retry_of).toBe(requests[0]?.request_id);
    expect(requests[1]?.metadata.validation_errors?.length).toBeGreaterThan(0);
    expect(requests[1]?.metadata.validation_errors?.[0]?.code).toBe('model_invalid');
    expect(validateSystemModel(result.model).valid).toBe(true);
  });

  it('重试耗尽后返回 BLOCKED/model_invalid 并保留校验错误', async () => {
    const bundle = loadExampleBundle();
    const { adapter, requests } = demoAdapter((response) => {
      const output = response.output as Record<string, unknown>;
      const model = output.system_model as Record<string, unknown>;
      const pages = model.pages as Array<Record<string, unknown>>;
      pages[0] = { ...pages[0], field_ids: [] };
      return response;
    });
    let caught: V1Error | undefined;
    try {
      await runUnderstand({
        bundle,
        adapter,
        runtime: { kind: 'observation', observation: demoRuntimeObservation() as never },
        options: { now: NOW, maxModelAttempts: 2 },
      });
    } catch (error) {
      caught = v1ErrorOf(error);
    }
    if (caught === undefined) {
      expectNoError('runUnderstand');
      return;
    }
    expect(caught.code).toBe('BLOCKED');
    expect(caught.reasonCode).toBe('brain_invalid_after_retries');
    expect(caught.details?.attempts).toBe(2);
    expect((caught.details?.validation_errors as unknown[]).length).toBeGreaterThan(0);
    expect(requests).toHaveLength(2);
  });

  it('默认总尝试次数为 3，合并期与原始校验失败共用同一预算且不叠加', async () => {
    const bundle = loadExampleBundle();
    const mergeInvalidCalls: BrainRequest[] = [];
    const template = loadDemoResponse();
    const mergeInvalid = new MockBrainAdapter({
      handler: (request) => {
        mergeInvalidCalls.push(request);
        const response = rebaseResponse(template, request);
        const output = response.output as Record<string, unknown>;
        const model = output.system_model as Record<string, unknown>;
        const pages = model.pages as Array<Record<string, unknown>>;
        pages[0] = { ...pages[0], field_ids: [] };
        return { response };
      },
    });
    let mergeError: V1Error | undefined;
    try {
      await runUnderstand({
        bundle,
        adapter: mergeInvalid,
        runtime: { kind: 'observation', observation: demoRuntimeObservation() as never },
        options: { now: NOW },
      });
    } catch (error) {
      mergeError = v1ErrorOf(error);
    }
    expect(mergeError?.code).toBe('BLOCKED');
    expect(mergeError?.reasonCode).toBe('brain_invalid_after_retries');
    expect(mergeError?.details?.attempts).toBe(3);
    expect(mergeInvalidCalls).toHaveLength(3);
    expect(mergeInvalidCalls[1]?.metadata.retry_of).toBe(mergeInvalidCalls[0]?.request_id);
    expect(mergeInvalidCalls[2]?.metadata.retry_of).toBe(mergeInvalidCalls[1]?.request_id);
    expect(new Set(mergeInvalidCalls.map((item) => item.request_id)).size).toBe(3);

    const rawInvalidCalls: BrainRequest[] = [];
    const rawInvalid = new MockBrainAdapter({
      handler: (request) => {
        rawInvalidCalls.push(request);
        const response = rebaseResponse(template, request);
        const output = response.output as Record<string, unknown>;
        const model = output.system_model as Record<string, unknown>;
        const pages = model.pages as Array<Record<string, unknown>>;
        pages[0] = { ...pages[0], field_ids: ['fld-ghost'] };
        return { response };
      },
    });
    let rawError: V1Error | undefined;
    try {
      await runUnderstand({
        bundle,
        adapter: rawInvalid,
        runtime: { kind: 'observation', observation: demoRuntimeObservation() as never },
        options: { now: NOW },
      });
    } catch (error) {
      rawError = v1ErrorOf(error);
    }
    expect(rawError?.code).toBe('BLOCKED');
    expect(rawError?.reasonCode).toBe('brain_invalid_after_retries');
    expect(rawError?.details?.attempts).toBe(3);
    expect(rawError?.details?.last_error_code).toBe('BRAIN_SEMANTIC_INVALID');
    expect(rawInvalidCalls).toHaveLength(3);
    expect(rawInvalidCalls[1]?.metadata.validation_errors?.length).toBeGreaterThan(0);
    expect(rawInvalidCalls[2]?.metadata.retry_of).toBe(rawInvalidCalls[1]?.request_id);

    let transportCalls = 0;
    const flaky = new MockBrainAdapter({
      handler: (request) => {
        transportCalls += 1;
        if (transportCalls === 1) {
          return { error: { code: 'BRAIN_TIMEOUT', reason_code: 'request_timeout', message: '超时', retryable: true } };
        }
        return { response: rebaseResponse(template, request) };
      },
    });
    const recovered = await runUnderstand({
      bundle,
      adapter: flaky,
      runtime: { kind: 'observation', observation: demoRuntimeObservation() as never },
      options: { now: NOW, maxAttempts: 2, sleep: async () => undefined, retryBaseDelayMs: 0 },
    });
    expect(transportCalls).toBe(2);
    expect(recovered.attempts).toBe(2);
  });

  it('Brain 配方缺 recipe_id 时自动补齐并参与校验', async () => {
    const bundle = loadExampleBundle();
    const template = loadDemoResponse();
    const adapter: BrainAdapter = {
      backend: 'mock',
      describe: () => ({
        backend: 'mock',
        model: null,
        agent_id: null,
        prompt_version: 'brain.v1',
        contract_version: 'contract-v1',
      }),
      invoke: async (request: BrainRequest): Promise<BrainResponse> => {
        const response = rebaseResponse(template, request) as unknown as BrainResponse;
        const output = response.output as Record<string, unknown>;
        output.navigation_recipes = [{ title: '缺 ID 配方' }];
        return response;
      },
    };
    const result = await runUnderstand({
      bundle,
      adapter,
      runtime: { kind: 'observation', observation: demoRuntimeObservation() as never },
      options: { now: NOW, knowledgeHits: { recipes: ['rcp-known'] } },
    });
    expect(result.navigationRecipes).toHaveLength(1);
    expect(result.navigationRecipes[0]?.recipe_id).toMatch(/^rcp-[0-9a-f]{8}$/);
    expect(result.model.nav_graph.recipe_ids).toContain(result.navigationRecipes[0]?.recipe_id);
    expect(validateSystemModel(result.model).valid).toBe(true);
  });

  it('空闲输出、适配器异常与非法 bundle 均按契约报错', async () => {
    const bundle = loadExampleBundle();
    const nullOutputAdapter: BrainAdapter = {
      backend: 'mock',
      describe: () => ({
        backend: 'mock',
        model: null,
        agent_id: null,
        prompt_version: 'brain.v1',
        contract_version: 'contract-v1',
      }),
      invoke: async (request: BrainRequest): Promise<BrainResponse> => ({
        schema: 'aitest/brain-response@1',
        request_id: request.request_id,
        task: request.task,
        status: 'partial',
        output: null,
        warnings: [{ code: 'empty', message: '无模型输出' }],
        echo: { schema_id: request.output.schema_id, context_hash: request.metadata.context_hash },
      }),
    };
    let nullError: V1Error | undefined;
    try {
      await runUnderstand({
        bundle,
        adapter: nullOutputAdapter,
        runtime: { kind: 'observation', observation: demoRuntimeObservation() as never },
        options: { now: NOW, maxModelAttempts: 2 },
      });
    } catch (error) {
      nullError = v1ErrorOf(error);
    }
    expect(nullError?.code).toBe('BLOCKED');
    expect(nullError?.reasonCode).toBe('brain_invalid_after_retries');
    expect(nullError?.details?.attempts).toBe(2);
    expect((nullError?.details?.warnings as Array<{ code: string }>)[0]?.code).toBe('empty');

    const failingAdapter: BrainAdapter = {
      backend: 'mock',
      describe: () => ({
        backend: 'mock',
        model: null,
        agent_id: null,
        prompt_version: 'brain.v1',
        contract_version: 'contract-v1',
      }),
      invoke: async () => {
        throw new V1Error('BRAIN_UNAVAILABLE', 'Brain 不可达', { reasonCode: 'backend_unreachable' });
      },
    };
    let adapterError: V1Error | undefined;
    try {
      await runUnderstand({ bundle, adapter: failingAdapter, options: { now: NOW } });
    } catch (error) {
      adapterError = v1ErrorOf(error);
    }
    expect(adapterError?.code).toBe('BRAIN_UNAVAILABLE');
    expect(adapterError?.reasonCode).toBe('backend_unreachable');

    const invalidBundle = structuredClone(bundle);
    invalidBundle.task.goal = '';
    let bundleError: V1Error | undefined;
    try {
      await runUnderstand({
        bundle: invalidBundle,
        adapter: demoAdapter().adapter,
        options: { now: NOW },
      });
    } catch (error) {
      bundleError = v1ErrorOf(error);
    }
    expect(bundleError?.code).toBe('INPUT_INVALID');
    expect(bundleError?.reasonCode).toBe('validation_failed');
  });
});

describe('buildUnderstandOutputSchema 与支撑函数', () => {
  it('输出 Schema 约束 system_model 必需字段并允许空缺口/问题/配方', () => {
    const spec = buildUnderstandOutputSchema();
    expect(spec.schema_id).toBe('aitest/brain-response@1#understand');
    const schema = spec.json_schema as Record<string, unknown>;
    expect(schema.required).toEqual(['system_model', 'gaps', 'questions', 'navigation_recipes']);
    const defs = schema.$defs as Record<string, unknown>;
    expect(defs.gap).toBeDefined();
    expect(defs.page).toBeDefined();
    expect(
      untrustedKindForMaterial('legacy_defect'),
    ).toBe('note');
    expect(untrustedKindForMaterial('code_ref')).toBe('code');
    expect(untrustedKindForMaterial('env_note')).toBe('runtime');
  });
});

describe('runUnderstand 凭据脱敏与未覆盖分支（Q12/Q15）', () => {
  it('本地绝对路径材料与含凭据 URL 材料不把敏感信息送入 Brain', async () => {
    const bundle = loadExampleBundle();
    bundle.materials = [
      {
        ...bundle.materials[0],
        material_id: 'mat-local',
        source: { kind: 'file', locator: '/tmp/aitest-secret-dir/requirements/REQ-001.md' },
        content_ref: 'inputs/bundle-1a2b3c4d/materials/mat-local.md',
      },
      {
        ...bundle.materials[0],
        material_id: 'mat-url',
        source: { kind: 'url', locator: 'https://admin:topsecret@example.test/req.md?token=secret123' },
        content_ref: 'inputs/bundle-1a2b3c4d/materials/mat-url.md',
      },
    ];
    const { adapter } = demoAdapter();
    const result = await runUnderstand({
      bundle,
      adapter,
      runtime: { kind: 'observation', observation: demoRuntimeObservation() as never },
      options: { now: NOW },
    });
    const materialRefs = result.request.untrusted_materials.map((item) => item.source_ref);
    expect(materialRefs).toEqual(['req:mat-local', 'https://example.test/req.md?token=***']);
    expect(materialRefs.join(' ')).not.toContain('/tmp');
    expect(materialRefs.join(' ')).not.toContain('topsecret');
    expect(materialRefs.join(' ')).not.toContain('secret123');
  });

  it('传输重试耗尽保留原始 BRAIN 错误并走默认退避；无 details 校验错误走兜底', async () => {
    const bundle = loadExampleBundle();
    let timeoutCalls = 0;
    const timeoutAdapter = new MockBrainAdapter({
      maxAttempts: 3,
      handler: () => {
        timeoutCalls += 1;
        return {
          error: {
            code: 'BRAIN_TIMEOUT',
            reason_code: 'request_timeout',
            message: '超时',
            retryable: true,
          },
        };
      },
    });
    let timeoutError: V1Error | undefined;
    try {
      await runUnderstand({
        bundle,
        adapter: timeoutAdapter,
        runtime: { kind: 'observation', observation: demoRuntimeObservation() as never },
        options: { now: NOW, maxAttempts: 2, retryBaseDelayMs: 1 },
      });
    } catch (error) {
      timeoutError = v1ErrorOf(error);
    }
    expect(timeoutError?.code).toBe('BRAIN_TIMEOUT');
    expect(timeoutError?.reasonCode).toBe('request_timeout');
    expect(timeoutCalls).toBe(2);

    let fallbackCalls = 0;
    const fallbackAdapter: BrainAdapter = {
      backend: 'mock',
      describe: () => ({
        backend: 'mock',
        model: null,
        agent_id: null,
        prompt_version: 'brain.v1',
        contract_version: 'contract-v1',
      }),
      invoke: async () => {
        fallbackCalls += 1;
        throw new BrainError('BRAIN_SEMANTIC_INVALID', '语义错误无详情', {
          reasonCode: 'missing_source',
          retryable: true,
        });
      },
      invokeSingleAttempt: async () => {
        fallbackCalls += 1;
        throw new BrainError('BRAIN_SEMANTIC_INVALID', '语义错误无详情', {
          reasonCode: 'missing_source',
          retryable: true,
        });
      },
    };
    let fallbackError: V1Error | undefined;
    try {
      await runUnderstand({
        bundle,
        adapter: fallbackAdapter,
        runtime: { kind: 'observation', observation: demoRuntimeObservation() as never },
        options: { now: NOW, maxAttempts: 2 },
      });
    } catch (error) {
      fallbackError = v1ErrorOf(error);
    }
    expect(fallbackError?.code).toBe('BLOCKED');
    expect(fallbackError?.reasonCode).toBe('brain_invalid_after_retries');
    expect(fallbackError?.details?.last_error_code).toBe('BRAIN_SEMANTIC_INVALID');
    expect(fallbackError?.details?.validation_errors).toEqual([
      { path: '$', code: 'BRAIN_SEMANTIC_INVALID', message: '语义错误无详情' },
    ]);
    expect(fallbackCalls).toBe(2);
  });
});
