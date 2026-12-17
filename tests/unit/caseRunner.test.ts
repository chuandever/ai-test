import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
  CASE_ACTIONS,
  loadCaseFile,
  parseCaseDefinition,
  runCase,
} from '../../src/core/caseRunner.js';
import type { CaseDefinition } from '../../src/types.js';
import { blockedError, blockedToolError, needsInputError } from '../../src/core/errors.js';
import { TOOL_VERSION } from '../../src/core/version.js';
import {
  FakeCaseDriver,
  cleanup,
  createTestProject,
  tempDir,
} from '../helpers.js';

const dirs: string[] = [];
function setup(enableAuth = true) {
  const project = createTestProject({
    mutate: (data) => {
      if (enableAuth) {
        data.auth.enabled = true;
        data.auth.username_ref = 'env:U';
        data.auth.password_ref = 'env:P';
      }
    },
  });
  dirs.push(path.dirname(path.dirname(project.dir)));
  return project;
}

function definition(raw: Record<string, unknown>): CaseDefinition {
  const validation = parseCaseDefinition(raw);
  if (!validation.definition) {
    throw new Error(validation.errors.join('; '));
  }
  return validation.definition;
}

afterEach(() => {
  while (dirs.length > 0) {
    cleanup(dirs.pop() as string);
  }
});

describe('case parsing', () => {
  it('解析合法用例并填充步骤 ID', () => {
    const validation = parseCaseDefinition({
      id: 'demo',
      title: '示例',
      description: 'desc',
      steps: [
        { action: 'goto', path: '/login' },
        { action: 'expect_visible', selector: '#a' },
      ],
    });
    expect(validation.errors).toEqual([]);
    expect(validation.definition?.read_only).toBe(true);
    expect(validation.definition?.steps.map((step) => step.id)).toEqual(['s1', 's2']);
    expect(CASE_ACTIONS).toContain('http_get');
  });

  it('报告结构错误', () => {
    expect(parseCaseDefinition(null).errors[0]).toMatch(/YAML 对象/);
    expect(parseCaseDefinition({}).errors).toEqual(
      expect.arrayContaining(['缺少用例 id', '缺少用例 title', 'steps 必须是非空数组']),
    );
    expect(
      parseCaseDefinition({ id: 'a', title: 'b', read_only: false, steps: [{ action: 'goto' }] }).errors,
    ).toEqual(expect.arrayContaining([expect.stringMatching(/read_only: false/), '步骤 s1 需要 url 或 path']));
    expect(
      parseCaseDefinition({
        id: 'a',
        title: 'b',
        steps: [{ action: 'unknown' }, 'bad'],
      }).errors,
    ).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/action 不支持/),
        expect.stringMatching(/必须是对象/),
      ]),
    );
    expect(
      parseCaseDefinition({
        id: 'a',
        title: 'b',
        steps: [
          { id: 'x', action: 'click_link' },
          { id: 'x', action: 'fill', selector: '#a' },
          { action: 'expect_text', selector: '#t' },
          { action: 'expect_count', selector: '#c' },
          { action: 'expect_url' },
          { action: 'http_get' },
          { action: 'select', selector: '.x' },
        ],
      }).errors,
    ).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/重复/),
        expect.stringMatching(/需要 text/),
        expect.stringMatching(/字符串 value/),
        expect.stringMatching(/contains、equals 或 regex/),
        expect.stringMatching(/equals、min 或 max/),
        expect.stringMatching(/需要 contains 或 equals/),
        expect.stringMatching(/需要 url 或 path/),
      ]),
    );
  });

  it('校验 readback 结构', () => {
    const validation = parseCaseDefinition({
      id: 'a',
      title: 'b',
      steps: [
        { action: 'goto', path: '/', readback: 'bad' },
        {
          action: 'goto',
          path: '/',
          readback: { url_contains: '', text_contains: { selector: '' }, count: { selector: '#a' } },
        },
      ],
    });
    expect(validation.errors).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/readback 必须是对象/),
        expect.stringMatching(/url_contains 必须是非空/),
        expect.stringMatching(/text_contains 需要/),
        expect.stringMatching(/count 需要/),
      ]),
    );
  });

  it('拒绝空回读、未知回读键与无有效键的回读', () => {
    const validation = parseCaseDefinition({
      id: 'a',
      title: 'b',
      steps: [
        { action: 'goto', path: '/', readback: {} },
        { action: 'goto', path: '/', readback: { url_contain: '/x' } },
        { action: 'goto', path: '/', readback: { url_contains: '' } },
        { action: 'goto', path: '/', readback: { visible: '#main' } },
      ],
    });
    expect(validation.errors).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/readback 不能为空/),
        expect.stringMatching(/未知键：url_contain/),
        expect.stringMatching(/url_contains 必须是非空/),
      ]),
    );
    expect(validation.errors).toHaveLength(3);
  });

  it('校验断言轮询参数', () => {
    const validation = parseCaseDefinition({
      id: 'a',
      title: 'b',
      steps: [
        { action: 'expect_count', selector: '#a', min: 1, timeout_ms: -1, poll_interval: 0 },
      ],
    });
    expect(validation.errors).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/timeout_ms 必须是不小于 0/),
        expect.stringMatching(/poll_interval 必须是不小于 1/),
      ]),
    );
  });

  it('异步渲染时断言在超时内轮询通过，并记录轮询次数', async () => {
    const project = setup();
    const driver = new FakeCaseDriver({
      querySequence: {
        '#rows li': [
          { visible: false, text: '', count: 0 },
          { visible: false, text: '', count: 0 },
          { visible: true, text: '记录', count: 9 },
        ],
      },
    });
    const result = await runCase({
      project,
      definition: definition({
        id: 'async',
        title: '异步列表',
        steps: [
          { id: 'rows', action: 'expect_count', selector: '#rows li', min: 1, poll_interval: 1 },
        ],
      }),
      caseFile: 'c.yaml',
      driver,
      runId: 'run',
    });
    expect(result.status).toBe('passed');
    const assertion = result.steps[0]?.assertions[0];
    expect(assertion).toMatchObject({
      passed: true,
      selector: '#rows li',
      attempts: 3,
    });
    expect(result.steps[0]?.readback).toEqual({ count: 9 });
  });

  it('断言超时后失败信息包含选择器、期望、最后观测、耗时与轮询次数', async () => {
    const project = setup();
    const result = await runCase({
      project,
      definition: definition({
        id: 'timeout',
        title: '超时',
        steps: [
          {
            id: 'rows',
            action: 'expect_count',
            selector: '#rows li',
            min: 1,
            timeout_ms: 40,
            poll_interval: 5,
          },
        ],
      }),
      caseFile: 'c.yaml',
      driver: new FakeCaseDriver(),
      runId: 'run',
    });
    expect(result.status).toBe('failed');
    expect(result.steps[0]?.error?.code).toBe('ASSERTION_FAILED');
    expect(result.steps[0]?.error?.message).toMatch(/选择器 #rows li/);
    expect(result.steps[0]?.error?.message).toMatch(/期望 不少于 1/);
    expect(result.steps[0]?.error?.message).toMatch(/最后观测 0/);
    expect(result.steps[0]?.error?.message).toMatch(/耗时 \d+ms/);
    expect(result.steps[0]?.error?.message).toMatch(/轮询 \d+ 次/);
    expect(result.steps[0]?.assertions[0]?.attempts).toBeGreaterThan(1);
  });

  it('回读同样按超时轮询：URL 先不一致后一致', async () => {
    const project = setup();
    const driver = new FakeCaseDriver({ baseUrl: 'http://demo.test' });
    const originalGoto = driver.goto.bind(driver);
    driver.goto = async (url: string) => {
      await originalGoto(url);
      setTimeout(() => {
        driver.url = 'http://demo.test/app/ready';
      }, 10);
      return 'http://demo.test/app';
    };
    const result = await runCase({
      project,
      definition: definition({
        id: 'readback-poll',
        title: '回读轮询',
        steps: [
          {
            id: 'open',
            action: 'goto',
            path: '/app',
            timeout_ms: 1000,
            poll_interval: 10,
            readback: { url_contains: '/ready' },
          },
        ],
      }),
      caseFile: 'c.yaml',
      driver,
      runId: 'run',
    });
    expect(result.status).toBe('passed');
    expect(result.steps[0]?.assertions.at(-1)?.attempts).toBeGreaterThan(1);
  });

  it('从文件加载用例并报告错误', () => {
    const dir = tempDir();
    dirs.push(dir);
    const valid = path.join(dir, 'case.yaml');
    fs.writeFileSync(valid, 'id: a\ntitle: b\nsteps:\n  - action: goto\n    path: /\n');
    expect(loadCaseFile(valid).title).toBe('b');
    expect(() => loadCaseFile(path.join(dir, 'missing.yaml'))).toThrow(/不存在/);

    const invalid = path.join(dir, 'invalid.yaml');
    fs.writeFileSync(invalid, 'id: [');
    expect(() => loadCaseFile(invalid)).toThrow(/解析失败/);

    const badShape = path.join(dir, 'bad.yaml');
    fs.writeFileSync(badShape, 'id: a\n');
    expect(() => loadCaseFile(badShape)).toThrow(/校验失败/);
  });
});

describe('case 关联字段与 schema 校验', () => {
  it('拒绝非法 schema、非法 id 与非数组/空值关联字段', () => {
    const wrongSchema = parseCaseDefinition({
      schema: 'aitest/case@2',
      id: 'ok',
      title: 't',
      steps: [{ action: 'goto', path: '/x' }],
    });
    expect(wrongSchema.errors).toContain('schema 必须为 aitest/case@1（或省略）');
    const badId = parseCaseDefinition({
      id: 'bad/id',
      title: 't',
      steps: [{ action: 'goto', path: '/x' }],
    });
    expect(badId.errors.some((item) => item.includes('用例 id 不合法'))).toBe(true);
    const badLinks = parseCaseDefinition({
      id: 'ok',
      title: 't',
      requirement_ids: 'REQ-1',
      steps: [{ id: 's1', action: 'goto', path: '/x', knowledge_refs: ['', 1] }],
    });
    expect(badLinks.errors).toContain('用例 的 requirement_ids 必须是字符串数组');
    expect(badLinks.errors).toContain('步骤 s1 的 knowledge_refs 只能包含非空字符串');
  });
});

describe('case execution', () => {
  it('按步骤、断言与回读执行全部动作', async () => {
    const project = setup();
    const def = definition({
      id: 'all',
      title: '全部动作',
      steps: [
        { id: 'goto', action: 'goto', path: '/login' },
        { id: 'login', action: 'login' },
        {
          id: 'click',
          action: 'click_link',
          text: '示例列表',
          readback: { url_contains: '/app/items' },
        },
        {
          id: 'fill',
          action: 'fill',
          selector: '#q',
          value: 'abc',
          readback: { url_contains: '/app/items' },
        },
        { id: 'visible', action: 'expect_visible', selector: '#table' },
        { id: 'text', action: 'expect_text', selector: '#title', contains: '列表' },
        { id: 'count', action: 'expect_count', selector: '#rows', min: 2 },
        { id: 'url', action: 'expect_url', contains: '/app' },
        {
          id: 'http',
          action: 'http_get',
          path: '/api/items',
          expect: {
            status: 200,
            json_path: '$.items',
            min_length: 2,
            contains: '示例',
            exists: true,
          },
        },
        { id: 'tab', action: 'click', selector: '#tab2', readback: { url_contains: '/app/items' } },
        {
          id: 'area',
          action: 'select',
          selector: '.area',
          text: '选项二',
          option_selector: '[role="option"]',
          readback: { url_contains: '/app/items' },
        },
        { id: 'shot', action: 'screenshot', name: 'final' },
      ],
    });
    const driver = new FakeCaseDriver({
      queries: {
        '#table': { visible: true, text: '', count: 1 },
        '#title': { visible: true, text: '示例列表', count: 1 },
        '#rows': { visible: true, text: '', count: 3 },
      },
      http: {
        '/api/items': {
          status: 200,
          body: { items: [{ name: '示例 A' }, { name: '示例 B' }] },
          raw: '{"items":[{"name":"示例 A"},{"name":"示例 B"}]}',
        },
      },
      clickTargets: { 示例列表: 'http://demo.test/app/items' },
      loginUrl: 'http://demo.test/app',
    });
    const result = await runCase({
      project,
      definition: def,
      caseFile: 'case.yaml',
      driver,
      runId: 'run-1',
    });
    expect(result.status).toBe('passed');
    expect(result.summary.passed).toBe(12);
    expect(result.steps.every((step) => step.status === 'passed')).toBe(true);
    expect(driver.fills).toEqual([{ selector: '#q', value: 'abc' }]);
    expect(result.steps[11]?.evidence).toHaveLength(1);
    expect(result.steps[8]?.readback?.status).toBe(200);
    expect(driver.clicks).toEqual([{ selector: '#tab2', text: undefined }]);
    expect(driver.selections[0]).toMatchObject({
      selector: '.area',
      text: '选项二',
      option_selector: '[role="option"]',
    });
    expect(result.state).toEqual({ value: 'unknown', source: 'unknown' });
    expect(result.environment).toEqual({ id: 'demo-test', base_url: 'http://demo.test' });
    expect(result.version?.tool).toBe(TOOL_VERSION);
    expect(result.resource_hash).toMatchObject({
      algorithm: 'sha256',
      scope: 'snapshot+requests',
    });
    expect((result.resource_hash as { value: string }).value).toMatch(/^[0-9a-f]{64}$/);
  });

  it('断言失败时停止并保留失败截图', async () => {
    const project = setup();
    const def = definition({
      id: 'fail',
      title: '失败',
      steps: [
        { id: 'open', action: 'goto', path: '/login' },
        { id: 'missing', action: 'expect_visible', selector: '#missing', timeout_ms: 0 },
        { id: 'never', action: 'goto', path: '/never' },
      ],
    });
    const driver = new FakeCaseDriver();
    const result = await runCase({
      project,
      definition: def,
      caseFile: 'case.yaml',
      driver,
      runId: 'run',
    });
    expect(result.status).toBe('failed');
    expect(result.steps).toHaveLength(2);
    expect(result.steps[1]?.error?.code).toBe('ASSERTION_FAILED');
    expect(result.steps[1]?.evidence[0]?.path).toContain('failure-missing');
    expect(driver.actions).not.toContain('goto:/never');
  });

  it('回读不一致按失败处理', async () => {
    const project = setup();
    const def = definition({
      id: 'readback',
      title: '回读',
      steps: [
        {
          id: 'open',
          action: 'goto',
          path: '/app',
          timeout_ms: 0,
          readback: { url_contains: '/missing', visible: '#x', text_contains: { selector: '#t', contains: 'y' }, count: { selector: '#c', equals: 9 } },
        },
      ],
    });
    const driver = new FakeCaseDriver({
      queries: {
        '#x': { visible: false, text: '', count: 0 },
        '#t': { visible: true, text: 'no', count: 1 },
        '#c': { visible: true, text: '', count: 1 },
      },
    });
    const result = await runCase({
      project,
      definition: def,
      caseFile: 'c.yaml',
      driver,
      runId: 'run',
    });
    expect(result.status).toBe('failed');
    expect(result.steps[0]?.error?.code).toBe('READBACK_MISMATCH');
    expect(result.steps[0]?.assertions.filter((assertion) => !assertion.passed).length).toBeGreaterThan(0);
  });

  it('按 state_rule 判定运行态', async () => {
    const project = createTestProject({
      mutate: (data) => {
        data.explore.state_rule = { url_regex: '/app', value: 'view' };
      },
    });
    dirs.push(path.dirname(path.dirname(project.dir)));
    const result = await runCase({
      project,
      definition: definition({
        id: 'state',
        title: '判态',
        steps: [{ id: 'open', action: 'goto', path: '/app' }],
      }),
      caseFile: 'c.yaml',
      driver: new FakeCaseDriver(),
      runId: 'run',
    });
    expect(result.state).toEqual({
      value: 'view',
      source: 'project_rule',
      evidence: 'url_regex /app',
    });
  });

  it('拒绝点击写操作链接并给出阻塞原因', async () => {
    const project = setup();
    const def = definition({
      id: 'blocked',
      title: '写操作',
      steps: [{ id: 'del', action: 'click_link', text: 'Delete' }],
    });
    const result = await runCase({
      project,
      definition: def,
      caseFile: 'c.yaml',
      driver: new FakeCaseDriver(),
      runId: 'run',
    });
    expect(result.status).toBe('blocked');
    expect(result.steps[0]?.status).toBe('blocked');
    expect(result.blockers[0]?.code).toBe('BLOCKED');
  });

  it('未启用登录时 login 步骤阻塞', async () => {
    const project = setup(false);
    const def = definition({
      id: 'login',
      title: '登录',
      steps: [{ id: 'login', action: 'login' }],
    });
    const result = await runCase({
      project,
      definition: def,
      caseFile: 'c.yaml',
      driver: new FakeCaseDriver(),
      runId: 'run',
    });
    expect(result.status).toBe('blocked');
    expect(result.steps[0]?.error?.hint).toMatch(/auth set/);
  });

  it('登录凭据缺失时判 blocked(credentials_missing)，不误判失败', async () => {
    const project = setup();
    const def = definition({
      id: 'login-creds',
      title: '凭据缺失',
      steps: [{ id: 'login', action: 'login' }],
    });
    const result = await runCase({
      project,
      definition: def,
      caseFile: 'c.yaml',
      driver: new FakeCaseDriver({
        loginError: needsInputError('环境变量 U 未设置', '设置后重试'),
      }),
      runId: 'run',
    });
    expect(result.status).toBe('blocked');
    expect(result.steps[0]?.status).toBe('blocked');
    expect(result.steps[0]?.error?.code).toBe('credentials_missing');
    expect(result.blockers[0]?.code).toBe('credentials_missing');
    expect(result.blockers[0]?.hint).toBe('设置后重试');
  });

  it('登录本身的阻塞错误按 blocked 透传', async () => {
    const project = setup();
    const result = await runCase({
      project,
      definition: definition({
        id: 'login-blocked',
        title: '登录阻塞',
        steps: [{ id: 'login', action: 'login' }],
      }),
      caseFile: 'c.yaml',
      driver: new FakeCaseDriver({ loginError: blockedError('登录未成功') }),
      runId: 'run',
    });
    expect(result.status).toBe('blocked');
    expect(result.steps[0]?.error?.code).toBe('BLOCKED');
    expect(result.blockers[0]?.code).toBe('BLOCKED');
  });

  it('只读守卫触发时标记阻塞', async () => {
    const project = setup();
    const def = definition({
      id: 'guard',
      title: '守卫',
      steps: [{ id: 'open', action: 'goto', path: '/app' }],
    });
    const driver = new FakeCaseDriver({
      guard: [[{ type: 'ui', detail: '拦截', text: 'Save', at: 't' }]],
    });
    const result = await runCase({
      project,
      definition: def,
      caseFile: 'c.yaml',
      driver,
      runId: 'run',
    });
    expect(result.status).toBe('blocked');
    expect(result.steps[0]?.error?.code).toBe('READ_ONLY_GUARD');
  });

  it('驱动侧只读守卫拒绝时在结果中保留 tool/write_guard 分类', async () => {
    const project = setup();
    class GuardRejectDriver extends FakeCaseDriver {
      override async click(): Promise<string> {
        throw blockedToolError('write_guard', '点击被只读守卫拦截：保存');
      }
    }
    const result = await runCase({
      project,
      definition: definition({
        id: 'guard-driver',
        title: '驱动守卫',
        steps: [{ id: 'save', action: 'click', selector: '#save' }],
      }),
      caseFile: 'c.yaml',
      driver: new GuardRejectDriver(),
      runId: 'run',
    });
    expect(result.status).toBe('blocked');
    expect(result.steps[0]?.error).toMatchObject({
      code: 'BLOCKED',
      category: 'tool',
      reason_code: 'write_guard',
    });
    expect(result.blockers[0]).toMatchObject({
      category: 'tool',
      reason_code: 'write_guard',
    });
  });

  it('动作异常与截图缺失按失败处理', async () => {
    const project = setup();
    const gotoFail = await runCase({
      project,
      definition: definition({
        id: 'goto',
        title: '失败',
        steps: [{ id: 'open', action: 'goto', path: '/x' }],
      }),
      caseFile: 'c.yaml',
      driver: new FakeCaseDriver({ gotoError: '网络错误' }),
      runId: 'run',
    });
    expect(gotoFail.status).toBe('failed');
    expect(gotoFail.steps[0]?.error?.message).toMatch(/网络错误/);

    const shotFail = await runCase({
      project,
      definition: definition({
        id: 'shot',
        title: '截图',
        steps: [{ id: 'shot', action: 'screenshot' }],
      }),
      caseFile: 'c.yaml',
      driver: new FakeCaseDriver({ screenshotError: true }),
      runId: 'run',
    });
    expect(shotFail.status).toBe('failed');
    expect(shotFail.steps[0]?.error?.message).toMatch(/截图未生成/);
  });

  it('HTTP 状态与 JSON 断言失败', async () => {
    const project = setup();
    const def = definition({
      id: 'http',
      title: '接口',
      steps: [
        {
          id: 'api',
          action: 'http_get',
          path: '/api/x',
          expect: { status: 201, json_path: '$.data', equals: 'x', contains: 'y' },
        },
      ],
    });
    const driver = new FakeCaseDriver({
      http: { '/api/x': { status: 500, body: { data: 'z' }, raw: '{"data":"z"}' } },
    });
    const result = await runCase({
      project,
      definition: def,
      caseFile: 'c.yaml',
      driver,
      runId: 'run',
    });
    expect(result.status).toBe('failed');
    expect(result.steps[0]?.assertions.filter((assertion) => !assertion.passed)).toHaveLength(3);
  });

  it('接口请求异常按失败处理', async () => {
    const project = setup();
    const result = await runCase({
      project,
      definition: definition({
        id: 'a',
        title: 'b',
        steps: [{ id: 'api', action: 'http_get', path: '/api' }],
      }),
      caseFile: 'c.yaml',
      driver: new FakeCaseDriver({ httpError: '请求失败' }),
      runId: 'run',
    });
    expect(result.status).toBe('failed');
    expect(result.steps[0]?.error?.message).toMatch(/请求失败/);
  });
});