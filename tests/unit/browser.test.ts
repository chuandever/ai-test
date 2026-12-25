import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AuditLog } from '../../src/core/audit.js';
import {
  assertNavigationAllowed,
  createRouteSettler,
  isLoginLandingPage,
  isLoginPageUrl,
  isPermanentBrowserError,
  isTransientBrowserError,
  launchBrowser,
  loginStatePath,
  performLogin,
  storageStatePath,
} from '../../src/core/browser.js';
import type { BrowserSession } from '../../src/core/browser.js';
import type { Browser, Page, Route } from 'playwright';
import type { LoadedProject } from '../../src/types.js';
import { cleanup, createTestProject } from '../helpers.js';

const dirs: string[] = [];
function setup(mutate?: (data: LoadedProject['data']) => void): LoadedProject {
  const project = createTestProject({ baseUrl: 'https://demo.test/app', mutate });
  dirs.push(path.dirname(path.dirname(project.dir)));
  return project;
}

function enabledProject(missingRefs = false): LoadedProject {
  return setup((data) => {
    data.auth.enabled = true;
    data.auth.login_path = '/login';
    data.auth.success_url_contains = '/app';
    if (!missingRefs) {
      data.auth.username_ref = 'env:U';
      data.auth.password_ref = 'env:P';
    }
  });
}

function stubSession(overrides: Record<string, unknown> = {}): BrowserSession {
  const page = {
    goto: vi.fn(async () => undefined),
    fill: vi.fn(async () => undefined),
    click: vi.fn(async () => undefined),
    waitForLoadState: vi.fn(async () => undefined),
    waitForURL: vi.fn(async () => undefined),
    evaluate: vi.fn(async () => undefined),
    url: vi.fn(() => 'https://demo.test/app'),
    ...overrides,
  };
  return {
    page,
    guardViolations: vi.fn(async () => []),
    saveStorageState: vi.fn(async () => 'state.json'),
    violations: [],
  } as unknown as BrowserSession;
}

afterEach(() => {
  while (dirs.length > 0) {
    cleanup(dirs.pop() as string);
  }
});

describe('browser session helpers', () => {
  it('按主机保存登录态路径', () => {
    const project = setup();
    expect(storageStatePath(project, 'demo.test')).toBe(
      path.join(project.dir, 'knowledge', 'state', 'demo.test.json'),
    );
    expect(loginStatePath(project)).toBe(storageStatePath(project, 'demo.test'));

    project.data.environments = [];
    expect(loginStatePath(project)).toBeUndefined();

    project.data.environments = [
      { id: 'bad', base_url: 'not-a-url', allowed_hosts: [], tls: 'default' },
    ];
    expect(loginStatePath(project)).toBeUndefined();
  });

  it('识别登录页地址', () => {
    const project = setup();
    project.data.auth.login_path = '/login';
    expect(isLoginPageUrl(project, 'https://demo.test/login')).toBe(true);
    expect(isLoginPageUrl(project, 'https://demo.test/login?next=/app')).toBe(true);
    expect(isLoginPageUrl(project, 'https://demo.test/en/login')).toBe(true);
    expect(isLoginPageUrl(project, 'https://demo.test/login/step2')).toBe(true);
    expect(isLoginPageUrl(project, 'https://demo.test/report/login-help')).toBe(false);
    expect(isLoginPageUrl(project, 'https://demo.test/app')).toBe(false);
    expect(isLoginPageUrl(project, 'https://sso.test/sso/login')).toBe(true);
    expect(isLoginPageUrl(project, 'not a url')).toBe(false);

    project.data.auth.login_path = '/sso/login';
    expect(isLoginPageUrl(project, 'https://demo.test/portal/sso/login?x=1')).toBe(true);
    expect(isLoginPageUrl(project, 'https://demo.test/report/sso/login-help')).toBe(false);
    project.data.auth.login_path = '/login';
    project.data.environments = [];
    expect(isLoginPageUrl(project, 'https://demo.test/login')).toBe(false);
  });

  it('落地页无 login 字样时按可见口令框判定登录页', async () => {
    const project = setup();
    const pageWith = (url: string, passwords: number, visible: boolean): Page =>
      ({
        url: () => url,
        locator: () => ({
          count: async () => passwords,
          nth: () => ({ isVisible: async () => visible }),
        }),
      }) as unknown as Page;

    expect(
      await isLoginLandingPage(project, pageWith('https://demo.test/sso/auth-entry', 1, true)),
    ).toBe(true);
    expect(
      await isLoginLandingPage(project, pageWith('https://demo.test/report', 1, false)),
    ).toBe(false);
    expect(await isLoginLandingPage(project, pageWith('https://demo.test/report', 0, true))).toBe(
      false,
    );

    project.data.auth.success_url_contains = '/app';
    expect(
      await isLoginLandingPage(project, pageWith('https://demo.test/app?tab=login', 1, true)),
    ).toBe(false);

    project.data.environments = [];
    expect(await isLoginLandingPage(project, pageWith('https://demo.test/sso/login', 1, true))).toBe(
      false,
    );
  });

  it('login_path 为根路径时按 URL 模式识别 SSO 登录页', () => {
    const project = setup();
    project.data.auth.login_path = '/';
    project.data.auth.success_url_contains = '/channel/project';
    expect(isLoginPageUrl(project, 'https://demo.test/sso/login?SAMLRequest=REQ')).toBe(true);
    expect(isLoginPageUrl(project, 'https://demo.test/login')).toBe(true);
    expect(isLoginPageUrl(project, 'https://demo.test/signin?x=1')).toBe(true);
    expect(isLoginPageUrl(project, 'https://demo.test/')).toBe(false);
    expect(isLoginPageUrl(project, 'https://demo.test/channel/project')).toBe(false);
    expect(isLoginPageUrl(project, 'https://demo.test/sso/sign-in/step')).toBe(true);
    expect(isLoginPageUrl(project, 'https://demo.test/report/login-help')).toBe(false);
    expect(isLoginPageUrl(project, 'https://demo.test/report/signin-guide')).toBe(false);
    expect(isLoginPageUrl(project, 'https://demo.test/report/overview')).toBe(false);
  });

  it('未启用登录时直接返回', async () => {
    const project = setup();
    const session = stubSession();
    await expect(performLogin(session, project, new AuditLog(project, 'run'))).resolves.toBeUndefined();
    expect(session.page.goto).not.toHaveBeenCalled();
  });

  it('缺少凭据引用时阻塞', async () => {
    const project = enabledProject(true);
    await expect(
      performLogin(stubSession(), project, new AuditLog(project, 'run'), {}),
    ).rejects.toThrow(/缺少账号或口令引用/);
  });

  it('登录成功时保存登录态', async () => {
    const project = enabledProject();
    const session = stubSession();
    const audit = new AuditLog(project, 'run');
    await performLogin(session, project, audit, { U: 'alice', P: 'secret' });
    expect(session.page.fill).toHaveBeenCalledWith('#username', 'alice');
    expect(session.page.fill).toHaveBeenCalledWith('#password', 'secret');
    expect(session.saveStorageState).toHaveBeenCalled();
    expect(audit.events.some((event) => event.action === 'login.success')).toBe(true);
    expect(JSON.stringify(audit.events)).not.toContain('secret');
  });

  it('最终地址与已记录的重定向块由导航守卫拒绝', () => {
    const project = setup();
    const votes: BrowserSession = {
      violations: [],
      audit: new AuditLog(project, 'run'),
      navigationBlock: undefined,
    } as unknown as BrowserSession;
    expect(() =>
      assertNavigationAllowed(votes, project, 'https://demo.test/app'),
    ).not.toThrow();
    expect(() =>
      assertNavigationAllowed(votes, project, 'https://evil.test/app'),
    ).toThrow(/白名单/);
    expect((votes.violations as unknown[]).length).toBe(1);

    const redirected = {
      violations: [],
      audit: new AuditLog(project, 'run'),
      navigationBlock: {
        requested: 'https://demo.test/start',
        location: 'https://evil.test/end',
        at: 'now',
      },
    } as unknown as BrowserSession;
    expect(() =>
      assertNavigationAllowed(redirected, project, 'https://demo.test/start'),
    ).toThrow(/导航被拦截/);
  });

  it('登录地址本身在白名单外时阻塞', async () => {
    const project = enabledProject();
    project.data.auth.login_path = 'https://evil.test/login';
    await expect(
      performLogin(stubSession(), project, new AuditLog(project, 'run'), { U: 'a', P: 'b' }),
    ).rejects.toThrow(/登录地址不在白名单内/);
  });

  it('登录超时与只读守卫都会阻塞', async () => {
    const project = enabledProject();
    const timeoutSession = stubSession({
      waitForURL: vi.fn(async () => Promise.reject(new Error('timeout'))),
    });
    await expect(
      performLogin(timeoutSession, project, new AuditLog(project, 'run'), { U: 'a', P: 'b' }),
    ).rejects.toMatchObject({
      code: 'BLOCKED',
      details: { category: 'environment', reason_code: 'login_unavailable' },
    });
    await expect(
      performLogin(timeoutSession, project, new AuditLog(project, 'run'), { U: 'a', P: 'b' }),
    ).rejects.toThrow(/登录未成功/);

    const guardedSession = stubSession();
    (guardedSession.guardViolations as unknown as ReturnType<typeof vi.fn>).mockResolvedValue([
      { type: 'ui', detail: '拦截', text: 'Save', at: 't' },
    ]);
    await expect(
      performLogin(guardedSession, project, new AuditLog(project, 'run'), { U: 'a', P: 'b' }),
    ).rejects.toMatchObject({
      code: 'BLOCKED',
      details: { category: 'environment', reason_code: 'login_unavailable' },
    });
    await expect(
      performLogin(guardedSession, project, new AuditLog(project, 'run'), { U: 'a', P: 'b' }),
    ).rejects.toThrow(/登录过程被只读守卫拦截/);
  });

  it('登录页明确提示账号或口令错误时判 credentials_invalid', async () => {
    const project = enabledProject();
    const alert = {
      count: vi.fn(async () => 1),
      nth: vi.fn(() => ({
        isVisible: vi.fn(async () => true),
        innerText: vi.fn(async () => 'Invalid username or password'),
      })),
    };
    const empty = { count: vi.fn(async () => 0), nth: vi.fn() };
    const session = stubSession({
      waitForURL: vi.fn(async () => Promise.reject(new Error('timeout'))),
      locator: vi.fn((selector: string) => (selector === '[role="alert"]' ? alert : empty)),
    });
    await expect(
      performLogin(session, project, new AuditLog(project, 'run'), { U: 'a', P: 'b' }),
    ).rejects.toMatchObject({
      code: 'BLOCKED',
      details: { category: 'environment', reason_code: 'credentials_invalid' },
    });
  });
});
describe('route 单次结算', () => {
  function fakeRoute(fulfillError?: Error) {
    const calls: string[] = [];
    const route = {
      fulfill: vi.fn(async () => {
        if (fulfillError) {
          throw fulfillError;
        }
        calls.push('fulfill');
      }),
      abort: vi.fn(async () => {
        calls.push('abort');
      }),
      continue: vi.fn(async () => {
        calls.push('continue');
      }),
    };
    return { route: route as unknown as Route, calls, spies: route };
  }

  it('同一 route 只结算一次', async () => {
    const project = setup();
    const { route, calls, spies } = fakeRoute();
    const settler = createRouteSettler(route, new AuditLog(project, 'route'), 'GET', 'https://demo.test/');
    expect(settler.isSettled()).toBe(false);
    await settler.settle('fulfill', { status: 200 });
    await settler.settle('abort', 'failed');
    await settler.settle('continue');
    expect(settler.isSettled()).toBe(true);
    expect(calls).toEqual(['fulfill']);
    expect(spies.fulfill).toHaveBeenCalledTimes(1);
  });

  it('支持 abort 与 continue 结算', async () => {
    const project = setup();
    const first = fakeRoute();
    await createRouteSettler(first.route, new AuditLog(project, 'r1'), 'GET', 'https://demo.test/a').settle(
      'abort',
      'blockedbyclient',
    );
    expect(first.calls).toEqual(['abort']);
    const second = fakeRoute();
    await createRouteSettler(second.route, new AuditLog(project, 'r2'), 'GET', 'https://demo.test/b').settle(
      'continue',
    );
    expect(second.calls).toEqual(['continue']);
  });

  it('重复结算的异常被捕获并记入审计，不向调用方抛出', async () => {
    const project = setup();
    const audit = new AuditLog(project, 'route-error');
    const { route } = fakeRoute(new Error('route.fulfill: Route is already handled!'));
    const settler = createRouteSettler(route, audit, 'GET', 'https://demo.test/');
    await expect(settler.settle('fulfill', { status: 200 })).resolves.toBeUndefined();
    expect(audit.events.at(-1)).toMatchObject({
      action: 'route',
      effect: 'metadata',
      decision: 'allow',
      category: 'internal_error',
    });
    expect(audit.events.at(-1)?.reason).toMatch(/已处理|已结算|already handled/i);
  });
});

describe('浏览器启动重试', () => {
  const fakeBrowser = { id: 'fake-browser' } as unknown as Browser;
  const missingEdge = () =>
    new Error(
      "browserType.launch: Chromium distribution 'msedge' is not found at /opt/microsoft/msedge/msedge",
    );
  const missingChromium = () =>
    new Error("browserType.launch: Executable doesn't exist at /opt/chromium/chrome");
  const crashed = () => new Error('browserContext.newPage: Target crashed');

  async function captureLaunchError(
    promise: Promise<unknown>,
  ): Promise<Error & { code?: string; hint?: string }> {
    try {
      await promise;
    } catch (error) {
      return error as Error & { code?: string; hint?: string };
    }
    throw new Error('预期启动失败，但实际成功');
  }

  it('区分确定性缺失与瞬态资源竞争错误', () => {
    expect(isPermanentBrowserError(missingEdge())).toBe(true);
    expect(isPermanentBrowserError(missingChromium())).toBe(true);
    expect(isPermanentBrowserError(new Error('spawn /opt/chrome ENOENT'))).toBe(true);
    expect(isPermanentBrowserError(new Error('FATAL: Socket path too long: /tmp/very/long/path'))).toBe(true);
    expect(isPermanentBrowserError(crashed())).toBe(false);

    expect(isTransientBrowserError(crashed())).toBe(true);
    expect(
      isTransientBrowserError(
        new Error('browserType.launch: Target page, context or browser has been closed'),
      ),
    ).toBe(true);
    expect(isTransientBrowserError(new Error('spawn /opt/chrome EAGAIN'))).toBe(true);
    expect(isTransientBrowserError(new Error('Resource temporarily unavailable'))).toBe(true);
    expect(
      isTransientBrowserError(new Error('browserType.launch: Timeout 15000ms exceeded.')),
    ).toBe(true);
    expect(isTransientBrowserError(new Error('浏览器会话准备超时（20ms）'))).toBe(true);
    expect(isTransientBrowserError(missingEdge())).toBe(false);
    expect(isTransientBrowserError('非 Error 值')).toBe(false);
  });

  it('缺失浏览器候选只尝试一次，瞬态失败退避后切换到可用候选', async () => {
    const project = setup();
    project.data.browser.channel = 'auto';
    const launches: Array<{ channel?: string; headless: boolean; timeout: number }> = [];
    const delays: number[] = [];
    let chromeAttempts = 0;
    const result = await launchBrowser(project, true, async (browser) => ({ browser }), {
      launch: async (options) => {
        launches.push({
          channel: options.channel,
          headless: options.headless,
          timeout: options.timeout,
        });
        if (options.channel === 'msedge') {
          throw missingEdge();
        }
        if (options.channel === undefined) {
          throw missingChromium();
        }
        chromeAttempts += 1;
        if (chromeAttempts === 1) {
          throw new Error(
            'browserType.launch: Target page, context or browser has been closed',
          );
        }
        return fakeBrowser;
      },
      sleep: async (ms) => {
        delays.push(ms);
      },
      close: async () => undefined,
    });
    expect(result.channel).toBe('chrome');
    expect(result.prepared.browser).toBe(fakeBrowser);
    expect(launches).toEqual([
      { channel: 'msedge', headless: false, timeout: 15_000 },
      { channel: 'chrome', headless: false, timeout: 15_000 },
      { channel: undefined, headless: false, timeout: 15_000 },
      { channel: 'chrome', headless: false, timeout: 15_000 },
    ]);
    expect(delays).toEqual([500]);
  });

  it('所有浏览器候选均未安装时立即失败并汇总详情', async () => {
    const project = setup();
    const launched: Array<string | undefined> = [];
    const delays: number[] = [];
    const error = await captureLaunchError(
      launchBrowser(project, false, async (browser) => browser, {
        launch: async (options) => {
          launched.push(options.channel);
          throw options.channel === 'chrome'
            ? new Error(
                "Chromium distribution 'chrome' is not found at /opt/google/chrome/chrome",
              )
            : options.channel === 'msedge'
              ? missingEdge()
              : missingChromium();
        },
        sleep: async (ms) => {
          delays.push(ms);
        },
        close: async () => undefined,
      }),
    );
    expect(launched).toEqual(['msedge', 'chrome', undefined]);
    expect(delays).toEqual([]);
    expect(error.code).toBe('ENV');
    expect(error.message).toBe('无法启动浏览器（已依次尝试 Edge / Chrome / 内置 Chromium）');
    expect(error.hint).toContain('chrome（第 1 次）');
    expect(error.hint).toContain("is not found at /opt/google/chrome/chrome");
  });

  it('瞬态失败按指数退避有界重试并在耗尽后报错', async () => {
    const project = setup();
    project.data.browser.channel = 'chrome';
    const delays: number[] = [];
    let attempts = 0;
    const error = await captureLaunchError(
      launchBrowser(project, false, async (browser) => browser, {
        launch: async () => {
          attempts += 1;
          throw new Error('spawn /opt/google/chrome/chrome EAGAIN');
        },
        sleep: async (ms) => {
          delays.push(ms);
        },
        close: async () => undefined,
      }),
    );
    expect(attempts).toBe(5);
    expect(delays).toEqual([500, 1000, 2000, 4000]);
    expect(error.message).toContain('无法启动浏览器');
    expect(error.hint).toContain('chrome（第 5 次）');
    expect(error.hint).toContain('EAGAIN');
  });

  it('准备阶段瞬态失败会关闭浏览器并重试同一候选', async () => {
    const project = setup();
    project.data.browser.channel = 'chrome';
    const closed: Browser[] = [];
    const delays: number[] = [];
    let launches = 0;
    let prepares = 0;
    const result = await launchBrowser(
      project,
      false,
      async (browser) => {
        prepares += 1;
        if (prepares === 1) {
          throw crashed();
        }
        return { ready: true, browser };
      },
      {
        launch: async () => {
          launches += 1;
          return fakeBrowser;
        },
        sleep: async (ms) => {
          delays.push(ms);
        },
        close: async (browser) => {
          closed.push(browser);
          throw new Error('already closed');
        },
      },
    );
    expect(result.channel).toBe('chrome');
    expect(result.prepared).toEqual({ ready: true, browser: fakeBrowser });
    expect(launches).toBe(2);
    expect(prepares).toBe(2);
    expect(closed).toEqual([fakeBrowser]);
    expect(delays).toEqual([500]);
  });

  it('准备阶段挂起超过单次尝试时限时关闭浏览器并重试', async () => {
    const project = setup();
    project.data.browser.channel = 'chrome';
    const closed: Browser[] = [];
    const delays: number[] = [];
    let launches = 0;
    let prepares = 0;
    const result = await launchBrowser(
      project,
      false,
      async (browser) => {
        prepares += 1;
        if (prepares === 1) {
          return new Promise<never>(() => undefined);
        }
        return browser;
      },
      {
        launch: async () => {
          launches += 1;
          return fakeBrowser;
        },
        sleep: async (ms) => {
          delays.push(ms);
        },
        close: async (browser) => {
          closed.push(browser);
        },
        attemptTimeoutMs: 20,
        closeTimeoutMs: 20,
      },
    );
    expect(result.prepared).toBe(fakeBrowser);
    expect(launches).toBe(2);
    expect(prepares).toBe(2);
    expect(closed).toEqual([fakeBrowser]);
    expect(delays).toEqual([500]);
  });

  it('关闭浏览器挂起时按关闭超时继续重试', async () => {
    const project = setup();
    project.data.browser.channel = 'chrome';
    const delays: number[] = [];
    let launches = 0;
    let prepares = 0;
    let closes = 0;
    const result = await launchBrowser(
      project,
      false,
      async (browser) => {
        prepares += 1;
        if (prepares === 1) {
          throw crashed();
        }
        return browser;
      },
      {
        launch: async () => {
          launches += 1;
          return fakeBrowser;
        },
        sleep: async (ms) => {
          delays.push(ms);
        },
        close: async () => {
          closes += 1;
          return new Promise<never>(() => undefined);
        },
        attemptTimeoutMs: 100,
        closeTimeoutMs: 15,
      },
    );
    expect(result.prepared).toBe(fakeBrowser);
    expect(launches).toBe(2);
    expect(closes).toBe(1);
    expect(delays).toEqual([500]);
  });

  it('准备阶段持续超时耗尽重试后抛出环境错误', async () => {
    const project = setup();
    project.data.browser.channel = 'chrome';
    const delays: number[] = [];
    let launches = 0;
    let closes = 0;
    const error = await captureLaunchError(
      launchBrowser(
        project,
        false,
        async () => new Promise<never>(() => undefined),
        {
          launch: async () => {
            launches += 1;
            return fakeBrowser;
          },
          sleep: async (ms) => {
            delays.push(ms);
          },
          close: async () => {
            closes += 1;
          },
          attemptTimeoutMs: 5,
          closeTimeoutMs: 5,
        },
      ),
    );
    expect(launches).toBe(5);
    expect(closes).toBe(5);
    expect(delays).toEqual([500, 1000, 2000, 4000]);
    expect(error.code).toBe('ENV');
    expect(error.message).toBe('无法启动浏览器（已依次尝试 Chrome）');
    expect(error.hint).toContain('第 5 次');
    expect(error.hint).toContain('超时');
  });

  it('准备阶段确定性错误不会被当作候选跳过', async () => {
    const project = setup();
    project.data.browser.channel = 'auto';
    const closed: Browser[] = [];
    let launches = 0;
    const failure = new Error("Executable doesn't exist at /opt/chromium/chrome");
    const error = await captureLaunchError(
      launchBrowser(
        project,
        false,
        async () => {
          throw failure;
        },
        {
          launch: async () => {
            launches += 1;
            return fakeBrowser;
          },
          sleep: async () => undefined,
          close: async (browser) => {
            closed.push(browser);
          },
        },
      ),
    );
    expect(error).toBe(failure);
    expect(launches).toBe(1);
    expect(closed).toEqual([fakeBrowser]);
  });

  it('准备阶段非瞬态错误关闭浏览器后原样抛出', async () => {
    const project = setup();
    project.data.browser.channel = 'chrome';
    const closed: Browser[] = [];
    let launches = 0;
    const failure = new Error('Unexpected token in storage state JSON');
    const error = await captureLaunchError(
      launchBrowser(
        project,
        false,
        async () => {
          throw failure;
        },
        {
          launch: async () => {
            launches += 1;
            return fakeBrowser;
          },
          sleep: async () => undefined,
          close: async (browser) => {
            closed.push(browser);
          },
        },
      ),
    );
    expect(error).toBe(failure);
    expect(launches).toBe(1);
    expect(closed).toEqual([fakeBrowser]);
  });
});
