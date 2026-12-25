import http from 'node:http';
import net from 'node:net';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { AuditLog } from '../../src/core/audit.js';
import { openSession } from '../../src/core/browser.js';
import { PlaywrightCaseDriver } from '../../src/core/caseDriver.js';
import { parseCaseDefinition, runCase } from '../../src/core/caseRunner.js';
import { ensureDir } from '../../src/core/fsx.js';
import type { CaseDefinition } from '../../src/types.js';
import { cleanup, createTestProject } from '../helpers.js';

let server: http.Server | undefined;
let port = 0;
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

function tableHtml(variant: string, totalOverride?: string): string {
  const values = ['3', '2.4', '1.8', '1.1', '0.9', '0.4', '0.2', '0.1'];
  const rows = values.map((value, index) => ({
    aging: variant === 'shuffled' && index === 1 ? '0.0' : value,
    level: index < 2 ? 3 : index < 4 ? 2 : 1,
  }));
  const totalText = totalOverride ?? String(rows.length);
  return `<!doctype html><html><head><meta charset="utf-8"><title>capability</title></head><body>
<table id="grid"><thead><tr><th>设备老化率</th><th>置信度</th><th>操作</th></tr></thead><tbody></tbody></table>
<span id="aging-sort" aria-sort="descending"></span>
<button id="prev">上一页</button>
<button id="next">下一页</button>
<button id="load-btn">刷新</button>
<span id="total">共 ${totalText} 条</span>
<script>
  const data = ${JSON.stringify(rows)};
  const pageSize = 4;
  const pages = Math.max(1, Math.ceil(data.length / pageSize));
  let page = 0;
  const body = document.querySelector('#grid tbody');
  const render = () => {
    body.innerHTML = data.slice(page * pageSize, page * pageSize + pageSize).map((row) => {
      const segments = [0, 1, 2].map((offset) => '<span class="seg' + (offset < row.level ? ' on' : '') + '"></span>').join('');
      return '<tr class="row"><td class="aging">' + row.aging + '</td><td class="conf"><span class="icon">' + segments + '</span><span class="label">' + (row.level === 3 ? '高' : row.level === 2 ? '中' : '低') + '</span></td><td><button id="probe-btn" disabled>查看</button><span class="tip" hidden>请先勾选</span></td></tr>';
    }).join('');
    document.getElementById('next').disabled = page >= pages - 1;
    document.getElementById('prev').disabled = page <= 0;
  };
  document.getElementById('next').addEventListener('click', () => {
    if (page < pages - 1) { page += 1; render(); }
  });
  document.getElementById('prev').addEventListener('click', () => {
    if (page > 0) { page -= 1; render(); }
  });
  document.getElementById('load-btn').addEventListener('click', () => {
    fetch('/api/aging').catch(() => undefined);
  });
  render();
</script>
</body></html>`;
}

beforeAll(async () => {
  port = await freePort();
  server = http.createServer((request, response) => {
    const url = new URL(request.url ?? '/', `http://127.0.0.1:${port}`);
    if (url.pathname === '/table') {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      response.end(
        tableHtml(
          url.searchParams.get('variant') ?? '',
          url.searchParams.get('total') ?? undefined,
        ),
      );
      return;
    }
    if (url.pathname === '/api/aging') {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end('{"ok":true}');
      return;
    }
    response.writeHead(404, { 'Content-Type': 'text/plain' });
    response.end('not found');
  });
  await new Promise<void>((resolve) => server?.listen(port, '127.0.0.1', () => resolve()));
});

afterAll(async () => {
  await new Promise<void>((resolve) => server?.close(() => resolve()));
  while (dirs.length > 0) {
    cleanup(dirs.pop() as string);
  }
});

function definition(raw: Record<string, unknown>): CaseDefinition {
  const parsed = parseCaseDefinition(raw);
  if (!parsed.definition) {
    throw new Error(parsed.errors.join('; '));
  }
  return parsed.definition;
}

async function runSteps(
  stepList: Array<Record<string, unknown>>,
  options: { capture?: boolean | 'declared' } = {},
) {
  const project = createTestProject({ baseUrl: `http://127.0.0.1:${port}` });
  dirs.push(path.dirname(path.dirname(project.dir)));
  const runId = `cap-${Math.random().toString(16).slice(2)}`;
  const audit = new AuditLog(project, runId);
  const evidenceDir = path.join(project.dir, 'runs', runId, 'evidence');
  ensureDir(evidenceDir);
  const session = await openSession(project, {
    runId,
    audit,
    timeoutMs: 15_000,
    evidenceDir,
    ...(options.capture === false
      ? {}
      : options.capture === 'declared'
        ? { capture: { response: 'declared' as const, max_body_bytes: 4096, interfaces: [] } }
        : { capture: { response: 'all' as const, max_body_bytes: 4096, interfaces: [] } }),
  });
  try {
    const driver = new PlaywrightCaseDriver(
      session,
      project,
      `http://127.0.0.1:${port}`,
      audit,
      {},
    );
    const result = await runCase({
      project,
      definition: definition({
        id: 'capability-exits',
        title: '能力出口',
        read_only: true,
        steps: stepList,
      }),
      caseFile: 'capability.yaml',
      driver,
      runId,
      env: {},
    });
    return { result, driver };
  } finally {
    await session.close();
  }
}

describe('能力出口（真实浏览器）', () => {
  it('整列序列可跨页读取并按顺序判定', async () => {
    const { result } = await runSteps([
      { id: 'open', action: 'goto', path: `/table${''}` },
      {
        id: 'series',
        action: 'assert_series_order',
        selector: '.row .aging',
        order: 'non-increasing',
      },
    ]);
    expect(result.status).toBe('passed');
    expect(result.steps[1].readback).toMatchObject({
      known_count: 4,
      distinct_count: 4,
    });
  }, 120_000);

  it('乱序时给出首个违规位置', async () => {
    const { result } = await runSteps([
      { id: 'open', action: 'goto', path: '/table?variant=shuffled' },
      {
        id: 'series',
        action: 'assert_series_order',
        selector: '.row .aging',
        order: 'non-increasing',
      },
    ]);
    expect(result.status).toBe('failed');
    expect(result.steps[1].assertions[0].actual).toMatch(/第 3 位/);
  }, 120_000);

  it('行内图标格数按档位判定', async () => {
    const { result } = await runSteps([
      { id: 'open', action: 'goto', path: '/table' },
      {
        id: 'icons',
        action: 'assert_row_pattern',
        row_selector: '.row',
        cell_selector: '.icon .seg.on',
        label_selector: '.label',
        expected_tiers: { 高: 3, 中: 2, 低: 1 },
        page_size: 4,
        next_selector: '#next',
        prev_selector: '#prev',
        total_selector: '#total',
      },
    ]);
    expect(result.status).toBe('passed');
    expect(result.steps[1].readback).toMatchObject({
      mismatches: [],
      known_rows: 8,
      missing_tiers: [],
      pages: 2,
      rows_per_page: [4, 4],
    });
  }, 120_000);

  it('置灰按钮强制点击后无状态变化且无新增请求', async () => {
    const { result } = await runSteps([
      { id: 'open', action: 'goto', path: '/table' },
      { id: 'click', action: 'click', selector: '#probe-btn', force: true },
      { id: 'empty', action: 'expect_count', selector: '.tip:visible', equals: 0 },
      { id: 'no-request', action: 'expect_no_request', url_contains: '/api/aging', window_ms: 200 },
    ]);
    expect(result.status).toBe('passed');
    expect(result.steps[3].readback).toMatchObject({ matched_requests: 0 });
  }, 120_000);

  it('跨页读取合并全部数据行并核对总数', async () => {
    const { result } = await runSteps([
      { id: 'open', action: 'goto', path: '/table' },
      {
        id: 'series',
        action: 'assert_series_order',
        selector: '.row .aging',
        order: 'non-increasing',
        page_size: 4,
        next_selector: '#next',
        prev_selector: '#prev',
        total_selector: '#total',
      },
    ]);
    expect(result.status).toBe('passed');
    expect(result.steps[1].readback).toMatchObject({
      pages: 2,
      rows_per_page: [4, 4],
      total_observed: 8,
    });
  }, 120_000);

  it('交互窗口内确有匹配请求时判定失败', async () => {
    const { result } = await runSteps([
      { id: 'open', action: 'goto', path: '/table' },
      { id: 'click', action: 'click', selector: '#load-btn' },
      { id: 'no-request', action: 'expect_no_request', url_contains: '/api/aging', window_ms: 300 },
    ]);
    expect(result.status).toBe('failed');
    expect(result.steps[2].readback).toMatchObject({ matched_requests: 1 });
  }, 120_000);

  it('未开启响应捕获时无请求断言不能空采样通过', async () => {
    const { result } = await runSteps(
      [
        { id: 'open', action: 'goto', path: '/table' },
        { id: 'click', action: 'click', selector: '#load-btn' },
        { id: 'no-request', action: 'expect_no_request', url_contains: '/api/aging', window_ms: 100 },
      ],
      { capture: false },
    );
    expect(result.status).toBe('blocked');
    expect(result.blockers[0].reason_code).toBe('tool_limitation');
  }, 120_000);

  it('声明式捕获（未开启全量捕获）下无请求断言不得空采样通过', async () => {
    const { result } = await runSteps(
      [
        { id: 'open', action: 'goto', path: '/table' },
        { id: 'click', action: 'click', selector: '#load-btn' },
        { id: 'no-request', action: 'expect_no_request', url_contains: '/api/aging', window_ms: 100 },
      ],
      { capture: 'declared' },
    );
    expect(result.status).toBe('blocked');
    expect(result.blockers[0]).toMatchObject({
      category: 'tool',
      reason_code: 'tool_limitation',
    });
    expect(result.steps[2].assertions.some((item) => item.kind === 'noRequest')).toBe(false);
  }, 120_000);

  it('页数与总数不符时记 unverified 并拒绝判通过', async () => {
    const { result } = await runSteps([
      { id: 'open', action: 'goto', path: '/table?total=14' },
      {
        id: 'series',
        action: 'assert_series_order',
        selector: '.row .aging',
        order: 'non-increasing',
        page_size: 4,
        next_selector: '#next',
        prev_selector: '#prev',
        total_selector: '#total',
      },
    ]);
    expect(result.status).toBe('blocked');
    expect(result.blockers[0]).toMatchObject({
      category: 'tool',
      reason_code: 'pagination_unverified',
    });
    expect(result.steps[1].readback).toMatchObject({
      total_observed: 14,
      total_mismatch: true,
      unverified: true,
    });
    expect(result.summary.unverified).toBeGreaterThan(0);
  }, 120_000);

  it('读取 aria-sort 并在与序列矛盾时失败', async () => {
    const passed = await runSteps([
      { id: 'open', action: 'goto', path: '/table' },
      {
        id: 'series',
        action: 'assert_series_order',
        selector: '.row .aging',
        order: 'non-increasing',
        aria_sort_selector: '#aging-sort',
        aria_sort: 'descending',
        require_sort_evidence: true,
      },
    ]);
    expect(passed.result.status).toBe('passed');
    expect(passed.result.steps[1].readback).toMatchObject({
      aria_sort: 'descending',
      sort_evidence_present: true,
    });

    const failed = await runSteps([
      { id: 'open', action: 'goto', path: '/table' },
      {
        id: 'series',
        action: 'assert_series_order',
        selector: '.row .aging',
        order: 'non-increasing',
        aria_sort_selector: '#aging-sort',
        aria_sort: 'ascending',
      },
    ]);
    expect(failed.result.status).toBe('failed');
    const aria = failed.result.steps[1].assertions.find((item) => item.kind === 'seriesAriaSort');
    expect(aria).toMatchObject({ passed: false });
    expect(aria?.actual).toMatch(/aria-sort=descending/);
  }, 120_000);

  it('行作用域内标签全部读不到时按能力缺失收口', async () => {
    const { result } = await runSteps([
      { id: 'open', action: 'goto', path: '/table' },
      {
        id: 'icons',
        action: 'assert_row_pattern',
        row_selector: '.row',
        cell_selector: '.icon .seg.on',
        label_selector: 'tbody tr td.nonexistent .label',
        expected_tiers: { 高: 3, 中: 2, 低: 1 },
      },
    ]);
    expect(result.status).toBe('blocked');
    expect(result.blockers[0]).toMatchObject({
      category: 'tool',
      reason_code: 'capability_missing:icon_segment_read',
    });
  }, 120_000);
});
