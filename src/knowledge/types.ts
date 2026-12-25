export const KNOWLEDGE_V1_RELATIVE_DIR = 'knowledge/v1';

export interface KnowledgeStaleInfo {
  is_stale: boolean;
  reasons: string[];
  marked_at?: string;
}

/** 最近一次复用前核验未通过（探针不可用/异常或探测期间被写入）；在重新核验通过前阻断复用。 */
export interface KnowledgeVerifyBlock {
  reasons: string[];
  blocked_at: string;
}

export interface KnowledgeProfileEnvironment {
  id: string;
  base_url: string;
  allowed_hosts: string[];
  auth_refs?: { username?: string; password?: string };
  notes?: string;
  [key: string]: unknown;
}

export interface KnowledgeProfileRole {
  role_id: string;
  name: string;
  description?: string;
  credential_refs?: { username?: string; password?: string };
  [key: string]: unknown;
}

export interface KnowledgeProfileDoc {
  schema: 'aitest/knowledge-profile@1';
  profile_id: string;
  name: string;
  description?: string;
  language: string;
  version: number;
  created_at: string;
  updated_at: string;
  scope: { in_scope: string[]; out_of_scope: string[] };
  environments: KnowledgeProfileEnvironment[];
  roles: KnowledgeProfileRole[];
  conventions: {
    delivery_formats: string[];
    default_autonomy?: 'L1' | 'L2' | 'L3';
    naming?: string;
    [key: string]: unknown;
  };
  sources: Array<Record<string, unknown>>;
  validity: {
    version_ref?: string;
    verified_at: string;
    expires_at?: string;
    verify_on_use: true;
  };
  [key: string]: unknown;
}

export interface KnowledgePageSelector {
  selector: string;
  role: string;
  note?: string;
}

export interface KnowledgeFieldSummary {
  field_id: string;
  label: string;
  selector: string;
  control: string;
}

export interface KnowledgeMapPage {
  page_id: string;
  url_pattern: string;
  title: string;
  menu_path?: string[];
  breadcrumbs?: string[];
  key_selectors: KnowledgePageSelector[];
  fields_summary: KnowledgeFieldSummary[];
  state: 'view' | 'edit' | 'unknown';
  disambiguator?: string;
  legacy_ref?: string;
  confidence?: 'high' | 'medium' | 'low';
  [key: string]: unknown;
}

export interface KnowledgeNavNode {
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
  [key: string]: unknown;
}

export interface KnowledgeNavEdge {
  edge_id: string;
  from_node_id: string;
  to_node_id: string;
  action: 'click' | 'hover' | 'goto' | 'recipe';
  label?: string;
  selector?: string;
  recipe_id?: string;
  verified: boolean;
  [key: string]: unknown;
}

export interface KnowledgeMapDoc {
  schema: 'aitest/knowledge-map@1';
  map_id: string;
  version_ref?: string;
  verified_at: string;
  updated_at: string;
  source_task_id?: string;
  pages: KnowledgeMapPage[];
  nav_graph: { nodes: KnowledgeNavNode[]; edges: KnowledgeNavEdge[] };
  recipe_ids: string[];
  stale: KnowledgeStaleInfo;
  verify_blocked?: KnowledgeVerifyBlock;
  sources: Array<Record<string, unknown>>;
  [key: string]: unknown;
}

export type KnowledgeRecipeKind =
  | 'navigation'
  | 'login'
  | 'setup'
  | 'data_prep'
  | 'cleanup'
  | 'verification';

export interface KnowledgeRecipeStep {
  step_id: string;
  action: string;
  selector?: string;
  text?: string;
  url?: string;
  value_ref?: string;
  expect_url_contains?: string;
  wait_selector?: string;
  optional?: boolean;
  [key: string]: unknown;
}

export interface KnowledgeRecipeDoc {
  schema: 'aitest/knowledge-recipe@1';
  recipe_id: string;
  title: string;
  kind: KnowledgeRecipeKind;
  version: number;
  created_at: string;
  updated_at: string;
  verified_at: string;
  source_task_id?: string;
  version_ref?: string;
  preconditions: Array<{ description: string; capability?: string; [key: string]: unknown }>;
  steps: KnowledgeRecipeStep[];
  postconditions: Array<{
    description: string;
    selector?: string;
    url_contains?: string;
    [key: string]: unknown;
  }>;
  cleanup_ref?: string;
  validity: { verify_on_use: true; version_ref?: string; expires_at?: string };
  confidence: 'high' | 'medium' | 'low';
  sources: Array<Record<string, unknown>>;
  tags: string[];
  stale?: KnowledgeStaleInfo;
  verify_blocked?: KnowledgeVerifyBlock;
  legacy_ref?: string;
  [key: string]: unknown;
}

export interface KnowledgeLessonDoc {
  schema: 'aitest/knowledge-lesson@1';
  lesson_id: string;
  title: string;
  situation: string;
  lesson: string;
  applies_to: {
    page_ids: string[];
    rule_ids: string[];
    test_point_kinds: string[];
    task_goal_terms: string[];
  };
  evidence_refs: string[];
  source_task_id: string;
  created_at: string;
  updated_at: string;
  confidence: 'high' | 'medium' | 'low';
  status: 'active' | 'stale' | 'retracted';
  validity: {
    version_ref?: string;
    verified_at?: string;
    expires_at?: string;
    verify_on_use: true;
  };
  usage_count: number;
  last_verified_at?: string;
  legacy_ref?: string;
  legacy_type?: string;
  legacy_source?: string;
  [key: string]: unknown;
}

export interface KnowledgeIndexDoc {
  schema: 'aitest/knowledge-index@1';
  version: number;
  updated_at: string;
  profile?: {
    profile_id?: string;
    name?: string;
    updated_at?: string;
    stale?: boolean;
  } | null;
  map?: {
    map_id?: string;
    verified_at?: string;
    stale?: boolean;
    page_count?: number;
  } | null;
  recipes: Array<{
    recipe_id: string;
    title: string;
    kind: KnowledgeRecipeKind;
    stale: boolean;
    version?: number;
  }>;
  lessons: Array<{
    lesson_id: string;
    title: string;
    status: KnowledgeLessonDoc['status'];
  }>;
  [key: string]: unknown;
}

export type KnowledgeImportResult =
  | 'imported'
  | 'skipped'
  | 'updated'
  | 'skipped_conflict'
  | 'error';

export interface KnowledgeImportSourceRecord {
  path: string;
  sha256: string;
  imported_at: string;
  target: string;
  result: KnowledgeImportResult;
  error?: string | null;
  /** 最近一次真正写入 v1 产物的时间；未写入的结果不刷新该字段。 */
  applied_at?: string | null;
  /** 最近一次写入的 v1 目标条目内容哈希（排除易变状态字段），用作人工修改的冲突基线。 */
  target_sha256?: string | null;
}

export interface KnowledgeImportStateDoc {
  schema: 'aitest/knowledge-import@1';
  updated_at: string;
  sources: KnowledgeImportSourceRecord[];
  [key: string]: unknown;
}

export interface KnowledgeStatusEntry {
  kind: 'profile' | 'map' | 'recipe' | 'lesson';
  id: string;
  title: string;
  stale: boolean;
  expired: boolean;
  updated_at?: string;
}

export interface KnowledgeStatusSummary {
  dir: string;
  files: {
    profile: boolean;
    map: boolean;
    recipes: boolean;
    lessons: boolean;
    index: boolean;
    import_state: boolean;
  };
  counts: {
    pages: number;
    nav_nodes: number;
    nav_edges: number;
    recipes: number;
    lessons: number;
    lessons_active: number;
    lessons_stale: number;
    lessons_retracted: number;
  };
  stale: {
    map: boolean;
    map_reasons: string[];
    recipes: string[];
    lessons: string[];
  };
  expired: {
    profile: boolean;
    map: boolean;
    recipes: string[];
    lessons: string[];
  };
  entries: KnowledgeStatusEntry[];
  total_entries: number;
  next_cursor: string | null;
}
