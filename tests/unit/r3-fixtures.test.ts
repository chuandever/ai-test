import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { loadCaseFile, runCase } from '../../src/core/caseRunner.js';
import type { SelectOptionInput } from '../../src/core/caseRunner.js';
import { cleanup, createTestProject, FakeCaseDriver } from '../helpers.js';

const root = path.resolve('tests/fixtures/regression');
const dirs: string[] = [];

function project() {
  const created = createTestProject();
  dirs.push(created.dir);
  return created;
}

function fixture(name: string) {
  return loadCaseFile(path.join(root, name));
}

class R3FixtureDriver extends FakeCaseDriver {
  readonly values: Record<string, string> = {};
  readonly hovered: string[] = [];

  constructor(options: ConstructorParameters<typeof FakeCaseDriver>[0] = {}) {
    super(options);
  }

  override async fill(selector: string, value: string): Promise<void> {
    this.values[selector] = value;
    await super.fill(selector, value);
  }

  override async select(input: SelectOptionInput): Promise<string[]> {
    await super.select(input);
    return input.values ?? [input.text ?? input.value ?? ''];
  }

  async hover(selector: string): Promise<void> {
    this.hovered.push(selector);
  }

  async value(selector: string): Promise<{
    value: string;
    tag: string;
    count: number;
    visible: boolean;
  }> {
    return {
      value: this.values[selector] ?? '',
      tag: 'input',
      count: 1,
      visible: true,
    };
  }
}

afterEach(() => {
  while (dirs.length > 0) {
    cleanup(dirs.pop() as string);
  }
});

describe('R3 回归夹具：R2 问题用例由工具原生给出结论', () => {
  it('tc-06 单一厂家仍判 blocked:data', async () => {
    const result = await runCase({
      project: project(),
      definition: fixture('tc-06-vendor-filter.yaml'),
      caseFile: 'tc-06.yaml',
      driver: new FakeCaseDriver({
        texts: { 'td.vendor': ['施耐德', '施耐德', '施耐德'] },
      }),
      runId: 'r3-tc06',
    });
    expect(result.status).toBe('blocked');
    expect(result.blockers[0]).toMatchObject({
      category: 'data',
      reason_code: 'data_insufficient',
    });
  });

  it('tc-07 组合筛选：第二个下拉可选中，结果集回读通过', async () => {
    const result = await runCase({
      project: project(),
      definition: fixture('r3/tc-07-combined-filter.yaml'),
      caseFile: 'tc-07.yaml',
      driver: new R3FixtureDriver({
        queries: {
          '#vendor-label': { visible: true, text: '厂家A', count: 1 },
          '#model-label': { visible: true, text: '型号2', count: 1 },
          '#rows': { visible: true, text: '', count: 1 },
        },
      }),
      runId: 'r3-tc07',
    });
    expect(result.status).toBe('passed');
    expect(result.steps[1].readback).toMatchObject({ selected_labels: ['厂家A'] });
    expect(result.steps[3].readback).toMatchObject({ selected_labels: ['型号2'] });
  });

  it('tc-08 多选逐项勾选，选中数量与行集合可回读', async () => {
    const result = await runCase({
      project: project(),
      definition: fixture('r3/tc-08-multi-select.yaml'),
      caseFile: 'tc-08.yaml',
      driver: new R3FixtureDriver({
        queries: {
          '#multi-count': { visible: true, text: '2', count: 1 },
          '#rows': { visible: true, text: '', count: 7 },
        },
      }),
      runId: 'r3-tc08',
    });
    expect(result.status).toBe('passed');
    expect(result.steps[1].readback).toEqual({
      selected_values: ['低压区域', '中压区域'],
    });
  });

  it('tc-11 hover 提示由后续断言承担证据', async () => {
    const result = await runCase({
      project: project(),
      definition: fixture('r3/tc-11-hover.yaml'),
      caseFile: 'tc-11.yaml',
      driver: new R3FixtureDriver({
        queries: {
          '#save-button': { visible: true, text: '保存', count: 1 },
          '#tooltip': { visible: true, text: '当前状态不可保存', count: 1 },
        },
      }),
      runId: 'r3-tc11',
    });
    expect(result.status).toBe('passed');
    expect(result.steps[1].readback).toMatchObject({
      hovered: '#save-button',
      tooltip_text: '当前状态不可保存',
    });
  });

  it('tc-17 输入边界写入后可回读实际值', async () => {
    const result = await runCase({
      project: project(),
      definition: fixture('r3/tc-17-input-boundary.yaml'),
      caseFile: 'tc-17.yaml',
      driver: new R3FixtureDriver({
        queries: {
          '#page-size': { visible: true, text: '', count: 1 },
          '#range-error': { visible: true, text: '值超出范围（1-100）', count: 1 },
        },
      }),
      runId: 'r3-tc17',
    });
    expect(result.status).toBe('passed');
    expect(result.steps[2].readback).toMatchObject({ value: '0' });
    expect(result.steps[4].readback).toMatchObject({ value: '100' });
    expect(result.steps[6].readback).toMatchObject({ value: '101' });
  });
});