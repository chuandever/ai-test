import { describe, expect, it } from 'vitest';

import { validateWithSchema } from '../../../src/contracts/loader.js';
import type { InputBundle } from '../../../src/contracts/types.js';
import { buildSystemModel, normalizeQuestions, normalizeRecipes } from '../../../src/understand/modelBuilder.js';
import { computePageId } from '../../../src/understand/identityCard.js';
import { collectRuntimeEvidence, runtimePageSourceId } from '../../../src/understand/runtimeEvidence.js';
import { collectSourceEvidence } from '../../../src/understand/sourceEvidence.js';
import { validateSystemModel } from '../../../src/understand/modelValidator.js';

const NOW = new Date('2026-12-25T05:00:00.000Z');
const BASE = 'http://127.0.0.1:4173';
const LOGIN_URL = `${BASE}/login`;

function makeBundle(): InputBundle {
  return {
    schema: 'aitest/input-bundle@1',
    bundle_id: 'bundle-1a2b3c4d',
    created_at: NOW.toISOString(),
    project: { name: '示例内容系统', language: 'zh-CN', version_ref: 'commit:abc1234' },
    task: {
      goal: '验证登录与列表只读闭环',
      scope: { in_scope: ['登录'], out_of_scope: ['写操作'] },
      acceptance_criteria: [{ id: 'AC-1', text: '可登录' }],
      autonomy_level: 'L1',
      delivery: { formats: ['json', 'markdown'], language: 'zh-CN', include_evidence: true },
      execution_mode: 'readonly',
    },
    target: {
      environments: [{ id: 'local', base_url: BASE, allowed_hosts: ['127.0.0.1'] }],
    },
    materials: [
      {
        material_id: 'mat-001',
        kind: 'requirement',
        adapter: 'requirement-markdown',
        source: { kind: 'text', locator: 'req:REQ-001#L1-L12' },
        title: '需求摘录',
        content_ref: 'inputs/bundle-1a2b3c4d/materials/mat-001.md',
        extracted: { status: 'ok', text: '登录与列表需求', summary: '需求' },
        trust: 'untrusted',
        captured_at: NOW.toISOString(),
      },
      {
        material_id: 'mat-002',
        kind: 'ui_design',
        adapter: 'ui-design',
        source: { kind: 'text', locator: 'ui:login' },
        title: '设计稿',
        content_ref: 'inputs/bundle-1a2b3c4d/materials/mat-002.md',
        extracted: { status: 'degraded', summary: '仅保留原图' },
        trust: 'untrusted',
        captured_at: NOW.toISOString(),
      },
      {
        material_id: 'mat-003',
        kind: 'code_ref',
        adapter: 'code-ref',
        source: { kind: 'repo', locator: 'code:demo@abc1234' },
        title: '源码摘要',
        content_ref: 'inputs/bundle-1a2b3c4d/materials/mat-003.md',
        extracted: { status: 'ok', summary: '索引', text: 'routes: /login' },
        trust: 'untrusted',
        captured_at: NOW.toISOString(),
      },
    ],
    execution: { write_policy: { status: 'denied' }, capabilities_available: [] },
    gaps: [],
    assumptions: [],
    provenance: { built_by: 'aitest', tool_version: '1.0.0', source_hashes: [] },
  };
}

function brainPage(overrides: Record<string, unknown>): Record<string, unknown> {
  const pageId = String(overrides.page_id);
  const urlPattern = String(overrides.url_pattern ?? '/');
  return {
    page_id: pageId,
    title: '页面',
    url_pattern: urlPattern,
    url_examples: [],
    route_kind: 'static',
    menu_path: [],
    breadcrumbs: [],
    headings: [],
    identity_card: {
      page_id: pageId,
      url_pattern: urlPattern,
      title: '页面',
      breadcrumb_signature: '',
      menu_path_signature: '',
      key_selectors: [],
      field_signature_hash: 'e3b0c44298fc',
      state: 'unknown',
    },
    nav_node_ids: [],
    field_ids: [],
    interface_ids: [],
    rule_ids: [],
    capabilities: { can_read: true, can_write: false, write_ops: [] },
    status: 'observed',
    confidence: 'high',
    source_refs: ['src-req-1'],
    ...overrides,
  };
}

function makeBrainOutput(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const model: Record<string, unknown> = {
    schema: 'aitest/system-model@1',
    model_id: 'model-brain',
    built_at: NOW.toISOString(),
    language: 'zh-CN',
    system_name: '示例内容系统',
    version_ref: 'commit:abc1234',
    sources: [
      { ref_id: 'src-req-1', kind: 'requirement', locator: 'req:REQ-001#L1-L12', trust: 'untrusted' },
      { ref_id: 'src-page-login', kind: 'runtime', locator: `page:${LOGIN_URL}`, trust: 'verified' },
    ],
    roles: [
      {
        role_id: 'role-guest',
        name: '访客',
        permission_ids: ['perm-read'],
        entry_ids: ['entry-login'],
        source_refs: ['src-req-1'],
      },
    ],
    entries: [
      {
        entry_id: 'entry-login',
        role_id: 'role-guest',
        url: LOGIN_URL,
        auth_required: false,
        source_refs: ['src-page-login'],
      },
    ],
    pages: [
      brainPage({
        page_id: 'pg-login-brain',
        title: '登录',
        url_pattern: '/login',
        url_examples: [LOGIN_URL],
        route_kind: 'form',
        headings: ['登录'],
        nav_node_ids: ['nav-login-brain'],
        field_ids: ['fld-username-brain', 'fld-hidden'],
        interface_ids: ['if-login-brain'],
        rule_ids: ['rule-login'],
        state_id: 'state-login',
        identity_card: {
          page_id: 'pg-login-brain',
          url_pattern: '/login',
          title: '登录',
          breadcrumb_signature: '',
          menu_path_signature: '',
          key_selectors: [{ selector: '#username', role: 'field' }],
          field_signature_hash: 'h',
          state: 'view',
        },
        source_refs: ['src-req-1', 'src-page-login'],
      }),
      brainPage({
        page_id: 'pg-admin-brain',
        title: '管理',
        url_pattern: '/admin/users',
        url_examples: [`${BASE}/admin/users`],
        route_kind: 'list',
        menu_path: ['系统管理'],
        breadcrumbs: ['首页', '系统管理'],
        headings: ['管理'],
      }),
      brainPage({
        page_id: 'pg-ops-brain',
        title: '管理',
        url_pattern: '/ops/users',
        url_examples: [`${BASE}/ops/users`],
        route_kind: 'list',
        menu_path: ['运维'],
        breadcrumbs: ['首页', '运维'],
        headings: ['管理'],
      }),
    ],
    nav_graph: {
      nodes: [
        {
          node_id: 'nav-login-brain',
          page_id: 'pg-login-brain',
          label: '登录',
          menu_path: [],
          selectors: ['#submit'],
          reachable_by: { kind: 'url' },
          verified: true,
          last_verified_at: NOW.toISOString(),
        },
        {
          node_id: 'nav-list-brain',
          page_id: 'pg-admin-brain',
          label: '用户',
          menu_path: ['系统管理'],
          selectors: ['a[href="/admin/users"]'],
          reachable_by: { kind: 'menu_click' },
          verified: true,
        },
      ],
      edges: [
        {
          edge_id: 'edge-brain-matched',
          from_node_id: 'nav-login-brain',
          to_node_id: 'nav-login-brain',
          action: 'click',
          verified: true,
        },
        {
          edge_id: 'edge-brain-unverified',
          from_node_id: 'nav-list-brain',
          to_node_id: 'nav-login-brain',
          action: 'goto',
          verified: true,
        },
      ],
      recipe_ids: ['rcp-known'],
    },
    fields: [
      {
        field_id: 'fld-username-brain',
        page_id: 'pg-login-brain',
        label: '用户名',
        name: 'username',
        selector: '#username-brain',
        role: 'field',
        control: 'input',
        data_type: 'string',
        required: true,
        constraints: [{ kind: 'required', value: true, source_ref: 'src-req-1' }],
        sensitive: false,
        validation_messages: [{ text: '请输入用户名', trigger: 'submit', source_ref: 'src-req-1' }],
        source_refs: ['src-req-1', 'src-page-login'],
      },
      {
        field_id: 'fld-hidden',
        page_id: 'pg-login-brain',
        label: '隐藏字段',
        selector: '#hidden',
        role: 'field',
        control: 'input',
        data_type: 'string',
        required: false,
        constraints: [],
        sensitive: false,
        source_refs: ['src-req-1'],
      },
    ],
    interfaces: [
      {
        interface_id: 'if-login-brain',
        method: 'POST',
        path: '/login',
        purpose: 'auth',
        request_schema: { type: 'object' },
        called_from_page_ids: ['pg-login-brain'],
        source_refs: ['src-page-login'],
      },
      {
        interface_id: 'if-unused',
        method: 'GET',
        path: '/api/old',
        purpose: 'query',
        called_from_page_ids: ['pg-admin-brain'],
        source_refs: ['src-req-1'],
      },
    ],
    permissions: [
      {
        permission_id: 'perm-read',
        role_id: 'role-guest',
        resource: 'article',
        action: 'read',
        rule_text: '访客可读',
        enforced_at: 'both',
        source_refs: ['src-req-1'],
      },
    ],
    states: [
      {
        state_id: 'state-login',
        scope: 'page',
        name: '登录态',
        values: ['guest', 'user'],
        transitions: [
          { from: 'guest', to: 'user', trigger: '登录', permission_id: 'perm-read', source_ref: 'src-req-1' },
        ],
        page_ids: ['pg-login-brain'],
        source_refs: ['src-req-1'],
      },
    ],
    rules: [
      {
        rule_id: 'rule-login',
        statement: '用户名必填',
        type: 'validation',
        scope: { page_id: 'pg-login-brain', field_id: 'fld-username-brain', interface_id: 'if-login-brain' },
        testable: true,
        expected_observable: 'dom',
        source_refs: ['src-req-1'],
        confidence: 'high',
        status: 'observed',
      },
      {
        rule_id: 'rule-ghost',
        statement: '孤立规则',
        type: 'behavior',
        scope: { page_id: 'pg-unknown', field_id: 'fld-missing', interface_id: 'if-missing' },
        testable: false,
        source_refs: ['src-req-1'],
        confidence: 'medium',
        status: 'inferred',
      },
      {
        rule_id: 'rule-field-missing',
        statement: '字段规则',
        type: 'validation',
        scope: { page_id: 'pg-login-brain', field_id: 'fld-missing' },
        testable: true,
        source_refs: ['src-req-1'],
        confidence: 'medium',
        status: 'inferred',
      },
    ],
    risks: [
      {
        risk_id: 'risk-1',
        title: '标题边界',
        area: '表单',
        likelihood: 3,
        impact: 3,
        score: 9,
        rationale: '需求明确规定长度',
        source_refs: ['src-req-1'],
      },
    ],
    conflicts: [],
    unknowns: [
      {
        unknown_id: 'unk-brain',
        topic: '拦截层级',
        question: '前端隐藏还是接口 403？',
        blocking: false,
        impact: '证据类型',
        suggested_action: '两者都断言',
      },
    ],
    gaps: [],
    coverage: { material_ids_used: ['mat-001'], material_ids_unmodeled: [] },
  };
  return {
    system_model: model,
    gaps: [],
    questions: [],
    navigation_recipes: [],
    ...overrides,
  };
}

function makeRuntime(overrides: Record<string, unknown> = {}) {
  return collectRuntimeEvidence(
    {
      kind: 'observation',
      baseUrl: BASE,
      observation: {
        pages: [
          {
            url: LOGIN_URL,
            title: '登录页',
            headings: ['登录'],
            form_fields: [
              { label: '用户名', name: 'username', selector: '#username', control: 'input', role: 'field' },
              { label: '密码', name: 'password', selector: '#password', control: 'input', role: 'field' },
            ],
            tables: [],
            links: [],
            requests: [
              { method: 'GET', url: `${BASE}/api/items?page=1`, resource_type: 'xhr', status: 200, at: NOW.toISOString() },
              { method: 'GET', url: `${BASE}/api/items/123`, resource_type: 'xhr', status: 200, at: NOW.toISOString() },
              { method: 'POST', url: `${BASE}/api/items`, resource_type: 'xhr', status: 201, at: NOW.toISOString() },
              { method: 'PUT', url: `${BASE}/api/items/123`, resource_type: 'xhr', status: 200, at: NOW.toISOString() },
              { method: 'DELETE', url: `${BASE}/api/items/123`, resource_type: 'xhr', status: 204, at: NOW.toISOString() },
              { method: 'GET', url: `${BASE}/assets/app.js`, resource_type: 'script', status: 200, at: NOW.toISOString() },
            ],
          },
        ],
        nav_items: [
          {
            label: '登录',
            href: LOGIN_URL,
            page_url: LOGIN_URL,
            menu_path: [],
            selectors: ['#submit'],
            reachable_by: 'url',
            verified: true,
          },
        ],
        nav_edges: [],
        ...overrides,
      },
    },
    { now: NOW },
  );
}

describe('buildSystemModel 合并与确定性校验', () => {
  it('运行时事实优先、页面 ID 重算与引用重写、冲突与覆盖记录', () => {
    const bundle = makeBundle();
    const runtime = makeRuntime();
    const sourceEvidence = collectSourceEvidence(undefined, { now: NOW });
    const brainOutput = makeBrainOutput({
      gaps: [{ code: 'brain_gap', severity: 'degrading', area: 'requirement', message: 'Brain 缺口', impact: '影响理解' }],
      questions: [{ question_id: 'q-1', topic: '主题', question: '问题', options: ['a'], blocking: false, ask_at: 'task' }],
      navigation_recipes: [{ recipe_id: 'rcp-new', title: '新配方' }, { title: '无 ID 配方' }],
    });
    const result = buildSystemModel({
      bundle,
      brainOutput,
      runtime,
      sourceEvidence,
      now: NOW,
      language: 'zh-CN',
      recipeIds: new Set(['rcp-known']),
      extraGaps: [{ code: 'extra_gap', severity: 'info', area: 'code', message: '额外缺口', impact: '无' }],
    });
    expect(result.errors).toEqual([]);
    expect(validateWithSchema('system-model', result.model).errors).toEqual([]);
    const loginPageId = computePageId({ url: LOGIN_URL, baseUrl: BASE, menuPath: [] });
    const model = result.model;
    const loginPage = model.pages.find((page) => page.page_id === loginPageId);
    expect(loginPage).toBeDefined();
    expect(loginPage?.title).toBe('登录页');
    expect(loginPage?.status).toBe('observed');
    expect(loginPage?.confidence).toBe('high');
    expect(loginPage?.route_kind).toBe('form');
    expect(loginPage?.identity_card.page_id).toBe(loginPageId);
    expect(loginPage?.identity_card.disambiguator).toBeUndefined();
    expect(model.sources.some((source) => source.ref_id === 'src-req-1')).toBe(true);
    expect(model.sources.filter((source) => source.locator === 'req:REQ-001#L1-L12')).toHaveLength(1);
    expect(model.sources.some((source) => source.locator === `page:${LOGIN_URL}`)).toBe(true);
    expect(model.sources.some((source) => source.locator === 'ui:login')).toBe(true);
    expect(model.sources.some((source) => source.locator === 'code:demo@abc1234')).toBe(true);
    expect(model.sources.some((source) => source.ref_id === runtimePageSourceId(LOGIN_URL))).toBe(false);

    const fieldsForPage = model.fields.filter((field) => field.page_id === loginPageId);
    expect(fieldsForPage).toHaveLength(3);
    const username = fieldsForPage.find((field) => field.name === 'username');
    expect(username?.selector).toBe('#username');
    expect(username?.constraints).toEqual([{ kind: 'required', value: true, source_ref: 'src-req-1' }]);
    expect(username?.validation_messages).toHaveLength(1);
    expect(username?.field_id).toMatch(/^fld-username-/);
    const password = fieldsForPage.find((field) => field.name === 'password');
    expect(password?.sensitive).toBe(true);
    expect(password?.control).toBe('input');
    expect(fieldsForPage.some((field) => field.field_id === 'fld-hidden')).toBe(true);
    expect(loginPage?.field_ids).toEqual(fieldsForPage.map((field) => field.field_id));

    const loginRule = model.rules.find((rule) => rule.rule_id === 'rule-login');
    expect(loginRule?.scope).toMatchObject({
      page_id: loginPageId,
      field_id: username?.field_id,
      interface_id: 'if-login-brain',
    });
    expect(model.rules.some((rule) => rule.rule_id === 'rule-ghost')).toBe(false);
    const fieldMissingRule = model.rules.find((rule) => rule.rule_id === 'rule-field-missing');
    expect(fieldMissingRule?.scope).toEqual({ page_id: loginPageId });
    expect(loginPage?.rule_ids).toEqual(expect.arrayContaining(['rule-login', 'rule-field-missing']));

    const loginInterface = model.interfaces.find((item) => item.interface_id === 'if-login-brain');
    expect(loginInterface?.called_from_page_ids).toEqual([loginPageId]);
    expect(loginInterface?.request_schema).toEqual({ type: 'object' });
    const apiItems = model.interfaces.find((item) => item.method === 'GET' && item.path === '/api/items');
    expect(apiItems).toBeDefined();
    expect(apiItems?.purpose).toBe('query');
    expect(apiItems?.called_from_page_ids).toEqual([loginPageId]);
    expect(model.interfaces.some((item) => item.path === '/api/items/:id' && item.method === 'GET')).toBe(true);
    expect(model.interfaces.some((item) => item.method === 'POST' && item.path === '/api/items')).toBe(true);
    expect(model.interfaces.some((item) => item.method === 'PUT' && item.path === '/api/items/:id')).toBe(true);
    expect(model.interfaces.some((item) => item.method === 'DELETE' && item.path === '/api/items/:id')).toBe(true);
    expect(model.interfaces.some((item) => String(item.path).endsWith('.js'))).toBe(false);
    expect(loginPage?.interface_ids).toEqual(
      expect.arrayContaining(['if-login-brain', apiItems?.interface_id]),
    );

    const navLogin = model.nav_graph.nodes.find((node) => node.node_id === 'nav-login-brain');
    expect(navLogin?.verified).toBe(true);
    expect(navLogin?.page_id).toBe(loginPageId);
    expect(navLogin?.selectors).toEqual(['#submit']);
    expect(navLogin?.last_verified_at).toBeDefined();
    const navUnverified = model.nav_graph.nodes.find((node) => node.node_id === 'nav-list-brain');
    expect(navUnverified?.verified).toBe(false);
    expect(navUnverified?.page_id).toMatch(/^pg-users-/);
    expect(model.nav_graph.edges.every((edge) => edge.verified === false)).toBe(true);
    expect(model.nav_graph.recipe_ids).toEqual(
      expect.arrayContaining(['rcp-known', 'rcp-new']),
    );

    const adminPage = model.pages.find((page) => page.menu_path.includes('系统管理'));
    const opsPage = model.pages.find((page) => page.menu_path.includes('运维'));
    expect(adminPage?.page_id).not.toBe(opsPage?.page_id);
    expect(adminPage?.status).toBe('inferred');
    expect(adminPage?.confidence).toBe('medium');
    expect(adminPage?.identity_card.disambiguator).toContain('系统管理');
    expect(opsPage?.identity_card.disambiguator).toContain('运维');

    const state = model.states[0] as Record<string, unknown>;
    expect(state.page_ids).toEqual([loginPageId]);
    expect(loginPage?.state_id).toBe('state-login');
    expect(model.roles).toHaveLength(1);
    expect(model.entries).toHaveLength(1);
    expect(model.permissions).toHaveLength(1);
    expect(model.risks).toHaveLength(1);
    expect(model.unknowns.some((item) => item.unknown_id === 'unk-brain')).toBe(true);

    const conflictTopics = model.conflicts.map((item) => item.topic as string);
    expect(conflictTopics).toEqual(
      expect.arrayContaining([`页面标题不一致：${loginPageId}`, '字段选择器不一致：用户名']),
    );
    const titleConflict = model.conflicts.find((item) => item.topic === `页面标题不一致：${loginPageId}`);
    expect(titleConflict?.resolution).toBe('unresolved');
    expect((titleConflict?.claims as Array<{ source_ref: string }>).map((claim) => claim.source_ref)).toEqual(
      expect.arrayContaining(['src-page-login', 'src-req-1']),
    );

    expect(model.coverage).toEqual({
      material_ids_used: ['mat-001'],
      material_ids_unmodeled: ['mat-002', 'mat-003'],
    });
    const gapCodes = result.gaps.map((gap) => gap.code);
    expect(gapCodes).toEqual(expect.arrayContaining(['brain_gap', 'extra_gap', 'page_not_observed']));
    expect(new Set(result.gaps.map((gap) => gap.gap_id)).size).toBe(result.gaps.length);
    expect(result.questions).toHaveLength(1);
    expect(result.navigationRecipes).toHaveLength(2);
    expect(result.navigationRecipes[1]?.recipe_id).toMatch(/^rcp-[0-9a-f]{8}$/);
    expect(result.warnings.some((warning) => warning.includes('rule-ghost'))).toBe(true);
    expect(result.warnings.some((warning) => warning.includes('字段引用不存在'))).toBe(true);
    expect(result.reasonCode).toBe('model_invalid');
    expect(validateSystemModel(model, {
      recipeIds: new Set(['rcp-known', 'rcp-new', ...result.navigationRecipes.map((r) => String(r.recipe_id))]),
      knownMaterialIds: new Set(['mat-001', 'mat-002', 'mat-003']),
    }).valid).toBe(true);
    expect(loginRule).toBeDefined();
  });

  it('无运行时页面时补充未知与缺口，未知配方产生校验错误', () => {
    const bundle = makeBundle();
    const emptyRuntime = collectRuntimeEvidence(
      { kind: 'observation', observation: { pages: [] } },
      { now: NOW },
    );
    const output = makeBrainOutput({
      gaps: ['bad-gap', { code: 'x' }, { code: 'valid_gap', severity: 'info', area: 'design', message: '缺口', impact: 'i', gap_id: 'gap-custom' }],
    });
    const result = buildSystemModel({
      bundle,
      brainOutput: output,
      runtime: emptyRuntime,
      sourceEvidence: collectSourceEvidence(undefined, { now: NOW }),
      now: NOW,
    });
    expect(result.model.unknowns.some((item) => item.topic === '运行时观察缺失')).toBe(true);
    expect(result.gaps.map((gap) => gap.code)).toEqual(
      expect.arrayContaining(['exploration_unavailable', 'valid_gap', 'page_not_observed', 'source_index_unavailable']),
    );
    expect(result.gaps.find((gap) => gap.code === 'valid_gap')?.gap_id).toBe('gap-custom');
    const pages = result.model.pages;
    expect(pages.every((page) => page.status === 'inferred')).toBe(true);
    expect(result.errors).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'model_unknown_ref' })]));

    const badRecipe = makeBrainOutput();
    (badRecipe.system_model as Record<string, unknown>).nav_graph = {
      ...((badRecipe.system_model as Record<string, unknown>).nav_graph as Record<string, unknown>),
      recipe_ids: ['rcp-unknown'],
    };
    const badResult = buildSystemModel({
      bundle,
      brainOutput: badRecipe,
      runtime: makeRuntime(),
      sourceEvidence: collectSourceEvidence(undefined, { now: NOW }),
      now: NOW,
    });
    expect(badResult.errors.some((error) => error.code === 'model_unknown_ref')).toBe(true);
  });

  it('非对象输入、重复来源与非规范字段被安全归一', () => {
    const bundle = makeBundle();
    const runtime = makeRuntime();
    const output = {
      system_model: {
        sources: [
          { ref_id: 'src-req-1', kind: 'requirement', locator: 'req:REQ-001#L1-L12' },
          { ref_id: 'src-req-1', kind: 'requirement', locator: 'req:OTHER' },
        ],
        pages: [
          brainPage({
            page_id: 'pg-raw',
            url_pattern: '/raw',
            title: '原始页',
            route_kind: 'weird',
            status: 'weird',
            confidence: 'weird',
            headings: 'not-array',
          }),
        ],
        fields: [
          { field_id: 'fld-raw', page_id: 'pg-raw', label: '原始字段' },
          { field_id: 'fld-drop', page_id: 'pg-missing', label: '丢失页面' },
          { field_id: 'fld-raw', page_id: 'pg-raw', label: '重复字段' },
        ],
        interfaces: [
          { interface_id: 'if-raw', method: 'TRACE', path: '', purpose: 'weird', called_from_page_ids: ['pg-raw', 'pg-missing'], source_refs: ['src-req-1'] },
        ],
        rules: [
          { rule_id: 'rule-raw', statement: '', type: 'weird', scope: null, testable: 'yes', source_refs: ['src-req-1'], confidence: 'weird', status: 'weird' },
        ],
        permissions: [{ permission_id: 'perm-raw', action: 'weird', enforced_at: 'weird', resource: 'r', rule_text: 't', source_refs: ['src-req-1'] }],
        states: [{ state_id: 'state-raw', scope: 'weird', name: '状态', values: [], transitions: [], page_ids: ['pg-raw'], source_refs: ['src-req-1'] }],
        risks: [],
        conflicts: [],
        unknowns: [],
        gaps: [],
        nav_graph: {
          nodes: [
            { node_id: 'nav-raw', page_id: 'pg-raw', label: '原始', menu_path: [], selectors: [], reachable_by: { kind: 'weird' }, verified: true },
            { node_id: 'nav-drop', page_id: 'pg-missing', label: '丢', menu_path: [], selectors: [], reachable_by: { kind: 'url' }, verified: true },
          ],
          edges: [
            { edge_id: 'edge-raw', from_node_id: 'nav-raw', to_node_id: 'nav-raw', action: 'weird', verified: true },
            { edge_id: 'edge-drop', from_node_id: 'nav-missing', to_node_id: 'nav-raw', action: 'click', verified: true },
          ],
          recipe_ids: [],
        },
        coverage: { material_ids_used: 'bad', material_ids_unmodeled: [] },
      },
      gaps: [],
      questions: [],
      navigation_recipes: [],
    };
    const result = buildSystemModel({
      bundle,
      brainOutput: output,
      runtime,
      sourceEvidence: collectSourceEvidence(undefined, { now: NOW }),
      now: NOW,
    });
    expect(result.model.sources.some((source) => source.locator === 'req:OTHER')).toBe(true);
    const rawPage = result.model.pages.find((page) => page.url_pattern === '/raw');
    expect(rawPage?.status).toBe('inferred');
    expect(rawPage?.confidence).toBe('low');
    expect(rawPage?.route_kind).toBe('form');
    expect(rawPage?.headings).toEqual([]);
    expect(result.model.fields.filter((field) => field.page_id === rawPage?.page_id)).toHaveLength(2);
    expect(result.model.interfaces[0]?.method).toBe('GET');
    expect(result.model.interfaces[0]?.purpose).toBe('other');
    expect(result.model.permissions[0]?.action).toBe('other');
    expect(result.model.rules[0]?.scope).toEqual({});
    expect(result.model.nav_graph.nodes.some((node) => node.node_id === 'nav-drop')).toBe(false);
    expect(result.model.nav_graph.edges.some((edge) => edge.edge_id === 'edge-raw')).toBe(true);
    expect(result.model.nav_graph.edges.some((edge) => edge.edge_id === 'edge-drop')).toBe(false);
    expect(result.warnings.length).toBeGreaterThan(0);

    const empty = buildSystemModel({
      bundle,
      brainOutput: { system_model: 'bad', gaps: [], questions: [], navigation_recipes: [] },
      runtime,
      sourceEvidence: collectSourceEvidence(undefined, { now: NOW }),
      now: NOW,
    });
    expect(empty.model.schema).toBe('aitest/system-model@1');
    expect(empty.model.pages.length).toBeGreaterThanOrEqual(1);
  });
});

describe('normalizeQuestions / normalizeRecipes', () => {
  it('补齐问题默认值与配方 ID', () => {
    const questions = normalizeQuestions([
      { topic: '主题', question: '问题？', blocking: 'yes', ask_at: 'invalid', options: 'bad' },
      { question_id: 'q-x', topic: 'T', question: 'Q', options: ['opt'], blocking: true, ask_at: 'resume', answer: '有' },
      null,
    ]);
    expect(questions).toHaveLength(2);
    expect(questions[0]?.question_id).toMatch(/^q-[0-9a-f]{8}$/);
    expect(questions[0]?.blocking).toBe(false);
    expect(questions[0]?.ask_at).toBe('task');
    expect(questions[0]?.options).toEqual([]);
    expect(questions[1]?.ask_at).toBe('resume');
    const recipes = normalizeRecipes([
      { recipe_id: 'rcp-1', title: 'a' },
      { recipe_id: 'rcp-1', title: 'dup' },
      { title: '无 ID' },
      'bad',
    ]);
    expect(recipes).toHaveLength(2);
    expect(recipes[1]?.recipe_id).toMatch(/^rcp-[0-9a-f]{8}$/);
  });
});

describe('buildSystemModel 运行时多页合并与导航补充', () => {
  it('同模式多 URL 合并、父子导航、运行时边与接口复用', () => {
    const bundle = makeBundle();
    const itemsUrl = `${BASE}/app/items`;
    const detail1 = `${BASE}/app/items/1`;
    const detail2 = `${BASE}/app/items/2`;
    const homeUrl = `${BASE}/app`;
    const runtime = collectRuntimeEvidence(
      {
        kind: 'observation',
        baseUrl: BASE,
        observation: {
          pages: [
            {
              url: homeUrl,
              title: '首页',
              headings: ['首页'],
              nav_items: [],
              tables: [],
              links: [{ text: '示例列表', href: '/app/items' }],
            },
            {
              url: itemsUrl,
              title: '示例列表',
              headings: ['示例列表'],
              menu_path: ['示例列表'],
              form_fields: [{ label: '搜索', name: 'q', selector: '#q', control: 'input', role: 'search' }],
              tables: [{ headers: ['编号', '名称'], rowCount: 2 }],
              requests: [
                { method: 'GET', url: `${BASE}/api/old`, resource_type: 'xhr', status: 200, at: NOW.toISOString() },
                { method: 'GET', url: `${BASE}/api/old`, resource_type: 'xhr', status: 200, at: NOW.toISOString() },
                { method: 'TRACE', url: `${BASE}/api/trace`, resource_type: 'xhr', status: 405, at: NOW.toISOString() },
                { method: 'GET', url: '/api/relative', resource_type: 'xhr', status: 200, at: NOW.toISOString() },
              ],
            },
            {
              url: detail1,
              title: '记录详情',
              headings: ['记录详情'],
              menu_path: ['示例列表'],
              requests: [{ method: 'GET', url: detail1, resource_type: 'document', status: 200, at: NOW.toISOString() }],
            },
            {
              url: detail2,
              title: '另一详情',
              headings: ['另一详情'],
              menu_path: ['示例列表'],
              form_fields: [{ label: '备注', name: 'note', selector: '#note', control: 'textarea' }],
            },
          ],
          nav_items: [
            { label: '首页', href: homeUrl, page_url: homeUrl, menu_path: [], selectors: ['a[href="/app"]'], reachable_by: 'url' },
            {
              label: '示例列表',
              href: itemsUrl,
              page_url: itemsUrl,
              menu_path: ['示例列表'],
              selectors: ['a[href="/app/items"]'],
              parent_label: '首页',
              reachable_by: 'menu_click',
            },
            {
              label: '详情',
              href: detail1,
              page_url: detail1,
              menu_path: ['示例列表'],
              parent_label: '不存在的父项',
              reachable_by: 'menu_click',
            },
          ],
          nav_edges: [
            { from_url: homeUrl, to_url: itemsUrl, action: 'click', label: '示例列表', selector: 'a[href="/app/items"]', verified: true },
            { from_url: homeUrl, to_url: itemsUrl, action: 'click', label: '示例列表', selector: 'a[href="/app/items"]', verified: true },
            { from_url: itemsUrl, to_url: detail1, action: 'click', label: '详情', selector: 'a[href="/app/items/1"]', verified: true },
            { from_url: `${BASE}/unknown`, to_url: itemsUrl, action: 'click', label: '未知', verified: true },
          ],
        } as never,
      },
      { now: NOW },
    );
    const brainOutput = makeBrainOutput();
    const model = brainOutput.system_model as Record<string, unknown>;
    const navGraph = model.nav_graph as Record<string, unknown>;
    navGraph.nodes = [
      ...(navGraph.nodes as unknown[]),
      { node_id: 'nav-login-brain', page_id: 'pg-login-brain', label: '重复节点', menu_path: [], selectors: [], reachable_by: { kind: 'url' }, verified: true },
      { node_id: 'nav-orphan', page_id: 'pg-ghost', label: '孤儿', menu_path: [], selectors: [], reachable_by: { kind: 'url' }, verified: true },
    ];
    (model.pages as unknown[]).push(
      brainPage({
        page_id: 'pg-nosrc',
        url_pattern: '/nosrc',
        title: '无来源页',
        confidence: 'medium',
        status: 'inferred',
        state_id: 'state-missing',
        source_refs: [],
      }),
      {
        title: '缺 ID 页',
        url_pattern: '/noid',
        url_examples: [],
        route_kind: 'other',
        menu_path: [],
        breadcrumbs: [],
        headings: [],
        identity_card: {
          page_id: 'pg-ignored',
          url_pattern: '/noid',
          title: '缺 ID 页',
          breadcrumb_signature: '',
          menu_path_signature: '',
          key_selectors: [],
          field_signature_hash: 'e3b0c44298fc',
          state: 'unknown',
        },
        nav_node_ids: [],
        field_ids: [],
        interface_ids: [],
        rule_ids: [],
        capabilities: { can_read: true, can_write: false, write_ops: [] },
        status: 'inferred',
        confidence: 'low',
        source_refs: ['src-req-1'],
      },
    );
    (model.interfaces as unknown[]).push(
      {
        interface_id: 'if-login-brain',
        method: 'GET',
        path: '/duplicate-id',
        purpose: 'query',
        called_from_page_ids: ['pg-nosrc'],
        source_refs: ['src-req-1'],
      },
    );
    (model.rules as unknown[]).push(
      {
        rule_id: 'rule-login',
        statement: '重复规则',
        type: 'behavior',
        scope: { page_id: 'pg-nosrc' },
        testable: true,
        source_refs: ['src-req-1'],
        confidence: 'low',
        status: 'inferred',
      },
    );
    const result = buildSystemModel({
      bundle,
      brainOutput,
      runtime,
      sourceEvidence: collectSourceEvidence(undefined, { now: NOW }),
      now: NOW,
      recipeIds: new Set(['rcp-known']),
    });
    const pages = result.model.pages;
    const itemsPage = pages.find((page) => page.url_pattern === '/app/items');
    expect(itemsPage?.title).toBe('示例列表');
    expect(itemsPage?.route_kind).toBe('list');
    expect(itemsPage?.field_ids).toHaveLength(1);
    expect(itemsPage?.identity_card.disambiguator).toBeUndefined();
    const detailPage = pages.find((page) => page.url_pattern === '/app/items/:id');
    expect(detailPage?.title).toBe('记录详情');
    expect(detailPage?.url_examples).toEqual(expect.arrayContaining([detail1, detail2]));
    expect(detailPage?.field_ids).toHaveLength(1);
    const nosrc = pages.find((page) => page.url_pattern === '/nosrc');
    expect(nosrc?.confidence).toBe('low');
    expect(nosrc?.state_id).toBeUndefined();
    expect(nosrc?.source_refs.length).toBeGreaterThan(0);
    expect(pages.some((page) => page.title === '缺 ID 页')).toBe(true);
    const homeNode = result.model.nav_graph.nodes.find((node) => node.label === '首页');
    const itemsNode = result.model.nav_graph.nodes.find((node) => node.label === '示例列表');
    const detailNode = result.model.nav_graph.nodes.find((node) => node.label === '详情' && node.page_id === detailPage?.page_id);
    expect(itemsNode?.parent_node_id).toBe(homeNode?.node_id);
    expect(detailNode?.node_id).toBeDefined();
    expect(result.model.nav_graph.nodes.filter((node) => node.label === '重复节点')).toHaveLength(1);
    const runtimeEdges = result.model.nav_graph.edges.filter((edge) => edge.selector === 'a[href="/app/items"]');
    expect(runtimeEdges).toHaveLength(1);
    expect(runtimeEdges[0]?.verified).toBe(true);
    expect(result.model.nav_graph.edges.some((edge) => edge.label === '详情' && edge.verified === true)).toBe(true);
    const oldInterface = result.model.interfaces.find((item) => item.path === '/api/old');
    expect(oldInterface?.called_from_page_ids).toEqual(
      expect.arrayContaining([itemsPage?.page_id]),
    );
    expect(result.model.interfaces.filter((item) => item.path === '/api/old')).toHaveLength(1);
    expect(result.model.interfaces.some((item) => item.path === '/api/relative')).toBe(true);
    expect(result.model.interfaces.some((item) => item.path === '/api/trace')).toBe(false);
    expect(result.model.interfaces.some((item) => item.path === '/duplicate-id')).toBe(true);
    expect(new Set(result.model.interfaces.map((item) => item.interface_id)).size).toBe(
      result.model.interfaces.length,
    );
    expect(result.model.rules.some((rule) => rule.statement === '重复规则')).toBe(true);
    expect(new Set(result.model.rules.map((rule) => rule.rule_id)).size).toBe(result.model.rules.length);
    expect(result.model.nav_graph.nodes.some((node) => node.node_id === 'nav-orphan')).toBe(false);
  });

  it('已存在运行时未知项时不重复追加，空补充与缺省字段安全处理', () => {
    const bundle = makeBundle();
    const emptyRuntime = collectRuntimeEvidence({ kind: 'observation', observation: { pages: [] } }, { now: NOW });
    const output = makeBrainOutput();
    (output.system_model as Record<string, unknown>).unknowns = [
      {
        unknown_id: 'unk-existing',
        topic: '运行时观察缺失',
        question: '是否继续？',
        blocking: false,
        impact: '影响',
        suggested_action: '探索',
      },
      {
        unknown_id: 'unk-medium',
        topic: '其它未知',
        question: '？',
        blocking: false,
        impact: '影响',
        suggested_action: '确认',
      },
    ];
    const result = buildSystemModel({
      bundle,
      brainOutput: output,
      runtime: emptyRuntime,
      sourceEvidence: collectSourceEvidence(undefined, { now: NOW }),
      now: NOW,
      recipeIds: new Set(['rcp-known']),
      extraGaps: [{ code: 'blank', severity: 'info', area: 'environment', message: 'message', impact: '' }],
    });
    expect(result.model.unknowns.filter((item) => item.topic === '运行时观察缺失')).toHaveLength(1);
    expect(result.gaps.some((gap) => gap.code === 'blank')).toBe(true);
    expect(result.errors.some((error) => error.code === 'model_unknown_ref')).toBe(false);
  });
});

describe('buildSystemModel 导航验证语义与页面身份证保留', () => {
  it('运行时显式 verified=false 不会被 Brain 提议洗白为已验', () => {
    const bundle = makeBundle();
    const sourceEvidence = collectSourceEvidence(undefined, { now: NOW });
    const unverifiedNode = makeRuntime({
      nav_items: [
        {
          label: '登录',
          href: LOGIN_URL,
          page_url: LOGIN_URL,
          menu_path: [],
          selectors: ['#submit'],
          reachable_by: 'url',
          verified: false,
        },
      ],
    });
    const matched = buildSystemModel({
      bundle,
      brainOutput: makeBrainOutput(),
      runtime: unverifiedNode,
      sourceEvidence,
      now: NOW,
      recipeIds: new Set(['rcp-known']),
    });
    const brainMatchedNode = matched.model.nav_graph.nodes.find((node) => node.node_id === 'nav-login-brain');
    expect(brainMatchedNode?.verified).toBe(false);
    expect(brainMatchedNode?.last_verified_at).toBeUndefined();

    const noBrainNodes = makeBrainOutput();
    (noBrainNodes.system_model as Record<string, unknown>).nav_graph = {
      nodes: [],
      edges: [],
      recipe_ids: [],
    };
    const created = buildSystemModel({
      bundle,
      brainOutput: noBrainNodes,
      runtime: unverifiedNode,
      sourceEvidence,
      now: NOW,
    });
    const runtimeNode = created.model.nav_graph.nodes.find((node) => node.page_id.startsWith('pg-login-'));
    expect(runtimeNode?.verified).toBe(false);
    expect(runtimeNode?.last_verified_at).toBeUndefined();

    const brainEdgeOutput = makeBrainOutput();
    const runtimeUnverifiedEdge = makeRuntime({
      nav_edges: [
        {
          from_url: LOGIN_URL,
          to_url: LOGIN_URL,
          action: 'click',
          label: '登录',
          selector: '#submit',
          verified: false,
        },
      ],
    });
    const edgeResult = buildSystemModel({
      bundle,
      brainOutput: brainEdgeOutput,
      runtime: runtimeUnverifiedEdge,
      sourceEvidence,
      now: NOW,
      recipeIds: new Set(['rcp-known']),
    });
    const clickEdges = edgeResult.model.nav_graph.edges.filter((edge) => edge.action === 'click');
    expect(clickEdges).toHaveLength(1);
    expect(clickEdges[0]?.verified).toBe(false);
    expect(edgeResult.model.nav_graph.edges.some((edge) => edge.verified === false)).toBe(true);
  });

  it('运行时 verified=true 的边保持已验证，重复未验证边不提升', () => {
    const bundle = makeBundle();
    const sourceEvidence = collectSourceEvidence(undefined, { now: NOW });
    const verifiedEdge = makeRuntime({
      nav_edges: [
        {
          from_url: LOGIN_URL,
          to_url: LOGIN_URL,
          action: 'click',
          label: '登录',
          selector: '#submit',
          verified: true,
        },
        {
          from_url: LOGIN_URL,
          to_url: LOGIN_URL,
          action: 'click',
          label: '登录',
          selector: '#submit',
          verified: false,
        },
      ],
    });
    const result = buildSystemModel({
      bundle,
      brainOutput: makeBrainOutput(),
      runtime: verifiedEdge,
      sourceEvidence,
      now: NOW,
      recipeIds: new Set(['rcp-known']),
    });
    const clickEdges = result.model.nav_graph.edges.filter((edge) => edge.action === 'click');
    expect(clickEdges).toHaveLength(1);
    expect(clickEdges[0]?.verified).toBe(true);

    const duplicateUnverified = makeRuntime({
      nav_edges: [
        { from_url: LOGIN_URL, to_url: LOGIN_URL, action: 'click', verified: false },
        { from_url: LOGIN_URL, to_url: LOGIN_URL, action: 'click', verified: false },
      ],
    });
    const unverified = buildSystemModel({
      bundle,
      brainOutput: makeBrainOutput(),
      runtime: duplicateUnverified,
      sourceEvidence,
      now: NOW,
      recipeIds: new Set(['rcp-known']),
    });
    expect(unverified.model.nav_graph.edges.find((edge) => edge.action === 'click')?.verified).toBe(false);
  });

  it('保留 Brain 的关键选择器与显式消歧说明', () => {
    const bundle = makeBundle();
    const runtime = makeRuntime();
    const output = makeBrainOutput();
    const model = output.system_model as Record<string, unknown>;
    const pages = model.pages as Array<Record<string, unknown>>;
    pages.push(
      brainPage({
        page_id: 'pg-same-a',
        title: '同名页',
        url_pattern: '/same-a',
        url_examples: [`${BASE}/same-a`],
        headings: ['同名页'],
        identity_card: {
          page_id: 'pg-same-a',
          url_pattern: '/same-a',
          title: '同名页',
          breadcrumb_signature: '',
          menu_path_signature: '',
          key_selectors: [{ selector: '.hero-a', role: 'container', note: '主视觉 A' }],
          field_signature_hash: 'e3b0c44298fc',
          disambiguator: '显式说明 A',
          state: 'view',
        },
      }),
      brainPage({
        page_id: 'pg-same-b',
        title: '同名页',
        url_pattern: '/same-b',
        url_examples: [`${BASE}/same-b`],
        headings: ['同名页'],
        identity_card: {
          page_id: 'pg-same-b',
          url_pattern: '/same-b',
          title: '同名页',
          breadcrumb_signature: '',
          menu_path_signature: '',
          key_selectors: [{ selector: '.row-b', role: 'row' }],
          field_signature_hash: 'e3b0c44298fc',
          state: 'view',
        },
      }),
    );
    const result = buildSystemModel({
      bundle,
      brainOutput: output,
      runtime,
      sourceEvidence: collectSourceEvidence(undefined, { now: NOW }),
      now: NOW,
      recipeIds: new Set(['rcp-known']),
    });
    expect(result.errors).toEqual([]);
    const first = result.model.pages.find((page) => page.url_pattern === '/same-a');
    const second = result.model.pages.find((page) => page.url_pattern === '/same-b');
    expect(first?.identity_card.key_selectors).toEqual([
      { selector: '.hero-a', role: 'container', note: '主视觉 A' },
    ]);
    expect(first?.identity_card.disambiguator).toBe('显式说明 A');
    expect(first?.identity_card.state).toBe('view');
    expect(second?.identity_card.key_selectors).toEqual([{ selector: '.row-b', role: 'row' }]);
    expect(second?.identity_card.disambiguator).toContain('标题「同名页」');
  });
});
