import { describe, expect, it } from 'vitest';

import {
  assignPageIdentityCards,
  breadcrumbSignature,
  buildDisambiguator,
  buildPageIdentityCard,
  computePageId,
  fieldSignatureHash,
  inferRouteKind,
  menuPathSignature,
  normalizeUrlPattern,
  resolveKeySelectors,
} from '../../../src/understand/index.js';

describe('normalizeUrlPattern', () => {
  it('归约绝对/相对 URL、数字与 UUID 路径段', () => {
    expect(normalizeUrlPattern('http://127.0.0.1:4173/login')).toBe('/login');
    expect(normalizeUrlPattern('/app/items/123?tab=1#top')).toBe('/app/items/:id');
    expect(normalizeUrlPattern('/app/items?page=2', 'http://x.test')).toBe('/app/items');
    expect(
      normalizeUrlPattern('/orders/550e8400-e29b-41d4-a716-446655440000'),
    ).toBe('/orders/:id');
    expect(normalizeUrlPattern('/files/deadbeefdeadbeef')).toBe('/files/:id');
    expect(normalizeUrlPattern('/items/:itemId/')).toBe('/items/:itemId');
    expect(normalizeUrlPattern('/items/:')).toBe('/items/:id');
    expect(normalizeUrlPattern('')).toBe('/');
    expect(normalizeUrlPattern('/')).toBe('/');
    expect(normalizeUrlPattern('http://[invalid')).toBe('/http:/[invalid');
  });
});

describe('computePageId / identityCard', () => {
  it('ID 只依赖 origin、URL 模式与菜单路径，对标题变化稳定', () => {
    const base = computePageId({
      url: 'http://127.0.0.1:4173/app/items',
      menuPath: ['示例列表'],
    });
    expect(base).toMatch(/^pg-items-[0-9a-f]{8}$/);
    const renamed = computePageId({
      urlPattern: '/app/items',
      url: 'http://127.0.0.1:4173/app/items',
      menuPath: ['示例列表'],
    });
    expect(renamed).toBe(base);
    const otherMenu = computePageId({
      url: 'http://127.0.0.1:4173/app/items',
      menuPath: ['其它菜单'],
    });
    expect(otherMenu).not.toBe(base);
    const otherOrigin = computePageId({
      url: 'http://other.test/app/items',
      menuPath: ['示例列表'],
    });
    expect(otherOrigin).not.toBe(base);
    expect(computePageId({ urlPattern: '/' })).toMatch(/^pg-root-[0-9a-f]{8}$/);
    expect(computePageId({ urlPattern: '/a/:id' })).toMatch(/^pg-[a-z0-9-]+-[0-9a-f]{8}$/);
  });

  it('同名页面通过菜单路径、面包屑、标题与选择器指纹消歧', () => {
    const cards = assignPageIdentityCards([
      {
        url: 'http://x.test/admin/users',
        title: '管理',
        menuPath: ['系统管理', '用户'],
        breadcrumbs: ['首页', '系统管理'],
        fields: [{ label: '用户名', selector: '#user-name', control: 'input', required: true }],
      },
      {
        url: 'http://x.test/ops/users',
        title: '管理',
        menuPath: ['运维', '用户'],
        breadcrumbs: ['首页', '运维'],
        fields: [{ label: '用户名', selector: '#ops-user-name', control: 'input', required: true }],
      },
      {
        url: 'http://x.test/unique',
        title: '独立页面',
        menuPath: ['其它'],
      },
    ]);
    expect(cards[0]?.page_id).not.toBe(cards[1]?.page_id);
    expect(cards[0]?.disambiguator).toContain('系统管理>用户');
    expect(cards[1]?.disambiguator).toContain('运维>用户');
    expect(cards[0]?.disambiguator).toContain('标题「管理」');
    expect(cards[0]?.disambiguator).toContain('选择器指纹');
    expect(cards[2]?.disambiguator).toBeUndefined();
    const explicit = assignPageIdentityCards([
      { url: '/a', title: '同名', disambiguator: '显式说明' },
      { url: '/b', title: '同名' },
    ]);
    expect(explicit[0]?.disambiguator).toBe('显式说明');
    expect(explicit[1]?.disambiguator).toBeDefined();
    const samePattern = assignPageIdentityCards([
      { url: '/items/1', menuPath: ['甲'] },
      { url: '/items/2', menuPath: ['乙'] },
    ]);
    expect(samePattern[0]?.url_pattern).toBe('/items/:id');
    expect(samePattern[0]?.page_id).not.toBe(samePattern[1]?.page_id);
  });

  it('字段指纹与关键选择器', () => {
    expect(fieldSignatureHash([])).toBe('e3b0c44298fc');
    expect(fieldSignatureHash(undefined)).toBe('e3b0c44298fc');
    const a = fieldSignatureHash([
      { label: '用户名', name: 'username', control: 'input', required: true, selector: '#u' },
      { label: '密码', name: 'password', control: 'input', required: true, selector: '#p' },
    ]);
    const b = fieldSignatureHash([
      { label: '密码', name: 'password', control: 'input', required: true, selector: '#p' },
      { label: '用户名', name: 'username', control: 'input', required: true, selector: '#u' },
    ]);
    expect(a).toBe(b);
    expect(a).toMatch(/^[0-9a-f]{12}$/);
    expect(
      fieldSignatureHash([{ label: '用户名', name: 'username', control: 'input', required: null, selector: '#u' }]),
    ).not.toBe(a);

    const selectors = resolveKeySelectors(
      [
        { selector: ' #u ', role: 'field', note: '用户名' },
        { selector: '#u', role: 'other' },
        { selector: '', role: 'x' },
        { selector: '#p', role: '  ' },
      ],
      [],
    );
    expect(selectors).toEqual([
      { selector: '#u', role: 'field', note: '用户名' },
      { selector: '#p', role: 'element' },
    ]);
    expect(resolveKeySelectors([], [{ selector: '#a', label: '甲' }])).toEqual([
      { selector: '#a', role: 'field', note: '甲' },
    ]);
    expect(resolveKeySelectors(undefined, [{ label: '无选择器' }])).toEqual([]);
    const many = resolveKeySelectors(
      Array.from({ length: 25 }, (_, index) => ({ selector: `#s${index}`, role: 'field' })),
      [],
    );
    expect(many).toHaveLength(20);
  });

  it('buildPageIdentityCard 汇总签名与状态，空字段保持约定值', () => {
    const card = buildPageIdentityCard({
      url: 'http://x.test/app/items/1',
      baseUrl: 'http://x.test',
      headings: ['记录详情'],
      menuPath: ['示例列表'],
      breadcrumbs: ['首页', '示例列表'],
      fields: [{ label: '标题', name: 'title', selector: '#title', control: 'input', required: false }],
    });
    expect(card.page_id).toMatch(/^pg-items-[0-9a-f]{8}$/);
    expect(card.title).toBe('记录详情');
    expect(card.breadcrumb_signature).toBe('首页>示例列表');
    expect(card.menu_path_signature).toBe('示例列表');
    expect(card.state).toBe('unknown');
    expect(card.key_selectors).toEqual([{ selector: '#title', role: 'field', note: '标题' }]);
    expect(card.disambiguator).toBeUndefined();
    expect(breadcrumbSignature([' a ', '', 'b'])).toBe('a>b');
    expect(menuPathSignature(undefined)).toBe('');
    const explicit = buildPageIdentityCard({
      urlPattern: '/x',
      title: ' X ',
      state: 'edit',
      disambiguator: '说明',
    });
    expect(explicit.title).toBe('X');
    expect(explicit.state).toBe('edit');
    expect(explicit.disambiguator).toBe('说明');
    expect(buildDisambiguator({ urlPattern: '/x', title: 'X' })).toContain('字段指纹');
  });
});

describe('inferRouteKind', () => {
  it('覆盖表单、详情、列表、仪表盘与其他', () => {
    expect(inferRouteKind({ urlPattern: '/login', title: '登录' })).toBe('form');
    expect(inferRouteKind({ urlPattern: '/app/items/:id', title: '记录详情' })).toBe('detail');
    expect(
      inferRouteKind({
        urlPattern: '/app/items/:id',
        title: '编辑记录',
        fields: [{ selector: '#name' }],
      }),
    ).toBe('form');
    expect(
      inferRouteKind({
        urlPattern: '/app/items',
        title: '示例列表',
        tables: [{ headers: ['编号'], rowCount: 3 }],
      }),
    ).toBe('list');
    expect(inferRouteKind({ urlPattern: '/app/items', title: '条目' })).toBe('list');
    expect(inferRouteKind({ urlPattern: '/app/settings', title: '设置', fields: [{ selector: '#x' }] })).toBe('form');
    expect(inferRouteKind({ urlPattern: '/app', title: '首页' })).toBe('dashboard');
    expect(inferRouteKind({ urlPattern: '/', title: '主页' })).toBe('dashboard');
    expect(inferRouteKind({ urlPattern: '/about', title: '关于', fields: [{ selector: '#a' }] })).toBe('form');
    expect(inferRouteKind({ urlPattern: '/about', title: '关于' })).toBe('other');
    expect(inferRouteKind({ urlPattern: '/report', title: '详情', state: 'edit', fields: [{ selector: '#a' }] })).toBe(
      'form',
    );
  });
});
