import fs from 'node:fs';
import path from 'node:path';

import YAML from 'yaml';

import { taskPaths } from '../../../src/orchestrator/taskStore.js';
import type { EvaluationFixture } from '../../../src/eval/types.js';

export const EVAL_NOW = new Date('2026-12-25T06:00:00.000Z');
export const EVAL_NOW_ISO = EVAL_NOW.toISOString();

export interface VerdictSpec {
  case_id: string;
  status: 'pass' | 'fail' | 'blocked' | 'unverified';
  attribution_category?: string;
  expected_items?: Array<{ id: string; status: 'verified' | 'failed' | 'unverified' }>;
  evidence_required?: number;
  evidence_present?: number;
  run_id?: string;
}

export interface CaseDefSpec {
  id: string;
  test_point_ids?: string[];
  write?: boolean;
  phase?: 1 | 2;
  read_only?: boolean;
  migration?: unknown;
  expected_items?: Array<{
    id: string;
    source?: unknown;
    acceptance_criterion_ids?: string[];
  }>;
  steps?: Array<Record<string, unknown>>;
}

export interface PlanSpec {
  scope?: {
    in_scope?: string[];
    out_of_scope?: Array<{ item: string; reason: string } | string>;
  };
  test_points: Array<{
    test_point_id: string;
    acceptance_criterion_ids?: string[];
    needs_write?: boolean;
    out_of_scope_reason?: string;
  }>;
}

export interface TaskOutputSpec {
  state?: string;
  pending_approvals?: string[];
  verdicts?: VerdictSpec[];
  plan?: PlanSpec;
  cases?: CaseDefSpec[];
  runs?: string[];
  ledger?: unknown;
  writeClosure?: unknown;
  budgets?: Record<string, unknown>;
  knowledge?: { hits?: unknown[]; stale?: unknown[]; updated?: unknown[] };
  artifacts?: Record<string, unknown>;
  created_at?: string;
  updated_at?: string;
  extraVerdictFiles?: Array<{ name: string; content: string }>;
}

export function writeTaskOutputs(projectDir: string, taskId: string, spec: TaskOutputSpec = {}): void {
  const paths = taskPaths(projectDir, taskId);
  fs.mkdirSync(paths.dir, { recursive: true });
  fs.mkdirSync(paths.verdicts, { recursive: true });
  fs.mkdirSync(paths.casesDraft, { recursive: true });
  fs.mkdirSync(paths.runs, { recursive: true });
  const taskDoc = {
    schema: 'aitest/task@1',
    task_id: taskId,
    state: spec.state ?? 'COMPLETED',
    ...(spec.pending_approvals !== undefined
      ? { pending_approvals: [...spec.pending_approvals] }
      : {}),
    created_at: spec.created_at ?? EVAL_NOW_ISO,
    updated_at: spec.updated_at ?? EVAL_NOW_ISO,
    budgets: spec.budgets ?? {
      brain_calls: { used: 1, max: 12 },
      tokens: { used: 100, max: 200000 },
      cost_usd: { used: 0.01, max: 5 },
      seconds: { used: 2, max: 3600 },
    },
    knowledge: {
      hits: spec.knowledge?.hits ?? [],
      stale: spec.knowledge?.stale ?? [],
      updated: spec.knowledge?.updated ?? [],
    },
    artifacts: spec.artifacts ?? {},
  };
  fs.writeFileSync(paths.taskJson, JSON.stringify(taskDoc, null, 2), 'utf8');

  for (const verdict of spec.verdicts ?? []) {
    const expectedItems =
      verdict.expected_items ??
      [
        {
          id: 'ei-1',
          status:
            verdict.status === 'pass'
              ? ('verified' as const)
              : verdict.status === 'fail'
                ? ('failed' as const)
                : ('unverified' as const),
        },
      ];
    const required = verdict.evidence_required ?? 1;
    const present = verdict.evidence_present ?? (verdict.status === 'pass' ? required : 0);
    const doc = {
      schema: 'aitest/verdict@1',
      verdict_id: `vrd-${verdict.case_id}`,
      task_id: taskId,
      case_id: verdict.case_id,
      run_id: verdict.run_id ?? `run-${verdict.case_id}`,
      decided_at: EVAL_NOW_ISO,
      decided_by: 'deterministic_judge',
      status: verdict.status,
      reason_code:
        verdict.status === 'pass' ? 'all_expected_items_verified' : 'assertion_failed',
      expected_items: expectedItems.map((item) => ({
        expected_item_id: item.id,
        status: item.status,
        criterion: 'machine',
        step_ids: ['s1'],
        assertions: [],
        evidence_refs: [],
      })),
      evidence_gate: {
        formula_version: 'evidence_gate@1',
        required,
        present,
        completeness: required === 0 ? 1 : present / required,
        passed: required === 0 || present >= required,
        gaps: [],
      },
      summary: {
        total: expectedItems.length,
        verified: expectedItems.filter((item) => item.status === 'verified').length,
        failed: expectedItems.filter((item) => item.status === 'failed').length,
        unverified: expectedItems.filter((item) => item.status === 'unverified').length,
      },
      attribution: verdict.attribution_category
        ? {
            attribution_id: `att-${verdict.case_id}`,
            case_id: verdict.case_id,
            category: verdict.attribution_category,
            hypothesis: 'h',
            evidence_refs: [],
            confidence: 'medium',
            suggested_next_action: 'review',
          }
        : null,
      triage_source: verdict.attribution_category ? 'heuristic' : 'none',
    };
    fs.writeFileSync(
      path.join(paths.verdicts, `${verdict.case_id}.json`),
      JSON.stringify(doc, null, 2),
      'utf8',
    );
  }
  for (const extra of spec.extraVerdictFiles ?? []) {
    fs.writeFileSync(path.join(paths.verdicts, extra.name), extra.content, 'utf8');
  }

  if (spec.plan !== undefined) {
    fs.writeFileSync(
      paths.testPlan,
      YAML.stringify({
        schema: 'aitest/test-plan@1',
        plan_id: 'plan-1',
        task_id: taskId,
        ...(spec.plan.scope !== undefined ? { scope: spec.plan.scope } : {}),
        test_points: spec.plan.test_points,
      }),
      'utf8',
    );
  }
  for (const caseDef of spec.cases ?? []) {
    fs.writeFileSync(
      path.join(paths.casesDraft, `${caseDef.id}.yaml`),
      YAML.stringify({
        schema: 'aitest/case@1',
        id: caseDef.id,
        title: `用例 ${caseDef.id}`,
        read_only: caseDef.read_only ?? caseDef.write !== true,
        ...(caseDef.write === true ? { write: true } : {}),
        ...(caseDef.phase !== undefined ? { phase: caseDef.phase } : {}),
        ...(caseDef.migration !== undefined ? { migration: caseDef.migration } : {}),
        plan_id: 'plan-1',
        test_point_ids: caseDef.test_point_ids ?? ['tp-1'],
        source: { kind: 'generated' },
        expected_items: (
          caseDef.expected_items ?? [{ id: 'ei-1' }]
        ).map((item) => ({
          id: item.id,
          description: `预期 ${item.id}`,
          criterion: 'machine',
          source: item.source === undefined ? { kind: 'requirement', ref: 'AC-1' } : item.source,
          evidence_type: ['dom'],
          step_ids: ['s1'],
          ...(item.acceptance_criterion_ids !== undefined
            ? { acceptance_criterion_ids: item.acceptance_criterion_ids }
            : {}),
        })),
        evidence_plan: { items: [] },
        steps: caseDef.steps ?? [],
      }),
      'utf8',
    );
  }
  (spec.runs ?? []).forEach((status, index) => {
    const runDir = path.join(paths.runs, `run-${index + 1}`);
    fs.mkdirSync(runDir, { recursive: true });
    fs.writeFileSync(
      path.join(runDir, 'result.json'),
      JSON.stringify({ run_id: `run-${index + 1}`, status }),
      'utf8',
    );
  });
  if (spec.ledger !== undefined) {
    fs.writeFileSync(paths.cleanupLedger, JSON.stringify(spec.ledger, null, 2), 'utf8');
  }
  if (spec.writeClosure !== undefined) {
    fs.writeFileSync(
      path.join(paths.dir, 'write-closure.json'),
      JSON.stringify(spec.writeClosure, null, 2),
      'utf8',
    );
  }
}

export function makeEvalFixture(overrides: Partial<EvaluationFixture> = {}): EvaluationFixture {
  return {
    schema: 'aitest/evaluation-fixture@1',
    fixture_id: 'fp-clean',
    function_point_ids: ['FP-1'],
    variant: 'clean',
    target: { base_url: 'http://127.0.0.1:4173' },
    input_materials: [],
    task_goal: '验证只读闭环',
    acceptance_criteria: [{ id: 'AC-1', text: '页面可见' }],
    ground_truth: { expected_verdict: 'pass', defects: [], manual_review_required: false },
    ...overrides,
  };
}

export interface SuiteSpec {
  suiteId?: string;
  meta?: unknown;
  fixtures?: Array<{ name?: string; fixture: EvaluationFixture }>;
  humanReview?: unknown;
}

export function writeSuite(rootDir: string, spec: SuiteSpec = {}): string {
  const suiteDir = path.join(rootDir, 'suite');
  fs.mkdirSync(path.join(suiteDir, 'fixtures'), { recursive: true });
  if (spec.meta !== undefined) {
    fs.writeFileSync(path.join(suiteDir, 'suite.json'), JSON.stringify(spec.meta), 'utf8');
  }
  if (spec.humanReview !== undefined) {
    fs.writeFileSync(
      path.join(suiteDir, 'human-review.json'),
      JSON.stringify(spec.humanReview),
      'utf8',
    );
  }
  const fixtures = spec.fixtures ?? [{ fixture: makeEvalFixture() }];
  fixtures.forEach((item, index) => {
    const name = item.name ?? `${item.fixture.fixture_id}-${index}.yaml`;
    fs.writeFileSync(path.join(suiteDir, 'fixtures', name), YAML.stringify(item.fixture), 'utf8');
  });
  return suiteDir;
}
