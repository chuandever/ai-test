import fs from 'node:fs';
import path from 'node:path';

import YAML from 'yaml';
import { afterEach, describe, expect, it } from 'vitest';

import { V1Error } from '../../../src/contracts/errors.js';
import {
  buildFixtureInputBundle,
  loadEvaluationSuite,
  selectEvaluationFixtures,
} from '../../../src/eval/fixtures.js';
import type { EvaluationFixture } from '../../../src/eval/types.js';
import { cleanup, tempDir } from '../../helpers.js';

const roots: string[] = [];
const NOW = new Date('2026-12-25T06:00:00.000Z');

afterEach(() => {
  while (roots.length > 0) {
    cleanup(roots.pop() as string);
  }
});

function workspace(): string {
  const dir = tempDir('aitest-eval-fixtures-');
  roots.push(dir);
  return dir;
}

function makeFixture(overrides: Partial<EvaluationFixture> = {}): EvaluationFixture {
  return {
    schema: 'aitest/evaluation-fixture@1',
    fixture_id: 'fp-clean',
    function_point_ids: ['FP-1'],
    variant: 'clean',
    target: {
      base_url: 'http://127.0.0.1:4173',
      reset_ref: 'scripts/reset.sh',
      allowed_hosts: ['127.0.0.1'],
    },
    input_materials: [],
    task_goal: '验证只读闭环',
    acceptance_criteria: [{ id: 'AC-1', text: '页面可见' }],
    ground_truth: { expected_verdict: 'pass', defects: [], manual_review_required: false },
    ...overrides,
  };
}

interface SuiteWriteOptions {
  suiteMeta?: unknown;
  rawSuiteJson?: string;
  fixtures?: Array<{ name: string; content: string }>;
  humanReview?: unknown;
  rawHumanReview?: string;
  noFixturesDir?: boolean;
  emptyFixturesDir?: boolean;
}

function writeSuiteDir(dir: string, options: SuiteWriteOptions = {}): string {
  const suiteDir = path.join(dir, 'suite');
  fs.mkdirSync(suiteDir, { recursive: true });
  if (options.rawSuiteJson !== undefined) {
    fs.writeFileSync(path.join(suiteDir, 'suite.json'), options.rawSuiteJson, 'utf8');
  } else if (options.suiteMeta !== undefined) {
    fs.writeFileSync(path.join(suiteDir, 'suite.json'), JSON.stringify(options.suiteMeta), 'utf8');
  }
  if (options.rawHumanReview !== undefined) {
    fs.writeFileSync(path.join(suiteDir, 'human-review.json'), options.rawHumanReview, 'utf8');
  } else if (options.humanReview !== undefined) {
    fs.writeFileSync(path.join(suiteDir, 'human-review.json'), JSON.stringify(options.humanReview), 'utf8');
  }
  if (options.noFixturesDir === true) {
    return suiteDir;
  }
  const fixturesDir = path.join(suiteDir, 'fixtures');
  fs.mkdirSync(fixturesDir, { recursive: true });
  if (options.emptyFixturesDir === true) {
    return suiteDir;
  }
  const fixtures = options.fixtures ?? [
    { name: 'fp-clean.yaml', content: YAML.stringify(makeFixture()) },
  ];
  for (const item of fixtures) {
    fs.writeFileSync(path.join(fixturesDir, item.name), item.content, 'utf8');
  }
  return suiteDir;
}

function expectEvalInvalid(fn: () => unknown): V1Error {
  let error: unknown;
  try {
    fn();
  } catch (caught) {
    error = caught;
  }
  expect(error).toBeInstanceOf(V1Error);
  const v1 = error as V1Error;
  expect(v1.code).toBe('EVAL_INVALID');
  expect(v1.reasonCode).toBe('suite_schema_invalid');
  return v1;
}

describe('loadEvaluationSuite', () => {
  it('读取 suite.json、fixtures（yaml/yml）与 human-review.json', () => {
    const dir = workspace();
    const suiteDir = writeSuiteDir(dir, {
      suiteMeta: { suite_id: 'suite-demo', project_name: 'demo', environment: { commit: 'abc1234' } },
      fixtures: [
        {
          name: 'b-seeded.yml',
          content: YAML.stringify(
            makeFixture({ fixture_id: 'fp-seeded', variant: 'seeded', ground_truth: { expected_verdict: 'fail', defects: [], manual_review_required: false } }),
          ),
        },
        { name: 'a-clean.yaml', content: YAML.stringify(makeFixture()) },
        { name: 'notes.txt', content: 'ignored' },
      ],
      humanReview: {
        reviewer: 'independent',
        method: 'manual-review',
        cases: {
          'fp-clean': { verdict: 'pass', notes: 'looks good' },
          'fp-seeded': { notes: 'pending' },
        },
      },
    });
    const suite = loadEvaluationSuite(suiteDir);
    expect(suite.suiteId).toBe('suite-demo');
    expect(suite.meta.project_name).toBe('demo');
    expect(suite.fixtures.map((item) => item.fixture.fixture_id)).toEqual(['fp-clean', 'fp-seeded']);
    expect(suite.fixtures[0]?.dir).toBe(path.join(suiteDir, 'fixtures'));
    expect(suite.humanReview).toEqual({
      reviewer: 'independent',
      method: 'manual-review',
      cases: {
        'fp-clean': { verdict: 'pass', notes: 'looks good' },
        'fp-seeded': { notes: 'pending' },
      },
    });
  });

  it('缺少 suite.json 与 human-review.json 时回退目录名与空复核', () => {
    const dir = workspace();
    const suiteDir = path.join(dir, 'named-suite');
    fs.mkdirSync(path.join(suiteDir, 'fixtures'), { recursive: true });
    fs.writeFileSync(path.join(suiteDir, 'fixtures', 'fp.yaml'), YAML.stringify(makeFixture()), 'utf8');
    const suite = loadEvaluationSuite(suiteDir);
    expect(suite.suiteId).toBe('named-suite');
    expect(suite.meta).toEqual({});
    expect(suite.humanReview).toEqual({ cases: {} });
  });

  it('套件/夹具不合法时抛 EVAL_INVALID/suite_schema_invalid', () => {
    const missing = path.join(workspace(), 'nope');
    expectEvalInvalid(() => loadEvaluationSuite(missing));

    const badSuiteJson = writeSuiteDir(workspace(), { rawSuiteJson: '[' });
    expectEvalInvalid(() => loadEvaluationSuite(badSuiteJson));

    const arraySuiteJson = writeSuiteDir(workspace(), { rawSuiteJson: '[]' });
    expectEvalInvalid(() => loadEvaluationSuite(arraySuiteJson));

    const badHumanJson = writeSuiteDir(workspace(), { rawHumanReview: '{' });
    expectEvalInvalid(() => loadEvaluationSuite(badHumanJson));

    const arrayHuman = writeSuiteDir(workspace(), { humanReview: [] });
    expectEvalInvalid(() => loadEvaluationSuite(arrayHuman));

    const badCases = writeSuiteDir(workspace(), { humanReview: { cases: [] } });
    expectEvalInvalid(() => loadEvaluationSuite(badCases));

    const badEntry = writeSuiteDir(workspace(), { humanReview: { cases: { 'fp-clean': 'pass' } } });
    expectEvalInvalid(() => loadEvaluationSuite(badEntry));

    const badVerdict = writeSuiteDir(workspace(), {
      humanReview: { cases: { 'fp-clean': { verdict: 'unknown' } } },
    });
    expectEvalInvalid(() => loadEvaluationSuite(badVerdict));

    const noFixtures = writeSuiteDir(workspace(), { noFixturesDir: true });
    expectEvalInvalid(() => loadEvaluationSuite(noFixtures));

    const emptyFixtures = writeSuiteDir(workspace(), { emptyFixturesDir: true });
    expectEvalInvalid(() => loadEvaluationSuite(emptyFixtures));

    const badYaml = writeSuiteDir(workspace(), {
      fixtures: [{ name: 'bad.yaml', content: 'schema: [' }],
    });
    expectEvalInvalid(() => loadEvaluationSuite(badYaml));

    const badSchema = writeSuiteDir(workspace(), {
      fixtures: [{ name: 'bad.yaml', content: YAML.stringify({ schema: 'aitest/evaluation-fixture@1' }) }],
    });
    expectEvalInvalid(() => loadEvaluationSuite(badSchema));

    const duplicate = writeSuiteDir(workspace(), {
      fixtures: [
        { name: 'a.yaml', content: YAML.stringify(makeFixture()) },
        { name: 'b.yaml', content: YAML.stringify(makeFixture()) },
      ],
    });
    expectEvalInvalid(() => loadEvaluationSuite(duplicate));
  });
});

describe('selectEvaluationFixtures', () => {
  it('按 variant 过滤，mixed 返回全部；空集合抛 EVAL_INVALID', () => {
    const suiteDir = writeSuiteDir(workspace(), {
      suiteMeta: { suite_id: 'suite-select' },
      fixtures: [
        { name: 'a.yaml', content: YAML.stringify(makeFixture()) },
        {
          name: 'b.yaml',
          content: YAML.stringify(
            makeFixture({
              fixture_id: 'fp-seeded',
              variant: 'seeded',
              ground_truth: { expected_verdict: 'fail', defects: [], manual_review_required: false },
            }),
          ),
        },
      ],
    });
    const suite = loadEvaluationSuite(suiteDir);
    expect(selectEvaluationFixtures(suite, 'clean').map((item) => item.fixture.fixture_id)).toEqual([
      'fp-clean',
    ]);
    expect(selectEvaluationFixtures(suite, 'seeded').map((item) => item.fixture.fixture_id)).toEqual([
      'fp-seeded',
    ]);
    expect(selectEvaluationFixtures(suite, 'mixed')).toHaveLength(2);

    const cleanOnlyDir = writeSuiteDir(workspace(), { suiteMeta: { suite_id: 'clean-only' } });
    const cleanOnly = loadEvaluationSuite(cleanOnlyDir);
    const error = expectEvalInvalid(() => selectEvaluationFixtures(cleanOnly, 'seeded'));
    expect((error.details as Record<string, unknown>).variant).toBe('seeded');
  });
});

describe('buildFixtureInputBundle', () => {
  function loadSingle(fixtureOverrides: Partial<EvaluationFixture> = {}, suiteMeta?: unknown) {
    const dir = workspace();
    const projectDir = path.join(dir, 'project');
    fs.mkdirSync(projectDir, { recursive: true });
    const suiteDir = writeSuiteDir(dir, {
      ...(suiteMeta !== undefined ? { suiteMeta } : {}),
      fixtures: [{ name: 'fp.yaml', content: YAML.stringify(makeFixture(fixtureOverrides)) }],
    });
    const suite = loadEvaluationSuite(suiteDir);
    const loaded = suite.fixtures[0]!;
    return { dir, projectDir, suite, loaded };
  }

  it('默认生成 L3 只读 InputBundle，并从 base_url 推导 allowed_hosts', () => {
    const { projectDir, suite, loaded } = loadSingle();
    const bundle = buildFixtureInputBundle({
      fixture: loaded,
      suite,
      projectDir,
      taskId: 'task-20261225-deadbeef',
      repeat: 1,
      now: NOW,
    });
    expect(bundle.schema).toBe('aitest/input-bundle@1');
    expect(bundle.bundle_id).toMatch(/^bundle-[0-9a-f]{8}$/);
    expect(bundle.project.language).toBe('zh-CN');
    expect(bundle.task.task_id).toBe('task-20261225-deadbeef');
    expect(bundle.task.goal).toBe('验证只读闭环');
    expect(bundle.task.scope).toEqual({ in_scope: ['FP-1'], out_of_scope: [] });
    expect(bundle.task.acceptance_criteria).toEqual([{ id: 'AC-1', text: '页面可见' }]);
    expect(bundle.task.autonomy_level).toBe('L3');
    expect(bundle.task.execution_mode).toBe('readonly');
    expect(bundle.task.delivery).toEqual({
      formats: ['json', 'markdown'],
      language: 'zh-CN',
      include_evidence: true,
    });
    expect(bundle.target).toEqual({
      environments: [
        {
          id: 'eval',
          base_url: 'http://127.0.0.1:4173',
          allowed_hosts: ['127.0.0.1'],
          reset: { mode: 'script', ref: 'scripts/reset.sh' },
        },
      ],
      entry_points: [],
    });
    expect(bundle.execution).toEqual({ write_policy: { status: 'denied' }, capabilities_available: [] });
    expect(bundle.materials).toEqual([]);
    expect(bundle.provenance.built_by).toBe('aitest');
  });

  it('保留自定义自主级别、执行模式、执行配置、鉴权与 suite 项目名', () => {
    const { projectDir, suite, loaded } = loadSingle(
      {
        target: { base_url: 'http://localhost:8080', auth: { enabled: true, login_path: '/login' }, commit: 'abc1234' },
        autonomy_level: 'L2',
        execution_mode: 'full',
        execution: { capabilities_available: ['items.create'], write_policy: { status: 'approved' } },
      },
      { suite_id: 'suite-custom', project_name: 'demo-project' },
    );
    const bundle = buildFixtureInputBundle({
      fixture: loaded,
      suite,
      projectDir,
      taskId: 'task-1',
      repeat: 2,
      now: NOW,
    });
    expect(bundle.project.name).toBe('demo-project');
    expect(bundle.task.autonomy_level).toBe('L2');
    expect(bundle.task.execution_mode).toBe('full');
    expect(bundle.execution).toEqual({
      write_policy: { status: 'approved' },
      capabilities_available: ['items.create'],
    });
    const env = (bundle.target as { environments: Array<Record<string, unknown>> }).environments[0]!;
    expect(env.allowed_hosts).toEqual(['localhost']);
    expect(env.auth).toEqual({ enabled: true, login_path: '/login' });
    expect(env.reset).toBeUndefined();

    const fallback = loadSingle({
      target: { base_url: 'urn:example:test' },
      autonomy_level: 'L9' as unknown as 'L3',
    });
    const fallbackBundle = buildFixtureInputBundle({
      fixture: fallback.loaded,
      suite: fallback.suite,
      projectDir: fallback.projectDir,
      taskId: 'task-2',
      repeat: 1,
      now: NOW,
    });
    expect(fallbackBundle.task.autonomy_level).toBe('L3');
    expect(fallbackBundle.task.execution_mode).toBe('readonly');
    expectEvalInvalid(() =>
      loadSingle({
        execution_mode: 'bogus' as unknown as 'readonly',
      }),
    );
    const fallbackEnv = (fallbackBundle.target as { environments: Array<Record<string, unknown>> })
      .environments[0]!;
    expect(fallbackEnv.allowed_hosts).toEqual(['localhost']);
  });

  it('解析多形态 input_materials 并复制引用文件到项目 inputs 目录', () => {
    const dir = workspace();
    const projectDir = path.join(dir, 'project');
    const fixtureDir = path.join(dir, 'suite', 'fixtures');
    fs.mkdirSync(projectDir, { recursive: true });
    fs.mkdirSync(fixtureDir, { recursive: true });
    fs.writeFileSync(path.join(fixtureDir, 'req.md'), '# 需求\n页面可见', 'utf8');
    fs.writeFileSync(path.join(dir, 'suite', 'doc.md'), '# 文档', 'utf8');

    const fixture = makeFixture({
      input_materials: [
        {
          material_id: 'mat-001',
          kind: 'requirement',
          adapter: 'requirement-markdown',
          source: { kind: 'file', locator: 'req.md', commit: 'c1', ref: 'main' },
          extracted: { status: 'ok', summary: '需求摘要' },
          trust: 'user_provided',
          captured_at: '2026-01-01T00:00:00.000Z',
          title: '需求',
          notes: '来自夹具',
        },
        { material_id: 'mat-002', kind: 'doc', ref: 'doc.md' },
        { kind: 'requirement', content: '内联需求正文' },
        {
          material_id: 'mat-004',
          kind: 'ui_design',
          ref: 'https://example.com/ui.png',
          adapter: 'ui-design',
        },
        { material_id: 'mat-005', kind: 'requirement', ref: 'missing.md' },
        { material_id: 'mat-006', kind: 'doc' },
        {
          material_id: 'mat-007',
          kind: 'env_note',
          source: { kind: 'env', locator: 'BASE_URL', commit: 'c2', ref: 'v1' },
        },
        { material_id: 'mat-008', kind: 'doc', source: { kind: 'file', locator: 'absent.md' } },
        { material_id: 'mat-009', kind: 'doc', source: { kind: 'text', locator: 'inline-text' } },
        { material_id: 'mat-011', kind: 'doc', ref: 'doc.md', adapter: 'text-structured' },
      ],
    });
    const suiteDir = writeSuiteDir(dir, {
      suiteMeta: { suite_id: 'suite-materials' },
      fixtures: [{ name: 'fp.yaml', content: YAML.stringify(fixture) }],
    });
    const suite = loadEvaluationSuite(suiteDir);
    const loaded = suite.fixtures[0]!;
    const bundle = buildFixtureInputBundle({
      fixture: loaded,
      suite,
      projectDir,
      taskId: 'task-1',
      repeat: 1,
      now: NOW,
    });
    expect(bundle.materials).toHaveLength(10);
    const first = bundle.materials[0]!;
    expect(first).toMatchObject({
      material_id: 'mat-001',
      kind: 'requirement',
      adapter: 'requirement-markdown',
      trust: 'user_provided',
      extracted: { status: 'ok', summary: '需求摘要' },
      captured_at: '2026-01-01T00:00:00.000Z',
      title: '需求',
      notes: '来自夹具',
    });
    expect(first.source.kind).toBe('file');
    expect(first.source.locator).toMatch(/^inputs\/bundle-[0-9a-f]{8}\/eval-sources\/mat-001\.md$/);
    expect(first.source.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(first.source.commit).toBe('c1');
    expect(first.source.ref).toBe('main');
    expect(fs.existsSync(path.resolve(projectDir, first.source.locator))).toBe(true);

    const second = bundle.materials[1]!;
    expect(second.source.locator).toMatch(/eval-sources\/mat-002\.md$/);
    expect(second.adapter).toBe('text-structured');

    const inline = bundle.materials[2]!;
    expect(inline.material_id).toBe('mat-003');
    expect(inline.source).toEqual({ kind: 'text', locator: 'mat-003' });
    expect((inline as unknown as { content?: string }).content).toBe('内联需求正文');

    expect(bundle.materials[3]!.source).toEqual({
      kind: 'url',
      locator: 'https://example.com/ui.png',
    });
    expect(bundle.materials[4]!.source).toEqual({ kind: 'file', locator: 'missing.md' });
    expect(bundle.materials[5]!.source).toEqual({ kind: 'text', locator: 'mat-006' });
    expect(bundle.materials[6]!.source).toEqual({
      kind: 'env',
      locator: 'BASE_URL',
      commit: 'c2',
      ref: 'v1',
    });
    expect(bundle.materials[7]!.source).toEqual({ kind: 'file', locator: 'absent.md' });
    expect(bundle.materials[8]!.source).toEqual({ kind: 'text', locator: 'inline-text' });
    expect(bundle.materials[9]!.source.kind).toBe('file');
    expect(bundle.materials[9]!.adapter).toBe('text-structured');
    expect(bundle.provenance.source_hashes).toHaveLength(3);
  });

  it('自动生成 material_id 时避开已占用编号', () => {
    const { projectDir, suite, loaded } = loadSingle({
      input_materials: [
        { material_id: 'mat-002', kind: 'doc', content: 'a' },
        { kind: 'doc', content: 'b' },
        { kind: 'doc', content: 'c' },
      ],
    });
    const bundle = buildFixtureInputBundle({
      fixture: loaded,
      suite,
      projectDir,
      taskId: 'task-1',
      repeat: 1,
      now: NOW,
    });
    expect(bundle.materials.map((item) => item.material_id)).toEqual(['mat-002', 'mat-003', 'mat-004']);
  });

  it('夹具材料不合法时抛 EVAL_INVALID', () => {
    const { projectDir, suite, loaded } = loadSingle({
      input_materials: ['oops'],
    });
    expectEvalInvalid(() =>
      buildFixtureInputBundle({
        fixture: loaded,
        suite,
        projectDir,
        taskId: 'task-1',
        repeat: 1,
        now: NOW,
      }),
    );

    const badId = loadSingle({ input_materials: [{ material_id: 'bad id', kind: 'doc', content: 'x' }] });
    expectEvalInvalid(() =>
      buildFixtureInputBundle({
        fixture: badId.loaded,
        suite: badId.suite,
        projectDir: badId.projectDir,
        taskId: 'task-1',
        repeat: 1,
        now: NOW,
      }),
    );

    const badKind = loadSingle({ input_materials: [{ material_id: 'mat-001', kind: 'unknown_kind', content: 'x' }] });
    expectEvalInvalid(() =>
      buildFixtureInputBundle({
        fixture: badKind.loaded,
        suite: badKind.suite,
        projectDir: badKind.projectDir,
        taskId: 'task-1',
        repeat: 1,
        now: NOW,
      }),
    );

    const duplicate = loadSingle({
      input_materials: [
        { material_id: 'mat-001', kind: 'doc', content: 'a' },
        { material_id: 'mat-001', kind: 'doc', content: 'b' },
      ],
    });
    expectEvalInvalid(() =>
      buildFixtureInputBundle({
        fixture: duplicate.loaded,
        suite: duplicate.suite,
        projectDir: duplicate.projectDir,
        taskId: 'task-1',
        repeat: 1,
        now: NOW,
      }),
    );

    const unvalidatedSuite = {
      suiteDir: workspace(),
      suiteId: 'manual-suite',
      meta: {},
      fixtures: [],
      humanReview: { cases: {} },
    };
    const unvalidatedFixture = {
      file: 'fp.yaml',
      dir: unvalidatedSuite.suiteDir,
      fixture: makeFixture({ target: { base_url: 'not a url' } }),
    };
    expectEvalInvalid(() =>
      buildFixtureInputBundle({
        fixture: unvalidatedFixture,
        suite: unvalidatedSuite,
        projectDir: workspace(),
        taskId: 'task-1',
        repeat: 1,
        now: NOW,
      }),
    );

    const badSource = loadSingle({
      input_materials: [{ material_id: 'mat-001', kind: 'doc', source: { kind: 'bogus', locator: 'x' } }],
    });
    const error = expectEvalInvalid(() =>
      buildFixtureInputBundle({
        fixture: badSource.loaded,
        suite: badSource.suite,
        projectDir: badSource.projectDir,
        taskId: 'task-1',
        repeat: 1,
        now: NOW,
      }),
    );
    expect((error.details as Record<string, unknown>).fixture_id).toBe('fp-clean');
  });
});
