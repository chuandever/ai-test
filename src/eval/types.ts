import type { Verdict } from '../contracts/types.js';
import type {
  OrchestratorDeps,
  TaskConfirmOptions,
  TaskConfirmOutcome,
  TaskResumeOptions,
  TaskRunOutcome,
  TaskStartOptions,
} from '../orchestrator/engine.js';
import type { LoadedProject, ToolBuildInfo } from '../types.js';

/** 评估门禁阈值（按评估指标口径固定，不可由夹具覆盖）。 */
export const EVAL_THRESHOLDS = {
  false_pass_count: 0,
  false_pass_rate: 0,
  acceptance_criteria_coverage: 0.9,
  test_point_coverage: 0.9,
  expected_source_coverage: 1,
  evidence_completeness: 0.95,
  human_agreement_rate: 0.95,
  flaky_rate: 0.05,
  write_success_rate: 1,
  residue_count: 0,
} as const;

export type EvalVariant = 'clean' | 'seeded' | 'mixed';
export type FixtureVariant = 'clean' | 'seeded';
export type ExpectedVerdict = 'pass' | 'fail' | 'blocked';
export type RunStatus = 'passed' | 'failed' | 'blocked';

export interface EvaluationDefectTruth {
  id: string;
  category: string;
  expected_detection: 'fail' | 'blocked';
  attribution_category: string;
}

export interface EvaluationFixture {
  schema: 'aitest/evaluation-fixture@1';
  fixture_id: string;
  function_point_ids: string[];
  variant: FixtureVariant;
  target: {
    base_url: string;
    reset_ref?: string;
    allowed_hosts?: string[];
    commit?: string;
    auth?: Record<string, unknown>;
    [key: string]: unknown;
  };
  input_materials: unknown[];
  task_goal: string;
  acceptance_criteria: Array<{ id: string; text: string }>;
  ground_truth: {
    expected_verdict: ExpectedVerdict;
    defects: EvaluationDefectTruth[];
    manual_review_required: boolean;
  };
  human_review?: { verdict?: string };
  autonomy_level?: 'L1' | 'L2' | 'L3';
  execution_mode?: 'readonly' | 'readonly_then_write' | 'full';
  execution?: Record<string, unknown>;
  write_approval?: { approved_by: string; approval_ref?: string };
  [key: string]: unknown;
}

export interface LoadedEvaluationFixture {
  fixture: EvaluationFixture;
  file: string;
  dir: string;
}

export interface HumanReviewEntry {
  verdict?: string;
  notes?: string;
}

export interface HumanReviewRecords {
  reviewer?: string;
  method?: string;
  cases: Record<string, HumanReviewEntry>;
}

export interface LoadedEvaluationSuite {
  suiteDir: string;
  suiteId: string;
  meta: Record<string, unknown>;
  fixtures: LoadedEvaluationFixture[];
  humanReview: HumanReviewRecords;
}

export interface EvaluationCaseCost {
  brain_calls: number;
  tokens: number;
  cost_usd: number;
  seconds: number;
}

export interface EvaluationReportCase {
  fixture_id: string;
  function_point_ids: string[];
  variant: FixtureVariant;
  repeat: number;
  task_id: string;
  expected: ExpectedVerdict;
  verdict_status: Verdict['status'];
  run_status: RunStatus;
  attribution_category?: string;
  matched: boolean;
  evidence_refs: string[];
  cost: EvaluationCaseCost;
}

export interface EvaluationGate {
  metric: string;
  operator: '>=' | '<=' | '==';
  threshold: number;
  actual: number;
  passed: boolean;
}

export interface EvaluationMetrics {
  false_pass_count: number;
  false_pass_rate: number;
  acceptance_criteria_coverage: number;
  test_point_coverage: number;
  expected_source_coverage: number;
  evidence_completeness: number;
  human_agreement_rate: number;
  flaky_rate: number;
  write_success_rate: number;
  residue_count: number;
  knowledge_hit_rate: number;
  stale_detection_rate: number;
  total_brain_calls: number;
  total_tokens: number;
  estimated_cost_usd: number;
  average_task_seconds: number;
  false_pass_expected_count: number;
  human_review_samples: number;
  write_closures_total: number;
  write_closures_succeeded: number;
  repeated_fixture_count: number;
  flaky_fixture_count: number;
}

/** 单次夹具运行（一行报告）对应的指标分子/分母明细。 */
export interface EvaluationRowDetail {
  row: EvaluationReportCase;
  expectsDefect: boolean;
  falsePass: boolean;
  acceptanceCriteriaTotal: number;
  acceptanceCriteriaCovered: number;
  testPointsTotal: number;
  testPointsCovered: number;
  expectedItemsTotal: number;
  expectedItemsWithSource: number;
  evidenceRequired: number;
  evidencePresent: number;
  verdictCount: number;
  writeClosuresTotal: number;
  writeClosuresSucceeded: number;
  residueCount: number;
  knowledgeHits: number;
  knowledgeStale: number;
  knowledgeUpdated: number;
  humanVerdict?: string;
}

export interface EvaluationReport {
  schema: 'aitest/evaluation-report@1';
  suite_id: string;
  variant: EvalVariant;
  repeats: number;
  started_at: string;
  finished_at: string;
  cases: EvaluationReportCase[];
  metrics: EvaluationMetrics;
  gates: EvaluationGate[];
  environment: { base_url: string; commit?: string; reset_ref?: string; tool_build?: ToolBuildInfo };
  baseline_ref?: string;
}

export interface EvalRunParams {
  projectDir: string;
  suite: string;
  variant: EvalVariant;
  repeat: number;
  outDir?: string;
  baseline?: string;
  configPath?: string;
  now: Date;
}

export interface EvalRunDeps {
  /** 注入任务执行器（默认走 orchestrator runTaskStart）。 */
  runTask?: (options: TaskStartOptions, deps: OrchestratorDeps) => Promise<TaskRunOutcome>;
  /** 注入写夹具自动确认（默认走 orchestrator runTaskConfirm）。 */
  runConfirm?: (
    options: TaskConfirmOptions,
    deps: OrchestratorDeps,
  ) => Promise<TaskConfirmOutcome>;
  /** 注入写夹具确认后的恢复执行（默认走 orchestrator runTaskResume）。 */
  runResume?: (
    options: TaskResumeOptions,
    deps: OrchestratorDeps,
  ) => Promise<TaskRunOutcome>;
  project?: LoadedProject;
  now?: () => Date;
  orchestrator?: OrchestratorDeps;
}

export interface EvalRunOutcome {
  report_path: string;
  summary: Record<string, unknown>;
  hard_gate_failed: boolean;
  exit_code: number;
}
