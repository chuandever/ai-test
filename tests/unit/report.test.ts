import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
  listRuns,
  loadRun,
  renderReportMarkdown,
  runDirFor,
  writeRunArtifacts,
} from '../../src/core/report.js';
import type { RunResult } from '../../src/types.js';
import { accountToken } from '../../src/core/redact.js';
import { cleanup, createTestProject } from '../helpers.js';

const dirs: string[] = [];
function setup() {
  const project = createTestProject();
  dirs.push(path.dirname(path.dirname(project.dir)));
  return project;
}

function makeResult(overrides: Partial<RunResult> = {}): RunResult {
  return {
    run_id: 'case-1',
    kind: 'case',
    project: 'demo',
    started_at: '2026-01-01T00:00:00.000Z',
    finished_at: '2026-01-01T00:00:02.000Z',
    status: 'failed',
    summary: { total: 2, passed: 1, failed: 1, blocked: 1, requests_read: 3, requests_blocked: 2, ui_blocked: 1 },
    case: { id: 'c', title: '示例用例', file: 'case.yaml', read_only: true },
    steps: [
      {
        index: 1,
        id: 'open',
        action: 'goto',
        status: 'passed',
        started_at: '2026-01-01T00:00:00.000Z',
        duration_ms: 10,
        target: 'goto /',
        assertions: [{ kind: 'url', expected: '/', actual: '/', passed: true }],
        evidence: [],
      },
      {
        index: 2,
        id: 'check',
        action: 'expect_visible',
        status: 'failed',
        started_at: '2026-01-01T00:00:01.000Z',
        duration_ms: 20,
        target: 'expect_visible #x',
        assertions: [{ kind: 'visible', expected: 'true', actual: 'false', passed: false }],
        evidence: [{ kind: 'screenshot', path: 'screenshots/failure.png', captured_at: 'now' }],
        error: { code: 'ASSERTION_FAILED', message: '断言失败', hint: '检查页面' },
      },
    ],
    blockers: [{ step_id: 'check', code: 'ASSERTION_FAILED', message: '断言失败', hint: '检查页面' }],
    evidence_dir: 'iterations/2026-01/runs/case-1/screenshots',
    audit_file: 'iterations/2026-01/runs/case-1/audit.jsonl',
    ...overrides,
  };
}

afterEach(() => {
  while (dirs.length > 0) {
    cleanup(dirs.pop() as string);
  }
});

describe('report', () => {
  it('渲染失败用例报告', () => {
    const markdown = renderReportMarkdown(makeResult());
    expect(markdown).toContain('# 运行报告：case-1');
    expect(markdown).toContain('状态：失败');
    expect(markdown).toContain('| 拦截写请求 | 2 |');
    expect(markdown).toContain('## 失败与阻塞');
    expect(markdown).toContain('断言失败');
    expect(markdown).toContain('## 证据');
    expect(markdown).toContain('screenshots/failure.png');
    expect(markdown).toContain('## 只读审计');
    expect(markdown).toContain('版本：未知');
    expect(markdown).toContain('资源 hash：未知');
    expect(markdown).toContain('环境：未知');
  });

  it('渲染运行元数据', () => {
    const markdown = renderReportMarkdown(
      makeResult({
        state: { value: 'edit', source: 'project_rule', evidence: 'url_regex /edit/' },
        environment: { id: 'local', base_url: 'http://demo.test' },
        version: {
          tool: '0.1.2',
          sources: [{ name: 'app', commit: 'abc123' }],
          environment: 'http://demo.test',
        },
        resource_hash: {
          algorithm: 'sha256',
          scope: 'snapshot+requests',
          value: 'abcdef1234567890',
        },
      }),
    );
    expect(markdown).toContain('判态：edit（project_rule；url_regex /edit/）');
    expect(markdown).toContain('环境：local（http://demo.test）');
    expect(markdown).toContain('版本：tool 0.1.2；sources app@abc123');
    expect(markdown).toContain('资源 hash：abcdef1234567890（sha256/snapshot+requests）');
  });

  it('渲染探索报告与阻塞标签', () => {
    const markdown = renderReportMarkdown(
      makeResult({
        run_id: 'explore-1',
        kind: 'explore',
        status: 'blocked',
        summary: {
          total: 1,
          passed: 0,
          failed: 0,
          blocked: 1,
          pages: 3,
          knowledge_created: 2,
          knowledge_updated: 1,
          gaps: 1,
          requests_read: 5,
          requests_blocked: 0,
          ui_blocked: 0,
        },
        case: undefined,
        explore: {
          modules: ['m'],
          base_url: 'http://demo.test',
          pages: [{ id: 'p1', title: '首页|带管道', url: 'http://demo.test', knowledge_id: 'page-1', depth: 0, tags: ['home'] }],
          gaps: [{ id: 'gap-1', title: '写入口', blocking: true }],
          skipped_write_buttons: ['启用', '配置'],
        },
      }),
    );
    expect(markdown).toContain('只读探索');
    expect(markdown).toContain('状态：阻塞');
    expect(markdown).toContain('| 探索页面 | 3 |');
    expect(markdown).toContain('| 模块页面 | 0 |');
    expect(markdown).toContain('首页\\|带管道');
    expect(markdown).toContain('[阻塞] 写入口');
    expect(markdown).toContain('| 跳过写按钮 | 2 |');
    expect(markdown).toContain('## 因写词表跳过的按钮');
    expect(markdown).toContain('- 启用');
  });

  it('写入运行产物并查询运行记录', () => {
    const project = setup();
    const result = makeResult();
    const runDir = runDirFor(project, result.started_at, result.run_id);
    const files = writeRunArtifacts(project, runDir, result);
    expect(fs.existsSync(files.resultFile)).toBe(true);
    expect(fs.existsSync(files.reportFile)).toBe(true);

    const runs = listRuns(project);
    expect(runs).toHaveLength(1);
    expect(runs[0]?.run_id).toBe('case-1');

    expect(loadRun(project).result.run_id).toBe('case-1');
    expect(loadRun(project, 'case-1').result.status).toBe('failed');
    expect(loadRun(project, 'case').result.run_id).toBe('case-1');
    expect(() => loadRun(project, 'missing')).toThrow(/未找到运行记录/);

    const second = makeResult({
      run_id: 'case-2',
      started_at: '2026-01-02T00:00:00.000Z',
      status: 'passed',
    });
    writeRunArtifacts(project, runDirFor(project, second.started_at, second.run_id), second);
    expect(listRuns(project)[0]?.run_id).toBe('case-2');
  });

  it('结果与报告落盘时按键脱敏响应体与错误消息中的账号', () => {
    const project = setup();
    const result = makeResult({
      steps: [
        {
          index: 1,
          id: 'api',
          action: 'http_get',
          status: 'failed',
          started_at: '2026-01-01T00:00:00.000Z',
          duration_ms: 30,
          target: 'http_get /api/account',
          readback: {
            status: 403,
            body_preview: '{"username":"alice","user":{"name":"alice"},"pageIndex":2}',
          },
          assertions: [
            { kind: 'httpStatus', expected: '200', actual: '403', passed: false },
          ],
          evidence: [],
          error: {
            code: 'WRITE_REJECTED',
            message: '写请求返回 403：{"username":"alice","pageIndex":2}',
            hint: '回读响应：username=alice&pageIndex=2',
          },
        },
      ],
    });
    const runDir = runDirFor(project, result.started_at, result.run_id);
    const files = writeRunArtifacts(project, runDir, result);
    const resultText = fs.readFileSync(files.resultFile, 'utf8');
    const reportText = fs.readFileSync(files.reportFile, 'utf8');

    for (const text of [resultText, reportText]) {
      expect(text).not.toContain('alice');
      expect(text).toContain('username');
      expect(text).toContain(accountToken('alice'));
    }
    expect(resultText).toContain('pageIndex');
  });

  it('报告输出需求→用例→步骤→证据链路', () => {
    const result = makeResult({
      status: 'passed',
      traceability: {
        requirements: [
          { id: 'REQ-1', title: '列表需求', version: 2, source: 'requirements/a.md', found: true },
          { id: 'REQ-404', title: '', version: 0, source: '', found: false },
        ],
        knowledge: [
          { id: 'page-list', title: '列表面', type: 'page', status: 'confirmed', found: true },
          { id: 'page-gone', title: '', type: '', status: '', found: false },
        ],
        case: {
          id: 'c',
          file: 'cases/confirmed/c.yaml',
          confirmed_by: 'tester',
          confirmed_at: '2026-01-01T00:00:00.000Z',
          confirmation_file: 'cases/confirmations/c.json',
          hash_verified: true,
        },
        steps: [
          {
            step_id: 'open',
            status: 'passed',
            requirement_ids: ['REQ-1'],
            knowledge_refs: ['page-list'],
            evidence: ['shot.png'],
          },
        ],
      },
    });
    const report = renderReportMarkdown(result);
    expect(report).toContain('## 追溯');
    expect(report).toContain('REQ-1 v2 — 列表需求');
    expect(report).toContain('REQ-404（未找到对应需求条目）');
    expect(report).toContain('确认：tester @ 2026-01-01T00:00:00.000Z');
    expect(report).toContain('链路：REQ-1, REQ-404 → 用例 c → 1 个步骤 → 1 份证据');
    const ticket = makeResult({
      traceability: {
        requirements: [],
        knowledge: [],
        case: { id: 'c', file: 'c.yaml', hash_verified: false },
        steps: [],
      },
    });
    const plain = renderReportMarkdown(ticket);
    expect(plain).toContain('需求：未关联（独立用例）');
    expect(plain).toContain('确认：无（独立用例）');
  });

  it('没有运行记录时报错', () => {
    const project = setup();
    expect(listRuns(project)).toEqual([]);
    expect(() => loadRun(project)).toThrow(/还没有任何运行记录/);
  });
});
describe('判定门禁与证据出口报告', () => {
  it('渲染严格门禁、网络捕获与控制台错误', () => {
    const markdown = renderReportMarkdown(
      makeResult({
        verification: {
          mode: 'strict',
          expected_items_declared: 0,
          expected_items: [],
          expected_coverage: { total: 2, covered: 1, uncovered: ['e2'] },
          evidence_gaps: ['click'],
          warnings: ['迁移提示'],
          forced_status: true,
        },
        capture: { mode: 'declared', captured: 2, interfaces: ['items'] },
        console_errors: [{ level: 'error', text: 'boom', at: 'now' }],
        network_file: 'runs/x/network.jsonl',
        console_file: 'runs/x/console.jsonl',
      }),
    );
    expect(markdown).toContain('## 判定门禁');
    expect(markdown).toContain('模式：严格（默认）');
    expect(markdown).toContain('未覆盖预期：e2');
    expect(markdown).toContain('缺断言/回读步骤：click');
    expect(markdown).toContain('因证据门禁由通过改为阻塞');
    expect(markdown).toContain('警告：迁移提示');
    expect(markdown).toContain('## 网络捕获');
    expect(markdown).toContain('已捕获响应：2');
    expect(markdown).toContain('## 控制台错误');
    expect(markdown).toContain('boom');
  });

  it('渲染迁移模式与无控制台错误的空采集', () => {
    const markdown = renderReportMarkdown(
      makeResult({
        verification: {
          mode: 'lenient',
          expected_items_declared: 0,
          expected_items: [],
          expected_coverage: { total: 0, covered: 0, uncovered: [] },
          evidence_gaps: [],
          warnings: [],
          forced_status: false,
        },
        console_file: 'runs/x/console.jsonl',
      }),
    );
    expect(markdown).toContain('模式：迁移（--lenient）');
    expect(markdown).toContain('未采集到错误');
    expect(markdown).not.toContain('## 网络捕获');
  });
});

describe('阻塞统计自洽与未判定项', () => {
  it('分类合计与 blocked 不一致时拒绝出报告', () => {
    expect(() =>
      renderReportMarkdown(
        makeResult({
          summary: {
            total: 2,
            passed: 1,
            failed: 1,
            blocked: 1,
            blocked_by_category: { tool: 0 },
          },
        }),
      ),
    ).toThrow(/自洽校验失败/);
  });

  it('摘要与门禁都展示未判定项', () => {
    const markdown = renderReportMarkdown(
      makeResult({
        summary: {
          total: 2,
          passed: 1,
          failed: 1,
          blocked: 0,
          unverified: 1,
          blocked_by_category: {},
        },
        verification: {
          mode: 'strict',
          expected_items_declared: 2,
          expected_items: [],
          expected_coverage: { total: 2, covered: 1, uncovered: ['e2'] },
          evidence_gaps: [],
          warnings: [],
          unverified: ['e2'],
          forced_status: false,
        },
      }),
    );
    expect(markdown).toContain('| 未判定 | 1 |');
    expect(markdown).toContain('未判定预期（执行期已失败）：e2');
  });
});
