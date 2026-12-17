import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { PlaywrightExploreDriver, changeKind } from '../../src/core/exploreDriver.js';
import type { BrowserSession } from '../../src/core/browser.js';
import type { LoadedProject, ReadinessSpec } from '../../src/types.js';
import { cleanup, createTestProject } from '../helpers.js';

const dirs: string[] = [];
const NO_WAIT: ReadinessSpec = { mode: 'auto', timeout_ms: 0, settle_ms: 0 };

function setup(): LoadedProject {
  const project = createTestProject({ baseUrl: 'http://demo.test' });
  dirs.push(path.dirname(path.dirname(project.dir)));
  return project;
}

interface Signature {
  url: string;
  title: string;
  textHash: string;
  domNodes: number;
  textLength: number;
  interactive: number;
}

function signature(partial: Partial<Signature> & { url: string }): Signature {
  return {
    title: '首页',
    textHash: 'h0',
    domNodes: 10,
    textLength: 2,
    interactive: 1,
    ...partial,
  };
}

interface FakePageOptions {
  initial: Signature;
  count?: number;
  textMatches?: number;
  label?: string;
  clickError?: Error;
  afterClick?: () => Signature;
  afterHover?: () => Signature;
  guardViolations?: () => Array<{ type: string; detail: string; text?: string; at: string }>;
  visible?: boolean;
  enabled?: boolean;
  interactionState?: 'covered' | 'zero_size' | null;
}

function fakePage(options: FakePageOptions) {
  let current = options.initial;
  const target = {
    count: vi.fn(async () => options.count ?? 1),
    innerText: vi.fn(async () => options.label ?? ''),
    click: vi.fn(async () => {
      if (options.clickError) {
        throw options.clickError;
      }
      if (options.afterClick) {
        current = options.afterClick();
      }
    }),
    hover: vi.fn(async () => {
      if (options.afterHover) {
        current = options.afterHover();
      }
    }),
    isVisible: vi.fn(async () => options.visible ?? true),
    isEnabled: vi.fn(async () => options.enabled ?? true),
    evaluate: vi.fn(async () => options.interactionState ?? null),
  };
  const page = {
    evaluate: vi.fn(async (_fn: unknown, input?: unknown) => (input === undefined ? current : true)),
    waitForLoadState: vi.fn(async () => undefined),
    waitForTimeout: vi.fn(async () => undefined),
    url: vi.fn(() => current.url),
    locator: vi.fn(() => ({
      count: vi.fn(async () => options.count ?? 1),
      filter: vi.fn(() => ({
        count: vi.fn(async () => options.textMatches ?? options.count ?? 1),
        first: vi.fn(() => target),
      })),
      nth: vi.fn(() => target),
      first: vi.fn(() => target),
    })),
  };
  const session = {
    page,
    guardViolations: vi.fn(async () => options.guardViolations?.() ?? []),
    violations: [],
    audit: { record: vi.fn() },
    screenshot: vi.fn(async () => ({
      kind: 'screenshot' as const,
      path: 'screenshots/a.png',
      captured_at: 'now',
    })),
    requests: [
      { method: 'GET', url: 'http://demo.test/app', resource_type: 'document', at: 't' },
      { method: 'GET', url: 'http://demo.test/app.css', resource_type: 'stylesheet', at: 't' },
      { method: 'POST', url: 'http://demo.test/api/query', resource_type: 'xhr', at: 't' },
    ],
  } as unknown as BrowserSession;
  return { page, session, target };
}

function sessionWith(overrides: Record<string, unknown> = {}): BrowserSession {
  const page = {
    goto: vi.fn(async () => ({ status: () => 200 })),
    waitForLoadState: vi.fn(async () => undefined),
    waitForTimeout: vi.fn(async () => undefined),
    url: vi.fn(() => 'http://demo.test/app'),
    evaluate: vi.fn(async () => ({
      url: 'http://demo.test/app',
      title: '示例',
      headings: ['示例'],
      text: '正文',
      menuLinks: [{ text: '列表', href: '/list' }],
      menuButtons: [{ text: '页面 A', index: 0 }],
      menuItems: [{ text: '页面 A', kind: 'button', index: 0, key: 'm1', disabled: false, in_nav: true }],
      pageLinks: [{ text: '详情', href: '/list/1' }],
      buttons: [{ text: '刷新', disabled: false, tag: 'button' }],
      forms: [],
      tables: [{ headers: ['编号'], rowCount: 2 }],
    })),
    ...overrides,
  };
  return {
    page,
    requests: [
      { method: 'GET', url: 'http://demo.test/app', resource_type: 'document', at: 't' },
      { method: 'GET', url: 'http://demo.test/app.css', resource_type: 'stylesheet', at: 't' },
      { method: 'POST', url: 'http://demo.test/api/query', resource_type: 'xhr', at: 't' },
    ],
    screenshot: vi.fn(async () => ({
      kind: 'screenshot' as const,
      path: 'screenshots/a.png',
      captured_at: 'now',
    })),
    guardViolations: vi.fn(async () => []),
  } as unknown as BrowserSession;
}

afterEach(() => {
  while (dirs.length > 0) {
    cleanup(dirs.pop() as string);
  }
});

describe('playwright explore driver', () => {
  it('导航、快照、截图与网络记录', async () => {
    const project = setup();
    const session = sessionWith();
    const driver = new PlaywrightExploreDriver(session, project, NO_WAIT);
    await expect(driver.goto('http://demo.test/app')).resolves.toEqual({
      status: 200,
      url: 'http://demo.test/app',
    });
    const snapshot = await driver.snapshot('nav a');
    expect(snapshot.title).toBe('示例');
    expect(snapshot.menuLinks).toEqual([{ text: '列表', href: '/list' }]);
    expect(snapshot.tables).toEqual([{ headers: ['编号'], rowCount: 2 }]);
    expect(await driver.screenshot('a')).toMatchObject({ path: 'screenshots/a.png' });
    expect(driver.networkFrom(0).map((request) => request.resource_type)).toEqual([
      'document',
      'xhr',
    ]);
    expect(driver.networkCount()).toBe(3);
    expect(await driver.guardViolations()).toEqual([]);
    expect(driver.currentUrl()).toBe('http://demo.test/app');
  });

  it('导航无响应时状态为空', async () => {
    const project = setup();
    const session = sessionWith({ goto: vi.fn(async () => null) });
    const driver = new PlaywrightExploreDriver(session, project, NO_WAIT);
    await expect(driver.goto('http://demo.test')).resolves.toEqual({
      status: null,
      url: 'http://demo.test/app',
    });
  });

  it('不可见、禁用、被遮挡或无尺寸的项快速跳过，不触发点击', async () => {
    const project = setup();
    const cases: Array<[FakePageOptions, RegExp]> = [
      [{ initial: signature({ url: 'http://demo.test/' }), visible: false }, /不可见/],
      [{ initial: signature({ url: 'http://demo.test/' }), enabled: false }, /已禁用/],
      [
        { initial: signature({ url: 'http://demo.test/' }), interactionState: 'covered' },
        /被遮挡/,
      ],
      [
        { initial: signature({ url: 'http://demo.test/' }), interactionState: 'zero_size' },
        /无尺寸/,
      ],
    ];
    for (const [options, pattern] of cases) {
      const fake = fakePage({ label: '页面 A', ...options });
      const driver = new PlaywrightExploreDriver(fake.session, project, NO_WAIT);
      await expect(
        driver.clickMenu({ key: 'm1', text: '页面 A' }, 'nav button'),
      ).rejects.toThrow(pattern);
      expect(fake.target.click).not.toHaveBeenCalled();
    }
  });

  it('可交互的项正常点击', async () => {
    const project = setup();
    const fake = fakePage({
      initial: signature({ url: 'http://demo.test/' }),
      label: '页面 A',
      interactionState: null,
      afterClick: () => signature({ url: 'http://demo.test/a' }),
    });
    await expect(
      new PlaywrightExploreDriver(fake.session, project, NO_WAIT).clickMenu(
        { key: 'm1', text: '页面 A' },
        'nav button',
      ),
    ).resolves.toMatchObject({ changed: 'url' });
    expect(fake.target.click).toHaveBeenCalled();
  });

  it('点击菜单优先按文案重定位，并按 URL 变化判定激活', async () => {
    const project = setup();
    const fake = fakePage({
      initial: signature({ url: 'http://demo.test/' }),
      label: '页面 A',
      textMatches: 1,
      afterClick: () => signature({ url: 'http://demo.test/a', title: '页面 A', textHash: 'ha' }),
    });
    const result = await new PlaywrightExploreDriver(fake.session, project, NO_WAIT).clickMenu({ key: 'm1', text: '页面 A' }, 'nav button');
    expect(result).toEqual({ status: null, url: 'http://demo.test/a', changed: 'url' });
    expect(fake.page.locator).toHaveBeenCalledWith('[data-aitest-menu-id="m1"]');
  });

  it('点击只在 DOM 层面变化时判定为 content/dom，而非无变化', async () => {
    const project = setup();
    const byContent = fakePage({
      initial: signature({ url: 'http://demo.test/' }),
      label: '页面 A',
      afterClick: () => signature({ url: 'http://demo.test/', textHash: 'h1' }),
    });
    await expect(
      new PlaywrightExploreDriver(byContent.session, project, NO_WAIT).clickMenu({ key: 'm1', text: '页面 A' }, 'nav button'),
    ).resolves.toMatchObject({ changed: 'content' });

    const byDom = fakePage({
      initial: signature({ url: 'http://demo.test/' }),
      label: '页面 A',
      afterClick: () => signature({ url: 'http://demo.test/', domNodes: 42 }),
    });
    await expect(
      new PlaywrightExploreDriver(byDom.session, project, NO_WAIT).clickMenu({ key: 'm1', text: '页面 A' }, 'nav button'),
    ).resolves.toMatchObject({ changed: 'dom' });
  });

  it('点击后仅在悬停时展开子菜单，识别为 submenu', async () => {
    const project = setup();
    const fake = fakePage({
      initial: signature({ url: 'http://demo.test/' }),
      label: '更多',
      afterHover: () => signature({ url: 'http://demo.test/', textHash: 'h2' }),
    });
    await expect(
      new PlaywrightExploreDriver(fake.session, project, NO_WAIT).clickMenu({ key: 'm1', text: '更多' }, 'nav button'),
    ).resolves.toMatchObject({ submenu: true, changed: 'content' });
  });

  it('失败原因区分：写文案、未找到、位置已变化、无变化、超时、守卫拦截', async () => {
    const project = setup();
    const blockedDriver = new PlaywrightExploreDriver(sessionWith(), project, NO_WAIT);
    await expect(blockedDriver.clickMenu({ key: 'm1', text: 'Delete' }, 'nav button')).rejects.toThrow(/写操作/);

    const missing = fakePage({
      initial: signature({ url: 'http://demo.test/' }),
      count: 0,
      textMatches: 0,
    });
    await expect(
      new PlaywrightExploreDriver(missing.session, project, NO_WAIT).clickMenu({ key: 'm1', text: '页面 A' }, 'nav button'),
    ).rejects.toMatchObject({ details: { reason: 'not_found' } });

    const moved = fakePage({
      initial: signature({ url: 'http://demo.test/' }),
      label: '别的菜单',
      textMatches: 0,
    });
    await expect(
      new PlaywrightExploreDriver(moved.session, project, NO_WAIT).clickMenu({ key: 'm1', text: '页面 A' }, 'nav button'),
    ).rejects.toThrow(/位置已变化/);

    const unchanged = fakePage({
      initial: signature({ url: 'http://demo.test/' }),
      label: '页面 A',
    });
    await expect(
      new PlaywrightExploreDriver(unchanged.session, project, NO_WAIT).clickMenu({ key: 'm1', text: '页面 A' }, 'nav button'),
    ).rejects.toMatchObject({ details: { reason: 'no_change' } });

    const timeout = new Error('Timeout 5000ms exceeded');
    timeout.name = 'TimeoutError';
    const timedOut = fakePage({
      initial: signature({ url: 'http://demo.test/' }),
      label: '页面 A',
      clickError: timeout,
    });
    await expect(
      new PlaywrightExploreDriver(timedOut.session, project, NO_WAIT).clickMenu({ key: 'm1', text: '页面 A' }, 'nav button'),
    ).rejects.toMatchObject({ details: { reason: 'timeout' } });

    const guarded = fakePage({
      initial: signature({ url: 'http://demo.test/' }),
      label: '页面 A',
      afterClick: () => signature({ url: 'http://demo.test/a' }),
      guardViolations: () => [{ type: 'ui', detail: '拦截', text: 'Save', at: 't' }],
    });
    await expect(
      new PlaywrightExploreDriver(guarded.session, project, NO_WAIT).clickMenu({ key: 'm1', text: '页面 A' }, 'nav button'),
    ).rejects.toThrow(/只读守卫/);
  });

  it('导航配方激活支持 click/hover 并检查变化', async () => {
    const project = setup();
    const clicked = fakePage({
      initial: signature({ url: 'http://demo.test/' }),
      afterClick: () => signature({ url: 'http://demo.test/run', title: '运行', textHash: 'hr' }),
    });
    await expect(
      new PlaywrightExploreDriver(clicked.session, project, NO_WAIT).activateText(
        { text: '运行' },
        'click',
      ),
    ).resolves.toEqual({
      status: null,
      url: 'http://demo.test/run',
      changed: 'url',
    });

    const hovered = fakePage({
      initial: signature({ url: 'http://demo.test/' }),
      afterHover: () => signature({ url: 'http://demo.test/', textHash: 'h3' }),
    });
    await expect(
      new PlaywrightExploreDriver(hovered.session, project, NO_WAIT).activateText(
        { selector: '.more' },
        'hover',
      ),
    ).resolves.toMatchObject({ submenu: true, changed: 'content' });
  });

  it('导航配方激活拒绝写文案、缺失、未变化与守卫拦截', async () => {
    const project = setup();
    const base = fakePage({ initial: signature({ url: 'http://demo.test/' }), label: '运行' });
    const driver = new PlaywrightExploreDriver(base.session, project, NO_WAIT);
    await expect(driver.activateText({ text: 'Delete' }, 'click')).rejects.toThrow(/写操作/);
    await expect(driver.activateText({ text: '运行' }, 'click')).rejects.toThrow(/无变化/);

    const emptySession = {
      ...base.session,
      page: {
        ...base.page,
        locator: vi.fn(() => ({
          first: vi.fn(() => ({ count: vi.fn(async () => 0) })),
          filter: vi.fn(() => ({ first: vi.fn(() => ({ count: vi.fn(async () => 0) })) })),
        })),
      },
    } as unknown as BrowserSession;
    await expect(
      new PlaywrightExploreDriver(emptySession, project, NO_WAIT).activateText(
        { text: '不存在' },
        'click',
      ),
    ).rejects.toThrow(/未找到/);

    const guardedActivation = {
      ...base.session,
      guardViolations: vi.fn(async () => [{ type: 'ui', detail: '拦截', text: 'Save', at: 't' }]),
    } as unknown as BrowserSession;
    await expect(
      new PlaywrightExploreDriver(guardedActivation, project, NO_WAIT).activateText(
        { text: '运行' },
        'click',
      ),
    ).rejects.toThrow(/只读守卫/);
  });

  it('等待元素可见成功与超时', async () => {
    const project = setup();
    const ok = fakePage({ initial: signature({ url: 'http://demo.test/' }) });
    const okPage = { ...ok.page, waitForSelector: vi.fn(async () => ({})) };
    const okSession = { ...ok.session, page: okPage } as unknown as BrowserSession;
    await expect(
      new PlaywrightExploreDriver(okSession, project, NO_WAIT).waitForVisible('.ready', 50),
    ).resolves.toBeUndefined();

    const failingPage = {
      ...ok.page,
      waitForSelector: vi.fn(async () => {
        throw new Error('Timeout 50ms exceeded');
      }),
    };
    const failingSession = { ...ok.session, page: failingPage } as unknown as BrowserSession;
    await expect(
      new PlaywrightExploreDriver(failingSession, project, NO_WAIT).waitForVisible('.ready', 50),
    ).rejects.toMatchObject({ details: { reason: 'not_ready', selector: '.ready' } });
  });

  it('hoverMenu 支持探测模式并拒绝写文案', async () => {
    const project = setup();
    const blocked = new PlaywrightExploreDriver(fakePage({ initial: signature({ url: 'http://demo.test/' }) }).session, project, NO_WAIT);
    await expect(blocked.hoverMenu({ key: 'm1', text: 'Delete' }, 'nav button')).rejects.toThrow(
      /写操作/,
    );

    const quiet = fakePage({ initial: signature({ url: 'http://demo.test/' }), label: '页面 A' });
    await expect(
      new PlaywrightExploreDriver(quiet.session, project, NO_WAIT).hoverMenu(
        { key: 'm1', text: '页面 A' },
        'nav button',
        { requireChange: false, changeTimeoutMs: 10 },
      ),
    ).resolves.toMatchObject({ changed: 'none' });

    const expanded = fakePage({
      initial: signature({ url: 'http://demo.test/' }),
      label: '页面 A',
      afterHover: () => signature({ url: 'http://demo.test/', textHash: 'h7' }),
    });
    await expect(
      new PlaywrightExploreDriver(expanded.session, project, NO_WAIT).hoverMenu(
        { key: 'm1', text: '页面 A' },
        'nav button',
      ),
    ).resolves.toMatchObject({ submenu: true, changed: 'content' });
  });

  it('变化类型按 URL、标题、主内容、DOM 的顺序判定', () => {
    const base = signature({ url: 'http://demo.test/' });
    expect(changeKind(base, signature({ url: 'http://demo.test/a' }))).toBe('url');
    expect(changeKind(base, signature({ url: 'http://demo.test/', title: '新标题' }))).toBe('title');
    expect(changeKind(base, signature({ url: 'http://demo.test/', textHash: 'h9' }))).toBe(
      'content',
    );
    expect(changeKind(base, signature({ url: 'http://demo.test/', domNodes: 99 }))).toBe('dom');
    expect(changeKind(base, signature({ url: 'http://demo.test/' }))).toBe('none');
  });
});