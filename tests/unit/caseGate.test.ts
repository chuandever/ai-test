import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { runCli } from '../../src/commands/index.js';

import {
  effectiveCaseCapture,
  parseCaseDefinition,
  runCase,
  stepWithoutEvidence,
} from '../../src/core/caseRunner.js';
import {
  checkCase,
  migrateCaseDefinition,
} from '../../src/core/caseWorkflow.js';
import type { CaseDefinition, ExchangeEvidence } from '../../src/types.js';
import {
  FakeCaseDriver,
  cleanup,
  createTestProject,
  tempDir,
} from '../helpers.js';

const dirs: string[] = [];

function project() {
  const created = createTestProject();
  dirs.push(path.dirname(path.dirname(created.dir)));
  return created;
}

function definition(raw: Record<string, unknown>): CaseDefinition {
  const validation = parseCaseDefinition(raw);
  if (!validation.definition) {
    throw new Error(validation.errors.join('; '));
  }
  return validation.definition;
}

function parseErrors(raw: Record<string, unknown>): string[] {
  return parseCaseDefinition(raw).errors;
}

afterEach(() => {
  while (dirs.length > 0) {
    cleanup(dirs.pop() as string);
  }
});

const baseCase = {
  id: 'gate',
  title: '门禁',
  steps: [{ id: 'v', action: 'expect_visible', selector: '#row' }],
};

describe('预期项与数据前提解析', () => {
  it('接受完整声明并可绑定步骤', () => {
    const def = definition({
      ...baseCase,
      expected_items: [
        { id: 'e1', description: '三档图标', criterion: 'machine' },
        {
          id: 'e2',
          description: '视觉舒适',
          criterion: 'manual',
          manual_evidence: {
            confirmed_by: 'tester',
            confirmed_at: '2026-01-01T00:00:00Z',
            evidence: 'review.png',
          },
        },
      ],
      data_preconditions: [
        { id: 'd1', description: '至少三档样本', min_distinct: 3, dimension: '档位' },
      ],
      steps: [
        { id: 'v', action: 'expect_visible', selector: '#row', covers: ['e1'] },
        {
          id: 'd',
          action: 'assert_data_distinct',
          selector: 'tbody td',
          min_distinct: 3,
          data_precondition: 'd1',
        },
      ],
    });
    expect(def.expected_items?.map((item) => item.criterion)).toEqual(['machine', 'manual']);
    expect(def.data_preconditions?.[0]?.min_distinct).toBe(3);
    expect(def.steps[0]?.covers).toEqual(['e1']);
    expect(def.steps[1]?.data_precondition).toBe('d1');
  });

  it('报告预期项的非法声明', () => {
    expect(parseErrors({ ...baseCase, expected_items: 'bad' })).toContain(
      'expected_items 必须是数组',
    );
    const errors = parseErrors({
      ...baseCase,
      expected_items: [
        { id: 'bad/id', description: 'x' },
        { id: 'e1' },
        { id: 'e1', description: 'dup', criterion: 'machine' },
        { id: 'e2', description: 'x', criterion: 'robot' },
        { id: 'e3', description: 'x', criterion: 'manual' },
        { id: 'e4', description: 'x', criterion: 'manual', manual_evidence: {} },
        { id: 'e5', description: 'x', criterion: 'machine', manual_evidence: { confirmed_by: 'a', confirmed_at: 'b' } },
        'bad',
      ],
    });
    expect(errors).toEqual(
      expect.arrayContaining([
        expect.stringContaining('id 不合法'),
        expect.stringContaining('缺少 description'),
        expect.stringContaining('id 重复'),
        expect.stringContaining('criterion 只能是'),
        expect.stringContaining('manual_evidence 需要'),
        expect.stringContaining('不应提供 manual_evidence'),
        expect.stringContaining('必须是对象'),
      ]),
    );
  });

  it('报告数据前提的非法声明', () => {
    expect(parseErrors({ ...baseCase, data_preconditions: {} })).toContain(
      'data_preconditions 必须是数组',
    );
    const errors = parseErrors({
      ...baseCase,
      data_preconditions: [
        { id: 'bad/id', description: 'x' },
        { id: 'd1' },
        { id: 'd1', description: 'dup' },
        { id: 'd2', description: 'x', min_distinct: 1 },
        'bad',
      ],
    });
    expect(errors).toEqual(
      expect.arrayContaining([
        expect.stringContaining('id 不合法'),
        expect.stringContaining('缺少 description'),
        expect.stringContaining('id 重复'),
        expect.stringContaining('min_distinct 必须是'),
        expect.stringContaining('必须是对象'),
      ]),
    );
  });

  it('校验步骤对预期项与数据前提的引用', () => {
    const errors = parseErrors({
      ...baseCase,
      expected_items: [{ id: 'e1', description: 'x' }],
      data_preconditions: [{ id: 'd1', description: 'x' }],
      steps: [
        { id: 'v', action: 'expect_visible', selector: '#row', covers: ['e2'] },
        { id: 'c', action: 'click', selector: '#b', data_precondition: 'd1' },
        {
          id: 'd',
          action: 'assert_data_distinct',
          selector: 'td',
          min_distinct: 2,
          data_precondition: 'd2',
        },
      ],
    });
    expect(errors).toEqual(
      expect.arrayContaining([
        '步骤 v 的 covers 引用了不存在的预期项：e2',
        '步骤 c 绑定 data_precondition 时必须同时声明 data_probe',
        '步骤 d 的 data_precondition 引用了不存在的数据前提：d2',
      ]),
    );
    expect(
      parseErrors({
        ...baseCase,
        steps: [{ id: 'd', action: 'assert_data_distinct', min_distinct: 1, selector: '' }],
      }),
    ).toEqual(
      expect.arrayContaining([
        '步骤 d 需要 selector',
        '步骤 d 的 min_distinct 必须是不小于 2 的整数',
      ]),
    );
  });

  it('校验捕获声明与响应步骤', () => {
    expect(parseErrors({ ...baseCase, capture: 'bad' })).toContain('capture 必须是对象');
    const errors = parseErrors({
      ...baseCase,
      capture: {
        response: 'sometimes',
        max_body_bytes: -1,
        interfaces: [
          { id: 'bad/id' },
          { id: 'i1' },
          { id: 'i1', url_contains: '/a' },
          { id: 'i2', url_regex: '[' },
          'bad',
        ],
      },
    });
    expect(errors).toEqual(
      expect.arrayContaining([
        'capture.response 只能是 declared、all 或 none',
        'capture.max_body_bytes 必须是正数',
        expect.stringContaining('id 不合法'),
        'capture 接口 i1 需要 url_contains、url_equals 或 url_regex 之一',
        'capture.interfaces 的 id 重复：i1',
        expect.stringContaining('url_regex 不合法'),
        'capture.interfaces[4] 必须是对象',
      ]),
    );
    expect(
      parseErrors({
        ...baseCase,
        capture: { response: 'declared', interfaces: [] },
      }),
    ).toContain('capture.response=declared 时必须在 capture.interfaces 中声明至少一个接口');
    expect(
      parseErrors({
        ...baseCase,
        capture: { interfaces: [{ id: 'i1', url_contains: '/a' }] },
        steps: [
          {
            id: 'w',
            action: 'wait_for_response',
            interface: 'i2',
          },
        ],
      }),
    ).toContain('步骤 w 引用了未在 capture.interfaces 声明的接口：i2');
  });

  it('校验响应步骤的匹配器与 expect', () => {
    const errors = parseErrors({
      ...baseCase,
      steps: [
        { id: 'w1', action: 'wait_for_response' },
        { id: 'w2', action: 'expect_response', url_regex: '[' },
        { id: 'w3', action: 'expect_response', url_contains: '/a', expect: 'bad' },
      ],
    });
    expect(errors).toEqual(
      expect.arrayContaining([
        '步骤 w1 需要 interface、url_contains、url_equals 或 url_regex 之一',
        expect.stringContaining('url_regex 不合法'),
        '步骤 w3 的 expect 必须是对象',
      ]),
    );
  });

  it('未声明 capture 时沿用项目默认捕获范围', () => {
    const loaded = project();
    expect(effectiveCaseCapture(loaded, definition(baseCase))).toEqual({
      response: 'declared',
      max_body_bytes: 256 * 1024,
      interfaces: [],
    });
    loaded.data.network.capture = { response: 'all', max_body_bytes: 1024 };
    expect(effectiveCaseCapture(loaded, definition(baseCase)).response).toBe('all');
  });
});

describe('严格判定校验', () => {
  it('预期项未覆盖、绑定的步骤无证据、人工项缺确认都报错', () => {
    const loaded = project();
    const def = definition({
      ...baseCase,
      expected_items: [
        { id: 'e1', description: '未覆盖' },
        { id: 'e2', description: '只点击', step_ids: ['c'] },
        { id: 'e3', description: '人工项', criterion: 'manual' },
      ],
      steps: [
        { id: 'v', action: 'expect_visible', selector: '#row' },
        { id: 'c', action: 'click', selector: '#b' },
      ],
    });
    const result = checkCase(loaded, def, { requireAssertion: true });
    expect(result.errors.map((item) => item.code)).toEqual(
      expect.arrayContaining([
        'EXPECTED_ITEM_UNCOVERED',
        'EXPECTED_ITEM_WITHOUT_EVIDENCE',
        'MANUAL_EVIDENCE_MISSING',
        'STEP_WITHOUT_EXPECTATION',
      ]),
    );
  });

  it('人工项有确认记录时通过；迁移模式把错误降为警告', () => {
    const loaded = project();
    const def = definition({
      ...baseCase,
      expected_items: [
        {
          id: 'e1',
          description: '人工项',
          criterion: 'manual',
          manual_evidence: { confirmed_by: 'tester', confirmed_at: '2026-01-01' },
        },
        { id: 'e2', description: '未覆盖' },
      ],
    });
    const strict = checkCase(loaded, def, { requireAssertion: true });
    expect(strict.errors.map((item) => item.code)).toContain('EXPECTED_ITEM_UNCOVERED');
    expect(strict.errors.map((item) => item.code)).not.toContain('MANUAL_EVIDENCE_MISSING');
    const lenient = checkCase(loaded, def, { requireAssertion: true, strict: false });
    expect(lenient.errors).toEqual([]);
    expect(lenient.warnings.map((item) => item.code)).toEqual(
      expect.arrayContaining(['EXPECTED_ITEM_UNCOVERED']),
    );
  });

  it('数据前提必须被探测且阈值不能低于声明', () => {
    const loaded = project();
    const def = definition({
      ...baseCase,
      data_preconditions: [
        { id: 'd1', description: '未探测', min_distinct: 3 },
        { id: 'd2', description: '阈值过低', min_distinct: 3 },
      ],
      steps: [
        { id: 'v', action: 'expect_visible', selector: '#row' },
        {
          id: 'd',
          action: 'assert_data_distinct',
          selector: 'td',
          min_distinct: 2,
          data_precondition: 'd2',
        },
      ],
    });
    const result = checkCase(loaded, def, { requireAssertion: true });
    expect(result.errors.map((item) => item.code)).toEqual(
      expect.arrayContaining(['DATA_PRECONDITION_UNPROBED', 'DATA_PRECONDITION_MISMATCH']),
    );
  });

  it('响应步骤按捕获范围校验', () => {
    const loaded = project();
    const disabled = definition({
      ...baseCase,
      capture: { response: 'none', interfaces: [] },
      steps: [
        { id: 'v', action: 'expect_visible', selector: '#row' },
        { id: 'w', action: 'wait_for_response', url_contains: '/api' },
      ],
    });
    expect(checkCase(loaded, disabled, { requireAssertion: true }).errors.map((i) => i.code)).toContain(
      'CAPTURE_DISABLED',
    );

    const inline = definition({
      ...baseCase,
      capture: {
        response: 'declared',
        interfaces: [{ id: 'items', url_contains: '/api/items' }],
      },
      steps: [
        { id: 'v', action: 'expect_visible', selector: '#row' },
        { id: 'w', action: 'wait_for_response', url_contains: '/api/items' },
      ],
    });
    expect(checkCase(loaded, inline, { requireAssertion: true }).errors).toEqual([]);

    const undeclared = definition({
      ...baseCase,
      capture: {
        response: 'declared',
        interfaces: [{ id: 'items', url_contains: '/api/items' }],
      },
      steps: [
        { id: 'v', action: 'expect_visible', selector: '#row' },
        { id: 'w', action: 'wait_for_response', url_contains: '/api/other' },
      ],
    });
    expect(
      checkCase(loaded, undeclared, { requireAssertion: true }).errors.map((i) => i.code),
    ).toContain('CAPTURE_INTERFACE_UNDECLARED');

    const declaredInterface = definition({
      ...baseCase,
      capture: {
        response: 'declared',
        interfaces: [{ id: 'items', url_contains: '/api/items' }],
      },
      steps: [
        { id: 'v', action: 'expect_visible', selector: '#row' },
        { id: 'w', action: 'wait_for_response', interface: 'items' },
      ],
    });
    expect(
      checkCase(loaded, declaredInterface, { requireAssertion: true }).errors.map((i) => i.code),
    ).not.toContain('CAPTURE_INTERFACE_UNDECLARED');
  });
});

describe('运行结果门禁', () => {
  it('严格模式下未覆盖预期项时强制 blocked', async () => {
    const loaded = project();
    const def = definition({
      ...baseCase,
      expected_items: [{ id: 'e1', description: '缺证据' }],
    });
    const result = await runCase({
      project: loaded,
      definition: def,
      caseFile: 'c.yaml',
      driver: new FakeCaseDriver({
        queries: { '#row': { visible: true, text: '', count: 1 } },
      }),
      runId: 'run',
    });
    expect(result.status).toBe('blocked');
    expect(result.verification).toMatchObject({
      mode: 'strict',
      forced_status: true,
      expected_coverage: { total: 1, covered: 0, uncovered: ['e1'] },
    });
    expect(result.blockers.map((item) => item.message).join(' ')).toContain(
      'expected_item_uncovered',
    );
  });

  it('覆盖预期项后正常通过', async () => {
    const loaded = project();
    const def = definition({
      ...baseCase,
      expected_items: [{ id: 'e1', description: '列表可见' }],
      steps: [{ id: 'v', action: 'expect_visible', selector: '#row', covers: ['e1'] }],
    });
    const result = await runCase({
      project: loaded,
      definition: def,
      caseFile: 'c.yaml',
      driver: new FakeCaseDriver({
        queries: { '#row': { visible: true, text: '', count: 1 } },
      }),
      runId: 'run',
    });
    expect(result.status).toBe('passed');
    expect(result.verification?.expected_coverage).toEqual({
      total: 1,
      covered: 1,
      uncovered: [],
    });
  });

  it('迁移模式只记录警告，不改变通过', async () => {
    const loaded = project();
    const def = definition({
      ...baseCase,
      expected_items: [{ id: 'e1', description: '历史用例未覆盖' }],
    });
    const result = await runCase({
      project: loaded,
      definition: def,
      caseFile: 'c.yaml',
      driver: new FakeCaseDriver({
        queries: { '#row': { visible: true, text: '', count: 1 } },
      }),
      runId: 'run',
      strict: false,
    });
    expect(result.status).toBe('passed');
    expect(result.verification?.mode).toBe('lenient');
    expect(result.verification?.warnings.join(' ')).toContain('e1');
  });

  it('通过的步骤缺断言/回读时不能判通过', async () => {
    const loaded = project();
    const def = definition({
      ...baseCase,
      steps: [
        { id: 'v', action: 'expect_visible', selector: '#row' },
        { id: 'c', action: 'click', selector: '#tab' },
      ],
    });
    const result = await runCase({
      project: loaded,
      definition: def,
      caseFile: 'c.yaml',
      driver: new FakeCaseDriver({
        queries: { '#row': { visible: true, text: '', count: 1 } },
      }),
      runId: 'run',
    });
    expect(result.status).toBe('blocked');
    expect(result.verification?.evidence_gaps).toEqual(['c']);
    expect(result.blockers.map((item) => item.message).join(' ')).toContain('evidence_insufficient');
  });

  it('人工预期项缺确认记录时判 blocked:tool', async () => {
    const loaded = project();
    const def = definition({
      ...baseCase,
      expected_items: [{ id: 'e1', description: '视觉舒适', criterion: 'manual' }],
    });
    const result = await runCase({
      project: loaded,
      definition: def,
      caseFile: 'c.yaml',
      driver: new FakeCaseDriver({
        queries: { '#row': { visible: true, text: '', count: 1 } },
      }),
      runId: 'run',
    });
    expect(result.status).toBe('blocked');
    expect(result.blockers.map((item) => item.message).join(' ')).toContain(
      'manual_verification_required',
    );
  });

  it('人工预期项有确认记录时通过', async () => {
    const loaded = project();
    const def = definition({
      ...baseCase,
      expected_items: [
        {
          id: 'e1',
          description: '视觉舒适',
          criterion: 'manual',
          manual_evidence: { confirmed_by: 'tester', confirmed_at: '2026-01-01' },
        },
      ],
    });
    const result = await runCase({
      project: loaded,
      definition: def,
      caseFile: 'c.yaml',
      driver: new FakeCaseDriver({
        queries: { '#row': { visible: true, text: '', count: 1 } },
      }),
      runId: 'run',
    });
    expect(result.status).toBe('passed');
    expect(result.verification?.expected_coverage.covered).toBe(1);
  });
});

describe('数据区分力与响应捕获动作', () => {
  it('assert_data_distinct 达标通过，不足判 blocked:data', async () => {
    const loaded = project();
    const def = definition({
      ...baseCase,
      steps: [
        {
          id: 'd',
          action: 'assert_data_distinct',
          selector: 'tbody td.vendor',
          min_distinct: 2,
        },
      ],
    });
    const ok = await runCase({
      project: loaded,
      definition: def,
      caseFile: 'c.yaml',
      driver: new FakeCaseDriver({
        texts: { 'tbody td.vendor': ['甲', '乙', '甲'] },
      }),
      runId: 'run',
    });
    expect(ok.status).toBe('passed');

    const blocked = await runCase({
      project: loaded,
      definition: def,
      caseFile: 'c.yaml',
      driver: new FakeCaseDriver({
        texts: { 'tbody td.vendor': ['甲', '甲'] },
      }),
      runId: 'run',
    });
    expect(blocked.status).toBe('blocked');
    expect(blocked.steps[0]?.error?.code).toBe('blocked:data');
    expect(blocked.blockers[0]?.code).toBe('blocked:data');
  });

  const exchange: ExchangeEvidence = {
    id: 'net-1',
    interfaces: ['items'],
    method: 'GET',
    url: 'http://demo.test/api/items',
    status: 200,
    content_type: 'application/json',
    size: 20,
    body_sha256: 'abc',
    body_preview: '{"items":[1,2]}',
    body: { items: [1, 2] },
    at: '2026-01-01T00:00:00.000Z',
  };

  it('wait_for_response 命中后按 expect 断言', async () => {
    const loaded = project();
    const def = definition({
      ...baseCase,
      steps: [
        { id: 'w', action: 'wait_for_response', interface: 'items', expect: { status: 200, json_path: '$.items', min_length: 2 } },
      ],
    });
    const result = await runCase({
      project: loaded,
      definition: def,
      caseFile: 'c.yaml',
      driver: new FakeCaseDriver({ responses: [exchange] }),
      runId: 'run',
    });
    expect(result.status).toBe('passed');
    expect(result.steps[0]?.readback?.response).toMatchObject({
      status: 200,
      body_sha256: 'abc',
    });
  });

  it('wait_for_response 未命中判失败', async () => {
    const loaded = project();
    const def = definition({
      ...baseCase,
      steps: [{ id: 'w', action: 'wait_for_response', url_contains: '/api/items' }],
    });
    const result = await runCase({
      project: loaded,
      definition: def,
      caseFile: 'c.yaml',
      driver: new FakeCaseDriver(),
      runId: 'run',
    });
    expect(result.status).toBe('failed');
    expect(result.steps[0]?.error?.message).toContain('未在超时内捕获到匹配响应');
  });

  it('expect_response 使用已捕获响应，缺失时失败', async () => {
    const loaded = project();
    const def = definition({
      ...baseCase,
      steps: [{ id: 'w', action: 'expect_response', interface: 'items', expect: { json_path: '$.items' } }],
    });
    const ok = await runCase({
      project: loaded,
      definition: def,
      caseFile: 'c.yaml',
      driver: new FakeCaseDriver({ responses: [exchange] }),
      runId: 'run',
    });
    expect(ok.status).toBe('passed');

    const failed = await runCase({
      project: loaded,
      definition: def,
      caseFile: 'c.yaml',
      driver: new FakeCaseDriver(),
      runId: 'run',
    });
    expect(failed.status).toBe('failed');
    expect(failed.steps[0]?.error?.message).toContain('没有可核对的响应');
  });

  it('响应体不可用或路径不匹配时断言失败', async () => {
    const loaded = project();
    const def = definition({
      ...baseCase,
      steps: [{ id: 'w', action: 'wait_for_response', interface: 'items', expect: { json_path: '$.items' } }],
    });
    const result = await runCase({
      project: loaded,
      definition: def,
      caseFile: 'c.yaml',
      driver: new FakeCaseDriver({
        responses: [{ ...exchange, body: undefined, body_omitted: 'non_json' }],
      }),
      runId: 'run',
    });
    expect(result.status).toBe('failed');
    expect(result.steps[0]?.assertions[1]?.kind).toBe('responseBody');
  });

  it('失败步骤自动附带控制台错误', async () => {
    const loaded = project();
    const def = definition({
      ...baseCase,
      steps: [{ id: 'v', action: 'expect_visible', selector: '#missing' }],
    });
    const result = await runCase({
      project: loaded,
      definition: def,
      caseFile: 'c.yaml',
      driver: new FakeCaseDriver({
        console: [{ level: 'error', text: 'boom', at: '2026-01-01T00:00:00.000Z' }],
      }),
      runId: 'run',
    });
    expect(result.status).toBe('failed');
    expect(result.console_errors).toHaveLength(1);
    expect(result.steps[0]?.readback?.console_errors).toEqual(['boom']);
  });
});

describe('历史用例迁移', () => {
  it('为有断言/回读的步骤生成草稿并列出缺证据步骤', () => {
    const def = definition({
      ...baseCase,
      steps: [
        { id: 'v', action: 'expect_visible', selector: '#row' },
        { id: 'c', action: 'click', selector: '#tab' },
        { id: 't', action: 'expect_text', selector: '#title', contains: '列表' },
      ],
    });
    const migrated = migrateCaseDefinition(def);
    expect(migrated.mapped).toBe(2);
    expect(migrated.definition.expected_items?.map((item) => item.id)).toEqual(['e1', 'e2']);
    expect(migrated.definition.steps[0]?.covers).toEqual(['e1']);
    expect(migrated.definition.steps[2]?.covers).toEqual(['e2']);
    expect(migrated.stepsWithoutEvidence).toEqual([]);
    expect(checkCase(project(), migrated.definition, { requireAssertion: true }).errors).toEqual([]);
  });

  it('已有预期项时拒绝重复迁移', () => {
    const def = definition({
      ...baseCase,
      expected_items: [{ id: 'e1', description: 'x' }],
    });
    expect(() => migrateCaseDefinition(def)).toThrow(/已包含 expected_items/);
  });
});
describe('case CLI 迁移与迁移模式', () => {
  function harness() {
    const root = tempDir('aitest-case-cli-');
    dirs.push(root);
    const work = path.join(root, 'work');
    const home = path.join(root, 'home');
    fs.mkdirSync(work, { recursive: true });
    let outLines: string[] = [];
    return {
      root,
      work,
      out: () => outLines.join('\n'),
      run: async (args: string[], cwd = work) => {
        outLines = [];
        return runCli(args, {
          cwd,
          home,
          out: (line) => outLines.push(line ?? ''),
          err: () => undefined,
        });
      },
    };
  }

  const legacyCase = [
    'schema: aitest/case@1',
    'id: legacy-case',
    'title: 历史用例',
    'steps:',
    '  - id: open',
    '    action: goto',
    '    path: /app',
    '  - id: visible',
    '    action: expect_visible',
    '    selector: "#list"',
    '  - id: click',
    '    action: click',
    '    selector: "#tab"',
  ].join('\n');

  it('case migrate 生成草稿，重复输出被拒绝', async () => {
    const h = harness();
    const source = path.join(h.work, 'legacy.yaml');
    fs.writeFileSync(source, legacyCase, 'utf8');
    expect(await h.run(['case', 'migrate', source, '--json'])).toBe(0);
    expect(h.out()).toContain('"status": "ok"');
    const out = path.join(h.work, 'legacy-case.migrated.yaml');
    expect(fs.existsSync(out)).toBe(true);
    const migrated = fs.readFileSync(out, 'utf8');
    expect(migrated).toContain('expected_items');
    expect(migrated).toContain('covers:');
    const parsed = (await import('yaml')).default.parse(migrated) as {
      migration?: { status?: string; source_file?: string };
    };
    expect(parsed.migration?.status).toBe('draft');
    expect(parsed.migration?.source_file).toBe('legacy.yaml');

    expect(await h.run(['case', 'migrate', source, '--json'])).toBe(1);
  });

  it('case validate 默认严格，--lenient 放宽证据门禁', async () => {
    const h = harness();
    expect(
      await h.run(['init', 'demo', '--base-url', 'http://127.0.0.1:4173', '--json']),
    ).toBe(0);
    const projectDir = (JSON.parse(h.out()) as { project: { path: string } }).project.path;
    const caseFile = path.join(projectDir, 'cases', 'draft', 'legacy.yaml');
    fs.mkdirSync(path.dirname(caseFile), { recursive: true });
    fs.writeFileSync(caseFile, legacyCase, 'utf8');
    expect(await h.run(['case', 'validate', caseFile, '--json'], projectDir)).toBe(1);
    expect(await h.run(['case', 'validate', caseFile, '--lenient', '--json'], projectDir)).toBe(0);
    expect(h.out()).toContain('"errors": []');
  });
});

describe('捕获接口匹配的内联地址规则', () => {
  function codesFor(
    interfaces: Array<Record<string, unknown>>,
    step: Record<string, unknown>,
    response = 'declared',
  ): string[] {
    const loaded = project();
    const def = definition({
      ...baseCase,
      capture: { response, interfaces },
      steps: [
        { id: 'v', action: 'expect_visible', selector: '#row' },
        { id: 'w', action: 'wait_for_response', ...step },
      ],
    });
    return checkCase(loaded, def, { requireAssertion: true }).errors.map((item) => item.code);
  }

  it('等于/包含/正则与方法各自的匹配与不匹配分支', () => {
    expect(
      codesFor([{ id: 'i', url_equals: '/api/x' }], { url_equals: '/api/x' }),
    ).not.toContain('CAPTURE_INTERFACE_UNDECLARED');
    expect(
      codesFor([{ id: 'i', url_equals: '/api/x' }], { url_equals: '/api/y' }),
    ).toContain('CAPTURE_INTERFACE_UNDECLARED');
    expect(
      codesFor([{ id: 'i', url_contains: '/api/x' }], { url_equals: 'http://demo/api/x?p=1' }),
    ).not.toContain('CAPTURE_INTERFACE_UNDECLARED');
    expect(
      codesFor([{ id: 'i', url_contains: '/api/x' }], { url_regex: '/api/.*' }),
    ).toContain('CAPTURE_INTERFACE_UNDECLARED');
    expect(
      codesFor([{ id: 'i', url_regex: '/items$' }], { url_regex: '/items$' }),
    ).not.toContain('CAPTURE_INTERFACE_UNDECLARED');
    expect(
      codesFor([{ id: 'i', url_regex: '/items$' }], { url_contains: '/api/items' }),
    ).not.toContain('CAPTURE_INTERFACE_UNDECLARED');
    expect(
      codesFor([{ id: 'i', url_contains: '/api/x', method: 'GET' }], {
        url_contains: '/api/x',
        method: 'POST',
      }),
    ).toContain('CAPTURE_INTERFACE_UNDECLARED');
    expect(
      codesFor([{ id: 'i', url_contains: '/api/x' }], { url_contains: '/api/y' }),
    ).toContain('CAPTURE_INTERFACE_UNDECLARED');
  });

  it('capture.response=all 时不要求声明接口', () => {
    expect(
      codesFor([], { url_contains: '/api/anything' }, 'all'),
    ).not.toContain('CAPTURE_INTERFACE_UNDECLARED');
  });
});

describe('数据探针与迁移标记的解析边界', () => {
  it('拒绝把 data_probe 用在非筛选动作或缺少字段', () => {
    expect(
      parseErrors({
        ...baseCase,
        steps: [
          {
            id: 'g',
            action: 'goto',
            path: '/x',
            data_probe: { value: 'a', value_selector: 'td', row_selector: 'tr' },
          },
        ],
      }),
    ).toEqual(
      expect.arrayContaining([
        '步骤 g 的 data_probe 只能用于 select、choose 或 click',
        '步骤 g 的 data_probe 必须同时声明 data_precondition',
      ]),
    );
    expect(
      parseErrors({
        ...baseCase,
        data_preconditions: [{ id: 'd', description: 'x' }],
        steps: [
          {
            id: 's',
            action: 'select',
            selector: '#s',
            value: 'a',
            data_precondition: 'd',
            data_probe: 'bad',
          },
        ],
      }),
    ).toContain('步骤 s 的 data_probe 必须是对象');
    expect(
      parseErrors({
        ...baseCase,
        data_preconditions: [{ id: 'd', description: 'x' }],
        steps: [
          {
            id: 's',
            action: 'select',
            selector: '#s',
            value: 'a',
            data_precondition: 'd',
            data_probe: { value: '', value_selector: '', row_selector: '', min_distinct: 1 },
          },
        ],
      }),
    ).toEqual(
      expect.arrayContaining([
        '步骤 s 的 data_probe.value 必须是非空字符串',
        '步骤 s 的 data_probe.value_selector 必须是非空字符串',
        '步骤 s 的 data_probe.row_selector 必须是非空字符串',
        '步骤 s 的 data_probe.min_distinct 必须是不小于 2 的整数',
      ]),
    );
  });

  it('拒绝 data_probe 与 data_precondition 的错误组合', () => {
    expect(
      parseErrors({
        ...baseCase,
        data_preconditions: [{ id: 'd', description: 'x' }],
        steps: [
          {
            id: 'a',
            action: 'assert_data_distinct',
            selector: 'td',
            min_distinct: 2,
            data_precondition: 'd',
            data_probe: { value: 'a', value_selector: 'td', row_selector: 'tr' },
          },
        ],
      }),
    ).toContain('步骤 a 的 data_probe 不能用于 assert_data_distinct');
    expect(
      parseErrors({
        ...baseCase,
        data_preconditions: [{ id: 'd', description: 'x' }],
        steps: [{ id: 'g', action: 'goto', path: '/x', data_precondition: 'd' }],
      }),
    ).toContain(
      '步骤 g 的 data_precondition 只能用于 assert_data_distinct、select、choose 或 click',
    );
  });

  it('校验迁移标记的机器可读字段', () => {
    expect(parseErrors({ ...baseCase, migration: 'bad' })).toContain('migration 必须是对象');
    expect(
      parseErrors({
        ...baseCase,
        migration: { schema: 'x', status: 'final' },
      }),
    ).toEqual(
      expect.arrayContaining([
        'migration.schema 必须为 aitest/case-migration@1',
        'migration.status 只能为 draft',
        'migration.generated_at 必须是非空字符串',
        'migration.generated_by 必须是非空字符串',
        'migration.source_file 必须是非空字符串',
        'migration.source_sha256 必须是非空字符串',
      ]),
    );
  });

  it('非交互且无观测的未知动作按缺证据处理', () => {
    expect(stepWithoutEvidence([{ id: 'x', action: 'custom' }], 0)).toBe(true);
  });
});
