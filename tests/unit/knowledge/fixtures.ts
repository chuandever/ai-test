import type {
  KnowledgeLessonDoc,
  KnowledgeMapDoc,
  KnowledgeProfileDoc,
  KnowledgeRecipeDoc,
} from '../../../src/knowledge/types.js';

export const T0 = '2026-12-25T08:00:00.000Z';
export const T1 = '2026-12-25T08:10:00.000Z';
export const T2 = '2026-12-25T08:20:00.000Z';

export function makeProfile(overrides: Partial<KnowledgeProfileDoc> = {}): KnowledgeProfileDoc {
  return {
    schema: 'aitest/knowledge-profile@1',
    profile_id: 'profile-1',
    name: '示例内容系统',
    language: 'zh-CN',
    version: 1,
    created_at: T0,
    updated_at: T0,
    scope: { in_scope: ['账号与登录'], out_of_scope: ['评论'] },
    environments: [
      {
        id: 'local',
        base_url: 'http://127.0.0.1:4173',
        allowed_hosts: ['127.0.0.1'],
        auth_refs: { username: 'env:AITEST_USER', password: 'env:AITEST_PASSWORD' },
      },
    ],
    roles: [{ role_id: 'role-guest', name: '访客' }],
    conventions: { delivery_formats: ['json', 'markdown'], default_autonomy: 'L1' },
    sources: [{ ref_id: 'src-1', kind: 'requirement', locator: 'req:REQ-1' }],
    validity: {
      version_ref: 'commit:abc1234',
      verified_at: T0,
      expires_at: '2027-01-24T08:00:00.000Z',
      verify_on_use: true,
    },
    ...overrides,
  };
}

export function makeMap(overrides: Partial<KnowledgeMapDoc> = {}): KnowledgeMapDoc {
  return {
    schema: 'aitest/knowledge-map@1',
    map_id: 'map-1',
    version_ref: 'commit:abc1234',
    verified_at: T0,
    updated_at: T0,
    source_task_id: 'task-origin',
    pages: [
      {
        page_id: 'pg-login',
        url_pattern: '/login',
        title: '登录',
        key_selectors: [{ selector: '#username', role: 'field' }],
        fields_summary: [
          { field_id: 'fld-user', label: '用户名', selector: '#username', control: 'input' },
        ],
        state: 'unknown',
      },
    ],
    nav_graph: {
      nodes: [
        {
          node_id: 'nav-login',
          page_id: 'pg-login',
          label: '登录',
          menu_path: [],
          selectors: ['#submit'],
          reachable_by: { kind: 'url' },
          verified: true,
        },
      ],
      edges: [],
    },
    recipe_ids: ['rcp-login'],
    stale: { is_stale: false, reasons: [] },
    sources: [{ ref_id: 'src-1', kind: 'runtime', locator: 'page:http://127.0.0.1:4173/login' }],
    ...overrides,
  };
}

export function makeRecipe(
  recipeId = 'rcp-login',
  overrides: Partial<KnowledgeRecipeDoc> = {},
): KnowledgeRecipeDoc {
  return {
    schema: 'aitest/knowledge-recipe@1',
    recipe_id: recipeId,
    title: '登录并进入主页',
    kind: 'login',
    version: 1,
    created_at: T0,
    updated_at: T0,
    verified_at: T0,
    version_ref: 'commit:abc1234',
    preconditions: [{ description: '本地环境可访问' }],
    steps: [
      { step_id: 's1', action: 'goto', url: '/login' },
      { step_id: 's2', action: 'fill', selector: '#username', value_ref: 'env:AITEST_USER' },
      { step_id: 's3', action: 'click', selector: '#submit' },
    ],
    postconditions: [{ description: '到达主页', url_contains: '/app' }],
    validity: {
      verify_on_use: true,
      version_ref: 'commit:abc1234',
      expires_at: '2027-01-24T08:00:00.000Z',
    },
    confidence: 'high',
    sources: [{ ref_id: 'src-1', kind: 'requirement', locator: 'req:REQ-1' }],
    tags: ['login'],
    ...overrides,
  };
}

export function makeLesson(
  lessonId = 'lsn-1',
  overrides: Partial<KnowledgeLessonDoc> = {},
): KnowledgeLessonDoc {
  return {
    schema: 'aitest/knowledge-lesson@1',
    lesson_id: lessonId,
    title: '未登录访问受限页面需同时断言 URL 与列表不可见',
    situation: '权限类用例只断言 URL 时可能误判',
    lesson: '同时断言最终 URL 与受限容器行数为 0',
    applies_to: {
      page_ids: ['pg-login'],
      rule_ids: ['rule-login-required'],
      test_point_kinds: ['permission'],
      task_goal_terms: ['权限'],
    },
    evidence_refs: ['runs/r1/result.json'],
    source_task_id: 'task-origin',
    created_at: T0,
    updated_at: T0,
    confidence: 'high',
    status: 'active',
    validity: {
      version_ref: 'commit:abc1234',
      verified_at: T0,
      verify_on_use: true,
    },
    usage_count: 0,
    ...overrides,
  };
}
