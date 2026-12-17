import { assertNavigationAllowed, type BrowserSession } from './browser.js';
import { AitestError, blockedError } from './errors.js';
import { isBlockedActionText } from './policy.js';
import { DEFAULT_READINESS, waitForPageReady } from './readiness.js';
import type { ReadinessSpec } from '../types.js';
import type { CapturedRequest, EvidenceRef, GuardViolation, LoadedProject } from '../types.js';

export interface LinkItem {
  text: string;
  href: string;
}

export interface MenuButtonItem {
  text: string;
  index: number;
  key?: string;
}

export interface MenuItem {
  text: string;
  kind: 'link' | 'button';
  href?: string;
  index: number;
  /** 稳定键：文案 + DOM 结构路径的哈希，用于重渲染后重新定位。 */
  key: string;
  disabled: boolean;
  /** 是否位于导航容器或显式菜单角色内；页面内容区的按钮默认不算菜单项。 */
  in_nav: boolean;
  /** 由结构选择器识别出的子菜单父项（悬停后展开子项），用于优先级排序。 */
  hover_parent?: boolean;
  /** 来自 body 顶层浮层（portal popup）的菜单项；只在悬停发现阶段入队。 */
  portal?: boolean;
  /** 页面常驻的固定/绝对定位操作条内的项：保留为页面证据，但不进入普通点击/跳转队列。 */
  overlay?: boolean;
}

export interface ButtonItem {
  text: string;
  disabled: boolean;
  tag: string;
}

export interface FormItem {
  action: string;
  method: string;
  fields: string[];
}

export interface TableItem {
  headers: string[];
  rowCount: number;
}

export interface PageSnapshot {
  url: string;
  title: string;
  /** 页面面包屑文本（按容器去重）；用于识别页面归属，不与全局导航混用。 */
  breadcrumbs: string[];
  headings: string[];
  text: string;
  menuLinks: LinkItem[];
  menuButtons: MenuButtonItem[];
  menuItems: MenuItem[];
  pageLinks: LinkItem[];
  buttons: ButtonItem[];
  forms: FormItem[];
  tables: TableItem[];
}

export type ChangeKind = 'url' | 'title' | 'content' | 'dom' | 'none';

export interface GotoResult {
  status: number | null;
  url: string;
  /** 点击/悬停后观察到的变化类型；none 表示 URL、标题、主内容与 DOM 均未变化。 */
  changed?: ChangeKind;
  /** true 表示只是展开了子菜单（DOM 变化但未换页），由调用方继续收集下层菜单。 */
  submenu?: boolean;
}

export interface HoverOptions {
  /** true 时要求悬停必须产生变化；探测折叠菜单时传 false。 */
  requireChange?: boolean;
  /** 等待悬停产生变化的最长时间；探测场景可缩短以控制耗时。 */
  changeTimeoutMs?: number;
}

export interface ExploreDriver {
  goto: (url: string) => Promise<GotoResult>;
  clickMenu: (target: { key?: string; text: string }, menuSelector: string) => Promise<GotoResult>;
  hoverMenu: (
    target: { key?: string; text: string },
    menuSelector: string,
    options?: HoverOptions,
  ) => Promise<GotoResult>;
  activateText: (
    target: { text?: string; selector?: string },
    action: 'click' | 'hover',
    options?: { requireChange?: boolean },
  ) => Promise<GotoResult>;
  waitForVisible: (selector: string, timeoutMs?: number) => Promise<void>;
  /** 把指针移出菜单区域，关闭仅由 hover 维持的子菜单，避免影响后续点击判定。 */
  movePointerAway: () => Promise<void>;
  readText: (selector: string) => Promise<string>;
  snapshot: (menuSelector: string) => Promise<PageSnapshot>;
  screenshot: (name: string) => Promise<EvidenceRef | undefined>;
  networkFrom: (index: number) => CapturedRequest[];
  networkCount: () => number;
  guardViolations: () => Promise<GuardViolation[]>;
  currentUrl: () => string;
}

interface PageSignature {
  url: string;
  title: string;
  /** 主内容全文哈希（不截断），用于判断异步渲染后的文本变化。 */
  textHash: string;
  domNodes: number;
  textLength: number;
  interactive: number;
}

interface ActionLocator {
  click: (options?: { timeout?: number }) => Promise<void>;
  hover: (options?: { timeout?: number }) => Promise<void>;
  isVisible?: () => Promise<boolean>;
  isEnabled?: () => Promise<boolean>;
  evaluate?: <T>(fn: (element: Element) => T) => Promise<T>;
}

const CLICK_TIMEOUT_MS = 3_000;
const HOVER_CHANGE_TIMEOUT_MS = 1_500;

const INTERACTION_REASONS: Record<string, string> = {
  not_visible: '不可见',
  disabled: '已禁用',
  covered: '被遮挡',
  zero_size: '无尺寸',
};

function actionReason(error: unknown): 'timeout' | 'not_ready' {
  const name = error instanceof Error ? error.name : '';
  const message = error instanceof Error ? error.message : String(error);
  return name === 'TimeoutError' || /timeout/i.test(message) ? 'timeout' : 'not_ready';
}

function actionError(
  message: string,
  hint: string,
  reason:
    | 'timeout'
    | 'not_ready'
    | 'no_change'
    | 'not_found'
    | 'not_visible'
    | 'disabled'
    | 'covered'
    | 'zero_size',
  extra: Record<string, unknown> = {},
): AitestError {
  return new AitestError('FAILED', message, {
    hint,
    details: { reason, stage: 'activate', ...extra },
  });
}

export function changeKind(before: PageSignature, after: PageSignature): ChangeKind {
  if (before.url !== after.url) {
    return 'url';
  }
  if (before.title !== after.title) {
    return 'title';
  }
  if (before.textHash !== after.textHash) {
    return 'content';
  }
  if (
    before.domNodes !== after.domNodes ||
    before.textLength !== after.textLength ||
    before.interactive !== after.interactive
  ) {
    return 'dom';
  }
  return 'none';
}

export class PlaywrightExploreDriver implements ExploreDriver {
  private readonly session: BrowserSession;
  private readonly project: LoadedProject;
  private readonly readiness: ReadinessSpec;
  private snapshotCount = 0;

  constructor(
    session: BrowserSession,
    project: LoadedProject,
    readiness: ReadinessSpec = project.data.explore.readiness ?? DEFAULT_READINESS,
  ) {
    this.session = session;
    this.project = project;
    this.readiness = readiness;
  }

  async goto(url: string): Promise<GotoResult> {
    const response = await this.session.page.goto(url, { waitUntil: 'domcontentloaded' });
    assertNavigationAllowed(this.session, this.project, this.session.page.url());
    await waitForPageReady(this.session.page, this.readiness);
    assertNavigationAllowed(this.session, this.project, this.session.page.url());
    return { status: response ? response.status() : null, url: this.session.page.url() };
  }

  async waitForVisible(selector: string, timeoutMs?: number): Promise<void> {
    const timeout = timeoutMs ?? this.readiness.timeout_ms;
    try {
      await this.session.page.waitForSelector(selector, { state: 'visible', timeout });
    } catch (error) {
      throw new AitestError('FAILED', `等待元素可见失败：${selector}（${timeout}ms）`, {
        hint: '确认选择器与页面加载顺序；元素延迟渲染时可延长等待时间。',
        details: { reason: 'not_ready', stage: 'wait_for', selector, error: String(error) },
      });
    }
  }

  /** 页面在不同渲染阶段的可比较特征：URL、标题、主内容全文哈希与 DOM 规模。 */
  private async signature(): Promise<PageSignature> {
    /* v8 ignore start -- 回调在浏览器页面上下文执行，Node 端覆盖率无法采集 */
    return this.session.page.evaluate(() => {
      const body = document.body;
      const main =
        (document.querySelector('main,[role="main"]') as HTMLElement | null) ?? body ?? null;
      const text = (main?.innerText ?? '').replace(/\s+/g, ' ').trim();
      let hash = 2166136261;
      for (let index = 0; index < text.length; index += 1) {
        hash ^= text.charCodeAt(index);
        hash = Math.imul(hash, 16777619);
      }
      return {
        url: window.location.href,
        title: document.title,
        textHash: (hash >>> 0).toString(16),
        domNodes: body ? body.getElementsByTagName('*').length : 0,
        textLength: (body?.innerText ?? '').length,
        interactive: document.querySelectorAll('a[href],button,[role="button"]').length,
      };
    });
    /* v8 ignore stop */
  }

  private async pause(ms: number): Promise<void> {
    const page = this.session.page as typeof this.session.page & {
      waitForTimeout?: (value: number) => Promise<void>;
    };
    if (typeof page.waitForTimeout === 'function') {
      await page.waitForTimeout(ms).catch(() => undefined);
      return;
    }
    await new Promise<void>((resolve) => {
      setTimeout(resolve, ms);
    });
  }

  private async settle(): Promise<void> {
    await this.session.page
      .waitForLoadState('networkidle', { timeout: 5000 })
      .catch(() => undefined);
    if (this.readiness.settle_ms > 0) {
      await this.pause(this.readiness.settle_ms);
    }
  }

  private async waitForChange(
    before: PageSignature,
    timeoutMs: number,
  ): Promise<{ signature: PageSignature; changed: ChangeKind }> {
    const started = Date.now();
    let latest = await this.signature();
    let changed = changeKind(before, latest);
    while (changed === 'none' && Date.now() - started < timeoutMs) {
      const remaining = timeoutMs - (Date.now() - started);
      await this.pause(Math.min(100, Math.max(10, remaining)));
      latest = await this.signature();
      changed = changeKind(before, latest);
    }
    return { signature: latest, changed };
  }

  private menuLocator(key: string) {
    return this.session.page.locator(`[data-aitest-menu-id="${key}"]`);
  }

  /** 按稳定键（文案 + 结构路径）定位菜单项；元素被重渲染后重新快照再定位。 */
  private async locateMenu(
    target: { key?: string; text: string },
    menuSelector: string,
  ): Promise<ActionLocator & { innerText?: () => Promise<string> }> {
    const page = this.session.page;
    if (target.key) {
      const byKey = this.menuLocator(target.key);
      if ((await byKey.count()) > 0) {
        return byKey.first();
      }
      await this.snapshot(menuSelector);
      if ((await byKey.count()) > 0) {
        return byKey.first();
      }
    }
    const tagged = await page.evaluate(
      /* v8 ignore start -- 回调在浏览器页面上下文执行，Node 端覆盖率无法采集 */
      (input: { selector: string; text: string }) => {
        const normalize = (value: string | null | undefined): string =>
          (value || '').replace(/\s+/g, ' ').trim();
        const nodes = Array.from(document.querySelectorAll(input.selector));
        const wanted = normalize(input.text);
        const exact = nodes.find((node) => normalize(node.textContent) === wanted);
        const partial =
          exact ?? nodes.find((node) => normalize(node.textContent).includes(wanted));
        if (!partial) {
          return false;
        }
        partial.setAttribute('data-aitest-menu-id', 'fallback');
        return true;
      },
      /* v8 ignore stop */
      { selector: menuSelector, text: target.text },
    );
    if (tagged) {
      const byText = this.menuLocator('fallback');
      if ((await byText.count()) > 0) {
        return byText.first();
      }
    }
    throw actionError(
      `未找到菜单项："${target.text}"（选择器 ${menuSelector} 中无可点击项）`,
      '确认页面菜单结构，或在 project.yaml 调整 explore.menu_selectors；不可见/禁用/被遮挡的项不会被点击。',
      'not_found',
      { menu_selector: menuSelector, key: target.key },
    );
  }

  /**
   * 点击/悬停前的快速可交互性判断：可见但禁用、被遮挡或无尺寸的元素直接跳过，
   * 避免每个无效项都等满点击超时。返回原因代码，可交互时返回 undefined。
   */
  private async interactionProblem(
    locator: ActionLocator,
  ): Promise<'not_visible' | 'disabled' | 'covered' | 'zero_size' | undefined> {
    if (typeof locator.isVisible === 'function') {
      const visible = await locator.isVisible().catch(() => true);
      if (!visible) {
        return 'not_visible';
      }
    }
    if (typeof locator.isEnabled === 'function') {
      const enabled = await locator.isEnabled().catch(() => true);
      if (!enabled) {
        return 'disabled';
      }
    }
    if (typeof locator.evaluate === 'function') {
      const state = await locator
        .evaluate((element) => {
          /* v8 ignore start -- 回调在浏览器页面上下文执行，Node 端覆盖率无法采集 */
          const rect = element.getBoundingClientRect();
          if (rect.width === 0 || rect.height === 0) {
            return 'zero_size';
          }
          const x = rect.left + rect.width / 2;
          const y = rect.top + rect.height / 2;
          if (x < 0 || y < 0 || x > window.innerWidth || y > window.innerHeight) {
            // 视口外由点击动作滚动到可见，交给 Playwright 处理。
            return null;
          }
          const top = document.elementFromPoint(x, y);
          if (!top) {
            return 'covered';
          }
          return top === element || element.contains(top) || top.contains(element)
            ? null
            : 'covered';
          /* v8 ignore stop */
        })
        .catch(() => null);
      if (state === 'zero_size' || state === 'covered') {
        return state;
      }
    }
    return undefined;
  }

  private async activateLocator(
    locator: ActionLocator,
    label: string,
    action: 'click' | 'hover',
    options: {
      relocate?: () => ActionLocator | Promise<ActionLocator>;
      requireChange?: boolean;
      changeTimeoutMs?: number;
    } = {},
  ): Promise<GotoResult> {
    const { relocate, requireChange = true } = options;
    const changeTimeout = options.changeTimeoutMs ?? HOVER_CHANGE_TIMEOUT_MS;
    const startedAt = Date.now();
    const problem = await this.interactionProblem(locator);
    if (problem) {
      throw actionError(
        `跳过不可交互项："${label}"（${INTERACTION_REASONS[problem] ?? problem}）`,
        '元素不可见、已禁用、被遮挡或无尺寸；确认页面状态后再探索，或用导航配方声明有效入口。',
        problem,
        { stage: 'interaction_precheck', label },
      );
    }
    const before = await this.signature();
    let target = locator;

    if (action === 'hover') {
      try {
        await target.hover({ timeout: CLICK_TIMEOUT_MS });
      } catch (error) {
        throw actionError(`悬停失败：${label}`, '确认元素可见且未被遮挡。', actionReason(error), {
          elapsed_ms: CLICK_TIMEOUT_MS,
        });
      }
      const hovered = await this.waitForChange(before, changeTimeout);
      if (hovered.changed === 'none') {
        if (!requireChange) {
          // 仅用于恢复父菜单展开状态：已经展开时没有变化是正常结果。
          return { status: null, url: hovered.signature.url, changed: 'none' };
        }
        throw actionError(
          `悬停后未展开子菜单或产生变化："${label}"`,
          '确认目标元素是 hover 菜单入口；必要时在导航配方中改用 click。',
          'no_change',
          { elapsed_ms: changeTimeout },
        );
      }
      return { status: null, url: hovered.signature.url, changed: hovered.changed, submenu: true };
    }

    try {
      await target.click({ timeout: CLICK_TIMEOUT_MS });
    } catch (error) {
      if (!relocate) {
        throw actionError(
          `点击${actionReason(error) === 'timeout' ? '超时' : '失败'}（元素无法交互）："${label}"`,
          '元素可能被遮挡、禁用或持续重渲染；确认页面就绪后重试，或改用导航配方。',
          actionReason(error),
          { elapsed_ms: CLICK_TIMEOUT_MS, error: String(error) },
        );
      }
      // 元素可能在异步渲染中被替换：重新定位后只重试一次。
      try {
        target = await relocate();
        await target.click({ timeout: CLICK_TIMEOUT_MS });
      } catch (second) {
        const reason = actionReason(second);
        throw actionError(
          `点击${reason === 'timeout' ? '超时' : '失败'}（元素无法交互，重新定位后仍失败）："${label}"`,
          '元素可能被遮挡、禁用或持续重渲染；确认页面就绪后重试，或改用导航配方。',
          reason,
          { elapsed_ms: CLICK_TIMEOUT_MS, error: String(second) },
        );
      }
    }

    await this.settle();
    assertNavigationAllowed(this.session, this.project, this.session.page.url());
    const violations = await this.session.guardViolations().catch(() => []);
    if (violations.length > 0) {
      throw blockedError(
        `动作被只读守卫拦截：${violations.map((item) => item.text ?? item.detail).join(', ')}`,
      );
    }
    const after = await this.signature();
    const changed = changeKind(before, after);
    if (changed !== 'none') {
      return { status: null, url: after.url, changed };
    }

    // 部分菜单点击后不换页，只在悬停时展开子菜单；结果改判为“展开子菜单”。
    try {
      await target.hover({ timeout: CLICK_TIMEOUT_MS });
      const hovered = await this.waitForChange(before, HOVER_CHANGE_TIMEOUT_MS);
      if (hovered.changed !== 'none') {
        return { status: null, url: hovered.signature.url, changed: hovered.changed, submenu: true };
      }
    } catch {
      // 悬停失败时保留下面的“无变化”结论。
    }
    throw actionError(
      `点击后页面无变化："${label}"（URL、标题、主内容哈希、DOM 节点数均未改变）`,
      '菜单应产生导航或内容变化；仅展开/收起时请改用 hover 步骤或项目级导航配方。',
      'no_change',
      { elapsed_ms: Date.now() - startedAt },
    );
  }

  /**
   * 按稳定键定位菜单项并核对文案；键失效或文案不符时重新快照后只重试一次。
   * 返回实际文案，供动作错误提示使用。
   */
  private async resolveMenu(
    target: { key?: string; text: string },
    menuSelector: string,
  ): Promise<{ element: ActionLocator & { innerText?: () => Promise<string> }; label: string }> {
    const locate = () => this.locateMenu(target, menuSelector);
    let element = await locate();
    let label =
      (element.innerText ? await element.innerText().catch(() => '') : '').trim() || target.text;
    if (
      target.text &&
      label &&
      !label.includes(target.text) &&
      !target.text.includes(label)
    ) {
      // 稳定键命中了文案不符的元素（例如页面结构变化导致键失效）：重新快照后再试一次。
      await this.snapshot(menuSelector);
      element = await locate();
      label =
        (element.innerText ? await element.innerText().catch(() => '') : '').trim() || target.text;
      if (label && !label.includes(target.text) && !target.text.includes(label)) {
        throw actionError(
          `菜单项位置已变化："${target.text}"（稳定键命中 "${label}"）`,
          '确认菜单文案是否随登录态或权限变化；可用导航配方声明显式入口。',
          'not_found',
          { menu_selector: menuSelector, key: target.key, actual_label: label },
        );
      }
    }
    return { element, label };
  }

  async clickMenu(
    target: { key?: string; text: string },
    menuSelector: string,
  ): Promise<GotoResult> {
    if (isBlockedActionText(target.text, this.project.data.policy)) {
      throw blockedError(`菜单文案属于写操作，已拒绝点击："${target.text}"`);
    }
    await waitForPageReady(this.session.page, this.readiness);
    const { element, label } = await this.resolveMenu(target, menuSelector);
    return this.activateLocator(element, label, 'click', {
      relocate: () => this.locateMenu(target, menuSelector),
    });
  }

  /** 悬停菜单项，用于展开折叠的二级菜单；不传 requireChange 时要求必须产生变化。 */
  async hoverMenu(
    target: { key?: string; text: string },
    menuSelector: string,
    options: HoverOptions = {},
  ): Promise<GotoResult> {
    if (isBlockedActionText(target.text, this.project.data.policy)) {
      throw blockedError(`菜单文案属于写操作，已拒绝悬停："${target.text}"`);
    }
    await waitForPageReady(this.session.page, this.readiness);
    const { element, label } = await this.resolveMenu(target, menuSelector);
    return this.activateLocator(element, label, 'hover', {
      requireChange: options.requireChange ?? true,
      changeTimeoutMs: options.changeTimeoutMs,
    });
  }

  async activateText(
    target: { text?: string; selector?: string },
    action: 'click' | 'hover',
    options: { requireChange?: boolean } = {},
  ): Promise<GotoResult> {
    const page = this.session.page;
    const label = target.text ?? target.selector ?? '';
    if (target.text && isBlockedActionText(target.text, this.project.data.policy)) {
      throw blockedError(`导航步骤文案属于写操作，已拒绝："${target.text}"`);
    }
    await waitForPageReady(page, this.readiness);
    const locate = () =>
      target.selector
        ? page.locator(target.selector).first()
        : page
            .locator('a[href],button,[role="menuitem"],[role="tab"],[role="button"]')
            .filter({ hasText: target.text ?? '' })
            .first();
    const locator = locate();
    if ((await locator.count()) === 0) {
      throw actionError(
        `未找到导航目标：${label}`,
        '确认文案或选择器；元素可能在页面就绪后才渲染。',
        'not_found',
        { selector: target.selector, text: target.text },
      );
    }
    return this.activateLocator(locator, label, action, {
      relocate: locate,
      requireChange: options.requireChange,
    });
  }

  async readText(selector: string): Promise<string> {
    return this.session.page.locator(selector).first().innerText().catch(() => '');
  }

  async movePointerAway(): Promise<void> {
    await this.session.page.mouse.move(0, 0).catch(() => undefined);
    await this.pause(50);
  }

  async snapshot(menuSelector: string): Promise<PageSnapshot> {
    const hoverParentSelector = this.project.data.explore.hover_parent_selector ?? '';
    const firstSnapshot = this.snapshotCount === 0;
    this.snapshotCount += 1;
    /* v8 ignore start -- 回调在浏览器页面上下文执行，Node 端覆盖率无法采集 */
    const raw = await this.session.page.evaluate((input) => {
      const { selector, hoverParentSelector, firstSnapshot } = input;
      const INTERACTIVE =
        'a[href],button,[role="menuitem"],[role="tab"],[role="button"],input[type="button"],input[type="submit"]';
      const clean = (value: string | null | undefined): string =>
        (value || '').replace(/\s+/g, ' ').trim();
      const label = (element: Element): string => {
        if (element instanceof HTMLInputElement) {
          return clean(element.value || element.getAttribute('aria-label'));
        }
        return clean(
          element.textContent ||
            element.getAttribute('aria-label') ||
            element.getAttribute('title') ||
            '',
        );
      };
      /** 只取元素自身的直接文本；避免把折叠子菜单的隐藏文案算进父项标题。 */
      const ownText = (element: Element): string =>
        clean(
          Array.from(element.childNodes)
            .filter((node) => node.nodeType === Node.TEXT_NODE)
            .map((node) => node.textContent || '')
            .join(' '),
        );
      /** 子菜单父项的标题：优先直接文本，其次首个可见子元素，避免把折叠子项文案算进父项标题。 */
      const hoverLabel = (element: Element): string => {
        const own = ownText(element);
        if (own.length > 0) {
          return own.slice(0, 120);
        }
        const visibleChild = Array.from(element.querySelectorAll('*')).find(
          (child) => child.getClientRects().length > 0 && clean(child.textContent).length > 0,
        );
        return clean(
          visibleChild?.textContent ||
            element.getAttribute('aria-label') ||
            element.getAttribute('title') ||
            element.textContent ||
            '',
        ).slice(0, 120);
      };
      const linkItems = (nodes: Element[]): Array<{ text: string; href: string }> =>
        nodes
          .map((node) => ({
            text: label(node),
            href: (node.getAttribute('href') || '').trim(),
          }))
          .filter((item) => item.text.length > 0 && item.href.length > 0);

      const structuralPath = (element: Element): string => {
        const parts: string[] = [];
        let node: Element | null = element;
        while (node && node !== document.body && parts.length < 12) {
          const parent: Element | null = node.parentElement;
          if (!parent) {
            break;
          }
          let rank = 0;
          for (const sibling of Array.from(parent.children)) {
            if (sibling === node) {
              break;
            }
            if (sibling.tagName === node.tagName) {
              rank += 1;
            }
          }
          parts.unshift(`${node.tagName.toLowerCase()}[${rank}]`);
          node = parent;
        }
        return parts.join('/');
      };
      const menuKey = (element: Element, text: string): string => {
        const seed = `${text}::${structuralPath(element)}`;
        let hash = 2166136261;
        for (let index = 0; index < seed.length; index += 1) {
          hash ^= seed.charCodeAt(index);
          hash = Math.imul(hash, 16777619);
        }
        return `m${(hash >>> 0).toString(16)}`;
      };
      const isDisabled = (element: Element): boolean =>
        ((element instanceof HTMLButtonElement || element instanceof HTMLInputElement) &&
          element.disabled) ||
        element.getAttribute('aria-disabled') === 'true';
      const inNavigationContainer = (element: Element): boolean => {
        if (element.matches('[role="menuitem"],[role="tab"]')) {
          return true;
        }
        return Boolean(
          element.closest(
            'nav,[role="navigation"],[role="menu"],[role="menubar"],[role="tablist"],aside,header',
          ),
        );
      };
      const isCovered = (element: Element): boolean => {
        const rect = element.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) {
          return true;
        }
        const inViewport =
          rect.bottom > 0 &&
          rect.top < window.innerHeight &&
          rect.right > 0 &&
          rect.left < window.innerWidth;
        if (!inViewport) {
          // 视口外的元素由点击动作滚动到可见，不在此判为遮挡。
          return false;
        }
        const point = document.elementFromPoint(
          rect.left + rect.width / 2,
          rect.top + rect.height / 2,
        );
        return !point || !(element === point || element.contains(point));
      };
      // 只枚举可交互的菜单项：不可见、禁用、被遮挡的项不进入候选，避免无效点击与超时。
      const queryAll = (value: string): Element[] => {
        if (!value.trim()) {
          return [];
        }
        try {
          return Array.from(document.querySelectorAll(value));
        } catch {
          // 项目声明的选择器非法时不影响基础菜单枚举。
          return [];
        }
      };
      const rawNodes = Array.from(document.querySelectorAll(selector)).map((node, index) => ({
        node,
        index,
      }));
      const sourceNodes =
        rawNodes.length > 0
          ? rawNodes
          : Array.from(document.querySelectorAll('a[href]')).map((node, index) => ({
              node,
              index,
            }));
      // 带子菜单的父项不一定命中 menu_selector：优先按结构识别（嵌套列表 / aria 展开语义），
      // 不依赖任何框架类名；自定义结构由项目级 hover_parent_selector 补充。
      const structuralCandidates = queryAll('li:has(ul), [aria-haspopup], [aria-expanded]');
      // 同一父项可能同时命中多个结构选择器：只保留最内层节点，优先悬停承载文案的元素。
      const structuralParents = structuralCandidates.filter(
        (node) => !structuralCandidates.some((other) => other !== node && node.contains(other)),
      );
      const hoverParents: Element[] = [];
      const seenParents = new Set<Element>();
      for (const node of [...structuralParents, ...queryAll(hoverParentSelector)]) {
        if (!seenParents.has(node)) {
          seenParents.add(node);
          hoverParents.push(node);
        }
      }
      // body 顶层定位容器分两类处理：
      // - portal：hover 期间新出现、或本身带菜单语义的浮层，参与悬停发现；
      // - overlay：页面常驻的固定/绝对定位操作条，属于页面本体，不作为悬停父项。
      // 两者都保留在页面证据（链接/按钮/写入口）中，只影响候选入队。
      const topLevelPositioned = Array.from(document.body.children).filter((node) => {
        if (node.parentElement !== document.body) {
          return false;
        }
        const style = window.getComputedStyle(node);
        if (style.position !== 'absolute' && style.position !== 'fixed') {
          return false;
        }
        if (node.querySelector('main,nav,h1')) {
          return false;
        }
        return Array.from(node.querySelectorAll(`${INTERACTIVE},li`)).some(
          (child) =>
            child.getClientRects().length > 0 && clean(child.textContent).length > 0,
        );
      });
      const freshTopLevel = new Set(
        topLevelPositioned.filter((node) => node.getAttribute('data-aitest-seen') !== '1'),
      );
      for (const node of Array.from(document.body.children)) {
        node.setAttribute('data-aitest-seen', '1');
      }
      const hasMenuSemantics = (node: Element): boolean =>
        Boolean(
          node.matches('[role="menu"],[role="listbox"],[role="tree"]') ||
            node.querySelector(
              '[role="menu"],[role="listbox"],[role="tree"],[role="menuitem"],[role="option"],[role="treeitem"]',
            ),
        );
      const portalContainers = topLevelPositioned.filter(
        (node) => hasMenuSemantics(node) || (!firstSnapshot && freshTopLevel.has(node)),
      );
      const overlayContainers = topLevelPositioned.filter(
        (node) => !portalContainers.includes(node),
      );
      const collectContainerNodes = (containers: Element[]): Set<Element> => {
        const result = new Set<Element>();
        for (const container of containers) {
          const nodes = Array.from(container.querySelectorAll(`${INTERACTIVE},li`)).filter(
            (node) =>
              node.getClientRects().length > 0 &&
              !isDisabled(node) &&
              clean(node.textContent).length > 0,
          );
          // 只保留最深的可交互节点，避免 li 与内部链接重复入队。
          for (const node of nodes.filter(
            (candidate) => !nodes.some((other) => other !== candidate && candidate.contains(other)),
          )) {
            result.add(node);
          }
        }
        return result;
      };
      const portalNodes = collectContainerNodes(portalContainers);
      const overlayNodes = collectContainerNodes(overlayContainers);
      // 父项及其可交互后代都视为菜单语义，避免不在 nav/aside 内的侧栏菜单被过滤。
      const hoverRelated = new Set<Element>();
      for (const parent of hoverParents) {
        hoverRelated.add(parent);
        for (const child of Array.from(parent.querySelectorAll(INTERACTIVE))) {
          hoverRelated.add(child);
        }
      }
      const candidateNodes: Element[] = [];
      const seenNodes = new Set<Element>();
      const pushNode = (node: Element): void => {
        if (!seenNodes.has(node)) {
          seenNodes.add(node);
          candidateNodes.push(node);
        }
      };
      for (const { node } of sourceNodes) {
        pushNode(node);
      }
      for (const parent of hoverParents) {
        pushNode(parent);
        for (const child of Array.from(parent.querySelectorAll(INTERACTIVE))) {
          pushNode(child);
        }
      }
      for (const node of portalNodes) {
        pushNode(node);
      }
      for (const node of overlayNodes) {
        pushNode(node);
      }
      const menuEntries = candidateNodes
        .filter((node) => node.getClientRects().length > 0 && !isDisabled(node) && !isCovered(node))
        .map((node, index) => {
          const isHoverParent = seenParents.has(node);
          const isPortal = portalNodes.has(node);
          const isOverlay = overlayNodes.has(node);
          const text = isHoverParent ? hoverLabel(node) : label(node);
          if (text.length === 0) {
            return undefined;
          }
          const key = menuKey(node, text);
          node.setAttribute('data-aitest-menu-id', key);
          const href = (node.getAttribute('href') || '').trim();
          const inNav = inNavigationContainer(node) || hoverRelated.has(node) || isPortal || isOverlay;
          // 父项必须按 button 处理，否则悬停探测会把它当作链接跳过。
          if (href.length > 0 && !isHoverParent) {
            return {
              text,
              kind: 'link' as const,
              href,
              index,
              key,
              disabled: false,
              in_nav: inNav,
              ...(isPortal ? { portal: true } : {}),
              ...(isOverlay ? { overlay: true } : {}),
            };
          }
          const clickable =
            isHoverParent ||
            isPortal ||
            isOverlay ||
            node.matches(
              'button,[role="menuitem"],[role="tab"],[role="button"],input[type="button"],input[type="submit"]',
            );
          return clickable
            ? {
                text,
                kind: 'button' as const,
                index,
                key,
                disabled: false,
                in_nav: inNav,
                ...(isHoverParent ? { hover_parent: true } : {}),
                ...(isPortal ? { portal: true } : {}),
                ...(isOverlay ? { overlay: true } : {}),
              }
            : undefined;
        })
        .filter((item): item is Exclude<typeof item, undefined> => item !== undefined);
      const menuLinks = menuEntries
        .filter(
          (entry): entry is Extract<(typeof menuEntries)[number], { kind: 'link' }> =>
            entry.kind === 'link' && !entry.portal && !entry.overlay,
        )
        .map((entry) => ({ text: entry.text, href: entry.href }))
        .filter((item) => item.text.length > 0 && item.href.length > 0);
      const menuItems = menuEntries;
      const menuButtons = menuEntries
        .filter(
          (entry) => entry.kind === 'button' && entry.in_nav && !entry.portal && !entry.overlay,
        )
        .map((entry) => ({ text: entry.text, index: entry.index, key: entry.key }));
      // 页面证据不做浮层/操作条剔除：链接与按钮（含写入口）都要进入统计与报告。
      const pageLinks = linkItems(Array.from(document.querySelectorAll('a[href]')));

      const buttons = Array.from(
        document.querySelectorAll('button, [role="button"], input[type="submit"]'),
      )
        .map((node) => ({
          text: label(node),
          disabled:
            (node as HTMLButtonElement).disabled ||
            node.getAttribute('aria-disabled') === 'true',
          tag: node.tagName.toLowerCase(),
        }))
        .filter((item) => item.text.length > 0);

      const forms = Array.from(document.querySelectorAll('form')).map((form) => ({
        action: form.getAttribute('action') || '',
        method: (form.getAttribute('method') || 'get').toUpperCase(),
        fields: Array.from(form.querySelectorAll('input,select,textarea'))
          .map((field) => field.getAttribute('name') || '')
          .filter((name) => name.length > 0),
      }));

      const tables = Array.from(document.querySelectorAll('table')).map((table) => {
        const headers = Array.from(table.querySelectorAll('thead th')).map((th) =>
          clean(th.textContent),
        );
        if (headers.length === 0) {
          const firstRow = table.querySelector('tr');
          if (firstRow) {
            for (const cell of Array.from(firstRow.querySelectorAll('th,td'))) {
              headers.push(clean(cell.textContent));
            }
          }
        }
        return {
          headers: headers.filter((item) => item.length > 0),
          rowCount:
            table.querySelectorAll('tbody tr').length ||
            Math.max(0, table.querySelectorAll('tr').length - 1),
        };
      });

      const headings = Array.from(document.querySelectorAll('h1,h2,h3'))
        .map((heading) => clean(heading.textContent))
        .filter((item) => item.length > 0)
        .slice(0, 12);

      // 面包屑是页面级归属信息：取最外层容器文本，避免逐级节点重复；
      // 只认语义/类名明确的容器，避免把普通导航误当成页面归属。
      const crumbSelector =
        '[aria-label*="breadcrumb" i],[class*="breadcrumb" i],[class*="crumb" i],[data-testid*="breadcrumb" i]';
      const crumbNodes = Array.from(document.querySelectorAll(crumbSelector)).filter(
        (node) => clean(node.textContent).length > 0,
      );
      const breadcrumbs = crumbNodes
        .filter(
          (node) =>
            !crumbNodes.some((other) => other !== node && other.contains(node)),
        )
        .map((node) => clean(node.textContent).slice(0, 200))
        .filter((text) => text.length > 0)
        .slice(0, 3);

      return {
        url: window.location.href,
        title: clean(
          document.querySelector('h1')?.textContent || document.title || '',
        ),
        documentTitle: clean(document.title),
        breadcrumbs,
        headings,
        text: clean(document.body?.innerText || '').slice(0, 600),
        menuLinks,
        menuButtons,
        menuItems,
        pageLinks,
        buttons,
        forms,
        tables,
      };
    }, { selector: menuSelector, hoverParentSelector, firstSnapshot });
    /* v8 ignore stop */
    return {
      url: raw.url,
      title: raw.title,
      breadcrumbs: raw.breadcrumbs,
      headings: raw.headings,
      text: raw.text,
      menuLinks: raw.menuLinks,
      menuButtons: raw.menuButtons,
      menuItems: raw.menuItems,
      pageLinks: raw.pageLinks,
      buttons: raw.buttons,
      forms: raw.forms,
      tables: raw.tables,
    };
  }

  screenshot(name: string): Promise<EvidenceRef | undefined> {
    return this.session.screenshot(this.project, name);
  }

  networkFrom(index: number): CapturedRequest[] {
    return this.session.requests.slice(index).filter((request) =>
      ['document', 'xhr', 'fetch'].includes(request.resource_type),
    );
  }

  networkCount(): number {
    return this.session.requests.length;
  }

  guardViolations(): Promise<GuardViolation[]> {
    return this.session.guardViolations();
  }

  currentUrl(): string {
    return this.session.page.url();
  }
}