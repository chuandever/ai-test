import fs from 'node:fs';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { loadCaseFile, parseCaseDefinition, runCase } from '../../src/core/caseRunner.js';
import { NetworkRecorder } from '../../src/core/networkCapture.js';
import type { CaseDefinition, LoadedProject } from '../../src/types.js';
import { cleanup, createTestProject, FakeCaseDriver } from '../helpers.js';

const dirs: string[] = [];

function project(options: { manifest?: string; mutate?: (data: LoadedProject['data']) => void } = {}): LoadedProject {
  const created = createTestProject({ baseUrl: 'http://demo.test', mutate: options.mutate });
  dirs.push(path.dirname(path.dirname(created.dir)));
  if (options.manifest !== undefined) {
    const file = path.join(created.dir, 'data', 'accounts.yaml');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, options.manifest, 'utf8');
  }
  return created;
}

afterEach(() => {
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

async function execute(
  raw: Record<string, unknown>,
  driverOptions: ConstructorParameters<typeof FakeCaseDriver>[0] = {},
  options: { project?: LoadedProject; env?: NodeJS.ProcessEnv } = {},
) {
  const target = options.project ?? project();
  const driver = new FakeCaseDriver(driverOptions);
  const result = await runCase({
    project: target,
    definition: definition(raw),
    caseFile: 'case.yaml',
    driver,
    runId: 'rework-v060',
    env: options.env ?? {},
  });
  return { result, driver, project: target };
}

describe('能力声明与前置收口', () => {
  it('声明未实现能力时整条用例收口为 capability_missing，且不执行任何步骤', async () => {
    const { result, driver } = await execute({
      id: 'c4',
      title: '能力缺失',
      requires: ['cross_source_compare'],
      steps: [
        { id: 'open', action: 'goto', path: '/' },
        { id: 'rows', action: 'expect_count', selector: '.row', min: 1 },
      ],
    });
    expect(result.status).toBe('blocked');
    expect(result.steps).toHaveLength(1);
    expect(result.steps[0].id).toBe('preflight');
    expect(result.blockers[0]).toMatchObject({
      category: 'tool',
      reason_code: 'capability_missing:cross_source_compare',
    });
    expect(result.steps[0].readback).toMatchObject({
      case_id: 'c4',
      missing_capabilities: ['cross_source_compare'],
    });
    expect(driver.actions).toEqual([]);
  });

  it('已实现能力不触发收口', async () => {
    const { result } = await execute({
      id: 'c4-ok',
      title: '能力已具备',
      requires: ['cell_series_read'],
      steps: [
        {
          id: 'series',
          action: 'assert_series_order',
          selector: '.val',
          order: 'desc',
        },
      ],
    }, {
      series: {
        rows: [
          { index: 1, page: 1, raw: '3' },
          { index: 2, page: 1, raw: '1' },
        ],
        pages: 1,
        rows_per_page: [2],
      },
    });
    expect(result.status).toBe('passed');
  });

  it('requires 出现未登记能力时校验失败', () => {
    const parsed = parseCaseDefinition({
      id: 'bad',
      title: 'bad',
      requires: ['unknown_capability'],
      steps: [{ action: 'goto', path: '/' }],
    });
    expect(parsed.errors.join('；')).toMatch(/未登记能力/);
  });
});

describe('阶段外写声明', () => {
  it('write: true 在只读轮判定为 out_of_phase_write，且不发出任何动作', async () => {
    const { result, driver } = await execute({
      id: 'c5',
      title: '写用例',
      write: true,
      steps: [
        { id: 'open', action: 'goto', path: '/' },
        { id: 'save', action: 'click', selector: '#save', write: true },
      ],
    });
    expect(result.status).toBe('blocked');
    expect(result.blockers[0]).toMatchObject({
      category: 'tool',
      reason_code: 'out_of_phase_write',
    });
    expect(result.steps[0].readback).toMatchObject({
      case_id: 'c5',
      first_write_step: 'save',
    });
    expect(driver.actions).toEqual([]);
    expect(result.case?.read_only).toBe(false);
  });

  it('步骤级 write: true 也能在只读轮收口', async () => {
    const { result, driver } = await execute({
      id: 'c5-step',
      title: '步骤写',
      steps: [
        { id: 'open', action: 'goto', path: '/' },
        { id: 'submit', action: 'click', selector: '#submit', write: true },
      ],
    });
    expect(result.status).toBe('blocked');
    expect(result.blockers[0].reason_code).toBe('out_of_phase_write');
    expect(result.steps[0].readback).toMatchObject({ first_write_step: 'submit' });
    expect(driver.actions).toEqual([]);
  });

  it('read_only: false 未同时声明写阶段时校验失败', () => {
    const parsed = parseCaseDefinition({
      id: 'bad',
      title: 'bad',
      read_only: false,
      steps: [{ action: 'goto', path: '/' }],
    });
    expect(parsed.errors.join('；')).toMatch(/write: true 或 phase: 2/);
  });

  it('phase: 2 与 read_only: true 冲突', () => {
    const parsed = parseCaseDefinition({
      id: 'bad',
      title: 'bad',
      phase: 2,
      read_only: true,
      steps: [{ action: 'goto', path: '/' }],
    });
    expect(parsed.errors.join('；')).toMatch(/冲突/);
  });
});

describe('数据门禁子码', () => {
  it('全空取值归入 data_not_backfilled', async () => {
    const { result } = await execute({
      id: 'c6-empty',
      title: '未回填',
      steps: [
        {
          id: 'distinct',
          action: 'assert_data_distinct',
          selector: 'td.aging',
          min_distinct: 2,
        },
      ],
    }, { texts: { 'td.aging': ['-', '-', ''] } });
    expect(result.status).toBe('blocked');
    expect(result.blockers[0]).toMatchObject({
      category: 'data',
      reason_code: 'data_not_backfilled',
    });
  });

  it('单一取值归入 data_not_distinct', async () => {
    const { result } = await execute({
      id: 'c6-distinct',
      title: '无区分力',
      steps: [
        {
          id: 'distinct',
          action: 'assert_data_distinct',
          selector: 'td.vendor',
          min_distinct: 2,
        },
      ],
    }, { texts: { 'td.vendor': ['施耐德', '施耐德'] } });
    expect(result.blockers[0]).toMatchObject({
      category: 'data',
      reason_code: 'data_not_distinct',
    });
  });

  it('档位不足产出 data_missing_tier 并记录缺失档位', async () => {
    const { result } = await execute({
      id: 'c6-tier',
      title: '档位不足',
      steps: [
        {
          id: 'tiers',
          action: 'assert_data_distinct',
          selector: 'td.conf',
          min_distinct: 3,
          data_gate: 'missing_tier',
          tiers: ['高', '中', '低'],
        },
      ],
    }, { texts: { 'td.conf': ['高', '低', '高'] } });
    expect(result.status).toBe('blocked');
    expect(result.blockers[0]).toMatchObject({
      category: 'data',
      reason_code: 'data_missing_tier',
    });
    expect(result.steps[0].readback).toMatchObject({ missing_tiers: ['中'] });
  });

  it('样本阈值不足产出 data_missing_threshold', async () => {
    const { result } = await execute({
      id: 'c6-threshold',
      title: '阈值不足',
      steps: [
        {
          id: 'threshold',
          action: 'assert_data_distinct',
          selector: 'td.aging',
          min_distinct: 3,
          data_gate: 'missing_threshold',
        },
      ],
    }, { texts: { 'td.aging': ['1', '1', '2'] } });
    expect(result.blockers[0].reason_code).toBe('data_missing_threshold');
  });

  it('筛选取值无区分力与阈值不足使用不同子码', async () => {
    const { result } = await execute({
      id: 'c6-probe',
      title: '筛选探针',
      steps: [
        {
          id: 'vendor',
          action: 'select',
          selector: '#vendor',
          text: '厂家A',
          data_precondition: 'p1',
          data_probe: {
            value: '厂家A',
            value_selector: 'td.vendor',
            row_selector: 'tr.row',
          },
        },
      ],
      data_preconditions: [{ id: 'p1', description: '厂家可区分' }],
    }, {
      texts: {
        'td.vendor': ['厂家A', '厂家A'],
        'tr.row': ['r1', 'r2'],
      },
    });
    expect(result.blockers[0]).toMatchObject({
      category: 'data',
      reason_code: 'data_not_distinct',
    });
  });
});

describe('账号来源与数据清单', () => {
  const authSteps = [
    {
      id: 'auth',
      action: 'auth_prompt',
      username_selector: '#u',
      password_selector: '#p',
      submit_selector: '#s',
      username_ref: 'data:negative-user#username',
      password_ref: 'data:negative-user#password',
    },
  ];

  it('清单缺少角色时产出 data/data_missing_account', async () => {
    const target = project({ manifest: 'accounts:\n  admin:\n    username_ref: env:A\n    password_ref: env:B\n' });
    const { result } = await execute({ id: 'c7', title: '缺账号', steps: authSteps }, {}, { project: target });
    expect(result.status).toBe('blocked');
    expect(result.blockers[0]).toMatchObject({
      category: 'data',
      reason_code: 'data_missing_account',
    });
  });

  it('env 未配置时仍为 environment/credentials_missing', async () => {
    const target = project({
      manifest:
        'accounts:\n  negative-user:\n    username_ref: env:MISSING_USER\n    password_ref: env:MISSING_PASS\n',
    });
    const { result } = await execute({ id: 'c7-env', title: 'env 缺', steps: authSteps }, {}, { project: target });
    expect(result.status).toBe('blocked');
    expect(result.blockers[0]).toMatchObject({
      category: 'environment',
      reason_code: 'credentials_missing',
    });
  });

  it('清单未加载时不猜成 data，按配置错误失败', async () => {
    const target = project();
    const { result } = await execute({ id: 'c7-nofile', title: '无清单', steps: authSteps }, {}, { project: target });
    expect(result.status).toBe('failed');
    expect(result.steps[0].error?.message).toMatch(/项目数据清单不存在/);
    expect(result.blockers.some((item) => item.reason_code === 'data_missing_account')).toBe(false);
  });
});

describe('阻断统计与未判定', () => {
  it('失败运行不把 expected_item_uncovered 推成主因，未判定项进入 unverified', async () => {
    const { result } = await execute({
      id: 'c3',
      title: '统计自洽',
      expected_items: [
        { id: 'e-covered', description: '可判定项', criterion: 'machine', step_ids: ['ok'] },
        { id: 'e-missing', description: '失败后无法判定', criterion: 'machine', step_ids: ['bad'] },
      ],
      steps: [
        { id: 'ok', action: 'expect_count', selector: '.row', min: 1, covers: ['e-covered'] },
        { id: 'bad', action: 'expect_text', selector: '.title', equals: '期望', covers: ['e-missing'] },
      ],
    }, {
      queries: {
        '.row': { visible: true, text: '', count: 3 },
        '.title': { visible: true, text: '实际', count: 1 },
      },
    });
    expect(result.status).toBe('failed');
    expect(result.blockers.some((item) => item.reason_code === 'expected_item_uncovered')).toBe(false);
    expect(result.verification?.unverified).toEqual(['e-missing']);
    expect(result.summary).toMatchObject({
      total: 2,
      passed: 1,
      failed: 1,
      blocked: 0,
      unverified: 1,
      blocked_by_category: {},
    });
    expect(result.primary_blocker).toBeUndefined();
  });

  it('阻塞分类合计只统计真正 blocked 的步骤', async () => {
    const { result } = await execute({
      id: 'c3-blocked',
      title: '混合阻断',
      steps: [
        {
          id: 'distinct',
          action: 'assert_data_distinct',
          selector: 'td.vendor',
          min_distinct: 2,
        },
        { id: 'ok', action: 'expect_count', selector: '.row', min: 0 },
      ],
    }, {
      texts: { 'td.vendor': ['施耐德'] },
      queries: { '.row': { visible: true, text: '', count: 1 } },
    });
    expect(result.status).toBe('blocked');
    expect(result.summary.blocked).toBe(1);
    expect(result.summary.blocked_by_category).toEqual({ data: 1 });
  });
});

describe('列序判定', () => {
  const series = (values: string[]) => ({
    rows: values.map((raw, index) => ({ index: index + 1, page: 1, raw })),
    pages: 1,
    rows_per_page: [values.length],
  });

  it('降序成立时通过并写入完整序列', async () => {
    const { result } = await execute({
      id: 'c1-ok',
      title: '降序',
      steps: [{ id: 'series', action: 'assert_series_order', selector: 'td.aging', order: 'desc' }],
    }, { series: series(['0.28', '0.13', '0.01', '0.00']) });
    expect(result.status).toBe('passed');
    expect(result.steps[0].readback).toMatchObject({ known_count: 4, distinct_count: 4 });
  });

  it('乱序时失败并给首个违规位置', async () => {
    const { result } = await execute({
      id: 'c1-bad',
      title: '乱序',
      steps: [{ id: 'series', action: 'assert_series_order', selector: 'td.aging', order: 'desc' }],
    }, { series: series(['0.28', '0.01', '0.13']) });
    expect(result.status).toBe('failed');
    expect(result.steps[0].assertions[0].actual).toMatch(/第 3 位/);
  });

  it('空值默认排末尾并记录位置；穿插时失败', async () => {
    const { result } = await execute({
      id: 'c1-null',
      title: '空值',
      steps: [{ id: 'series', action: 'assert_series_order', selector: 'td.aging', order: 'desc', nulls: 'last' }],
    }, { series: series(['0.28', '-', '0.13']) });
    expect(result.status).toBe('failed');
    expect(result.steps[0].readback).toMatchObject({ nulls: { count: 1, positions: [2] } });
  });

  it('空值 exclude 记录剔除条数', async () => {
    const { result } = await execute({
      id: 'c1-null-exclude',
      title: '剔除空值',
      steps: [{ id: 'series', action: 'assert_series_order', selector: 'td.aging', order: 'desc', nulls: 'exclude' }],
    }, { series: series(['-', '0.28', '0.13']) });
    expect(result.status).toBe('passed');
    expect(result.steps[0].readback).toMatchObject({ nulls: { count: 1, positions: [1] } });
  });

  it('未知档 exclude 时单列条数与位置且不折算数值', async () => {
    const { result } = await execute({
      id: 'c1-unknown',
      title: '未知档',
      steps: [
        {
          id: 'series',
          action: 'assert_series_order',
          selector: 'td.conf',
          order: 'non-decreasing',
          unknown: 'exclude',
          value_map: { 高: 3, 中: 2, 低: 1 },
        },
      ],
    }, { series: series(['低', '未标注', '高']) });
    expect(result.status).toBe('passed');
    expect(result.steps[0].readback).toMatchObject({
      unknowns: { count: 1, positions: [2] },
      known_count: 2,
    });
  });

  it('未知档 fail 时直接失败', async () => {
    const { result } = await execute({
      id: 'c1-unknown-fail',
      title: '未知档失败',
      steps: [
        {
          id: 'series',
          action: 'assert_series_order',
          selector: 'td.conf',
          order: 'non-decreasing',
          unknown: 'fail',
          value_map: { 高: 3, 中: 2, 低: 1 },
        },
      ],
    }, { series: series(['低', '未标注', '高']) });
    expect(result.status).toBe('failed');
  });

  it('跨页读取合并记录页数与每页行数', async () => {
    const { result } = await execute({
      id: 'c1-pages',
      title: '跨页',
      steps: [
        {
          id: 'series',
          action: 'assert_series_order',
          selector: 'td.aging',
          order: 'desc',
          page_size: 2,
          next_selector: '.next',
        },
      ],
    }, {
      series: {
        rows: [
          { index: 1, page: 1, raw: '0.9' },
          { index: 2, page: 1, raw: '0.5' },
          { index: 3, page: 2, raw: '0.2' },
        ],
        pages: 2,
        rows_per_page: [2, 1],
        page_size: 2,
      },
    });
    expect(result.status).toBe('passed');
    expect(result.steps[0].readback).toMatchObject({ pages: 2, rows_per_page: [2, 1] });
  });

  it('已知值不足两个时按数据不可区分收口', async () => {
    const { result } = await execute({
      id: 'c1-single',
      title: '单一取值',
      steps: [{ id: 'series', action: 'assert_series_order', selector: 'td.aging', order: 'desc' }],
    }, { series: series(['0.1', '0.1']) });
    expect(result.status).toBe('blocked');
    expect(result.blockers[0].reason_code).toBe('data_not_distinct');
  });

  it('compare_to 可证明换序与多重集一致', async () => {
    const { result } = await execute({
      id: 'c1-compare',
      title: '换序',
      steps: [
        { id: 'first', action: 'assert_series_order', selector: 'td.aging', order: 'desc' },
        {
          id: 'second',
          action: 'assert_series_order',
          selector: 'td.aging',
          order: 'asc',
          compare_to: 'first',
          compare: 'reordered',
        },
      ],
    }, {
      series: series(['0.3', '0.2', '0.1']),
    });
    // FakeCaseDriver 两次返回同一序列，因此“换序”不成立。
    expect(result.status).toBe('failed');
    expect(result.steps[1].assertions[0].actual).toMatch(/未观察到换序/);
  });

  it('读不到列序列时按能力缺失收口', async () => {
    const result = await runCase({
      project: project(),
      definition: definition({
        id: 'c1-missing',
        title: '无能力',
        steps: [{ id: 'series', action: 'assert_series_order', selector: 'td.aging', order: 'desc' }],
      }),
      caseFile: 'case.yaml',
      driver: new FakeCaseDriver({ series: { rows: [], pages: 0, rows_per_page: [] } }),
      runId: 'no-series',
    });
    expect(result.status).toBe('blocked');
    expect(result.blockers[0].reason_code).toBe('capability_missing:cell_series_read');
  });
});

describe('行内图标格数判定', () => {
  it('档位与格数一致时通过并单列未知档', async () => {
    const { result } = await execute({
      id: 'c2-ok',
      title: '图标一致',
      steps: [
        {
          id: 'icons',
          action: 'assert_row_pattern',
          row_selector: 'tr.row',
          cell_selector: '.seg.on',
          label_selector: 'td.conf',
          expected_tiers: { 高: 3, 中: 2, 低: 1 },
        },
      ],
    }, {
      rowPatterns: {
        rows: [
          { index: 1, label: '高', segments: 3 },
          { index: 2, label: '中', segments: 2 },
          { index: 3, label: '低', segments: 1 },
          { index: 4, label: '未标注', segments: 0 },
        ],
      },
    });
    expect(result.status).toBe('passed');
    expect(result.steps[0].readback).toMatchObject({
      known_rows: 3,
      missing_tiers: [],
      unknown_rows: [{ index: 4, label: '未标注' }],
    });
  });

  it('格数与档位不一致时失败', async () => {
    const { result } = await execute({
      id: 'c2-bad',
      title: '图标不一致',
      steps: [
        {
          id: 'icons',
          action: 'assert_row_pattern',
          row_selector: 'tr.row',
          cell_selector: '.seg.on',
          label_selector: 'td.conf',
          expected_tiers: { 高: 3, 中: 2, 低: 1 },
        },
      ],
    }, {
      rowPatterns: { rows: [{ index: 1, label: '高', segments: 2 }] },
    });
    expect(result.status).toBe('failed');
  });

  it('读不到格数时按能力缺失收口', async () => {
    const result = await runCase({
      project: project(),
      definition: definition({
        id: 'c2-missing',
        title: '无能力',
        steps: [
          {
            id: 'icons',
            action: 'assert_row_pattern',
            row_selector: 'tr.row',
            cell_selector: '.seg',
          },
        ],
      }),
      caseFile: 'case.yaml',
      driver: new FakeCaseDriver({ rowPatterns: { rows: [] } }),
      runId: 'no-icons',
    });
    expect(result.status).toBe('blocked');
    expect(result.blockers[0].reason_code).toBe('capability_missing:icon_segment_read');
  });
});

describe('筛选与重置的逐行证据', () => {
  it('逐行取值越界时失败并给出首个越界行', async () => {
    const { result } = await execute({
      id: 'rows-in-set',
      title: '逐行集合',
      steps: [
        {
          id: 'rows',
          action: 'assert_rows_in_set',
          selector: 'tr.row',
          cell_selector: 'td.vendor',
          allowed: ['厂家A'],
        },
      ],
    }, { texts: { 'tr.row td.vendor': ['厂家A', '厂家B'] } });
    expect(result.status).toBe('failed');
    expect(result.steps[0].readback).toMatchObject({
      row_count: 2,
      violations: [{ index: 2, value: '厂家B' }],
    });
  });

  it('重置前后行集合一致时通过', async () => {
    const { result } = await execute({
      id: 'row-set',
      title: '重置一致',
      steps: [
        { id: 'baseline', action: 'assert_row_set', selector: 'tr.row', mode: 'capture' },
        { id: 'after', action: 'assert_row_set', selector: 'tr.row', compare_to: 'baseline', mode: 'same' },
      ],
    }, { texts: { 'tr.row': ['a', 'b'] } });
    expect(result.status).toBe('passed');
  });

  it('点击后仍有匹配请求时失败', async () => {
    const { result } = await execute({
      id: 'no-request',
      title: '无新增请求',
      steps: [
        { id: 'click', action: 'click', selector: '#disabled-btn' },
        { id: 'no-request', action: 'expect_no_request', url_contains: '/api/aging' },
      ],
    }, {
      requestCount: 1,
      queries: { '#disabled-btn': { visible: true, text: '', count: 1 } },
    });
    expect(result.status).toBe('failed');
    expect(result.steps[1].assertions[0]).toMatchObject({
      kind: 'noRequest',
      passed: false,
    });
  });
});
describe('新增动作的校验边界', () => {
  function errorsOf(raw: Record<string, unknown>): string {
    return parseCaseDefinition(raw).errors.join('；');
  }

  it('用例级字段类型与能力名逐个拦截', () => {
    expect(errorsOf({ id: 'a', title: 'b', read_only: 'yes', steps: [{ action: 'goto', path: '/' }] })).toMatch(/read_only 必须是布尔值/);
    expect(errorsOf({ id: 'a', title: 'b', write: 'yes', steps: [{ action: 'goto', path: '/' }] })).toMatch(/write 必须是布尔值/);
    expect(errorsOf({ id: 'a', title: 'b', phase: 3, steps: [{ action: 'goto', path: '/' }] })).toMatch(/phase 只能是 1 或 2/);
    expect(errorsOf({ id: 'a', title: 'b', requires: 'cell_series_read', steps: [{ action: 'goto', path: '/' }] })).toMatch(/requires 必须是能力名称数组/);
  });

  it('步骤级 write 类型与序列参数逐项拦截', () => {
    expect(errorsOf({ id: 'a', title: 'b', steps: [{ action: 'goto', path: '/', write: 'yes' }] })).toMatch(/write 必须是布尔值/);
    const base = { action: 'assert_series_order', selector: '.v', order: 'desc' };
    expect(errorsOf({ id: 'a', title: 'b', steps: [{ action: 'assert_series_order', order: 'desc' }] })).toMatch(/需要 selector/);
    expect(errorsOf({ id: 'a', title: 'b', steps: [{ ...base, order: 'up' }] })).toMatch(/order 只支持/);
    expect(errorsOf({ id: 'a', title: 'b', steps: [{ ...base, nulls: 'middle' }] })).toMatch(/nulls 只支持/);
    expect(errorsOf({ id: 'a', title: 'b', steps: [{ ...base, unknown: 'skip' }] })).toMatch(/unknown 只支持/);
    expect(errorsOf({ id: 'a', title: 'b', steps: [{ ...base, value_map: [] }] })).toMatch(/value_map 必须是/);
    expect(errorsOf({ id: 'a', title: 'b', steps: [{ ...base, value_map: { 高: '3' } }] })).toMatch(/value_map 取值必须是数字/);
    expect(errorsOf({ id: 'a', title: 'b', steps: [{ ...base, null_values: [1] }] })).toMatch(/null_values 必须是字符串数组/);
    expect(errorsOf({ id: 'a', title: 'b', steps: [{ ...base, page_size: 0 }] })).toMatch(/page_size 必须是不小于 1/);
    expect(errorsOf({ id: 'a', title: 'b', steps: [{ ...base, next_selector: ' ' }] })).toMatch(/next_selector 必须是非空字符串/);
    expect(errorsOf({ id: 'a', title: 'b', steps: [{ ...base, compare_to: ' ' }] })).toMatch(/compare_to 必须是非空步骤 id/);
    expect(errorsOf({ id: 'a', title: 'b', steps: [{ ...base, compare: 'same' }] })).toMatch(/compare 只支持/);
    expect(
      errorsOf({
        id: 'a',
        title: 'b',
        steps: [base, { action: 'assert_series_order', selector: '.v', order: 'desc', compare_to: 'nope' }],
      }),
    ).toMatch(/compare_to 必须引用序列步骤/);
  });

  it('行内图标、行集合与无请求断言逐项拦截', () => {
    expect(errorsOf({ id: 'a', title: 'b', steps: [{ action: 'assert_row_pattern', cell_selector: '.seg' }] })).toMatch(/需要 row_selector/);
    expect(errorsOf({ id: 'a', title: 'b', steps: [{ action: 'assert_row_pattern', row_selector: 'tr' }] })).toMatch(/需要 cell_selector/);
    expect(
      errorsOf({ id: 'a', title: 'b', steps: [{ action: 'assert_row_pattern', row_selector: 'tr', cell_selector: '.seg', expected_tiers: [] }] }),
    ).toMatch(/expected_tiers 必须是/);
    expect(
      errorsOf({ id: 'a', title: 'b', steps: [{ action: 'assert_row_pattern', row_selector: 'tr', cell_selector: '.seg', expected_tiers: { 高: '3' } }] }),
    ).toMatch(/expected_tiers 取值必须是数字/);
    expect(errorsOf({ id: 'a', title: 'b', steps: [{ action: 'assert_rows_in_set', cell_selector: 'td', allowed: ['x'] }] })).toMatch(/需要 selector/);
    expect(errorsOf({ id: 'a', title: 'b', steps: [{ action: 'assert_rows_in_set', selector: 'tr', allowed: ['x'] }] })).toMatch(/需要 cell_selector/);
    expect(errorsOf({ id: 'a', title: 'b', steps: [{ action: 'assert_rows_in_set', selector: 'tr', cell_selector: 'td', allowed: [] }] })).toMatch(/allowed 必须是非空字符串数组/);
    expect(errorsOf({ id: 'a', title: 'b', steps: [{ action: 'assert_row_set', mode: 'capture' }] })).toMatch(/需要 selector/);
    expect(errorsOf({ id: 'a', title: 'b', steps: [{ action: 'assert_row_set', selector: 'tr', mode: 'other' }] })).toMatch(/mode 只支持/);
    expect(errorsOf({ id: 'a', title: 'b', steps: [{ action: 'assert_row_set', selector: 'tr' }] })).toMatch(/需要 compare_to/);
    expect(errorsOf({ id: 'a', title: 'b', steps: [{ action: 'assert_row_set', selector: 'tr', mode: 'same', compare_to: 'missing' }] })).toMatch(/必须引用行集合步骤/);
    expect(errorsOf({ id: 'a', title: 'b', steps: [{ action: 'expect_no_request' }] })).toMatch(/需要 url_contains/);
    expect(errorsOf({ id: 'a', title: 'b', steps: [{ action: 'expect_no_request', url_contains: '/x', window_ms: -1 }] })).toMatch(/window_ms 必须是非负数/);
  });

  it('数据门禁参数组合逐个拦截', () => {
    const base = { action: 'assert_data_distinct', selector: 'td', min_distinct: 2 };
    expect(errorsOf({ id: 'a', title: 'b', steps: [{ ...base, data_gate: 'other' }] })).toMatch(/data_gate 只支持/);
    expect(errorsOf({ id: 'a', title: 'b', steps: [{ ...base, tiers: [] }] })).toMatch(/tiers 必须是非空字符串数组/);
    expect(errorsOf({ id: 'a', title: 'b', steps: [{ ...base, tiers: ['高'] }] })).toMatch(/tiers 只能与 data_gate: missing_tier/);
    expect(errorsOf({ id: 'a', title: 'b', steps: [{ ...base, data_gate: 'missing_tier' }] })).toMatch(/必须声明 tiers/);
  });
});

describe('读数异常的收口', () => {
  it('序列读取抛错与行图标读取抛错都按能力缺失收口', async () => {
    const series = await execute({
      id: 'series-error',
      title: '读不到序列',
      steps: [{ id: 's', action: 'assert_series_order', selector: '.v', order: 'desc' }],
    }, { seriesError: 'selector broken' });
    expect(series.result.status).toBe('blocked');
    expect(series.result.blockers[0].reason_code).toBe('capability_missing:cell_series_read');

    const icons = await execute({
      id: 'icon-error',
      title: '读不到图标',
      steps: [{ id: 'i', action: 'assert_row_pattern', row_selector: 'tr', cell_selector: '.seg' }],
    }, { rowPatternsError: 'row broken' });
    expect(icons.result.status).toBe('blocked');
    expect(icons.result.blockers[0].reason_code).toBe('capability_missing:icon_segment_read');
  });

  it('逐行取值为空时按能力缺失收口', async () => {
    const { result } = await execute({
      id: 'rows-empty',
      title: '空行',
      steps: [{ id: 'r', action: 'assert_rows_in_set', selector: 'tr', cell_selector: 'td', allowed: ['a'] }],
    }, { texts: { 'tr td': [] } });
    expect(result.status).toBe('blocked');
    expect(result.blockers[0].reason_code).toBe('capability_missing:cell_series_read');
  });

  it('未知档按 fail 处理与同一序列的多重集不一致', async () => {
    const { result } = await execute({
      id: 'icon-unknown-fail',
      title: '未知档失败',
      steps: [
        {
          id: 'i',
          action: 'assert_row_pattern',
          row_selector: 'tr',
          cell_selector: '.seg.on',
          label_selector: '.label',
          expected_tiers: { 高: 3 },
          unknown: 'fail',
        },
      ],
    }, { rowPatterns: { rows: [{ index: 1, label: '未知', segments: 0 }] } });
    expect(result.status).toBe('failed');
  });

  it('未开启响应捕获时无请求断言收口为工具限制', async () => {
    const { result } = await execute({
      id: 'no-capture',
      title: '无捕获',
      steps: [
        { id: 'click', action: 'click', selector: '#x' },
        { id: 'no-request', action: 'expect_no_request', url_contains: '/api' },
      ],
    }, {
      requestCount: null,
      queries: { '#x': { visible: true, text: '', count: 1 } },
    });
    expect(result.status).toBe('blocked');
    expect(result.blockers[0].reason_code).toBe('tool_limitation');
  });

  it('行集合 different 模式与多重集不一致的序列比对', async () => {
    const different = await execute({
      id: 'rows-different',
      title: '行集合变化',
      steps: [
        { id: 'base', action: 'assert_row_set', selector: 'tr', mode: 'capture' },
        { id: 'after', action: 'assert_row_set', selector: 'tr.b', compare_to: 'base', mode: 'different' },
      ],
    }, { texts: { tr: ['a', 'b'], 'tr.b': ['a'] } });
    expect(different.result.status).toBe('passed');

    const mismatch = await execute({
      id: 'series-multiset',
      title: '多重集不一致',
      steps: [
        { id: 'first', action: 'assert_series_order', selector: '.v', order: 'desc' },
        { id: 'second', action: 'assert_series_order', selector: '.v', order: 'desc', compare_to: 'first' },
      ],
    }, {
      seriesSequence: [
        {
          rows: [
            { index: 1, page: 1, raw: '3' },
            { index: 2, page: 1, raw: '2' },
            { index: 3, page: 1, raw: '1' },
          ],
          pages: 1,
          rows_per_page: [3],
        },
        {
          rows: [
            { index: 1, page: 1, raw: '3' },
            { index: 2, page: 1, raw: '2' },
            { index: 3, page: 1, raw: '2' },
          ],
          pages: 1,
          rows_per_page: [3],
        },
      ],
    });
    expect(mismatch.result.status).toBe('failed');
    expect(mismatch.result.steps[1].assertions[0]).toMatchObject({
      kind: 'seriesCompare',
      passed: false,
    });
    expect(mismatch.result.steps[1].assertions[0].actual).toMatch(/多重集不一致/);
  });
});

describe('账号来源的其他引用形态', () => {
  it('清单角色以字符串声明且字段缺失时按配置错误失败', async () => {
    const target = project({ manifest: 'accounts:\n  legacy: env:LEGACY_USER\n' });
    const { result } = await execute({
      id: 'account-string',
      title: '老格式账号',
      steps: [
        {
          id: 'auth',
          action: 'auth_prompt',
          username_selector: '#u',
          password_selector: '#p',
          submit_selector: '#s',
          username_ref: 'data:legacy#username',
          password_ref: 'data:legacy#password',
        },
      ],
    }, {}, { project: target, env: { LEGACY_USER: 'legacy' } });
    expect(result.status).toBe('failed');
    expect(result.steps[0].error?.message).toMatch(/缺少 password_ref/);
  });

  it('清单缺少 accounts 段时按配置错误失败', async () => {
    const target = project({ manifest: 'roles: []\n' });
    const { result } = await execute({
      id: 'account-no-section',
      title: '清单无账号段',
      steps: [
        {
          id: 'auth',
          action: 'auth_prompt',
          username_selector: '#u',
          password_selector: '#p',
          submit_selector: '#s',
          username_ref: 'data:any#username',
          password_ref: 'data:any#password',
        },
      ],
    }, {}, { project: target });
    expect(result.status).toBe('failed');
    expect(result.steps[0].error?.message).toMatch(/缺少 accounts 段/);
  });

  it('清单语法错误与角色内二次 data 引用都被拒绝', async () => {
    const broken = project({ manifest: 'accounts: [\n' });
    const brokenRun = await execute({
      id: 'account-broken',
      title: '清单损坏',
      steps: [
        {
          id: 'auth',
          action: 'auth_prompt',
          username_selector: '#u',
          password_selector: '#p',
          submit_selector: '#s',
          username_ref: 'data:any#username',
          password_ref: 'data:any#password',
        },
      ],
    }, {}, { project: broken });
    expect(brokenRun.result.status).toBe('failed');
    expect(brokenRun.result.steps[0].error?.message).toMatch(/解析失败/);

    const nested = project({
      manifest: 'accounts:\n  loop:\n    username_ref: data:loop#username\n    password_ref: env:P\n',
    });
    const nestedRun = await execute({
      id: 'account-nested',
      title: '清单循环引用',
      steps: [
        {
          id: 'auth',
          action: 'auth_prompt',
          username_selector: '#u',
          password_selector: '#p',
          submit_selector: '#s',
          username_ref: 'data:loop#username',
          password_ref: 'data:loop#password',
        },
      ],
    }, {}, { project: nested });
    expect(nestedRun.result.status).toBe('failed');
    expect(nestedRun.result.steps[0].error?.message).toMatch(/不能再次引用 data/);
  });

  it('fill 使用 data 账号引用且角色缺失时按数据缺账号收口', async () => {
    const target = project({ manifest: 'accounts:\n  admin:\n    username_ref: env:A\n    password_ref: env:B\n' });
    const { result } = await execute({
      id: 'fill-account',
      title: '填充账号',
      steps: [{ id: 'fill', action: 'fill', selector: '#u', value_ref: 'data:ghost#username' }],
    }, {}, { project: target });
    expect(result.status).toBe('blocked');
    expect(result.blockers[0]).toMatchObject({ category: 'data', reason_code: 'data_missing_account' });
  });
});

function seriesOutcome(values: string[]) {
  return {
    rows: values.map((raw, index) => ({ index: index + 1, page: 1, raw })),
    pages: 1,
    rows_per_page: [values.length],
  };
}

describe('图标行模式：空标签与档位覆盖', () => {
  it('全部行标签为空时按能力缺失收口，不得全部落入未知档放行', async () => {
    const { result } = await execute({
      id: 'icons-empty-labels',
      title: '空标签',
      expected_items: [
        { id: 'e-icons', description: '图标格数与档位一致', criterion: 'machine', step_ids: ['icons'] },
      ],
      steps: [
        {
          id: 'icons',
          action: 'assert_row_pattern',
          row_selector: 'tr.row',
          cell_selector: '.seg.on',
          label_selector: 'td .label',
          expected_tiers: { 高: 3, 中: 2, 低: 1 },
          unknown: 'exclude',
        },
      ],
    }, {
      rowPatterns: {
        rows: [
          { index: 1, label: '', segments: 0 },
          { index: 2, label: '', segments: 1 },
        ],
      },
    });
    expect(result.status).toBe('blocked');
    expect(result.blockers[0]).toMatchObject({
      category: 'tool',
      reason_code: 'capability_missing:icon_segment_read',
    });
    expect(result.steps[0].readback).toMatchObject({ readable_labels: 0, known_rows: 0 });
  });

  it('缺少任一预期档位时失败，不因已知行格数正确而通过', async () => {
    const { result } = await execute({
      id: 'icons-missing-tier',
      title: '缺档',
      steps: [
        {
          id: 'icons',
          action: 'assert_row_pattern',
          row_selector: 'tr.row',
          cell_selector: '.seg.on',
          label_selector: 'td .label',
          expected_tiers: { 高: 3, 中: 2, 低: 1 },
        },
      ],
    }, {
      rowPatterns: {
        rows: [
          { index: 1, label: '高', segments: 3 },
          { index: 2, label: '中', segments: 2 },
        ],
      },
    });
    expect(result.status).toBe('failed');
    const presence = result.steps[0].assertions.find((item) => item.kind === 'rowTierPresence');
    expect(presence).toMatchObject({ passed: false });
    expect(presence?.actual).toMatch(/缺少档位：低/);
    expect(result.steps[0].readback).toMatchObject({ missing_tiers: ['低'] });
  });

  it('格数与档位不一致时仍失败并记录已知档数量', async () => {
    const { result } = await execute({
      id: 'icons-mismatch',
      title: '格数不符',
      steps: [
        {
          id: 'icons',
          action: 'assert_row_pattern',
          row_selector: 'tr.row',
          cell_selector: '.seg.on',
          label_selector: 'td .label',
          expected_tiers: { 高: 3, 中: 2, 低: 1 },
        },
      ],
    }, {
      rowPatterns: {
        rows: [
          { index: 1, label: '高', segments: 3 },
          { index: 2, label: '中', segments: 2 },
          { index: 3, label: '低', segments: 2 },
        ],
      },
    });
    expect(result.status).toBe('failed');
    expect(result.steps[0].assertions.find((item) => item.kind === 'rowIconPattern')).toMatchObject({
      passed: false,
    });
  });
});

describe('序列未知档与 aria-sort 证据', () => {
  it('0 与空串按 unknown_values 归为未知档并单列位置', async () => {
    const { result } = await execute({
      id: 'series-unknown-zero-blank',
      title: '未知档 0 与空串',
      steps: [
        {
          id: 'series',
          action: 'assert_series_order',
          selector: 'td.conf',
          order: 'non-decreasing',
          unknown: 'exclude',
          unknown_values: ['0', ''],
          value_map: { 高: 3, 中: 2, 低: 1 },
        },
      ],
    }, { series: seriesOutcome(['低', '0', '', '高']) });
    expect(result.status).toBe('passed');
    const readback = result.steps[0].readback as Record<string, unknown>;
    expect(readback).toMatchObject({
      known_count: 2,
      unknowns: { count: 2, positions: [2, 3] },
    });
    const entries = readback.series as Array<Record<string, unknown>>;
    expect(entries[1]).toMatchObject({ raw: '0', kind: 'unknown' });
    expect(entries[1].value).toBeUndefined();
    expect(entries[2]).toMatchObject({ raw: '', kind: 'unknown' });
  });

  it('未知档声明优先于空值，空串不会被 nulls: exclude 静默剔除', async () => {
    const { result } = await execute({
      id: 'series-unknown-blank-null',
      title: '空串未知档',
      steps: [
        {
          id: 'series',
          action: 'assert_series_order',
          selector: 'td.conf',
          order: 'non-decreasing',
          nulls: 'exclude',
          unknown: 'exclude',
          unknown_values: ['', '0'],
          value_map: { 高: 3, 中: 2, 低: 1 },
        },
      ],
    }, { series: seriesOutcome(['低', '', '高']) });
    expect(result.status).toBe('passed');
    expect(result.steps[0].readback).toMatchObject({
      nulls: { count: 0, positions: [] },
      unknowns: { count: 1, positions: [2] },
    });
  });

  it('未知档 0 在 unknown: fail 下直接失败', async () => {
    const { result } = await execute({
      id: 'series-unknown-fail-zero',
      title: '未知档失败',
      steps: [
        {
          id: 'series',
          action: 'assert_series_order',
          selector: 'td.conf',
          order: 'non-increasing',
          unknown: 'fail',
          unknown_values: ['0'],
          value_map: { 高: 3, 中: 2, 低: 1 },
        },
      ],
    }, { series: seriesOutcome(['高', '0', '中']) });
    expect(result.status).toBe('failed');
    expect(result.steps[0].assertions[0].actual).toMatch(/未知档不能参与顺序判定/);
  });

  it('序列合格但 aria-sort 相反时判失败并同时写入序列与 aria-sort 证据', async () => {
    const { result } = await execute({
      id: 'series-aria-mismatch',
      title: 'aria-sort 矛盾',
      steps: [
        {
          id: 'series',
          action: 'assert_series_order',
          selector: 'td.aging',
          order: 'non-decreasing',
          aria_sort_selector: 'th.aging',
          aria_sort: 'ascending',
        },
      ],
    }, {
      series: seriesOutcome(['0.1', '0.2', '0.3']),
      attributes: { 'th.aging': 'descending' },
    });
    expect(result.status).toBe('failed');
    const order = result.steps[0].assertions.find((item) => item.kind === 'seriesOrder');
    const aria = result.steps[0].assertions.find((item) => item.kind === 'seriesAriaSort');
    expect(order).toMatchObject({ passed: true });
    expect(aria).toMatchObject({ passed: false });
    expect(aria?.actual).toMatch(/aria-sort=descending/);
    expect(aria?.actual).toMatch(/序列：/);
    expect(result.steps[0].readback).toMatchObject({ aria_sort: 'descending' });
  });

  it('声明 aria_sort 但未读取到属性时按排序证据缺失收口，不得判通过', async () => {
    const { result } = await execute({
      id: 'series-aria-missing',
      title: 'aria-sort 缺失',
      steps: [
        {
          id: 'series',
          action: 'assert_series_order',
          selector: 'td.aging',
          order: 'non-increasing',
          aria_sort_selector: 'th.aging',
          aria_sort: 'descending',
        },
      ],
    }, { series: seriesOutcome(['0.3', '0.2', '0.1']), attributes: { 'th.aging': null } });
    expect(result.status).toBe('blocked');
    expect(result.blockers[0]).toMatchObject({
      category: 'tool',
      reason_code: 'sort_evidence_missing',
    });
    expect(result.steps[0].readback).toMatchObject({ aria_sort: null, unverified: true });
  });

  it('require_sort_evidence 在无 URL 排序参数且无 aria-sort 时不得判通过', async () => {
    const missing = await execute({
      id: 'series-no-sort-evidence',
      title: '无排序证据',
      steps: [
        {
          id: 'series',
          action: 'assert_series_order',
          selector: 'td.aging',
          order: 'non-increasing',
          require_sort_evidence: true,
        },
      ],
    }, { series: seriesOutcome(['0.3', '0.2', '0.1']) });
    expect(missing.result.status).toBe('blocked');
    expect(missing.result.blockers[0].reason_code).toBe('sort_evidence_missing');

    const withParam = await execute({
      id: 'series-url-sort-noise',
      title: 'URL 排序参数',
      steps: [
        { id: 'open', action: 'goto', path: '/aging?sortField=aging&ascByAging=false' },
        {
          id: 'series',
          action: 'assert_series_order',
          selector: 'td.aging',
          order: 'non-increasing',
          require_sort_evidence: true,
        },
      ],
    }, { series: seriesOutcome(['0.3', '0.2', '0.1']) });
    expect(withParam.result.status).toBe('passed');
    expect(withParam.result.steps[1].readback).toMatchObject({
      sort_evidence_present: true,
      url_sort_params: { sortField: 'aging', ascByAging: 'false' },
    });
  });
});

describe('驱动缺少属性读取时的排序证据收口', () => {
  it('驱动没有 attribute 方法且声明 aria_sort 时不得判通过', async () => {
    const target = project();
    const driver = new FakeCaseDriver({ series: seriesOutcome(['0.3', '0.2', '0.1']) });
    (driver as unknown as { attribute?: unknown }).attribute = undefined;
    const result = await runCase({
      project: target,
      definition: definition({
        id: 'aria-no-attr',
        title: '属性不可读',
        steps: [
          {
            id: 'series',
            action: 'assert_series_order',
            selector: 'td.aging',
            order: 'non-increasing',
            aria_sort_selector: 'th.aging',
            aria_sort: 'descending',
          },
        ],
      }),
      caseFile: 'case.yaml',
      driver,
      runId: 'aria-no-attr',
    });
    expect(result.status).toBe('blocked');
    expect(result.blockers[0].reason_code).toBe('sort_evidence_missing');
    expect(result.steps[0].readback).toMatchObject({ aria_sort: null, unverified: true });
  });
});

describe('分页完整性与总数核对', () => {
  const pagedRows = (values: string[]) => ({
    rows: values.map((raw, index) => ({ index: index + 1, page: 1, raw })),
    pages: 1,
    rows_per_page: [values.length],
  });

  it('总数与读数不一致时收口为 pagination_unverified，不得判通过', async () => {
    const { result } = await execute({
      id: 'series-total-mismatch',
      title: '总数不符',
      steps: [
        {
          id: 'series',
          action: 'assert_series_order',
          selector: 'td.aging',
          order: 'desc',
          page_size: 10,
          next_selector: '.next',
          total_selector: '.total',
        },
      ],
    }, {
      series: {
        ...pagedRows(['0.9', '0.5']),
        page_size: 10,
        total_observed: 14,
        total_mismatch: true,
      },
    });
    expect(result.status).toBe('blocked');
    expect(result.blockers[0]).toMatchObject({
      category: 'tool',
      reason_code: 'pagination_unverified',
    });
    expect(result.steps[0].readback).toMatchObject({
      total_mismatch: true,
      unverified: true,
    });
    expect(result.summary.unverified).toBe(1);
  });

  it('翻页未完成或声明每页行数不符时同样不得判通过', async () => {
    const incomplete = await execute({
      id: 'series-incomplete',
      title: '翻页未完成',
      steps: [
        {
          id: 'series',
          action: 'assert_series_order',
          selector: 'td.aging',
          order: 'desc',
          page_size: 10,
          next_selector: '.next',
        },
      ],
    }, {
      series: {
        ...pagedRows(['0.9', '0.5']),
        page_size: 10,
        pagination_incomplete: true,
        pagination_stop_reason: 'next_missing',
      },
    });
    expect(incomplete.result.status).toBe('blocked');
    expect(incomplete.result.blockers[0].reason_code).toBe('pagination_unverified');

    const pageSizeMismatch = await execute({
      id: 'series-page-size',
      title: '每页行数不符',
      steps: [
        {
          id: 'series',
          action: 'assert_series_order',
          selector: 'td.aging',
          order: 'desc',
          page_size: 5,
          next_selector: '.next',
        },
      ],
    }, {
      series: {
        rows: Array.from({ length: 10 }, (_, index) => ({
          index: index + 1,
          page: 1,
          raw: String(10 - index),
        })),
        pages: 1,
        rows_per_page: [10],
        page_size: 5,
        total_observed: 10,
        page_size_mismatch: true,
      },
    });
    expect(pageSizeMismatch.result.status).toBe('blocked');
    expect(pageSizeMismatch.result.blockers[0].reason_code).toBe('pagination_unverified');
  });
});

describe('跨页读取的驱动缺失与异常', () => {
  it('分页数据门禁在驱动缺少 readSeries 或读取抛错时按能力缺失收口', async () => {
    const raw = {
      id: 'paged-data-missing',
      title: '跨页能力缺失',
      steps: [
        {
          id: 'tiers',
          action: 'assert_data_distinct',
          selector: 'td.conf',
          min_distinct: 2,
          page_size: 10,
          next_selector: '.next',
        },
      ],
    };
    const projectTarget = project();
    const driver = new FakeCaseDriver();
    (driver as unknown as { readSeries?: unknown }).readSeries = undefined;
    const missing = await runCase({
      project: projectTarget,
      definition: definition(raw),
      caseFile: 'case.yaml',
      driver,
      runId: 'paged-data-missing',
    });
    expect(missing.status).toBe('blocked');
    expect(missing.blockers[0]).toMatchObject({
      category: 'tool',
      reason_code: 'capability_missing:cell_series_read',
    });

    const errored = await execute(raw, { seriesError: 'selector broken' });
    expect(errored.result.status).toBe('blocked');
    expect(errored.result.blockers[0]).toMatchObject({
      category: 'tool',
      reason_code: 'capability_missing:cell_series_read',
    });
  });
});

describe('筛选逐行断言与行集合子集', () => {
  it('require_allowed_observed 在勾选值未出现时失败', async () => {
    const { result } = await execute({
      id: 'rows-coverage',
      title: '多选只生效一个',
      steps: [
        {
          id: 'rows',
          action: 'assert_rows_in_set',
          selector: 'tr.row',
          cell_selector: 'td.vendor',
          allowed: ['施耐德', 'ABB'],
          require_allowed_observed: true,
        },
      ],
    }, { texts: { 'tr.row td.vendor': ['施耐德', '施耐德'] } });
    expect(result.status).toBe('failed');
    const coverage = result.steps[0].assertions.find((item) => item.kind === 'rowsInSetCoverage');
    expect(coverage).toMatchObject({ passed: false });
    expect(coverage?.actual).toMatch(/缺少勾选值：ABB/);
    expect(result.steps[0].readback).toMatchObject({ missing_allowed: ['ABB'] });
  });

  it('行集合 subset 模式要求筛选后结果是单条件结果的子集', async () => {
    const subset = await execute({
      id: 'rows-subset-ok',
      title: '子集成立',
      steps: [
        { id: 'base', action: 'assert_row_set', selector: 'tr', mode: 'capture' },
        { id: 'after', action: 'assert_row_set', selector: 'tr.b', compare_to: 'base', mode: 'subset' },
      ],
    }, { texts: { tr: ['a', 'b'], 'tr.b': ['a'] } });
    expect(subset.result.status).toBe('passed');

    const notSubset = await execute({
      id: 'rows-subset-bad',
      title: '子集不成立',
      steps: [
        { id: 'base', action: 'assert_row_set', selector: 'tr', mode: 'capture' },
        { id: 'after', action: 'assert_row_set', selector: 'tr.b', compare_to: 'base', mode: 'subset' },
      ],
    }, { texts: { tr: ['a', 'b'], 'tr.b': ['a', 'c'] } });
    expect(notSubset.result.status).toBe('failed');
  });

  it('逐行集合跨页读取时核对总数并在完整时合并所有页面', async () => {
    const ok = await execute({
      id: 'rows-paged',
      title: '跨页逐行',
      steps: [
        {
          id: 'rows',
          action: 'assert_rows_in_set',
          selector: 'tr.row',
          cell_selector: 'td.vendor',
          allowed: ['施耐德'],
          page_size: 2,
          next_selector: '.next',
          total_selector: '.total',
        },
      ],
    }, {
      series: {
        rows: [
          { index: 1, page: 1, raw: '施耐德' },
          { index: 2, page: 1, raw: '施耐德' },
          { index: 3, page: 2, raw: '施耐德' },
        ],
        pages: 2,
        rows_per_page: [2, 1],
        page_size: 2,
        total_observed: 3,
      },
    });
    expect(ok.result.status).toBe('passed');
    expect(ok.result.steps[0].readback).toMatchObject({
      row_count: 3,
      pages: 2,
      rows_per_page: [2, 1],
      total_observed: 3,
    });

    const mismatch = await execute({
      id: 'rows-paged-mismatch',
      title: '跨页总数不符',
      steps: [
        {
          id: 'rows',
          action: 'assert_rows_in_set',
          selector: 'tr.row',
          cell_selector: 'td.vendor',
          allowed: ['施耐德'],
          page_size: 2,
          next_selector: '.next',
          total_selector: '.total',
        },
      ],
    }, {
      series: {
        rows: [{ index: 1, page: 1, raw: '施耐德' }],
        pages: 1,
        rows_per_page: [1],
        page_size: 2,
        total_observed: 5,
        total_mismatch: true,
      },
    });
    expect(mismatch.result.status).toBe('blocked');
    expect(mismatch.result.blockers[0].reason_code).toBe('pagination_unverified');
  });

  it('分页数据门禁与分页行集合读取成功时合并全部页面', async () => {
    const data = await execute({
      id: 'data-paged-ok',
      title: '分页门禁',
      steps: [
        {
          id: 'distinct',
          action: 'assert_data_distinct',
          selector: 'td.conf',
          min_distinct: 2,
          page_size: 2,
          next_selector: '.next',
          total_selector: '.total',
        },
      ],
    }, {
      series: {
        rows: [
          { index: 1, page: 1, raw: '高' },
          { index: 2, page: 1, raw: '低' },
          { index: 3, page: 2, raw: '中' },
        ],
        pages: 2,
        rows_per_page: [2, 1],
        page_size: 2,
        total_observed: 3,
      },
    });
    expect(data.result.status).toBe('passed');
    expect(data.result.steps[0].readback).toMatchObject({
      row_count: 3,
      distinct_count: 3,
      pages: 2,
      rows_per_page: [2, 1],
      total_observed: 3,
    });

    const pagedSet = {
      rows: [
        { index: 1, page: 1, raw: 'a' },
        { index: 2, page: 1, raw: 'b' },
      ],
      pages: 1,
      rows_per_page: [2],
      page_size: 2,
      total_observed: 2,
    };
    const rowSet = await execute({
      id: 'row-set-paged-ok',
      title: '分页行集合',
      steps: [
        {
          id: 'base',
          action: 'assert_row_set',
          selector: 'tr',
          mode: 'capture',
          page_size: 2,
          next_selector: '.next',
          total_selector: '.total',
        },
        {
          id: 'after',
          action: 'assert_row_set',
          selector: 'tr',
          compare_to: 'base',
          mode: 'same',
          page_size: 2,
          next_selector: '.next',
          total_selector: '.total',
        },
      ],
    }, { seriesSequence: [pagedSet, pagedSet] });
    expect(rowSet.result.status).toBe('passed');
    expect(rowSet.result.steps[0].readback).toMatchObject({
      row_count: 2,
      pages: 1,
      rows_per_page: [2],
      total_observed: 2,
    });
  });

  it('图标行模式跨页总数不符时收口为 pagination_unverified', async () => {
    const { result } = await execute({
      id: 'icons-paged-mismatch',
      title: '图标跨页总数不符',
      steps: [
        {
          id: 'icons',
          action: 'assert_row_pattern',
          row_selector: 'tr.row',
          cell_selector: '.seg.on',
          label_selector: 'td .label',
          expected_tiers: { 高: 3, 中: 2, 低: 1 },
          page_size: 2,
          next_selector: '.next',
          total_selector: '.total',
        },
      ],
    }, {
      rowPatterns: {
        rows: [
          { index: 1, label: '高', segments: 3 },
          { index: 2, label: '中', segments: 2 },
        ],
        pages: 1,
        rows_per_page: [2],
        page_size: 2,
        total_observed: 5,
        total_mismatch: true,
      },
    });
    expect(result.status).toBe('blocked');
    expect(result.blockers[0]).toMatchObject({
      category: 'tool',
      reason_code: 'pagination_unverified',
    });
    expect(result.steps[0].readback).toMatchObject({
      total_observed: 5,
      pagination_issue: '总数与读数不一致',
      unverified: true,
    });
  });

  it('tc-10 行集合断言全部声明跨页与总数核对', () => {
    const definition10 = loadCaseFile(
      path.resolve('examples/r3-cases/cases/confirmed/tc-10-filter-reset.yaml'),
    );
    for (const stepId of ['rows-baseline', 'rows-filtered', 'rows-restored']) {
      const step = definition10.steps.find((entry) => entry.id === stepId);
      expect(step).toMatchObject({
        action: 'assert_row_set',
        page_size: 10,
        next_selector: '.ant4-pagination-next',
        prev_selector: '.ant4-pagination-prev',
        total_selector: '.ant4-pagination-total-text',
      });
    }
  });

  it('tc-17 用例包含正值下箭头递减步骤与预期项', () => {
    const definition17 = loadCaseFile(
      path.resolve('examples/r3-cases/cases/confirmed/tc-17-correction-input.yaml'),
    );
    const ids = definition17.steps.map((step) => step.id);
    expect(ids.indexOf('click-down-at-one')).toBeGreaterThan(ids.indexOf('after-up'));
    expect(ids.indexOf('after-down')).toBeGreaterThan(ids.indexOf('click-down-at-one'));
    const down = definition17.steps.find((step) => step.id === 'after-down');
    expect(down).toMatchObject({ action: 'expect_value', selector: '#rate', equals: '0' });
    const item = (definition17.expected_items ?? []).find((entry) => entry.id === 'e-arrow-down');
    expect(item?.step_ids).toContain('after-down');
  });
});

describe('阻塞运行的主因与未判定计数', () => {
  it('数据缺口阻塞时主因保持为 data，预期未覆盖记 unverified 而不是推成工具主因', async () => {
    const { result } = await execute({
      id: 'data-blocked-with-items',
      title: '数据缺口主因',
      expected_items: [
        { id: 'e-tier', description: '三档齐全', criterion: 'machine', step_ids: ['tiers'] },
        { id: 'e-rows', description: '逐行图标', criterion: 'machine', step_ids: ['icons'] },
      ],
      steps: [
        {
          id: 'tiers',
          action: 'assert_data_distinct',
          selector: 'td.conf',
          min_distinct: 3,
          data_gate: 'missing_tier',
          tiers: ['高', '中', '低'],
        },
        { id: 'icons', action: 'assert_row_pattern', row_selector: 'tr', cell_selector: '.seg' },
      ],
    }, { texts: { 'td.conf': ['高', '低', '高'] } });
    expect(result.status).toBe('blocked');
    expect(result.blockers).toHaveLength(1);
    expect(result.blockers[0]).toMatchObject({
      category: 'data',
      reason_code: 'data_missing_tier',
    });
    expect(result.primary_blocker).toMatchObject({
      category: 'data',
      reason_code: 'data_missing_tier',
    });
    expect(result.blockers.some((item) => item.reason_code === 'expected_item_uncovered')).toBe(false);
    expect(result.summary).toMatchObject({
      blocked: 1,
      blocked_by_category: { data: 1 },
      unverified: 2,
    });
    expect(result.verification?.unverified).toEqual(['e-tier', 'e-rows']);
  });

  it('阻断统计自洽：total 4 / passed 3 / failed 1 / blocked 0 / unverified 1 / 主因为空', async () => {
    const { result } = await execute({
      id: 'c3-acceptance',
      title: '统计自洽',
      expected_items: [
        { id: 'e-1', description: '项 1', criterion: 'machine', step_ids: ['ok1'] },
        { id: 'e-2', description: '项 2', criterion: 'machine', step_ids: ['ok2'] },
        { id: 'e-3', description: '项 3', criterion: 'machine', step_ids: ['ok3'] },
        { id: 'e-4', description: '项 4', criterion: 'machine', step_ids: ['bad'] },
      ],
      steps: [
        { id: 'ok1', action: 'expect_count', selector: '.a', min: 1 },
        { id: 'ok2', action: 'expect_count', selector: '.b', min: 1 },
        { id: 'ok3', action: 'expect_count', selector: '.c', min: 1 },
        { id: 'bad', action: 'expect_text', selector: '.title', equals: '期望值' },
      ],
    }, {
      queries: {
        '.a': { visible: true, text: '', count: 1 },
        '.b': { visible: true, text: '', count: 1 },
        '.c': { visible: true, text: '', count: 1 },
        '.title': { visible: true, text: '实际值', count: 1 },
      },
    });
    expect(result.status).toBe('failed');
    expect(result.summary).toMatchObject({
      total: 4,
      passed: 3,
      failed: 1,
      blocked: 0,
      unverified: 1,
      blocked_by_category: {},
    });
    expect(result.primary_blocker).toBeUndefined();
    expect(result.verification?.unverified).toEqual(['e-4']);
  });
});

describe('响应捕获与无新增请求', () => {
  it('声明式捕获不提供全量计数，全量捕获才返回匹配条数', () => {
    const target = project();
    const declared = new NetworkRecorder({
      project: target,
      capture: { response: 'declared', max_body_bytes: 1024, interfaces: [] },
    });
    expect(declared.count({ url_contains: '/api' })).toBeUndefined();
    const all = new NetworkRecorder({
      project: target,
      capture: { response: 'all', max_body_bytes: 1024, interfaces: [] },
    });
    expect(all.count({ url_contains: '/api' })).toBe(0);
    const none = new NetworkRecorder({
      project: target,
      capture: { response: 'none', max_body_bytes: 1024, interfaces: [] },
    });
    expect(none.count({ url_contains: '/api' })).toBeUndefined();
  });
});

describe('新增参数校验', () => {
  function errorsOf(raw: Record<string, unknown>): string {
    return parseCaseDefinition(raw).errors.join('；');
  }

  it('aria-sort、分页、逐行覆盖与子集模式逐项校验', () => {
    const seriesBase = { action: 'assert_series_order', selector: '.v', order: 'desc' };
    expect(errorsOf({ id: 'a', title: 'b', steps: [{ ...seriesBase, aria_sort: 'ascending' }] })).toMatch(
      /声明 aria_sort 时必须同时声明 aria_sort_selector/,
    );
    expect(errorsOf({ id: 'a', title: 'b', steps: [{ ...seriesBase, aria_sort_selector: ' ' }] })).toMatch(
      /aria_sort_selector 必须是非空字符串/,
    );
    expect(errorsOf({ id: 'a', title: 'b', steps: [{ ...seriesBase, aria_sort: 'up', aria_sort_selector: 'th' }] })).toMatch(
      /aria_sort 只支持/,
    );
    expect(errorsOf({ id: 'a', title: 'b', steps: [{ ...seriesBase, require_sort_evidence: 'yes' }] })).toMatch(
      /require_sort_evidence 必须是布尔值/,
    );
    expect(errorsOf({ id: 'a', title: 'b', steps: [{ ...seriesBase, next_selector: ' ' }] })).toMatch(
      /next_selector 必须是非空字符串/,
    );
    expect(errorsOf({ id: 'a', title: 'b', steps: [{ ...seriesBase, prev_selector: ' ' }] })).toMatch(
      /prev_selector 必须是非空字符串/,
    );
    expect(
      errorsOf({
        id: 'a',
        title: 'b',
        steps: [{ action: 'assert_row_pattern', row_selector: 'tr', cell_selector: '.seg', page_size: 0 }],
      }),
    ).toMatch(/page_size 必须是不小于 1/);
    expect(
      errorsOf({
        id: 'a',
        title: 'b',
        steps: [{ action: 'assert_row_pattern', row_selector: 'tr', cell_selector: '.seg', require_all_tiers: 'yes' }],
      }),
    ).toMatch(/require_all_tiers 必须是布尔值/);
    expect(
      errorsOf({
        id: 'a',
        title: 'b',
        steps: [{ action: 'assert_rows_in_set', selector: 'tr', cell_selector: 'td', allowed: ['x'], require_allowed_observed: 'yes' }],
      }),
    ).toMatch(/require_allowed_observed 必须是布尔值/);
    expect(
      errorsOf({
        id: 'a',
        title: 'b',
        steps: [{ action: 'assert_rows_in_set', selector: 'tr', cell_selector: 'td', allowed: ['x'], next_selector: ' ' }],
      }),
    ).toMatch(/next_selector 必须是非空字符串/);
    expect(
      parseCaseDefinition({
        id: 'a',
        title: 'b',
        steps: [
          { id: 'base', action: 'assert_row_set', selector: 'tr', mode: 'capture' },
          { action: 'assert_row_set', selector: 'tr', compare_to: 'base', mode: 'subset' },
        ],
      }),
    ).toHaveProperty('definition');
  });
});
