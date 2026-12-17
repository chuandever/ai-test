import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { AuditLog, readProjectAudit } from '../../src/core/audit.js';
import { PlaywrightExploreDriver } from '../../src/core/exploreDriver.js';
import { ExploreCollector, exploreProject } from '../../src/core/explore.js';
import { openSession } from '../../src/core/browser.js';
import { loadProject, saveProject } from '../../src/core/project.js';
import { KnowledgeStore } from '../../src/core/kb.js';
import { cleanup, createTestProject } from '../helpers.js';

let server: http.Server | undefined;
let port = 0;
let writeHits = 0;
let barHits = 0;
let vanishVisits = 0;
const dirs: string[] = [];

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      if (!address || typeof address === 'string') {
        probe.close();
        reject(new Error('无法分配端口'));
        return;
      }
      const selected = address.port;
      probe.close(() => resolve(selected));
    });
  });
}

beforeAll(async () => {
  port = await freePort();
  server = http.createServer((request, response) => {
    const url = new URL(request.url ?? '/', `http://127.0.0.1:${port}`);
    if (url.pathname === '/deleted') {
      writeHits += 1;
      response.writeHead(200);
      response.end('write');
      return;
    }
    if (url.pathname === '/hover') {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      response.end(`<!doctype html><html><head><style>
        .submenu { display: none; }
        .more:hover .submenu { display: block; }
      </style></head><body><h1>悬浮菜单</h1>
        <nav><div class="more">
          <button id="more">更多</button>
          <div class="submenu"><button onclick="location.href='/c'">子页面 C</button></div>
        </div></nav>
      </body></html>`);
      return;
    }
    if (url.pathname === '/slow') {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      response.end(`<!doctype html><html><body><h1>慢加载</h1>
        <nav id="slow-nav"></nav>
        <script>
          setTimeout(() => {
            document.getElementById('slow-nav').innerHTML =
              '<button onclick="location.href=\\'/a\\'">页面 A</button>';
          }, 800);
        </script>
      </body></html>`);
      return;
    }
    if (url.pathname === '/menu-hidden') {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      response.end(`<!doctype html><html><body><h1>菜单过滤</h1>
        <nav style="display:flex;gap:8px;align-items:center">
          <button onclick="location.href='/a'">页面 A</button>
          <button style="display:none" onclick="location.href='/b'">隐藏项</button>
          <button disabled onclick="location.href='/b'">禁用项</button>
          <span style="position:relative;display:inline-block">
            <button id="covered" onclick="location.href='/b'">被遮挡项</button>
            <span style="position:absolute;inset:0;background:#fff"></span>
          </span>
        </nav>
      </body></html>`);
      return;
    }
    if (url.pathname === '/long-text') {
      const filler = 'A'.repeat(1600);
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      response.end(`<!doctype html><html><body><h1>长文本</h1>
        <nav><button id="append">追加变化</button></nav>
        <main><p id="filler">${filler}</p></main>
        <script>
          document.getElementById('append').addEventListener('click', () => {
            document.getElementById('filler').textContent = '${filler}' + '尾部变化';
          });
        </script>
      </body></html>`);
      return;
    }
    if (url.pathname === '/menu-fail') {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      response.end(`<!doctype html><html><body><h1>菜单失败</h1>
        <nav>
          <button id="dead">死链</button>
          <button onclick="location.href='/a'">页面 A</button>
        </nav>
      </body></html>`);
      return;
    }
    if (url.pathname === '/state-edit') {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      response.end(`<!doctype html><html><body><h1>起始首页</h1><span id="mode">edit</span>
        <nav>
          <button id="enter" onclick="location.href='/state-run'">进入运行</button>
          <button id="stale" onclick="location.href='/stale'">旧入口</button>
        </nav>
      </body></html>`);
      return;
    }
    if (url.pathname === '/state-run') {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      response.end(`<!doctype html><html><head><style>
        .submenu { display: none; }
        .group:hover .submenu { display: block; }
      </style></head><body><h1>运行首页</h1><span id="mode">view</span>
        <nav><div class="group">
          <button id="group">工具组</button>
          <div class="submenu"><button id="target" onclick="location.href='/state-run/target'">目标模块</button></div>
        </div></nav>
      </body></html>`);
      return;
    }
    if (url.pathname === '/state-run/target') {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      response.end(`<!doctype html><html><body><h1>目标模块</h1>
        <nav><button onclick="location.href='/state-run'">返回</button></nav></body></html>`);
      return;
    }
    if (url.pathname === '/submenu-structural') {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      response.end(`<!doctype html><html><head><title>运行首页</title><style>
        .menu-parent .sub { display: none; }
        .menu-parent:hover .sub { display: block; }
      </style></head><body><h1>运行首页</h1>
        <ul class="mlayout__sider-menu">
          <li class="menu-parent" role="none">
            <div class="menu-parent-title">模块 A</div>
            <ul class="sub"><li><a href="/submenu-child">模块 B</a></li></ul>
          </li>
        </ul></body></html>`);
      return;
    }
    if (url.pathname === '/submenu-list') {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      response.end(`<!doctype html><html><head><title>运行首页</title><style>
        .sub { display: none; }
        li:hover .sub { display: block; }
      </style></head><body><h1>运行首页</h1>
        <ul class="sider">
          <li><span>模块 A</span>
            <ul class="sub"><li><a href="/submenu-child">模块 B</a></li></ul>
          </li>
        </ul></body></html>`);
      return;
    }
    if (url.pathname === '/submenu-popup') {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      response.end(`<!doctype html><html><head><title>运行首页</title></head><body>
        <h1>运行首页</h1>
        <nav><button id="health" aria-haspopup="true">模块 A</button></nav>
        <script>
          const trigger = document.getElementById('health');
          let popup;
          let hideTimer;
          const show = () => {
            clearTimeout(hideTimer);
            if (!popup) {
              popup = document.createElement('div');
              popup.id = 'health-popup';
              popup.style.cssText = 'position:absolute;top:120px;left:40px;z-index:10';
              popup.innerHTML = '<ul class="popup"><li id="pop-child">模块 B</li></ul>';
              popup.addEventListener('mouseenter', show);
              popup.addEventListener('mouseleave', hide);
              document.body.appendChild(popup);
              popup.querySelector('#pop-child').addEventListener('click', () => {
                location.href = '/submenu-child';
              });
            }
            popup.style.display = 'block';
          };
          const hide = () => { hideTimer = setTimeout(() => { if (popup) popup.style.display = 'none'; }, 300); };
          trigger.addEventListener('mouseenter', show);
          trigger.addEventListener('mouseleave', hide);
        </script></body></html>`);
      return;
    }
    if (url.pathname === '/bar-target') {
      barHits += 1;
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      response.end('<!doctype html><html><body><h1>工具条目标</h1></body></html>');
      return;
    }
    if (url.pathname === '/panel-bar') {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      response.end(`<!doctype html><html><head><title>面板页</title></head><body>
        <h1>面板页</h1>
        <nav><button id="panel-toggle">展开面板</button></nav>
        <main><div id="panel-slot"></div></main>
        <div id="action-bar" style="position:fixed;bottom:0;left:0;right:0;background:#eee">
          <button id="bar-more">查看更多</button>
        </div>
        <script>
          document.getElementById('panel-toggle').addEventListener('click', () => {
            const slot = document.getElementById('panel-slot');
            if (!slot.firstChild) {
              const p = document.createElement('p');
              p.textContent = '面板内容';
              slot.appendChild(p);
            }
          });
          document.getElementById('bar-more').addEventListener('click', () => {
            location.href = '/bar-target';
          });
        </script></body></html>`);
      return;
    }
    if (url.pathname === '/fixed-bar' || url.pathname === '/static-bar') {
      const position = url.pathname === '/fixed-bar' ? 'fixed' : 'static';
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      response.end(`<!doctype html><html><head><title>操作条</title></head><body>
        <h1>操作条</h1>
        <nav><a href="/help">帮助</a></nav>
        <div id="action-bar" style="position:${position};bottom:0;left:0;right:0;background:#eee">
          <button id="save-btn">保存</button>
          <a id="detail-link" href="/bar-target">查看详情</a>
        </div></body></html>`);
      return;
    }
    if (url.pathname === '/custom-hover') {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      response.end(`<!doctype html><html><head><title>运行首页</title><style>
        .custom-parent .custom-sub { display: none; }
        .custom-parent:hover .custom-sub { display: block; }
      </style></head><body><h1>运行首页</h1>
        <div class="custom-parent"><span class="custom-title">模块 A</span>
          <div class="custom-sub"><a href="/submenu-child">模块 B</a></div>
        </div></body></html>`);
      return;
    }
    if (url.pathname === '/hover-landing') {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      response.end(`<!doctype html><html><head><title>运行首页</title></head><body>
        <h1>运行首页</h1><span id="mode">view</span>
        <nav>
          <button id="hover-other" onclick="location.href='/hover-other'">其他页面</button>
          <ul class="sider">
            <li class="menu-parent" id="hover-parent" role="none">
              <div class="menu-parent-title">模块 A</div>
            </li>
          </ul>
        </nav>
        <script>
          const trigger = document.getElementById('hover-parent');
          let popup;
          let hideTimer;
          const show = () => {
            clearTimeout(hideTimer);
            if (!popup) {
              popup = document.createElement('div');
              popup.id = 'hover-popup';
              popup.style.cssText = 'position:absolute;top:140px;left:40px;z-index:10';
              popup.innerHTML = '<ul><li role="menuitem" id="hover-child">模块 B</li></ul>';
              popup.querySelector('#hover-child').addEventListener('click', () => {
                location.href = '/hover-child';
              });
              popup.addEventListener('mouseenter', show);
              popup.addEventListener('mouseleave', hide);
              document.body.appendChild(popup);
            }
            popup.style.display = 'block';
          };
          const hide = () => {
            hideTimer = setTimeout(() => {
              if (popup) popup.style.display = 'none';
            }, 300);
          };
          trigger.addEventListener('mouseenter', show);
          trigger.addEventListener('mouseleave', hide);
          trigger.addEventListener('click', () => {
            location.href = '/hover-parent-page';
          });
        </script></body></html>`);
      return;
    }
    if (url.pathname === '/hover-parent-page') {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      response.end('<!doctype html><html><body><h1>父项页</h1></body></html>');
      return;
    }
    if (url.pathname === '/hover-vanish') {
      vanishVisits += 1;
      const parent =
        vanishVisits === 1
          ? `<ul class="sider"><li class="menu-parent" id="hover-parent" role="none">
               <div class="menu-parent-title">模块 A</div>
             </li></ul>`
          : '';
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      response.end(`<!doctype html><html><head><title>运行首页</title></head><body>
        <h1>运行首页</h1>
        <nav>
          <button id="hover-vanish-other" onclick="location.href='/hover-other'">其他页面</button>
          ${parent}
        </nav>
        <script>
          const trigger = document.getElementById('hover-parent');
          let popup;
          let hideTimer;
          const show = () => {
            clearTimeout(hideTimer);
            if (!popup) {
              popup = document.createElement('div');
              popup.style.cssText = 'position:absolute;top:140px;left:40px;z-index:10';
              popup.innerHTML = '<ul><li role="menuitem" id="hover-vanish-child">模块 B</li></ul>';
              popup.querySelector('#hover-vanish-child').addEventListener('click', () => {
                location.href = '/hover-child';
              });
              popup.addEventListener('mouseenter', show);
              popup.addEventListener('mouseleave', hide);
              document.body.appendChild(popup);
            }
            popup.style.display = 'block';
          };
          const hide = () => {
            hideTimer = setTimeout(() => {
              if (popup) popup.style.display = 'none';
            }, 300);
          };
          if (trigger) {
            trigger.addEventListener('mouseenter', show);
            trigger.addEventListener('mouseleave', hide);
          }
        </script></body></html>`);
      return;
    }
    if (url.pathname === '/hover-other') {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      response.end('<!doctype html><html><body><h1>其他页面</h1><a href="/hover-landing">返回</a></body></html>');
      return;
    }
    if (url.pathname === '/hover-child') {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      response.end('<!doctype html><html><body><h1>模块 A</h1><p>模块 B</p></body></html>');
      return;
    }
    if (url.pathname === '/submenu-child') {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      response.end('<!doctype html><html><body><h1>模块 A</h1><p>模块 B</p></body></html>');
      return;
    }
    if (url.pathname === '/module-parent') {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      response.end(`<!doctype html><html><head><title>运行首页</title></head><body>
        <h1>运行首页</h1>
        <nav><a href="/module-home">模块入口</a></nav></body></html>`);
      return;
    }
    if (url.pathname === '/module-home') {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      response.end(`<!doctype html><html><head><title>业务外壳</title><style>
        .menu-parent .sub { display: none; }
        .menu-parent:hover .sub { display: block; }
      </style></head><body><h1>业务外壳</h1>
        <ul class="mlayout__sider-menu">
          <li class="menu-parent">
            <div class="menu-parent-title">模块 A</div>
            <ul class="sub">
              <li><a href="/module-child-1">页面 1</a></li>
              <li><a href="/module-child-2">页面 2</a></li>
              <li><a href="/module-child-3">页面 3</a></li>
            </ul>
          </li>
          <li><a href="/module-crumb-only">报表入口</a></li>
        </ul></body></html>`);
      return;
    }
    if (url.pathname.startsWith('/module-child-') || url.pathname === '/module-crumb-only') {
      // 页面标题是外壳名、没有 h1，二级项文案不含父项名；模块身份只在面包屑/到达路径上。
      const crumb = url.pathname === '/module-crumb-only' ? '报表' : `页面 ${url.pathname.slice(-1)}`;
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      response.end(`<!doctype html><html><head><title>业务外壳</title></head><body>
        <div class="ant-breadcrumb">首页<span class="ant-breadcrumb-separator">/</span>模块 A<span class="ant-breadcrumb-separator">/</span>${crumb}</div>
        <main><p>业务内容</p></main></body></html>`);
      return;
    }
    if (url.pathname === '/module') {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      response.end(`<!doctype html><html><head><title>模块 A</title></head><body>
        <h1>模块 A</h1><nav><a href="/module-report">运行报告</a></nav></body></html>`);
      return;
    }
    if (url.pathname === '/module-report') {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      response.end('<!doctype html><html><body><h1>运行报告</h1></body></html>');
      return;
    }
    if (url.pathname === '/stale') {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      response.end('<!doctype html><html><body><h1>旧入口</h1></body></html>');
      return;
    }
    if (url.pathname === '/c') {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      response.end(`<!doctype html><html><body><h1>C</h1>
        <nav><button onclick="location.href='/a'">页面 A</button></nav>
      </body></html>`);
      return;
    }
    const page =
      url.pathname === '/a'
        ? '<h1>A</h1>'
        : url.pathname === '/b'
          ? '<h1>B</h1>'
          : url.pathname === '/help'
            ? '<h1>帮助</h1>'
            : `<h1>首页</h1>
               <nav>
                 <button id="menu-a" onclick="location.href='/a'">页面 A</button>
                 <button id="menu-b" onclick="location.href='/b'">页面 B</button>
                 <button id="danger" onclick="location.href='/deleted'">Delete</button>
                 <a href="/help">帮助</a>
               </nav>`;
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    response.end(`<!doctype html><html><body>${page}</body></html>`);
  });
  await new Promise<void>((resolve) => {
    server?.listen(port, '127.0.0.1', () => resolve());
  });

});

afterAll(async () => {
  await new Promise<void>((resolve) => {
    server?.close(() => resolve());
  });
  while (dirs.length > 0) {
    cleanup(dirs.pop() as string);
  }
});

describe('button menu navigation', () => {
  it('只有按钮的菜单可探索，写按钮被跳过', async () => {
    writeHits = 0;
    const project = createTestProject({ baseUrl: `http://127.0.0.1:${port}` });
    dirs.push(path.dirname(path.dirname(project.dir)));
    const audit = new AuditLog(project, 'button-menu');
    const session = await openSession(project, {
      runId: 'button-menu',
      audit,
      timeoutMs: 15_000,
    });
    try {
      const driver = new PlaywrightExploreDriver(session, project);
      const collector = new ExploreCollector(
        driver,
        new KnowledgeStore(project),
        audit,
        {
          baseUrl: `http://127.0.0.1:${port}`,
          allowedHosts: ['127.0.0.1'],
          policy: project.data.policy,
          menuSelector: project.data.explore.menu_selector,
          readiness: { mode: 'auto', timeout_ms: 0, settle_ms: 0 },
          maxPages: 10,
          depth: 1,
          budgetMs: 30_000,
          screenshots: false,
          allowContentButtons: false,
          modules: [],
          environmentId: 'local',
          now: () => Date.now(),
        },
      );
      const collection = await collector.run();
      expect(collection.pages.map((page) => page.url).sort()).toEqual(
        [
          `http://127.0.0.1:${port}/`,
          `http://127.0.0.1:${port}/a`,
          `http://127.0.0.1:${port}/b`,
          `http://127.0.0.1:${port}/help`,
        ].sort(),
      );
      expect(collection.gaps.some((gap) => gap.title.includes('写操作入口'))).toBe(true);
      expect(writeHits).toBe(0);
      expect(collection.steps.every((step) => step.status === 'passed')).toBe(true);
      const auditEvents = readProjectAudit(project);
      expect(auditEvents.some((event) => event.decision === 'deny')).toBe(false);
    } finally {
      await session.close();
    }
  }, 120_000);

  it('按就绪选择器等待异步渲染的菜单出现后再点击', async () => {
    writeHits = 0;
    const project = createTestProject({
      baseUrl: `http://127.0.0.1:${port}/slow`,
      mutate: (data) => {
        data.explore.readiness = { mode: 'selector', selector: 'nav button', timeout_ms: 10_000, settle_ms: 50 };
      },
    });
    dirs.push(path.dirname(path.dirname(project.dir)));
    saveProject(project);
    const outcome = await exploreProject(loadProject(project.dir), {
      modules: [],
      screenshots: false,
    });
    expect(outcome.result.status).toBe('passed');
    expect(outcome.result.explore?.pages.map((page) => page.url)).toContain(
      `http://127.0.0.1:${port}/a`,
    );
    expect(writeHits).toBe(0);
  }, 120_000);

  it('探索通过 hover 展开子菜单并进入下一层', async () => {
    writeHits = 0;
    const project = createTestProject({
      baseUrl: `http://127.0.0.1:${port}/hover`,
      mutate: (data) => {
        data.explore.depth = 2;
      },
    });
    dirs.push(path.dirname(path.dirname(project.dir)));
    saveProject(project);
    const outcome = await exploreProject(loadProject(project.dir), {
      modules: [],
      screenshots: false,
    });
    expect(outcome.result.status).toBe('passed');
    expect(outcome.result.explore?.pages.map((page) => page.url).sort()).toEqual(
      [`http://127.0.0.1:${port}/hover`, `http://127.0.0.1:${port}/c`, `http://127.0.0.1:${port}/a`].sort(),
    );
    expect(
      outcome.result.steps.some(
        (step) => step.action === 'explore_menu' && step.readback?.submenu === true,
      ),
    ).toBe(true);
    expect(writeHits).toBe(0);
  }, 120_000);

  it('跨状态切换后重新悬停折叠菜单并进入指定模块，旧候选不再点击', async () => {
    writeHits = 0;
    const project = createTestProject({
      baseUrl: `http://127.0.0.1:${port}/state-edit`,
      mutate: (data) => {
        data.explore.depth = 2;
        data.explore.state_rule = {
          selector: '#mode',
          map: { edit: 'edit', view: 'view' },
        };
      },
    });
    dirs.push(path.dirname(path.dirname(project.dir)));
    saveProject(project);
    const outcome = await exploreProject(loadProject(project.dir), {
      modules: ['目标模块'],
      screenshots: false,
    });
    expect(outcome.result.status).toBe('passed');
    const urls = outcome.result.explore?.pages.map((page) => page.url) ?? [];
    expect(urls).toContain(`http://127.0.0.1:${port}/state-run/target`);
    expect(urls).not.toContain(`http://127.0.0.1:${port}/stale`);
    expect(
      outcome.result.steps.some(
        (step) => step.action === 'explore_state_switch' && step.readback?.to === 'view',
      ),
    ).toBe(true);
    expect(
      outcome.result.steps.some(
        (step) => step.action === 'explore_menu' && Number(step.readback?.discovered) >= 1,
      ),
    ).toBe(true);
    expect(writeHits).toBe(0);
  }, 120_000);

  it('指定模块不可达时探索状态为 blocked 且 module_pages=0', async () => {
    writeHits = 0;
    const project = createTestProject({ baseUrl: `http://127.0.0.1:${port}/hover` });
    dirs.push(path.dirname(path.dirname(project.dir)));
    saveProject(project);
    const outcome = await exploreProject(loadProject(project.dir), {
      modules: ['不存在的模块'],
      screenshots: false,
    });
    expect(outcome.result.status).toBe('blocked');
    expect(outcome.result.summary.module_pages).toBe(0);
    expect(outcome.result.explore?.pages.length).toBeGreaterThan(0);
    expect(
      outcome.result.blockers.some((blocker) => blocker.code === 'module_unreachable'),
    ).toBe(true);
    expect(
      outcome.result.steps.some(
        (step) => step.status === 'blocked' && step.error?.code === 'MODULE_UNREACHABLE',
      ),
    ).toBe(true);
    expect(writeHits).toBe(0);
  }, 120_000);

  it('起始页即模块页时计入 module_pages 且探索通过', async () => {
    writeHits = 0;
    const project = createTestProject({ baseUrl: `http://127.0.0.1:${port}/module` });
    dirs.push(path.dirname(path.dirname(project.dir)));
    saveProject(project);
    const outcome = await exploreProject(loadProject(project.dir), {
      modules: ['模块 A'],
      screenshots: false,
    });
    expect(outcome.result.status).toBe('passed');
    expect(outcome.result.summary.module_pages).toBeGreaterThanOrEqual(1);
    expect(
      outcome.result.blockers.some((blocker) => blocker.code === 'module_unreachable'),
    ).toBe(false);
    expect(
      outcome.result.steps.some((step) => step.error?.code === 'MODULE_UNREACHABLE'),
    ).toBe(false);
    expect(writeHits).toBe(0);
  }, 120_000);

  it('role=none 的子菜单父项按结构识别并在悬停后进入二级模块', async () => {
    writeHits = 0;
    const project = createTestProject({ baseUrl: `http://127.0.0.1:${port}/submenu-structural` });
    dirs.push(path.dirname(path.dirname(project.dir)));
    saveProject(project);
    const outcome = await exploreProject(loadProject(project.dir), {
      modules: ['模块 A'],
      screenshots: false,
    });
    expect(outcome.result.status).toBe('passed');
    expect(outcome.result.summary.module_pages).toBeGreaterThanOrEqual(1);
    expect(outcome.result.explore?.pages.map((page) => page.url)).toContain(
      `http://127.0.0.1:${port}/submenu-child`,
    );
    expect(
      outcome.result.steps.some(
        (step) => step.action === 'explore_menu' && Number(step.readback?.discovered) >= 1,
      ),
    ).toBe(true);
    expect(writeHits).toBe(0);
  }, 120_000);

  it('无框架类名的嵌套列表父项按结构识别并悬停发现子项', async () => {
    writeHits = 0;
    const project = createTestProject({ baseUrl: `http://127.0.0.1:${port}/submenu-list` });
    dirs.push(path.dirname(path.dirname(project.dir)));
    saveProject(project);
    const outcome = await exploreProject(loadProject(project.dir), {
      modules: ['模块 A'],
      screenshots: false,
    });
    expect(outcome.result.status).toBe('passed');
    expect(outcome.result.explore?.pages.map((page) => page.url)).toContain(
      `http://127.0.0.1:${port}/submenu-child`,
    );
    expect(
      outcome.result.steps.some(
        (step) => step.action === 'explore_menu' && Number(step.readback?.discovered) >= 1,
      ),
    ).toBe(true);
    expect(writeHits).toBe(0);
  }, 120_000);

  it('悬停子项在离开页面再返回后仍可点击，不被队列重建丢弃', async () => {
    writeHits = 0;
    const project = createTestProject({
      baseUrl: `http://127.0.0.1:${port}/hover-landing`,
      mutate: (data) => {
        data.explore.depth = 2;
        data.explore.hover_parent_selector = 'li.menu-parent';
      },
    });
    dirs.push(path.dirname(path.dirname(project.dir)));
    saveProject(project);
    const outcome = await exploreProject(loadProject(project.dir), {
      modules: ['模块 A'],
      screenshots: false,
    });
    expect(outcome.result.status).toBe('passed');
    expect(outcome.result.summary.module_pages).toBeGreaterThanOrEqual(1);
    expect(outcome.result.explore?.pages.map((page) => page.url)).toContain(
      `http://127.0.0.1:${port}/hover-child`,
    );
    expect(
      outcome.result.steps.some(
        (step) => step.action === 'explore_menu' && Number(step.readback?.discovered) >= 1,
      ),
    ).toBe(true);
    expect(
      outcome.result.explore?.gaps.some((gap) => gap.id.startsWith('stale-')),
    ).toBe(false);
    expect(writeHits).toBe(0);
  }, 120_000);

  it('父项→二级项页面按到达路径父项文案与面包屑计入模块页', async () => {
    writeHits = 0;
    const project = createTestProject({
      baseUrl: `http://127.0.0.1:${port}/module-parent`,
      mutate: (data) => {
        data.explore.depth = 2;
        data.explore.hover_parent_selector = 'li.menu-parent';
      },
    });
    dirs.push(path.dirname(path.dirname(project.dir)));
    saveProject(project);
    const outcome = await exploreProject(loadProject(project.dir), {
      modules: ['模块 A'],
      screenshots: false,
    });
    const urls = outcome.result.explore?.pages.map((page) => page.url) ?? [];
    expect(outcome.result.status).toBe('passed');
    // 三个二级项经父项悬停到达；报表入口是无 via 的普通链接，只能靠面包屑归属。
    expect(outcome.result.summary.module_pages).toBeGreaterThanOrEqual(3);
    for (const suffix of ['1', '2', '3']) {
      expect(urls).toContain(`http://127.0.0.1:${port}/module-child-${suffix}`);
    }
    expect(urls).toContain(`http://127.0.0.1:${port}/module-crumb-only`);
    const secondLevel = outcome.result.explore?.pages.filter(
      (page) => page.url === `http://127.0.0.1:${port}/module-child-1`,
    );
    expect(secondLevel?.[0]?.depth).toBe(2);
    expect(
      outcome.result.blockers.some((blocker) => blocker.code === 'module_unreachable'),
    ).toBe(false);
    expect(writeHits).toBe(0);
  }, 120_000);

  it('父项菜单可达但指定模块不存在时仍 blocked 且 module_pages=0', async () => {
    writeHits = 0;
    const project = createTestProject({
      baseUrl: `http://127.0.0.1:${port}/module-parent`,
      mutate: (data) => {
        data.explore.depth = 2;
        data.explore.hover_parent_selector = 'li.menu-parent';
      },
    });
    dirs.push(path.dirname(path.dirname(project.dir)));
    saveProject(project);
    const outcome = await exploreProject(loadProject(project.dir), {
      modules: ['不存在的模块'],
      screenshots: false,
    });
    expect(outcome.result.status).toBe('blocked');
    expect(outcome.result.summary.module_pages).toBe(0);
    expect(
      outcome.result.blockers.some((blocker) => blocker.code === 'module_unreachable'),
    ).toBe(true);
    expect(writeHits).toBe(0);
  }, 120_000);

  it('父项在返回页面后消失时丢弃其悬停子项，不误点', async () => {
    writeHits = 0;
    vanishVisits = 0;
    const project = createTestProject({
      baseUrl: `http://127.0.0.1:${port}/hover-vanish`,
      mutate: (data) => {
        data.explore.depth = 2;
        data.explore.hover_parent_selector = 'li.menu-parent';
      },
    });
    dirs.push(path.dirname(path.dirname(project.dir)));
    saveProject(project);
    const outcome = await exploreProject(loadProject(project.dir), {
      modules: ['模块 A'],
      screenshots: false,
    });
    expect(outcome.result.explore?.pages.map((page) => page.url)).not.toContain(
      `http://127.0.0.1:${port}/hover-child`,
    );
    expect(outcome.result.status).toBe('blocked');
    expect(
      outcome.result.explore?.gaps.some((gap) => gap.title === '页面导航后丢弃失效候选'),
    ).toBe(true);
    expect(writeHits).toBe(0);
  }, 120_000);

  it('aria-haspopup 父项悬停后采集 portal popup 内的独立子菜单项', async () => {
    writeHits = 0;
    const project = createTestProject({ baseUrl: `http://127.0.0.1:${port}/submenu-popup` });
    dirs.push(path.dirname(path.dirname(project.dir)));
    saveProject(project);
    const outcome = await exploreProject(loadProject(project.dir), {
      modules: ['模块 A'],
      screenshots: false,
    });
    
    
    expect(outcome.result.status).toBe('passed');
    expect(outcome.result.explore?.pages.map((page) => page.url)).toContain(
      `http://127.0.0.1:${port}/submenu-child`,
    );
    expect(
      outcome.result.steps.some(
        (step) => step.action === 'explore_menu' && Number(step.readback?.discovered) >= 1,
      ),
    ).toBe(true);
    expect(writeHits).toBe(0);
  }, 120_000);

  it('页内状态切换不把固定操作条按钮带入普通点击队列', async () => {
    writeHits = 0;
    barHits = 0;
    const project = createTestProject({ baseUrl: `http://127.0.0.1:${port}/panel-bar` });
    dirs.push(path.dirname(path.dirname(project.dir)));
    saveProject(project);
    const outcome = await exploreProject(loadProject(project.dir), {
      modules: [],
      screenshots: false,
      depth: 2,
    });
    expect(outcome.result.explore?.pages.map((page) => page.url)).not.toContain(
      `http://127.0.0.1:${port}/bar-target`,
    );
    expect(barHits).toBe(0);
    expect(outcome.result.steps.some((step) => step.action === 'explore_menu')).toBe(true);
    expect(writeHits).toBe(0);
  }, 120_000);

  it('固定与静态操作条的链接、按钮证据一致且写入口被记录', async () => {
    for (const route of ['fixed-bar', 'static-bar'] as const) {
      barHits = 0;
      const project = createTestProject({ baseUrl: `http://127.0.0.1:${port}/${route}` });
      dirs.push(path.dirname(path.dirname(project.dir)));
      saveProject(project);
      const audit = new AuditLog(project, `bar-${route}`);
      const session = await openSession(project, {
        runId: `bar-${route}`,
        audit,
        timeoutMs: 15_000,
      });
      try {
        await session.page.goto(`http://127.0.0.1:${port}/${route}`);
        const driver = new PlaywrightExploreDriver(session, project);
        const snapshot = await driver.snapshot(project.data.explore.menu_selector);
        expect(snapshot.pageLinks.some((link) => link.href.includes('/bar-target'))).toBe(true);
        expect(snapshot.buttons.some((button) => button.text === '保存')).toBe(true);
      } finally {
        await session.close();
      }
      const outcome = await exploreProject(loadProject(project.dir), {
        modules: [],
        screenshots: false,
      });
      expect(outcome.result.explore?.skipped_write_buttons).toContain('保存');
      expect(outcome.result.explore?.pages.length).toBeGreaterThan(0);
      expect(barHits).toBe(0);
    }
  }, 180_000);

  it('项目级 hover_parent_selector 可声明不在通用规则内的子菜单父项', async () => {
    writeHits = 0;
    const project = createTestProject({
      baseUrl: `http://127.0.0.1:${port}/custom-hover`,
      mutate: (data) => {
        data.explore.hover_parent_selector = '.custom-parent';
      },
    });
    dirs.push(path.dirname(path.dirname(project.dir)));
    saveProject(project);
    const outcome = await exploreProject(loadProject(project.dir), {
      modules: ['模块 A'],
      screenshots: false,
    });
    expect(outcome.result.status).toBe('passed');
    expect(outcome.result.explore?.pages.map((page) => page.url)).toContain(
      `http://127.0.0.1:${port}/submenu-child`,
    );
    expect(
      outcome.result.steps.some(
        (step) => step.action === 'explore_menu' && Number(step.readback?.discovered) >= 1,
      ),
    ).toBe(true);
    expect(writeHits).toBe(0);
  }, 120_000);

  it('不可见、禁用与被遮挡的菜单项不参与点击', async () => {
    writeHits = 0;
    const project = createTestProject({ baseUrl: `http://127.0.0.1:${port}/menu-hidden` });
    dirs.push(path.dirname(path.dirname(project.dir)));
    const outcome = await exploreProject(loadProject(project.dir), {
      modules: [],
      screenshots: false,
    });
    expect(outcome.result.status).toBe('passed');
    expect(outcome.result.explore?.pages.map((page) => page.url).sort()).toEqual(
      [`http://127.0.0.1:${port}/menu-hidden`, `http://127.0.0.1:${port}/a`].sort(),
    );
    expect(outcome.result.explore?.gaps.some((gap) => gap.title.includes('禁用项'))).toBe(false);
    expect(outcome.result.explore?.gaps.some((gap) => gap.title.includes('被遮挡项'))).toBe(false);
    expect(writeHits).toBe(0);
  }, 120_000);

  it('文本变化发生在 1000 字之后仍判定为内容变化', async () => {
    writeHits = 0;
    const project = createTestProject({ baseUrl: `http://127.0.0.1:${port}/long-text` });
    dirs.push(path.dirname(path.dirname(project.dir)));
    const outcome = await exploreProject(loadProject(project.dir), {
      modules: [],
      screenshots: false,
    });
    expect(
      outcome.result.steps.some(
        (step) => step.action === 'explore_menu' && step.readback?.changed === 'content',
      ),
    ).toBe(true);
    expect(outcome.result.explore?.gaps.some((gap) => gap.title.includes('（无变化）'))).toBe(false);
    expect(writeHits).toBe(0);
  }, 120_000);

  it('菜单失败按原因分类写入缺口标题', async () => {
    writeHits = 0;
    const project = createTestProject({ baseUrl: `http://127.0.0.1:${port}/menu-fail` });
    dirs.push(path.dirname(path.dirname(project.dir)));
    const outcome = await exploreProject(loadProject(project.dir), {
      modules: [],
      screenshots: false,
    });
    expect(outcome.result.explore?.gaps.some((gap) => gap.title.includes('（无变化）'))).toBe(true);
    expect(writeHits).toBe(0);
  }, 120_000);

  it('导航配方可 hover 子菜单并进入目标页', async () => {
    writeHits = 0;
    const project = createTestProject({ baseUrl: `http://127.0.0.1:${port}/hover` });
    dirs.push(path.dirname(path.dirname(project.dir)));
    saveProject(project);
    const recipe = path.join(project.dir, 'recipes', 'navigation.yaml');
    fs.writeFileSync(
      recipe,
      [
        'version: 1',
        'steps:',
        '  - action: hover',
        '    text: 更多',
        '  - action: click',
        '    text: 子页面 C',
        '    expect_url_contains: /c',
      ].join('\n'),
    );
    const outcome = await exploreProject(loadProject(project.dir), {
      modules: [],
      screenshots: false,
    });
    expect(outcome.result.status).toBe('passed');
    expect(outcome.result.steps.some((step) => step.action === 'navigation_recipe' && step.status === 'passed')).toBe(true);
    expect(outcome.result.explore?.pages.map((page) => page.url).sort()).toEqual(
      [`http://127.0.0.1:${port}/a`, `http://127.0.0.1:${port}/c`].sort(),
    );
    expect(writeHits).toBe(0);
  }, 120_000);

});