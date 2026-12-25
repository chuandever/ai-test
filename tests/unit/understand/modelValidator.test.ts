import { describe, expect, it } from 'vitest';

import {
  assertSystemModelValid,
  semanticReasonCodeOf,
  validateModelGate,
  validateSystemModel,
} from '../../../src/understand/modelValidator.js';

function validModel(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schema: 'aitest/system-model@1',
    model_id: 'model-1',
    built_at: '2026-12-25T05:00:00.000Z',
    language: 'zh-CN',
    system_name: '示例系统',
    sources: [
      { ref_id: 'src-req', kind: 'requirement', locator: 'req:REQ-1', trust: 'untrusted' },
      { ref_id: 'src-page', kind: 'runtime', locator: 'page:http://x.test/login', trust: 'verified' },
    ],
    roles: [
      {
        role_id: 'role-1',
        name: '访客',
        permission_ids: ['perm-1'],
        entry_ids: ['entry-1'],
        source_refs: ['src-req'],
      },
    ],
    entries: [
      {
        entry_id: 'entry-1',
        role_id: 'role-1',
        url: 'http://x.test/login',
        auth_required: false,
        source_refs: ['src-page'],
      },
    ],
    pages: [
      {
        page_id: 'pg-login-11111111',
        title: '登录',
        url_pattern: '/login',
        url_examples: ['http://x.test/login'],
        route_kind: 'form',
        menu_path: [],
        breadcrumbs: [],
        headings: ['登录'],
        identity_card: {
          page_id: 'pg-login-11111111',
          url_pattern: '/login',
          title: '登录',
          breadcrumb_signature: '',
          menu_path_signature: '',
          key_selectors: [],
          field_signature_hash: 'e3b0c44298fc',
          state: 'unknown',
        },
        nav_node_ids: ['nav-login'],
        field_ids: ['fld-user'],
        interface_ids: ['if-login'],
        rule_ids: ['rule-login'],
        state_id: 'state-1',
        capabilities: { can_read: true, can_write: false, write_ops: [] },
        status: 'observed',
        confidence: 'high',
        source_refs: ['src-req', 'src-page'],
      },
    ],
    nav_graph: {
      nodes: [
        {
          node_id: 'nav-login',
          page_id: 'pg-login-11111111',
          label: '登录',
          menu_path: [],
          selectors: ['#submit'],
          reachable_by: { kind: 'url' },
          verified: true,
        },
      ],
      edges: [
        {
          edge_id: 'edge-1',
          from_node_id: 'nav-login',
          to_node_id: 'nav-login',
          action: 'goto',
          verified: true,
        },
      ],
      recipe_ids: ['rcp-1'],
    },
    fields: [
      {
        field_id: 'fld-user',
        page_id: 'pg-login-11111111',
        label: '用户名',
        name: 'username',
        selector: '#username',
        role: 'field',
        control: 'input',
        data_type: 'string',
        required: true,
        constraints: [],
        sensitive: false,
        source_refs: ['src-page'],
      },
    ],
    interfaces: [
      {
        interface_id: 'if-login',
        method: 'POST',
        path: '/login',
        purpose: 'auth',
        called_from_page_ids: ['pg-login-11111111'],
        source_refs: ['src-page'],
      },
    ],
    permissions: [
      {
        permission_id: 'perm-1',
        role_id: 'role-1',
        resource: 'session',
        action: 'create',
        rule_text: '登录',
        enforced_at: 'api',
        source_refs: ['src-req'],
      },
    ],
    states: [
      {
        state_id: 'state-1',
        scope: 'page',
        name: '登录态',
        values: ['guest', 'user'],
        transitions: [
          { from: 'guest', to: 'user', trigger: '登录', permission_id: 'perm-1', source_ref: 'src-req' },
        ],
        page_ids: ['pg-login-11111111'],
        source_refs: ['src-req'],
      },
    ],
    rules: [
      {
        rule_id: 'rule-login',
        statement: '登录必填',
        type: 'validation',
        scope: { page_id: 'pg-login-11111111', field_id: 'fld-user', interface_id: 'if-login' },
        testable: true,
        expected_observable: 'dom',
        source_refs: ['src-req'],
        confidence: 'high',
        status: 'observed',
      },
    ],
    risks: [
      {
        risk_id: 'risk-1',
        title: 'r',
        area: 'a',
        likelihood: 2,
        impact: 3,
        score: 6,
        rationale: 'x',
        source_refs: ['src-req'],
      },
    ],
    conflicts: [
      {
        conflict_id: 'conf-1',
        topic: 't',
        claims: [
          { source_ref: 'src-req', statement: 'a' },
          { source_ref: 'src-page', statement: 'b' },
        ],
        resolution: 'unresolved',
      },
    ],
    unknowns: [],
    gaps: [],
    coverage: { material_ids_used: ['mat-001'], material_ids_unmodeled: [] },
    ...overrides,
  };
}

function codes(model: unknown, options?: Parameters<typeof validateSystemModel>[1]): string[] {
  return validateSystemModel(model, options).errors.map((error) => error.code);
}

describe('validateSystemModel 不变量', () => {
  it('完整模型通过校验', () => {
    const result = validateSystemModel(validModel(), {
      recipeIds: new Set(['rcp-1']),
      knownMaterialIds: new Set(['mat-001']),
    });
    expect(result).toEqual({ valid: true, errors: [] });
    expect(assertSystemModelValid(validModel())).toBeTruthy();
  });

  it('非对象、缺失段与类型错误被拒绝', () => {
    expect(codes(null)).toContain('model_invalid');
    const missing = validModel();
    delete missing.pages;
    delete missing.roles;
    missing.fields = 'bad';
    const missingCodes = codes(missing);
    expect(missingCodes).toContain('model_missing_required_section');
    expect(missingCodes).toContain('model_invalid');
    const wrongType = validModel({
      roles: [{ role_id: 'role-1', name: 123, permission_ids: [], source_refs: ['src-req'] }],
    });
    expect(codes(wrongType)).toContain('model_invalid');
    const emptyRefs = validModel({
      fields: [{ ...(validModel().fields as Array<Record<string, unknown>>)[0], source_refs: [] }],
    });
    expect(codes(emptyRefs)).toContain('model_missing_source');
  });

  it('重复 ID、缺失来源与未知来源被拒绝', () => {
    const page = validModel().pages as Array<Record<string, unknown>>;
    const dupPages = validModel({ pages: [page[0], page[0]] });
    expect(codes(dupPages)).toContain('model_duplicate_id');
    const dupSources = validModel({
      sources: [
        { ref_id: 'src-req', kind: 'requirement', locator: 'req:1' },
        { ref_id: 'src-req', kind: 'requirement', locator: 'req:2' },
      ],
    });
    expect(codes(dupSources)).toContain('model_duplicate_id');
    const noId = validModel({ sources: [{ kind: 'requirement', locator: 'req:1' }] });
    expect(codes(noId)).toContain('model_invalid');
    const notRecordItem = validModel({ gaps: ['bad'] });
    expect(codes(notRecordItem)).toContain('model_invalid');
    const missingSource = validModel({
      rules: [{ ...(validModel().rules as Array<Record<string, unknown>>)[0], source_refs: [] }],
    });
    expect(codes(missingSource)).toContain('model_missing_source');
    const unknownSource = validModel({
      fields: [{ ...(validModel().fields as Array<Record<string, unknown>>)[0], source_refs: ['src-missing'] }],
    });
    expect(codes(unknownSource)).toContain('model_unknown_ref');
  });

  it('引用闭合与页面反向引用校验', () => {
    const model = validModel();
    const page = (model.pages as Array<Record<string, unknown>>)[0] as Record<string, unknown>;
    const field = (model.fields as Array<Record<string, unknown>>)[0] as Record<string, unknown>;
    const iface = (model.interfaces as Array<Record<string, unknown>>)[0] as Record<string, unknown>;
    const rule = (model.rules as Array<Record<string, unknown>>)[0] as Record<string, unknown>;
    const node = ((model.nav_graph as Record<string, unknown>).nodes as Array<Record<string, unknown>>)[0] as Record<string, unknown>;
    const edge = ((model.nav_graph as Record<string, unknown>).edges as Array<Record<string, unknown>>)[0] as Record<string, unknown>;

    const unknownRefs = validModel({
      pages: [
        {
          ...page,
          field_ids: ['fld-missing'],
          interface_ids: ['if-missing'],
          rule_ids: ['rule-missing'],
          nav_node_ids: ['nav-missing'],
          state_id: 'state-missing',
        },
      ],
      fields: [{ ...field, page_id: 'pg-missing' }],
      rules: [{ ...rule, scope: { page_id: 'pg-missing', field_id: 'fld-missing', interface_id: 'if-missing' } }],
      permissions: [{ ...(model.permissions as Array<Record<string, unknown>>)[0], role_id: 'role-missing' }],
      roles: [{ ...(model.roles as Array<Record<string, unknown>>)[0], permission_ids: ['perm-missing'], entry_ids: ['entry-missing'] }],
      entries: [{ ...(model.entries as Array<Record<string, unknown>>)[0], role_id: 'role-missing' }],
      states: [{ ...(model.states as Array<Record<string, unknown>>)[0], page_ids: ['pg-missing'], transitions: [{ from: 'a', to: 'b', trigger: 't', permission_id: 'perm-missing', source_ref: 'src-req' }] }],
      interfaces: [{ ...iface, called_from_page_ids: ['pg-missing'] }],
      nav_graph: {
        nodes: [{ ...node, page_id: 'pg-missing', parent_node_id: 'nav-missing', reachable_by: { kind: 'recipe', recipe_id: 'rcp-missing' } }],
        edges: [{ ...edge, from_node_id: 'nav-missing', to_node_id: 'nav-missing', recipe_id: 'rcp-missing' }],
        recipe_ids: ['rcp-missing'],
      },
    });
    const unknownCodes = validateSystemModel(unknownRefs, { recipeIds: new Set(['rcp-1']) }).errors.filter(
      (error) => error.code === 'model_unknown_ref',
    );
    expect(unknownCodes.length).toBeGreaterThan(10);

    const noBackref = validModel({
      pages: [{ ...page, field_ids: [], interface_ids: [], rule_ids: [], nav_node_ids: [] }],
    });
    const backrefs = validateSystemModel(noBackref).errors.filter((error) => error.code === 'model_invalid');
    expect(backrefs.length).toBeGreaterThanOrEqual(4);

    const mismatchField = validModel({ fields: [{ ...field, page_id: 'pg-other' }] });
    expect(codes(mismatchField)).toContain('model_unknown_ref');

    const wrongOwner = validModel({
      pages: [{ ...page, field_ids: ['fld-user'], nav_node_ids: ['nav-login'] }],
      nav_graph: {
        nodes: [{ ...node, page_id: 'pg-other' }],
        edges: [],
        recipe_ids: [],
      },
    });
    expect(codes(wrongOwner)).toContain('model_invalid');

    const cardMismatch = validModel({
      pages: [
        {
          ...page,
          identity_card: { ...(page.identity_card as Record<string, unknown>), page_id: 'pg-other' },
        },
      ],
    });
    expect(codes(cardMismatch)).toContain('model_unknown_ref');
    const noCard = validModel({ pages: [{ ...page, identity_card: null }] });
    expect(codes(noCard)).toContain('model_missing_required_section');

    const unknownInterfaceId = validModel({ interfaces: [{ ...iface, called_from_page_ids: ['pg-login-11111111'] }] });
    expect(validateSystemModel(unknownInterfaceId).valid).toBe(true);
    const pageRefsIfaceNotCalled = validModel({
      interfaces: [{ ...iface, called_from_page_ids: [] }],
    });
    expect(codes(pageRefsIfaceNotCalled)).toContain('model_invalid');
  });

  it('冲突、风险分与覆盖记录校验', () => {
    const conflicts = validModel({
      conflicts: [
        { conflict_id: 'conf-1', topic: 't', claims: [{ source_ref: 'src-req', statement: 'a' }], resolution: 'unresolved' },
        {
          conflict_id: 'conf-2',
          topic: 't',
          claims: [
            { source_ref: 'src-req', statement: 'a' },
            { source_ref: 'src-req', statement: 'b' },
          ],
          resolution: 'unresolved',
        },
        {
          conflict_id: 'conf-3',
          topic: 't',
          claims: [
            { source_ref: 'src-missing', statement: 'a' },
            { source_ref: 'src-page', statement: 'b' },
          ],
          resolution: 'unresolved',
        },
        { conflict_id: 'conf-4', topic: 't', claims: [null, { source_ref: 'src-req', statement: 'a' }], resolution: 'unresolved' },
      ],
    });
    const conflictCodes = validateSystemModel(conflicts).errors.map((error) => error.code);
    expect(conflictCodes.filter((code) => code === 'model_missing_source').length).toBeGreaterThanOrEqual(2);
    expect(conflictCodes).toContain('model_unknown_ref');

    const risk = validModel({
      risks: [
        { risk_id: 'risk-1', title: 'r', area: 'a', likelihood: 2, impact: 3, score: 5, rationale: 'x', source_refs: ['src-req'] },
      ],
    });
    expect(codes(risk)).toContain('model_invalid');

    const coverageUnknown = validModel({
      coverage: { material_ids_used: ['mat-001', 'mat-x'], material_ids_unmodeled: ['mat-001'] },
    });
    expect(
      codes(coverageUnknown, { knownMaterialIds: new Set(['mat-001']) }),
    ).toEqual(expect.arrayContaining(['model_unknown_ref', 'model_duplicate_id']));
    const coverageMissing = validModel({
      coverage: { material_ids_used: [], material_ids_unmodeled: [] },
    });
    expect(codes(coverageMissing, { knownMaterialIds: new Set(['mat-001']) })).toContain('model_invalid');
    const recipeUnknown = validModel({ nav_graph: { ...(validModel().nav_graph as Record<string, unknown>), recipe_ids: ['rcp-1', 'rcp-x'] } });
    expect(codes(recipeUnknown, { recipeIds: new Set(['rcp-1']) })).toContain('model_unknown_ref');
    const recipeOk = validModel();
    expect(codes(recipeOk, { recipeIds: new Set(['rcp-1']) })).toEqual([]);
  });

  it('原因码优先级与 assert 抛错', () => {
    expect(semanticReasonCodeOf([])).toBe('model_invalid');
    expect(
      semanticReasonCodeOf([
        { path: '$', code: 'model_invalid', message: 'x' },
        { path: '$', code: 'model_missing_source', message: 'x' },
      ]),
    ).toBe('model_missing_source');
    expect(
      semanticReasonCodeOf([
        { path: '$', code: 'model_unknown_ref', message: 'x' },
        { path: '$', code: 'model_duplicate_id', message: 'x' },
      ]),
    ).toBe('model_duplicate_id');
    expect(() => assertSystemModelValid(validModel())).not.toThrow();
    expect(() => assertSystemModelValid({ bad: true })).toThrow('SystemModel 校验失败');
  });
});

describe('validateModelGate', () => {
  it('必需段非空、覆盖记录与阻塞未知问题检查', () => {
    const ok = validateModelGate(validModel(), {
      recipeIds: new Set(['rcp-1']),
      knownMaterialIds: new Set(['mat-001']),
      questions: [],
    });
    expect(ok).toEqual({ passed: true, errors: [] });

    const empty = validateModelGate(
      validModel({ roles: [], entries: [], pages: [], fields: [], rules: [], nav_graph: { nodes: [], edges: [], recipe_ids: [] } }),
      { questions: [] },
    );
    expect(empty.passed).toBe(false);
    expect(empty.errors.filter((error) => error.code === 'model_missing_required_section').length).toBeGreaterThanOrEqual(6);
    expect(validateModelGate({ bad: true }).passed).toBe(false);

    const blockingUnknown = validModel({
      unknowns: [
        {
          unknown_id: 'unk-1',
          topic: '权限拦截层级',
          question: '越权时前端隐藏还是接口 403？',
          blocking: true,
          impact: '影响证据类型',
          suggested_action: '两者都断言',
        },
        {
          unknown_id: 'unk-2',
          topic: '非阻塞',
          question: '可选',
          blocking: false,
          impact: '无',
          suggested_action: '无',
        },
      ],
    });
    const withoutQuestion = validateModelGate(blockingUnknown, { questions: [] });
    expect(withoutQuestion.passed).toBe(false);
    expect(withoutQuestion.errors.some((error) => error.message.includes('阻塞未知项'))).toBe(true);
    const withQuestion = validateModelGate(blockingUnknown, {
      questions: [{ topic: '权限拦截层级', question: '越权时？', blocking: true }],
    });
    expect(withQuestion.passed).toBe(true);
    const withQuestionByText = validateModelGate(blockingUnknown, {
      questions: [{ topic: '其它', question: '关于权限拦截层级的确认', blocking: true }],
    });
    expect(withQuestionByText.passed).toBe(true);
    const nonBlockingQuestion = validateModelGate(blockingUnknown, {
      questions: [{ topic: '权限拦截层级', question: '越权时？', blocking: false }],
    });
    expect(nonBlockingQuestion.passed).toBe(false);
  });
});

describe('validateModelGate 空主题未知项', () => {
  it('阻塞未知项 topic 或 question 为空时不能被任意 blocking 问题覆盖', () => {
    const base = validModel();
    const unknown = {
      unknown_id: 'unk-empty',
      topic: '  ',
      question: '',
      blocking: true,
      impact: '影响',
      suggested_action: '补充',
    };
    const model = validModel({ unknowns: [unknown] });
    const result = validateModelGate(model, {
      questions: [{ topic: '其它', question: '任意 blocking 问题', blocking: true }],
      knownMaterialIds: new Set(['mat-001']),
      recipeIds: new Set(['rcp-1']),
    });
    expect(result.passed).toBe(false);
    expect(result.errors.some((error) => error.message.includes('阻塞未知项'))).toBe(true);
    expect(base).toBeTruthy();
    const noQuestion = validateModelGate(validModel({ unknowns: [{ ...unknown, topic: '主题' }] }), {
      questions: [{ topic: '主题', question: '', blocking: true }],
    });
    expect(noQuestion.passed).toBe(false);
    const byQuestion = validateModelGate(validModel({ unknowns: [{ ...unknown, topic: '', question: '具体问题？' }] }), {
      questions: [{ topic: '无关', question: '具体问题？', blocking: true }],
    });
    expect(byQuestion.passed).toBe(false);
  });
});
