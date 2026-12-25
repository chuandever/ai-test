import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import YAML from 'yaml';

import {
  loadDeliveryBundle,
  validateDelivery,
  writeDelivery,
  type DeliveryInput,
} from '../../../src/deliver/index.js';
import { cleanup, tempDir } from '../../helpers.js';
import {
  attribution,
  createRunDir,
  makeCase,
  makeFailedRun,
  makePlan,
  makeRun,
  makeTestPoint,
  makeVerdict,
} from './fixtures.js';

const dirs: string[] = [];

function rootDir(): string {
  const dir = tempDir('aitest-deliver-');
  dirs.push(dir);
  return dir;
}

function errorCodeOf(action: () => unknown): string {
  try {
    action();
  } catch (error) {
    return (error as { code?: string }).code ?? 'UNKNOWN';
  }
  throw new Error('expected error');
}

interface Fixture {
  root: string;
  runDirs: string[];
  input: DeliveryInput;
}

function buildFixture(): Fixture {
  const root = rootDir();
  const runPass = createRunDir(root, 'run-1', { runId: 'run-1', caseId: 'tc-pass' });
  const runFail = createRunDir(root, 'run-2', {
    runId: 'run-2',
    caseId: 'tc-fail',
    status: 'failed',
    files: { 'network.jsonl': '{"status":200}\n', 'console.jsonl': '{"text":"ok"}\n' },
  });
  const probeDir = path.join(root, 'probe');
  fs.mkdirSync(probeDir, { recursive: true });
  fs.writeFileSync(path.join(probeDir, 'notes.md'), '探针记录\n');
  const scanDir = path.join(root, 'extra-scan');
  fs.mkdirSync(scanDir, { recursive: true });
  fs.writeFileSync(path.join(scanDir, 'info.txt'), '外部证据\n');
  const caseFail = makeCase('tc-fail', {
    title: '提交失败',
    test_point_ids: ['tp-1'],
    expected_items: [{ id: 'ei-1', description: '提交成功', criterion: 'machine' }],
    raw: {
      id: 'tc-fail',
      title: '提交失败',
      password: 'topsecret',
      expected_items: [{ id: 'ei-1', description: '提交成功', criterion: 'machine' }],
      steps: [
        { id: 'open', action: 'goto', url: '/login' },
        { id: 'fill', action: 'fill', selector: '#username', value_ref: 'env:USER' },
        { id: 'submit', action: 'click', selector: '#submit' },
        { id: 'check', action: 'expect_text', selector: '#error', contains: '失败' },
      ],
    },
  });
  const input: DeliveryInput = {
    task_id: 'task-1',
    task_dir: path.join(root, 'tasks', 'task-1'),
    generated_at: '2026-12-25T09:00:00.000Z',
    language: 'zh-CN',
    base_url: 'http://127.0.0.1:4173',
    target_commit: 'commit:abc1234',
    plan: makePlan({
      plan_id: 'plan-1',
      objective: '覆盖登录闭环',
      test_points: [
        makeTestPoint('tp-1', '登录'),
        makeTestPoint('tp-2', '文章'),
      ],
      questions: [
        { question_id: 'q-1', topic: 'scope', question: '计划待确认', blocking: false, ask_at: 'task' },
        { question_id: 'q-2', topic: 'scope', question: '对象问题', blocking: true, ask_at: 'task' },
      ],
    }),
    cases: [
      makeCase('tc-pass', {
        raw: {
          id: 'tc-pass',
          title: '用例 tc-pass',
          password: 'pass-secret',
          steps: [
            { id: 'open', action: 'goto', path: '/login' },
            { id: 'check', action: 'expect_visible', selector: '#home' },
          ],
        },
      }),
      caseFail,
    ],
    runs: [
      {
        case_id: 'tc-pass',
        run: makeRun({ run_id: 'run-1' }),
        verdict: makeVerdict({
          caseId: 'tc-pass',
          runId: 'run-1',
          status: 'pass',
          taskId: 'task-1',
        }),
        run_dir: 'runs/run-1',
      },
      {
        case_id: 'tc-fail',
        run: makeFailedRun(),
        verdict: makeVerdict({
          caseId: 'tc-fail',
          runId: 'run-2',
          status: 'fail',
          taskId: 'task-1',
          attribution: attribution({
            evidence_refs: ['runs/run-2/result.json', 'runs/run-2/screenshots/fail.png'],
          }),
          warnings: [
            'material_truncated:gap-w:材料 m1 内容已截断（原始 100 字符，保留 50 字符）',
            '其它判定警告',
          ],
        }),
      },
    ],
    evidence: {
      runs: [runPass, runFail],
      probe_dir: probeDir,
      scan_dirs: [scanDir],
      warnings: ['证据采集提示'],
    },
    open_questions: [
      '人工问题',
      { question: '对象问题2', kind: 'custom', source: 'manual', blocking: true },
      { question: '   ' },
    ],
    warnings: ['顶层警告', '顶层警告'],
    material_gaps: [
      {
        code: 'material_truncated',
        message: '材料 m1 内容已截断（原始 100 字符，保留 50 字符）',
        needed_from: 'log:run-1',
      },
      { code: 'other_gap', message: '普通缺口', gap_id: 'gap-raw' },
    ],
  };
  return { root, runDirs: [runPass, runFail], input };
}

afterEach(() => {
  while (dirs.length > 0) {
    cleanup(dirs.pop() as string);
  }
});

describe('writeDelivery 五件套落盘与交付报告', () => {
  it('生成完整五件套、报告内容、脱敏与只读加载', () => {
    const { input } = buildFixture();
    const result = writeDelivery(input);
    expect(result.validation.valid).toBe(true);
    expect(result.delivery_dir).toBe(path.join(input.task_dir as string, 'delivery'));
    for (const required of [
      '01-test-plan/test-plan.yaml',
      '01-test-plan/summary.md',
      '02-cases/cases.yaml',
      '02-cases/coverage-map.json',
      '03-run-results/run-results.json',
      '04-evidence-pack/evidence.zip',
      '04-evidence-pack/scan.json',
      '05-delivery-report/delivery-report.json',
      '05-delivery-report/delivery-report.md',
      'metrics.json',
      'delivery-manifest.json',
    ]) {
      expect(result.files).toContain(required);
      expect(fs.existsSync(path.join(result.delivery_dir, required))).toBe(true);
    }

    const bundle = result.bundle;
    expect(bundle.task_id).toBe('task-1');
    expect(bundle.delivery_report.overall_status).toBe('fail');
    expect(bundle.test_plan.summary).toContain('# 测试计划摘要');
    expect(bundle.test_plan.summary).toContain('tp-1：登录');
    expect(bundle.cases).toHaveLength(2);
    expect(bundle.run_results).toHaveLength(2);

    expect(bundle.coverage).toMatchObject({
      test_points_total: 2,
      test_points_covered: 1,
      coverage_ratio: 0.5,
      cases_total: 2,
      expected_items_total: 2,
      expected_items_with_source: 1,
      expected_source_coverage: 0.5,
      expected_items_verified: 1,
      expected_items_failed: 1,
      expected_items_unverified: 0,
      evidence_completeness: 0.75,
    });
    expect(bundle.coverage.verdict_counts).toEqual({
      pass: 1,
      fail: 1,
      blocked: 0,
      unverified: 0,
    });

    expect(bundle.delivery_report.defect_candidates).toHaveLength(1);
    const defect = bundle.delivery_report.defect_candidates[0];
    expect(defect).toMatchObject({
      case_id: 'tc-fail',
      title: '提交失败',
      verdict_status: 'fail',
      reason_code: 'assertion_failed',
      attribution_category: 'product_defect',
      attribution_confidence: 'medium',
      expected_items_failed: ['ei-1'],
    });
    expect(defect.repro_steps[0]).toBe('1. 访问 http://127.0.0.1:4173/login');
    expect(defect.repro_steps[1]).toBe('2. 在 #username 填入 env:USER');
    expect(defect.repro_steps[3]).toContain('确认 #error 文本包含 失败');
    expect(defect.evidence_refs).toEqual(
      expect.arrayContaining(['runs/run-2/screenshots/fail.png', 'runs/run-2/result.json']),
    );

    const kinds = bundle.delivery_report.open_questions.map((item) => item.kind);
    expect(kinds.filter((kind) => kind === 'material_truncated')).toHaveLength(1);
    expect(kinds).toEqual(
      expect.arrayContaining([
        'other',
        'custom',
        'plan_question',
        'verdict_warning',
        'material_gap',
      ]),
    );
    expect(
      bundle.delivery_report.open_questions.filter((item) => item.kind === 'plan_question'),
    ).toHaveLength(2);
    expect(
      bundle.delivery_report.open_questions.find((item) => item.question === '对象问题'),
    ).toMatchObject({ blocking: true, source: 'plan', kind: 'plan_question' });
    expect(
      bundle.delivery_report.open_questions.find((item) => item.question === '对象问题2'),
    ).toMatchObject({ blocking: true, source: 'manual', kind: 'custom' });
    expect(bundle.delivery_report.warnings).toEqual(
      expect.arrayContaining([
        '顶层警告',
        '证据采集提示',
        '其它判定警告',
        'material_truncated:gap-w:材料 m1 内容已截断（原始 100 字符，保留 50 字符）',
      ]),
    );
    expect(
      bundle.delivery_report.warnings.filter((item) =>
        item.startsWith('material_truncated:'),
      ),
    ).toEqual([
      'material_truncated:gap-w:材料 m1 内容已截断（原始 100 字符，保留 50 字符）',
    ]);
    expect(bundle.delivery_report.target_commit).toBe('commit:abc1234');
    expect(bundle.metrics.counts).toMatchObject({
      cases: 2,
      defect_candidates: 1,
      open_questions: bundle.delivery_report.open_questions.length,
    });
    expect(bundle.metrics.evidence.hits).toBe(0);
    expect(bundle.metrics.duration_ms).toBe(75000);
    expect(bundle.evidence_pack.scans).toHaveLength(4);
    expect(bundle.evidence_pack.zip_sha256).toMatch(/^[0-9a-f]{64}$/);

    const serialized = JSON.stringify(bundle);
    expect(serialized).not.toContain('topsecret');
    expect(serialized).not.toContain('pass-secret');

    const planOnDisk = YAML.parse(
      fs.readFileSync(path.join(result.delivery_dir, '01-test-plan/test-plan.yaml'), 'utf8'),
    ) as Record<string, unknown>;
    expect(planOnDisk).toMatchObject({ plan_id: 'plan-1', objective: '覆盖登录闭环' });
    const summaryOnDisk = fs.readFileSync(
      path.join(result.delivery_dir, '01-test-plan/summary.md'),
      'utf8',
    );
    expect(summaryOnDisk).toContain('# 测试计划摘要');
    const casesOnDisk = YAML.parse(
      fs.readFileSync(path.join(result.delivery_dir, '02-cases/cases.yaml'), 'utf8'),
    ) as { cases: Array<Record<string, unknown>> };
    expect(casesOnDisk.cases).toHaveLength(2);
    expect(casesOnDisk.cases[0]?.confirmed).toBe(true);
    const coverageMap = JSON.parse(
      fs.readFileSync(path.join(result.delivery_dir, '02-cases/coverage-map.json'), 'utf8'),
    ) as Record<string, unknown>;
    expect(coverageMap.uncovered_test_point_ids).toEqual(['tp-2']);
    const runResults = JSON.parse(
      fs.readFileSync(path.join(result.delivery_dir, '03-run-results/run-results.json'), 'utf8'),
    ) as { results: unknown[] };
    expect(runResults.results).toHaveLength(2);
    const scan = JSON.parse(
      fs.readFileSync(path.join(result.delivery_dir, '04-evidence-pack/scan.json'), 'utf8'),
    ) as Record<string, unknown>;
    expect(scan.hits).toEqual([]);
    expect(scan.scans).toHaveLength(4);
    const markdown = fs.readFileSync(
      path.join(result.delivery_dir, '05-delivery-report/delivery-report.md'),
      'utf8',
    );
    expect(markdown).toContain('# 交付报告：task-1');
    expect(markdown).toContain('## 4. 缺陷候选与复现步骤');
    expect(markdown).toContain('1. 访问 http://127.0.0.1:4173/login');
    expect(markdown).toContain('## 5. 待确认问题');
    expect(markdown).toContain('material_truncated');
    expect(markdown).toContain('## 7. 证据包');
    expect(markdown).toContain('## 8. 指标');
    expect(markdown).toContain('目标版本：commit:abc1234');
    const manifest = JSON.parse(
      fs.readFileSync(path.join(result.delivery_dir, 'delivery-manifest.json'), 'utf8'),
    ) as { hashes: Record<string, string> };
    expect(manifest.hashes['metrics.json']).toMatch(/^[0-9a-f]{64}$/);

    const loaded = loadDeliveryBundle(result.delivery_dir);
    expect(loaded.task_id).toBe('task-1');
    expect(loaded.cases).toHaveLength(2);
    expect(loaded.cases[0]?.case_file).toBeUndefined();
    expect(loaded.run_results).toHaveLength(2);
    expect(loaded.coverage).toEqual(bundle.coverage);
    expect(loaded.test_plan.plan_id).toBe('plan-1');
    expect(loaded.test_plan.summary).toContain('# 测试计划摘要');
    expect(loaded.test_plan.raw).toMatchObject({ plan_id: 'plan-1' });
    expect(loaded.evidence_pack.zip_path).toBe('04-evidence-pack/evidence.zip');
    expect(loaded.evidence_pack.zip_sha256).toBe(bundle.evidence_pack.zip_sha256);
    expect(loaded.evidence_pack.warnings).toEqual(expect.arrayContaining(['证据采集提示']));
    expect(loaded.delivery_report.overall_status).toBe('fail');
    expect(loaded.metrics.counts.cases).toBe(2);
    expect(loaded.warnings).toEqual(bundle.warnings);

    const validated = validateDelivery(result.delivery_dir);
    expect(validated.valid).toBe(true);
    expect(validated.pieces.every((piece) => piece.present)).toBe(true);
  });

  it('敏感键的非字符串值同样统一脱敏', () => {
    const root = rootDir();
    const runDir = createRunDir(root, 'run-1', { runId: 'run-1', caseId: 'tc-1' });
    const result = writeDelivery({
      task_id: 'task-redact',
      delivery_dir: path.join(root, 'delivery-redact'),
      plan: makePlan({ task_id: 'task-redact', questions: [] }),
      cases: [
        makeCase('tc-1', {
          raw: {
            id: 'tc-1',
            title: '脱敏用例',
            steps: [],
            password: 123456,
            token: { value: 'nested-secret' },
            apikey: ['list-secret'],
            username: 'alice@example.com',
            require_write_authorization: false,
            nested: { password: 654321, list: [{ token: 'deep-secret' }] },
          },
        }),
      ],
      runs: [
        {
          case_id: 'tc-1',
          run: makeRun({ run_id: 'run-1' }),
          verdict: makeVerdict({
            taskId: 'task-redact',
            caseId: 'tc-1',
            runId: 'run-1',
            status: 'pass',
          }),
        },
      ],
      evidence: { runs: [runDir] },
    });
    const serialized = JSON.stringify(result.bundle);
    for (const secret of [
      '123456',
      'nested-secret',
      'list-secret',
      'alice@example.com',
      '654321',
      'deep-secret',
    ]) {
      expect(serialized).not.toContain(secret);
    }
    const casesYaml = fs.readFileSync(
      path.join(result.delivery_dir, '02-cases/cases.yaml'),
      'utf8',
    );
    expect(casesYaml).not.toContain('nested-secret');
    expect(casesYaml).not.toContain('list-secret');
    expect(casesYaml).toContain('***');
    const rawCase = (result.bundle.cases[0]?.raw ?? {}) as Record<string, unknown>;
    expect(rawCase.password).toBe('***');
    expect(rawCase.token).toBe('***');
    expect(rawCase.apikey).toBe('***');
    expect(rawCase.username).not.toBe('alice@example.com');
    expect(rawCase.require_write_authorization).toBe(false);
    expect(result.validation.valid).toBe(true);
  });

  it('全部通过时输出 pass 报告与空缺陷候选', () => {
    const root = rootDir();
    const runDir = createRunDir(root, 'run-1', { runId: 'run-1', caseId: 'tc-1' });
    const input: DeliveryInput = {
      task_id: 'task-pass',
      delivery_dir: path.join(root, 'out-delivery'),
      generated_at: new Date('2026-12-25T10:00:00.000Z'),
      plan_summary: '自定义计划摘要\n',
      plan: makePlan({
        task_id: 'task-pass',
        plan_id: 'plan-pass',
        objective: '冒烟',
        test_points: [],
        coverage_targets: [],
        strategy: {
          risk_formula: 'likelihood*impact',
          scale: '1-5',
          high_risk_threshold: 12,
          autonomy_level: 'L1',
          phases: [],
        },
      }),
      cases: [makeCase('tc-1', { expected_items: [] })],
      runs: [
        {
          case_id: 'tc-1',
          run: makeRun({ run_id: 'run-1' }),
          verdict: makeVerdict({
            taskId: 'task-pass',
            caseId: 'tc-1',
            runId: 'run-1',
            status: 'pass',
          }),
        },
      ],
      evidence: { runs: [runDir] },
    };
    const result = writeDelivery(input);
    expect(result.delivery_dir).toBe(path.join(root, 'out-delivery'));
    expect(result.bundle.delivery_report.overall_status).toBe('pass');
    expect(result.bundle.delivery_report.defect_candidates).toEqual([]);
    expect(result.bundle.delivery_report.open_questions).toEqual([]);
    expect(result.bundle.delivery_report.warnings).toEqual([]);
    expect(result.bundle.coverage).toMatchObject({
      test_points_total: 0,
      coverage_ratio: 1,
      expected_items_total: 0,
      expected_source_coverage: 1,
      evidence_completeness: 1,
    });
    expect(result.bundle.metrics.duration_ms).toBe(30000);
    const markdown = fs.readFileSync(
      path.join(result.delivery_dir, '05-delivery-report/delivery-report.md'),
      'utf8',
    );
    expect(markdown).toContain('无缺陷候选');
    expect(markdown).toContain('无待确认问题');
    expect(markdown).toContain('无警告');
    expect(markdown).toContain('测试点：无');
    expect(markdown).not.toContain('目标版本');
    const planYaml = fs.readFileSync(
      path.join(result.delivery_dir, '01-test-plan/test-plan.yaml'),
      'utf8',
    );
    expect(planYaml).toContain('plan_id: plan-pass');
    expect(
      fs.readFileSync(path.join(result.delivery_dir, '01-test-plan/summary.md'), 'utf8'),
    ).toBe('自定义计划摘要\n');
  });

  it('覆盖 blocked/unverified 状态、缺陷候选归因与未知归因', () => {
    const root = rootDir();
    const runDir = createRunDir(root, 'run-1', { runId: 'run-1', caseId: 'tc-a' });
    const makeInput = (
      id: string,
      verdict: ReturnType<typeof makeVerdict>,
      run = makeRun({ run_id: verdict.run_id }),
    ): DeliveryInput => ({
      task_id: 'task-1',
      delivery_dir: path.join(root, `delivery-${id}`),
      plan: makePlan({ task_id: 'task-1', plan_id: 'plan-1', objective: '验证', questions: [] }),
      cases: [makeCase('tc-a')],
      runs: [{ case_id: 'tc-a', run, verdict }],
      evidence: { runs: [runDir] },
    });

    const blockedEnv = makeVerdict({
      caseId: 'tc-a',
      status: 'blocked',
      attribution: attribution({ case_id: 'tc-a', category: 'environment', hypothesis: '环境不可用' }),
    });
    const blockedResult = writeDelivery(makeInput('blocked-env', blockedEnv, makeRun({ run_id: 'run-1', status: 'blocked' })));
    expect(blockedResult.bundle.delivery_report.overall_status).toBe('blocked');
    expect(blockedResult.bundle.delivery_report.defect_candidates).toEqual([]);
    expect(
      blockedResult.bundle.delivery_report.open_questions.find((item) => item.kind === 'manual_review'),
    ).toMatchObject({ blocking: true });
    const blockedMarkdown = fs.readFileSync(
      path.join(blockedResult.delivery_dir, '05-delivery-report/delivery-report.md'),
      'utf8',
    );
    expect(blockedMarkdown).toContain('[阻塞][manual_review]');

    const blockedDefect = makeVerdict({
      caseId: 'tc-a',
      status: 'blocked',
      attribution: attribution({ case_id: 'tc-a', category: 'product_defect' }),
    });
    const defectResult = writeDelivery(makeInput('blocked-defect', blockedDefect, makeRun({ run_id: 'run-1', status: 'blocked' })));
    expect(defectResult.bundle.delivery_report.overall_status).toBe('blocked');
    expect(defectResult.bundle.delivery_report.defect_candidates).toHaveLength(1);
    expect(defectResult.bundle.delivery_report.defect_candidates[0]?.verdict_status).toBe('blocked');
    expect(
      defectResult.bundle.delivery_report.open_questions.some((item) => item.kind === 'manual_review'),
    ).toBe(false);

    const unverified = makeVerdict({ caseId: 'tc-a', status: 'unverified' });
    const unverifiedResult = writeDelivery(makeInput('unverified', unverified));
    expect(unverifiedResult.bundle.delivery_report.overall_status).toBe('unverified');
    expect(unverifiedResult.bundle.delivery_report.defect_candidates).toEqual([]);
    expect(
      unverifiedResult.bundle.delivery_report.open_questions.find((item) => item.kind === 'manual_review'),
    ).toMatchObject({ blocking: false });
  });

  it('接受符合 Schema 的测试计划并处理无效时间与无来源任务', () => {
    const root = rootDir();
    const runDir = createRunDir(root, 'run-1', { runId: 'run-1', caseId: 'tc-1' });
    const plan = makePlan({
      task_id: 'task-schema',
      plan_id: 'plan-schema',
      objective: '覆盖登录闭环',
      questions: [],
    });
    const input: DeliveryInput = {
      task_id: 'task-schema',
      delivery_dir: path.join(root, 'delivery'),
      plan,
      cases: [makeCase('tc-1')],
      runs: [
        {
          case_id: 'tc-1',
          run: makeRun({
            run_id: 'run-1',
            started_at: 'bad-start',
            finished_at: 'bad-end',
          }),
          verdict: makeVerdict({ taskId: 'task-schema', caseId: 'tc-1', runId: 'run-1', status: 'pass' }),
        },
      ],
      evidence: { runs: [runDir] },
    };
    const result = writeDelivery(input);
    expect(result.bundle.delivery_report.plan.plan_id).toBe('plan-schema');
    expect(result.bundle.test_plan.summary).toContain('测试点');
    expect(result.bundle.metrics.duration_ms).toBeNull();
  });
});

describe('writeDelivery 输入与结构校验', () => {
  it('基础输入缺失与格式错误', () => {
    const root = rootDir();
    const runDir = createRunDir(root, 'run-1', { runId: 'run-1', caseId: 'tc-1' });
    const base = (): DeliveryInput => ({
      task_id: 'task-1',
      delivery_dir: path.join(root, `delivery-${Math.random().toString(36).slice(2)}`),
      plan: makePlan({ task_id: 'task-1', plan_id: 'plan-1', objective: '目标', questions: [] }),
      cases: [makeCase('tc-1')],
      runs: [
        {
          case_id: 'tc-1',
          run: makeRun({ run_id: 'run-1' }),
          verdict: makeVerdict({ caseId: 'tc-1', runId: 'run-1', status: 'pass' }),
        },
      ],
      evidence: { runs: [runDir] },
    });

    expect(errorCodeOf(() => writeDelivery({ ...base(), task_id: ' ' }))).toBe('USAGE');
    const noDir = base();
    delete noDir.delivery_dir;
    expect(errorCodeOf(() => writeDelivery(noDir))).toBe('USAGE');
    expect(errorCodeOf(() => writeDelivery({ ...base(), plan: null }))).toBe('BLOCKED');
    expect(
      errorCodeOf(() => writeDelivery({ ...base(), plan: { plan_id: 'plan-1', objective: '目标' } })),
    ).toBe('CONFIG');
    expect(
      errorCodeOf(() =>
        writeDelivery({
          ...base(),
          plan: makePlan({ schema: 'aitest/test-plan@2' }),
        }),
      ),
    ).toBe('CONFIG');
    expect(
      errorCodeOf(() =>
        writeDelivery({
          ...base(),
          plan: { schema: 'aitest/test-plan@1', plan_id: 'p', objective: 'o' },
        }),
      ),
    ).toBe('CONFIG');
    expect(
      errorCodeOf(() =>
        writeDelivery({
          ...base(),
          plan: makePlan({ plan_id: '' }),
        }),
      ),
    ).toBe('CONFIG');
    expect(errorCodeOf(() => writeDelivery({ ...base(), cases: [] }))).toBe('BLOCKED');
    expect(
      errorCodeOf(() => writeDelivery({ ...base(), cases: [null as unknown as ReturnType<typeof makeCase>] })),
    ).toBe('CONFIG');
    expect(
      errorCodeOf(() =>
        writeDelivery({
          ...base(),
          cases: [makeCase('tc-1', { raw: { title: 'no id' }, case_id: '' as string })],
        }),
      ),
    ).toBe('CONFIG');
    expect(
      errorCodeOf(() => writeDelivery({ ...base(), cases: [makeCase('tc-1'), makeCase('tc-1')] })),
    ).toBe('CONFIG');
    expect(
      errorCodeOf(() =>
        writeDelivery({ ...base(), cases: [makeCase('tc-1', { confirmed: false })] }),
      ),
    ).toBe('BLOCKED');
    expect(
      errorCodeOf(() =>
        writeDelivery({
          ...base(),
          cases: [makeCase('tc-1', { confirmed: undefined as unknown as boolean })],
        }),
      ),
    ).toBe('BLOCKED');
  });

  it('运行结果与判定结构错误', () => {
    const root = rootDir();
    const runDir = createRunDir(root, 'run-1', { runId: 'run-1', caseId: 'tc-1' });
    const base = (): DeliveryInput => ({
      task_id: 'task-1',
      delivery_dir: path.join(root, `delivery-${Math.random().toString(36).slice(2)}`),
      plan: makePlan({ task_id: 'task-1', plan_id: 'plan-1', objective: '目标', questions: [] }),
      cases: [makeCase('tc-1')],
      runs: [
        {
          case_id: 'tc-1',
          run: makeRun({ run_id: 'run-1' }),
          verdict: makeVerdict({ caseId: 'tc-1', runId: 'run-1', status: 'pass' }),
        },
      ],
      evidence: { runs: [runDir] },
    });
    const withRun = (patch: Record<string, unknown> | null): DeliveryInput => ({
      ...base(),
      runs: [patch as unknown as DeliveryInput['runs'][number]],
    });

    expect(errorCodeOf(() => writeDelivery({ ...base(), runs: [] }))).toBe('BLOCKED');
    expect(errorCodeOf(() => writeDelivery(withRun(null)))).toBe('CONFIG');
    expect(errorCodeOf(() => writeDelivery(withRun({ run: makeRun() })))).toBe('CONFIG');
    const unknown = base();
    unknown.runs[0].case_id = 'tc-unknown';
    expect(errorCodeOf(() => writeDelivery(unknown))).toBe('CONFIG');
    const duplicate = base();
    duplicate.runs.push({ ...duplicate.runs[0] });
    expect(errorCodeOf(() => writeDelivery(duplicate))).toBe('CONFIG');
    const noVerdict = base();
    delete (noVerdict.runs[0] as unknown as Record<string, unknown>).verdict;
    expect(errorCodeOf(() => writeDelivery(noVerdict))).toBe('CONFIG');
    const badVerdict = base();
    delete (badVerdict.runs[0].verdict as unknown as Record<string, unknown>).status;
    expect(errorCodeOf(() => writeDelivery(badVerdict))).toBe('CONFIG');
    const mismatch = base();
    mismatch.runs[0].verdict.case_id = 'other-case';
    expect(errorCodeOf(() => writeDelivery(mismatch))).toBe('CONFIG');
    const runIdMismatch = base();
    runIdMismatch.runs[0].verdict.run_id = 'run-other';
    expect(errorCodeOf(() => writeDelivery(runIdMismatch))).toBe('CONFIG');
    const taskIdMismatch = base();
    taskIdMismatch.runs[0].verdict.task_id = 'task-other';
    expect(errorCodeOf(() => writeDelivery(taskIdMismatch))).toBe('CONFIG');
    const noRun = base();
    delete (noRun.runs[0] as unknown as Record<string, unknown>).run;
    expect(errorCodeOf(() => writeDelivery(noRun))).toBe('CONFIG');
    const noRunId = base();
    delete (noRunId.runs[0].run as unknown as Record<string, unknown>).run_id;
    expect(errorCodeOf(() => writeDelivery(noRunId))).toBe('CONFIG');
    const badStatus = base();
    (badStatus.runs[0].run as unknown as Record<string, unknown>).status = 'weird';
    expect(errorCodeOf(() => writeDelivery(badStatus))).toBe('CONFIG');
    const noSteps = base();
    delete (noSteps.runs[0].run as unknown as Record<string, unknown>).steps;
    expect(errorCodeOf(() => writeDelivery(noSteps))).toBe('CONFIG');
    const noSummary = base();
    delete (noSummary.runs[0].run as unknown as Record<string, unknown>).summary;
    expect(errorCodeOf(() => writeDelivery(noSummary))).toBe('CONFIG');

    const missingCase = base();
    missingCase.cases.push(makeCase('tc-2'));
    expect(errorCodeOf(() => writeDelivery(missingCase))).toBe('BLOCKED');
  });

  it('证据缺失与脱敏扫描命中时拒绝打包', () => {
    const root = rootDir();
    const cleanRun = createRunDir(root, 'run-clean', { runId: 'run-1', caseId: 'tc-1' });
    const base = (): DeliveryInput => ({
      task_id: 'task-1',
      delivery_dir: path.join(root, `delivery-${Math.random().toString(36).slice(2)}`),
      plan: makePlan({ task_id: 'task-1', plan_id: 'plan-1', objective: '目标', questions: [] }),
      cases: [makeCase('tc-1')],
      runs: [
        {
          case_id: 'tc-1',
          run: makeRun({ run_id: 'run-1' }),
          verdict: makeVerdict({ caseId: 'tc-1', runId: 'run-1', status: 'pass' }),
        },
      ],
    });
    expect(errorCodeOf(() => writeDelivery(base()))).toBe('CONFIG');
    expect(
      errorCodeOf(() => writeDelivery({ ...base(), evidence: { runs: [] } })),
    ).toBe('CONFIG');

    const dirtyRun = createRunDir(root, 'run-dirty', {
      runId: 'run-2',
      caseId: 'tc-1',
      files: { 'notes.txt': 'password=leaked-secret\n' },
    });
    expect(
      errorCodeOf(() => writeDelivery({ ...base(), evidence: { runs: [dirtyRun] } })),
    ).toBe('CONFIG');
    expect(
      errorCodeOf(() =>
        writeDelivery({ ...base(), evidence: { runs: [cleanRun], scan_dirs: [dirtyRun] } }),
      ),
    ).toBe('CONFIG');
  });
});
