import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { scanLine, packEvidence } from '../../src/core/evidence.js';
import {
  parseCaseDefinition,
  runCase,
} from '../../src/core/caseRunner.js';
import {
  checkCase,
  confirmCase,
  migrateCaseDefinition,
} from '../../src/core/caseWorkflow.js';
import { addRequirement } from '../../src/core/requirements.js';
import { renderReportMarkdown } from '../../src/core/report.js';
import type { CaseDefinition, ExchangeEvidence } from '../../src/types.js';
import {
  FakeCaseDriver,
  cleanup,
  createTestProject,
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

function write(file: string, content: string | Buffer): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

function makeRun(root: string): string {
  const dir = path.join(root, 'run-1');
  write(
    path.join(dir, 'result.json'),
    `${JSON.stringify({ run_id: 'run-1', kind: 'case', status: 'passed' })}\n`,
  );
  write(path.join(dir, 'audit.jsonl'), `${JSON.stringify({ action: 'goto' })}\n`);
  return dir;
}

afterEach(() => {
  while (dirs.length > 0) {
    cleanup(dirs.pop() as string);
  }
});

describe('预期项逐项证据', () => {
  it('verification 逐项给出预期项、步骤、断言与实际值', async () => {
    const def = definition({
      id: 'd1',
      title: '逐项证据',
      expected_items: [
        { id: 'e1', description: '列表可见' },
        {
          id: 'e2',
          description: '视觉舒适',
          criterion: 'manual',
          manual_evidence: { confirmed_by: 'tester', confirmed_at: '2026-01-01' },
        },
      ],
      steps: [
        { id: 'v', action: 'expect_visible', selector: '#row', covers: ['e1'] },
      ],
    });
    const result = await runCase({
      project: project(),
      definition: def,
      caseFile: 'd1.yaml',
      driver: new FakeCaseDriver({
        queries: { '#row': { visible: true, text: '', count: 1 } },
      }),
      runId: 'run',
    });
    expect(result.status).toBe('passed');
    expect(result.verification?.expected_items_declared).toBe(2);
    const first = result.verification?.expected_items[0];
    expect(first).toMatchObject({
      id: 'e1',
      description: '列表可见',
      criterion: 'machine',
      step_ids: ['v'],
      covered: true,
    });
    expect(first?.assertions[0]).toMatchObject({
      kind: 'visible',
      expected: 'true',
      actual: 'true',
      passed: true,
    });
    expect(first?.readback).toMatchObject({ visible: true, count: 1 });
    const second = result.verification?.expected_items[1];
    expect(second).toMatchObject({
      id: 'e2',
      criterion: 'manual',
      covered: true,
      manual_evidence: { confirmed_by: 'tester' },
    });
    const markdown = renderReportMarkdown(result);
    expect(markdown).toContain('### 预期项证据');
    expect(markdown).toContain('visible: true → true');
    expect(markdown).toContain('人工确认：tester');
  });
});

describe('回显不算预期证据，validate 与 run 一致', () => {
  const inputCase = (): CaseDefinition =>
    definition({
      id: 'probe-a',
      title: '输入已生效',
      expected_items: [
        { id: 'e-input', description: '输入框已填入指定值（页面实际值等于输入值）' },
      ],
      steps: [
        { id: 'open', action: 'goto', path: '/login' },
        { id: 'type', action: 'fill', selector: '#username', value: 'demo', covers: ['e-input'] },
        { id: 'sanity', action: 'expect_count', selector: '#username', equals: 1 },
      ],
    });

  it('fill 自动回显不产生断言，run 不能 passed', async () => {
    const result = await runCase({
      project: project(),
      definition: inputCase(),
      caseFile: 'd2.yaml',
      driver: new FakeCaseDriver({
        queries: { '#username': { visible: true, text: '', count: 1 } },
      }),
      runId: 'run',
    });
    expect(result.status).toBe('blocked');
    expect(result.steps[1]?.readback).toMatchObject({ filled: '#username', value_length: 4 });
    expect(result.steps[1]?.assertions).toEqual([]);
    expect(result.verification?.expected_items[0]).toMatchObject({
      id: 'e-input',
      covered: false,
      reason: 'assertion_missing',
    });
  });

  it('validate 拒绝的用例 run 也不得 passed', () => {
    const check = checkCase(project(), inputCase(), { requireAssertion: true });
    expect(check.errors.map((item) => item.code)).toContain('EXPECTED_ITEM_WITHOUT_EVIDENCE');
  });
});

describe('交互证据有界归属', () => {
  const base = {
    id: 'd3',
    title: '交互归属',
    steps: [
      { id: 'open', action: 'goto', path: '/app' },
    ],
  };

  it('click → click → expect_count 必须 blocked', async () => {
    const result = await runCase({
      project: project(),
      definition: definition({
        ...base,
        steps: [
          ...base.steps,
          { id: 'c1', action: 'click', selector: '#clear' },
          { id: 'c2', action: 'click', selector: '#sort' },
          { id: 'rows', action: 'expect_count', selector: '#rows', equals: 3 },
        ],
      }),
      caseFile: 'd3.yaml',
      driver: new FakeCaseDriver({
        queries: { '#rows': { visible: true, text: '', count: 3 } },
      }),
      runId: 'run',
    });
    expect(result.status).toBe('blocked');
    expect(result.verification?.evidence_gaps).toEqual(['c1']);
    expect(result.blockers.map((item) => item.message).join(' ')).toContain('evidence_insufficient');
  });

  it('click → expect_count 仍须通过', async () => {
    const result = await runCase({
      project: project(),
      definition: definition({
        ...base,
        steps: [
          ...base.steps,
          { id: 'c1', action: 'click', selector: '#sort' },
          { id: 'rows', action: 'expect_count', selector: '#rows', equals: 3 },
        ],
      }),
      caseFile: 'd3.yaml',
      driver: new FakeCaseDriver({
        queries: { '#rows': { visible: true, text: '', count: 3 } },
      }),
      runId: 'run',
    });
    expect(result.status).toBe('passed');
    expect(result.verification?.evidence_gaps).toEqual([]);
  });

  it('非交互步骤不打断归属', async () => {
    const result = await runCase({
      project: project(),
      definition: definition({
        ...base,
        steps: [
          ...base.steps,
          { id: 'c1', action: 'click', selector: '#sort' },
          { id: 'shot', action: 'screenshot', name: 'between' },
          { id: 'rows', action: 'expect_count', selector: '#rows', equals: 3 },
        ],
      }),
      caseFile: 'd3.yaml',
      driver: new FakeCaseDriver({
        queries: { '#rows': { visible: true, text: '', count: 3 } },
      }),
      runId: 'run',
    });
    expect(result.status).toBe('passed');
  });
});

describe('数据区分力三类场景', () => {
  function filterCase(): CaseDefinition {
    return definition({
      id: 'd4',
      title: '筛选区分力',
      data_preconditions: [
        { id: 'd-vendor', description: '至少两个厂家', min_distinct: 2, dimension: '厂家' },
      ],
      expected_items: [{ id: 'e-filter', description: '筛选后只剩所选厂家' }],
      steps: [
        { id: 'open', action: 'goto', path: '/app' },
        {
          id: 'filter',
          action: 'select',
          selector: '#vendor',
          value: '甲',
          data_precondition: 'd-vendor',
          data_probe: {
            value: '甲',
            value_selector: 'td.vendor',
            row_selector: '#rows tr',
            min_distinct: 2,
          },
          covers: ['e-filter'],
          timeout_ms: 20,
        },
      ],
    });
  }

  it('取值集合不足 → blocked:data', async () => {
    const result = await runCase({
      project: project(),
      definition: filterCase(),
      caseFile: 'd4.yaml',
      driver: new FakeCaseDriver({
        texts: { 'td.vendor': ['甲'], '#rows tr': ['A'] },
      }),
      runId: 'run',
    });
    expect(result.status).toBe('blocked');
    expect(result.steps[1]?.error?.code).toBe('blocked:data');
    expect(result.steps[1]?.error?.message).toContain('只有 1 个不同值');
  });

  it('目标值不在当前行集合 → blocked:data', async () => {
    const result = await runCase({
      project: project(),
      definition: definition({
        ...filterCase(),
        steps: [
          { id: 'open', action: 'goto', path: '/app' },
          {
            id: 'filter',
            action: 'select',
            selector: '#vendor',
            value: '厂家-D',
            data_precondition: 'd-vendor',
            data_probe: {
              value: '厂家-D',
              value_selector: 'td.vendor',
              row_selector: '#rows tr',
              min_distinct: 2,
            },
            covers: ['e-filter'],
            timeout_ms: 20,
          },
        ],
      }),
      caseFile: 'd4.yaml',
      driver: new FakeCaseDriver({
        texts: { 'td.vendor': ['甲', '乙', '丙'], '#rows tr': ['A', 'B', 'C'] },
      }),
      runId: 'run',
    });
    expect(result.status).toBe('blocked');
    expect(result.steps[1]?.error?.code).toBe('blocked:data');
    expect(result.steps[1]?.error?.message).toContain('不在当前行集合');
  });

  it('过滤前后行集合一致 → blocked:data', async () => {
    const result = await runCase({
      project: project(),
      definition: filterCase(),
      caseFile: 'd4.yaml',
      driver: new FakeCaseDriver({
        texts: { 'td.vendor': ['甲', '乙'] },
        textsSequence: { '#rows tr': [['A', 'B'], ['A', 'B']] },
      }),
      runId: 'run',
    });
    expect(result.status).toBe('blocked');
    expect(result.steps[1]?.error?.code).toBe('blocked:data');
    expect(result.steps[1]?.error?.message).toContain('前后行集合一致');
  });

  it('筛选后行集合为空 → blocked:tool，且不生成通过断言', async () => {
    const result = await runCase({
      project: project(),
      definition: filterCase(),
      caseFile: 'd4-after-read.yaml',
      driver: new FakeCaseDriver({
        texts: { 'td.vendor': ['甲', '乙', '丙'] },
        textsSequence: { '#rows tr': [['A', 'B', 'C'], []] },
      }),
      runId: 'run',
    });
    expect(result.status).toBe('blocked');
    expect(result.steps[1]?.error?.code).toBe('blocked:tool');
    expect(result.steps[1]?.error?.message).toContain('data_probe_unreadable');
    expect(result.steps[1]?.readback).toMatchObject({
      data_probe: { after_rows_total: 0, after_rows_unreadable: 'empty' },
    });
    expect(
      (result.steps[1]?.assertions ?? []).some((assertion) => assertion.passed),
    ).toBe(false);
    expect(result.verification?.expected_items[0]?.covered).toBe(false);
  });

  it('筛选后读取异常 → blocked:tool，记录不可读原因', async () => {
    const result = await runCase({
      project: project(),
      definition: filterCase(),
      caseFile: 'd4-after-error.yaml',
      driver: new FakeCaseDriver({
        texts: { 'td.vendor': ['甲', '乙'] },
        textsSequence: { '#rows tr': [['A', 'B'], new Error('rows gone')] },
      }),
      runId: 'run',
    });
    expect(result.status).toBe('blocked');
    expect(result.steps[1]?.error?.code).toBe('blocked:tool');
    expect(result.steps[1]?.readback).toMatchObject({
      data_probe: { after_rows_total: 0, after_rows_unreadable: 'read_error' },
    });
    expect(
      (result.steps[1]?.assertions ?? []).some((assertion) => assertion.passed),
    ).toBe(false);
  });

  it('click 型 probe 筛选后为空同样 blocked:tool', async () => {
    const result = await runCase({
      project: project(),
      definition: definition({
        id: 'd4-click-empty',
        title: '按钮筛选后为空',
        data_preconditions: [{ id: 'd-vendor', description: '至少两个厂家', min_distinct: 2 }],
        expected_items: [{ id: 'e-filter', description: '按钮筛选生效' }],
        steps: [
          { id: 'open', action: 'goto', path: '/app' },
          {
            id: 'apply',
            action: 'click',
            selector: '#apply',
            data_precondition: 'd-vendor',
            data_probe: {
              value: '甲',
              value_selector: 'td.vendor',
              row_selector: '#rows tr',
              min_distinct: 2,
            },
            covers: ['e-filter'],
            timeout_ms: 20,
          },
        ],
      }),
      caseFile: 'd4-click-empty.yaml',
      driver: new FakeCaseDriver({
        texts: { 'td.vendor': ['甲', '乙'] },
        textsSequence: { '#rows tr': [['A', 'B'], []] },
      }),
      runId: 'run',
    });
    expect(result.status).toBe('blocked');
    expect(result.steps[1]?.error?.code).toBe('blocked:tool');
  });

  it('合法的空结果由 expect_count 0 表达，无 probe 时仍 passed', async () => {
    const result = await runCase({
      project: project(),
      definition: definition({
        id: 'empty-result',
        title: '筛选后无结果',
        expected_items: [{ id: 'e-empty', description: '筛选后无结果' }],
        steps: [
          { id: 'open', action: 'goto', path: '/app' },
          { id: 'apply', action: 'click', selector: '#apply' },
          {
            id: 'empty',
            action: 'expect_count',
            selector: '#rows tr',
            equals: 0,
            covers: ['e-empty'],
          },
        ],
      }),
      caseFile: 'empty-result.yaml',
      driver: new FakeCaseDriver({
        queries: { '#rows tr': { visible: false, text: '', count: 0 } },
      }),
      runId: 'run',
    });
    expect(result.status).toBe('passed');
    expect(result.verification?.expected_items[0]?.covered).toBe(true);
  });

  it('目标值是真子集且过滤后集合变化 → passed', async () => {
    const result = await runCase({
      project: project(),
      definition: filterCase(),
      caseFile: 'd4.yaml',
      driver: new FakeCaseDriver({
        texts: { 'td.vendor': ['甲', '乙', '丙'] },
        textsSequence: { '#rows tr': [['A', 'B', 'C'], ['A']] },
      }),
      runId: 'run',
    });
    expect(result.status).toBe('passed');
    expect(result.steps[1]?.assertions[0]).toMatchObject({
      kind: 'dataDiscrimination',
      passed: true,
    });
    expect(result.verification?.expected_items[0]?.covered).toBe(true);
  });

  it('筛选前行集合为空 → blocked:tool', async () => {
    const result = await runCase({
      project: project(),
      definition: filterCase(),
      caseFile: 'd4.yaml',
      driver: new FakeCaseDriver({
        texts: { 'td.vendor': ['甲', '乙'], '#rows tr': [] },
      }),
      runId: 'run',
    });
    expect(result.status).toBe('blocked');
    expect(result.steps[1]?.error?.code).toBe('blocked:tool');
    expect(result.steps[1]?.error?.message).toContain('行集合');
  });

  it('click 型筛选步骤同样执行 data_probe', async () => {
    const result = await runCase({
      project: project(),
      definition: definition({
        id: 'd4-click',
        title: '按钮筛选',
        data_preconditions: [{ id: 'd-vendor', description: '至少两个厂家', min_distinct: 2 }],
        expected_items: [{ id: 'e-filter', description: '按钮筛选生效' }],
        steps: [
          { id: 'open', action: 'goto', path: '/app' },
          {
            id: 'apply',
            action: 'click',
            selector: '#apply',
            data_precondition: 'd-vendor',
            data_probe: {
              value: '甲',
              value_selector: 'td.vendor',
              row_selector: '#rows tr',
              min_distinct: 2,
            },
            covers: ['e-filter'],
            timeout_ms: 20,
          },
        ],
      }),
      caseFile: 'd4-click.yaml',
      driver: new FakeCaseDriver({
        texts: { 'td.vendor': ['甲', '乙'] },
        textsSequence: { '#rows tr': [['A', 'B'], ['A']] },
      }),
      runId: 'run',
    });
    expect(result.status).toBe('passed');
    expect(result.steps[1]?.readback).toMatchObject({
      data_probe: { target: '甲', before_rows_total: 2, after_rows_total: 1 },
    });
  });

  it('筛选前读不到值 → blocked:tool，不回落 pass', async () => {
    const result = await runCase({
      project: project(),
      definition: filterCase(),
      caseFile: 'd4.yaml',
      driver: new FakeCaseDriver({
        texts: { 'td.vendor': [], '#rows tr': ['A'] },
      }),
      runId: 'run',
    });
    expect(result.status).toBe('blocked');
    expect(result.steps[1]?.error?.code).toBe('blocked:tool');
    expect(result.steps[1]?.error?.message).toContain('data_probe_unreadable');
  });
});

describe('已脱敏值不误报', () => {
  it('已脱敏 URL/JSON 0 命中，真泄漏仍命中', () => {
    expect(scanLine(JSON.stringify({ url: 'https://demo.test/api?token=***' }))).toHaveLength(0);
    expect(scanLine('https://demo.test/api?token=u_1234abcd')).toHaveLength(0);
    expect(scanLine('{"password":"***"}')).toHaveLength(0);
    expect(scanLine('authorization: Bearer ***')).toHaveLength(0);
    expect(scanLine('https://demo.test/api?token=secret123').length).toBeGreaterThan(0);
    expect(scanLine('authorization: Bearer abcdefghijkl').length).toBeGreaterThan(0);
  });

  it('含 ?token=*** 的 network.jsonl 可打包；未脱敏值仍拒绝', () => {
    const root = projectRoot();
    const run = makeRun(root);
    write(
      path.join(run, 'network.jsonl'),
      `${JSON.stringify({ url: 'https://demo.test/api?token=***&pageIndex=1', status: 200 })}\n`,
    );
    const out = path.join(root, 'ok.zip');
    expect(() => packEvidence({ runs: [run], out, generatedAt: '2026-01-01' })).not.toThrow();
    expect(fs.existsSync(out)).toBe(true);

    write(
      path.join(run, 'network.jsonl'),
      `${JSON.stringify({ url: 'https://demo.test/api?token=secret123', status: 200 })}\n`,
    );
    const bad = path.join(root, 'bad.zip');
    expect(() =>
      packEvidence({ runs: [run], out: bad, generatedAt: '2026-01-01' }),
    ).toThrow(/未脱敏凭据/);
    expect(fs.existsSync(bad)).toBe(false);
  });
});

describe('需求驱动用例必须有预期模型', () => {
  const reqCase = (): CaseDefinition =>
    definition({
      id: 'REQ-1-list',
      title: '登录页可见',
      requirement_ids: ['REQ-1'],
      steps: [
        { id: 'open', action: 'goto', path: '/login' },
        { id: 'form', action: 'expect_visible', selector: '#username' },
      ],
    });

  it('严格模式 blocked:tool / expected_items_missing', async () => {
    const result = await runCase({
      project: project(),
      definition: reqCase(),
      caseFile: 'd6.yaml',
      driver: new FakeCaseDriver({
        queries: { '#username': { visible: true, text: '', count: 1 } },
      }),
      runId: 'run',
    });
    expect(result.status).toBe('blocked');
    expect(result.verification?.expected_items_declared).toBe(0);
    expect(result.verification?.warnings.join(' ')).toContain('未声明 expected_items');
    expect(result.blockers.map((item) => item.message).join(' ')).toContain(
      'expected_items_missing',
    );
  });

  it('lenient 模式只警告并标 lenient', async () => {
    const result = await runCase({
      project: project(),
      definition: reqCase(),
      caseFile: 'd6.yaml',
      driver: new FakeCaseDriver({
        queries: { '#username': { visible: true, text: '', count: 1 } },
      }),
      runId: 'run',
      strict: false,
    });
    expect(result.status).toBe('passed');
    expect(result.verification?.mode).toBe('lenient');
    expect(result.verification?.warnings.join(' ')).toContain('未声明 expected_items');
  });

  it('无需求关联的独立用例只给警告、不阻断', async () => {
    const result = await runCase({
      project: project(),
      definition: definition({
        id: 'standalone',
        title: '独立用例',
        steps: [{ id: 'v', action: 'expect_visible', selector: '#row' }],
      }),
      caseFile: 'd6.yaml',
      driver: new FakeCaseDriver({
        queries: { '#row': { visible: true, text: '', count: 1 } },
      }),
      runId: 'run',
    });
    expect(result.status).toBe('passed');
    expect(result.verification?.warnings.join(' ')).toContain('独立用例，不阻断');
  });

  it('步骤级需求关联同样触发 expected_items_missing', async () => {
    const result = await runCase({
      project: project(),
      definition: definition({
        id: 'step-req',
        title: '步骤级需求',
        steps: [
          {
            id: 'v',
            action: 'expect_visible',
            selector: '#row',
            requirement_ids: ['REQ-1'],
          },
        ],
      }),
      caseFile: 'd6.yaml',
      driver: new FakeCaseDriver({
        queries: { '#row': { visible: true, text: '', count: 1 } },
      }),
      runId: 'run',
    });
    expect(result.status).toBe('blocked');
    expect(result.blockers.map((item) => item.message).join(' ')).toContain(
      'expected_items_missing',
    );
  });

  it('checkCase 同步报错/警告', () => {
    const loaded = project();
    addRequirement({ project: loaded, content: '# 需求\n\n登录页可见。', id: 'REQ-1', title: '登录页' });
    expect(checkCase(loaded, reqCase(), { requireAssertion: true }).errors.map((i) => i.code)).toContain(
      'EXPECTED_ITEMS_MISSING',
    );
    const lenient = checkCase(loaded, reqCase(), { requireAssertion: true, strict: false });
    expect(lenient.errors).toEqual([]);
    expect(lenient.warnings.map((i) => i.code)).toContain('EXPECTED_ITEMS_MISSING');
  });
});

describe('迁移草稿标记与确认门禁', () => {
  function migratedCase() {
    const def = definition({
      id: 'legacy',
      title: '历史用例',
      requirement_ids: ['REQ-1'],
      steps: [
        { id: 'high', action: 'expect_visible', selector: '.icon-high' },
        { id: 'low', action: 'expect_visible', selector: '.icon-low' },
      ],
    });
    return migrateCaseDefinition(def, {
      source_file: 'cases/legacy.yaml',
      source_sha256: 'a'.repeat(64),
      generated_at: '2026-01-01T00:00:00Z',
      generated_by: 'aitest case migrate',
    });
  }

  it('迁移输出可识别，且不会自动补齐未断言的子项', () => {
    const migrated = migratedCase();
    expect(migrated.definition.migration).toMatchObject({
      schema: 'aitest/case-migration@1',
      status: 'draft',
      source_file: 'cases/legacy.yaml',
      generated_by: 'aitest case migrate',
    });
    expect(migrated.definition.expected_items).toHaveLength(2);
    expect(
      migrated.definition.expected_items?.some((item) => item.description.includes('中')),
    ).toBe(false);
    expect(migrated.definition.expected_items?.[0]?.description).toContain('迁移草稿');
  });

  it('未显式接受迁移草稿时 confirm 拒绝，接受后保留痕迹', () => {
    const loaded = project();
    addRequirement({ project: loaded, content: '# 需求\n\n图标可见。', id: 'REQ-1', title: '图标' });
    const migrated = migratedCase();
    const drafts = path.join(loaded.dir, 'cases', 'draft');
    fs.mkdirSync(drafts, { recursive: true });
    const file = path.join(drafts, 'legacy.yaml');
    fs.writeFileSync(file, JSON.stringify(migrated.definition, null, 2), 'utf8');
    // YAML 解析器接受 JSON 文档；先确认解析结果带迁移标记。
    expect(() => confirmCase({ project: loaded, reference: file, by: 'tester' })).toThrow(
      /迁移草稿尚未人工确认/,
    );
    const confirmed = confirmCase({
      project: loaded,
      reference: file,
      by: 'tester',
      acceptMigration: true,
    });
    expect(confirmed.confirmation.migration).toMatchObject({
      status: 'draft',
      source_file: 'cases/legacy.yaml',
      accepted_by: 'tester',
    });
  });
});

describe('响应断言不复用旧响应', () => {
  const exchange = (id: string, value: number): ExchangeEvidence => ({
    id,
    interfaces: ['items'],
    method: 'GET',
    url: 'http://demo.test/api/items',
    status: 200,
    body: { value },
    body_preview: `{"value":${value}}`,
    at: '2026-01-01T00:00:00.000Z',
  });

  it('连续两次 expect_response 各自消费当前响应', async () => {
    const result = await runCase({
      project: project(),
      definition: definition({
        id: 'g3',
        title: '响应不重复',
        steps: [
          { id: 'first', action: 'expect_response', interface: 'items' },
          { id: 'second', action: 'expect_response', interface: 'items' },
        ],
      }),
      caseFile: 'g3.yaml',
      driver: new FakeCaseDriver({ responses: [exchange('n1', 1), exchange('n2', 2)] }),
      runId: 'run',
    });
    expect(result.status).toBe('passed');
    expect(result.steps[0]?.readback?.response).toMatchObject({ body_preview: '{"value":1}' });
    expect(result.steps[1]?.readback?.response).toMatchObject({ body_preview: '{"value":2}' });
  });

  it('交互窗口之前的旧响应不得被 expect_response 命中', async () => {
    const result = await runCase({
      project: project(),
      definition: definition({
        id: 'g3-old',
        title: '旧响应',
        steps: [
          { id: 'open', action: 'goto', path: '/app' },
          { id: 'c1', action: 'click', selector: '#a', readback: { url_contains: '/app' } },
          { id: 'c2', action: 'click', selector: '#b', readback: { url_contains: '/app' } },
          { id: 'check', action: 'expect_response', interface: 'items' },
        ],
      }),
      caseFile: 'g3.yaml',
      driver: new FakeCaseDriver({
        responses: [exchange('n1', 1)],
        queries: {},
      }),
      runId: 'run',
    });
    // 两次点击把窗口推进到末尾，旧响应 n1 不在窗口内。
    expect(result.status).toBe('failed');
    expect(result.steps[3]?.error?.message).toContain('没有可核对的响应');
  });
});

describe('探针目录工具产物隔离', () => {
  const artifacts = ['result.json', 'audit.jsonl', 'network.jsonl', 'console.jsonl', 'report.md', 'evidence.zip'];

  for (const artifact of artifacts) {
    it(`探针目录含 ${artifact} 时拒绝打包`, () => {
      const root = projectRoot();
      const run = makeRun(root);
      const probe = path.join(root, 'probe');
      write(path.join(probe, 'probe.mjs'), 'console.log("probe");\n');
      write(path.join(probe, artifact), artifact.endsWith('.zip') ? Buffer.from('zip') : 'x');
      expect(() =>
        packEvidence({ runs: [run], probeDir: probe, out: path.join(root, 'x.zip') }),
      ).toThrow(/混入工具产物/);
    });
  }

  it('纯探针脚本正常收录', () => {
    const root = projectRoot();
    const run = makeRun(root);
    const probe = path.join(root, 'probe');
    write(path.join(probe, 'probe.mjs'), 'console.log("probe");\n');
    const out = path.join(root, 'ok.zip');
    expect(() =>
      packEvidence({ runs: [run], probeDir: probe, out, generatedAt: '2026-01-01' }),
    ).not.toThrow();
  });
});

function projectRoot(): string {
  const root = createTestProject();
  dirs.push(path.dirname(path.dirname(root.dir)));
  return path.dirname(root.dir);
}