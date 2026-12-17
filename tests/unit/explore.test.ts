import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { AuditLog } from '../../src/core/audit.js';
import {
  ExploreCollector,
  countTimeoutSteps,
  isHoverParentPresent,
  timeoutCounts,
  viaChainOf,
  viaPathText,
  type ExploreSettings,
} from '../../src/core/explore.js';
import { KnowledgeStore } from '../../src/core/kb.js';
import type { LoadedProject } from '../../src/types.js';
import {
  FakeExploreDriver,
  cleanup,
  createTestProject,
  emptySnapshot,
} from '../helpers.js';

const dirs: string[] = [];
function setup(): {
  project: LoadedProject;
  settings: ExploreSettings;
  clock: { value: number };
} {
  const project = createTestProject({ baseUrl: 'http://demo.test' });
  dirs.push(path.dirname(path.dirname(project.dir)));
  const clock = { value: 1000 };
  return {
    project,
    clock,
    settings: {
      baseUrl: 'http://demo.test',
      allowedHosts: ['demo.test'],
      policy: project.data.policy,
      menuSelector: 'nav a',
      readiness: { mode: 'auto', timeout_ms: 0, settle_ms: 0 },
      maxPages: 10,
      depth: 2,
      budgetMs: 60_000,
      screenshots: true,
      allowContentButtons: false,
      modules: [],
      environmentId: 'env',
      now: () => clock.value,
    },
  };
}

function menu(links: Array<{ text: string; href: string }>) {
  return links;
}

afterEach(() => {
  while (dirs.length > 0) {
    cleanup(dirs.pop() as string);
  }
});

describe('到达路径父项文案', () => {
  it('单级与多级父项按层级拼接，空路径返回空串', () => {
    expect(viaChainOf(undefined)).toEqual([]);
    expect(viaPathText(undefined)).toBe('');
    expect(viaChainOf({ text: '模块 A' })).toEqual(['模块 A']);
    expect(viaChainOf({ text: '模块 B', chain: ['模块 A'] })).toEqual(['模块 A', '模块 B']);
    expect(viaPathText({ text: '模块 B', chain: ['模块 A'] })).toBe('模块 A 模块 B');
    expect(viaChainOf({ text: '', chain: ['模块 A'] })).toEqual(['模块 A']);
  });
});

describe('悬停父项存在性判定', () => {
  it('按稳定键或文案确认父项仍在，父项消失才返回 false', () => {
    const snapshot = emptySnapshot('http://demo.test/page', {
      menuItems: [
        { text: '模块 A', kind: 'button', index: 0, key: 'm-parent', disabled: false, in_nav: true },
      ],
    });
    expect(isHoverParentPresent({ key: 'm-parent', text: '模块 A' }, snapshot)).toBe(true);
    expect(isHoverParentPresent({ key: 'm-stale', text: '模块 A' }, snapshot)).toBe(true);
    expect(isHoverParentPresent({ text: '模块 A' }, snapshot)).toBe(true);
    expect(isHoverParentPresent({ key: 'm-stale', text: '已移除父项' }, snapshot)).toBe(false);
    expect(isHoverParentPresent({}, snapshot)).toBe(false);
  });
});

describe('explore collector', () => {
  it('浅逛菜单、深挖模块并生成知识条目与缺口', async () => {
    const { project, settings, clock } = setup();
    const driver = new FakeExploreDriver({
      pages: {
        'http://demo.test': emptySnapshot('http://demo.test', {
          title: '首页',
          headings: ['总览'],
          menuLinks: menu([
            { text: '示例列表', href: '/app/items' },
            { text: '报表', href: '/app/reports' },
            { text: '外部', href: 'http://other.test/x' },
            { text: '退出登录', href: '/logout' },
            { text: '脚本', href: 'javascript:void(0)' },
          ]),
        }),
        'http://demo.test/app/items': emptySnapshot('http://demo.test/app/items', {
          title: '示例列表',
          headings: ['示例列表', '筛选'],
          menuLinks: menu([{ text: '示例列表', href: '/app/items' }]),
          pageLinks: [
            { text: '查看详情', href: '/app/items/1' },
            { text: '示例列表', href: '/app/items' },
          ],
          buttons: [
            { text: 'Delete', disabled: false, tag: 'button' },
            { text: '刷新', disabled: false, tag: 'button' },
          ],
          forms: [{ action: '/settings', method: 'POST', fields: ['a'] }],
          tables: [{ headers: ['编号', '名称'], rowCount: 3 }],
        }),
        'http://demo.test/app/items/1': emptySnapshot('http://demo.test/app/items/1', {
          title: '记录详情',
          headings: ['记录详情'],
        }),
        'http://demo.test/app/reports': emptySnapshot('http://demo.test/app/reports', {
          title: '报表',
          headings: ['报表'],
        }),
      },
      network: [
        { method: 'GET', url: 'http://demo.test/app/items', resource_type: 'document', at: 't' },
        { method: 'POST', url: 'http://demo.test/app/items', resource_type: 'xhr', at: 't' },
      ],
      screenshots: {
        '001-slug': 'iterations/runs/screenshots/001.png',
      },
      violations: [],
    });
    const store = new KnowledgeStore(project);
    const audit = new AuditLog(project, 'run-1');
    const collector = new ExploreCollector(driver, store, audit, { ...settings, modules: ['示例列表'] });
    const collection = await collector.run();

    expect(collection.pages.map((page) => page.url)).toEqual([
      'http://demo.test',
      'http://demo.test/app/items',
      'http://demo.test/app/reports',
      'http://demo.test/app/items/1',
    ]);
    expect(collection.modulePages).toEqual(['http://demo.test/app/items']);
    expect(driver.gotoLog).toHaveLength(4);
    expect(collection.created).toBe(4);
    expect(collection.steps.every((step) => step.status === 'passed')).toBe(true);
    expect(collection.pages[0]?.tags).toContain('home');

    const pageEntry = store.get(collection.pages[1]?.knowledge_id as string);
    expect(pageEntry?.details.buttons).toEqual(
      expect.arrayContaining([{ text: 'Delete', disabled: false, tag: 'button' }]),
    );
    expect(pageEntry?.details.write_buttons).toEqual(['Delete']);
    expect(pageEntry?.sources[0]?.kind).toBe('runtime');

    const entities = store.list({ type: 'entity' });
    expect(entities).toHaveLength(1);
    expect(entities[0]?.details.headers).toEqual(['编号', '名称']);

    const gaps = store.list({ type: 'gap' });
    expect(gaps.some((gap) => gap.title.includes('写操作入口'))).toBe(true);
    expect(gaps.some((gap) => gap.title.includes('表单提交入口'))).toBe(true);
    expect(collection.gaps.some((gap) => gap.blocking)).toBe(false);
    expect(collection.blockers).toHaveLength(0);
    expect(audit.events.some((event) => event.action === 'page.visit')).toBe(true);

    // 截图名来自页面序号与标题的 slug。
    expect(driver.screenshotLog.length).toBe(4);
    clock.value += 1;
  });

  it('按 state_rule 判定运行态', async () => {
    const { project, settings } = setup();
    const driver = new FakeExploreDriver({
      pages: {
        'http://demo.test/edit/1': emptySnapshot('http://demo.test/edit/1', {
          title: '编辑页',
          text: '编辑态',
        }),
      },
    });
    const collection = await new ExploreCollector(
      driver,
      new KnowledgeStore(project),
      new AuditLog(project, 'run'),
      {
        ...settings,
        baseUrl: 'http://demo.test/edit/1',
        stateRule: { url_regex: '/edit/', value: 'edit' },
      },
    ).run();
    expect(collection.state).toEqual({
      value: 'edit',
      source: 'project_rule',
      evidence: 'url_regex /edit/',
    });
  });

  it('未指定模块时不做二级深挖', async () => {
    const { project, settings } = setup();
    const driver = new FakeExploreDriver({
      pages: {
        'http://demo.test': emptySnapshot('http://demo.test', {
          title: '首页',
          menuLinks: menu([{ text: '列表', href: '/list' }]),
        }),
        'http://demo.test/list': emptySnapshot('http://demo.test/list', {
          title: '列表',
          pageLinks: [{ text: '详情', href: '/list/1' }],
        }),
      },
    });
    const store = new KnowledgeStore(project);
    const collector = new ExploreCollector(driver, store, new AuditLog(project, 'run'), settings);
    const collection = await collector.run();
    expect(collection.pages.map((page) => page.url)).toEqual([
      'http://demo.test',
      'http://demo.test/list',
    ]);
    expect(driver.gotoLog).not.toContain('http://demo.test/list/1');
  });

  it('按钮菜单可点击入队，写按钮被跳过', async () => {
    const { project, settings } = setup();
    const driver = new FakeExploreDriver({
      pages: {
        'http://demo.test': emptySnapshot('http://demo.test', {
          title: '首页',
          menuButtons: [
            { text: '页面 A', index: 0 },
            { text: 'Delete', index: 1 },
          ],
        }),
        'http://demo.test/a': emptySnapshot('http://demo.test/a', { title: '页面 A' }),
      },
      menuClicks: { '页面 A': 'http://demo.test/a' },
    });
    const collection = await new ExploreCollector(
      driver,
      new KnowledgeStore(project),
      new AuditLog(project, 'run'),
      settings,
    ).run();
    expect(collection.pages.map((page) => page.url)).toEqual([
      'http://demo.test',
      'http://demo.test/a',
    ]);
    expect(driver.gotoLog).toContain('click::页面 A');
    expect(driver.gotoLog).not.toContain('click:1:Delete');
    expect(collection.gaps.some((gap) => gap.title.includes('写操作入口'))).toBe(true);
    expect(collection.blockers).toHaveLength(0);
  });

  it('菜单为空时给出阻塞缺口', async () => {
    const { project, settings } = setup();
    const driver = new FakeExploreDriver({
      pages: {
        'http://demo.test': emptySnapshot('http://demo.test', { title: '空白首页' }),
      },
    });
    const store = new KnowledgeStore(project);
    const collector = new ExploreCollector(driver, store, new AuditLog(project, 'run'), settings);
    const collection = await collector.run();
    expect(collection.pages).toHaveLength(1);
    expect(collection.gaps.some((gap) => gap.title.includes('未识别到菜单'))).toBe(true);
    expect(collection.blockers.some((blocker) => blocker.code === 'explore_gap')).toBe(true);
  });

  it('起始地址无法打开时返回阻塞结果', async () => {
    const { project, settings } = setup();
    const driver = new FakeExploreDriver({
      pages: {},
      errors: { 'http://demo.test': 'ECONNREFUSED' },
    });
    const collector = new ExploreCollector(
      driver,
      new KnowledgeStore(project),
      new AuditLog(project, 'run'),
      settings,
    );
    const collection = await collector.run();
    expect(collection.pages).toHaveLength(0);
    expect(collection.steps[0]?.status).toBe('blocked');
    expect(collection.blockers[0]?.code).toBe('navigation_failed');
  });

  it('页面导航被安全守卫拦截时停止后续探索', async () => {
    const { project, settings } = setup();
    const driver = new FakeExploreDriver({
      pages: {
        'http://demo.test': emptySnapshot('http://demo.test', {
          title: '首页',
          menuLinks: menu([
            { text: '私有页', href: '/private' },
            { text: '正常页', href: '/ok' },
          ]),
        }),
        'http://demo.test/ok': emptySnapshot('http://demo.test/ok', { title: '正常' }),
      },
      blockedErrors: { 'http://demo.test/private': '导航被拦截：重定向目标不在白名单内' },
    });
    const collection = await new ExploreCollector(
      driver,
      new KnowledgeStore(project),
      new AuditLog(project, 'run'),
      settings,
    ).run();
    expect(collection.steps.some((step) => step.status === 'blocked')).toBe(true);
    expect(collection.blockers.some((blocker) => blocker.code === 'navigation_blocked')).toBe(true);
    expect(collection.pages.map((page) => page.url)).toEqual(['http://demo.test']);
    expect(driver.gotoLog).not.toContain('http://demo.test/ok');
  });

  it('单个页面失败后继续探索并记录缺口', async () => {
    const { project, settings } = setup();
    const driver = new FakeExploreDriver({
      pages: {
        'http://demo.test': emptySnapshot('http://demo.test', {
          title: '首页',
          menuLinks: menu([
            { text: '坏页面', href: '/broken' },
            { text: '好页面', href: '/ok' },
          ]),
        }),
        'http://demo.test/ok': emptySnapshot('http://demo.test/ok', { title: '正常' }),
      },
      errors: { 'http://demo.test/broken': 'timeout' },
    });
    const collector = new ExploreCollector(
      driver,
      new KnowledgeStore(project),
      new AuditLog(project, 'run'),
      settings,
    );
    const collection = await collector.run();
    expect(collection.steps.some((step) => step.status === 'failed')).toBe(true);
    expect(collection.pages.map((page) => page.url)).toContain('http://demo.test/ok');
    expect(collection.gaps.some((gap) => gap.title.includes('页面无法访问'))).toBe(true);
  });

  it('页面上限与时间预算会停止探索', async () => {
    const { project, settings } = setup();
    const pages: Record<string, ReturnType<typeof emptySnapshot>> = {
      'http://demo.test': emptySnapshot('http://demo.test', {
        title: '首页',
        menuLinks: menu([
          { text: '一', href: '/1' },
          { text: '二', href: '/2' },
          { text: '三', href: '/3' },
        ]),
      }),
    };
    for (const suffix of ['1', '2', '3']) {
      pages[`http://demo.test/${suffix}`] = emptySnapshot(`http://demo.test/${suffix}`, {
        title: suffix,
      });
    }
    const driver = new FakeExploreDriver({ pages });
    const limitCollector = new ExploreCollector(
      driver,
      new KnowledgeStore(project),
      new AuditLog(project, 'run-1'),
      { ...settings, maxPages: 2 },
    );
    const limited = await limitCollector.run();
    expect(limited.gaps.some((gap) => gap.title.includes('页面数量上限'))).toBe(true);
    expect(limited.pages).toHaveLength(2);

    const budgetCollector = new ExploreCollector(
      new FakeExploreDriver({ pages }),
      new KnowledgeStore(project),
      new AuditLog(project, 'run-2'),
      { ...settings, budgetMs: 1, now: (() => {
        let value = 0;
        return () => {
          value += 1000;
          return value;
        };
      })() },
    );
    const budget = await budgetCollector.run();
    expect(budget.gaps.some((gap) => gap.title.includes('时间预算'))).toBe(true);
  });

  it('记录页面状态码与只读守卫事件', async () => {
    const { project, settings } = setup();
    const driver = new FakeExploreDriver({
      pages: {
        'http://demo.test': emptySnapshot('http://demo.test', {
          title: '首页',
          menuLinks: menu([{ text: '权限页', href: '/forbidden' }]),
        }),
        'http://demo.test/forbidden': emptySnapshot('http://demo.test/forbidden', {
          title: '无权限',
        }),
      },
      violations: [
        { type: 'ui', detail: '页面动作被只读守卫拦截', text: 'Delete', at: 't' },
      ],
    });
    const collector = new ExploreCollector(
      driver,
      new KnowledgeStore(project),
      new AuditLog(project, 'run'),
      { ...settings, screenshots: false },
    );
    const collection = await collector.run();
    expect(collection.violations).toHaveLength(1);
    expect(collection.gaps.some((gap) => gap.title.includes('只读守卫'))).toBe(true);

    const failing = new FakeExploreDriver({
      pages: {
        'http://demo.test': emptySnapshot('http://demo.test', {
          title: '首页',
          menuLinks: menu([{ text: '权限页', href: '/forbidden' }]),
        }),
        'http://demo.test/forbidden': emptySnapshot('http://demo.test/forbidden', { title: '无权限' }),
      },
    });
    const originalGoto = failing.goto.bind(failing);
    failing.goto = async (url: string) => {
      const result = await originalGoto(url);
      return url.includes('forbidden') ? { status: 401, url: result.url } : result;
    };
    const statusCollection = await new ExploreCollector(
      failing,
      new KnowledgeStore(project),
      new AuditLog(project, 'run-2'),
      { ...settings, screenshots: false },
    ).run();
    expect(statusCollection.steps.some((step) => step.status === 'failed')).toBe(true);
    expect(statusCollection.gaps.some((gap) => gap.blocking)).toBe(true);
  });
});
describe('探索超时统计', () => {
  it('点击超时与页面就绪超时都计入统计，其它失败不计入', () => {
    const base = {
      index: 1,
      id: 'step',
      action: 'explore_page',
      status: 'failed' as const,
      started_at: '2026-12-07T10:00:00.000Z',
      duration_ms: 1,
      target: 'http://demo.test',
      assertions: [],
      evidence: [],
    };
    const steps = [
      { ...base, error: { code: 'NAVIGATION_TIMEOUT', message: '点击超时' } },
      { ...base, id: 'step-2', error: { code: 'NAVIGATION_NOT_READY', message: '页面未就绪' } },
      { ...base, id: 'step-3', error: { code: 'NAVIGATION_FAILED', message: '导航失败' } },
      { ...base, id: 'step-4', status: 'passed' as const },
    ];
    expect(countTimeoutSteps(steps)).toBe(2);
    expect(timeoutCounts(steps)).toEqual({ click: 1, ready: 1 });
  });
});

describe('候选收敛与队列失效', () => {
  function item(text: string, key: string, inNav = true) {
    return { text, kind: 'button' as const, index: 0, key, disabled: false, in_nav: inNav };
  }

  function landing(items: ReturnType<typeof item>[]) {
    return emptySnapshot('http://demo.test', {
      title: '首页',
      menuItems: items,
      menuButtons: items.map((entry) => ({ text: entry.text, index: 0, key: entry.key })),
      buttons: [
        { text: '启 用', disabled: false, tag: 'button' },
        { text: '运行', disabled: false, tag: 'button' },
      ],
    });
  }

  it('导航容器外的按钮默认不作为菜单候选', async () => {
    const { project, settings } = setup();
    const driver = new FakeExploreDriver({
      pages: {
        'http://demo.test': landing([item('页面 A', 'm1', false), item('运行', 'm2')]),
        'http://demo.test/a': emptySnapshot('http://demo.test/a', { title: 'A' }),
        'http://demo.test/run': emptySnapshot('http://demo.test/run', { title: '运行' }),
      },
      menuClicks: { m1: 'http://demo.test/a', m2: 'http://demo.test/run' },
    });
    const collector = new ExploreCollector(
      driver,
      new KnowledgeStore(project),
      new AuditLog(project, 'content-buttons'),
      settings,
    );
    const collection = await collector.run();
    expect(collection.pages.map((page) => page.url)).toEqual([
      'http://demo.test',
      'http://demo.test/run',
    ]);
    expect(driver.gotoLog).not.toContain('click:m1:页面 A');
    expect(driver.gotoLog).toContain('click:m2:运行');
    expect(collection.skippedWriteButtons).toContain('启 用');
    expect(collection.skippedWriteButtons).not.toContain('运行');
  });

  it('allow_content_buttons 打开后内容区按钮参与候选', async () => {
    const { project, settings } = setup();
    const driver = new FakeExploreDriver({
      pages: {
        'http://demo.test': landing([item('页面 A', 'm1', false)]),
        'http://demo.test/a': emptySnapshot('http://demo.test/a', { title: 'A' }),
      },
      menuClicks: { m1: 'http://demo.test/a' },
    });
    const collector = new ExploreCollector(
      driver,
      new KnowledgeStore(project),
      new AuditLog(project, 'content-buttons-on'),
      { ...settings, allowContentButtons: true },
    );
    const collection = await collector.run();
    expect(collection.pages.map((page) => page.url)).toContain('http://demo.test/a');
  });

  it('返回页面后重建候选，稳定键消失的项立即丢弃', async () => {
    const { project, settings } = setup();
    const driver = new FakeExploreDriver({
      pages: {
        'http://demo.test': landing([item('页面 A', 'm1'), item('页面 B', 'm2')]),
        'http://demo.test/a': emptySnapshot('http://demo.test/a', { title: 'A' }),
        'http://demo.test/b': emptySnapshot('http://demo.test/b', { title: 'B' }),
      },
      menuClicks: { m1: 'http://demo.test/a', m2: 'http://demo.test/b' },
      snapshotFor: (call, url) =>
        call > 0 && url === 'http://demo.test' ? landing([item('页面 A', 'm1')]) : undefined,
    });
    const collector = new ExploreCollector(
      driver,
      new KnowledgeStore(project),
      new AuditLog(project, 'stale-queue'),
      settings,
    );
    const collection = await collector.run();
    expect(collection.pages.map((page) => page.url)).toEqual([
      'http://demo.test',
      'http://demo.test/a',
    ]);
    expect(driver.gotoLog).not.toContain('click:m2:页面 B');
    expect(collection.gaps.some((gap) => gap.title.includes('已失效'))).toBe(true);
  });

  it('页面恢复后同键候选可重新入队并点击', async () => {
    const { project, settings } = setup();
    const home = 'http://demo.test';
    const fullHome = () =>
      landing([item('去 A', 'm1'), item('去 B', 'm2'), item('去 C', 'm3')]);
    const driver = new FakeExploreDriver({
      pages: {
        [home]: fullHome(),
        'http://demo.test/a': emptySnapshot('http://demo.test/a', {
          title: 'A 页',
          menuItems: [item('回首页', 'm-home')],
        }),
        'http://demo.test/b': emptySnapshot('http://demo.test/b', {
          title: 'B 页',
          headings: ['B 页'],
        }),
        'http://demo.test/c': emptySnapshot('http://demo.test/c', {
          title: 'C 页',
          headings: ['C 页'],
        }),
      },
      menuClicks: {
        m1: 'http://demo.test/a',
        m2: 'http://demo.test/b',
        m3: 'http://demo.test/c',
        'm-home': home,
      },
      snapshotFor: (_call, url) => {
        if (url !== home) {
          return undefined;
        }
        const returnedHome = driver.gotoLog.includes('click:m-home:回首页');
        const homeVisits = driver.gotoLog.filter((entry) => entry === home).length;
        // 从 /a 返回首页时页面暂时缺少 m2、m3：队列中的 m3 被丢弃并从去重集合清理；
        // 点击“回首页”后恢复完整菜单，同键候选应能重新入队。
        if (returnedHome || homeVisits < 2) {
          return fullHome();
        }
        return landing([item('去 A', 'm1')]);
      },
    });
    const collection = await new ExploreCollector(
      driver,
      new KnowledgeStore(project),
      new AuditLog(project, 'stale-requeue'),
      { ...settings, depth: 3 },
    ).run();

    expect(collection.pages.map((page) => page.url)).toContain('http://demo.test/a');
    expect(collection.pages.map((page) => page.url)).toContain('http://demo.test/c');
    expect(driver.gotoLog).toContain('click:m3:去 C');
    expect(collection.gaps.some((gap) => gap.title.includes('已失效'))).toBe(true);
  });

  it('同一页面连续超时达到阈值后熔断剩余候选', async () => {
    const { project, settings } = setup();
    const items = Array.from({ length: 6 }, (_, index) => item(`页面 ${index}`, `m${index}`));
    const failures = Object.fromEntries(
      items.map((entry) => [`click:${entry.text}`, { message: '点击超时', reason: 'timeout' }]),
    );
    const driver = new FakeExploreDriver({
      pages: { 'http://demo.test': landing(items) },
      clickFailures: failures,
    });
    const collector = new ExploreCollector(
      driver,
      new KnowledgeStore(project),
      new AuditLog(project, 'circuit-breaker'),
      settings,
    );
    const collection = await collector.run();
    expect(driver.gotoLog.filter((entry) => entry.startsWith('click:'))).toHaveLength(3);
    expect(collection.gaps.some((gap) => gap.title.includes('连续同类超时熔断'))).toBe(true);
  });
});

describe('折叠菜单与跨状态候选重建', () => {
  function item(text: string, key: string, inNav = true) {
    return { text, kind: 'button' as const, index: 0, key, disabled: false, in_nav: inNav };
  }

  it('悬停父项后发现折叠子菜单并点击进入目标页', async () => {
    const { project, settings } = setup();
    const driver = new FakeExploreDriver({
      pages: {
        'http://demo.test': emptySnapshot('http://demo.test', {
          title: '首页',
          menuItems: [item('工具组', 'm-group')],
        }),
        'http://demo.test/tools/target': emptySnapshot('http://demo.test/tools/target', {
          title: '目标模块',
          headings: ['目标模块'],
        }),
      },
      hoverViews: {
        'm-group': emptySnapshot('http://demo.test', {
          title: '首页',
          menuItems: [item('工具组', 'm-group'), item('目标模块', 'm-target')],
        }),
      },
      menuClicks: { 'm-target': 'http://demo.test/tools/target' },
    });
    const collection = await new ExploreCollector(
      driver,
      new KnowledgeStore(project),
      new AuditLog(project, 'hover-discovery'),
      { ...settings, modules: ['目标模块'] },
    ).run();

    expect(driver.gotoLog).toContain('hover:m-group:工具组');
    expect(driver.gotoLog).toContain('click:m-target:目标模块');
    expect(collection.pages.map((page) => page.url)).toContain('http://demo.test/tools/target');
    expect(
      collection.steps.some(
        (step) => step.action === 'explore_menu' && step.readback?.discovered === 1,
      ),
    ).toBe(true);
  });

  it('父项→二级项页面按到达路径父项文案计入模块页', async () => {
    const { project, settings } = setup();
    const driver = new FakeExploreDriver({
      pages: {
        'http://demo.test': emptySnapshot('http://demo.test', {
          title: '首页',
          menuItems: [item('资产健康', 'm-health')],
        }),
        // 页面标题是外壳名、没有小标题，二级项文案也不含父项名。
        'http://demo.test/health/temp': emptySnapshot('http://demo.test/health/temp', {
          title: '业务外壳',
          breadcrumbs: ['首页 / 资产健康 / 温升分析'],
        }),
      },
      hoverViews: {
        'm-health': emptySnapshot('http://demo.test', {
          title: '首页',
          menuItems: [item('资产健康', 'm-health'), item('温升分析', 'm-temp')],
        }),
      },
      menuClicks: { 'm-temp': 'http://demo.test/health/temp' },
    });
    const collection = await new ExploreCollector(
      driver,
      new KnowledgeStore(project),
      new AuditLog(project, 'module-via'),
      { ...settings, modules: ['资产健康'] },
    ).run();

    expect(collection.modulePages).toEqual(['http://demo.test/health/temp']);
    expect(collection.blockers.some((blocker) => blocker.code === 'module_unreachable')).toBe(
      false,
    );
  });

  it('无父项路径的页面仅靠面包屑也能计入模块页', async () => {
    const { project, settings } = setup();
    const driver = new FakeExploreDriver({
      pages: {
        'http://demo.test': emptySnapshot('http://demo.test', {
          title: '首页',
          menuLinks: menu([{ text: '报表入口', href: '/reports/summary' }]),
        }),
        'http://demo.test/reports/summary': emptySnapshot('http://demo.test/reports/summary', {
          title: '业务外壳',
          breadcrumbs: ['首页 / 资产健康 / 报表'],
        }),
      },
    });
    const collection = await new ExploreCollector(
      driver,
      new KnowledgeStore(project),
      new AuditLog(project, 'module-crumb'),
      { ...settings, modules: ['资产健康'] },
    ).run();

    expect(collection.modulePages).toEqual(['http://demo.test/reports/summary']);
  });

  it('指定模块在父项文案与面包屑都未出现时仍判不可达', async () => {
    const { project, settings } = setup();
    const driver = new FakeExploreDriver({
      pages: {
        'http://demo.test': emptySnapshot('http://demo.test', {
          title: '首页',
          menuLinks: menu([{ text: '报表入口', href: '/reports/summary' }]),
        }),
        'http://demo.test/reports/summary': emptySnapshot('http://demo.test/reports/summary', {
          title: '业务外壳',
          breadcrumbs: ['首页 / 其他模块 / 报表'],
        }),
      },
    });
    const collection = await new ExploreCollector(
      driver,
      new KnowledgeStore(project),
      new AuditLog(project, 'module-unreachable'),
      { ...settings, modules: ['资产健康'] },
    ).run();

    expect(collection.modulePages).toEqual([]);
    expect(collection.blockers.some((blocker) => blocker.code === 'module_unreachable')).toBe(
      true,
    );
  });

  it('跨状态切换丢弃旧候选并按新快照重新悬停发现子菜单', async () => {
    const { project, settings } = setup();
    const driver = new FakeExploreDriver({
      pages: {
        'http://demo.test/edit': emptySnapshot('http://demo.test/edit', {
          title: '起始页',
          menuItems: [item('切换', 'm-switch'), item('旧菜单', 'm-stale')],
        }),
        'http://demo.test/run': emptySnapshot('http://demo.test/run', {
          title: '运行页',
          menuItems: [item('新分组', 'm-new-parent')],
        }),
        'http://demo.test/run/target': emptySnapshot('http://demo.test/run/target', {
          title: '目标模块',
          headings: ['目标模块'],
        }),
      },
      hoverViews: {
        'm-new-parent': emptySnapshot('http://demo.test/run', {
          title: '运行页',
          menuItems: [item('新分组', 'm-new-parent'), item('目标模块', 'm-target')],
        }),
      },
      menuClicks: {
        'm-switch': 'http://demo.test/run',
        'm-target': 'http://demo.test/run/target',
      },
      readTextFor: (_selector, url) => (url.includes('/run') ? 'view' : 'edit'),
    });
    const collection = await new ExploreCollector(
      driver,
      new KnowledgeStore(project),
      new AuditLog(project, 'state-switch'),
      {
        ...settings,
        baseUrl: 'http://demo.test/edit',
        modules: ['目标模块'],
        stateRule: { selector: '#mode', map: { edit: 'edit', view: 'view' } },
      },
    ).run();

    expect(driver.gotoLog).not.toContain('click:m-stale:旧菜单');
    expect(driver.gotoLog).toContain('hover:m-new-parent:新分组');
    expect(collection.pages.map((page) => page.url)).toContain(
      'http://demo.test/run/target',
    );
    const switchStep = collection.steps.find((step) => step.action === 'explore_state_switch');
    expect(switchStep?.readback).toMatchObject({
      from: 'edit',
      to: 'view',
    });
    expect(Number(switchStep?.readback?.dropped)).toBeGreaterThanOrEqual(1);
  });

  it('父项悬停失败按“未悬停父项”记录，不继续点击子项', async () => {
    const { project, settings } = setup();
    const driver = new FakeExploreDriver({
      pages: {
        'http://demo.test': emptySnapshot('http://demo.test', {
          title: '首页',
          menuItems: [item('工具组', 'm-group')],
        }),
      },
      hoverFailures: {
        'm-group': { message: '悬停超时', reason: 'timeout' },
      },
    });
    const collection = await new ExploreCollector(
      driver,
      new KnowledgeStore(project),
      new AuditLog(project, 'hover-fail'),
      settings,
    ).run();

    expect(collection.steps.some((step) => step.error?.code === 'MENU_HOVER_FAILED')).toBe(true);
    expect(collection.gaps.some((gap) => gap.title.includes('未能悬停') && gap.title.includes('超时'))).toBe(true);
  });

  it('恢复展开时父项悬停失败按“未悬停父项”记录并跳过子项', async () => {
    const { project, settings } = setup();
    const driver = new FakeExploreDriver({
      pages: {
        'http://demo.test': emptySnapshot('http://demo.test', {
          title: '首页',
          menuItems: [item('工具组', 'm-group')],
        }),
      },
      hoverViews: {
        'm-group': emptySnapshot('http://demo.test', {
          title: '首页',
          menuItems: [item('工具组', 'm-group'), item('目标模块', 'm-target')],
        }),
      },
      hoverFailuresAfter: {
        'm-group': { after: 1, message: '悬停超时', reason: 'timeout' },
      },
    });
    const collection = await new ExploreCollector(
      driver,
      new KnowledgeStore(project),
      new AuditLog(project, 'via-hover-fail'),
      settings,
    ).run();

    expect(collection.steps.some((step) => step.error?.code === 'MENU_HOVER_FAILED')).toBe(true);
    expect(collection.gaps.some((gap) => gap.title.includes('未能悬停'))).toBe(true);
    expect(driver.gotoLog.some((entry) => entry === 'click:m-target:目标模块')).toBe(false);
  });

  it('父项悬停后子项仍未找到时按“未展开子菜单”记录', async () => {
    const { project, settings } = setup();
    const driver = new FakeExploreDriver({
      pages: {
        'http://demo.test': emptySnapshot('http://demo.test', {
          title: '首页',
          menuItems: [item('工具组', 'm-group')],
        }),
      },
      hoverViews: {
        'm-group': emptySnapshot('http://demo.test', {
          title: '首页',
          menuItems: [item('工具组', 'm-group'), item('目标模块', 'm-target')],
        }),
      },
      clickFailures: {
        'click:目标模块': { message: '未找到菜单项', reason: 'not_found' },
      },
    });
    const collection = await new ExploreCollector(
      driver,
      new KnowledgeStore(project),
      new AuditLog(project, 'not-expanded'),
      settings,
    ).run();

    expect(collection.gaps.some((gap) => gap.title.includes('未展开子菜单'))).toBe(true);
  });
});

describe('模块可达性校验', () => {
  it('指定模块不可达时追加阻塞项与 blocked 步骤', async () => {
    const { project, settings } = setup();
    const driver = new FakeExploreDriver({
      pages: {
        'http://demo.test': emptySnapshot('http://demo.test', {
          title: '首页',
          menuLinks: menu([{ text: '列表', href: '/list' }]),
        }),
        'http://demo.test/list': emptySnapshot('http://demo.test/list', {
          title: '普通列表',
          headings: ['普通列表'],
        }),
      },
    });
    const collection = await new ExploreCollector(
      driver,
      new KnowledgeStore(project),
      new AuditLog(project, 'module-unreachable'),
      { ...settings, modules: ['不存在的模块'] },
    ).run();

    expect(collection.modulePages).toEqual([]);
    expect(collection.blockers.some((blocker) => blocker.code === 'module_unreachable')).toBe(
      true,
    );
    expect(
      collection.steps.some(
        (step) => step.status === 'blocked' && step.error?.code === 'MODULE_UNREACHABLE',
      ),
    ).toBe(true);
  });

  it('起始页本身命中模块时计入 modulePages 且不追加不可达阻塞', async () => {
    const { project, settings } = setup();
    const driver = new FakeExploreDriver({
      pages: {
        'http://demo.test/mod': emptySnapshot('http://demo.test/mod', {
          title: '模块 A',
          headings: ['模块 A'],
          menuLinks: menu([{ text: '运行报告', href: '/report' }]),
        }),
        'http://demo.test/report': emptySnapshot('http://demo.test/report', {
          title: '运行报告',
          headings: ['运行报告'],
        }),
      },
    });
    const collection = await new ExploreCollector(
      driver,
      new KnowledgeStore(project),
      new AuditLog(project, 'landing-module'),
      { ...settings, baseUrl: 'http://demo.test/mod', modules: ['模块 A'] },
    ).run();

    expect(collection.modulePages).toEqual(['http://demo.test/mod']);
    expect(
      collection.blockers.some((blocker) => blocker.code === 'module_unreachable'),
    ).toBe(false);
    expect(
      collection.steps.some((step) => step.error?.code === 'MODULE_UNREACHABLE'),
    ).toBe(false);
  });

  it('达到页数上限导致模块未覆盖时归因为未覆盖而非不可达', async () => {
    const { project, settings } = setup();
    const driver = new FakeExploreDriver({
      pages: {
        'http://demo.test': emptySnapshot('http://demo.test', {
          title: '首页',
          menuLinks: menu([{ text: '目标模块', href: '/target-module' }]),
        }),
        'http://demo.test/target-module': emptySnapshot('http://demo.test/target-module', {
          title: '目标模块',
          headings: ['目标模块'],
        }),
      },
    });
    const collection = await new ExploreCollector(
      driver,
      new KnowledgeStore(project),
      new AuditLog(project, 'module-truncated'),
      { ...settings, maxPages: 1, modules: ['目标模块'] },
    ).run();

    expect(collection.modulePages).toEqual([]);
    const blocker = collection.blockers.find((entry) => entry.code === 'module_unreachable');
    expect(blocker?.message).toContain('未覆盖到');
    expect(blocker?.message).toContain('页面数量上限');
    expect(blocker?.hint).toContain('--max-pages');
    const step = collection.steps.find((entry) => entry.error?.code === 'MODULE_UNREACHABLE');
    expect(step?.error?.message).toContain('未覆盖到');
    expect(step?.error?.hint).toContain('不代表模块不可达');
  });
});

describe('悬停父项优先级与上限', () => {
  function button(text: string, key: string) {
    return { text, kind: 'button' as const, index: 0, key, disabled: false, in_nav: true };
  }

  function landingWith(items: ReturnType<typeof button>[]) {
    return emptySnapshot('http://demo.test', { title: '首页', menuItems: items });
  }

  it('模块同名前缀父项超过通用上限时仍优先探测', async () => {
    const { project, settings } = setup();
    const items = Array.from({ length: 10 }, (_, index) =>
      button(`父项 ${index + 1}`, `p${index + 1}`),
    );
    const driver = new FakeExploreDriver({ pages: { 'http://demo.test': landingWith(items) } });
    await new ExploreCollector(
      driver,
      new KnowledgeStore(project),
      new AuditLog(project, 'hover-priority'),
      { ...settings, modules: ['父项 9'], hoverProbeLimit: 2 },
    ).run();

    expect(driver.gotoLog).toContain('hover:p9:父项 9');
  });

  it('结构选择器识别的父项不受通用上限约束', async () => {
    const { project, settings } = setup();
    const items = Array.from({ length: 10 }, (_, index) => ({
      ...button(`父项 ${index + 1}`, `p${index + 1}`),
      hover_parent: true,
    }));
    const driver = new FakeExploreDriver({ pages: { 'http://demo.test': landingWith(items) } });
    await new ExploreCollector(
      driver,
      new KnowledgeStore(project),
      new AuditLog(project, 'hover-structural-limit'),
      { ...settings, hoverProbeLimit: 2 },
    ).run();

    const hovers = driver.gotoLog.filter((entry) => entry.startsWith('hover:'));
    expect(hovers).toHaveLength(10);
  });

  it('通用父项按可配置上限探测', async () => {
    const { project, settings } = setup();
    const items = Array.from({ length: 5 }, (_, index) =>
      button(`普通 ${index + 1}`, `g${index + 1}`),
    );
    const driver = new FakeExploreDriver({ pages: { 'http://demo.test': landingWith(items) } });
    const store = new KnowledgeStore(project);
    const collection = await new ExploreCollector(
      driver,
      store,
      new AuditLog(project, 'hover-generic-limit'),
      { ...settings, hoverProbeLimit: 2 },
    ).run();

    const hovers = driver.gotoLog.filter((entry) => entry.startsWith('hover:'));
    expect(hovers).toHaveLength(2);
    const gap = store
      .list({ type: 'gap' })
      .find((entry) => entry.title.includes('悬停父项达到上限'));
    expect(gap?.summary).toContain('跳过 3 个');
    expect(gap?.summary).toContain('普通 3');
    expect(collection.gaps.some((entry) => entry.title.includes('悬停父项达到上限'))).toBe(true);
  });
});
