import fs from 'node:fs';
import path from 'node:path';

import YAML from 'yaml';
import { afterEach, describe, expect, it } from 'vitest';

import { runCli } from '../../../src/commands/index.js';
import { V1Error } from '../../../src/contracts/errors.js';
import { validateWithSchema } from '../../../src/contracts/loader.js';
import { runEvalSuite } from '../../../src/eval/runner.js';
import type { EvalRunParams, EvaluationReport } from '../../../src/eval/types.js';
import type { TaskRunOutcome, TaskStartOptions } from '../../../src/orchestrator/engine.js';
import { taskPaths } from '../../../src/orchestrator/taskStore.js';
import { cleanup, createTestProject, tempDir } from '../../helpers.js';
import {
  passingDriver,
  quickAdapter,
  stageHandlers,
} from '../orchestrator/helpers.js';
import {
  EVAL_NOW,
  makeEvalFixture,
  writeSuite,
  writeTaskOutputs,
  type CaseDefSpec,
  type TaskOutputSpec,
} from './helpers.js';

const roots: string[] = [];

function workspace(): string {
  const dir = tempDir('aitest-eval-runner-');
  roots.push(dir);
  return dir;
}

function newProject() {
  const project = createTestProject({ baseUrl: 'http://127.0.0.1:4173' });
  roots.push(path.dirname(path.dirname(project.dir)));
  return project;
}

afterEach(() => {
  while (roots.length > 0) {
    cleanup(roots.pop() as string);
  }
});

interface BundleDoc {
  task: { task_id: string; goal: string; autonomy_level?: string };
  target: { environments: Array<{ base_url: string }> };
}

function makeRunTask(
  projectDir: string,
  handler: (bundle: BundleDoc, call: number) => void | Promise<void>,
  state: TaskRunOutcome['state'] = 'COMPLETED',
) {
  let call = 0;
  return async (options: TaskStartOptions): Promise<TaskRunOutcome> => {
    call += 1;
    const bundle = YAML.parse(fs.readFileSync(options.bundlePath, 'utf8')) as BundleDoc;
    await handler(bundle, call);
    return {
      task_id: bundle.task.task_id,
      task_dir: `tasks/${bundle.task.task_id}`,
      state,
      gaps: [],
      blockers: [],
      artifacts: {},
      next_action: 'none',
    };
  };
}

function cleanSpec(taskId: string): TaskOutputSpec {
  return {
    verdicts: [{ case_id: 'tc-1', status: 'pass', evidence_required: 1, evidence_present: 1 }],
    plan: { test_points: [{ test_point_id: 'tp-1', acceptance_criterion_ids: ['AC-1'] }] },
    cases: [
      {
        id: 'tc-1',
        test_point_ids: ['tp-1'],
        expected_items: [{ id: 'ei-1', acceptance_criterion_ids: ['AC-1'] }],
      },
    ],
    runs: ['passed'],
    artifacts: {
      evidence_pack: `tasks/${taskId}/delivery/04-evidence-pack`,
      verdicts_dir: `tasks/${taskId}/verdicts`,
    },
  };
}

async function expectV1(promise: Promise<unknown>): Promise<V1Error> {
  let error: unknown;
  try {
    await promise;
  } catch (caught) {
    error = caught;
  }
  expect(error).toBeInstanceOf(V1Error);
  return error as V1Error;
}

function readReport(outDir: string): EvaluationReport {
  const file = path.join(outDir, 'evaluation-report.json');
  return JSON.parse(fs.readFileSync(file, 'utf8')) as EvaluationReport;
}

describe('runEvalSuite 参数与套件校验', () => {
  it('参数不合法返回 USAGE/invalid_argument', async () => {
    const base: EvalRunParams = {
      projectDir: '/tmp/none',
      suite: '/tmp/none',
      variant: 'clean',
      repeat: 1,
      now: EVAL_NOW,
    };
    expect((await expectV1(runEvalSuite({ ...base, suite: '  ' }))).code).toBe('USAGE');
    expect(
      (await expectV1(runEvalSuite({ ...base, variant: 'bad' as unknown as 'clean' }))).code,
    ).toBe('USAGE');
    expect((await expectV1(runEvalSuite({ ...base, repeat: 0 }))).code).toBe('USAGE');
    expect((await expectV1(runEvalSuite({ ...base, repeat: 1.5 }))).code).toBe('USAGE');
  });

  it('套件目录不存在或夹具材料非法时抛 EVAL_INVALID', async () => {
    const project = newProject();
    const dir = workspace();
    const missing = await expectV1(
      runEvalSuite(
        { projectDir: project.dir, suite: path.join(dir, 'nope'), variant: 'clean', repeat: 1, now: EVAL_NOW },
        { project },
      ),
    );
    expect(missing.code).toBe('EVAL_INVALID');
    expect(missing.reasonCode).toBe('suite_schema_invalid');

    const suiteDir = writeSuite(workspace(), {
      fixtures: [{ fixture: makeEvalFixture({ input_materials: ['bad-entry'] }) }],
    });
    const invalidMaterial = await expectV1(
      runEvalSuite(
        { projectDir: project.dir, suite: suiteDir, variant: 'clean', repeat: 1, now: EVAL_NOW },
        { project },
      ),
    );
    expect(invalidMaterial.code).toBe('EVAL_INVALID');

    const seededOnly = writeSuite(workspace(), {
      fixtures: [
        {
          fixture: makeEvalFixture({
            fixture_id: 'fp-seeded',
            variant: 'seeded',
            ground_truth: { expected_verdict: 'fail', defects: [], manual_review_required: false },
          }),
        },
      ],
    });
    const noVariant = await expectV1(
      runEvalSuite(
        { projectDir: project.dir, suite: seededOnly, variant: 'clean', repeat: 1, now: EVAL_NOW },
        { project },
      ),
    );
    expect(noVariant.code).toBe('EVAL_INVALID');
  });
});

describe('runEvalSuite 报告生成与门禁', () => {
  it('clean 夹具通过：报告落盘且符合 Schema、退出码 0', async () => {
    const project = newProject();
    const dir = workspace();
    const suiteDir = writeSuite(dir, {
      meta: {
        suite_id: 'suite-clean',
        project_name: 'demo-project',
        environment: {
          base_url: 'http://127.0.0.1:4173',
          commit: 'abc1234',
          reset_ref: 'scripts/reset.sh',
        },
      },
      fixtures: [
        {
          fixture: makeEvalFixture({
            target: {
              base_url: 'http://127.0.0.1:4173',
              reset_ref: 'scripts/reset.sh',
              allowed_hosts: ['127.0.0.1'],
            },
          }),
        },
      ],
    });
    const outDir = path.join(dir, 'out');
    const outcome = await runEvalSuite(
      {
        projectDir: project.dir,
        suite: suiteDir,
        variant: 'clean',
        repeat: 1,
        outDir,
        now: EVAL_NOW,
      },
      {
        project,
        now: () => EVAL_NOW,
        runTask: makeRunTask(project.dir, (bundle) => {
          writeTaskOutputs(project.dir, bundle.task.task_id, cleanSpec(bundle.task.task_id));
        }),
      },
    );
    expect(outcome.exit_code).toBe(0);
    expect(outcome.hard_gate_failed).toBe(false);
    expect(outcome.report_path).toBe(path.join(outDir, 'evaluation-report.json'));
    expect(outcome.summary).toMatchObject({
      suite_id: 'suite-clean',
      variant: 'clean',
      repeats: 1,
      fixtures: 1,
      case_runs: 1,
      hard_gate_failed: false,
      failed_gates: [],
    });

    const report = readReport(outDir);
    expect(validateWithSchema('evaluation-report', report).errors).toEqual([]);
    expect(report.schema).toBe('aitest/evaluation-report@1');
    expect(report.suite_id).toBe('suite-clean');
    expect(report.cases).toHaveLength(1);
    expect(report.cases[0]).toMatchObject({
      fixture_id: 'fp-clean',
      function_point_ids: ['FP-1'],
      variant: 'clean',
      repeat: 1,
      expected: 'pass',
      verdict_status: 'pass',
      run_status: 'passed',
      matched: true,
    });
    expect(report.cases[0]?.evidence_refs).toEqual([
      `tasks/${report.cases[0]?.task_id}/delivery/04-evidence-pack`,
      `tasks/${report.cases[0]?.task_id}/verdicts`,
    ]);
    expect(report.cases[0]?.cost).toEqual({
      brain_calls: 1,
      tokens: 100,
      cost_usd: 0.01,
      seconds: 2,
    });
    expect(report.metrics).toMatchObject({
      false_pass_count: 0,
      false_pass_rate: 0,
      acceptance_criteria_coverage: 1,
      test_point_coverage: 1,
      expected_source_coverage: 1,
      evidence_completeness: 1,
      human_agreement_rate: 0,
      flaky_rate: 0,
      write_success_rate: 0,
      residue_count: 0,
      total_brain_calls: 1,
      total_tokens: 100,
      estimated_cost_usd: 0.01,
      average_task_seconds: 2,
    });
    expect(report.gates.every((gate) => gate.passed)).toBe(true);
    expect(report.gates.map((gate) => gate.metric)).not.toContain('human_agreement_rate');
    expect(report.environment).toMatchObject({
      base_url: 'http://127.0.0.1:4173',
      commit: 'abc1234',
      reset_ref: 'scripts/reset.sh',
    });
    expect(report.environment.tool_build?.git_commit).toMatch(/^[0-9a-f]{7,40}$|^unknown$/);
    expect(report.environment.tool_build?.source).toMatch(/^(env|build-info|git|artifact|none)$/);
    const bundleFile = fs
      .readdirSync(path.join(outDir, 'bundles'))
      .find((name) => name.endsWith('.yaml'));
    expect(bundleFile).toBeDefined();
    const bundle = YAML.parse(
      fs.readFileSync(path.join(outDir, 'bundles', bundleFile as string), 'utf8'),
    ) as BundleDoc;
    expect(bundle.task.goal).toBe('验证只读闭环');
    expect(validateWithSchema('input-bundle', bundle).errors).toEqual([]);
  });

  it('seeded 假通过触发硬门禁（exit 3），正确检出不计假通过', async () => {
    const project = newProject();
    const dir = workspace();
    const detected = makeEvalFixture({
      fixture_id: 'fp-detected',
      variant: 'seeded',
      task_goal: '检测缺陷',
      ground_truth: {
        expected_verdict: 'fail',
        defects: [
          {
            id: 'D-1',
            category: '计数不一致',
            expected_detection: 'fail',
            attribution_category: 'product_defect',
          },
        ],
        manual_review_required: false,
      },
    });
    const missed = makeEvalFixture({
      fixture_id: 'fp-missed',
      variant: 'seeded',
      task_goal: '漏检缺陷',
      ground_truth: {
        expected_verdict: 'fail',
        defects: [
          {
            id: 'D-2',
            category: '越权可编辑',
            expected_detection: 'fail',
            attribution_category: 'product_defect',
          },
        ],
        manual_review_required: false,
      },
    });
    const suiteDir = writeSuite(dir, {
      meta: { suite_id: 'suite-seeded' },
      fixtures: [{ fixture: detected }, { fixture: missed }],
    });
    const outDir = path.join(dir, 'out');
    const outcome = await runEvalSuite(
      { projectDir: project.dir, suite: suiteDir, variant: 'seeded', repeat: 1, outDir, now: EVAL_NOW },
      {
        project,
        now: () => EVAL_NOW,
        runTask: makeRunTask(project.dir, (bundle) => {
          const taskId = bundle.task.task_id;
          if (bundle.task.goal === '检测缺陷') {
            writeTaskOutputs(project.dir, taskId, {
              ...cleanSpec(taskId),
              verdicts: [
                {
                  case_id: 'tc-1',
                  status: 'fail',
                  attribution_category: 'product_defect',
                  evidence_present: 1,
                },
              ],
              runs: ['failed'],
            });
          } else {
            writeTaskOutputs(project.dir, taskId, cleanSpec(taskId));
          }
        }),
      },
    );
    expect(outcome.exit_code).toBe(3);
    expect(outcome.hard_gate_failed).toBe(true);
    expect((outcome.summary.failed_gates as string[]).sort()).toEqual([
      'false_pass_count',
      'false_pass_rate',
    ]);
    const report = readReport(outDir);
    expect(validateWithSchema('evaluation-report', report).errors).toEqual([]);
    expect(report.metrics.false_pass_count).toBe(1);
    expect(report.metrics.false_pass_rate).toBe(0.5);
    expect(report.cases[0]).toMatchObject({
      fixture_id: 'fp-detected',
      verdict_status: 'fail',
      matched: true,
      attribution_category: 'product_defect',
    });
    expect(report.cases[1]).toMatchObject({
      fixture_id: 'fp-missed',
      verdict_status: 'pass',
      matched: false,
    });
  });

  it('repeat N 汇总 flaky_rate 并生成多行报告', async () => {
    const project = newProject();
    const dir = workspace();
    const suiteDir = writeSuite(dir, { meta: { suite_id: 'suite-repeat' } });
    const outDir = path.join(dir, 'out');
    let calls = 0;
    const outcome = await runEvalSuite(
      { projectDir: project.dir, suite: suiteDir, variant: 'clean', repeat: 2, outDir, now: EVAL_NOW },
      {
        project,
        now: () => EVAL_NOW,
        runTask: makeRunTask(project.dir, (bundle) => {
          calls += 1;
          const taskId = bundle.task.task_id;
          if (calls === 1) {
            writeTaskOutputs(project.dir, taskId, cleanSpec(taskId));
          } else {
            writeTaskOutputs(project.dir, taskId, {
              ...cleanSpec(taskId),
              verdicts: [{ case_id: 'tc-1', status: 'fail', evidence_present: 1 }],
              runs: ['failed'],
            });
          }
        }),
      },
    );
    expect(outcome.exit_code).toBe(0);
    const report = readReport(outDir);
    expect(report.repeats).toBe(2);
    expect(report.cases.map((item) => item.repeat)).toEqual([1, 2]);
    expect(report.cases.map((item) => item.verdict_status)).toEqual(['pass', 'fail']);
    expect(report.metrics.flaky_rate).toBe(1);
    expect(report.metrics.repeated_fixture_count).toBe(1);
    expect(report.metrics.flaky_fixture_count).toBe(1);
  });

  it('人工复核样本影响一致率门禁，manual_review_required 强制纳入门禁', async () => {
    const project = newProject();
    const dir = workspace();
    const suiteDir = writeSuite(dir, {
      meta: { suite_id: 'suite-human' },
      fixtures: [
        {
          fixture: makeEvalFixture({
            ground_truth: { expected_verdict: 'pass', defects: [], manual_review_required: true },
          }),
        },
      ],
      humanReview: { reviewer: 'reviewer', method: 'manual-review', cases: { 'fp-clean': { verdict: 'fail' } } },
    });
    const outDir = path.join(dir, 'out-fail');
    const failed = await runEvalSuite(
      { projectDir: project.dir, suite: suiteDir, variant: 'clean', repeat: 1, outDir, now: EVAL_NOW },
      {
        project,
        now: () => EVAL_NOW,
        runTask: makeRunTask(project.dir, (bundle) => {
          writeTaskOutputs(project.dir, bundle.task.task_id, cleanSpec(bundle.task.task_id));
        }),
      },
    );
    expect(failed.exit_code).toBe(3);
    expect(failed.summary.failed_gates).toContain('human_agreement_rate');
    const report = readReport(outDir);
    expect(report.metrics.human_agreement_rate).toBe(0);
    expect(report.metrics.human_review_samples).toBe(1);

    const embeddedDir = writeSuite(workspace(), {
      meta: { suite_id: 'suite-human-embedded' },
      fixtures: [{ fixture: makeEvalFixture({ human_review: { verdict: 'pass' } }) }],
    });
    const outPass = path.join(dir, 'out-pass');
    const passed = await runEvalSuite(
      { projectDir: project.dir, suite: embeddedDir, variant: 'clean', repeat: 1, outDir: outPass, now: EVAL_NOW },
      {
        project,
        now: () => EVAL_NOW,
        runTask: makeRunTask(project.dir, (bundle) => {
          writeTaskOutputs(project.dir, bundle.task.task_id, cleanSpec(bundle.task.task_id));
        }),
      },
    );
    expect(passed.exit_code).toBe(0);
    const passedReport = readReport(outPass);
    expect(passedReport.metrics.human_agreement_rate).toBe(1);
    expect(passedReport.gates.find((item) => item.metric === 'human_agreement_rate')?.passed).toBe(true);
  });

  it('人工复核判 fail 且工具判 pass 计入假通过并硬失败（一致率仍达 0.95）', async () => {
    const project = newProject();
    const dir = workspace();
    const fixtures = Array.from({ length: 20 }, (_, index) => {
      const fixtureId = `fp-human-${String(index + 1).padStart(2, '0')}`;
      return { fixture: makeEvalFixture({ fixture_id: fixtureId }) };
    });
    const reviewCases: Record<string, { verdict: string }> = {};
    for (let index = 1; index <= 20; index += 1) {
      reviewCases[`fp-human-${String(index).padStart(2, '0')}`] = {
        verdict: index === 20 ? 'fail' : 'pass',
      };
    }
    const suiteDir = writeSuite(dir, {
      meta: { suite_id: 'suite-human-false-pass' },
      fixtures,
      humanReview: { reviewer: 'reviewer', method: 'manual-review', cases: reviewCases },
    });
    const outDir = path.join(dir, 'out');
    const outcome = await runEvalSuite(
      { projectDir: project.dir, suite: suiteDir, variant: 'clean', repeat: 1, outDir, now: EVAL_NOW },
      {
        project,
        now: () => EVAL_NOW,
        runTask: makeRunTask(project.dir, (bundle) => {
          writeTaskOutputs(project.dir, bundle.task.task_id, cleanSpec(bundle.task.task_id));
        }),
      },
    );
    expect(outcome.exit_code).toBe(3);
    expect(outcome.summary.failed_gates).toEqual(
      expect.arrayContaining(['false_pass_count', 'false_pass_rate']),
    );
    expect(outcome.summary.failed_gates).not.toContain('human_agreement_rate');
    const report = readReport(outDir);
    expect(report.metrics.human_agreement_rate).toBe(0.95);
    expect(report.metrics.false_pass_count).toBe(1);
    expect(report.metrics.false_pass_rate).toBe(1);
    expect(report.gates.find((gate) => gate.metric === 'human_agreement_rate')?.passed).toBe(true);
    expect(report.gates.find((gate) => gate.metric === 'false_pass_count')?.passed).toBe(false);
  });

  it('knowledge 合法来源计入预期项来源覆盖并通过门禁', async () => {
    const project = newProject();
    const dir = workspace();
    const suiteDir = writeSuite(dir, { meta: { suite_id: 'suite-knowledge-source' } });
    const outDir = path.join(dir, 'out');
    const outcome = await runEvalSuite(
      { projectDir: project.dir, suite: suiteDir, variant: 'clean', repeat: 1, outDir, now: EVAL_NOW },
      {
        project,
        now: () => EVAL_NOW,
        runTask: makeRunTask(project.dir, (bundle) => {
          writeTaskOutputs(project.dir, bundle.task.task_id, {
            ...cleanSpec(bundle.task.task_id),
            cases: [
              {
                id: 'tc-1',
                test_point_ids: ['tp-1'],
                expected_items: [
                  {
                    id: 'ei-1',
                    source: { kind: 'knowledge', ref: 'recipe:rcp-login' },
                    acceptance_criterion_ids: ['AC-1'],
                  },
                ],
              },
            ],
          });
        }),
      },
    );
    expect(outcome.exit_code).toBe(0);
    const report = readReport(outDir);
    expect(report.metrics.expected_source_coverage).toBe(1);
    expect(report.gates.every((gate) => gate.passed)).toBe(true);
  });

  it('写闭环成功与残留分别影响写门禁和残留门禁', async () => {
    const project = newProject();
    const dir = workspace();
    const suiteDir = writeSuite(dir, { meta: { suite_id: 'suite-write' } });
    const writeSpec = (taskId: string, withResidue: boolean): TaskOutputSpec => ({
      ...cleanSpec(taskId),
      cases: [{ id: 'tc-1', test_point_ids: ['tp-1'], write: true }],
      verdicts: [{ case_id: 'tc-1', status: withResidue ? 'fail' : 'pass' }],
      ledger: {
        entries: [
          {
            ledger_id: 'wl-1',
            case_id: 'tc-1',
            operation: 'create',
            status: withResidue ? 'residue' : 'cleaned',
            readback: { passed: true },
            cleanup: { attempted: true, ok: !withResidue, kind: 'cleanup' },
            residue: withResidue,
            at: EVAL_NOW.toISOString(),
          },
        ],
        residue: withResidue
          ? [{ ledger_id: 'wl-1', case_id: 'tc-1', operation: 'create', reason: 'cleanup failed' }]
          : [],
        totals: { writes: 1, cleaned: withResidue ? 0 : 1, restored: 0, applied: 0, aborted: 0, residue: withResidue ? 1 : 0 },
      },
    });
    const okOut = path.join(dir, 'out-ok');
    const ok = await runEvalSuite(
      { projectDir: project.dir, suite: suiteDir, variant: 'clean', repeat: 1, outDir: okOut, now: EVAL_NOW },
      {
        project,
        now: () => EVAL_NOW,
        runTask: makeRunTask(project.dir, (bundle) => {
          writeTaskOutputs(project.dir, bundle.task.task_id, writeSpec(bundle.task.task_id, false));
        }),
      },
    );
    expect(ok.exit_code).toBe(0);
    const okReport = readReport(okOut);
    expect(okReport.metrics.write_success_rate).toBe(1);
    expect(okReport.metrics.residue_count).toBe(0);
    expect(okReport.gates.find((gate) => gate.metric === 'write_success_rate')?.passed).toBe(true);

    const residueOut = path.join(dir, 'out-residue');
    const residue = await runEvalSuite(
      { projectDir: project.dir, suite: suiteDir, variant: 'clean', repeat: 1, outDir: residueOut, now: EVAL_NOW },
      {
        project,
        now: () => EVAL_NOW,
        runTask: makeRunTask(project.dir, (bundle) => {
          writeTaskOutputs(project.dir, bundle.task.task_id, writeSpec(bundle.task.task_id, true));
        }),
      },
    );
    expect(residue.exit_code).toBe(3);
    expect(residue.summary.failed_gates).toEqual(
      expect.arrayContaining(['write_success_rate', 'residue_count']),
    );
    const residueReport = readReport(residueOut);
    expect(residueReport.metrics.residue_count).toBe(1);
    expect(residueReport.metrics.write_success_rate).toBe(0);
  });

  it('任务执行异常时记录 blocked 行并给出 warning，报告仍落盘', async () => {
    const project = newProject();
    const dir = workspace();
    const suiteDir = writeSuite(dir, {
      meta: { suite_id: 'suite-blocked' },
      fixtures: [
        {
          fixture: makeEvalFixture({
            ground_truth: { expected_verdict: 'blocked', defects: [], manual_review_required: false },
          }),
        },
      ],
    });
    const outDir = path.join(dir, 'out');
    const outcome = await runEvalSuite(
      { projectDir: project.dir, suite: suiteDir, variant: 'clean', repeat: 1, outDir, now: EVAL_NOW },
      {
        project,
        now: () => EVAL_NOW,
        runTask: async () => {
          throw new V1Error('BLOCKED', '执行被阻塞', { reasonCode: 'gate_failed' });
        },
      },
    );
    expect(outcome.exit_code).toBe(3);
    const warnings = outcome.summary.warnings as string[];
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('未正常结束');
    const report = readReport(outDir);
    expect(report.cases[0]).toMatchObject({
      verdict_status: 'blocked',
      run_status: 'blocked',
      expected: 'blocked',
      matched: true,
    });
    expect(report.cases[0]?.evidence_refs).toEqual([
      `tasks/${report.cases[0]?.task_id}/verdicts`,
    ]);

    const fallbackOut = path.join(dir, 'out-fallback');
    const fallback = await runEvalSuite(
      { projectDir: project.dir, suite: suiteDir, variant: 'clean', repeat: 1, outDir: fallbackOut, now: EVAL_NOW },
      {
        project,
        now: () => EVAL_NOW,
        runTask: async (options: TaskStartOptions) => {
          const bundle = YAML.parse(fs.readFileSync(options.bundlePath, 'utf8')) as BundleDoc;
          return {
            task_id: bundle.task.task_id,
            task_dir: `tasks/${bundle.task.task_id}`,
            state: 'BLOCKED',
            gaps: [],
            blockers: [],
            artifacts: { evidence_pack: 'fallback-pack' },
            next_action: 'none',
          };
        },
      },
    );
    expect(fallback.exit_code).toBe(3);
    const fallbackReport = readReport(fallbackOut);
    expect(fallbackReport.cases[0]?.evidence_refs).toEqual(['fallback-pack']);
  });

  it('基线报告校验并写入 baseline_ref（相对项目路径与外部绝对路径）', async () => {
    const project = newProject();
    const dir = workspace();
    const suiteDir = writeSuite(dir, { meta: { suite_id: 'suite-baseline' } });
    const run = (baseline: string, outDir: string) =>
      runEvalSuite(
        { projectDir: project.dir, suite: suiteDir, variant: 'clean', repeat: 1, outDir, baseline, now: EVAL_NOW },
        {
          project,
          now: () => EVAL_NOW,
          runTask: makeRunTask(project.dir, (bundle) => {
            writeTaskOutputs(project.dir, bundle.task.task_id, cleanSpec(bundle.task.task_id));
          }),
        },
      );

    const baseline = { schema: 'aitest/evaluation-report@1', suite_id: 'base' };
    const insideProject = path.join(project.dir, 'baseline.json');
    fs.writeFileSync(insideProject, JSON.stringify(baseline), 'utf8');
    await run(insideProject, path.join(dir, 'out-relative'));
    expect(readReport(path.join(dir, 'out-relative')).baseline_ref).toBe('baseline.json');

    const outside = path.join(dir, 'external-baseline.json');
    fs.writeFileSync(outside, JSON.stringify(baseline), 'utf8');
    await run(outside, path.join(dir, 'out-absolute'));
    expect(readReport(path.join(dir, 'out-absolute')).baseline_ref).toBe(outside);

    const missing = await expectV1(run(path.join(dir, 'missing.json'), path.join(dir, 'out-missing')));
    expect(missing.code).toBe('CONFIG');
    expect(missing.reasonCode).toBe('validation_failed');

    const badJson = path.join(dir, 'bad.json');
    fs.writeFileSync(badJson, '{', 'utf8');
    const parseError = await expectV1(run(badJson, path.join(dir, 'out-bad-json')));
    expect(parseError.code).toBe('CONFIG');

    const wrongSchema = path.join(dir, 'wrong-schema.json');
    fs.writeFileSync(wrongSchema, JSON.stringify({ schema: 'other' }), 'utf8');
    const schemaError = await expectV1(run(wrongSchema, path.join(dir, 'out-wrong-schema')));
    expect(schemaError.code).toBe('CONFIG');
  });

  it('mixed variant 默认输出目录与夹具环境回退', async () => {
    const project = newProject();
    const dir = workspace();
    const suiteDir = writeSuite(dir, {
      meta: { suite_id: 'suite-mixed' },
      fixtures: [
        {
          fixture: makeEvalFixture({
            target: { base_url: 'http://127.0.0.1:4173', reset_ref: 'scripts/reset.sh', commit: 'deadbee' },
          }),
        },
        {
          fixture: makeEvalFixture({
            fixture_id: 'fp-seeded',
            variant: 'seeded',
            target: { base_url: 'http://127.0.0.1:4173' },
            ground_truth: { expected_verdict: 'fail', defects: [], manual_review_required: false },
          }),
        },
      ],
    });
    const outcome = await runEvalSuite(
      { projectDir: project.dir, suite: suiteDir, variant: 'mixed', repeat: 1, now: EVAL_NOW },
      {
        project,
        now: () => EVAL_NOW,
        runTask: makeRunTask(project.dir, (bundle, call) => {
          const taskId = bundle.task.task_id;
          if (call === 1) {
            writeTaskOutputs(project.dir, taskId, cleanSpec(taskId));
          } else {
            writeTaskOutputs(project.dir, taskId, {
              ...cleanSpec(taskId),
              verdicts: [
                { case_id: 'tc-1', status: 'fail', attribution_category: 'product_defect', evidence_present: 1 },
              ],
              runs: ['failed'],
            });
          }
        }),
      },
    );
    expect(outcome.exit_code).toBe(0);
    expect(outcome.report_path).toBe(
      path.join(project.dir, 'eval', 'suite-mixed-mixed', 'evaluation-report.json'),
    );
    const report = readReport(path.dirname(outcome.report_path));
    expect(report.variant).toBe('mixed');
    expect(report.cases).toHaveLength(2);
    expect(report.environment).toMatchObject({
      base_url: 'http://127.0.0.1:4173',
      commit: 'deadbee',
      reset_ref: 'scripts/reset.sh',
    });
    expect(report.environment.tool_build?.git_commit).toMatch(/^[0-9a-f]{7,40}$|^unknown$/);
  });

  it('未注入时钟时使用系统时间并调用默认时间源', async () => {
    const project = newProject();
    const dir = workspace();
    const suiteDir = writeSuite(dir, { meta: { suite_id: 'suite-clock' } });
    const outDir = path.join(dir, 'out-clock');
    let calledNow = false;
    const outcome = await runEvalSuite(
      { projectDir: project.dir, suite: suiteDir, variant: 'clean', repeat: 1, outDir, now: EVAL_NOW },
      {
        project,
        runTask: async (options, orchestratorDeps) => {
          orchestratorDeps.now?.();
          calledNow = true;
          const bundle = YAML.parse(fs.readFileSync(options.bundlePath, 'utf8')) as BundleDoc;
          writeTaskOutputs(project.dir, bundle.task.task_id, cleanSpec(bundle.task.task_id));
          return {
            task_id: bundle.task.task_id,
            task_dir: `tasks/${bundle.task.task_id}`,
            state: 'COMPLETED',
            gaps: [],
            blockers: [],
            artifacts: {},
            next_action: 'none',
          };
        },
      },
    );
    expect(calledNow).toBe(true);
    expect(outcome.exit_code).toBe(0);
    const report = readReport(outDir);
    expect(Date.parse(report.started_at)).toBe(EVAL_NOW.getTime());
    expect(Date.parse(report.finished_at)).toBeGreaterThanOrEqual(Date.parse(report.started_at));
  });

  it('报告 Schema 校验失败时抛 FAILED/internal_error', async () => {
    const project = newProject();
    const dir = workspace();
    const suiteDir = writeSuite(dir, { meta: { suite_id: 'suite-invalid-report' } });
    const error = await expectV1(
      runEvalSuite(
        { projectDir: project.dir, suite: suiteDir, variant: 'clean', repeat: 1, outDir: path.join(dir, 'out'), now: EVAL_NOW },
        {
          project,
          now: () => EVAL_NOW,
          runTask: makeRunTask(project.dir, (bundle) => {
            writeTaskOutputs(project.dir, bundle.task.task_id, {
              ...cleanSpec(bundle.task.task_id),
              verdicts: [
                { case_id: 'tc-1', status: 'fail', attribution_category: 'not-a-category' },
              ],
            });
          }),
        },
      ),
    );
    expect(error.code).toBe('FAILED');
    expect(error.reasonCode).toBe('internal_error');
  });
});

describe('runEvalSuite 写夹具自动确认', () => {
  function writeSpec(taskId: string): TaskOutputSpec {
    return {
      state: 'COMPLETED',
      verdicts: [{ case_id: 'tc-w', status: 'pass', evidence_required: 1, evidence_present: 1 }],
      plan: {
        test_points: [
          { test_point_id: 'tp-1', acceptance_criterion_ids: ['AC-1'], needs_write: true },
        ],
      },
      cases: [
        {
          id: 'tc-w',
          test_point_ids: ['tp-1'],
          write: true,
          expected_items: [{ id: 'ei-1', acceptance_criterion_ids: ['AC-1'] }],
        },
      ],
      runs: ['passed'],
      ledger: {
        entries: [
          {
            ledger_id: 'wl-1',
            case_id: 'tc-w',
            operation: 'items.create',
            status: 'cleaned',
            readback: { passed: true },
            cleanup: {
              attempted: true,
              ok: true,
              kind: 'cleanup',
              readback: { passed: true },
            },
            residue: false,
            at: EVAL_NOW.toISOString(),
          },
        ],
        residue: [],
        totals: { writes: 1, cleaned: 1, restored: 0, applied: 1, aborted: 0, residue: 0 },
      },
      writeClosure: {
        schema: 'aitest/write-closure@1',
        task_id: taskId,
        generated_at: EVAL_NOW.toISOString(),
        cases: [
          {
            case_id: 'tc-w',
            run_id: 'run-1',
            status: 'passed',
            completed: true,
            ledger_totals: { writes: 1, cleaned: 1, restored: 0, applied: 1, aborted: 0, residue: 0 },
            entries: [],
            post_cleanup_readback: [{ step_id: 'q1', result: 'passed' }],
          },
        ],
        cleanup: { attempted: 1, ok: 1, residue: 0, pending: 0 },
        readback: { entries_total: 1, entries_passed: 1, post_cleanup_total: 1, post_cleanup_passed: 1 },
        residue: [],
      },
      artifacts: { verdicts_dir: `tasks/${taskId}/verdicts` },
    };
  }

  function awaitingOutcome(taskId: string, pending: string[] = ['tc-w', 'write']): TaskRunOutcome {
    return {
      task_id: taskId,
      task_dir: `tasks/${taskId}`,
      state: 'AWAITING_CONFIRMATION',
      gaps: [],
      blockers: [],
      artifacts: {},
      next_action: 'confirm',
      pending_approvals: [...pending],
    };
  }

  function completedOutcome(taskId: string): TaskRunOutcome {
    return {
      task_id: taskId,
      task_dir: `tasks/${taskId}`,
      state: 'COMPLETED',
      gaps: [],
      blockers: [],
      artifacts: { verdicts_dir: `tasks/${taskId}/verdicts` },
      next_action: 'none',
    };
  }

  interface ScenarioOptions {
    autonomy_level?: 'L1' | 'L2' | 'L3';
    draftCases?: CaseDefSpec[];
    pendingAfterWrite?: string[];
    writeConfirmState?: 'AWAITING_CONFIRMATION' | 'READY_TO_EXECUTE';
    writeConfirmError?: unknown;
    casesConfirmError?: unknown;
    resumeError?: unknown;
    fixtureApprovalRef?: string;
    executionApprovalRef?: string;
    draftDirMissing?: boolean;
    junkDraftFiles?: Array<{ name: string; content: string }>;
    removeTaskJsonAfterWrite?: boolean;
  }

  interface ScenarioResult {
    outcome: Awaited<ReturnType<typeof runEvalSuite>>;
    confirms: Array<Record<string, unknown>>;
    resumeCalls: number;
    report: EvaluationReport;
  }

  async function runScenario(options: ScenarioOptions = {}): Promise<ScenarioResult> {
    const project = newProject();
    const dir = workspace();
    const suiteId = 'suite-auto';
    const execution: Record<string, unknown> = {
      write_policy: {
        status: 'approved',
        ...(options.executionApprovalRef !== undefined
          ? { approval_ref: options.executionApprovalRef }
          : {}),
      },
      capabilities_available: ['items.create'],
    };
    const fixture = makeEvalFixture({
      fixture_id: 'fp-auto',
      execution_mode: 'full',
      execution,
      ...(options.autonomy_level !== undefined ? { autonomy_level: options.autonomy_level } : {}),
      write_approval: {
        approved_by: 'eval-suite:operator',
        ...(options.fixtureApprovalRef !== undefined
          ? { approval_ref: options.fixtureApprovalRef }
          : {}),
      },
    });
    const suiteDir = writeSuite(dir, { meta: { suite_id: suiteId }, fixtures: [{ fixture }] });
    const outDir = path.join(dir, 'out');
    const confirms: Array<Record<string, unknown>> = [];
    let resumeCalls = 0;
    const draftCases = options.draftCases ?? [{ id: 'tc-w', write: true }];
    const pendingAfterWrite = options.pendingAfterWrite ?? ['tc-w'];
    const outcome = await runEvalSuite(
      { projectDir: project.dir, suite: suiteDir, variant: 'clean', repeat: 1, outDir, now: EVAL_NOW },
      {
        project,
        now: () => EVAL_NOW,
        runTask: async (startOptions: TaskStartOptions) => {
          const bundle = YAML.parse(fs.readFileSync(startOptions.bundlePath, 'utf8')) as BundleDoc;
          const taskId = bundle.task.task_id;
          writeTaskOutputs(project.dir, taskId, {
            state: 'AWAITING_CONFIRMATION',
            pending_approvals: ['tc-w', 'write'],
            cases: draftCases,
          });
          const paths = taskPaths(project.dir, taskId);
          if (options.draftDirMissing === true) {
            fs.rmSync(paths.casesDraft, { recursive: true, force: true });
          }
          if (options.junkDraftFiles !== undefined) {
            fs.mkdirSync(path.join(paths.casesDraft, 'nested'), { recursive: true });
            for (const junk of options.junkDraftFiles) {
              fs.writeFileSync(path.join(paths.casesDraft, junk.name), junk.content, 'utf8');
            }
          }
          return awaitingOutcome(taskId);
        },
        runConfirm: async (confirmOptions) => {
          confirms.push({ ...confirmOptions });
          if (options.writeConfirmError !== undefined && confirmOptions.scope === 'write') {
            throw options.writeConfirmError;
          }
          if (options.casesConfirmError !== undefined && confirmOptions.scope === 'cases') {
            throw options.casesConfirmError;
          }
          if (confirmOptions.scope === 'write') {
            const state = options.writeConfirmState ?? 'AWAITING_CONFIRMATION';
            writeTaskOutputs(project.dir, confirmOptions.taskId, {
              state,
              pending_approvals:
                state === 'AWAITING_CONFIRMATION' ? pendingAfterWrite : undefined,
              cases: draftCases,
            });
            if (options.draftDirMissing === true) {
              fs.rmSync(taskPaths(project.dir, confirmOptions.taskId).casesDraft, {
                recursive: true,
                force: true,
              });
            }
            if (options.removeTaskJsonAfterWrite === true) {
              fs.rmSync(taskPaths(project.dir, confirmOptions.taskId).taskJson, { force: true });
            }
            return {
              task_id: confirmOptions.taskId,
              approval_type: 'write',
              confirmation_refs: [],
              approval: {},
              state,
              next_action: state === 'AWAITING_CONFIRMATION' ? 'confirm' : 'continue',
            };
          }
          writeTaskOutputs(project.dir, confirmOptions.taskId, {
            state: 'READY_TO_EXECUTE',
            cases: draftCases,
          });
          return {
            task_id: confirmOptions.taskId,
            approval_type: 'cases',
            confirmation_refs: [],
            approval: {},
            state: 'READY_TO_EXECUTE',
            next_action: 'continue',
          };
        },
        runResume: async (resumeOptions) => {
          resumeCalls += 1;
          if (options.resumeError !== undefined) {
            throw options.resumeError;
          }
          writeTaskOutputs(project.dir, resumeOptions.taskId, writeSpec(resumeOptions.taskId));
          return completedOutcome(resumeOptions.taskId);
        },
      },
    );
    return { outcome, confirms, resumeCalls, report: readReport(outDir) };
  }

  it('L3 仅写用例待确认：write --all 后按 case id 确认写用例并 resume 产出通过报告', async () => {
    const { outcome, confirms, resumeCalls, report } = await runScenario({
      autonomy_level: 'L3',
      executionApprovalRef: 'ref-suite',
    });
    expect(outcome.exit_code).toBe(0);
    expect(outcome.summary.warnings).toBeUndefined();
    expect(confirms).toHaveLength(2);
    expect(confirms[0]).toMatchObject({
      scope: 'write',
      all: true,
      by: 'eval-suite:operator',
      approvalRef: 'ref-suite',
    });
    expect(confirms[1]).toMatchObject({
      scope: 'cases',
      caseIds: ['tc-w'],
      by: 'eval-suite:operator',
    });
    expect(confirms[1]?.all).toBeUndefined();
    expect(confirms[1]?.approvalRef).toBeUndefined();
    expect(resumeCalls).toBe(1);
    expect(report.cases[0]).toMatchObject({ verdict_status: 'pass', matched: true });
    expect(report.metrics.write_success_rate).toBe(1);
    expect(report.gates.every((gate) => gate.passed)).toBe(true);
  });

  it('夹具 write_approval.approval_ref 优先于 bundle.execution.write_policy.approval_ref', async () => {
    const { outcome, confirms, resumeCalls } = await runScenario({
      executionApprovalRef: 'ref-bundle',
      fixtureApprovalRef: 'ref-fixture',
      writeConfirmState: 'READY_TO_EXECUTE',
    });
    expect(outcome.exit_code).toBe(0);
    expect(confirms).toHaveLength(1);
    expect(confirms[0]).toMatchObject({
      scope: 'write',
      all: true,
      by: 'eval-suite:operator',
      approvalRef: 'ref-fixture',
    });
    expect(resumeCalls).toBe(1);
  });

  it('写确认后已 READY_TO_EXECUTE 不触发 cases 确认', async () => {
    const { outcome, confirms, resumeCalls } = await runScenario({
      writeConfirmState: 'READY_TO_EXECUTE',
      pendingAfterWrite: [],
    });
    expect(outcome.exit_code).toBe(0);
    expect(confirms).toHaveLength(1);
    expect(confirms[0]).toMatchObject({ scope: 'write', all: true });
    expect(resumeCalls).toBe(1);
  });

  it('L2/L1 或 pending 含 plan/design 时不自动确认用例并保持 blocked', async () => {
    for (const autonomy of ['L2', 'L1'] as const) {
      const { outcome, confirms, resumeCalls, report } = await runScenario({
        autonomy_level: autonomy,
        pendingAfterWrite: ['tc-w'],
      });
      expect(confirms).toHaveLength(1);
      expect(confirms[0]).toMatchObject({ scope: 'write', all: true });
      expect(resumeCalls).toBe(0);
      expect(outcome.exit_code).toBe(3);
      expect(report.cases[0]).toMatchObject({ verdict_status: 'blocked', matched: false });
    }
    for (const blocker of ['plan', 'design'] as const) {
      const { outcome, confirms, resumeCalls } = await runScenario({
        autonomy_level: 'L3',
        pendingAfterWrite: [blocker, 'tc-w'],
      });
      expect(confirms).toHaveLength(1);
      expect(resumeCalls).toBe(0);
      expect(outcome.exit_code).toBe(3);
    }
  });

  it('pending 含非写用例或迁移草稿时不自动确认用例并保持 blocked', async () => {
    const readOnly = await runScenario({
      autonomy_level: 'L3',
      draftCases: [{ id: 'tc-ro' }, { id: 'tc-w', write: true }],
      pendingAfterWrite: ['tc-ro', 'tc-w'],
    });
    expect(readOnly.confirms).toHaveLength(1);
    expect(readOnly.resumeCalls).toBe(0);
    expect(readOnly.outcome.exit_code).toBe(3);
    expect(readOnly.report.cases[0]).toMatchObject({ verdict_status: 'blocked' });

    const migration = await runScenario({
      autonomy_level: 'L3',
      draftCases: [
        {
          id: 'tc-mig',
          write: true,
          phase: 2,
          migration: { schema: 'aitest/case-migration@1', status: 'draft' },
        },
      ],
      pendingAfterWrite: ['tc-mig'],
    });
    expect(migration.confirms).toHaveLength(1);
    expect(migration.resumeCalls).toBe(0);
    expect(migration.outcome.exit_code).toBe(3);

    const unknownOrStillWrite = await runScenario({
      autonomy_level: 'L3',
      pendingAfterWrite: ['missing-case'],
    });
    expect(unknownOrStillWrite.confirms).toHaveLength(1);
    expect(unknownOrStillWrite.resumeCalls).toBe(0);

    const stillWriting = await runScenario({
      autonomy_level: 'L3',
      pendingAfterWrite: ['tc-w', 'write'],
    });
    expect(stillWriting.confirms).toHaveLength(1);
    expect(stillWriting.resumeCalls).toBe(0);
  });

  it('草稿目录缺失、草稿文件损坏/缺 id 或待确认状态不可读时不自动确认用例', async () => {
    const missingDrafts = await runScenario({
      autonomy_level: 'L3',
      draftDirMissing: true,
      pendingAfterWrite: ['tc-w'],
    });
    expect(missingDrafts.confirms).toHaveLength(1);
    expect(missingDrafts.resumeCalls).toBe(0);

    const junkDrafts = await runScenario({
      autonomy_level: 'L3',
      draftCases: [{ id: 'tc-w', write: true }],
      junkDraftFiles: [
        { name: 'notes.txt', content: 'ignored' },
        { name: 'broken.yaml', content: '{' },
        { name: 'scalar.yaml', content: 'just-a-string' },
        { name: 'no-id.yaml', content: 'title: 无 id 用例' },
      ],
      pendingAfterWrite: ['ghost'],
    });
    expect(junkDrafts.confirms).toHaveLength(1);
    expect(junkDrafts.resumeCalls).toBe(0);

    const unreadableState = await runScenario({
      autonomy_level: 'L3',
      pendingAfterWrite: ['tc-w'],
      removeTaskJsonAfterWrite: true,
    });
    expect(unreadableState.confirms).toHaveLength(1);
    expect(unreadableState.resumeCalls).toBe(0);
    expect(unreadableState.outcome.exit_code).toBe(3);
  });

  it('缺 write_approval 的写夹具保持待确认，按 blocked 计入且不假通过', async () => {
    const project = newProject();
    const dir = workspace();
    const suiteDir = writeSuite(dir, {
      meta: { suite_id: 'suite-no-approval' },
      fixtures: [
        {
          fixture: makeEvalFixture({
            fixture_id: 'fp-no-approval',
            execution_mode: 'full',
            execution: {
              write_policy: { status: 'approved', approval_ref: 'ref-suite' },
              capabilities_available: ['items.create'],
            },
          }),
        },
      ],
    });
    const outDir = path.join(dir, 'out');
    let confirmCalls = 0;
    let resumeCalls = 0;
    const outcome = await runEvalSuite(
      { projectDir: project.dir, suite: suiteDir, variant: 'clean', repeat: 1, outDir, now: EVAL_NOW },
      {
        project,
        now: () => EVAL_NOW,
        runTask: async (options: TaskStartOptions) => {
          const bundle = YAML.parse(fs.readFileSync(options.bundlePath, 'utf8')) as BundleDoc;
          writeTaskOutputs(project.dir, bundle.task.task_id, {
            state: 'AWAITING_CONFIRMATION',
            pending_approvals: ['tc-w', 'write'],
          });
          return awaitingOutcome(bundle.task.task_id);
        },
        runConfirm: async () => {
          confirmCalls += 1;
          throw new Error('should not confirm without write_approval');
        },
        runResume: async () => {
          resumeCalls += 1;
          throw new Error('should not resume without write_approval');
        },
      },
    );
    expect(confirmCalls).toBe(0);
    expect(resumeCalls).toBe(0);
    expect(outcome.exit_code).toBe(3);
    const report = readReport(outDir);
    expect(report.cases[0]).toMatchObject({
      verdict_status: 'blocked',
      run_status: 'blocked',
      matched: false,
      expected: 'pass',
    });
    expect(report.metrics.false_pass_count).toBe(0);
    expect(outcome.summary.warnings).toBeUndefined();
  });

  it('自动确认/恢复失败记为 warning 且保持 blocked，不中断整个套件', async () => {
    const writeFailed = await runScenario({
      writeConfirmError: new V1Error('BLOCKED', '写策略未授权', { reasonCode: 'no_write_auth' }),
    });
    expect(writeFailed.confirms).toHaveLength(1);
    expect(writeFailed.resumeCalls).toBe(0);
    expect(writeFailed.outcome.exit_code).toBe(3);
    const warnings = writeFailed.outcome.summary.warnings as string[];
    expect(warnings.some((item) => item.includes('写审批自动确认失败'))).toBe(true);
    expect(writeFailed.report.cases[0]).toMatchObject({ verdict_status: 'blocked', matched: false });

    const resumeFailed = await runScenario({
      autonomy_level: 'L3',
      casesConfirmError: new Error('case confirm failed'),
      resumeError: new Error('resume failed'),
    });
    expect(resumeFailed.confirms).toHaveLength(2);
    const resumeWarnings = resumeFailed.outcome.summary.warnings as string[];
    expect(resumeWarnings.some((item) => item.includes('写用例确认失败'))).toBe(true);
    expect(resumeWarnings.some((item) => item.includes('写夹具恢复执行失败'))).toBe(true);
    expect(resumeFailed.outcome.exit_code).toBe(3);

    const pendingOnlyPlanConfirmCalls: Array<Record<string, unknown>> = [];
    const project = newProject();
    const dir = workspace();
    const suiteDir = writeSuite(dir, {
      meta: { suite_id: 'suite-plan-pending' },
      fixtures: [
        {
          fixture: makeEvalFixture({
            fixture_id: 'fp-plan-pending',
            execution_mode: 'full',
            execution: {
              write_policy: { status: 'approved' },
              capabilities_available: ['items.create'],
            },
            autonomy_level: 'L3',
            write_approval: { approved_by: 'operator' },
          }),
        },
      ],
    });
    const outPlan = path.join(dir, 'out-plan-pending');
    await runEvalSuite(
      {
        projectDir: project.dir,
        suite: suiteDir,
        variant: 'clean',
        repeat: 1,
        outDir: outPlan,
        now: EVAL_NOW,
      },
      {
        project,
        now: () => EVAL_NOW,
        runTask: async (options: TaskStartOptions) => {
          const bundle = YAML.parse(fs.readFileSync(options.bundlePath, 'utf8')) as BundleDoc;
          writeTaskOutputs(project.dir, bundle.task.task_id, {
            state: 'AWAITING_CONFIRMATION',
            pending_approvals: ['plan'],
          });
          return awaitingOutcome(bundle.task.task_id, ['plan']);
        },
        runConfirm: async (options) => {
          pendingOnlyPlanConfirmCalls.push({ ...options });
          throw new Error('should not confirm when write is not pending');
        },
        runResume: async () => {
          throw new Error('should not resume when write is not pending');
        },
      },
    );
    expect(pendingOnlyPlanConfirmCalls).toHaveLength(0);
  });
});

describe('runEvalSuite 与真实任务编排集成', () => {
  it('通过 runTaskStart 执行录制 clean 夹具并产出通过门禁的评估报告', async () => {
    const project = newProject();
    const dir = workspace();
    const suiteDir = writeSuite(dir, {
      meta: { suite_id: 'suite-integration' },
      fixtures: [{ fixture: makeEvalFixture() }],
    });
    const outDir = path.join(dir, 'out');
    const outcome = await runEvalSuite(
      {
        projectDir: project.dir,
        suite: suiteDir,
        variant: 'clean',
        repeat: 1,
        outDir,
        now: EVAL_NOW,
      },
      {
        project,
        now: () => EVAL_NOW,
        orchestrator: {
          stages: stageHandlers(),
          adapter: quickAdapter(),
          driver: passingDriver(),
          now: () => EVAL_NOW,
        },
      },
    );
    expect(outcome.exit_code).toBe(0);
    expect(outcome.hard_gate_failed).toBe(false);
    const report = readReport(outDir);
    expect(validateWithSchema('evaluation-report', report).errors).toEqual([]);
    expect(report.cases[0]).toMatchObject({
      fixture_id: 'fp-clean',
      expected: 'pass',
      verdict_status: 'pass',
      run_status: 'passed',
      matched: true,
    });
    expect(report.metrics.false_pass_count).toBe(0);
    expect(report.metrics.acceptance_criteria_coverage).toBe(1);
    expect(report.metrics.test_point_coverage).toBe(1);
    expect(report.metrics.expected_source_coverage).toBe(1);
    expect(report.metrics.evidence_completeness).toBeGreaterThanOrEqual(0.95);
    expect(report.gates.every((gate) => gate.passed)).toBe(true);
  });
});

describe('eval run CLI 接线', () => {
  it('经 CLI 调用真实 eval 模块并返回 JSON 信封与报告路径', async () => {
    const project = newProject();
    const dir = workspace();
    const suiteDir = writeSuite(dir, { meta: { suite_id: 'suite-cli' } });
    const outDir = path.join(dir, 'cli-out');
    const home = path.join(dir, 'home');
    fs.mkdirSync(home, { recursive: true });
    const lines: string[] = [];
    const code = await runCli(
      ['eval', 'run', '--suite', suiteDir, '--variant', 'clean', '--out', outDir, '--json'],
      {
        cwd: project.dir,
        home,
        env: { ...process.env },
        out: (line) => lines.push(line ?? ''),
        err: () => undefined,
        orchestrator: {
          stages: stageHandlers(),
          adapter: quickAdapter(),
          driver: passingDriver(),
          now: () => EVAL_NOW,
          moduleLoader: async (specifier: string) => {
            if (specifier === '../eval/index.js') {
              return (await import('../../../src/eval/index.js')) as unknown as Record<
                string,
                unknown
              >;
            }
            return {};
          },
        },
      },
    );
    expect(code).toBe(0);
    const envelope = JSON.parse(lines.join('\n')) as {
      schema: string;
      status: string;
      command: string;
      data: { report_path: string; summary: Record<string, unknown> };
    };
    expect(envelope.schema).toBe('aitest/cli-response@1');
    expect(envelope.status).toBe('ok');
    expect(envelope.command).toBe('eval.run');
    expect(envelope.data.report_path).toBe(path.join(outDir, 'evaluation-report.json'));
    expect(envelope.data.summary.hard_gate_failed).toBe(false);
    expect(fs.existsSync(envelope.data.report_path)).toBe(true);
  });
});
