import type {
  ATTRIBUTION_CATEGORIES,
  CASE_ACTIONS_V1,
  TASK_STATES,
  VERDICT_REASON_CODES,
  VERDICT_STATUSES,
} from './constants.js';

export type Confidence = 'high' | 'medium' | 'low';
export type EvidenceType = 'dom' | 'api' | 'data' | 'screenshot' | 'file' | 'manual';
export type MachineEvidenceType = Exclude<EvidenceType, 'manual'>;
export type SecretRef = string;

export type BrainBackend = 'multica-agent' | 'http' | 'mock';
export type BrainTask = 'understand' | 'plan' | 'design' | 'triage';
export type BrainResponseStatus = 'ok' | 'partial' | 'rejected';
export type BrainPromptVersion = string;

export interface BrainBackendInfo {
  backend: BrainBackend;
  model: string | null;
  agent_id: string | null;
  prompt_version: string;
  contract_version: 'contract-v1';
}

export interface BrainInvokeOptions {
  timeout_ms?: number;
  signal?: AbortSignal;
  idempotency_key?: string;
}

export interface BrainAdapter {
  readonly backend: BrainBackend;
  describe(): BrainBackendInfo;
  invoke(request: BrainRequest, options?: BrainInvokeOptions): Promise<BrainResponse>;
  /** 可选：只执行一次调用与校验，不做内部重试；供统一编排层持有总重试预算。 */
  invokeSingleAttempt?(request: BrainRequest, options?: BrainInvokeOptions): Promise<BrainResponse>;
}

export interface UntrustedMaterial {
  material_id: string;
  kind: 'requirement' | 'doc' | 'ui_design' | 'code' | 'runtime' | 'legacy_case' | 'note' | 'api_response';
  source_ref: string;
  content: string;
  sha256: string;
  truncated: boolean;
  original_length?: number;
}

export interface BrainRequestConstraints {
  language: string;
  max_items?: number;
  max_output_tokens?: number;
  timeout_ms?: number;
  output_only_json: boolean;
  no_external_knowledge: boolean;
}

export interface BrainRequestValidationError {
  path: string;
  code: string;
  message: string;
}

export interface BrainRequestMetadata {
  tool_version: string;
  created_at: string;
  context_hash: string;
  retry_of?: string;
  validation_errors?: BrainRequestValidationError[];
  budget_remaining?: { brain_calls?: number; tokens?: number };
  correlation_id?: string;
}

export interface BrainRequestOutputSpec {
  schema_id: string;
  json_schema: Record<string, unknown>;
}

export interface BrainRequest {
  schema: 'aitest/brain-request@1';
  request_id: string;
  task: BrainTask;
  prompt_version: string;
  output: BrainRequestOutputSpec;
  context: Record<string, unknown>;
  untrusted_materials: UntrustedMaterial[];
  constraints: BrainRequestConstraints;
  metadata: BrainRequestMetadata;
}

export interface BrainWarning {
  code: string;
  message: string;
  ref?: string;
}

export interface BrainUsage {
  input_tokens?: number;
  output_tokens?: number;
  total_tokens?: number;
  latency_ms?: number;
  model?: string;
  prompt_version?: string;
  backend?: BrainBackend;
}

export interface BrainEcho {
  schema_id: string;
  context_hash: string;
}

export interface BrainResponse {
  schema: 'aitest/brain-response@1';
  request_id: string;
  task: BrainTask;
  status: BrainResponseStatus;
  output: Record<string, unknown> | null;
  warnings: BrainWarning[];
  usage?: BrainUsage;
  echo: BrainEcho;
}

export interface Attribution {
  attribution_id: string;
  case_id: string;
  category: (typeof ATTRIBUTION_CATEGORIES)[number];
  hypothesis: string;
  evidence_refs: string[];
  confidence: Confidence;
  supporting_expected_item_ids?: string[];
  suggested_next_action: string;
}

export interface Gap {
  gap_id: string;
  code: string;
  severity: 'blocking' | 'degrading' | 'info';
  area: 'requirement' | 'access' | 'environment' | 'data' | 'code' | 'design' | 'delivery';
  message: string;
  impact: string;
  needed_from?: string;
  question_id?: string;
}

export interface Assumption {
  assumption_id: string;
  statement: string;
  source_refs: string[];
  confidence: Confidence;
  status: 'accepted' | 'needs_confirmation';
  question_id?: string;
}

export interface QuestionV1 {
  question_id: string;
  topic: string;
  question: string;
  why?: string;
  options: string[];
  default?: string;
  impact?: string;
  blocking: boolean;
  ask_at: 'onboarding' | 'task' | 'resume';
  answer?: string;
  answered_at?: string;
  confirmed_by?: string;
}

export interface SourceRef {
  ref_id: string;
  kind: 'requirement' | 'doc' | 'ui_design' | 'runtime' | 'code' | 'user' | 'knowledge';
  locator: string;
  excerpt?: string;
  captured_at?: string;
  trust?: 'untrusted' | 'verified';
  sha256?: string;
}

export interface Unknown {
  unknown_id: string;
  topic: string;
  question: string;
  blocking: boolean;
  impact: string;
  suggested_action: string;
  needed_from?: string;
}

export interface InputBundle {
  schema: 'aitest/input-bundle@1';
  bundle_id: string;
  created_at: string;
  project: { name?: string; description?: string; language: string; version_ref?: string };
  task: TaskSpec;
  target: Record<string, unknown>;
  materials: Material[];
  execution: Record<string, unknown>;
  gaps: Gap[];
  assumptions: Assumption[];
  provenance: {
    built_by: 'aitest' | 'user';
    tool_version: string;
    source_hashes: Array<{ ref: string; sha256: string }>;
  };
}

export interface TaskSpec {
  goal: string;
  scope: { in_scope: string[]; out_of_scope: string[] };
  acceptance_criteria: Array<{ id: string; text: string; source_ref?: string }>;
  autonomy_level: 'L1' | 'L2' | 'L3';
  delivery: { formats: string[]; language: string; include_evidence: boolean };
  execution_mode?: 'readonly' | 'readonly_then_write' | 'full';
  task_id?: string;
}

export interface Material {
  material_id: string;
  kind:
    | 'requirement'
    | 'doc'
    | 'ui_design'
    | 'pdf'
    | 'image'
    | 'code_ref'
    | 'env_note'
    | 'legacy_case'
    | 'legacy_defect'
    | 'history_note';
  adapter: string;
  source: {
    kind: 'file' | 'url' | 'text' | 'repo' | 'env';
    locator: string;
    sha256?: string;
    commit?: string;
    ref?: string;
  };
  title?: string;
  content_ref: string;
  extracted: { text?: string; structured_ref?: string; summary?: string; status: 'ok' | 'degraded' | 'unsupported' };
  trust: 'untrusted' | 'user_provided';
  captured_at: string;
  notes?: string;
}

export interface PageIdentityCard {
  page_id: string;
  url_pattern: string;
  title: string;
  breadcrumb_signature: string;
  menu_path_signature: string;
  key_selectors: Array<{ selector: string; role: string; note?: string }>;
  field_signature_hash: string;
  disambiguator?: string;
  state: 'view' | 'edit' | 'unknown';
}

export interface NavNode {
  node_id: string;
  page_id: string;
  label: string;
  parent_node_id?: string;
  menu_path: string[];
  selectors: string[];
  hover_parent?: boolean;
  reachable_by: { kind: 'url' | 'menu_click' | 'recipe'; recipe_id?: string };
  requires_role_id?: string;
  state_before?: string;
  verified: boolean;
  last_verified_at?: string;
}

export interface NavEdge {
  edge_id: string;
  from_node_id: string;
  to_node_id: string;
  action: 'click' | 'hover' | 'goto' | 'recipe';
  label?: string;
  selector?: string;
  recipe_id?: string;
  verified: boolean;
}

export interface NavGraph {
  nodes: NavNode[];
  edges: NavEdge[];
  recipe_ids: string[];
}

export interface SystemModel {
  schema: 'aitest/system-model@1';
  model_id: string;
  built_at: string;
  language: string;
  system_name: string;
  version_ref?: string;
  roles: Array<{
    role_id: string;
    name: string;
    description?: string;
    permission_ids: string[];
    entry_ids?: string[];
    source_refs: string[];
  }>;
  entries: Array<{
    entry_id: string;
    role_id?: string;
    url: string;
    auth_required: boolean;
    source_refs: string[];
  }>;
  pages: Array<{
    page_id: string;
    title: string;
    url_pattern: string;
    url_examples: string[];
    route_kind: 'static' | 'list' | 'detail' | 'form' | 'dashboard' | 'other';
    menu_path: string[];
    breadcrumbs: string[];
    headings: string[];
    identity_card: PageIdentityCard;
    nav_node_ids: string[];
    field_ids: string[];
    interface_ids: string[];
    rule_ids: string[];
    state_id?: string;
    capabilities: { can_read: boolean; can_write: boolean; write_ops: string[] };
    status: 'observed' | 'inferred' | 'conflicting' | 'unknown';
    confidence: Confidence;
    source_refs: string[];
  }>;
  nav_graph: NavGraph;
  fields: Array<Record<string, unknown>>;
  interfaces: Array<Record<string, unknown>>;
  permissions: Array<Record<string, unknown>>;
  states: Array<Record<string, unknown>>;
  rules: Array<Record<string, unknown>>;
  risks: Array<Record<string, unknown>>;
  conflicts: Array<Record<string, unknown>>;
  unknowns: Unknown[];
  gaps: Gap[];
  sources: SourceRef[];
  coverage: { material_ids_used: string[]; material_ids_unmodeled: string[] };
}

export interface TestPoint {
  test_point_id: string;
  title: string;
  description: string;
  kind:
    | 'functional'
    | 'boundary'
    | 'negative'
    | 'permission'
    | 'state_transition'
    | 'data_invariant'
    | 'contract'
    | 'change_impact'
    | 'a11y'
    | 'visual'
    | 'exploratory';
  method:
    | 'equivalence_class'
    | 'boundary_value'
    | 'decision_table'
    | 'state_transition'
    | 'pairwise'
    | 'scenario'
    | 'error_guess'
    | 'permission_matrix'
    | 'data_invariant'
    | 'contract_rule'
    | 'change_impact';
  priority: 'P0' | 'P1' | 'P2';
  risk_score: number;
  acceptance_criterion_ids: string[];
  page_ids?: string[];
  field_ids?: string[];
  rule_ids?: string[];
  permission_ids?: string[];
  interface_ids?: string[];
  oracle: { expected_summary: string; evidence_types: EvidenceType[]; source_refs: string[] };
  preconditions: Array<{ id: string; description: string; data_ref?: string }>;
  needs_write: boolean;
  capability_requirements: string[];
  depends_on?: string[];
  estimated_cases?: number;
  out_of_scope_reason?: string;
}

export interface TestPlan {
  schema: 'aitest/test-plan@1';
  plan_id: string;
  task_id: string;
  system_model_id: string;
  model_hash: string;
  version: number;
  created_at: string;
  objective: string;
  scope: { in_scope: string[]; out_of_scope: Array<{ item: string; reason: string }> };
  strategy: {
    risk_formula: string;
    scale: '1-5';
    high_risk_threshold: number;
    autonomy_level: 'L1' | 'L2' | 'L3';
    phases: Array<{
      phase: 'readonly' | 'write_sandbox' | 'api_data' | 'visual_a11y';
      test_point_ids: string[];
    }>;
  };
  coverage_targets: Array<{
    target_id: string;
    dimension:
      | 'acceptance_criterion'
      | 'page'
      | 'field'
      | 'permission'
      | 'state'
      | 'rule'
      | 'risk'
      | 'method';
    target_ref: string;
    target: number;
    rationale: string;
  }>;
  test_points: TestPoint[];
  data_plan: Record<string, unknown>;
  capability_plan: Record<string, unknown>;
  budgets: Record<string, unknown>;
  gates: Record<string, unknown>;
  unknowns: Unknown[];
  questions: QuestionV1[];
  sources: SourceRef[];
}

export interface ExpectedItemV1 {
  id: string;
  description: string;
  criterion: 'machine' | 'manual';
  source: {
    kind:
      | 'requirement'
      | 'rule'
      | 'interface_contract'
      | 'permission'
      | 'state'
      | 'ui_design'
      | 'legacy_case'
      | 'knowledge';
    ref: string;
    locator?: string;
    quote?: string;
  };
  evidence_type: EvidenceType[];
  step_ids?: string[];
  manual_evidence?: { confirmed_by: string; confirmed_at: string; evidence?: string };
  acceptance_criterion_ids?: string[];
}

export interface CaseStepV1 {
  id: string;
  action: (typeof CASE_ACTIONS_V1)[number] | string;
  covers?: string[];
  evidence?: { types?: MachineEvidenceType[]; on?: 'always' | 'failure' };
  requirement_ids?: string[];
  knowledge_refs?: string[];
  selector?: string;
  path?: string;
  url?: string;
  [key: string]: unknown;
}

export interface TestCaseV1 {
  schema: 'aitest/case@1';
  id: string;
  title: string;
  description?: string;
  read_only: boolean;
  write?: boolean;
  phase?: 1 | 2;
  plan_id: string;
  test_point_ids: string[];
  risk_refs?: string[];
  requirement_ids?: string[];
  knowledge_refs?: string[];
  requires?: string[];
  source: {
    kind: 'generated' | 'legacy_import' | 'manual';
    generator?: 'aitest-brain' | 'human';
    prompt_version?: string;
    model?: string;
    generated_at?: string;
    source_file?: string;
    source_sha256?: string;
  };
  preconditions?: Array<{ id: string; description: string; data_ref?: string; capability_ref?: string }>;
  data_preconditions?: unknown[];
  capability_claims?: Array<{
    capability: string;
    available_at_design_time: boolean;
    fallback: 'blocked' | 'manual' | 'skip';
  }>;
  expected_items: ExpectedItemV1[];
  evidence_plan: {
    items: Array<{
      evidence_id: string;
      type: EvidenceType;
      step_id: string;
      expected_item_ids?: string[];
      purpose: string;
      required: boolean;
    }>;
    min_completeness?: number;
  };
  cleanup?: { steps: CaseStepV1[]; always_run: true };
  metadata?: { created_at: string; updated_at?: string; tags: string[]; owner?: string; version: number };
  capture?: Record<string, unknown>;
  on_failure?: 'stop' | 'continue_readonly';
  steps: CaseStepV1[];
}

export interface EvidenceGateResult {
  formula_version: 'evidence_gate@1';
  required: number;
  present: number;
  completeness: number;
  passed: boolean;
  gaps: string[];
}

export interface ExpectedItemVerdict {
  expected_item_id: string;
  status: 'verified' | 'failed' | 'unverified';
  criterion: 'machine' | 'manual';
  step_ids: string[];
  assertions: unknown[];
  evidence_refs: unknown[];
  reason?: string;
}

export interface Verdict {
  schema: 'aitest/verdict@1';
  verdict_id: string;
  task_id: string;
  case_id: string;
  run_id: string;
  decided_at: string;
  decided_by: 'deterministic_judge' | 'human' | 'hybrid';
  status: (typeof VERDICT_STATUSES)[number];
  reason_code: (typeof VERDICT_REASON_CODES)[number];
  expected_items: ExpectedItemVerdict[];
  evidence_gate: EvidenceGateResult;
  summary: { total: number; verified: number; failed: number; unverified: number };
  attribution: Attribution | null;
  triage_source: 'brain' | 'heuristic' | 'human' | 'none';
  contradictions?: Array<{ channel_a: string; channel_b: string; detail: string }>;
  warnings?: string[];
  overridden_by?: { by: string; at: string; reason: string };
}

export interface TaskStateDoc {
  schema: 'aitest/task@1';
  task_id: string;
  project_id: string;
  created_at: string;
  updated_at: string;
  state: (typeof TASK_STATES)[number];
  status_reason?: string;
  goal: string;
  autonomy: 'L1' | 'L2' | 'L3';
  input: Record<string, unknown>;
  stages: Record<string, unknown>;
  gates: unknown[];
  approvals: unknown[];
  budgets: Record<string, unknown>;
  retries: Record<string, unknown>;
  artifacts: Record<string, unknown>;
  blockers: unknown[];
  checkpoint?: Record<string, unknown>;
  knowledge: Record<string, unknown>;
  cleanup?: CleanupSummary;
  cancellation?: TaskCancellation;
  version: Record<string, unknown>;
}

export interface KnowledgeProfile {
  schema: 'aitest/knowledge-profile@1';
  profile_id: string;
  name: string;
  language: string;
  version: number;
  created_at: string;
  updated_at: string;
  scope: { in_scope: string[]; out_of_scope: string[] };
  environments: Array<Record<string, unknown>>;
  roles: Array<Record<string, unknown>>;
  conventions: Record<string, unknown>;
  sources: SourceRef[];
  validity: Record<string, unknown>;
}

export interface KnowledgeMap {
  schema: 'aitest/knowledge-map@1';
  map_id: string;
  verified_at: string;
  updated_at: string;
  pages: PageIdentityCard[];
  nav_graph: Record<string, unknown>;
  recipe_ids: string[];
  stale: Record<string, unknown>;
  sources: SourceRef[];
}

export interface KnowledgeRecipe {
  schema: 'aitest/knowledge-recipe@1';
  recipe_id: string;
  title: string;
  kind: 'navigation' | 'login' | 'setup' | 'data_prep' | 'cleanup' | 'verification';
  version: number;
  created_at: string;
  updated_at: string;
  verified_at: string;
  preconditions: unknown[];
  steps: unknown[];
  postconditions: unknown[];
  validity: Record<string, unknown>;
  confidence: Confidence;
  sources: SourceRef[];
  tags: string[];
}

export interface KnowledgeLesson {
  schema: 'aitest/knowledge-lesson@1';
  lesson_id: string;
  title: string;
  situation: string;
  lesson: string;
  applies_to: Record<string, unknown>;
  evidence_refs: string[];
  source_task_id: string;
  created_at: string;
  updated_at: string;
  confidence: Confidence;
  status: 'active' | 'stale' | 'retracted';
  validity: Record<string, unknown>;
  usage_count: number;
  last_verified_at?: string;
}

export interface EvaluationReport {
  schema: 'aitest/evaluation-report@1';
  suite_id: string;
  variant: 'clean' | 'seeded' | 'mixed';
  repeats: number;
  started_at: string;
  finished_at: string;
  cases: Record<string, unknown>[];
  metrics: Record<string, unknown>;
  gates: Array<{ metric: string; operator: '>=' | '<=' | '=='; threshold: number; actual: number; passed: boolean }>;
  environment: Record<string, unknown>;
  baseline_ref?: string;
}

export interface BrainConfigV1 {
  backend: BrainBackend;
  agent_id: string | null;
  base_url: string | null;
  token_ref: SecretRef | null;
  model: string | null;
  prompt_version: string;
  timeout_ms: number;
  max_attempts: number;
  budget: {
    max_calls_per_task: number;
    max_tokens_per_task: number;
    max_cost_usd_per_task: number;
    cost_per_1k_tokens_usd: number | null;
  };
}

export interface ConfigV1 {
  schema: 'aitest/config@1';
  brain: BrainConfigV1;
  orchestrator: {
    autonomy_default: 'L1' | 'L2' | 'L3';
    retry: { brain_attempts: number; step_retries: number; case_retries: number };
    budgets: { max_seconds_per_task: number; max_cases: number; max_pages: number; max_writes: number };
    gates: { expected_source_coverage: number; expected_coverage: number; evidence_completeness: number };
  };
  knowledge: { dir: string; verify_on_use: boolean; stale_after_days: number };
  delivery: { formats: string[]; language: string };
}

export interface PlanApproval {
  schema: 'aitest/plan-approval@1';
  task_id: string;
  plan_id: string;
  plan_hash: string;
  approved_by: string;
  approved_at: string;
  scope: 'plan';
  note?: string;
}

export interface WriteApproval {
  schema: 'aitest/write-approval@1';
  task_id: string;
  capability_ids: string[];
  scopes: string[];
  environment: string;
  approval_ref: string;
  approved_by: string;
  approved_at: string;
  irreversible: boolean;
  write_policy_hash: string;
  capability_hashes?: CapabilityHash[];
  note?: string;
}

export interface CapabilityHash {
  capability_id: string;
  sha256: string;
}

export interface CleanupReadback {
  passed: boolean;
  values?: Record<string, unknown>;
  message?: string;
}

export interface CleanupLedgerCleanup {
  attempted: boolean;
  ok: boolean;
  kind: 'cleanup' | 'restore';
  method?: string;
  url?: string;
  status?: number;
  message?: string;
  readback?: CleanupReadback;
}

export interface CleanupLedgerEntry {
  ledger_id: string;
  case_id: string;
  step_id?: string;
  operation: string;
  scope?: string;
  target?: string;
  before: unknown;
  after?: unknown;
  readback: CleanupReadback;
  cleanup: CleanupLedgerCleanup;
  cleanup_required?: boolean;
  status: 'aborted' | 'applied' | 'cleaned' | 'restored' | 'residue';
  residue: boolean;
  residue_reason?: string;
  error?: string;
  at: string;
  cleanup_context?: Record<string, unknown>;
}

export interface CleanupResidue {
  ledger_id: string;
  case_id: string;
  operation: string;
  target?: string;
  reason: string;
}

export interface CleanupTotals {
  writes: number;
  cleaned: number;
  restored: number;
  applied: number;
  aborted: number;
  residue: number;
}

export interface CleanupLedger {
  schema?: 'aitest/cleanup-ledger@1';
  entries: CleanupLedgerEntry[];
  residue: CleanupResidue[];
  totals: CleanupTotals;
}

export interface CleanupReadbackTotals {
  entries_total: number;
  entries_passed: number;
  post_cleanup_total: number;
  post_cleanup_passed: number;
}

export interface CleanupSummary {
  attempted: number;
  ok: number;
  residue: number;
  pending: number;
  residue_items: CleanupResidue[];
  readback: CleanupReadbackTotals;
  ledger_ref: string;
  at: string;
}

export interface TaskCancellation {
  requested_at: string;
  mode: 'cancel' | 'resumable';
  reason?: string;
  resolved_at?: string;
  outcome?: 'cancelled' | 'resumable_stop' | 'residue';
}

export interface WriteClosureCleanup {
  attempted: boolean;
  ok: boolean;
  kind: 'cleanup' | 'restore';
  method?: string;
  url?: string;
  status?: number;
  readback?: CleanupReadback;
}

export interface WriteClosureEntry {
  ledger_id: string;
  step_id?: string;
  operation: string;
  status: 'aborted' | 'applied' | 'cleaned' | 'restored' | 'residue';
  residue: boolean;
  cleanup: WriteClosureCleanup;
}

export interface WriteClosurePostCleanupReadback {
  step_id: string;
  capability?: string;
  result: 'passed' | 'failed' | 'blocked';
  readback?: Record<string, unknown>;
  assertions?: Array<Record<string, unknown>>;
}

export interface WriteClosureCase {
  case_id: string;
  run_id: string;
  status: 'passed' | 'failed' | 'blocked';
  completed: boolean;
  ledger_totals: CleanupTotals;
  entries: WriteClosureEntry[];
  post_cleanup_readback: WriteClosurePostCleanupReadback[];
}

export interface WriteClosure {
  schema: 'aitest/write-closure@1';
  task_id: string;
  generated_at: string;
  cases: WriteClosureCase[];
  cleanup: {
    attempted: number;
    ok: number;
    residue: number;
    pending: number;
  };
  readback: CleanupReadbackTotals;
  residue: CleanupResidue[];
  cancel?: {
    requested_at: string;
    mode: 'cancel' | 'resumable';
    reason?: string;
  };
  resume?: {
    resumed_at: string;
    final_state: string;
    completed_before: number;
    remaining_cases: string[];
  };
}

export interface WritePlanManifestEntry {
  case_id: string;
  path: string;
  sha256: string;
  compiled_at: string;
  capability_ids: string[];
  capability_hashes: CapabilityHash[];
}

export interface WritePlansManifest {
  schema: 'aitest/write-plans@1';
  task_id: string;
  plans: WritePlanManifestEntry[];
}

export interface CancelRequest {
  schema: 'aitest/cancel-request@1';
  task_id: string;
  mode: 'cancel' | 'resumable';
  reason?: string;
  requested_at: string;
}

export interface CliResponseError {
  code: string;
  reason_code: string | null;
  message: string;
  hint: string | null;
  details: Record<string, unknown> | null;
  retryable: boolean;
}

export interface CliResponse<T = unknown> {
  schema: 'aitest/cli-response@1';
  status: 'ok' | 'error';
  command: string;
  data?: T;
  error?: CliResponseError;
}
