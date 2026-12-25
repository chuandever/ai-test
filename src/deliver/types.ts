import type { Verdict } from '../contracts/types.js';
import type { RunResult } from '../types.js';

export const DELIVERY_PIECES = [
  '01-test-plan',
  '02-cases',
  '03-run-results',
  '04-evidence-pack',
  '05-delivery-report',
] as const;

export type DeliveryPieceId = (typeof DELIVERY_PIECES)[number];

export interface DeliveryCaseInput {
  case_id: string;
  title?: string;
  case_file?: string;
  confirmed?: boolean;
  test_point_ids?: string[];
  expected_items?: Array<Record<string, unknown>>;
  steps?: Array<Record<string, unknown>>;
  source?: Record<string, unknown>;
  read_only?: boolean;
  write?: boolean;
  raw?: Record<string, unknown>;
}

export interface DeliveryRunInput {
  case_id: string;
  run_id?: string;
  run: RunResult;
  verdict: Verdict;
  run_dir?: string;
}

export interface DeliveryEvidenceInput {
  runs?: string[];
  probe_dir?: string;
  scan_dirs?: string[];
  warnings?: string[];
}

export interface DeliveryOpenQuestionInput {
  question: string;
  source?: string;
  blocking?: boolean;
  kind?: string;
}

export interface DeliveryMaterialGapInput {
  gap_id?: string;
  code?: string;
  area?: string;
  severity?: string;
  message: string;
  impact?: string;
  needed_from?: string;
}

export interface DeliveryInput {
  task_id: string;
  task_dir?: string;
  delivery_dir?: string;
  generated_at?: Date | string;
  language?: string;
  base_url?: string;
  plan?: Record<string, unknown> | null;
  plan_summary?: string;
  cases: DeliveryCaseInput[];
  runs: DeliveryRunInput[];
  evidence?: DeliveryEvidenceInput;
  open_questions?: Array<string | DeliveryOpenQuestionInput>;
  warnings?: string[];
  material_gaps?: DeliveryMaterialGapInput[];
  target_commit?: string;
}

export interface DeliveryCaseExpectedItem {
  id: string;
  description?: string;
  criterion?: string;
  source?: Record<string, unknown>;
  evidence_type?: string[];
}

export interface DeliveryCasePiece {
  case_id: string;
  title: string;
  case_file?: string;
  confirmed: boolean;
  test_point_ids: string[];
  expected_items: DeliveryCaseExpectedItem[];
  source?: Record<string, unknown>;
  read_only?: boolean;
  write?: boolean;
  raw: Record<string, unknown>;
}

export interface DeliveryRunRecord {
  case_id: string;
  case_title?: string;
  run_id: string;
  run_status: string;
  verdict_status: Verdict['status'];
  reason_code: string;
  decision: Verdict['decided_by'];
  attribution_category?: string;
  evidence_refs: string[];
  run: RunResult;
  verdict: Verdict;
  run_dir?: string;
}

export interface DeliveryDefectCandidate {
  defect_id: string;
  case_id: string;
  title: string;
  verdict_status: 'fail' | 'blocked';
  reason_code: string;
  hypothesis?: string;
  attribution_category?: string;
  attribution_confidence?: string;
  repro_steps: string[];
  evidence_refs: string[];
  expected_items_failed: string[];
}

export interface DeliveryOpenQuestion {
  id: string;
  kind: string;
  question: string;
  source?: string;
  blocking: boolean;
}

export interface DeliveryCoverageSummary {
  test_points_total: number;
  test_points_covered: number;
  coverage_ratio: number;
  cases_total: number;
  expected_items_total: number;
  expected_items_with_source: number;
  expected_source_coverage: number;
  expected_items_verified: number;
  expected_items_failed: number;
  expected_items_unverified: number;
  verdict_counts: {
    pass: number;
    fail: number;
    blocked: number;
    unverified: number;
  };
  evidence_completeness: number | null;
}

export interface DeliveryEvidenceScanInfo {
  dir: string;
  files_scanned: number;
  hits: number;
}

export interface DeliveryEvidencePiece {
  packed: boolean;
  zip_path: string;
  zip_sha256?: string;
  zip_size?: number;
  files: number;
  manifest: string;
  index: string;
  scans: DeliveryEvidenceScanInfo[];
  warnings: string[];
}

export interface DeliveryPlanPiece {
  plan_id: string;
  objective: string;
  summary: string;
  raw: Record<string, unknown>;
}

export interface DeliveryReport {
  task_id: string;
  generated_at: string;
  language: string;
  overall_status: 'pass' | 'fail' | 'blocked' | 'unverified' | 'empty';
  plan: {
    plan_id: string;
    objective: string;
    test_point_ids: string[];
  };
  summary: {
    total_cases: number;
    verdict_counts: DeliveryCoverageSummary['verdict_counts'];
    total_defect_candidates: number;
    total_open_questions: number;
    total_warnings: number;
  };
  coverage: DeliveryCoverageSummary;
  defect_candidates: DeliveryDefectCandidate[];
  open_questions: DeliveryOpenQuestion[];
  warnings: string[];
  evidence_pack: {
    zip: string;
    sha256?: string;
    files: number;
    scans: DeliveryEvidenceScanInfo[];
  };
  case_results: Array<{
    case_id: string;
    title: string;
    verdict_status: Verdict['status'];
    reason_code: string;
    run_id: string;
    attribution_category?: string;
  }>;
  target_commit?: string;
}

export interface DeliveryMetrics {
  task_id: string;
  generated_at: string;
  tool_version: string;
  counts: {
    cases: number;
    verdicts: DeliveryCoverageSummary['verdict_counts'];
    defect_candidates: number;
    open_questions: number;
    warnings: number;
  };
  coverage: DeliveryCoverageSummary;
  evidence: {
    files: number;
    zip_sha256?: string;
    scans: number;
    hits: number;
  };
  duration_ms: number | null;
}

export interface DeliveryBundle {
  bundle_version: 'v1';
  task_id: string;
  generated_at: string;
  language: string;
  test_plan: DeliveryPlanPiece;
  cases: DeliveryCasePiece[];
  coverage: DeliveryCoverageSummary;
  run_results: DeliveryRunRecord[];
  evidence_pack: DeliveryEvidencePiece;
  delivery_report: DeliveryReport;
  metrics: DeliveryMetrics;
  warnings: string[];
}

export interface PieceValidation {
  id: string;
  present: boolean;
  errors: string[];
}

export interface DeliveryValidationResult {
  valid: boolean;
  delivery_dir: string;
  pieces: PieceValidation[];
  errors: string[];
}

export interface WriteDeliveryResult {
  delivery_dir: string;
  bundle: DeliveryBundle;
  validation: DeliveryValidationResult;
  files: string[];
}

export interface ExportOptions {
  outDir: string;
  fileName?: string;
  now?: Date;
}

export interface ExportResult {
  format: string;
  exporter: string;
  files: string[];
}

export interface Exporter {
  id: string;
  formats: string[];
  export(bundle: DeliveryBundle, options: ExportOptions): Promise<{ files: string[] }>;
}
