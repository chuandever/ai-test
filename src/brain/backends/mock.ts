import { shortHash8, sha256Hex, canonicalJson } from '../../contracts/loader.js';
import type { ErrorCodeV1, ReasonCode } from '../../contracts/errorRegistry.js';
import type {
  BrainAdapter,
  BrainInvokeOptions,
  BrainRequest,
  BrainResponse,
  BrainBackendInfo,
  BrainUsage,
} from '../../contracts/types.js';
import { BrainTransportError } from '../retry.js';
import {
  createEngine,
  type BrainEngineOptions,
  type BrainTransport,
  type BrainTransportResult,
} from '../adapter.js';

export interface MockBrainAttemptResult {
  response?: unknown;
  raw_text?: string;
  delay_ms?: number;
  usage?: Partial<BrainUsage>;
  error?: {
    code: ErrorCodeV1;
    reason_code?: ReasonCode;
    message?: string;
    retryable?: boolean;
    retry_after_ms?: number;
    http_status?: number;
  };
}

export type MockBrainHandler = (
  request: BrainRequest,
  attempt: number,
) => MockBrainAttemptResult | Promise<MockBrainAttemptResult>;

export interface MockBrainAdapterOptions extends BrainEngineOptions {
  model?: string | null;
  promptVersion?: string;
  handler?: MockBrainHandler;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

function buildUsage(
  request: BrainRequest,
  responseBody: Omit<BrainResponse, 'usage'>,
  model: string,
  backendPrompt: string,
  latencyMs: number,
): BrainUsage {
  const input_tokens = Math.ceil(JSON.stringify(request).length / 4);
  const output_tokens = Math.ceil(JSON.stringify(responseBody.output ?? null).length / 4);
  return {
    input_tokens,
    output_tokens,
    total_tokens: input_tokens + output_tokens,
    latency_ms: latencyMs,
    model,
    prompt_version: backendPrompt,
    backend: 'mock',
  };
}

function emptySystemModel(request: BrainRequest, model: string, now: Date): Record<string, unknown> {
  return {
    schema: 'aitest/system-model@1',
    model_id: `model-${shortHash8(request.request_id)}`,
    built_at: now.toISOString(),
    language: request.constraints.language,
    system_name: typeof request.context.system_name === 'string' ? request.context.system_name : '示例系统',
    roles: [],
    entries: [],
    pages: [],
    nav_graph: { nodes: [], edges: [], recipe_ids: [] },
    fields: [],
    interfaces: [],
    permissions: [],
    states: [],
    rules: [],
    risks: [],
    conflicts: [],
    unknowns: [],
    gaps: [],
    sources: [],
    coverage: { material_ids_used: [], material_ids_unmodeled: [] },
  };
}

interface MockPoint {
  test_point_id: string;
  title?: string;
  needs_write?: boolean;
  acceptance_criterion_ids?: string[];
  capability_requirements?: string[];
}

function extractAcceptanceCriteria(context: Record<string, unknown>): Array<{ id: string; text: string }> {
  const raw = context.acceptance_criteria;
  if (!Array.isArray(raw)) {
    return [];
  }
  const criteria: Array<{ id: string; text: string }> = [];
  for (const item of raw) {
    if (isRecord(item) && typeof item.id === 'string') {
      criteria.push({ id: item.id, text: typeof item.text === 'string' ? item.text : '' });
    }
  }
  return criteria;
}

function modelSources(model: Record<string, unknown> | undefined): Array<Record<string, unknown>> {
  if (!model || !Array.isArray(model.sources)) {
    return [];
  }
  return model.sources.filter(
    (item): item is Record<string, unknown> =>
      isRecord(item) && typeof item.ref_id === 'string' && typeof item.kind === 'string' && typeof item.locator === 'string',
  );
}

function buildPlanOutput(
  request: BrainRequest,
  now: Date,
): Record<string, unknown> {
  const context = request.context;
  const systemModel = isRecord(context.system_model) ? context.system_model : undefined;
  const criteria = extractAcceptanceCriteria(context);
  const sources = modelSources(systemModel);
  const fallbackSource = { ref_id: 'src-mock', kind: 'requirement', locator: 'input:mock' };
  const planSources = sources.length > 0 ? sources : [fallbackSource];
  const oracleSourceRef = String(planSources[0].ref_id);
  const testPoints = criteria.map((criterion, index) => ({
    test_point_id: `tp-mock-${index + 1}`,
    title: `覆盖 ${criterion.id}`,
    description: criterion.text.length > 0 ? criterion.text : `验证验收标准 ${criterion.id}`,
    kind: 'functional',
    method: 'equivalence_class',
    priority: 'P0',
    risk_score: 10,
    acceptance_criterion_ids: [criterion.id],
    oracle: {
      expected_summary: criterion.text.length > 0 ? criterion.text : criterion.id,
      evidence_types: ['dom'],
      source_refs: [oracleSourceRef],
    },
    preconditions: [],
    needs_write: false,
    capability_requirements: [],
    estimated_cases: 1,
  }));
  const scopeRecord = isRecord(context.scope) ? context.scope : {};
  const inScope = asStringArray(scopeRecord.in_scope);
  const outOfScopeRaw = Array.isArray(scopeRecord.out_of_scope) ? scopeRecord.out_of_scope : [];
  const outOfScope = outOfScopeRaw.map((entry) => {
    if (typeof entry === 'string') {
      return { item: entry, reason: '不在本次测试范围' };
    }
    if (isRecord(entry)) {
      return {
        item: typeof entry.item === 'string' ? entry.item : String(entry.item ?? ''),
        reason: typeof entry.reason === 'string' ? entry.reason : '不在本次测试范围',
      };
    }
    return { item: String(entry), reason: '不在本次测试范围' };
  });
  const phases =
    testPoints.length > 0
      ? [{ phase: 'readonly', test_point_ids: testPoints.map((point) => point.test_point_id) }]
      : [];
  const plan = {
    schema: 'aitest/test-plan@1',
    plan_id: `plan-${shortHash8(request.request_id)}`,
    task_id: typeof context.task_id === 'string' ? context.task_id : 'task-mock',
    system_model_id: systemModel && typeof systemModel.model_id === 'string' ? systemModel.model_id : 'model-mock',
    model_hash: `sha256:${sha256Hex(canonicalJson(systemModel ?? {}))}`,
    version: 1,
    created_at: now.toISOString(),
    objective: typeof context.task_goal === 'string' ? context.task_goal : '覆盖验收标准的只读测试计划',
    scope: { in_scope: inScope, out_of_scope: outOfScope },
    strategy: {
      risk_formula: 'likelihood(1..5) * impact(1..5)',
      scale: '1-5',
      high_risk_threshold: 12,
      autonomy_level: 'L1',
      phases,
    },
    coverage_targets: criteria.map((criterion, index) => ({
      target_id: `cov-${index + 1}`,
      dimension: 'acceptance_criterion',
      target_ref: criterion.id,
      target: 1.0,
      rationale: `覆盖验收标准 ${criterion.id}`,
    })),
    test_points: testPoints,
    data_plan: { datasets: [], accounts: [] },
    capability_plan: { required: [] },
    budgets: {
      brain_calls: 12,
      tokens: 200000,
      cost_usd: 5,
      seconds: 3600,
      pages: 50,
      writes: 0,
      cases: Math.max(1, testPoints.length),
      retries_per_step: 1,
    },
    gates: {
      require_human_confirmation: true,
      require_write_authorization: false,
      evidence_policy: {
        expected_source_coverage: 1.0,
        expected_coverage: 1.0,
        evidence_completeness: 0.95,
        allow_manual_evidence: false,
      },
    },
    unknowns: [],
    questions: [],
    sources: planSources,
  };
  return { test_plan: plan, questions: [], gaps: [] };
}

function planTestPoints(context: Record<string, unknown>): Map<string, MockPoint> {
  const map = new Map<string, MockPoint>();
  const plan = context.test_plan;
  if (!isRecord(plan) || !Array.isArray(plan.test_points)) {
    return map;
  }
  for (const item of plan.test_points) {
    if (isRecord(item) && typeof item.test_point_id === 'string') {
      map.set(item.test_point_id, item as unknown as MockPoint);
    }
  }
  return map;
}

function selectPoints(context: Record<string, unknown>): MockPoint[] {
  const planPoints = planTestPoints(context);
  const selectedRaw = context.selected_test_points;
  if (Array.isArray(selectedRaw)) {
    const points: MockPoint[] = [];
    const seen = new Set<string>();
    for (const item of selectedRaw) {
      let id: string | undefined;
      if (typeof item === 'string') {
        id = item;
      } else if (isRecord(item) && typeof item.test_point_id === 'string') {
        id = item.test_point_id;
      }
      if (!id || seen.has(id)) {
        continue;
      }
      seen.add(id);
      const planned = planPoints.get(id);
      points.push({
        test_point_id: id,
        title: planned?.title ?? (isRecord(item) && typeof item.title === 'string' ? item.title : undefined),
        needs_write: planned?.needs_write,
        acceptance_criterion_ids: planned?.acceptance_criterion_ids,
        capability_requirements: planned?.capability_requirements,
      });
    }
    return points;
  }
  return Array.from(planPoints.values());
}

function pickWriteCapability(context: Record<string, unknown>, point: MockPoint): string | undefined {
  const table = Array.isArray(context.capability_table) ? context.capability_table : [];
  const entries = table.filter(isRecord);
  const usable = entries.filter(
    (entry) =>
      entry.available === true && (entry.effect === 'write' || entry.effect === 'destructive'),
  );
  for (const name of point.capability_requirements ?? []) {
    if (typeof name === 'string' && usable.some((entry) => entry.capability === name)) {
      return name;
    }
  }
  const first = usable.find((entry) => typeof entry.capability === 'string');
  return typeof first?.capability === 'string' ? first.capability : undefined;
}

function pickReadCapability(context: Record<string, unknown>): Record<string, unknown> | undefined {
  const table = Array.isArray(context.capability_table) ? context.capability_table : [];
  return table
    .filter(isRecord)
    .find((entry) => entry.available === true && entry.effect === 'read');
}

function mockReadbackInput(entry: Record<string, unknown> | undefined): Record<string, unknown> {
  const inputs = entry && isRecord(entry.inputs) ? entry.inputs : {};
  const input: Record<string, unknown> = {};
  for (const [name, spec] of Object.entries(inputs)) {
    if (!isRecord(spec) || spec.required !== true || spec.default !== undefined) {
      continue;
    }
    input[name] =
      spec.type === 'number'
        ? 0
        : spec.type === 'boolean'
          ? true
          : spec.type === 'array'
            ? []
            : spec.type === 'object'
              ? {}
              : 'mock-${run.short}';
  }
  return input;
}

function buildMockWriteCase(
  request: BrainRequest,
  point: MockPoint,
  caseId: string,
  acRef: string,
  capability: string,
  now: Date,
  model: string,
): Record<string, unknown> {
  const readCapability = pickReadCapability(request.context);
  return {
    schema: 'aitest/case@1',
    id: caseId,
    title: `验证 ${point.title ?? point.test_point_id}`,
    read_only: false,
    write: true,
    phase: 2,
    plan_id: isRecord(request.context.test_plan) && typeof request.context.test_plan.plan_id === 'string'
      ? request.context.test_plan.plan_id
      : 'plan-mock',
    test_point_ids: [point.test_point_id],
    source: {
      kind: 'generated',
      generator: 'aitest-brain',
      prompt_version: request.prompt_version,
      model,
      generated_at: now.toISOString(),
    },
    capability_claims: [
      { capability, available_at_design_time: true, fallback: 'blocked' },
    ],
    expected_items: [
      {
        id: 'ei-1',
        description: `满足测试点 ${point.test_point_id} 的写后回读预期`,
        criterion: 'machine',
        source: { kind: 'requirement', ref: acRef },
        evidence_type: ['data'],
        step_ids: ['write-1'],
      },
    ],
    evidence_plan: {
      items: [
        {
          evidence_id: 'ev-1',
          type: 'data',
          step_id: 'write-1',
          expected_item_ids: ['ei-1'],
          purpose: '写后回读断言',
          required: true,
        },
      ],
      min_completeness: 0.95,
    },
    steps: [
      {
        id: 'write-1',
        action: 'seed_data',
        capability,
        handle: 'record',
        input: { name: 'mock-${run.short}' },
        covers: ['ei-1'],
        evidence: { types: ['data'], on: 'failure' },
      },
    ],
    cleanup: {
      steps: [
        { id: 'cleanup-1', action: 'cleanup_data', handle: 'record' },
        ...(typeof readCapability?.capability === 'string'
          ? [
              {
                id: 'cleanup-readback-1',
                action: 'seed_data',
                capability: readCapability.capability,
                input: mockReadbackInput(readCapability),
                expect: { status: 200 },
              },
            ]
          : []),
      ],
      always_run: true,
    },
    metadata: { created_at: now.toISOString(), tags: [], version: 1 },
  };
}

function buildDesignOutput(
  request: BrainRequest,
  now: Date,
  model: string,
): Record<string, unknown> {
  const context = request.context;
  const points = selectPoints(context);
  const plan = isRecord(context.test_plan) ? context.test_plan : undefined;
  const planId = plan && typeof plan.plan_id === 'string' ? plan.plan_id : 'plan-mock';
  const constraints = isRecord(context.constraints) ? context.constraints : {};
  const writeBatch = constraints.phase === 'write_sandbox' || constraints.read_only === false;
  const cases: Record<string, unknown>[] = [];
  const coverageMap: Array<{ test_point_id: string; case_ids: string[] }> = [];
  points.forEach((point, index) => {
    const caseId = `tc-mock-${index + 1}-${shortHash8(`${request.request_id}:${point.test_point_id}`)}`;
    const acRef = Array.isArray(point.acceptance_criterion_ids) && point.acceptance_criterion_ids.length > 0
      ? point.acceptance_criterion_ids[0]
      : 'AC-1';
    if (writeBatch) {
      const capability = pickWriteCapability(context, point);
      if (capability) {
        cases.push(buildMockWriteCase(request, point, caseId, acRef, capability, now, model));
        coverageMap.push({ test_point_id: point.test_point_id, case_ids: [caseId] });
        return;
      }
    }
    cases.push({
      schema: 'aitest/case@1',
      id: caseId,
      title: `验证 ${point.title ?? point.test_point_id}`,
      read_only: true,
      plan_id: planId,
      test_point_ids: [point.test_point_id],
      source: {
        kind: 'generated',
        generator: 'aitest-brain',
        prompt_version: request.prompt_version,
        model,
        generated_at: now.toISOString(),
      },
      expected_items: [
        {
          id: 'ei-1',
          description: `满足测试点 ${point.test_point_id} 的预期`,
          criterion: 'machine',
          source: { kind: 'requirement', ref: acRef },
          evidence_type: ['dom'],
          step_ids: ['check-1'],
        },
      ],
      evidence_plan: {
        items: [
          {
            evidence_id: 'ev-1',
            type: 'dom',
            step_id: 'check-1',
            expected_item_ids: ['ei-1'],
            purpose: '验证预期项',
            required: true,
          },
        ],
        min_completeness: 0.95,
      },
      steps: [
        {
          id: 'check-1',
          action: 'expect_visible',
          selector: 'body',
          covers: ['ei-1'],
          evidence: { types: ['dom'], on: 'failure' },
        },
      ],
      metadata: { created_at: now.toISOString(), tags: [], version: 1 },
    });
    coverageMap.push({ test_point_id: point.test_point_id, case_ids: [caseId] });
  });
  return { cases, coverage_map: coverageMap, questions: [], gaps: [] };
}

export function buildMockBrainResponse(
  request: BrainRequest,
  options: { now?: Date; model?: string | null } = {},
): BrainResponse {
  const now = options.now ?? new Date();
  const model = options.model ?? 'mock';
  let output: Record<string, unknown>;
  switch (request.task) {
    case 'understand':
      output = {
        system_model: emptySystemModel(request, model, now),
        gaps: [],
        questions: [],
        navigation_recipes: [],
      };
      break;
    case 'plan':
      output = buildPlanOutput(request, now);
      break;
    case 'design':
      output = buildDesignOutput(request, now, model);
      break;
    case 'triage':
      output = {
        attributions: [],
        summary: 'mock triage：无额外归因假设',
        questions: [],
        unknowns: [],
      };
      break;
  }
  const base: Omit<BrainResponse, 'usage'> = {
    schema: 'aitest/brain-response@1',
    request_id: request.request_id,
    task: request.task,
    status: 'ok',
    output,
    warnings: [],
    echo: {
      schema_id: request.output.schema_id,
      context_hash: request.metadata.context_hash,
    },
  };
  const usage = buildUsage(request, base, model, request.prompt_version, 0);
  return { ...base, usage };
}

export class MockBrainAdapter implements BrainAdapter {
  readonly backend = 'mock' as const;
  private readonly info: BrainBackendInfo;
  private readonly engine;

  constructor(options: MockBrainAdapterOptions = {}) {
    const promptVersion = options.promptVersion ?? 'brain.v1';
    const model = options.model === undefined ? 'mock' : options.model;
    this.info = {
      backend: 'mock',
      model,
      agent_id: null,
      prompt_version: promptVersion,
      contract_version: 'contract-v1',
    };
    const handler: MockBrainHandler =
      options.handler ??
      ((request) => {
        const now = new Date();
        return {
          response: buildMockBrainResponse(request, { now, model: model ?? 'mock' }),
        };
      });
    const transport: BrainTransport = async (request, context) => {
      const result = await handler(request, context.attempt);
      if (result.delay_ms !== undefined && result.delay_ms > 0) {
        await new Promise<void>((resolve) => setTimeout(resolve, result.delay_ms));
      }
      if (result.error) {
        throw new BrainTransportError(
          result.error.code,
          result.error.message ?? `mock 注入错误：${result.error.code}`,
          {
            reasonCode: result.error.reason_code,
            retryable: result.error.retryable ?? false,
            retryAfterMs: result.error.retry_after_ms,
            httpStatus: result.error.http_status,
          },
        );
      }
      if (result.response !== undefined) {
        let responseBody = result.response;
        if (result.usage && isRecord(responseBody)) {
          responseBody = {
            ...responseBody,
            usage: { ...(isRecord(responseBody.usage) ? responseBody.usage : {}), ...result.usage },
          };
        }
        return { rawText: JSON.stringify(responseBody), usage: result.usage as BrainUsage | undefined };
      }
      if (result.raw_text !== undefined) {
        return { rawText: result.raw_text, usage: result.usage as BrainUsage | undefined };
      }
      throw new BrainTransportError('BRAIN_UNAVAILABLE', 'mock handler 未返回响应', {
        reasonCode: 'backend_unreachable',
        retryable: false,
      });
    };
    this.engine = createEngine({
      ...options,
      backend: 'mock',
      info: this.info,
      transport,
      promptVersion,
      model,
      agentId: null,
    });
  }

  describe(): BrainBackendInfo {
    return { ...this.info };
  }

  invoke(request: BrainRequest, options?: BrainInvokeOptions): Promise<BrainResponse> {
    return this.engine.invoke(request, options);
  }

  invokeSingleAttempt(request: BrainRequest, options?: BrainInvokeOptions): Promise<BrainResponse> {
    return this.engine.invokeOnce(request, options);
  }
}

export type { BrainTransportResult };
