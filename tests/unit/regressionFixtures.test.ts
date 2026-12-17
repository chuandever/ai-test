import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { loadCaseFile, runCase } from '../../src/core/caseRunner.js';
import { checkCase } from '../../src/core/caseWorkflow.js';
import { cleanup, createTestProject, FakeCaseDriver } from '../helpers.js';

const root = path.resolve('tests/fixtures/regression');
const dirs: string[] = [];

function project() {
  const created = createTestProject();
  dirs.push(path.dirname(path.dirname(created.dir)));
  return created;
}

function fixture(name: string) {
  return loadCaseFile(path.join(root, name));
}

afterEach(() => {
  while (dirs.length > 0) {
    cleanup(dirs.pop() as string);
  }
});

const normalQueries = {
  '#first-row': { visible: true, text: '31.47', count: 1 },
  'thead th': { visible: true, text: '', count: 7 },
  '#rows': { visible: true, text: '', count: 3 },
};

describe('回归夹具：旧版假通过不得在新版通过', () => {
  it('tc-04 三档图标只断言两档：校验报未覆盖，运行判 blocked', async () => {
    const definition = fixture('tc-04-tier-icons.yaml');
    const check = checkCase(project(), definition, { requireAssertion: true });
    expect(check.errors.map((item) => item.code)).toContain('EXPECTED_ITEM_UNCOVERED');
    expect(check.errors.map((item) => item.message).join(' ')).toContain('e-mid');

    const result = await runCase({
      project: project(),
      definition,
      caseFile: 'tc-04.yaml',
      driver: new FakeCaseDriver({
        queries: {
          '.icon-high': { visible: true, text: '', count: 1 },
          '.icon-low': { visible: true, text: '', count: 1 },
        },
      }),
      runId: 'run-tc04',
    });
    expect(result.status).toBe('blocked');
    expect(result.verification?.expected_coverage).toEqual({
      total: 3,
      covered: 2,
      uncovered: ['e-mid'],
    });
  });

  it('tc-04 三档数据只有两档：数据探测判 blocked:data', async () => {
    const definition = fixture('tc-04-data-tier.yaml');
    const result = await runCase({
      project: project(),
      definition,
      caseFile: 'tc-04-data.yaml',
      driver: new FakeCaseDriver({ texts: { 'td.tier': ['高', '低', '高'] } }),
      runId: 'run-tc04d',
    });
    expect(result.status).toBe('blocked');
    expect(result.blockers.map((item) => item.code)).toContain('blocked:data');
    expect(result.steps[1]?.error?.message).toContain('只有 2 个不同值');
  });

  it('tc-04 数据补齐三档后正常通过', async () => {
    const definition = fixture('tc-04-data-tier.yaml');
    const result = await runCase({
      project: project(),
      definition,
      caseFile: 'tc-04-data.yaml',
      driver: new FakeCaseDriver({ texts: { 'td.tier': ['高', '中', '低'] } }),
      runId: 'run-tc04-ok',
    });
    expect(result.status).toBe('passed');
    expect(result.verification?.expected_coverage.covered).toBe(1);
  });

  it('tc-06 单一厂家：组合筛选不得判通过', async () => {
    const definition = fixture('tc-06-vendor-filter.yaml');
    const result = await runCase({
      project: project(),
      definition,
      caseFile: 'tc-06.yaml',
      driver: new FakeCaseDriver({
        texts: { 'td.vendor': ['甲', '甲', '甲'] },
        queries: { '#rows': { visible: true, text: '', count: 3 } },
      }),
      runId: 'run-tc06',
    });
    expect(result.status).toBe('blocked');
    expect(result.blockers.map((item) => item.code)).toContain('blocked:data');
  });

  it('tc-07 单一型号：组合筛选不得判通过', async () => {
    const definition = fixture('tc-07-vendor-model-filter.yaml');
    const result = await runCase({
      project: project(),
      definition,
      caseFile: 'tc-07.yaml',
      driver: new FakeCaseDriver({
        texts: { 'td.model': ['M1', 'M1'] },
        queries: { '#rows': { visible: true, text: '', count: 3 } },
      }),
      runId: 'run-tc07',
    });
    expect(result.status).toBe('blocked');
    expect(result.blockers.map((item) => item.code)).toContain('blocked:data');
  });

  it('tc-08 厂家分支无区分力：整条不得判通过', async () => {
    const definition = fixture('tc-08-name-vendor-filter.yaml');
    const result = await runCase({
      project: project(),
      definition,
      caseFile: 'tc-08.yaml',
      driver: new FakeCaseDriver({
        texts: { 'td.name': ['设备 A', '设备 B'], 'td.vendor': ['甲', '甲', '甲'] },
      }),
      runId: 'run-tc08',
    });
    expect(result.status).toBe('blocked');
    expect(result.blockers.map((item) => item.code)).toContain('blocked:data');
    // 名称分支已覆盖，厂家分支未覆盖。
    expect(result.verification?.expected_coverage.uncovered).toContain('e-vendor');
  });

  it('01/02/10 正常用例不被严格门禁误杀', async () => {
    const definition = fixture('tc-01-02-10-normal.yaml');
    const check = checkCase(project(), definition, { requireAssertion: true });
    expect(check.errors).toEqual([]);
    const result = await runCase({
      project: project(),
      definition,
      caseFile: 'tc-01-02-10.yaml',
      driver: new FakeCaseDriver({ queries: normalQueries }),
      runId: 'run-normal',
    });
    expect(result.status).toBe('passed');
    expect(result.verification?.expected_coverage).toEqual({
      total: 3,
      covered: 3,
      uncovered: [],
    });
    expect(result.verification?.expected_items_declared).toBe(3);
    expect(result.verification?.expected_items.map((item) => item.id)).toEqual([
      'e-sort',
      'e-headers',
      'e-reset',
    ]);
    expect(
      result.verification?.expected_items.every(
        (item) => item.covered && item.assertions.length > 0,
      ),
    ).toBe(true);
    expect(result.verification?.expected_items[0]?.assertions[0]?.actual).toBeTruthy();
  });

  it('迁移开关只对显式 --lenient 生效，默认严格', async () => {
    const definition = fixture('tc-04-tier-icons.yaml');
    const strict = await runCase({
      project: project(),
      definition,
      caseFile: 'tc-04.yaml',
      driver: new FakeCaseDriver({
        queries: {
          '.icon-high': { visible: true, text: '', count: 1 },
          '.icon-low': { visible: true, text: '', count: 1 },
        },
      }),
      runId: 'run-strict',
    });
    expect(strict.status).toBe('blocked');
    const legacy = await runCase({
      project: project(),
      definition,
      caseFile: 'tc-04.yaml',
      driver: new FakeCaseDriver({
        queries: {
          '.icon-high': { visible: true, text: '', count: 1 },
          '.icon-low': { visible: true, text: '', count: 1 },
        },
      }),
      runId: 'run-lenient',
      strict: false,
    });
    expect(legacy.status).toBe('passed');
    expect(legacy.verification?.warnings.join(' ')).toContain('e-mid');
  });
});
describe('回归夹具：筛选数据区分力', () => {
  it('筛选目标不存在 → blocked:data', async () => {
    const result = await runCase({
      project: project(),
      definition: fixture('d4-filter-target-missing.yaml'),
      caseFile: 'd4-target.yaml',
      driver: new FakeCaseDriver({
        texts: { 'td.vendor': ['甲', '乙', '丙'], '#rows tr': ['A', 'B', 'C'] },
      }),
      runId: 'run-d4-target',
    });
    expect(result.status).toBe('blocked');
    expect(result.steps[1]?.error?.code).toBe('blocked:data');
  });

  it('过滤前后行集合一致 → blocked:data', async () => {
    const result = await runCase({
      project: project(),
      definition: fixture('d4-filter-rows-unchanged.yaml'),
      caseFile: 'd4-rows.yaml',
      driver: new FakeCaseDriver({
        texts: { 'td.vendor': ['甲', '乙'] },
        textsSequence: { '#rows tr': [['A', 'B'], ['A', 'B']] },
      }),
      runId: 'run-d4-rows',
    });
    expect(result.status).toBe('blocked');
    expect(result.steps[1]?.error?.code).toBe('blocked:data');
  });

  it('目标值是真子集且过滤后集合变化 → passed', async () => {
    const result = await runCase({
      project: project(),
      definition: fixture('d4-filter-positive.yaml'),
      caseFile: 'd4-positive.yaml',
      driver: new FakeCaseDriver({
        texts: { 'td.vendor': ['甲', '乙', '丙'] },
        textsSequence: { '#rows tr': [['A', 'B', 'C'], ['A']] },
      }),
      runId: 'run-d4-positive',
    });
    expect(result.status).toBe('passed');
    expect(result.verification?.expected_items[0]?.covered).toBe(true);
  });
});
