import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import YAML from 'yaml';

import {
  loadDeliveryBundle,
  validateDelivery,
  writeDelivery,
  type WriteDeliveryResult,
} from '../../../src/deliver/index.js';
import { cleanup, tempDir } from '../../helpers.js';
import {
  createRunDir,
  makeCase,
  makePlan,
  makeRun,
  makeTestPoint,
  makeVerdict,
} from './fixtures.js';

const dirs: string[] = [];

interface Built {
  root: string;
  dir: string;
  result: WriteDeliveryResult;
}

function buildDelivery(caseIds: string[] = ['tc-1']): Built {
  const root = tempDir('aitest-validate-');
  dirs.push(root);
  const runDirs: string[] = [];
  const runs = caseIds.map((caseId, index) => {
    const runId = `run-${index + 1}`;
    runDirs.push(createRunDir(root, runId, { runId, caseId }));
    return {
      case_id: caseId,
      run: makeRun({ run_id: runId }),
      verdict: makeVerdict({ taskId: 'task-1', caseId, runId, status: 'pass' }),
    };
  });
  const result = writeDelivery({
    task_id: 'task-1',
    delivery_dir: path.join(root, 'delivery'),
    generated_at: '2026-12-25T09:00:00.000Z',
    plan: makePlan({
      task_id: 'task-1',
      plan_id: 'plan-1',
      objective: '目标',
      test_points: [makeTestPoint('tp-1')],
      questions: [],
    }),
    cases: caseIds.map((caseId, index) => makeCase(caseId, { title: `用例 ${index + 1}` })),
    runs,
    evidence: { runs: runDirs },
  });
  return { root, dir: result.delivery_dir, result };
}

function write(dir: string, relative: string, content: string): void {
  fs.mkdirSync(path.dirname(path.join(dir, relative)), { recursive: true });
  fs.writeFileSync(path.join(dir, relative), content, 'utf8');
}

function errorsOf(dir: string): string[] {
  return validateDelivery(dir).errors;
}

afterEach(() => {
  while (dirs.length > 0) {
    cleanup(dirs.pop() as string);
  }
});

describe('validateDelivery 完整性校验', () => {
  it('目录不存在与缺失必需文件', () => {
    const missing = validateDelivery('/tmp/does-not-exist-aitest-delivery');
    expect(missing.valid).toBe(false);
    expect(missing.errors).toContain('交付目录不存在');
    expect(missing.pieces.every((piece) => !piece.present)).toBe(true);

    const built = buildDelivery();
    expect(validateDelivery(built.dir).valid).toBe(true);
    fs.rmSync(path.join(built.dir, '03-run-results/run-results.json'));
    const removed = validateDelivery(built.dir);
    expect(removed.valid).toBe(false);
    expect(removed.errors.some((item) => item.includes('缺少 03-run-results/run-results.json'))).toBe(
      true,
    );
    expect(removed.pieces.find((piece) => piece.id === '03-run-results')?.present).toBe(false);
    expect(removed.errors.some((item) => item.includes('清单文件不存在'))).toBe(true);

    const manifestBuilt = buildDelivery();
    fs.rmSync(path.join(manifestBuilt.dir, 'delivery-manifest.json'));
    const missingManifest = validateDelivery(manifestBuilt.dir);
    expect(missingManifest.valid).toBe(false);
    expect(
      missingManifest.errors.some((item) => item.includes('缺少 delivery-manifest.json')),
    ).toBe(true);
    expect(
      missingManifest.pieces.find((piece) => piece.id === 'delivery-manifest')?.present,
    ).toBe(false);
  });

  it('测试计划与用例集内容异常', () => {
    let built = buildDelivery();
    write(built.dir, '01-test-plan/test-plan.yaml', YAML.stringify(makePlan({ plan_id: '' })));
    expect(errorsOf(built.dir).some((item) => item.includes('测试计划缺少 plan_id 或 objective'))).toBe(
      true,
    );

    built = buildDelivery();
    write(
      built.dir,
      '01-test-plan/test-plan.yaml',
      YAML.stringify(makePlan({ schema: 'aitest/test-plan@2' })),
    );
    expect(errorsOf(built.dir).some((item) => item.includes('schema 必须为 aitest/test-plan@1'))).toBe(
      true,
    );

    built = buildDelivery();
    write(
      built.dir,
      '01-test-plan/test-plan.yaml',
      'schema: aitest/test-plan@1\nplan_id: p\nobjective: o\n',
    );
    expect(errorsOf(built.dir).some((item) => item.includes('不符合 aitest/test-plan@1'))).toBe(
      true,
    );

    built = buildDelivery();
    write(built.dir, '01-test-plan/test-plan.yaml', 'scope: [unclosed');
    expect(errorsOf(built.dir).some((item) => item.includes('YAML 解析失败'))).toBe(true);

    built = buildDelivery();
    write(built.dir, '01-test-plan/test-plan.yaml', '- item\n- list\n');
    expect(errorsOf(built.dir).some((item) => item.includes('YAML 根节点不是对象'))).toBe(true);

    built = buildDelivery();
    write(built.dir, '01-test-plan/summary.md', '   \n');
    expect(errorsOf(built.dir).some((item) => item.includes('summary.md 内容为空'))).toBe(true);

    const casesVariants: Array<{ content: unknown; expected: string }> = [
      { content: { cases: [] }, expected: 'cases 不能为空' },
      { content: { cases: ['bad'] }, expected: '用例条目不是对象' },
      { content: { cases: [{ title: 'x' }] }, expected: '用例条目缺少 case_id' },
      {
        content: { cases: [{ case_id: 'tc-1' }, { case_id: 'tc-1' }] },
        expected: '用例 ID 重复',
      },
      {
        content: { cases: [{ case_id: 'tc-1', confirmed: false }] },
        expected: '用例未确认',
      },
      {
        content: { cases: [{ case_id: 'tc-1' }] },
        expected: '用例未确认',
      },
    ];
    for (const variant of casesVariants) {
      built = buildDelivery();
      write(built.dir, '02-cases/cases.yaml', YAML.stringify(variant.content));
      expect(errorsOf(built.dir).some((item) => item.includes(variant.expected))).toBe(true);
    }

    built = buildDelivery();
    write(
      built.dir,
      '02-cases/cases.yaml',
      YAML.stringify({ cases: [{ case_id: 'tc-1', confirmed: true }] }),
    );
    expect(errorsOf(built.dir).some((item) => item.includes('cases.yaml 缺少 task_id'))).toBe(true);

    built = buildDelivery();
    write(built.dir, '02-cases/cases.yaml', 'cases: [unclosed');
    expect(errorsOf(built.dir).some((item) => item.includes('YAML 解析失败'))).toBe(true);

    built = buildDelivery();
    write(built.dir, '02-cases/coverage-map.json', JSON.stringify({ test_points: [] }));
    expect(
      errorsOf(built.dir).some((item) => item.includes('缺少 uncovered_test_point_ids')),
    ).toBe(true);

    built = buildDelivery();
    write(built.dir, '02-cases/coverage-map.json', JSON.stringify({ uncovered_test_point_ids: [] }));
    expect(errorsOf(built.dir).some((item) => item.includes('缺少 test_points'))).toBe(true);

    built = buildDelivery();
    write(built.dir, '02-cases/coverage-map.json', '{bad');
    expect(errorsOf(built.dir).some((item) => item.includes('JSON 解析失败'))).toBe(true);

    built = buildDelivery();
    write(built.dir, '02-cases/coverage-map.json', '[]\n');
    expect(errorsOf(built.dir).some((item) => item.includes('JSON 根节点不是对象'))).toBe(true);
  });

  it('运行结果与判定异常及用例覆盖检查', () => {
    const twoCases = ['tc-1', 'tc-2'];
    let built = buildDelivery(twoCases);
    const resultsPath = '03-run-results/run-results.json';
    const original = JSON.parse(
      fs.readFileSync(path.join(built.dir, resultsPath), 'utf8'),
    ) as Record<string, unknown> & { results: Array<Record<string, unknown>> };

    const ensureError = (
      mutate: (doc: { task_id?: string; results: unknown[] }) => void,
      expected: string,
    ): void => {
      const copy = JSON.parse(JSON.stringify(original)) as {
        task_id?: string;
        results: unknown[];
      };
      mutate(copy);
      write(built.dir, resultsPath, JSON.stringify(copy));
      expect(errorsOf(built.dir).some((item) => item.includes(expected))).toBe(true);
    };

    built = buildDelivery(twoCases);
    write(built.dir, resultsPath, JSON.stringify({ results: [] }));
    expect(errorsOf(built.dir).some((item) => item.includes('results 不能为空'))).toBe(true);

    built = buildDelivery(twoCases);
    write(built.dir, resultsPath, JSON.stringify(original));
    ensureError((doc) => doc.results.push('bad'), '结果条目不是对象');
    ensureError((doc) => doc.results.push({ run: {} }), '结果条目缺少 case_id');
    ensureError((doc) => {
      delete (doc.results[0] as Record<string, unknown>).verdict;
    }, '缺少 verdict');
    ensureError((doc) => {
      (doc.results[0] as { verdict: Record<string, unknown> }).verdict = { case_id: 'tc-1' };
    }, 'verdict 不符合 Schema');
    ensureError((doc) => doc.results.pop(), '缺少用例运行结果：tc-2');
    ensureError((doc) => {
      (doc.results[0] as { case_id: string }).case_id = 'tc-unknown';
    }, '运行结果引用了未知用例：tc-unknown');
    ensureError((doc) => {
      (doc.results[0] as { run: Record<string, unknown> }).run.run_id = '';
    }, 'RunResult 不完整');
    ensureError((doc) => {
      (doc.results[0] as { run: Record<string, unknown> }).run = {};
    }, 'RunResult 不完整');
    ensureError((doc) => {
      doc.task_id = 'task-other';
    }, 'task_id 与用例集不一致');
    ensureError((doc) => {
      doc.task_id = '';
    }, 'run-results.json 缺少 task_id');
    ensureError((doc) => {
      (doc.results[0] as { verdict: Record<string, unknown> }).verdict.case_id = 'tc-other';
    }, 'verdict.case_id 不一致');
    ensureError((doc) => {
      (doc.results[0] as { verdict: Record<string, unknown> }).verdict.task_id = 'task-other';
    }, 'verdict.task_id 不一致');
    ensureError((doc) => {
      (doc.results[0] as { verdict: Record<string, unknown> }).verdict.run_id = 'run-other';
    }, 'verdict.run_id 与 RunResult 不一致');
    ensureError((doc) => {
      doc.results.push(JSON.parse(JSON.stringify(doc.results[0])));
    }, '运行结果重复');

    write(built.dir, resultsPath, '{bad');
    expect(errorsOf(built.dir).some((item) => item.includes('JSON 解析失败'))).toBe(true);
  });

  it('证据包、报告、指标与清单异常', () => {
    let built = buildDelivery();
    write(built.dir, '04-evidence-pack/evidence.zip', 'not-a-zip');
    let errors = errorsOf(built.dir);
    expect(errors.some((item) => item.includes('不是有效的 ZIP 文件'))).toBe(true);
    expect(errors.some((item) => item.includes('哈希与 scan.json 不一致'))).toBe(true);

    built = buildDelivery();
    const scanPath = '04-evidence-pack/scan.json';
    const scanOriginal = JSON.parse(
      fs.readFileSync(path.join(built.dir, scanPath), 'utf8'),
    ) as Record<string, unknown>;
    const scanVariants: Array<{ mutate: (doc: Record<string, unknown>) => void; expected: string }> = [
      { mutate: (doc) => { doc.hits = [{ file: 'x', line: 1, kind: 'k', sample: 's' }]; }, expected: '脱敏扫描存在命中' },
      { mutate: (doc) => { doc.scans = 'bad'; }, expected: '缺少 scans 数组' },
      { mutate: (doc) => { doc.scans = [{ dir: 'x', files_scanned: 1, hits: 2 }]; }, expected: '扫描记录存在命中' },
      { mutate: (doc) => { doc.scans = ['bad']; }, expected: '扫描记录存在命中' },
      { mutate: (doc) => { (doc.packed as Record<string, unknown>).zip_sha256 = 'bad'; }, expected: '哈希与 scan.json 不一致' },
    ];
    for (const variant of scanVariants) {
      built = buildDelivery();
      const copy = JSON.parse(JSON.stringify(scanOriginal)) as Record<string, unknown>;
      variant.mutate(copy);
      write(built.dir, scanPath, JSON.stringify(copy));
      expect(errorsOf(built.dir).some((item) => item.includes(variant.expected))).toBe(true);
    }
    built = buildDelivery();
    write(built.dir, scanPath, '{bad');
    expect(errorsOf(built.dir).some((item) => item.includes('JSON 解析失败'))).toBe(true);

    built = buildDelivery();
    write(
      built.dir,
      '05-delivery-report/delivery-report.json',
      JSON.stringify({
        task_id: '',
        generated_at: '',
        coverage: 'bad',
        defect_candidates: 'bad',
        open_questions: 1,
        warnings: 'bad',
      }),
    );
    errors = errorsOf(built.dir);
    for (const field of ['task_id', 'generated_at', 'coverage', 'defect_candidates', 'open_questions', 'warnings']) {
      expect(errors.some((item) => item.includes(field))).toBe(true);
    }
    built = buildDelivery();
    const reportOriginal = JSON.parse(
      fs.readFileSync(path.join(built.dir, '05-delivery-report/delivery-report.json'), 'utf8'),
    ) as Record<string, unknown>;
    write(
      built.dir,
      '05-delivery-report/delivery-report.json',
      JSON.stringify({ ...reportOriginal, task_id: 'task-other' }),
    );
    expect(errorsOf(built.dir).some((item) => item.includes('task_id 与用例集不一致'))).toBe(true);

    built = buildDelivery();
    write(built.dir, '05-delivery-report/delivery-report.json', '{bad');
    expect(errorsOf(built.dir).some((item) => item.includes('JSON 解析失败'))).toBe(true);
    built = buildDelivery();
    write(built.dir, '05-delivery-report/delivery-report.md', '');
    expect(errorsOf(built.dir).some((item) => item.includes('delivery-report.md 内容为空'))).toBe(
      true,
    );

    built = buildDelivery();
    write(
      built.dir,
      'metrics.json',
      JSON.stringify({ task_id: '', generated_at: '', counts: 'x', coverage: 'y' }),
    );
    errors = errorsOf(built.dir);
    expect(errors.some((item) => item.includes('缺少 task_id 或 generated_at'))).toBe(true);
    expect(errors.some((item) => item.includes('缺少 counts 或 coverage'))).toBe(true);
    built = buildDelivery();
    const metricsOriginal = JSON.parse(
      fs.readFileSync(path.join(built.dir, 'metrics.json'), 'utf8'),
    ) as Record<string, unknown>;
    write(built.dir, 'metrics.json', JSON.stringify({ ...metricsOriginal, task_id: 'task-other' }));
    expect(errorsOf(built.dir).some((item) => item.includes('task_id 与用例集不一致'))).toBe(true);

    built = buildDelivery();
    write(built.dir, 'metrics.json', '{bad');
    expect(errorsOf(built.dir).some((item) => item.includes('JSON 解析失败'))).toBe(true);

    built = buildDelivery();
    const manifestOriginal = JSON.parse(
      fs.readFileSync(path.join(built.dir, 'delivery-manifest.json'), 'utf8'),
    ) as { hashes: Record<string, string> };
    delete manifestOriginal.hashes['metrics.json'];
    write(built.dir, 'delivery-manifest.json', JSON.stringify(manifestOriginal));
    expect(
      errorsOf(built.dir).some((item) => item.includes('清单缺少必需文件：metrics.json')),
    ).toBe(true);

    built = buildDelivery();
    write(built.dir, 'delivery-manifest.json', JSON.stringify({ task_id: 'task-1' }));
    expect(errorsOf(built.dir).some((item) => item.includes('清单缺少 hashes'))).toBe(true);
    built = buildDelivery();
    write(
      built.dir,
      'delivery-manifest.json',
      JSON.stringify({ hashes: { 'missing.txt': 'abc' } }),
    );
    expect(errorsOf(built.dir).some((item) => item.includes('清单文件不存在：missing.txt'))).toBe(
      true,
    );
    built = buildDelivery();
    write(
      built.dir,
      'delivery-manifest.json',
      JSON.stringify({ hashes: { 'metrics.json': 'wrong' } }),
    );
    expect(errorsOf(built.dir).some((item) => item.includes('文件哈希不一致：metrics.json'))).toBe(
      true,
    );
    built = buildDelivery();
    write(built.dir, 'delivery-manifest.json', '{bad');
    expect(errorsOf(built.dir).some((item) => item.includes('JSON 解析失败'))).toBe(true);
  });

  it('结构校验不通过时拒绝加载交付包', () => {
    const built = buildDelivery();
    fs.rmSync(path.join(built.dir, 'metrics.json'));
    expect(() => loadDeliveryBundle(built.dir)).toThrow(/交付包结构校验未通过/);
  });
});
