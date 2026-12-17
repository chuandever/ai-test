import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AuditLog } from '../../src/core/audit.js';
import { PlaywrightCaseDriver } from '../../src/core/caseDriver.js';
import { AitestError } from '../../src/core/errors.js';
import { loginStatePath } from '../../src/core/browser.js';
import type { BrowserSession } from '../../src/core/browser.js';
import type { LoadedProject } from '../../src/types.js';
import { cleanup, createTestProject } from '../helpers.js';

const dirs: string[] = [];
function setup(enableAuth = false): LoadedProject {
  const project = createTestProject({ mutate: (data) => {
    data.auth.enabled = enableAuth;
    if (enableAuth) {
      data.auth.username_ref = 'env:U';
      data.auth.password_ref = 'env:P';
    }
  } });
  dirs.push(path.dirname(path.dirname(project.dir)));
  return project;
}

interface StubPage {
  goto: ReturnType<typeof vi.fn>;
  waitForLoadState: ReturnType<typeof vi.fn>;
  url: ReturnType<typeof vi.fn>;
  locator: ReturnType<typeof vi.fn>;
  fill: ReturnType<typeof vi.fn>;
  evaluate: ReturnType<typeof vi.fn>;
  click: ReturnType<typeof vi.fn>;
  waitForURL: ReturnType<typeof vi.fn>;
}

function stubPage(overrides: Partial<StubPage> = {}): StubPage {
  return {
    goto: vi.fn(async () => ({ status: () => 200 })),
    waitForLoadState: vi.fn(async () => undefined),
    url: vi.fn(() => 'http://demo.test/app'),
    locator: vi.fn(() => ({
      count: vi.fn(async () => 1),
      first: vi.fn(() => ({
        click: vi.fn(async () => undefined),
        isVisible: vi.fn(async () => true),
        innerText: vi.fn(async () => '  文本  '),
      })),
    })),
    fill: vi.fn(async () => undefined),
    evaluate: vi.fn(async () => ({ status: 200, text: '{"a":1}', contentType: 'application/json' })),
    click: vi.fn(async () => undefined),
    waitForURL: vi.fn(async () => undefined),
    ...overrides,
  };
}

function sessionFor(page: StubPage): BrowserSession {
  return {
    page,
    screenshot: vi.fn(async () => ({
      kind: 'screenshot' as const,
      path: 'screenshots/a.png',
      captured_at: 'now',
    })),
    guardViolations: vi.fn(async () => []),
    saveStorageState: vi.fn(async () => undefined),
    violations: [],
  } as unknown as BrowserSession;
}

function driver(
  project: LoadedProject,
  page: StubPage,
  env: NodeJS.ProcessEnv = {},
): PlaywrightCaseDriver {
  return new PlaywrightCaseDriver(
    sessionFor(page),
    project,
    'http://demo.test',
    new AuditLog(project, 'run'),
    env,
  );
}

afterEach(() => {
  while (dirs.length > 0) {
    cleanup(dirs.pop() as string);
  }
});

describe('playwright case driver', () => {
  it('打开页面、登录、点击、填写与查询', async () => {
    const project = setup();
    const page = stubPage();
    const subject = driver(project, page);
    expect(await subject.goto('/app')).toBe('http://demo.test/app');
    expect(page.goto).toHaveBeenCalledWith('http://demo.test/app', { waitUntil: 'domcontentloaded' });

    expect(await subject.login()).toBe('http://demo.test/app');
    expect(await subject.clickLink('示例列表')).toBe('http://demo.test/app');
    await subject.fill('#q', 'abc');
    expect(page.fill).toHaveBeenCalledWith('#q', 'abc');

    expect(await subject.query('#x')).toEqual({ visible: true, text: '文本', count: 1 });
    expect(subject.currentUrl()).toBe('http://demo.test/app');
    await expect(subject.screenshot('a')).resolves.toMatchObject({ path: 'screenshots/a.png' });
    await expect(subject.guardViolations()).resolves.toEqual([]);
  });

  it('页面打开失败时给出失败原因', async () => {
    const project = setup();
    const page = stubPage({ goto: vi.fn(async () => Promise.reject(new Error('net down'))) });
    await expect(driver(project, page).goto('/app')).rejects.toMatchObject({
      code: 'BLOCKED',
      details: { category: 'environment', reason_code: 'navigation_failed' },
    });
    await expect(driver(project, page).goto('/app')).rejects.toThrow(/打开页面失败.*net down/);

    const aitestError = new AitestError('BLOCKED', '被拦截');
    const blockedPage = stubPage({ goto: vi.fn(async () => Promise.reject(aitestError)) });
    await expect(driver(project, blockedPage).goto('/app')).rejects.toMatchObject({ code: 'BLOCKED' });
  });

  it('拒绝非法地址、写链接与不存在的链接', async () => {
    const project = setup();
    const page = stubPage();
    await expect(driver(project, page).goto('http://[bad')).rejects.toThrow(/无法解析地址/);
    await expect(driver(project, page).clickLink('Delete')).rejects.toMatchObject({ code: 'BLOCKED' });

    const missing = stubPage({
      locator: vi.fn(() => ({ count: vi.fn(async () => 0) })),
    });
    await expect(driver(project, missing).clickLink('不存在')).rejects.toThrow(/未找到链接/);
  });

  it('查找、点击、填写与查询异常都被包装', async () => {
    const project = setup();
    const countError = stubPage({
      locator: vi.fn(() => ({ count: vi.fn(async () => Promise.reject(new Error('bad selector'))) })),
    });
    await expect(driver(project, countError).clickLink('x')).rejects.toThrow(/查找链接失败/);

    const clickError = stubPage({
      locator: vi.fn(() => ({
        count: vi.fn(async () => 1),
        first: vi.fn(() => ({ click: vi.fn(async () => Promise.reject(new Error('detached'))) })),
      })),
    });
    await expect(driver(project, clickError).clickLink('x')).rejects.toThrow(/点击链接失败/);

    const fillError = stubPage({ fill: vi.fn(async () => Promise.reject(new Error('readonly'))) });
    await expect(driver(project, fillError).fill('#a', 'b')).rejects.toThrow(/填写输入框失败/);

    const queryError = stubPage({
      locator: vi.fn(() => ({ count: vi.fn(async () => Promise.reject(new Error('bad'))) })),
    });
    await expect(driver(project, queryError).query('#x')).rejects.toThrow(/查询选择器失败/);
  });

  it('查询空元素与不可见文本', async () => {
    const project = setup();
    const empty = stubPage({ locator: vi.fn(() => ({ count: vi.fn(async () => 0) })) });
    expect(await driver(project, empty).query('#x')).toEqual({
      visible: false,
      text: '',
      count: 0,
    });

    const invisible = stubPage({
      locator: vi.fn(() => ({
        count: vi.fn(async () => 1),
        first: vi.fn(() => ({
          isVisible: vi.fn(async () => Promise.reject(new Error('gone'))),
          innerText: vi.fn(async () => Promise.reject(new Error('gone'))),
        })),
      })),
    });
    expect(await driver(project, invisible).query('#x')).toEqual({
      visible: false,
      text: '',
      count: 1,
    });
  });

  it('解析 JSON 与非 JSON 响应', async () => {
    const project = setup();
    const page = stubPage();
    const subject = driver(project, page);
    const json = await subject.httpGet('/api/items');
    expect(json).toEqual({ status: 200, body: { a: 1 }, raw: '{"a":1}' });

    page.evaluate = vi.fn(async () => ({ status: 200, text: 'hello', contentType: 'text/plain' }));
    const text = await subject.httpGet('/text');
    expect(text.body).toBe('hello');

    page.evaluate = vi.fn(async () => ({ status: 200, text: '{bad', contentType: 'application/json' }));
    const malformed = await subject.httpGet('/bad-json');
    expect(malformed.body).toBe('{bad');

    page.evaluate = vi.fn(async () => Promise.reject(new Error('offline')));
    await expect(subject.httpGet('/api')).rejects.toThrow(/请求失败.*offline/);
  });

  it('登录会透传项目配置', async () => {
    const project = setup(true);
    const page = stubPage();
    page.url = vi.fn(() => 'http://demo.test/app');
    const session = {
      page,
      screenshot: vi.fn(),
      guardViolations: vi.fn(async () => []),
      saveStorageState: vi.fn(async () => 'state.json'),
      violations: [],
    } as unknown as BrowserSession;
    const audit = new AuditLog(project, 'run');
    const subject = new PlaywrightCaseDriver(session, project, 'http://demo.test', audit, {
      U: 'user',
      P: 'pass',
    });
    await expect(subject.login()).resolves.toBe('http://demo.test/app');
    expect(page.fill).toHaveBeenCalledTimes(2);
  });

  it('已保存登录态有效时复用会话，不再填写登录表单', async () => {
    const project = setup(true);
    const statePath = loginStatePath(project) as string;
    fs.mkdirSync(path.dirname(statePath), { recursive: true });
    fs.writeFileSync(statePath, JSON.stringify({ cookies: [], origins: [] }), 'utf8');
    const page = stubPage({ locator: vi.fn(() => ({ count: vi.fn(async () => 0) })) });
    page.url = vi.fn(() => 'http://demo.test/app');
    const audit = new AuditLog(project, 'run');
    const subject = new PlaywrightCaseDriver(
      sessionFor(page),
      project,
      'http://demo.test',
      audit,
      { U: 'user', P: 'pass' },
    );

    await expect(subject.login()).resolves.toBe('http://demo.test/app');
    expect(page.goto).toHaveBeenCalledWith('http://demo.test', { waitUntil: 'domcontentloaded' });
    expect(page.fill).not.toHaveBeenCalled();
    expect(audit.events.some((event) => event.action === 'login.reuse')).toBe(true);
  });

  it('已保存登录态失效时自动重新登录', async () => {
    const project = setup(true);
    const statePath = loginStatePath(project) as string;
    fs.mkdirSync(path.dirname(statePath), { recursive: true });
    fs.writeFileSync(statePath, JSON.stringify({ cookies: [], origins: [] }), 'utf8');
    const page = stubPage();
    page.url = vi.fn(() => 'http://demo.test/login');

    await expect(driver(project, page, { U: 'user', P: 'pass' }).login()).resolves.toBe(
      'http://demo.test/login',
    );
    expect(page.fill).toHaveBeenCalledTimes(2);
  });

  it('探测登录态失败时回落到正式登录', async () => {
    const project = setup(true);
    const statePath = loginStatePath(project) as string;
    fs.mkdirSync(path.dirname(statePath), { recursive: true });
    fs.writeFileSync(statePath, JSON.stringify({ cookies: [], origins: [] }), 'utf8');
    const page = stubPage({
      goto: vi
        .fn()
        .mockRejectedValueOnce(new Error('net down'))
        .mockResolvedValue({ status: () => 200 }),
    });
    page.url = vi.fn(() => 'http://demo.test/app');

    await expect(driver(project, page, { U: 'user', P: 'pass' }).login()).resolves.toBe(
      'http://demo.test/app',
    );
    expect(page.fill).toHaveBeenCalledTimes(2);
  });

  it('缺少账号引用时抛出待补输入错误，不冒充登录失败', async () => {
    const project = setup(true);
    project.data.auth.username_ref = undefined;
    const page = stubPage();
    await expect(driver(project, page).login()).rejects.toMatchObject({
      code: 'CONFIG_MISSING_INPUT',
    });
    expect(page.fill).not.toHaveBeenCalled();
  });

  it('凭据环境变量缺失时抛出待补输入错误', async () => {
    const project = setup(true);
    const page = stubPage();
    await expect(driver(project, page).login()).rejects.toMatchObject({
      code: 'CONFIG_MISSING_INPUT',
    });
  });
});

describe('read-only click/select driver', () => {
  function clickSession(options: {
    count?: number;
    label?: string;
    guard?: Array<{ type: string; detail: string; text?: string; at: string }>;
    blockedRequests?: Array<{ type: string; detail: string; method?: string; url?: string; at: string }>;
  } = {}): { session: BrowserSession; target: { click: ReturnType<typeof vi.fn> } } {
    const target = {
      click: vi.fn(async () => {
        if (options.blockedRequests) {
          (sessionRef.violations as unknown[]).push(...options.blockedRequests);
        }
      }),
      innerText: vi.fn(async () => options.label ?? '页签'),
      count: vi.fn(async () => options.count ?? 1),
    };
    const locator = {
      count: vi.fn(async () => options.count ?? 1),
      first: vi.fn(() => target),
      filter: vi.fn(() => ({ count: vi.fn(async () => options.count ?? 1), first: vi.fn(() => target) })),
    };
    const page = {
      locator: vi.fn(() => locator),
      waitForLoadState: vi.fn(async () => undefined),
      url: vi.fn(() => 'http://demo.test/app'),
    };
    const sessionRef = {
      page,
      violations: [],
      guardViolations: vi.fn(async () => options.guard ?? []),
      audit: { record: vi.fn() },
    } as unknown as BrowserSession & { violations: unknown[] };
    return { session: sessionRef, target };
  }

  function selectSession(options: {
    native?: boolean;
    triggerCount?: number;
    triggerLabel?: string;
    optionLabel?: string;
    optionCount?: number;
    optionIndex?: number;
    guard?: Array<{ type: string; detail: string; text?: string; at: string }>;
    blockedRequests?: Array<{ type: string; detail: string; method?: string; url?: string; at: string }>;
    ariaSelected?: string;
    disabled?: boolean;
  } = {}) {
    const option = {
      click: vi.fn(async () => {
        if (options.blockedRequests) {
          (sessionRef.violations as unknown[]).push(...options.blockedRequests);
        }
      }),
      innerText: vi.fn(async () => options.optionLabel ?? '选项二'),
      count: vi.fn(async () => options.optionCount ?? 1),
      getAttribute: vi.fn(async (name?: string) =>
        name === 'aria-selected' ? (options.ariaSelected ?? null) : null,
      ),
      isDisabled: vi.fn(async () => options.disabled === true),
      isVisible: vi.fn(async () => true),
      isChecked: vi.fn(async () => false),
      scrollIntoViewIfNeeded: vi.fn(async () => undefined),
      locator: vi.fn(() => ({
        first: vi.fn(function (this: unknown) {
          return this;
        }),
        count: vi.fn(async () => 0),
      })),
    };
    const emptyOption = { ...option, count: vi.fn(async () => 0) };
    const optionsLocator = {
      first: vi.fn(() => ({ waitFor: vi.fn(async () => undefined) })),
      filter: vi.fn(({ hasText }: { hasText?: string }) => ({
        first: vi.fn(() =>
          hasText === undefined || (options.optionLabel ?? '选项二').includes(hasText)
            ? option
            : emptyOption,
        ),
      })),
      nth: vi.fn(() => option),
      evaluateAll: vi.fn(async () => options.optionIndex ?? 0),
      count: vi.fn(async () => options.optionCount ?? 1),
    };
    const trigger = {
      count: vi.fn(async () => options.triggerCount ?? 1),
      evaluate: vi.fn(async (_fn: unknown, argument?: unknown) => {
        if (options.native) {
          return argument === undefined ? true : (options.optionLabel ?? '选项二');
        }
        return false;
      }),
      innerText: vi.fn(async () => options.triggerLabel ?? '区域'),
      click: vi.fn(async () => undefined),
      first: vi.fn(function (this: unknown) { return this; }),
    };
    const page = {
      locator: vi.fn(() => trigger),
      keyboard: { press: vi.fn(async () => undefined) },
      waitForTimeout: vi.fn(async () => undefined),
      selectOption: vi.fn(async () => undefined),
      waitForLoadState: vi.fn(async () => undefined),
      url: vi.fn(() => 'http://demo.test/app'),
    };
    const sessionRef = {
      page,
      violations: [],
      guardViolations: vi.fn(async () => options.guard ?? []),
      audit: { record: vi.fn() },
    } as unknown as BrowserSession & { violations: unknown[] };
    // options locator is selected by a different selector than trigger
    page.locator = vi.fn((selector: string) =>
      selector === '.area' ? trigger : optionsLocator,
    ) as unknown as typeof page.locator;
    return { session: sessionRef, option, page };
  }

  it('click 支持任意元素、文本过滤与写文案拒绝', async () => {
    const project = setup();
    const first = clickSession({ label: '页签二' });
    await expect(
      new PlaywrightCaseDriver(first.session, project, 'http://demo.test', new AuditLog(project, 'r'), {}).click(
        '[role="tab"]',
        '页签二',
      ),
    ).resolves.toBe('http://demo.test/app');

    const missing = clickSession({ count: 0 });
    await expect(
      new PlaywrightCaseDriver(missing.session, project, 'http://demo.test', new AuditLog(project, 'r'), {}).click('#none'),
    ).rejects.toThrow(/未找到可点击元素/);

    const blocked = clickSession({ label: 'Delete' });
    await expect(
      new PlaywrightCaseDriver(blocked.session, project, 'http://demo.test', new AuditLog(project, 'r'), {}).click('#delete'),
    ).rejects.toThrow(/写操作/);

    const guarded = clickSession({
      guard: [{ type: 'ui', detail: '拦截', text: 'Save', at: 't' }],
    });
    await expect(
      new PlaywrightCaseDriver(guarded.session, project, 'http://demo.test', new AuditLog(project, 'r'), {}).click('#save'),
    ).rejects.toThrow(/只读守卫/);

    const networkBlocked = clickSession({
      blockedRequests: [
        { type: 'network', detail: 'POST 未声明只读', method: 'POST', url: 'http://demo.test/api', at: 't' },
      ],
    });
    await expect(
      new PlaywrightCaseDriver(networkBlocked.session, project, 'http://demo.test', new AuditLog(project, 'r'), {}).click('#write'),
    ).rejects.toThrow(/被拦截的写请求/);
  });

  it('select 支持原生下拉与自定义下拉', async () => {
    const project = setup();
    const native = selectSession({ native: true });
    await expect(
      new PlaywrightCaseDriver(native.session, project, 'http://demo.test', new AuditLog(project, 'r'), {}).select({
        selector: '.area',
        text: '选项二',
      }),
    ).resolves.toEqual(['选项二']);
    expect((native.page as unknown as { selectOption: ReturnType<typeof vi.fn> }).selectOption).toHaveBeenCalled();

    const custom = selectSession({});
    await expect(
      new PlaywrightCaseDriver(custom.session, project, 'http://demo.test', new AuditLog(project, 'r'), {}).select({
        selector: '.area',
        text: '选项二',
        option_selector: '[role="option"]',
      }),
    ).resolves.toEqual(['选项二']);

    const byValue = selectSession({ optionIndex: 1 });
    await expect(
      new PlaywrightCaseDriver(byValue.session, project, 'http://demo.test', new AuditLog(project, 'r'), {}).select({
        selector: '.area',
        value: 'two',
      }),
    ).resolves.toEqual(['选项二']);
  });

  it('select 支持多选 values 与移动端原生多选', async () => {
    const project = setup();
    const native = selectSession({ native: true });
    await expect(
      new PlaywrightCaseDriver(native.session, project, 'http://demo.test', new AuditLog(project, 'r'), {}).select({
        selector: '.area',
        values: ['选项一', '选项二'],
      }),
    ).resolves.toEqual(['选项一', '选项二']);
    expect((native.page as unknown as { selectOption: ReturnType<typeof vi.fn> }).selectOption).toHaveBeenCalledWith(
      '.area',
      [{ label: '选项一' }, { label: '选项二' }],
    );

    const custom = selectSession({});
    await expect(
      new PlaywrightCaseDriver(custom.session, project, 'http://demo.test', new AuditLog(project, 'r'), {}).select({
        selector: '.area',
        values: ['甲', '乙'],
      }),
    ).resolves.toEqual(['选项二', '选项二']);
    expect(custom.option.click).toHaveBeenCalledTimes(2);
  });

  it('select 缺少目标、禁用选项与 aria-selected 未生效时分别处理', async () => {
    const project = setup();
    await expect(
      new PlaywrightCaseDriver(selectSession({}).session, project, 'http://demo.test', new AuditLog(project, 'r'), {}).select({
        selector: '.area',
        values: ['  '],
      }),
    ).rejects.toThrow(/缺少目标选项/);

    await expect(
      new PlaywrightCaseDriver(selectSession({ disabled: true }).session, project, 'http://demo.test', new AuditLog(project, 'r'), {}).select({
        selector: '.area',
        text: '选项二',
      }),
    ).rejects.toThrow(/下拉选项不可用/);

    const retried = selectSession({ ariaSelected: 'false' });
    await expect(
      new PlaywrightCaseDriver(retried.session, project, 'http://demo.test', new AuditLog(project, 'r'), {}).select({
        selector: '.area',
        text: '选项二',
      }),
    ).resolves.toEqual(['选项二']);
    expect(retried.option.click).toHaveBeenCalledTimes(2);
  });

  it('select 的错误与阻塞分支', async () => {
    const project = setup();
    const missingTrigger = selectSession({ triggerCount: 0 });
    await expect(
      new PlaywrightCaseDriver(missingTrigger.session, project, 'http://demo.test', new AuditLog(project, 'r'), {}).select({
        selector: '.area',
        text: '选项二',
      }),
    ).rejects.toThrow(/未找到下拉/);

    const blockedNative = selectSession({ native: true, optionLabel: 'Delete' });
    await expect(
      new PlaywrightCaseDriver(blockedNative.session, project, 'http://demo.test', new AuditLog(project, 'r'), {}).select({
        selector: '.area',
        text: 'Delete',
      }),
    ).rejects.toThrow(/下拉选项属于写操作/);

    const blockedTrigger = selectSession({ triggerLabel: 'Delete' });
    await expect(
      new PlaywrightCaseDriver(blockedTrigger.session, project, 'http://demo.test', new AuditLog(project, 'r'), {}).select({
        selector: '.area',
        text: '选项二',
      }),
    ).rejects.toThrow(/下拉入口文案/);

    const missingValue = selectSession({ optionIndex: -1 });
    await expect(
      new PlaywrightCaseDriver(missingValue.session, project, 'http://demo.test', new AuditLog(project, 'r'), {}).select({
        selector: '.area',
        value: 'none',
      }),
    ).rejects.toThrow(/未找到下拉选项/);

    const missingOption = selectSession({ optionCount: 0 });
    await expect(
      new PlaywrightCaseDriver(missingOption.session, project, 'http://demo.test', new AuditLog(project, 'r'), {}).select({
        selector: '.area',
        text: '不存在',
      }),
    ).rejects.toThrow(/未找到下拉选项/);

    const blockedOption = selectSession({ optionLabel: 'Delete' });
    await expect(
      new PlaywrightCaseDriver(blockedOption.session, project, 'http://demo.test', new AuditLog(project, 'r'), {}).select({
        selector: '.area',
        text: 'Delete',
      }),
    ).rejects.toThrow(/下拉选项属于写操作/);

    const guarded = selectSession({
      guard: [{ type: 'ui', detail: '拦截', text: 'Save', at: 't' }],
    });
    await expect(
      new PlaywrightCaseDriver(guarded.session, project, 'http://demo.test', new AuditLog(project, 'r'), {}).select({
        selector: '.area',
        text: '选项二',
      }),
    ).rejects.toThrow(/只读守卫/);

    const networkBlocked = selectSession({
      blockedRequests: [
        { type: 'network', detail: 'POST 未声明只读', method: 'POST', url: 'http://demo.test/api', at: 't' },
      ],
    });
    await expect(
      new PlaywrightCaseDriver(networkBlocked.session, project, 'http://demo.test', new AuditLog(project, 'r'), {}).select({
        selector: '.area',
        text: '选项二',
      }),
    ).rejects.toThrow(/被拦截的写请求/);
  });
});

describe('批量文本与响应捕获', () => {
  it('读取批量文本、等待/读取响应并返回控制台错误', async () => {
    const project = setup();
    const page = stubPage({
      locator: vi.fn(() => ({
        allInnerTexts: vi.fn(async () => ['甲', '乙']),
      })),
    });
    const session = sessionFor(page) as unknown as {
      network?: { waitFor: ReturnType<typeof vi.fn>; last: ReturnType<typeof vi.fn> };
      consoleErrors?: Array<{ level: 'error'; text: string; at: string }>;
    };
    const exchange = {
      id: 'net-1',
      interfaces: ['items'],
      method: 'GET',
      url: 'http://demo.test/api/items',
      status: 200,
      at: 'now',
    };
    session.network = {
      waitFor: vi.fn(async () => exchange),
      last: vi.fn(() => exchange),
    };
    session.consoleErrors = [{ level: 'error', text: 'boom', at: 'now' }];
    const subject = new PlaywrightCaseDriver(
      session as unknown as BrowserSession,
      project,
      'http://demo.test',
      new AuditLog(project, 'r'),
      {},
    );
    await expect(subject.texts('td.vendor')).resolves.toEqual(['甲', '乙']);
    await expect(subject.waitForResponse({ interfaceId: 'items' })).resolves.toBe(exchange);
    expect(subject.lastResponse({})).toBe(exchange);
    expect(subject.consoleErrors()).toHaveLength(1);
  });

  it('未启用捕获时返回 undefined，文本读取失败给出明确错误', async () => {
    const project = setup();
    const bare = new PlaywrightCaseDriver(
      sessionFor(stubPage()),
      project,
      'http://demo.test',
      new AuditLog(project, 'r'),
      {},
    );
    await expect(bare.waitForResponse({})).resolves.toBeUndefined();
    expect(bare.lastResponse({})).toBeUndefined();

    const failingPage = stubPage({
      locator: vi.fn(() => ({
        allInnerTexts: vi.fn(async () => {
          throw new Error('boom');
        }),
      })),
    });
    const failing = new PlaywrightCaseDriver(
      sessionFor(failingPage),
      project,
      'http://demo.test',
      new AuditLog(project, 'r'),
      {},
    );
    await expect(failing.texts('td')).rejects.toThrow(/批量读取文本失败/);
  });
});

describe('只读守卫分类与下载能力边界', () => {
  function guardSession(page: StubPage, texts: string[]): BrowserSession {
    return {
      ...sessionFor(page),
      guardViolations: vi.fn(async () =>
        texts.map((text) => ({ type: 'click', text, detail: text })),
      ),
    } as unknown as BrowserSession;
  }

  it('点击写类文案时落 tool/write_guard，不退化为通用 blocked', async () => {
    const project = setup();
    const page = stubPage({
      locator: vi.fn(() => ({
        count: vi.fn(async () => 1),
        first: vi.fn(() => ({
          click: vi.fn(async () => undefined),
          isVisible: vi.fn(async () => true),
          innerText: vi.fn(async () => '  保存  '),
        })),
      })),
    });
    const error = await driver(project, page)
      .click('#save')
      .catch((caught: unknown) => caught);
    expect(error).toMatchObject({
      code: 'BLOCKED',
      details: { category: 'tool', reason_code: 'write_guard' },
    });
  });

  it('守卫记录命中时与文案判定使用同一分类', async () => {
    const project = setup();
    const page = stubPage();
    const subject = new PlaywrightCaseDriver(
      guardSession(page, ['保存']),
      project,
      'http://demo.test',
      new AuditLog(project, 'r'),
      {},
    );
    await expect(subject.click('#ok')).rejects.toMatchObject({
      code: 'BLOCKED',
      details: { category: 'tool', reason_code: 'write_guard' },
    });

  });

  it('悬停与按键被守卫拦截时同样落 write_guard', async () => {
    const project = setup();
    const page = {
      ...stubPage(),
      waitForTimeout: vi.fn(async () => undefined),
      locator: vi.fn(() => ({
        count: vi.fn(async () => 1),
        first: vi.fn(() => ({
          count: vi.fn(async () => 1),
          waitFor: vi.fn(async () => undefined),
          scrollIntoViewIfNeeded: vi.fn(async () => undefined),
          hover: vi.fn(async () => undefined),
          press: vi.fn(async () => undefined),
          innerText: vi.fn(async () => '菜单'),
          isVisible: vi.fn(async () => true),
        })),
      })),
    } as unknown as StubPage;
    const subject = new PlaywrightCaseDriver(
      guardSession(page, ['保存']),
      project,
      'http://demo.test',
      new AuditLog(project, 'r'),
      {},
    );
    await expect(subject.hover('#menu')).rejects.toMatchObject({
      details: { category: 'tool', reason_code: 'write_guard' },
    });
    await expect(subject.press('Escape', '#menu')).rejects.toMatchObject({
      details: { category: 'tool', reason_code: 'write_guard' },
    });
  });

  it('下载事件超时按 tool/download_failed 阻断，不判用例失败', async () => {
    const project = setup();
    const page = {
      ...stubPage(),
      locator: vi.fn(() => ({
        count: vi.fn(async () => 1),
        first: vi.fn(() => ({
          count: vi.fn(async () => 1),
          click: vi.fn(async () => undefined),
          innerText: vi.fn(async () => '导出'),
          isVisible: vi.fn(async () => true),
        })),
      })),
      waitForEvent: vi.fn(async () => {
        throw new Error('page.waitForEvent: Timeout 3000ms exceeded');
      }),
    } as unknown as StubPage;
    const error = await driver(project, page)
      .download({ selector: '#export', timeout_ms: 3000 })
      .catch((caught: unknown) => caught);
    expect(error).toMatchObject({
      code: 'BLOCKED',
      details: { category: 'tool', reason_code: 'download_failed' },
    });
    expect((error as Error).message).toContain('下载动作未发生');
  });

  it('声明地址下载返回空响应体时判失败', async () => {
    const project = setup();
    const session = {
      ...sessionFor(stubPage()),
      context: {
        request: {
          get: vi.fn(async () => ({
            ok: () => true,
            status: () => 200,
            headers: () => ({ 'content-type': 'text/csv' }),
            url: () => 'http://demo.test/export.csv',
            body: async () => Buffer.alloc(0),
          })),
        },
      },
    } as unknown as BrowserSession;
    const subject = new PlaywrightCaseDriver(
      session,
      project,
      'http://demo.test',
      new AuditLog(project, 'r'),
      {},
    );
    const error = await subject
      .download({ url: '/export.csv' })
      .catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: 'FAILED' });
    expect((error as Error).message).toContain('下载文件为空');
  });

  it('下载已触发但文件为空仍判失败，并给出明确原因', async () => {
    const project = setup();
    const dir = path.join(project.dir, 'runs', 'downloads', 'downloads');
    const download = {
      url: () => 'http://demo.test/export.csv',
      suggestedFilename: () => 'export.csv',
      saveAs: async (target: string) => {
        fs.writeFileSync(target, '');
      },
    };
    const page = {
      ...stubPage(),
      locator: vi.fn(() => ({
        count: vi.fn(async () => 1),
        first: vi.fn(() => ({
          count: vi.fn(async () => 1),
          click: vi.fn(async () => undefined),
          innerText: vi.fn(async () => '导出'),
          isVisible: vi.fn(async () => true),
        })),
      })),
      waitForEvent: vi.fn(async () => download),
    } as unknown as StubPage;
    const error = await driver(project, page)
      .download({ selector: '#export' })
      .catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: 'FAILED' });
    expect((error as Error).message).toContain('下载文件为空');
    expect(fs.existsSync(dir) ? fs.readdirSync(dir) : []).toEqual([]);
  });
});
