import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { AuditLog } from '../../src/core/audit.js';
import { openSession } from '../../src/core/browser.js';
import { PlaywrightCaseDriver } from '../../src/core/caseDriver.js';
import { parseCaseDefinition, runCase } from '../../src/core/caseRunner.js';
import { ensureDir, sha256File } from '../../src/core/fsx.js';
import { createZip } from '../../src/core/zip.js';
import type { CaseDefinition } from '../../src/types.js';
import { cleanup, createTestProject } from '../helpers.js';

let server: http.Server | undefined;
let port = 0;
let foreignServer: http.Server | undefined;
let foreignPort = 0;
let foreignHits = 0;
let deletePosts = 0;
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

function definition(stepList: Array<Record<string, unknown>>): CaseDefinition {
  const parsed = parseCaseDefinition({
    id: 'r3-interactions',
    title: 'R3 交互',
    read_only: true,
    steps: stepList,
  });
  if (!parsed.definition) {
    throw new Error(parsed.errors.join('; '));
  }
  return parsed.definition;
}

function pngSize(file: string): { width: number; height: number } {
  const buffer = fs.readFileSync(file);
  return {
    width: buffer.readUInt32BE(16),
    height: buffer.readUInt32BE(20),
  };
}

function docxBuffer(text: string): Buffer {
  const xml =
    '<w:document><w:body><w:p><w:r><w:t>' +
    text +
    '</w:t></w:r></w:p></w:body></w:document>';
  return createZip([{ name: 'word/document.xml', data: Buffer.from(xml, 'utf8') }]);
}

beforeAll(async () => {
  port = await freePort();
  server = http.createServer((request, response) => {
    const url = new URL(request.url ?? '/', `http://127.0.0.1:${port}`);
    if (url.pathname === '/hub/negotiate' && request.method === 'POST') {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end('{"connectionId":"abc"}');
      return;
    }
    if (url.pathname === '/missing') {
      response.writeHead(404, { 'Content-Type': 'text/plain' });
      response.end('not found');
      return;
    }
    if (url.pathname === '/export-json') {
      response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      response.end('{"total":3}');
      return;
    }
    if (url.pathname === '/export' || url.pathname === '/export-no-type') {
      response.writeHead(200, {
        'Content-Type':
          url.pathname === '/export' ? 'text/csv; charset=utf-8' : 'application/octet-stream',
      });
      response.end('name,value\n甲,1\n');
      return;
    }
    if (url.pathname === '/export.csv') {
      response.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8' });
      response.end('name,value\n甲,1\n乙,2\n');
      return;
    }
    if (url.pathname === '/api/delete' && request.method === 'POST') {
      deletePosts += 1;
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end('{"ok":true}');
      return;
    }
    if (url.pathname === '/redir') {
      response.writeHead(302, { Location: `http://127.0.0.2:${foreignPort}/foreign.csv` });
      response.end();
      return;
    }
    if (url.pathname === '/loop') {
      response.writeHead(302, { Location: '/loop' });
      response.end();
      return;
    }
    if (url.pathname === '/disguised.csv') {
      response.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Disposition': 'attachment; filename="report.csv"',
      });
      response.end('<!doctype html><html><body>登录页</body></html>');
      return;
    }
    if (url.pathname === '/big.csv') {
      response.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8' });
      response.end(`name,value\n${'x,'.repeat(4096)}\n`);
      return;
    }
    if (url.pathname === '/api/report.docx') {
      response.writeHead(200, {
        'Content-Type':
          'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      });
      response.end(docxBuffer('示例报告'));
      return;
    }
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    response.end(`<!doctype html><html><body style="margin:0">
      <div style="height:2600px">
        <h1>R3 交互页</h1>
        <button id="hover-btn" type="button">保存</button>
        <div id="hover-tip" style="display:none">不可保存</div>
        <input id="q" value="" />
        <p id="pressed"></p>

        <div id="vendor">
          <button id="vendor-trigger" type="button" aria-controls="vendor-options">选择厂家</button>
          <span id="vendor-label">未选择</span>
          <div id="vendor-options" role="listbox" hidden>
            <div role="option" data-value="a">厂家A</div>
            <div role="option" data-value="b">厂家B</div>
          </div>
        </div>
        <div id="model">
          <button id="model-trigger" type="button" aria-controls="model-options" disabled>选择型号</button>
          <span id="model-label">未选择</span>
          <div id="model-options" role="listbox" hidden>
            <div role="option" data-value="m1">型号1</div>
            <div role="option" data-value="m2">型号2</div>
            <div role="option" data-value="m3">型号3</div>
            <div role="option" data-value="mx" aria-disabled="true">型号禁用</div>
          </div>
        </div>

        <div id="multi">
          <button id="multi-trigger" type="button" aria-controls="multi-options">多选区域</button>
          <span id="multi-count">0</span>
          <div id="multi-options" role="listbox" hidden>
            <div role="option" data-value="x"><input type="checkbox" />甲</div>
            <div role="option" data-value="y"><input type="checkbox" />乙</div>
            <div role="option" data-value="z"><input type="checkbox" />丙</div>
          </div>
        </div>

        <button id="open-modal" type="button">打开弹窗</button>
        <div id="modal" style="display:none;position:fixed;top:20px;left:20px;width:320px;height:160px;background:#fff;border:1px solid #333">
          <h2>固定定位弹窗</h2>
          <p>完整内容应在元素截图内</p>
        </div>

        <button id="negotiate" type="button">建立连接</button>
        <p id="negotiate-status">未连接</p>

        <a id="download" href="/export.csv" download="report.csv">下载报表</a>
        <a id="download-html" href="/disguised.csv" download="report.csv">下载伪装报表</a>
        <a id="download-big" href="/big.csv" download="big.csv">下载大文件</a>
        <button id="write-post" type="button">发送请求</button>
        <table id="report-table"><thead><tr><th>name</th><th>value</th></tr></thead>
          <tbody><tr><td>甲</td><td>1</td></tr><tr><td>乙</td><td>2</td></tr></tbody></table>

        <button id="need-auth" type="button">需要二次认证</button>
        <div id="auth" style="display:none">
          <input id="auth-user" />
          <input id="auth-pass" type="password" />
          <button id="auth-submit" type="button">确认</button>
        </div>
        <p id="auth-ok" style="display:none">认证通过</p>
        <p id="auth-denied" style="display:none">认证被拒绝</p>
      </div>
      <script>
        const hoverBtn = document.getElementById('hover-btn');
        const hoverTip = document.getElementById('hover-tip');
        hoverBtn.addEventListener('mouseenter', () => { hoverTip.style.display = 'block'; });
        hoverBtn.addEventListener('mouseleave', () => { hoverTip.style.display = 'none'; });
        document.getElementById('q').addEventListener('keydown', (event) => {
          if (event.key === 'Enter') {
            document.getElementById('pressed').textContent = '已提交:' + event.target.value;
          }
        });
        const bind = (triggerId, listId, onPick) => {
          const trigger = document.getElementById(triggerId);
          const list = document.getElementById(listId);
          trigger.addEventListener('click', () => { list.hidden = !list.hidden; });
          list.querySelectorAll('[role="option"]').forEach((option) => {
            option.addEventListener('click', (event) => {
              if (event.target.tagName === 'INPUT') return;
              list.hidden = true;
              onPick(option);
            });
          });
          return { trigger, list };
        };
        bind('vendor-trigger', 'vendor-options', (option) => {
          document.getElementById('vendor-label').textContent = option.textContent;
          document.getElementById('model-trigger').disabled = false;
        });
        bind('model-trigger', 'model-options', (option) => {
          document.getElementById('model-label').textContent = option.textContent;
        });
        const multi = bind('multi-trigger', 'multi-options', () => undefined);
        multi.list.querySelectorAll('input[type="checkbox"]').forEach((box) => {
          box.addEventListener('change', () => {
            const checked = multi.list.querySelectorAll('input[type="checkbox"]:checked').length;
            document.getElementById('multi-count').textContent = String(checked);
          });
        });
        document.getElementById('open-modal').addEventListener('click', () => {
          document.getElementById('modal').style.display = 'block';
        });
        document.getElementById('negotiate').addEventListener('click', () => {
          fetch('/hub/negotiate', { method: 'POST', body: '{}' })
            .then(() => { document.getElementById('negotiate-status').textContent = '已连接'; })
            .catch(() => { document.getElementById('negotiate-status').textContent = '连接失败'; });
        });
        document.getElementById('write-post').addEventListener('click', () => {
          fetch('/api/delete', { method: 'POST', body: '{}' }).catch(() => undefined);
        });
        document.getElementById('need-auth').addEventListener('click', () => {
          document.getElementById('auth').style.display = 'block';
        });
        document.getElementById('auth-submit').addEventListener('click', () => {
          const user = document.getElementById('auth-user').value;
          const pass = document.getElementById('auth-pass').value;
          document.getElementById('auth').style.display = 'none';
          if (user === 'tester' && pass === 'pass-secret') {
            document.getElementById('auth-ok').style.display = 'block';
          } else {
            document.getElementById('auth-denied').style.display = 'block';
          }
        });
      </script>
    </body></html>`);
  });
  foreignServer = http.createServer((_request, response) => {
    foreignHits += 1;
    response.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8' });
    response.end('evil,content\n1,2\n');
  });
  await new Promise<void>((resolve) => {
    foreignServer?.listen(0, '127.0.0.2', () => {
      const address = foreignServer?.address();
      if (address && typeof address === 'object') {
        foreignPort = address.port;
      }
      resolve();
    });
  });
  await new Promise<void>((resolve) => {
    server?.listen(port, '127.0.0.1', () => resolve());
  });
});

afterAll(async () => {
  await new Promise<void>((resolve) => {
    server?.close(() => resolve());
  });
  await new Promise<void>((resolve) => {
    foreignServer?.close(() => resolve());
  });
  while (dirs.length > 0) {
    cleanup(dirs.pop() as string);
  }
});

async function runSteps(
  stepList: Array<Record<string, unknown>>,
  env: NodeJS.ProcessEnv = {},
  prepare?: (project: ReturnType<typeof createTestProject>) => void,
) {
  const project = createTestProject({ baseUrl: `http://127.0.0.1:${port}` });
  prepare?.(project);
  dirs.push(path.dirname(path.dirname(project.dir)));
  const runId = `r3-${Math.random().toString(16).slice(2)}`;
  const audit = new AuditLog(project, runId);
  const evidenceDir = path.join(project.dir, 'runs', runId, 'evidence');
  ensureDir(evidenceDir);
  const session = await openSession(project, {
    runId,
    audit,
    timeoutMs: 15_000,
    evidenceDir,
  });
  try {
    const driver = new PlaywrightCaseDriver(
      session,
      project,
      `http://127.0.0.1:${port}`,
      audit,
      env,
    );
    const result = await runCase({
      project,
      definition: definition(stepList),
      caseFile: 'r3.yaml',
      driver,
      runId,
      env,
    });
    return { result, project, audit, evidenceDir };
  } finally {
    await session.close();
  }
}

describe('R3 只读交互（真实浏览器）', () => {
  it('悬停提示、输入回读与按键由后续断言承担证据', async () => {
    const { result } = await runSteps([
      { id: 'open', action: 'goto', path: '/' },
      { id: 'hover', action: 'hover', selector: '#hover-btn', tooltip_selector: '#hover-tip' },
      { id: 'tip', action: 'expect_text', selector: '#hover-tip', contains: '不可保存' },
      { id: 'fill', action: 'fill', selector: '#q', value: '边界值' },
      { id: 'value', action: 'expect_value', selector: '#q', equals: '边界值' },
      { id: 'press', action: 'press', key: 'Enter', selector: '#q' },
      { id: 'pressed', action: 'expect_text', selector: '#pressed', contains: '已提交:边界值' },
    ]);
    expect(result.status).toBe('passed');
    expect(result.steps[1].evidence.some((item) => item.path.includes('hover-hover'))).toBe(true);
    expect(result.steps[4].readback).toMatchObject({ value: '边界值', tag: 'input' });
  }, 120_000);

  it('级联下拉按当前触发器取选项，多选可勾选', async () => {
    const { result } = await runSteps([
      { id: 'open', action: 'goto', path: '/' },
      { id: 'vendor', action: 'select', selector: '#vendor-trigger', text: '厂家A', option_selector: '[role="option"]' },
      { id: 'vendor-label', action: 'expect_text', selector: '#vendor-label', contains: '厂家A' },
      { id: 'model', action: 'select', selector: '#model-trigger', text: '型号2', option_selector: '[role="option"]' },
      { id: 'model-label', action: 'expect_text', selector: '#model-label', contains: '型号2' },
      {
        id: 'multi',
        action: 'select',
        selector: '#multi-trigger',
        values: ['甲', '丙'],
        option_selector: '[role="option"]',
      },
      { id: 'multi-count', action: 'expect_text', selector: '#multi-count', equals: '2' },
    ]);
    expect(result.status).toBe('passed');
    expect(result.steps[3].readback).toMatchObject({ selected_labels: ['型号2'] });
    expect(result.steps[5].readback).toEqual({ selected_values: ['甲', '丙'] });
  }, 120_000);

  it('固定定位弹窗用元素截图完整保留，动画等待后尺寸与元素一致', async () => {
    const { result, project } = await runSteps([
      { id: 'open', action: 'goto', path: '/' },
      { id: 'modal', action: 'click', selector: '#open-modal' },
      { id: 'visible', action: 'expect_visible', selector: '#modal' },
      { id: 'shot', action: 'screenshot', selector: '#modal', mode: 'element', name: 'modal' },
    ]);
    expect(result.status).toBe('passed');
    const readback = result.steps[3].readback as {
      screenshot_mode: string;
      bounding_box: { width: number; height: number };
    };
    expect(readback.screenshot_mode).toBe('element');
    expect(readback.bounding_box.width).toBeGreaterThan(0);
    const evidence = result.steps[3].evidence[0];
    const size = pngSize(path.join(project.dir, evidence.path));
    expect(size.width).toBe(Math.round(readback.bounding_box.width));
    expect(size.height).toBe(Math.round(readback.bounding_box.height));
  }, 120_000);

  it('元素截图连续五次内容稳定（动画等待后无中间帧）', async () => {
    const { result, project } = await runSteps([
      { id: 'open', action: 'goto', path: '/' },
      { id: 'modal', action: 'click', selector: '#open-modal' },
      { id: 'visible', action: 'expect_visible', selector: '#modal' },
      { id: 'a', action: 'screenshot', selector: '#modal', mode: 'element', name: 'stable-a' },
      { id: 'b', action: 'screenshot', selector: '#modal', mode: 'element', name: 'stable-b' },
      { id: 'c', action: 'screenshot', selector: '#modal', mode: 'element', name: 'stable-c' },
      { id: 'd', action: 'screenshot', selector: '#modal', mode: 'element', name: 'stable-d' },
      { id: 'e', action: 'screenshot', selector: '#modal', mode: 'element', name: 'stable-e' },
    ]);
    expect(result.status).toBe('passed');
    const hashes = result.steps
      .slice(3)
      .map((step) => sha256File(path.join(project.dir, step.evidence[0].path)));
    expect(new Set(hashes).size).toBe(1);
  }, 120_000);

  it('声明为背景会话的 POST 不计写拦截，未声明时仍被拦截', async () => {
    const declared = await runSteps(
      [
        { id: 'open', action: 'goto', path: '/' },
        { id: 'connect', action: 'click', selector: '#negotiate' },
        { id: 'status', action: 'expect_text', selector: '#negotiate-status', contains: '已连接' },
      ],
      {},
      (project) => {
        project.data.policy.session_patterns = ['/hub/negotiate'];
      },
    );
    expect(declared.result.status).toBe('passed');
    const sessionEvent = declared.audit.events.find((event) =>
      event.url?.includes('/hub/negotiate'),
    );
    expect(sessionEvent).toMatchObject({
      effect: 'session',
      decision: 'allow',
      background: true,
      pattern: '/hub/negotiate',
    });

    const blocked = await runSteps([
      { id: 'open', action: 'goto', path: '/' },
      { id: 'connect', action: 'click', selector: '#negotiate' },
    ]);
    expect(blocked.result.status).toBe('blocked');
    expect(blocked.result.blockers[0]).toMatchObject({
      reason_code: 'write_guard',
    });
  }, 120_000);

  it('默认截图模式为 viewport，不再整页拼接', async () => {
    const { result } = await runSteps([
      { id: 'open', action: 'goto', path: '/' },
      { id: 'shot', action: 'screenshot', name: 'page' },
    ]);
    expect(result.status).toBe('passed');
    expect(result.steps[1].readback).toMatchObject({ screenshot_mode: 'viewport' });
  }, 120_000);

  it('页面内二次认证使用 env 引用注入并回读成功标志', async () => {
    const { result } = await runSteps(
      [
        { id: 'open', action: 'goto', path: '/' },
        { id: 'open-auth', action: 'click', selector: '#need-auth' },
        { id: 'auth-visible', action: 'expect_visible', selector: '#auth' },
        {
          id: 'auth',
          action: 'auth_prompt',
          container: '#auth',
          username_selector: '#auth-user',
          password_selector: '#auth-pass',
          submit_selector: '#auth-submit',
          username_ref: 'env:R3_USER',
          password_ref: 'env:R3_PASS',
          success_selector: '#auth-ok',
          failure_selector: '#auth-denied',
        },
        { id: 'ok', action: 'expect_visible', selector: '#auth-ok' },
      ],
      { R3_USER: 'tester', R3_PASS: 'pass-secret' },
    );
    expect(result.status).toBe('passed');
    expect(JSON.stringify(result)).not.toContain('pass-secret');
  }, 120_000);

  it('下载 CSV 并逐行比对页面表格，docx 按正文比对', async () => {
    const { result } = await runSteps([
      { id: 'open', action: 'goto', path: '/' },
      { id: 'csv', action: 'download', selector: '#download', name: 'report.csv' },
      { id: 'file', action: 'expect_file', file_from: 'csv', filename_contains: 'report', min_size: 1 },
      {
        id: 'doc',
        action: 'expect_document',
        file_from: 'csv',
        format: 'csv',
        contains: ['甲'],
        not_contains: ['丙'],
        table_selector: '#report-table',
        has_header: true,
      },
      { id: 'docx', action: 'download', url: '/api/report.docx', name: 'report.docx' },
      {
        id: 'docx-content',
        action: 'expect_document',
        file_from: 'docx',
        format: 'docx',
        contains: ['示例报告'],
      },
    ]);
    expect(result.status).toBe('passed');
    expect(result.downloads).toHaveLength(2);
    expect(result.steps[3].assertions.every((item) => item.passed)).toBe(true);
  }, 120_000);

  it('悬停、按键与输入回读的目标缺失时给出可读失败', async () => {
    const hover = await runSteps([
      { id: 'open', action: 'goto', path: '/' },
      { id: 'hover', action: 'hover', selector: '#nope' },
    ]);
    expect(hover.result.status).toBe('failed');
    expect(hover.result.steps[1].error?.message).toContain('未找到悬停目标');

    const press = await runSteps([
      { id: 'open', action: 'goto', path: '/' },
      { id: 'press', action: 'press', key: 'Escape', selector: '#nope' },
    ]);
    expect(press.result.status).toBe('failed');
    expect(press.result.steps[1].error?.message).toContain('未找到按键目标');

    const value = await runSteps([
      { id: 'open', action: 'goto', path: '/' },
      { id: 'value', action: 'expect_value', selector: '#nope', equals: 'x' },
    ]);
    expect(value.result.status).toBe('failed');
  }, 120_000);

  it('不带选择器的按键作用于页面，并由后续断言承担证据', async () => {
    const { result } = await runSteps([
      { id: 'open', action: 'goto', path: '/' },
      { id: 'press', action: 'press', key: 'Escape' },
      { id: 'visible', action: 'expect_visible', selector: '#q' },
    ]);
    expect(result.status).toBe('passed');
  }, 120_000);

  it('禁用的下拉选项不执行点击', async () => {
    const { result } = await runSteps([
      { id: 'open', action: 'goto', path: '/' },
      { id: 'vendor', action: 'select', selector: '#vendor-trigger', text: '厂家A' },
      { id: 'vendor-label', action: 'expect_text', selector: '#vendor-label', contains: '厂家A' },
      { id: 'model', action: 'select', selector: '#model-trigger', text: '型号禁用' },
    ]);
    expect(result.status).toBe('failed');
    expect(result.steps[3].error?.message).toContain('下拉选项不可用');
  }, 120_000);

  it('二次认证的弹窗或输入框不存在时失败，错误凭据可显式期望被拒', async () => {
    const base = [
      { id: 'open', action: 'goto', path: '/' },
      { id: 'open-auth', action: 'click', selector: '#need-auth' },
      { id: 'auth-visible', action: 'expect_visible', selector: '#auth' },
    ];
    const missingContainer = await runSteps(
      [
        ...base,
        {
          id: 'auth',
          action: 'auth_prompt',
          container: '#nope',
          username_selector: '#auth-user',
          password_selector: '#auth-pass',
          submit_selector: '#auth-submit',
          username_ref: 'env:R3_USER',
          password_ref: 'env:R3_PASS',
          expect_outcome: 'either',
        },
      ],
      { R3_USER: 'tester', R3_PASS: 'pass-secret' },
    );
    expect(missingContainer.result.status).toBe('failed');
    expect(missingContainer.result.steps[3].error?.message).toContain('未找到认证弹窗');

    const missingField = await runSteps(
      [
        ...base,
        {
          id: 'auth',
          action: 'auth_prompt',
          container: '#auth',
          username_selector: '#nope',
          password_selector: '#auth-pass',
          submit_selector: '#auth-submit',
          username_ref: 'env:R3_USER',
          password_ref: 'env:R3_PASS',
          expect_outcome: 'either',
        },
      ],
      { R3_USER: 'tester', R3_PASS: 'pass-secret' },
    );
    expect(missingField.result.status).toBe('failed');

    const denied = await runSteps(
      [
        ...base,
        {
          id: 'auth',
          action: 'auth_prompt',
          container: '#auth',
          username_selector: '#auth-user',
          password_selector: '#auth-pass',
          submit_selector: '#auth-submit',
          username_ref: 'env:R3_USER',
          password_ref: 'env:R3_PASS',
          success_selector: '#auth-ok',
          failure_selector: '#auth-denied',
          expect_outcome: 'failure',
        },
        { id: 'denied', action: 'expect_visible', selector: '#auth-denied' },
      ],
      { R3_USER: 'tester', R3_PASS: 'wrong-pass' },
    );
    expect(denied.result.status).toBe('passed');
    expect(denied.result.steps[3].readback).toMatchObject({ failure: true });
  }, 120_000);

  it('未声明结果标志的二次认证只记录提交，由后续断言判定', async () => {
    const { result } = await runSteps(
      [
        { id: 'open', action: 'goto', path: '/' },
        { id: 'open-auth', action: 'click', selector: '#need-auth' },
        { id: 'auth-visible', action: 'expect_visible', selector: '#auth' },
        {
          id: 'auth',
          action: 'auth_prompt',
          container: '#auth',
          username_selector: '#auth-user',
          password_selector: '#auth-pass',
          submit_selector: '#auth-submit',
          username_ref: 'env:R3_USER',
          password_ref: 'env:R3_PASS',
          expect_outcome: 'either',
        },
        { id: 'ok', action: 'expect_visible', selector: '#auth-ok' },
      ],
      { R3_USER: 'tester', R3_PASS: 'pass-secret' },
    );
    expect(result.status).toBe('passed');
    expect(result.steps[3].readback).toMatchObject({ submitted: true });
  }, 120_000);

  it('下载错误地址、超限与不同文件名分别处理', async () => {
    const missing = await runSteps([
      { id: 'open', action: 'goto', path: '/' },
      { id: 'file', action: 'download', url: '/missing' },
    ]);
    expect(missing.result.status).toBe('failed');
    expect(missing.result.steps[1].error?.message).toContain('HTTP 404');

    const tooLarge = await runSteps([
      { id: 'open', action: 'goto', path: '/' },
      { id: 'file', action: 'download', url: '/export.csv', max_bytes: 2 },
    ]);
    expect(tooLarge.result.status).toBe('failed');

    const outside = await runSteps([
      { id: 'open', action: 'goto', path: '/' },
      { id: 'file', action: 'download', url: 'http://127.0.0.2:9/x.csv' },
    ]);
    expect(outside.result.status).toBe('blocked');
    expect(outside.result.blockers[0]).toMatchObject({
      category: 'environment',
      reason_code: 'host_not_allowed',
    });

    const duplicated = await runSteps([
      { id: 'open', action: 'goto', path: '/' },
      { id: 'first', action: 'download', selector: '#download', name: 'dup.csv' },
      { id: 'second', action: 'download', selector: '#download', name: 'dup.csv' },
      { id: 'second-file', action: 'expect_file', file_from: 'second', filename_contains: 'dup-2' },
    ]);
    expect(duplicated.result.status).toBe('passed');
  }, 120_000);

  it('从地址拉取时按文件路径或 MIME 推导文件名', async () => {
    const byType = await runSteps([
      { id: 'open', action: 'goto', path: '/' },
      { id: 'file', action: 'download', url: '/export' },
      { id: 'check', action: 'expect_file', file_from: 'file', filename_contains: 'download.csv' },
    ]);
    expect(byType.result.status).toBe('passed');

    const fallback = await runSteps([
      { id: 'open', action: 'goto', path: '/' },
      { id: 'file', action: 'download', url: '/export-no-type' },
      { id: 'check', action: 'expect_file', file_from: 'file', filename_contains: 'download.bin' },
    ]);
    expect(fallback.result.status).toBe('passed');

    const jsonType = await runSteps([
      { id: 'open', action: 'goto', path: '/' },
      { id: 'file', action: 'download', url: '/export-json' },
      { id: 'check', action: 'expect_file', file_from: 'file', filename_contains: 'download.json' },
    ]);
    expect(jsonType.result.status).toBe('passed');
  }, 120_000);

  it('下载未触发时判失败而不是通过', async () => {
    const { result } = await runSteps([
      { id: 'open', action: 'goto', path: '/' },
      { id: 'csv', action: 'download', selector: '#missing-link', timeout_ms: 300 },
    ]);
    expect(result.status).toBe('failed');
  }, 120_000);

  it('声明地址下载逐跳校验白名单，重定向越界被阻断且不落外部内容', async () => {
    const foreignBefore = foreignHits;
    const { result, evidenceDir } = await runSteps([
      { id: 'open', action: 'goto', path: '/' },
      { id: 'file', action: 'download', url: '/redir' },
    ]);
    expect(result.status).toBe('blocked');
    expect(result.blockers[0]).toMatchObject({
      category: 'environment',
      reason_code: 'host_not_allowed',
    });
    expect(foreignHits).toBe(foreignBefore);
    const downloads = path.join(evidenceDir, 'downloads');
    expect(fs.existsSync(downloads) ? fs.readdirSync(downloads) : []).toEqual([]);
  }, 120_000);

  it('重定向超过 5 跳时终止下载', async () => {
    const { result } = await runSteps([
      { id: 'open', action: 'goto', path: '/' },
      { id: 'file', action: 'download', url: '/loop' },
    ]);
    expect(result.status).toBe('blocked');
    expect(result.blockers[0]).toMatchObject({
      category: 'environment',
      reason_code: 'host_not_allowed',
    });
    expect(result.steps[1].error?.message).toContain('超过 5 跳');
  }, 120_000);

  it('点击下载按响应头或魔数判定 MIME，HTML 冒充 csv 不通过', async () => {
    const { result } = await runSteps([
      { id: 'open', action: 'goto', path: '/' },
      { id: 'file', action: 'download', selector: '#download-html', name: 'report.csv' },
      { id: 'check', action: 'expect_file', file_from: 'file', mime_contains: 'csv' },
    ]);
    expect(result.status).toBe('failed');
    const readback = result.steps[1].readback as {
      content_type?: string;
      mime_source?: string;
    };
    expect(['header', 'sniffed']).toContain(readback.mime_source);
    expect(readback.content_type).toContain('text/html');
  }, 120_000);

  it('点击下载超限时证据目录不留残留文件', async () => {
    const { result, evidenceDir } = await runSteps([
      { id: 'open', action: 'goto', path: '/' },
      { id: 'file', action: 'download', selector: '#download-big', max_bytes: 16 },
    ]);
    expect(result.status).toBe('failed');
    const downloads = path.join(evidenceDir, 'downloads');
    expect(fs.existsSync(downloads) ? fs.readdirSync(downloads) : []).toEqual([]);
  }, 120_000);

  it('宽泛 session 声明不再放行写 POST，服务端零收到', async () => {
    const before = deletePosts;
    const broad = await runSteps(
      [
        { id: 'open', action: 'goto', path: '/' },
        { id: 'write', action: 'click', selector: '#write-post' },
      ],
      {},
      (project) => {
        project.data.policy.session_patterns = ['//'];
      },
    );
    expect(broad.result.status).toBe('blocked');
    expect(broad.result.blockers[0]).toMatchObject({
      category: 'tool',
      reason_code: 'write_guard',
    });

    const undeclared = await runSteps([
      { id: 'open', action: 'goto', path: '/' },
      { id: 'write', action: 'click', selector: '#write-post' },
    ]);
    expect(undeclared.result.status).toBe('blocked');
    expect(deletePosts).toBe(before);
  }, 120_000);
});