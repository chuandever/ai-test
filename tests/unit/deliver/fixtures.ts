import fs from 'node:fs';
import path from 'node:path';

import type { Verdict } from '../../../src/contracts/types.js';
import type { DeliveryCaseInput } from '../../../src/deliver/types.js';
import type { RunResult } from '../../../src/types.js';
import { makeAssertion, makeRunResult, makeStepResult } from '../../helpers-v1.js';

export function makeTestPoint(
  id: string,
  title = `测试点 ${id}`,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    test_point_id: id,
    title,
    description: `${title} 的描述`,
    kind: 'functional',
    method: 'equivalence_class',
    priority: 'P0',
    risk_score: 12,
    acceptance_criterion_ids: ['AC-1'],
    oracle: {
      expected_summary: '预期结果',
      evidence_types: ['dom'],
      source_refs: ['src-1'],
    },
    preconditions: [],
    needs_write: false,
    capability_requirements: [],
    ...overrides,
  };
}

export function makePlan(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schema: 'aitest/test-plan@1',
    plan_id: 'plan-1',
    task_id: 'task-1',
    system_model_id: 'model-1',
    model_hash: 'sha256:abc',
    version: 1,
    created_at: '2026-12-25T08:00:00.000Z',
    objective: '覆盖登录闭环',
    scope: { in_scope: ['登录'], out_of_scope: [] },
    strategy: {
      risk_formula: 'likelihood(1..5)*impact(1..5)',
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
    test_points: [makeTestPoint('tp-1', '登录')],
    data_plan: { datasets: [], accounts: [] },
    capability_plan: { required: [] },
    budgets: { brain_calls: 12, tokens: 200000, seconds: 3600, pages: 50, writes: 0, cases: 20 },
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
    sources: [{ ref_id: 'src-1', kind: 'requirement', locator: 'req:REQ-1' }],
    ...overrides,
  };
}

export interface VerdictOptions {
  taskId?: string;
  caseId: string;
  runId?: string;
  status: Verdict['status'];
  reasonCode?: Verdict['reason_code'];
  attribution?: Verdict['attribution'];
  warnings?: string[];
  verdictId?: string;
  completeness?: number;
}

export function makeVerdict(options: VerdictOptions): Verdict {
  const { caseId, status } = options;
  const runId = options.runId ?? 'run-1';
  const reasonCode: Verdict['reason_code'] =
    options.reasonCode ??
    (status === 'pass'
      ? 'all_expected_items_verified'
      : status === 'fail'
        ? 'assertion_failed'
        : status === 'blocked'
          ? 'blocked_environment'
          : 'evidence_insufficient');
  const itemStatus = status === 'pass' ? 'verified' : status === 'fail' ? 'failed' : 'unverified';
  const completeness = options.completeness ?? (status === 'pass' ? 1 : 0.5);
  return {
    schema: 'aitest/verdict@1',
    verdict_id: options.verdictId ?? `vrd-${caseId}`,
    task_id: options.taskId ?? 'task-1',
    case_id: caseId,
    run_id: runId,
    decided_at: '2026-12-25T08:30:00.000Z',
    decided_by: 'deterministic_judge',
    status,
    reason_code: reasonCode,
    expected_items: [
      {
        expected_item_id: 'ei-1',
        status: itemStatus,
        criterion: 'machine',
        step_ids: ['check'],
        assertions: [
          { kind: 'visible', expected: 'true', actual: status === 'pass' ? 'true' : 'false', passed: status === 'pass' },
        ],
        evidence_refs: [`runs/${runId}/result.json`],
        ...(status === 'pass' ? {} : { reason: '断言未通过' }),
      },
    ],
    evidence_gate: {
      formula_version: 'evidence_gate@1',
      required: 1,
      present: status === 'pass' ? 1 : 0,
      completeness,
      passed: status === 'pass',
      gaps: status === 'pass' ? [] : ['missing:ev-1:dom'],
    },
    summary: {
      total: 1,
      verified: status === 'pass' ? 1 : 0,
      failed: status === 'fail' ? 1 : 0,
      unverified: status === 'unverified' ? 1 : 0,
    },
    attribution: options.attribution ?? null,
    triage_source: options.attribution ? 'brain' : 'none',
    ...(options.warnings ? { warnings: options.warnings } : {}),
  };
}

export function attribution(
  overrides: Partial<NonNullable<Verdict['attribution']>> = {},
): NonNullable<Verdict['attribution']> {
  return {
    attribution_id: 'att-1',
    case_id: 'tc-fail',
    category: 'product_defect',
    hypothesis: '提交按钮无响应',
    evidence_refs: ['runs/run-2/result.json'],
    confidence: 'medium',
    suggested_next_action: '修复提交逻辑',
    ...overrides,
  };
}

export function makeRun(overrides: Partial<RunResult> = {}): RunResult {
  return makeRunResult({
    status: 'passed',
    started_at: '2026-12-25T08:00:00.000Z',
    finished_at: '2026-12-25T08:00:30.000Z',
    steps: [
      makeStepResult({ id: 'check', action: 'expect_visible', status: 'passed' }),
    ],
    ...overrides,
  });
}

export function makeFailedRun(overrides: Partial<RunResult> = {}): RunResult {
  return makeRunResult({
    status: 'failed',
    run_id: 'run-2',
    started_at: '2026-12-25T08:01:00.000Z',
    finished_at: '2026-12-25T08:01:45.000Z',
    evidence_dir: 'runs/run-2/evidence',
    network_file: 'runs/run-2/network.jsonl',
    steps: [
      makeStepResult({
        id: 'check',
        action: 'expect_visible',
        status: 'failed',
        assertions: [makeAssertion({ kind: 'visible', passed: false, actual: 'false' })],
        evidence: [
          {
            kind: 'screenshot',
            path: 'runs/run-2/screenshots/fail.png',
            captured_at: '2026-12-25T08:01:20.000Z',
          },
        ],
      }),
    ],
    ...overrides,
  });
}

export function makeCase(
  caseId: string,
  overrides: Partial<DeliveryCaseInput> = {},
): DeliveryCaseInput {
  return {
    case_id: caseId,
    title: `用例 ${caseId}`,
    confirmed: true,
    test_point_ids: ['tp-1'],
    expected_items: [
      {
        id: 'ei-1',
        description: '元素可见',
        criterion: 'machine',
        source: { kind: 'requirement', ref: 'AC-1', locator: 'req:REQ-1' },
        evidence_type: ['dom'],
      },
    ],
    raw: {
      id: caseId,
      title: `用例 ${caseId}`,
      steps: [
        { id: 'open', action: 'goto', path: '/login' },
        { id: 'fill', action: 'fill', selector: '#username', value_ref: 'env:USER' },
        { id: 'check', action: 'expect_visible', selector: '#home' },
      ],
    },
    ...overrides,
  };
}

export function createRunDir(
  root: string,
  name: string,
  input: { runId?: string; caseId?: string; status?: string; files?: Record<string, string> } = {},
): string {
  const dir = path.join(root, name);
  fs.mkdirSync(dir, { recursive: true });
  const runId = input.runId ?? name;
  fs.writeFileSync(
    path.join(dir, 'result.json'),
    JSON.stringify({
      run_id: runId,
      kind: 'case',
      status: input.status ?? 'passed',
      case: { id: input.caseId ?? 'tc-1', title: '用例' },
      summary: { total: 1, passed: 1, failed: 0, blocked: 0 },
    }),
  );
  fs.writeFileSync(path.join(dir, 'audit.jsonl'), `${JSON.stringify({ at: '2026-12-25T08:00:00.000Z', kind: 'run' })}\n`);
  for (const [relative, content] of Object.entries(input.files ?? {})) {
    const file = path.join(dir, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  }
  return dir;
}
