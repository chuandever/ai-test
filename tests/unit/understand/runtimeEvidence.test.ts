import { afterEach, describe, expect, it } from 'vitest';

import { KnowledgeStore } from '../../../src/core/kb.js';
import type { KnowledgeEntry, RunResult } from '../../../src/types.js';
import type { ExploreCollection } from '../../../src/core/explore.js';
import {
  buildRuntimeContext,
  collectRuntimeEvidence,
  runtimeFromExplore,
  runtimePageLocator,
  runtimePageSourceId,
  runtimeSourcesForPages,
} from '../../../src/understand/runtimeEvidence.js';
import { cleanup, createTestProject } from '../../helpers.js';

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length > 0) {
    cleanup(dirs.pop() as string);
  }
});

function entry(overrides: Partial<KnowledgeEntry> & Pick<KnowledgeEntry, 'id' | 'type' | 'title'>): KnowledgeEntry {
  return {
    project: 'demo',
    summary: '',
    details: {},
    status: 'inferred',
    confidence: 'medium',
    sources: [{ kind: 'runtime', locator: 'http://127.0.0.1:4173/login', captured_at: '2026-12-25T05:00:00.000Z' }],
    evidence: [],
    relations: [],
    tags: [],
    created_at: '2026-12-25T05:00:00.000Z',
    updated_at: '2026-12-25T05:00:00.000Z',
    ...overrides,
  };
}

function exploreEntries(): KnowledgeEntry[] {
  const login = entry({
    id: 'page-login',
    type: 'page',
    title: '登录',
    tags: ['home'],
    details: {
      url: 'http://127.0.0.1:4173/login',
      headings: ['登录'],
      forms: [{ action: '/login', method: 'POST', fields: ['username', 'password', 'username'] }],
      requests: [{ method: 'POST', url: 'http://127.0.0.1:4173/login', status: 302 }],
      links: [{ text: '示例列表', href: '/app/items' }],
      tables: [],
      depth: 0,
    },
  });
  const items = entry({
    id: 'page-items',
    type: 'page',
    title: '示例列表',
    tags: ['示例列表'],
    sources: [{ kind: 'runtime', locator: 'http://127.0.0.1:4173/app/items', captured_at: '2026-12-25T05:00:00.000Z' }],
    details: {
      url: 'http://127.0.0.1:4173/app/items',
      headings: ['示例列表'],
      forms: [],
      tables: [{ headers: ['编号', '名称'], rowCount: 3 }],
      requests: [{ method: 'GET', url: 'http://127.0.0.1:4173/api/items?token=abc', status: 200 }],
      links: [],
      depth: 1,
      discovered_from: 'http://127.0.0.1:4173/login',
    },
  });
  const entity = entry({
    id: 'entity-items',
    type: 'entity',
    title: '示例列表 - 列表字段',
    details: { page_id: 'page-items', headers: ['编号', '名称', '状态'], row_count: 3 },
  });
  const gap = entry({
    id: 'gap-1',
    type: 'gap',
    title: '探索达到页面数量上限',
    summary: '已探索 1 个页面',
  });
  return [login, items, entity, gap];
}

describe('runtimeFromExplore', () => {
  it('从知识条目还原页面、字段、表格、请求、导航与探索缺口', () => {
    const entries = exploreEntries();
    const collection: ExploreCollection = {
      pages: [
        { id: 'page-1', title: '登录', url: 'http://127.0.0.1:4173/login', knowledge_id: 'page-login', depth: 0, tags: ['home'] },
        { id: 'page-2', title: '示例列表', url: 'http://127.0.0.1:4173/app/items', knowledge_id: 'page-items', depth: 1, tags: ['示例列表'] },
      ],
      gaps: [{ id: 'gap-1', title: '探索达到页面数量上限', blocking: false }],
      steps: [],
      blockers: [{ code: 'explore_gap', message: '页面需要登录', hint: '配置凭据' }],
      created: 2,
      updated: 0,
      violations: [],
      skippedWriteButtons: [],
      modulePages: [],
    };
    const run = {
      status: 'passed',
      explore: { pages: collection.pages, gaps: collection.gaps },
    } as unknown as RunResult;
    const result = runtimeFromExplore({
      entries,
      run,
      collection,
      baseUrl: 'http://127.0.0.1:4173',
      now: new Date('2026-12-25T05:00:00.000Z'),
      limits: { maxPages: 10, maxFieldsPerPage: 10, maxRequestsPerPage: 10 },
    });
    expect(result.observation.pages).toHaveLength(2);
    const login = result.observation.pages[0];
    expect(login?.menu_path).toEqual([]);
    expect(login?.form_fields?.map((field) => field.name)).toEqual(['username', 'password']);
    expect(login?.form_fields?.[0]?.selector).toBe('[name="username"]');
    expect(login?.requests?.[0]?.method).toBe('POST');
    const items = result.observation.pages[1];
    expect(items?.menu_path).toEqual(['示例列表']);
    expect(items?.tables?.[0]).toEqual({ headers: ['编号', '名称'], rowCount: 3 });
    expect(items?.requests?.[0]?.url).not.toContain('token=abc');
    expect(result.observation.nav_items).toHaveLength(2);
    expect(result.observation.nav_items?.[0]?.reachable_by).toBe('url');
    expect(result.observation.nav_items?.[1]?.reachable_by).toBe('menu_click');
    expect(result.observation.nav_edges).toEqual([
      expect.objectContaining({
        from_url: 'http://127.0.0.1:4173/login',
        to_url: 'http://127.0.0.1:4173/app/items',
        verified: true,
      }),
    ]);
    const codes = result.gaps.map((gap) => `${gap.code}:${gap.severity}`);
    expect(codes).toContain('exploration_gap:degrading');
    expect(codes).toContain('exploration_blocked:degrading');
    expect(result.gaps.find((gap) => gap.code === 'exploration_gap')?.message).toContain('已探索 1 个页面');
    expect(result.sources).toHaveLength(2);
    expect(result.sources[0]?.locator).toBe(runtimePageLocator('http://127.0.0.1:4173/login'));
  });

  it('实体表头回退、知识缺口回退、阻塞与截断缺口', () => {
    const entries = [
      entry({
        id: 'page-a',
        type: 'page',
        title: '列表 A',
        tags: [],
        details: {
          url: 'http://x.test/a',
          forms: [],
          requests: [{ method: 'GET', url: '/api/a' }, { method: 'GET', url: '/api/a' }],
          links: [{ bad: true }, { text: 't', href: '/b' }],
        },
      }),
      entry({ id: 'entity-a', type: 'entity', title: '字段', details: { page_id: 'page-a', headers: ['列1'], row_count: 2 } }),
      entry({ id: 'gap-x', type: 'gap', title: '缺口', summary: '缺口摘要' }),
      entry({ id: 'page-no-url', type: 'page', title: '无地址', sources: [], details: {} }),
      entry({
        id: 'page-b',
        type: 'page',
        title: '列表 B',
        details: { url: 'http://x.test/b', forms: [{ fields: ['a', 'b'] }], requests: [] },
      }),
    ];
    const result = runtimeFromExplore({
      entries,
      limits: { maxPages: 1, maxFieldsPerPage: 1, maxRequestsPerPage: 1 },
      now: new Date('2026-12-25T05:00:00.000Z'),
    });
    expect(result.observation.pages).toHaveLength(1);
    expect(result.observation.pages[0]?.tables).toEqual([{ headers: ['列1'], rowCount: 2 }]);
    expect(result.observation.pages[0]?.links).toEqual([{ text: 't', href: '/b' }]);
    expect(result.observation.pages[0]?.form_fields).toEqual([]);
    expect(result.gaps.map((gap) => gap.code)).toEqual(
      expect.arrayContaining(['exploration_truncated', 'exploration_gap', 'requests_truncated']),
    );
    expect(result.gaps.find((gap) => gap.code === 'exploration_gap')?.message).toBe('缺口摘要');
    const requestGap = runtimeFromExplore({
      entries: [
        entry({
          id: 'page-r',
          type: 'page',
          title: 'R',
          details: {
            url: 'http://x.test/r',
            forms: [{ fields: ['f1', 'f2'] }],
            requests: [{ method: 'GET', url: '/a' }, { method: 'GET', url: '/b' }],
          },
        }),
      ],
      limits: { maxPages: 5, maxFieldsPerPage: 1, maxRequestsPerPage: 1 },
      now: new Date('2026-12-25T05:00:00.000Z'),
    });
    expect(requestGap.gaps.map((gap) => gap.code)).toEqual(
      expect.arrayContaining(['fields_truncated', 'requests_truncated']),
    );
    const blocked = runtimeFromExplore({
      entries: [],
      run: { status: 'blocked' } as unknown as RunResult,
      now: new Date('2026-12-25T05:00:00.000Z'),
    });
    expect(blocked.gaps.map((gap) => gap.code)).toEqual(
      expect.arrayContaining(['exploration_blocked', 'exploration_unavailable']),
    );
    const infoGap = runtimeFromExplore({
      entries: [entry({ id: 'page-i', type: 'page', title: 'I', details: { url: 'http://x.test/i' } })],
      collection: { ...({} as ExploreCollection), gaps: [{ id: 'g', title: '页面存在写操作入口', blocking: false }] },
      now: new Date('2026-12-25T05:00:00.000Z'),
    });
    expect(infoGap.gaps.some((gap) => gap.code === 'exploration_gap' && gap.severity === 'info')).toBe(true);
  });
});

describe('collectRuntimeEvidence', () => {
  it('缺省、显式观察与截断/阻塞标记', () => {
    const now = new Date('2026-12-25T05:00:00.000Z');
    const missing = collectRuntimeEvidence(undefined, { now });
    expect(missing.observation.pages).toEqual([]);
    expect(missing.gaps[0]?.code).toBe('exploration_unavailable');

    const observation = collectRuntimeEvidence(
      {
        base_url: 'http://x.test',
        pages: [
          {
            url: 'http://x.test/login ',
            title: '登录',
            form_fields: [{ selector: '#u', label: '用户', control: 'input' }, { bad: true } as never],
            tables: [{ headers: ['h'], rowCount: 1 }, 'bad' as never],
            requests: [{ method: 'GET', url: '/a', resource_type: 'xhr', at: now.toISOString() }, { bad: true } as never],
            links: [{ text: 'a', href: '/b' }],
          },
          { url: '' } as never,
        ],
        limits: { reached_max_pages: true, budget_exhausted: true, truncated: true },
        gaps: [{ code: 'custom', severity: 'info', area: 'environment', message: '自定义', impact: '无' }],
        blockers: [{ code: 'x', message: '探索被阻断' }, { bad: true } as never],
      },
      { now },
    );
    expect(observation.observation.pages).toHaveLength(1);
    expect(observation.observation.pages[0]?.url).toBe('http://x.test/login');
    expect(observation.observation.pages[0]?.form_fields).toHaveLength(1);
    expect(observation.observation.pages[0]?.tables).toHaveLength(1);
    expect(observation.observation.pages[0]?.requests).toHaveLength(1);
    expect(observation.gaps.map((gap) => gap.code)).toEqual(
      expect.arrayContaining(['exploration_incomplete', 'custom', 'exploration_blocked']),
    );

    const truncated = collectRuntimeEvidence(
      {
        kind: 'observation',
        baseUrl: 'http://y.test',
        observation: {
          pages: [
            { url: 'http://y.test/1' },
            { url: 'http://y.test/2' },
          ],
        },
      },
      { limits: { maxPages: 1 }, now },
    );
    expect(truncated.observation.pages).toHaveLength(1);
    expect(truncated.gaps.some((gap) => gap.code === 'exploration_truncated')).toBe(true);

    const empty = collectRuntimeEvidence({ kind: 'observation', observation: { pages: [] } }, { now });
    expect(empty.gaps[0]?.code).toBe('exploration_unavailable');
  });

  it('项目知识库模式读取已探索页面，空库显式降级', () => {
    const now = new Date('2026-12-25T05:00:00.000Z');
    const project = createTestProject({ name: 'runtime-proj', baseUrl: 'http://proj.test' });
    dirs.push(project.dir);
    const empty = collectRuntimeEvidence({ kind: 'project', project }, { now });
    expect(empty.gaps[0]?.code).toBe('exploration_unavailable');

    const store = new KnowledgeStore(project);
    store.upsert({
      id: 'page-1',
      type: 'page',
      title: '首页',
      summary: '首页',
      details: { url: 'http://proj.test/home', headings: ['首页'], forms: [], tables: [], requests: [], depth: 0 },
      sources: [{ kind: 'runtime', locator: 'http://proj.test/home', captured_at: now.toISOString() }],
    });
    const fromProject = collectRuntimeEvidence({ kind: 'project', project }, { now });
    expect(fromProject.observation.pages).toHaveLength(1);
    expect(fromProject.observation.base_url).toBe('http://proj.test');
    expect(fromProject.observation.pages[0]?.title).toBe('首页');
  });

  it('explore 输入按知识条目归一', () => {
    const now = new Date('2026-12-25T05:00:00.000Z');
    const result = collectRuntimeEvidence(
      { kind: 'explore', entries: exploreEntries(), baseUrl: 'http://127.0.0.1:4173' },
      { now },
    );
    expect(result.observation.pages).toHaveLength(2);
    expect(result.gaps.some((gap) => gap.code === 'exploration_gap')).toBe(true);
  });
});

describe('buildRuntimeContext 与 source 工具', () => {
  it('按预算裁剪并脱敏页面、字段、链接与请求', () => {
    const longText = 'x'.repeat(300);
    const result = buildRuntimeContext(
      {
        pages: [
          {
            url: 'http://x.test/a?token=secret',
            title: '联系 alice@example.com',
            headings: Array.from({ length: 12 }, (_, index) => `H${index}`),
            breadcrumbs: ['首页'],
            menu_path: ['菜单'],
            form_fields: [
              { label: '账号', selector: '#u', control: 'input', name: 'username' },
              { label: longText, selector: '#p', control: 'input' },
            ],
            tables: [{ headers: Array.from({ length: 15 }, (_, index) => `列${index}`), rowCount: 2 }],
            links: Array.from({ length: 12 }, (_, index) => ({ text: `链接${index}`, href: `http://x.test/${index}` })),
            requests: [
              { method: 'GET', url: 'http://x.test/api?token=t1', resource_type: 'xhr', status: 200, at: 'now' },
              { method: 'GET', url: 'http://x.test/api?token=t1', resource_type: 'xhr', status: 200, at: 'now' },
              { method: 'POST', url: 'http://x.test/api/b', resource_type: 'xhr', status: 201, at: 'now' },
            ],
            verified: true,
          },
          { url: 'http://x.test/b' },
          { url: 'http://x.test/c' },
        ],
        nav_items: [
          { label: '菜单', href: 'http://x.test/a', page_url: 'http://x.test/a?token=secret', menu_path: ['菜单'], parent_label: '上级', verified: true },
        ],
      },
      { maxPages: 2, maxFields: 1, maxRequests: 1 },
    );
    expect(result.context.pages).toHaveLength(2);
    expect(result.pagesIncluded).toBe(2);
    expect(result.fieldsIncluded).toBe(1);
    expect(result.requestsIncluded).toBe(1);
    expect(result.context.pages[0]?.url).not.toContain('secret');
    expect(result.context.pages[0]?.title).not.toContain('alice@example.com');
    expect(result.context.pages[0]?.headings).toHaveLength(8);
    expect(result.context.pages[0]?.tables[0]?.headers).toHaveLength(12);
    expect(result.context.pages[0]?.links).toHaveLength(10);
    expect(result.context.nav_items).toHaveLength(1);
    expect(result.context.nav_items[0]?.parent).toBe('上级');
    expect(result.context.form_fields[0]?.page_url).not.toContain('secret');
    expect(result.gaps.map((gap) => gap.code)).toEqual(
      expect.arrayContaining(['runtime_context_truncated']),
    );
    expect(result.gaps.filter((gap) => gap.code === 'runtime_context_truncated').length).toBe(3);
  });

  it('页面来源与定位符稳定且脱敏', () => {
    const sources = runtimeSourcesForPages(
      [
        { url: 'http://x.test/a?token=t1' },
        { url: 'http://x.test/a?token=t1' },
        { url: 'http://x.test/b' },
      ],
      new Date('2026-12-25T05:00:00.000Z'),
    );
    expect(sources).toHaveLength(2);
    expect(sources[0]?.ref_id).toBe(runtimePageSourceId('http://x.test/a?token=t1'));
    expect(sources[0]?.locator).not.toContain('t1');
    expect(sources[0]?.trust).toBe('verified');
    expect(runtimePageSourceId('http://x.test/a')).toMatch(/^src-runtime-[0-9a-f]{8}$/);
  });
});
