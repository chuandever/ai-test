import fs from 'node:fs';
import path from 'node:path';

import YAML from 'yaml';

import type {
  InputBundle,
  SystemModel,
  TestCaseV1,
  TestPlan,
} from '../../../src/contracts/types.js';
import { FakeCaseDriver } from '../../helpers.js';
import type { OrchestratorStageHandlers } from '../../../src/orchestrator/stages.js';
import { V1Error } from '../../../src/contracts/errors.js';
import type { BrainAdapter } from '../../../src/contracts/types.js';

export const NOW = new Date('2026-12-25T05:00:00.000Z');

export const ITEMS_VERIFY_CAPABILITY = `id: items.verify
title: 清理后回读
effect: read
operation: data.query
scope: data
inputs: {}
request:
  method: GET
  path: /api/items/1
readback:
  status: 404
`;

export function bundle(overrides: Partial<InputBundle> = {}, taskOverrides: Record<string, unknown> = {}): InputBundle {
  const baseTask: InputBundle['task'] = {
    goal: '验证只读闭环',
    scope: { in_scope: ['只读'], out_of_scope: [] },
    acceptance_criteria: [{ id: 'AC-1', text: '页面可见' }],
    autonomy_level: 'L1',
    delivery: { formats: ['json', 'markdown'], language: 'zh-CN', include_evidence: true },
    execution_mode: 'readonly',
  };
  const base: InputBundle = {
    schema: 'aitest/input-bundle@1',
    bundle_id: 'bundle-1a2b3c4d',
    created_at: NOW.toISOString(),
    project: { name: 'demo', language: 'zh-CN' },
    task: baseTask,
    target: {
      environments: [
        {
          id: 'local',
          base_url: 'http://127.0.0.1:4173',
          allowed_hosts: ['127.0.0.1'],
          auth: { enabled: false },
        },
      ],
    },
    materials: [],
    execution: { write_policy: { status: 'denied' }, capabilities_available: [] },
    gaps: [],
    assumptions: [],
    provenance: { built_by: 'aitest', tool_version: '1.0.0', source_hashes: [] },
  };
  return {
    ...base,
    ...overrides,
    task: {
      ...baseTask,
      ...(overrides.task ?? {}),
      ...taskOverrides,
    } as InputBundle['task'],
  };
}

export function writeBundleFile(dir: string, value: InputBundle, name = 'bundle.yaml'): string {
  const file = path.join(dir, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, YAML.stringify(value), 'utf8');
  return file;
}

export function model(): SystemModel {
  const parsed = JSON.parse(
    fs.readFileSync(path.join(process.cwd(), 'examples', 'system-model.example.json'), 'utf8'),
  ) as SystemModel;
  const login = parsed.pages.find((page) => page.page_id === 'pg-login-a1b2c3d4');
  if (login) {
    login.nav_node_ids = ['nav-login'];
  }
  const articles = parsed.pages.find((page) => page.page_id === 'pg-articles-a1b2c3d4');
  if (articles) {
    articles.rule_ids = [...articles.rule_ids, 'rule-login-required'];
  }
  parsed.coverage = { material_ids_used: [], material_ids_unmodeled: [] };
  return parsed;
}

export function plan(overrides: Partial<TestPlan> = {}): TestPlan {
  return {
    schema: 'aitest/test-plan@1',
    plan_id: 'plan-1',
    task_id: 'task-1',
    system_model_id: 'model-1',
    model_hash: 'sha256:3c2b1a0f9e8d7c6b5a4f3e2d1c0b9a8f7e6d5c4b3a2f1e0d9c8b7a6f5e4d3c2b',
    version: 1,
    created_at: NOW.toISOString(),
    objective: '覆盖验收标准',
    scope: { in_scope: ['只读'], out_of_scope: [] },
    strategy: {
      risk_formula: 'likelihood(1..5) * impact(1..5)',
      scale: '1-5',
      high_risk_threshold: 12,
      autonomy_level: 'L1',
      phases: [{ phase: 'readonly', test_point_ids: ['tp-1'] }],
    },
    coverage_targets: [
      {
        target_id: 'cov-1',
        dimension: 'acceptance_criterion',
        target_ref: 'AC-1',
        target: 1.0,
        rationale: '覆盖验收标准',
      },
    ],
    test_points: [
      {
        test_point_id: 'tp-1',
        title: '页面可见',
        description: '首页关键元素可见',
        kind: 'functional',
        method: 'equivalence_class',
        priority: 'P0',
        risk_score: 5,
        acceptance_criterion_ids: ['AC-1'],
        oracle: { expected_summary: '元素可见', evidence_types: ['dom'], source_refs: ['src-1'] },
        preconditions: [],
        needs_write: false,
        capability_requirements: [],
        estimated_cases: 1,
      },
    ],
    data_plan: { datasets: [], accounts: [] },
    capability_plan: { required: [] },
    budgets: {
      brain_calls: 2,
      tokens: 1000,
      cost_usd: 1,
      seconds: 120,
      pages: 5,
      writes: 0,
      cases: 5,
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
    sources: [{ ref_id: 'src-1', kind: 'requirement', locator: 'req:REQ-1', trust: 'untrusted' }],
    ...overrides,
  };
}

export function writePlan(overrides: Partial<TestPlan> = {}): TestPlan {
  const base = plan();
  base.strategy = {
    ...base.strategy,
    phases: [{ phase: 'write_sandbox', test_point_ids: ['tp-1'] }],
  };
  base.test_points = [
    {
      ...base.test_points[0]!,
      needs_write: true,
      capability_requirements: ['items.create'],
    },
  ];
  return { ...base, ...overrides };
}

export function caseDef(id = 'tc-1', overrides: Partial<TestCaseV1> = {}): TestCaseV1 {
  return {
    schema: 'aitest/case@1',
    id,
    title: `用例 ${id}`,
    read_only: true,
    plan_id: 'plan-1',
    test_point_ids: ['tp-1'],
    risk_refs: [],
    source: {
      kind: 'generated',
      generator: 'aitest-brain',
      prompt_version: 'brain.v1',
      model: 'mock',
      generated_at: NOW.toISOString(),
    },
    expected_items: [
      {
        id: 'ei-1',
        description: '关键元素可见',
        criterion: 'machine',
        source: { kind: 'requirement', ref: 'AC-1' },
        evidence_type: ['dom'],
        step_ids: ['s1'],
        acceptance_criterion_ids: ['AC-1'],
      },
    ],
    evidence_plan: {
      items: [
        {
          evidence_id: 'ev-1',
          type: 'dom',
          step_id: 's1',
          expected_item_ids: ['ei-1'],
          purpose: '证明元素可见',
          required: true,
        },
      ],
      min_completeness: 0.95,
    },
    steps: [
      {
        id: 's1',
        action: 'expect_visible',
        selector: '#ok',
        covers: ['ei-1'],
        timeout_ms: 0,
        evidence: { types: ['dom'], on: 'always' },
      },
    ],
    metadata: { created_at: NOW.toISOString(), tags: ['smoke'], version: 1 },
    ...overrides,
  };
}

export function writeCaseDef(id = 'tc-write', capabilities = ['items.create']): TestCaseV1 {
  const capability = capabilities[0] ?? 'items.create';
  return caseDef(id, {
    read_only: false,
    write: true,
    phase: 2,
    test_point_ids: ['tp-1'],
    capability_claims: capabilities.map((name) => ({
      capability: name,
      available_at_design_time: true,
      fallback: 'blocked' as const,
    })),
    expected_items: [
      {
        id: 'ei-1',
        description: '写入后回读与输入一致',
        criterion: 'machine',
        source: { kind: 'requirement', ref: 'AC-1' },
        evidence_type: ['data'],
        step_ids: ['s1'],
        acceptance_criterion_ids: ['AC-1'],
      },
    ],
    evidence_plan: {
      items: [
        {
          evidence_id: 'ev-1',
          type: 'data',
          step_id: 's1',
          expected_item_ids: ['ei-1'],
          purpose: '写后回读断言',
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
          id: 'q-verify',
          action: 'seed_data',
          capability: 'items.verify',
          input: {},
          expect: { status: 404 },
        },
      ],
      always_run: true,
    },
  });
}

export function passingDriver(): FakeCaseDriver {
  return new FakeCaseDriver({
    queries: { '#ok': { visible: true, text: 'ok', count: 1 } },
  });
}

export function failingDriver(): FakeCaseDriver {
  return new FakeCaseDriver({
    queries: { '#ok': { visible: false, text: '', count: 0 } },
  });
}

export function quickAdapter(): BrainAdapter {
  return {
    backend: 'mock',
    describe: () => ({
      backend: 'mock',
      model: null,
      agent_id: null,
      prompt_version: 'brain.v1',
      contract_version: 'contract-v1',
    }),
    invoke: async () => {
      throw new V1Error('BRAIN_UNAVAILABLE', 'stub adapter', { reasonCode: 'backend_unreachable' });
    },
  };
}

export function stageHandlers(
  options: {
    model?: SystemModel;
    plan?: TestPlan;
    cases?: TestCaseV1[];
    designCalls?: number[];
    deliverFiles?: string[];
    deliverValid?: boolean;
    understandError?: unknown;
    planError?: unknown;
    designError?: unknown;
    deliverError?: unknown;
    skipPieces?: string[];
    planOverride?: (call: number) => TestPlan;
    designOverride?: (attempt: number) => TestCaseV1[];
  } = {},
): OrchestratorStageHandlers {
  const targetPlan = options.plan ?? plan();
  const targetCases = options.cases ?? [caseDef()];
  return {
    understand: async () => {
      if (options.understandError) {
        throw options.understandError;
      }
      return { model: options.model ?? model(), questions: [], gaps: [], warnings: [] };
    },
    plan: async () => {
      if (options.planError) {
        throw options.planError;
      }
      const call = 1;
      return { plan: options.planOverride ? options.planOverride(call) : targetPlan };
    },
    design: async (context) => {
      if (options.designError) {
        throw options.designError;
      }
      options.designCalls?.push(context.attempt);
      return {
        cases: options.designOverride ? options.designOverride(context.attempt) : targetCases,
      };
    },
    deliver: async (context) => {
      if (options.deliverError) {
        throw options.deliverError;
      }
      const relative = '05-delivery-report/delivery-report.json';
      const reportFile = path.join(context.deliveryDir, relative);
      const markdownFile = path.join(context.deliveryDir, '05-delivery-report', 'delivery-report.md');
      if (!(options.skipPieces ?? []).includes('05-delivery-report')) {
        fs.mkdirSync(path.dirname(reportFile), { recursive: true });
        fs.writeFileSync(reportFile, JSON.stringify({ task_id: context.taskId, verdicts: context.verdicts.length }), 'utf8');
        fs.writeFileSync(markdownFile, `# 报告 ${context.taskId}\n`, 'utf8');
      }
      const metricsFile = path.join(context.deliveryDir, 'metrics.json');
      fs.writeFileSync(metricsFile, JSON.stringify({ verdicts: context.verdicts.length }), 'utf8');
      const evidenceFile = path.join(context.deliveryDir, '04-evidence-pack', 'manifest.json');
      if (!(options.skipPieces ?? []).includes('04-evidence-pack')) {
        fs.mkdirSync(path.dirname(evidenceFile), { recursive: true });
        fs.writeFileSync(evidenceFile, '{}', 'utf8');
      }
      const pieces = [
        ['01-test-plan', 'test-plan.yaml', 'schema: aitest/test-plan@1\n'],
        ['02-cases', 'cases.yaml', 'cases: []\n'],
        ['03-run-results', 'results.json', '[]\n'],
      ] as const;
      for (const [dir, name, content] of pieces) {
        if ((options.skipPieces ?? []).includes(dir)) {
          continue;
        }
        const file = path.join(context.deliveryDir, dir, name);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, content, 'utf8');
      }
      return {
        delivery_dir: context.deliveryDir,
        files: options.deliverFiles ?? [
          path.join(context.deliveryDir, relative),
          markdownFile,
          metricsFile,
          evidenceFile,
        ],
        valid: options.deliverValid ?? true,
        errors: [],
      };
    },
  };
}
