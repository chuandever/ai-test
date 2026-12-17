import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { AuditLog } from '../../src/core/audit.js';
import { openSession } from '../../src/core/browser.js';
import { PlaywrightCaseDriver } from '../../src/core/caseDriver.js';
import { parseCaseDefinition, runCase } from '../../src/core/caseRunner.js';
import type { CaseDefinition } from '../../src/types.js';
import { cleanup, createTestProject } from '../helpers.js';

let server: http.Server | undefined;
let port = 0;
let writeHits = 0;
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
    id: 'interactions',
    title: '交互',
    read_only: true,
    steps: stepList,
  });
  if (!parsed.definition) {
    throw new Error(parsed.errors.join('; '));
  }
  return parsed.definition;
}

beforeAll(async () => {
  port = await freePort();
  server = http.createServer((request, response) => {
    const url = new URL(request.url ?? '/', `http://127.0.0.1:${port}`);
    if (url.pathname === '/api/write') {
      writeHits += 1;
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end('{"ok":true}');
      return;
    }
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    response.end(`<!doctype html><html><body>
      <div role="tablist">
        <button role="tab" id="tab1">自动生成报告</button>
        <button role="tab" id="tab2">手动生成报告</button>
      </div>
      <div id="panel1"><ul><li>自动记录</li></ul></div>
      <div id="panel2" hidden><ul><li>手动记录一</li><li>手动记录二</li></ul></div>

      <div class="area-select" id="area">
        <span id="area-label">选项一</span>
        <div id="area-options" role="listbox" hidden>
          <div role="option">选项一</div>
          <div role="option">选项二</div>
          <div role="option">Delete</div>
          <div role="option" id="write-option">写入</div>
        </div>
      </div>
      <ul id="records"></ul>

      <select id="native">
        <option value="one">选项一</option>
        <option value="two">选项二</option>
      </select>
      <span id="native-label">选项一</span>

      <button id="delete" type="button">Delete</button>
      <button id="async-load" type="button">加载异步报表</button>
      <ul id="async-records"></ul>

      <script>
        document.getElementById('async-load').addEventListener('click', () => {
          setTimeout(() => {
            document.getElementById('async-records').innerHTML = Array.from(
              { length: 9 },
              (_, index) => '<li>记录' + (index + 1) + '</li>',
            ).join('');
          }, 600);
        });
        document.getElementById('tab2').addEventListener('click', () => {
          document.getElementById('panel1').hidden = true;
          document.getElementById('panel2').hidden = false;
        });
        const area = document.getElementById('area');
        const options = document.getElementById('area-options');
        area.addEventListener('click', (event) => {
          if (event.target.closest('[role="option"]')) return;
          options.hidden = !options.hidden;
        });
        document.querySelectorAll('#area-options [role="option"]').forEach((option) => {
          option.addEventListener('click', () => {
            options.hidden = true;
            if (option.textContent === '选项二') {
              document.getElementById('area-label').textContent = '选项二';
              document.getElementById('records').innerHTML = '<li>甲</li><li>乙</li>';
            }
            if (option.id === 'write-option') {
              fetch('/api/write', { method: 'POST', body: '{}' }).catch(() => undefined);
            }
          });
        });
        document.getElementById('delete').addEventListener('click', () => {
          fetch('/api/write', { method: 'POST', body: '{}' }).catch(() => undefined);
        });
        document.getElementById('native').addEventListener('change', (event) => {
          document.getElementById('native-label').textContent = event.target.selectedOptions[0].textContent;
        });
      </script>
    </body></html>`);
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

async function runSteps(stepList: Array<Record<string, unknown>>) {
  const project = createTestProject({ baseUrl: `http://127.0.0.1:${port}` });
  dirs.push(path.dirname(path.dirname(project.dir)));
  const runId = `interaction-${Math.random().toString(16).slice(2)}`;
  const audit = new AuditLog(project, runId);
  const session = await openSession(project, { runId, audit, timeoutMs: 15_000 });
  try {
    const driver = new PlaywrightCaseDriver(
      session,
      project,
      `http://127.0.0.1:${port}`,
      audit,
      {},
    );
    return await runCase({
      project,
      definition: definition(stepList),
      caseFile: 'interaction.yaml',
      driver,
      runId,
    });
  } finally {
    await session.close();
  }
}

describe('read-only interactions', () => {
  it('点击页签与选择下拉选项，列表随之变化', async () => {
    writeHits = 0;
    const result = await runSteps([
      { id: 'open', action: 'goto', path: '/' },
      { id: 'default', action: 'expect_count', selector: '#panel1 li', min: 1 },
      {
        id: 'tab',
        action: 'click',
        selector: '[role="tab"]',
        text: '手动生成报告',
      },
      { id: 'panel', action: 'expect_visible', selector: '#panel2' },
      { id: 'rows', action: 'expect_count', selector: '#panel2 li', min: 2 },
      {
        id: 'area',
        action: 'select',
        selector: '.area-select',
        text: '选项二',
        option_selector: '[role="option"]',
      },
      { id: 'area-label', action: 'expect_text', selector: '#area-label', contains: '选项二' },
      { id: 'records', action: 'expect_count', selector: '#records li', min: 2 },
      { id: 'native', action: 'select', selector: '#native', text: '选项二' },
      { id: 'native-label', action: 'expect_text', selector: '#native-label', contains: '选项二' },
    ]);
    expect(result.status).toBe('passed');
    expect(writeHits).toBe(0);
  }, 120_000);

  it('异步渲染的列表：断言默认轮询等待后通过', async () => {
    writeHits = 0;
    const result = await runSteps([
      { id: 'open', action: 'goto', path: '/' },
      { id: 'load', action: 'click', selector: '#async-load' },
      { id: 'rows', action: 'expect_count', selector: '#async-records li', min: 1 },
    ]);
    expect(result.status).toBe('passed');
    const assertion = result.steps[2]?.assertions[0];
    expect(assertion?.attempts).toBeGreaterThan(1);
    expect(assertion?.elapsed_ms).toBeGreaterThanOrEqual(500);
    expect(result.steps[2]?.readback).toEqual({ count: 9 });
    expect(writeHits).toBe(0);
  }, 120_000);

  it('异步渲染的列表：超时后给出含观测细节的失败', async () => {
    writeHits = 0;
    const result = await runSteps([
      { id: 'open', action: 'goto', path: '/' },
      { id: 'load', action: 'click', selector: '#async-load' },
      {
        id: 'rows',
        action: 'expect_count',
        selector: '#async-records li',
        min: 1,
        timeout_ms: 200,
        poll_interval: 50,
      },
    ]);
    expect(result.status).toBe('failed');
    const message = result.steps[2]?.error?.message ?? '';
    expect(message).toMatch(/选择器 #async-records li/);
    expect(message).toMatch(/期望 不少于 1/);
    expect(message).toMatch(/最后观测 0/);
    expect(message).toMatch(/耗时 \d+ms/);
    expect(message).toMatch(/轮询 \d+ 次/);
    expect(writeHits).toBe(0);
  }, 120_000);

  it('写文案的点击被拒绝', async () => {
    writeHits = 0;
    const result = await runSteps([
      { id: 'open', action: 'goto', path: '/' },
      { id: 'delete', action: 'click', selector: '#delete' },
    ]);
    expect(result.status).toBe('blocked');
    expect(result.steps[1]?.error?.message).toMatch(/写操作|拦截/);
    expect(writeHits).toBe(0);
    expect(
      result.steps[1]?.assertions.every((assertion) => assertion.passed),
    ).toBe(true);
  }, 120_000);

  it('选项触发写请求时网层拦截并阻塞', async () => {
    writeHits = 0;
    const result = await runSteps([
      { id: 'open', action: 'goto', path: '/' },
      {
        id: 'write-option',
        action: 'select',
        selector: '.area-select',
        text: '写入',
        option_selector: '[role="option"]',
      },
    ]);
    expect(result.status).toBe('blocked');
    expect(writeHits).toBe(0);
  }, 120_000);
});