export type KnowledgeType =
  | 'page'
  | 'action'
  | 'entity'
  | 'state'
  | 'rule'
  | 'permission'
  | 'gap';

export type KnowledgeStatus =
  | 'confirmed'
  | 'inferred'
  | 'stale'
  | 'conflicting'
  | 'version_mismatch';

export type Confidence = 'high' | 'medium' | 'low';

export interface KnowledgeSource {
  kind: 'code' | 'doc' | 'runtime';
  locator: string;
  captured_at?: string;
  note?: string;
}

export interface EvidenceRef {
  kind: 'screenshot' | 'http' | 'text' | 'file';
  path: string;
  captured_at: string;
  note?: string;
}

export type ScreenshotMode = 'viewport' | 'full' | 'element';

export interface ScreenshotOptions {
  mode?: ScreenshotMode;
  selector?: string;
}

export interface ScreenshotOutcome {
  evidence: EvidenceRef;
  mode: ScreenshotMode;
  selector?: string;
  bounding_box?: { x: number; y: number; width: number; height: number };
}

export interface KnowledgeEntry {
  id: string;
  type: KnowledgeType;
  project: string;
  title: string;
  summary: string;
  details: Record<string, unknown>;
  status: KnowledgeStatus;
  confidence: Confidence;
  sources: KnowledgeSource[];
  evidence: EvidenceRef[];
  relations: string[];
  version_ref?: string;
  tags: string[];
  created_at: string;
  updated_at: string;
  last_verified?: string;
  verified_by?: string;
}

export interface RegistryEntry {
  name: string;
  path: string;
  created_at: string;
  last_used_at: string;
}

export interface Registry {
  version: 1;
  current?: string;
  projects: RegistryEntry[];
}

export interface EnvironmentSpec {
  id: string;
  base_url: string;
  allowed_hosts: string[];
  tls: 'default' | 'ignore';
}

export interface LoginSelectors {
  username: string;
  password: string;
  submit: string;
}

export interface AuthSpec {
  enabled: boolean;
  login_path: string;
  selectors: LoginSelectors;
  success_url_contains?: string;
  username_ref?: string;
  password_ref?: string;
  storage_state_dir: string;
}

export interface PolicySpec {
  read_post_patterns: string[];
  auth_post_patterns: string[];
  /**
   * 项目声明的会话/背景请求（如长连接握手）：POST 命中时记 session，不算写拦截。
   * 只能由项目显式声明，内核不内置任何框架或地址。
   */
  session_patterns?: string[];
  blocked_action_texts: string[];
  exclude_link_texts: string[];
}

export interface StateRule {
  url_regex?: string;
  value?: 'edit' | 'view';
  selector?: string;
  map?: Record<string, 'edit' | 'view'>;
}

export type ReadinessMode = 'auto' | 'selector' | 'network' | 'url';

export interface ReadinessSpec {
  mode: ReadinessMode;
  selector?: string;
  timeout_ms: number;
  settle_ms: number;
}

export interface ExploreSpec {
  menu_selector: string;
  menu_selectors: string[];
  /** 项目级补充：把带子菜单的父项声明为悬停候选，适用于角色/类名不在通用规则内的菜单。 */
  hover_parent_selector?: string;
  /** 通用按钮父项的悬停探测上限；模块同名与结构父项不受此限。 */
  hover_probe_limit?: number;
  state_rule?: StateRule;
  readiness: ReadinessSpec;
  max_pages: number;
  depth: number;
  budget_ms: number;
  screenshots: boolean;
  /** 是否把导航容器之外的按钮也当作菜单候选；默认关闭，避免项目卡等页面按钮被误点击。 */
  allow_content_buttons: boolean;
}

export interface BrowserSpec {
  channel: 'auto' | 'msedge' | 'chrome' | 'chromium';
}

export type ProjectState =
  | 'new'
  | 'needs_input'
  | 'ready_readonly'
  | 'ready_write'
  | 'stale';

export interface Question {
  id: string;
  topic: string;
  question: string;
  why?: string;
  options: string[];
  default?: string;
  impact?: string;
  blocking: boolean;
  ask_at: 'onboarding' | 'task' | 'resume';
  answer?: string;
  source?: string;
  answered_at?: string;
  confirmed_by?: string;
  assumption?: string;
  created_at: string;
}

export type WritePolicyStatus = 'denied' | 'pending_authorization' | 'approved';
export type RollbackMode = 'auto' | 'manual' | 'none';

export interface WriteWindow {
  from?: string;
  to?: string;
}

export interface WritePolicySpec {
  status: WritePolicyStatus;
  allowed_ops: string[];
  allowed_environments: string[];
  allowed_scopes: string[];
  window?: WriteWindow;
  approval_ref?: string;
  rollback: RollbackMode;
  forbidden_ops: string[];
  max_writes_per_run: number;
  allow_irreversible: boolean;
  note?: string;
}

export interface ProjectData {
  schema: 'aitest/project@1';
  identity: {
    id: string;
    name: string;
    description: string;
    created_at: string;
  };
  status: ProjectState;
  environments: EnvironmentSpec[];
  auth: AuthSpec;
  policy: PolicySpec;
  explore: ExploreSpec;
  browser: BrowserSpec;
  scope: {
    modules: string[];
    out_of_scope: string[];
  };
  sources: string[];
  network: ProjectNetworkSpec;
  write_policy: WritePolicySpec;
  knowledge: {
    last_sync?: string;
    entry_counts?: Record<string, number>;
  };
  questions: {
    open: Question[];
    answered: Question[];
  };
  created_at: string;
  updated_at: string;
}

export interface LoadedProject {
  dir: string;
  file: string;
  data: ProjectData;
}

export interface SourceRecord {
  id: string;
  name: string;
  kind: 'git' | 'local' | 'zip';
  locator: string;
  ref?: string;
  commit?: string;
  cache_path?: string;
  added_at: string;
  last_synced_at?: string;
  last_indexed_commit?: string;
  last_indexed_at?: string;
  files_hash?: string;
  stack: string[];
  status: 'ready' | 'error';
  error?: string;
}

export type IndexRecordKind =
  | 'route'
  | 'api'
  | 'field'
  | 'validation'
  | 'permission'
  | 'module'
  | 'symbol';

export interface IndexRecord {
  kind: IndexRecordKind;
  file: string;
  line: number;
  value: string;
  detail?: string;
  ref: string;
}

export interface SourceIndex {
  source: string;
  kind: SourceRecord['kind'];
  commit: string;
  indexed_at: string;
  files_scanned: number;
  records: IndexRecord[];
  summary: Record<string, number>;
}

export interface CapturedRequest {
  method: string;
  url: string;
  resource_type: string;
  status?: number;
  at: string;
}

/** 用例显式声明要捕获的接口；未声明时默认不写响应体证据。 */
export interface CaptureInterfaceSpec {
  id: string;
  url_contains?: string;
  url_equals?: string;
  url_regex?: string;
  method?: string;
}

export interface CaseCaptureSpec {
  response: 'declared' | 'all' | 'none';
  max_body_bytes: number;
  interfaces: CaptureInterfaceSpec[];
}

/**
 * 隧道接口解包规则：页面把业务调用包在统一地址时，从请求体的 JSON 路径还原逻辑路径/方法。
 * 规则属于项目知识，放在项目档案而不是内核常量里。
 */
export interface TunnelSpec {
  path_pattern: string;
  body_json_path: string;
  method_json_path?: string;
  params_json_path?: string;
}

export interface ProjectNetworkSpec {
  tunnel?: TunnelSpec;
  capture?: {
    response?: 'declared' | 'all' | 'none';
    max_body_bytes?: number;
  };
}

/** 已捕获的请求/响应证据摘要；完整内容落在运行目录的 network.jsonl。 */
export interface ExchangeSummary {
  id: string;
  interfaces: string[];
  method: string;
  url: string;
  logical_path?: string;
  logical_method?: string;
  status?: number;
  content_type?: string;
  size?: number;
  body_sha256?: string;
  body_preview?: string;
  truncated?: boolean;
  body_omitted?: 'non_json' | 'over_limit' | 'unavailable';
  at: string;
}

/** 断言阶段使用的完整交换内容；落盘前只保留摘要。 */
export interface ExchangeEvidence extends ExchangeSummary {
  body?: unknown;
  request_body?: unknown;
  request_body_sha256?: string;
}

export interface ConsoleEntry {
  level: 'error';
  text: string;
  url?: string;
  at: string;
}

export interface ResponseCaptureInfo {
  mode: CaseCaptureSpec['response'];
  captured: number;
  interfaces: string[];
}

export interface ExpectedCoverageInfo {
  total: number;
  covered: number;
  uncovered: string[];
}

export interface ExpectedItemEvidence {
  id: string;
  description: string;
  criterion: 'machine' | 'manual';
  step_ids: string[];
  assertions: AssertionResult[];
  readback?: Record<string, unknown>;
  manual_evidence?: ManualEvidence;
  covered: boolean;
  reason?: string;
}

export interface VerificationInfo {
  mode: 'strict' | 'lenient';
  /** 用例声明的预期项数量（为 0 时用于需求驱动用例的门禁判断）。 */
  expected_items_declared: number;
  /** 逐项证据：预期项 → 绑定步骤 → 断言/实际值。 */
  expected_items: ExpectedItemEvidence[];
  expected_coverage: ExpectedCoverageInfo;
  evidence_gaps: string[];
  warnings: string[];
  /**
   * 执行期已失败、导致无法判定的预期项。失败运行的覆盖缺口记在这里，
   * 不推成 blocker，避免把“主判定失败”改写成工具阻塞。
   */
  unverified?: string[];
  /** 本次运行是否因证据门禁被强制改为 blocked。 */
  forced_status: boolean;
}

export interface GuardViolation {
  type: 'network' | 'ui';
  detail: string;
  text?: string;
  method?: string;
  url?: string;
  at: string;
}

export interface AuditEvent {
  ts: string;
  run_id: string;
  kind:
    | 'login'
    | 'explore'
    | 'case'
    | 'apply'
    | 'source'
    | 'kb'
    | 'profile'
    | 'auth'
    | 'policy'
    | 'task'
    | 'brain'
    | 'knowledge'
    | 'confirm'
    | 'verdict';
  action: string;
  effect: 'read' | 'write' | 'session' | 'metadata';
  decision: 'allow' | 'deny';
  /** deny 分类：真安全拒绝 / 内部异常（路由已处理、网络抖动等），便于区分噪声。 */
  category?: 'denied_by_policy' | 'internal_error';
  method?: string;
  url?: string;
  status?: number;
  reason?: string;
  detail?: string;
  op?: string;
  scope?: string;
  auth_ref?: string;
  step_id?: string;
  /** 写或清理事件是否属于破坏性（不可逆）操作，便于审计直接筛选。 */
  destructive?: boolean;
  /** 项目声明的会话/背景请求请求（长连接握手等），不计入写拦截。 */
  background?: boolean;
  /** 命中的项目声明原文，用于核对到底是哪条声明放行了该请求。 */
  pattern?: string;
  /** 本机操作者（写授权变更使用）。 */
  actor?: string;
  /** 写/清理的回读结果，便于从审计直接判断是否生效。 */
  readback?: {
    passed: boolean;
    values?: Record<string, unknown>;
  };
}

export type BlockedCategory = 'tool' | 'environment' | 'data' | 'irreversible';

export interface PolicyDeclarationsSnapshot {
  session_patterns: string[];
  auth_post_patterns: string[];
  read_post_patterns: string[];
}

export interface Blocker {
  step_id?: string;
  /** 兼容既有读取方：保留原始 code（如 blocked:data）。 */
  code: string;
  /** 阻塞来源分类：只描述来源，不评价被测系统。 */
  category?: BlockedCategory;
  /** 稳定原因码，供跨轮统计与对比。 */
  reason_code?: string;
  message: string;
  hint?: string;
}

export interface AssertionResult {
  kind: string;
  expected: string;
  actual: string;
  passed: boolean;
  /** 断言的目标选择器（URL 类断言为空）。 */
  selector?: string;
  /** 轮询次数：1 表示首次取值即通过。 */
  attempts?: number;
  /** 从开始断言到最后一次取值的耗时（毫秒）。 */
  elapsed_ms?: number;
}

export type StepStatus = 'passed' | 'failed' | 'blocked' | 'skipped';

export interface StepResult {
  index: number;
  id: string;
  action: string;
  status: StepStatus;
  started_at: string;
  duration_ms: number;
  target?: string;
  assertions: AssertionResult[];
  readback?: Record<string, unknown>;
  error?: {
    code: string;
    /** 阻塞步骤的来源分类与稳定原因码；failed 步骤可省略。 */
    category?: BlockedCategory;
    reason_code?: string;
    message: string;
    hint?: string;
  };
  evidence: EvidenceRef[];
  /** download 步骤的落盘摘要，供后续 expect_file/expect_document 引用。 */
  download?: DownloadRecord;
}

export interface DownloadRecord {
  step_id: string;
  filename: string;
  content_type?: string;
  /** MIME 来源：响应头 > 文件魔数嗅探 > 扩展名推断。 */
  mime_source?: 'header' | 'sniffed' | 'inferred';
  size: number;
  sha256: string;
  /** 相对项目目录的证据路径；绝对路径只在本进程内使用。 */
  evidence_path: string;
}

export type RunKind = 'case' | 'explore' | 'apply';
export type RunStatus = 'passed' | 'failed' | 'blocked';

export interface RunStateInfo {
  value: 'edit' | 'view' | 'unknown';
  source: 'project_rule' | 'unknown';
  evidence?: string;
}

export type ToolBuildSource = 'env' | 'build-info' | 'git' | 'artifact' | 'none';

export interface ToolBuildInfo {
  git_commit: string;
  artifact_sha256: string;
  source: ToolBuildSource;
}

export interface RunVersionInfo {
  tool: string;
  sources: Array<{ name: string; commit: string | null }>;
  environment?: string | null;
  tool_build?: ToolBuildInfo;
}

export interface ResourceHashInfo {
  algorithm: 'sha256';
  scope: 'snapshot+requests';
  value: string | null;
}

export interface RunResult {
  run_id: string;
  kind: RunKind;
  project: string;
  started_at: string;
  finished_at: string;
  status: RunStatus;
  state?: RunStateInfo | string;
  environment?: {
    id: string;
    base_url: string;
  } | null;
  version?: RunVersionInfo;
  tool_version?: string;
  resource_hash?: ResourceHashInfo | string | null;
  summary: {
    total: number;
    passed: number;
    failed: number;
    blocked: number;
    /** 执行期已失败、无法判定的预期项数量。 */
    unverified?: number;
    /** 按阻塞来源分类的计数；旧结果没有该字段时由报告显示“未分类”。 */
    blocked_by_category?: Partial<Record<BlockedCategory, number>>;
    skipped?: number;
    pages?: number;
    /** 命中 --module 指定模块的页面数；未指定模块时为 0。 */
    module_pages?: number;
    knowledge_created?: number;
    knowledge_updated?: number;
    gaps?: number;
    requests_read?: number;
    requests_blocked?: number;
    /** 项目声明的会话/背景请求请求数（不计入写拦截）。 */
    requests_background?: number;
    ui_blocked?: number;
    /** 探索中因点击超时或页面就绪超时失败的步骤数（total 与分项）。 */
    timeouts?: number;
    timeouts_click?: number;
    timeouts_ready?: number;
  };
  case?: {
    id: string;
    title: string;
    file: string;
    read_only: boolean;
    requirement_ids?: string[];
    requires?: string[];
    write?: boolean;
  };
  apply?: {
    plan: {
      id: string;
      title: string;
      file: string;
    };
    read_only: false;
  };
  write?: WriteRunInfo;
  explore?: {
    modules: string[];
    base_url: string;
    pages: Array<{
      id: string;
      title: string;
      url: string;
      knowledge_id: string;
      depth: number;
      tags: string[];
    }>;
    gaps: Array<{ id: string; title: string; blocking: boolean }>;
    /** 因写词表/覆盖范围被跳过、未点击的按钮文案，供人工核对。 */
    skipped_write_buttons?: string[];
  };
  steps: StepResult[];
  blockers: Blocker[];
  /** 主因：多类阻断并存时按 irreversible > environment > tool > data 选出。 */
  primary_blocker?: Blocker;
  /** 次要阻断：不改变主因分类，供报告并列展示。 */
  secondary_blockers?: Blocker[];
  /** 本次运行实际生效的 POST 声明，报告据此展示声明清单。 */
  policy?: PolicyDeclarationsSnapshot;
  evidence_dir: string;
  audit_file: string;
  traceability?: TraceabilityInfo;
  verification?: VerificationInfo;
  /** 本次运行的失败取证策略，以及是否在失败后继续执行。 */
  failure_policy?: 'stop' | 'continue_readonly';
  continued_after_failure?: boolean;
  /** 本次运行落盘的下载文件摘要（内容比对由 expect_file/expect_document 复核）。 */
  downloads?: DownloadRecord[];
  capture?: ResponseCaptureInfo;
  console_errors?: ConsoleEntry[];
  network_file?: string;
  console_file?: string;
}

/**
 * 筛选步骤的数据区分力探针：记录过滤前的值集合与行集合、过滤后的行集合，
 * 用于判定“目标值不存在”和“过滤前后行集合一致”两类无区分力场景。
 */
export interface DataProbeSpec {
  value: string;
  value_selector: string;
  row_selector: string;
  min_distinct?: number;
}

export interface CaseStep {
  id?: string;
  action: string;
  /** 该步骤对应的需求条目 ID；缺省时继承用例级 requirement_ids。 */
  requirement_ids?: string[];
  /** 该步骤依据的知识条目 ID。 */
  knowledge_refs?: string[];
  /** 该步骤的断言/回读覆盖了哪些预期项（expected_items[].id）。 */
  covers?: string[];
  /** 该步骤探测的数据前提（data_preconditions[].id）。 */
  data_precondition?: string;
  /** 筛选步骤的区分力探针；与 data_precondition 同时使用。 */
  data_probe?: DataProbeSpec;
  /** 该步骤是否为写动作；写用例在只读轮必须整条收口为 out_of_phase_write。 */
  write?: boolean;
  /** assert_data_distinct 的数据门禁子码；未声明时按读数自动归类。 */
  data_gate?: 'not_backfilled' | 'not_distinct' | 'missing_tier' | 'missing_threshold';
  /** 档位门禁要求的档位文案（如 高/中/低）。 */
  tiers?: string[];
  /** 能力步骤引用的项目能力 ID。 */
  capability?: string;
  /** 写/清理步骤声明的句柄名。 */
  handle?: string;
  /** 能力步骤输入。 */
  input?: Record<string, unknown>;
  /** 只读能力步骤的断言。 */
  expect?: CapabilityCheckSpec;
  /** 写能力步骤的预期拒绝断言。 */
  expect_rejection?: ExpectRejectionSpec;
  /** 写请求幂等键模板。 */
  idempotency_key?: string;
  [key: string]: unknown;
}

export interface ManualEvidence {
  confirmed_by: string;
  confirmed_at: string;
  evidence?: string;
}

export type CaseEvidenceType = 'dom' | 'api' | 'data' | 'screenshot' | 'file' | 'manual';

export interface ExpectedItemSource {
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
  [key: string]: unknown;
}

export interface ExpectedItem {
  id: string;
  description: string;
  /** machine：必须由断言/回读覆盖；manual：必须有人工确认记录。 */
  criterion: 'machine' | 'manual';
  source?: ExpectedItemSource;
  evidence_type?: CaseEvidenceType[];
  acceptance_criterion_ids?: string[];
  manual_evidence?: ManualEvidence;
  /** 可选的显式步骤映射；步骤上的 covers 与此并集生效。 */
  step_ids?: string[];
}

export interface CaseEvidencePlanItem {
  evidence_id: string;
  type: CaseEvidenceType;
  step_id: string;
  expected_item_ids?: string[];
  purpose: string;
  required: boolean;
  [key: string]: unknown;
}

export interface CaseEvidencePlan {
  items: CaseEvidencePlanItem[];
  min_completeness?: number;
  [key: string]: unknown;
}

export interface CaseSourceV1 {
  kind: 'generated' | 'legacy_import' | 'manual';
  generator?: 'aitest-brain' | 'human';
  prompt_version?: string;
  model?: string;
  generated_at?: string;
  source_file?: string;
  source_sha256?: string;
  [key: string]: unknown;
}

export interface CasePreconditionV1 {
  id: string;
  description: string;
  data_ref?: string;
  capability_ref?: string;
  [key: string]: unknown;
}

export interface CapabilityClaimV1 {
  capability: string;
  available_at_design_time: boolean;
  fallback: 'blocked' | 'manual' | 'skip';
  [key: string]: unknown;
}

export interface CaseCleanupV1 {
  steps: CaseStep[];
  always_run: true;
  [key: string]: unknown;
}

export interface CaseMetadataV1 {
  created_at?: string;
  updated_at?: string;
  tags?: string[];
  owner?: string;
  version?: number;
  [key: string]: unknown;
}

export interface DataPrecondition {
  id: string;
  description: string;
  /** 该前提要求的最小不同值数量，用于与探测步骤对账。 */
  min_distinct?: number;
  dimension?: string;
}

/** 迁移草稿标记：确认前不得直接当作严格模式用例执行。 */
export interface CaseMigrationInfo {
  schema: 'aitest/case-migration@1';
  status: 'draft';
  generated_at: string;
  generated_by: string;
  source_file: string;
  source_sha256: string;
}

export interface CaseDefinition {
  id: string;
  title: string;
  description?: string;
  read_only: boolean;
  /** 用例声明的判定能力；缺任一能力整条用例收口为 capability_missing。 */
  requires?: string[];
  /** 用例声明需要写动作：只读轮整条收口为 out_of_phase_write。 */
  write?: boolean;
  /** 阶段声明；phase 2 等价于写用例。 */
  phase?: 1 | 2;
  migration?: CaseMigrationInfo;
  /** 用例级需求条目 ID，步骤未单独声明时继承。 */
  requirement_ids?: string[];
  /** 用例级知识条目 ID，步骤未单独声明时继承。 */
  knowledge_refs?: string[];
  plan_id?: string;
  test_point_ids?: string[];
  risk_refs?: string[];
  source?: CaseSourceV1;
  preconditions?: CasePreconditionV1[];
  capability_claims?: CapabilityClaimV1[];
  evidence_plan?: CaseEvidencePlan;
  cleanup?: CaseCleanupV1;
  metadata?: CaseMetadataV1;
  expected_items?: ExpectedItem[];
  data_preconditions?: DataPrecondition[];
  capture?: CaseCaptureSpec;
  /** 失败后的取证策略：默认 stop；continue_readonly 继续执行后续只读步骤并取证。 */
  on_failure?: 'stop' | 'continue_readonly';
  steps: CaseStep[];
}

export interface CaseConfirmation {
  schema: 'aitest/case-confirmation@1';
  case_id: string;
  case_file: string;
  case_sha256: string;
  /** 解析后用例的稳定哈希（与文件字节无关），用于确认期与运行期对账。 */
  case_hash?: string;
  requirement_ids: string[];
  knowledge_refs: string[];
  confirmed_by: string;
  confirmed_at: string;
  source_file?: string;
  migration?: CaseMigrationInfo & {
    accepted_by: string;
    accepted_at: string;
  };
}

export interface TraceabilityRequirement {
  id: string;
  title: string;
  version: number;
  source: string;
  found: boolean;
}

export interface TraceabilityKnowledge {
  id: string;
  title: string;
  type: string;
  status: string;
  found: boolean;
}

export interface TraceabilityStep {
  step_id: string;
  status: StepStatus;
  requirement_ids: string[];
  knowledge_refs: string[];
  evidence: string[];
}

export interface TraceabilityInfo {
  requirements: TraceabilityRequirement[];
  knowledge: TraceabilityKnowledge[];
  case: {
    id: string;
    file: string;
    /** 用例文件字节的 sha256，便于用外部工具复算。 */
    file_sha256?: string;
    /** 解析后用例的稳定哈希，便于确认记录与运行结果对账。 */
    case_hash?: string;
    confirmed_by?: string;
    confirmed_at?: string;
    confirmation_file?: string;
    hash_verified: boolean;
  };
  steps: TraceabilityStep[];
}

export type CapabilityEffect = 'read' | 'write' | 'destructive';
export type CapabilityKind = 'data' | 'config';
export type ApplyMode = 'direct' | 'two_phase' | 'async_job' | 'manual' | 'unknown';
export type HttpMethod = 'GET' | 'HEAD' | 'OPTIONS' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface CapabilityInputSpec {
  type?: 'string' | 'number' | 'boolean' | 'object' | 'array';
  required?: boolean;
  default?: unknown;
  description?: string;
}

export interface CapabilityRequestSpec {
  method: HttpMethod;
  path: string;
  headers?: Record<string, string>;
  body?: unknown;
  query?: Record<string, string>;
}

export interface CapabilityCheckSpec {
  request?: CapabilityRequestSpec;
  path?: string;
  /** 复用 before 的读取对象与 json_path（配置写要求读写同一对象）。 */
  same_as?: 'before';
  json_path?: string;
  equals?: unknown;
  exists?: boolean;
  contains?: string;
  status?: number;
  ui?: {
    selector: string;
    text_contains?: string;
    visible?: boolean;
    count?: number;
  };
}

export interface CapabilityCleanupSpec {
  request?: CapabilityRequestSpec;
  method?: HttpMethod;
  path?: string;
  body?: unknown;
  readback?: CapabilityCheckSpec;
}

export interface CapabilityApplyStatusSpec {
  request?: CapabilityRequestSpec;
  path?: string;
  json_path?: string;
  terminal: string[];
  success: string[];
  interval_ms?: number;
  timeout_ms?: number;
}

export interface CapabilityApplySpec {
  mode: ApplyMode;
  confirm?: CapabilityRequestSpec;
  status?: CapabilityApplyStatusSpec;
  note?: string;
}

export interface CapabilityEvidenceSpec {
  response?: boolean;
  screenshot?: boolean;
}

export interface CapabilitySpec {
  id: string;
  title: string;
  effect: CapabilityEffect;
  kind: CapabilityKind;
  operation: string;
  scope: string;
  description?: string;
  preconditions: string[];
  inputs: Record<string, CapabilityInputSpec>;
  request: CapabilityRequestSpec;
  before?: CapabilityCheckSpec;
  readback?: CapabilityCheckSpec;
  postconditions: CapabilityCheckSpec[];
  reversible: 'cleanup' | 'restore' | 'none';
  cleanup?: CapabilityCleanupSpec;
  restore?: CapabilityCleanupSpec;
  apply: CapabilityApplySpec;
  irreversible: boolean;
  idempotency_key?: string;
  evidence?: CapabilityEvidenceSpec;
  file?: string;
}

export interface CapabilityLoadResult {
  capabilities: Map<string, CapabilitySpec>;
  errors: Array<{ file: string; errors: string[] }>;
}

export type WriteActionName = 'seed' | 'save' | 'invoke' | 'query' | 'cleanup' | 'goto' | 'login';

export interface ExpectRejectionSpec {
  status: number[];
  body_contains?: string;
}

export interface WritePlanStep {
  id: string;
  action: WriteActionName;
  capability?: string;
  input?: Record<string, unknown>;
  handle?: string;
  expect?: CapabilityCheckSpec;
  expect_rejection?: ExpectRejectionSpec;
  idempotency_key?: string;
  path?: string;
  url?: string;
}

export interface WritePlan {
  id: string;
  title: string;
  description?: string;
  read_only: false;
  environment?: string;
  scope?: string;
  approval_ref?: string;
  steps: WritePlanStep[];
  /** 独立清理阶段：主步骤结束后总是按声明顺序执行。 */
  cleanup_steps?: WritePlanStep[];
}

/** 写动作的清理上下文：中断后据此重新渲染清理/恢复请求并执行回读。 */
export interface WriteActionCleanupContext {
  capability: string;
  handle?: string;
  kind: 'cleanup' | 'restore';
  input: Record<string, unknown>;
  result: unknown;
  before?: { value: unknown; body: unknown; sensitive?: boolean };
  /** 写动作所在运行的标识，供恢复模板引用 run.id / run.short。 */
  run?: { id: string; short: string };
}

export interface WriteActionRecord {
  step_id: string;
  capability: string;
  operation: string;
  scope: string;
  effect: CapabilityEffect;
  /** 主写请求为 write；two_phase 的确认请求为 confirm，单独计入写次数。 */
  phase?: 'write' | 'confirm';
  method: string;
  url: string;
  status?: number;
  idempotency_key?: string;
  auth_ref: string;
  apply_mode: ApplyMode;
  /** 该动作是否为破坏性（不可逆）操作。 */
  destructive: boolean;
  at: string;
  readback: {
    passed: boolean;
    values: Record<string, unknown>;
  };
  cleanup_context?: WriteActionCleanupContext;
}

export interface CleanupRecord {
  handle: string;
  capability: string;
  kind: 'cleanup' | 'restore';
  method?: string;
  url?: string;
  status?: number;
  ok: boolean;
  message?: string;
  residue?: string;
  readback?: { passed: boolean; values?: Record<string, unknown>; message?: string };
  at: string;
}

export interface PostCleanupReadbackRecord {
  step_id: string;
  capability?: string;
  result: 'passed' | 'failed' | 'blocked';
  readback?: Record<string, unknown>;
  assertions?: AssertionResult[];
}

export interface WriteRunInfo {
  authorized: boolean;
  auth_ref: string | null;
  environment: string | null;
  scope: string | null;
  max_writes_per_run: number;
  writes: number;
  /** auto：运行结束自动清理/恢复；manual：同样自动执行，但结果需人工复核。 */
  rollback_mode: 'auto' | 'manual' | 'none';
  actions: WriteActionRecord[];
  cleanup: {
    ok: boolean;
    attempted: number;
    records: CleanupRecord[];
    residue: CleanupRecord[];
  };
  /** 清理阶段只读回读的结果汇总（跳过的回读不计入）。 */
  post_cleanup_readback?: PostCleanupReadbackRecord[];
}