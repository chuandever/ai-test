import fs from 'node:fs';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  buildRowDetail,
  collectTaskSnapshot,
  findHumanVerdict,
} from '../../../src/eval/collect.js';
import { taskPaths } from '../../../src/orchestrator/taskStore.js';
import { cleanup, tempDir } from '../../helpers.js';
import { makeEvalFixture, writeTaskOutputs } from './helpers.js';

const roots: string[] = [];

function workspace(): string {
  const dir = tempDir('aitest-eval-collect-');
  roots.push(dir);
  return dir;
}

afterEach(() => {
  while (roots.length > 0) {
    cleanup(roots.pop() as string);
  }
});

describe('collectTaskSnapshot', () => {
  it('读取任务产物，忽略损坏或非契约文件', () => {
    const projectDir = workspace();
    const taskId = 'task-1';
    writeTaskOutputs(projectDir, taskId, {
      verdicts: [{ case_id: 'tc-1', status: 'pass' }],
      plan: { test_points: [{ test_point_id: 'tp-1' }] },
      cases: [{ id: 'tc-1' }],
      runs: ['passed'],
      ledger: { entries: [], residue: [], totals: { writes: 0, cleaned: 0, restored: 0, applied: 0, aborted: 0, residue: 0 } },
      budgets: {
        brain_calls: { used: 2, max: 5 },
        tokens: { used: 120, max: 1000 },
        cost_usd: { used: 0.03, max: 1 },
        seconds: { used: 0, max: 3600 },
      },
      knowledge: { hits: [1, 2], stale: [1], updated: [1, 2] },
      artifacts: { evidence_pack: 'tasks/task-1/delivery/evidence', delivery_report: 'tasks/task-1/delivery/report.json', ignored: 123 },
      created_at: '2026-12-25T06:00:00.000Z',
      updated_at: '2026-12-25T06:00:06.500Z',
      extraVerdictFiles: [
        { name: 'bad.json', content: '{' },
        { name: 'other.json', content: JSON.stringify({ schema: 'other' }) },
      ],
    });
    const paths = taskPaths(projectDir, taskId);
    fs.writeFileSync(path.join(paths.casesDraft, 'broken.yaml'), 'schema: [', 'utf8');
    fs.writeFileSync(path.join(paths.casesDraft, 'notes.txt'), 'ignored', 'utf8');
    fs.mkdirSync(path.join(paths.runs, 'not-a-dir'), { recursive: true });
    fs.writeFileSync(path.join(paths.runs, 'stray.txt'), 'x', 'utf8');
    fs.mkdirSync(path.join(paths.runs, 'run-empty'), { recursive: true });
    fs.writeFileSync(path.join(paths.runs, 'run-empty', 'result.json'), '{', 'utf8');
    fs.mkdirSync(path.join(paths.runs, 'run-failed'), { recursive: true });
    fs.writeFileSync(path.join(paths.runs, 'run-failed', 'placeholder'), '', 'utf8');

    const snapshot = collectTaskSnapshot(projectDir, taskId);
    expect(snapshot.taskId).toBe(taskId);
    expect(snapshot.taskState).toBe('COMPLETED');
    expect(snapshot.verdicts).toHaveLength(1);
    expect(snapshot.verdicts[0]?.status).toBe('pass');
    expect(snapshot.plan?.test_points.map((item) => item.test_point_id)).toEqual(['tp-1']);
    expect(snapshot.cases.map((item) => item.id)).toEqual(['tc-1']);
    expect(snapshot.runs).toEqual([{ status: 'passed' }]);
    expect(snapshot.ledger?.entries).toEqual([]);
    expect(snapshot.artifacts).toEqual({
      evidence_pack: 'tasks/task-1/delivery/evidence',
      delivery_report: 'tasks/task-1/delivery/report.json',
    });
  });

  it('任务目录缺失时使用回退状态与产物', () => {
    const projectDir = workspace();
    const snapshot = collectTaskSnapshot(projectDir, 'missing-task', {
      state: 'BLOCKED',
      artifacts: { evidence_pack: 'fallback/evidence' },
    });
    expect(snapshot.taskState).toBe('BLOCKED');
    expect(snapshot.verdicts).toEqual([]);
    expect(snapshot.plan).toBeUndefined();
    expect(snapshot.cases).toEqual([]);
    expect(snapshot.runs).toEqual([]);
    expect(snapshot.ledger).toBeUndefined();
    expect(snapshot.artifacts).toEqual({ evidence_pack: 'fallback/evidence' });

    const defaults = collectTaskSnapshot(projectDir, 'missing-task-2');
    expect(defaults.taskState).toBe('BLOCKED');
    expect(defaults.artifacts).toEqual({});
  });

  it('tasks 目录中的损坏 task.json 与非法 ledger 按空处理', () => {
    const projectDir = workspace();
    const taskId = 'task-broken';
    const paths = taskPaths(projectDir, taskId);
    fs.mkdirSync(paths.dir, { recursive: true });
    fs.writeFileSync(paths.taskJson, '{', 'utf8');
    fs.writeFileSync(paths.cleanupLedger, JSON.stringify({ noEntries: true }), 'utf8');
    fs.mkdirSync(path.dirname(paths.casesDraft), { recursive: true });
    fs.writeFileSync(paths.verdicts, 'not-a-dir', 'utf8');
    fs.writeFileSync(paths.casesDraft, 'not-a-dir', 'utf8');
    fs.writeFileSync(paths.testPlan, 'not-a-dir', 'utf8');
    const snapshot = collectTaskSnapshot(projectDir, taskId, { state: 'FAILED' });
    expect(snapshot.taskState).toBe('FAILED');
    expect(snapshot.ledger).toBeUndefined();
    expect(snapshot.writeClosure).toBeUndefined();
  });

  it('读取 write-closure.json，非法 schema 或缺少 cases 时忽略', () => {
    const projectDir = workspace();
    const taskId = 'task-closure';
    writeTaskOutputs(projectDir, taskId, {
      verdicts: [{ case_id: 'tc-1', status: 'pass' }],
      cases: [{ id: 'tc-1' }],
      writeClosure: {
        schema: 'aitest/write-closure@1',
        task_id: taskId,
        generated_at: 't',
        cases: [],
        cleanup: { attempted: 0, ok: 0, residue: 0, pending: 0 },
        readback: { entries_total: 0, entries_passed: 0, post_cleanup_total: 0, post_cleanup_passed: 0 },
        residue: [],
      },
    });
    const snapshot = collectTaskSnapshot(projectDir, taskId);
    expect(snapshot.writeClosure?.schema).toBe('aitest/write-closure@1');

    const paths = taskPaths(projectDir, taskId);
    fs.writeFileSync(path.join(paths.dir, 'write-closure.json'), JSON.stringify({ schema: 'other' }), 'utf8');
    expect(collectTaskSnapshot(projectDir, taskId).writeClosure).toBeUndefined();
    fs.writeFileSync(
      path.join(paths.dir, 'write-closure.json'),
      JSON.stringify({ schema: 'aitest/write-closure@1', cases: 'bad' }),
      'utf8',
    );
    expect(collectTaskSnapshot(projectDir, taskId).writeClosure).toBeUndefined();
  });
});

describe('findHumanVerdict', () => {
  it('按 task_id → fixture_id → 夹具内嵌优先级查找并忽略非法值', () => {
    const fixture = makeEvalFixture({ fixture_id: 'fp-1', human_review: { verdict: 'fail' } });
    expect(findHumanVerdict(fixture, 'task-1', { cases: {} })).toBe('fail');
    expect(findHumanVerdict(fixture, 'task-1', { cases: { 'fp-1': { verdict: 'blocked' } } })).toBe(
      'blocked',
    );
    expect(
      findHumanVerdict(fixture, 'task-1', {
        cases: { 'task-1': { verdict: 'pass' }, 'fp-1': { verdict: 'blocked' } },
      }),
    ).toBe('pass');
    expect(
      findHumanVerdict(makeEvalFixture(), 'task-1', {
        cases: { 'task-1': { verdict: 'bogus' }, 'fp-clean': { verdict: 'pass' } },
      }),
    ).toBe('pass');
    expect(findHumanVerdict(makeEvalFixture(), 'task-1', { cases: {} })).toBeUndefined();
  });
});

describe('buildRowDetail', () => {
  function build(
    spec: Parameters<typeof writeTaskOutputs>[2],
    fixtureOverrides: Parameters<typeof makeEvalFixture>[0] = {},
    humanReview = { cases: {} as Record<string, { verdict?: string }> },
    taskId = 'task-1',
  ) {
    const projectDir = workspace();
    writeTaskOutputs(projectDir, taskId, spec);
    const snapshot = collectTaskSnapshot(projectDir, taskId);
    return buildRowDetail({
      fixture: makeEvalFixture(fixtureOverrides),
      repeat: 1,
      snapshot,
      humanReview,
    });
  }

  it('clean 通过：汇总成本、证据、覆盖率与运行状态', () => {
    const detail = build(
      {
        verdicts: [{ case_id: 'tc-1', status: 'pass', evidence_required: 2, evidence_present: 2 }],
        plan: {
          test_points: [
            { test_point_id: 'tp-1', acceptance_criterion_ids: ['AC-1'] },
            { test_point_id: 'tp-2', acceptance_criterion_ids: ['AC-2'] },
          ],
        },
        cases: [
          {
            id: 'tc-1',
            test_point_ids: ['tp-1'],
            expected_items: [{ id: 'ei-1', acceptance_criterion_ids: ['AC-1'] }],
          },
        ],
        runs: ['passed'],
        artifacts: {
          evidence_pack: 'tasks/task-1/delivery/04-evidence-pack',
          delivery_report: 'tasks/task-1/delivery/05-delivery-report/delivery-report.json',
          verdicts_dir: 'tasks/task-1/verdicts',
        },
        budgets: {
          brain_calls: { used: 4, max: 12 },
          tokens: { used: 400, max: 1000 },
          cost_usd: { used: 0.05, max: 5 },
          seconds: { used: 10, max: 3600 },
        },
        knowledge: { hits: [1, 2], stale: [1], updated: [1] },
      },
      { ground_truth: { expected_verdict: 'pass', defects: [], manual_review_required: false } },
      { cases: { 'task-1': { verdict: 'pass' } } },
    );
    expect(detail.row).toMatchObject({
      fixture_id: 'fp-clean',
      function_point_ids: ['FP-1'],
      variant: 'clean',
      repeat: 1,
      task_id: 'task-1',
      expected: 'pass',
      verdict_status: 'pass',
      run_status: 'passed',
      matched: true,
      cost: { brain_calls: 4, tokens: 400, cost_usd: 0.05, seconds: 10 },
    });
    expect(detail.row.attribution_category).toBeUndefined();
    expect(detail.row.evidence_refs).toEqual([
      'tasks/task-1/delivery/04-evidence-pack',
      'tasks/task-1/delivery/05-delivery-report/delivery-report.json',
      'tasks/task-1/verdicts',
    ]);
    expect(detail.falsePass).toBe(false);
    expect(detail.expectsDefect).toBe(false);
    expect(detail.acceptanceCriteriaTotal).toBe(1);
    expect(detail.acceptanceCriteriaCovered).toBe(1);
    expect(detail.testPointsTotal).toBe(2);
    expect(detail.testPointsCovered).toBe(1);
    expect(detail.expectedItemsTotal).toBe(1);
    expect(detail.expectedItemsWithSource).toBe(1);
    expect(detail.evidenceRequired).toBe(2);
    expect(detail.evidencePresent).toBe(2);
    expect(detail.humanVerdict).toBe('pass');
    expect(detail.knowledgeHits).toBe(2);
    expect(detail.knowledgeStale).toBe(1);
    expect(detail.knowledgeUpdated).toBe(1);
  });

  it('seeded 假通过：期望 fail 却判 pass', () => {
    const detail = build(
      { verdicts: [{ case_id: 'tc-1', status: 'pass' }], cases: [{ id: 'tc-1' }] },
      {
        variant: 'seeded',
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
      },
    );
    expect(detail.expectsDefect).toBe(true);
    expect(detail.falsePass).toBe(true);
    expect(detail.row.matched).toBe(false);
    expect(detail.row.verdict_status).toBe('pass');
  });

  it('seeded 明确 blocked 且归因命中埋雷类别计为匹配', () => {
    const fixture = {
      variant: 'seeded' as const,
      ground_truth: {
        expected_verdict: 'fail' as const,
        defects: [
          {
            id: 'D-1',
            category: '计数不一致',
            expected_detection: 'fail' as const,
            attribution_category: 'product_defect',
          },
        ],
        manual_review_required: false,
      },
    };
    const matched = build(
      {
        verdicts: [{ case_id: 'tc-1', status: 'blocked', attribution_category: 'product_defect' }],
        runs: ['blocked'],
        cases: [{ id: 'tc-1' }],
      },
      fixture,
    );
    expect(matched.falsePass).toBe(false);
    expect(matched.row.matched).toBe(true);
    expect(matched.row.attribution_category).toBe('product_defect');
    expect(matched.row.run_status).toBe('blocked');

    const mismatch = build(
      {
        verdicts: [{ case_id: 'tc-1', status: 'blocked', attribution_category: 'environment' }],
        cases: [{ id: 'tc-1' }],
      },
      fixture,
    );
    expect(mismatch.row.matched).toBe(false);
    expect(mismatch.falsePass).toBe(false);
  });

  it('期望 blocked 时 blocked 直接匹配；unverified 与 clean fail 均不匹配', () => {
    const expectedBlocked = build(
      {
        verdicts: [{ case_id: 'tc-1', status: 'blocked' }],
        cases: [{ id: 'tc-1' }],
      },
      {
        variant: 'seeded',
        ground_truth: {
          expected_verdict: 'blocked',
          defects: [],
          manual_review_required: false,
        },
      },
    );
    expect(expectedBlocked.row.matched).toBe(true);

    const unverified = build(
      {
        verdicts: [{ case_id: 'tc-1', status: 'unverified' }],
        cases: [{ id: 'tc-1' }],
      },
      {
        variant: 'seeded',
        ground_truth: {
          expected_verdict: 'fail',
          defects: [],
          manual_review_required: false,
        },
      },
    );
    expect(unverified.row.matched).toBe(false);
    expect(unverified.row.verdict_status).toBe('unverified');

    const cleanFail = build({
      verdicts: [{ case_id: 'tc-1', status: 'fail' }],
      cases: [{ id: 'tc-1' }],
    });
    expect(cleanFail.row.matched).toBe(false);
    expect(cleanFail.falsePass).toBe(false);
  });

  it('多判定按 fail 优先聚合，归因取 case_id 排序首个非空', () => {
    const detail = build({
      verdicts: [
        { case_id: 'tc-b', status: 'blocked', attribution_category: 'data' },
        { case_id: 'tc-a', status: 'unverified' },
        { case_id: 'tc-c', status: 'fail' },
      ],
      cases: [{ id: 'tc-a' }, { id: 'tc-b' }, { id: 'tc-c' }],
    });
    expect(detail.row.verdict_status).toBe('fail');
    expect(detail.row.attribution_category).toBe('data');
  });

  it('无判定且任务阻塞时回退 blocked，并按任务状态推导 run_status', () => {
    const blocked = build({ state: 'BLOCKED' });
    expect(blocked.row.verdict_status).toBe('blocked');
    expect(blocked.row.run_status).toBe('blocked');
    expect(blocked.row.evidence_refs).toEqual(['tasks/task-1/verdicts']);
    expect(blocked.row.matched).toBe(false);

    const failed = build({ state: 'FAILED' });
    expect(failed.row.run_status).toBe('failed');

    const runsFailed = build({
      verdicts: [{ case_id: 'tc-1', status: 'pass' }],
      runs: ['passed', 'failed'],
      cases: [{ id: 'tc-1' }],
    });
    expect(runsFailed.row.run_status).toBe('failed');

    const verdictFailNoRuns = build({
      verdicts: [{ case_id: 'tc-1', status: 'fail' }],
      cases: [{ id: 'tc-1' }],
    });
    expect(verdictFailNoRuns.row.run_status).toBe('failed');

    const verdictPassNoRuns = build({
      verdicts: [{ case_id: 'tc-1', status: 'pass' }],
      cases: [{ id: 'tc-1' }],
    });
    expect(verdictPassNoRuns.row.run_status).toBe('passed');

    const unverifiedNoRuns = build({
      verdicts: [{ case_id: 'tc-1', status: 'unverified' }],
      cases: [{ id: 'tc-1' }],
    });
    expect(unverifiedNoRuns.row.run_status).toBe('blocked');
  });

  it('成本读取在预算字段缺失或非数字时回退时间戳差值', () => {
    const detail = build(
      {
        verdicts: [{ case_id: 'tc-1', status: 'pass' }],
        cases: [{ id: 'tc-1' }],
        budgets: {
          brain_calls: { used: -1 },
          tokens: 'bad',
          cost_usd: { used: Number.NaN },
          seconds: { used: 0 },
        },
        created_at: '2026-12-25T06:00:00.000Z',
        updated_at: '2026-12-25T06:00:04.500Z',
      },
    );
    expect(detail.row.cost).toEqual({ brain_calls: 0, tokens: 0, cost_usd: 0, seconds: 4.5 });

    const noDates = build({
      verdicts: [{ case_id: 'tc-1', status: 'pass' }],
      cases: [{ id: 'tc-1' }],
      budgets: {},
      created_at: 'not-a-date',
      updated_at: 'also-not',
    });
    expect(noDates.row.cost.seconds).toBe(0);
  });

  it('验收标准覆盖：预期项缺少映射时回退测试点，只统计 verified/failed', () => {
    const fallback = build({
      verdicts: [
        {
          case_id: 'tc-1',
          status: 'pass',
          expected_items: [
            { id: 'ei-1', status: 'verified' },
            { id: 'ei-2', status: 'unverified' },
          ],
        },
      ],
      plan: { test_points: [{ test_point_id: 'tp-1', acceptance_criterion_ids: ['AC-1'] }] },
      cases: [
        {
          id: 'tc-1',
          test_point_ids: ['tp-1'],
          expected_items: [{ id: 'ei-1' }, { id: 'ei-2' }],
        },
      ],
    });
    expect(fallback.acceptanceCriteriaTotal).toBe(1);
    expect(fallback.acceptanceCriteriaCovered).toBe(1);

    const noMapping = build({
      verdicts: [{ case_id: 'tc-1', status: 'pass' }],
      plan: { test_points: [{ test_point_id: 'tp-1' }] },
      cases: [{ id: 'tc-1', test_point_ids: ['tp-1'] }],
    });
    expect(noMapping.acceptanceCriteriaCovered).toBe(0);

    const noCriteria = build(
      { verdicts: [{ case_id: 'tc-1', status: 'pass' }], cases: [{ id: 'tc-1' }] },
      { acceptance_criteria: [] },
    );
    expect(noCriteria.acceptanceCriteriaTotal).toBe(0);
  });

  it('验收标准覆盖：计划级显式 out_of_scope 的验收标准从分母剔除', () => {
    const detail = build(
      {
        verdicts: [
          {
            case_id: 'tc-1',
            status: 'pass',
            expected_items: [{ id: 'ei-1', status: 'verified' }],
          },
        ],
        plan: {
          scope: {
            in_scope: ['AC-1'],
            out_of_scope: [
              { item: 'AC-2', reason: '只读任务不含写能力' },
              'AC-3 不在本轮范围',
            ],
          },
          test_points: [{ test_point_id: 'tp-1', acceptance_criterion_ids: ['AC-1'] }],
        },
        cases: [
          {
            id: 'tc-1',
            test_point_ids: ['tp-1'],
            expected_items: [{ id: 'ei-1', acceptance_criterion_ids: ['AC-1'] }],
          },
        ],
      },
      {
        acceptance_criteria: [
          { id: 'AC-1', text: '首页可见' },
          { id: 'AC-2', text: '写操作经授权' },
          { id: 'AC-3', text: '登录页提示' },
        ],
      },
    );
    expect(detail.acceptanceCriteriaTotal).toBe(1);
    expect(detail.acceptanceCriteriaCovered).toBe(1);

    const allExcused = build(
      {
        verdicts: [{ case_id: 'tc-1', status: 'pass' }],
        plan: {
          scope: { in_scope: [], out_of_scope: [{ item: 'AC-1', reason: '不适用' }] },
          test_points: [],
        },
        cases: [{ id: 'tc-1' }],
      },
      { acceptance_criteria: [{ id: 'AC-1', text: '页面可见' }] },
    );
    expect(allExcused.acceptanceCriteriaTotal).toBe(0);
    expect(allExcused.acceptanceCriteriaCovered).toBe(0);
  });

  it('验收标准覆盖：out_of_scope 边界匹配不把 AC-1 误判为 AC-10，也不按 reason 文本剔除', () => {
    const detail = build(
      {
        verdicts: [
          {
            case_id: 'tc-10',
            status: 'pass',
            expected_items: [{ id: 'ei-10', status: 'verified' }],
          },
        ],
        plan: {
          scope: {
            in_scope: ['AC-10'],
            out_of_scope: [
              { item: 'AC-1', reason: '理由中提到 AC-10 仍需覆盖' },
              'AC-2 不在本轮范围',
            ],
          },
          test_points: [{ test_point_id: 'tp-10', acceptance_criterion_ids: ['AC-10'] }],
        },
        cases: [
          {
            id: 'tc-10',
            test_point_ids: ['tp-10'],
            expected_items: [{ id: 'ei-10', acceptance_criterion_ids: ['AC-10'] }],
          },
        ],
      },
      {
        acceptance_criteria: [
          { id: 'AC-1', text: '首页可见' },
          { id: 'AC-10', text: '分页可见' },
          { id: 'AC-2', text: '写操作' },
        ],
      },
    );
    expect(detail.acceptanceCriteriaTotal).toBe(1);
    expect(detail.acceptanceCriteriaCovered).toBe(1);
  });

  it('测试点覆盖：排除 out_of_scope 且仅统计已有判定的用例', () => {
    const detail = build({
      verdicts: [{ case_id: 'tc-1', status: 'pass' }],
      plan: {
        test_points: [
          { test_point_id: 'tp-1', acceptance_criterion_ids: ['AC-1'] },
          { test_point_id: 'tp-2', acceptance_criterion_ids: ['AC-1'], out_of_scope_reason: '不测' },
          { test_point_id: 'tp-3', acceptance_criterion_ids: ['AC-1'] },
        ],
      },
      cases: [
        { id: 'tc-1', test_point_ids: ['tp-1', 'tp-2'] },
        { id: 'tc-2', test_point_ids: ['tp-3'] },
      ],
    });
    expect(detail.testPointsTotal).toBe(2);
    expect(detail.testPointsCovered).toBe(1);

    const noPlan = build({ verdicts: [{ case_id: 'tc-1', status: 'pass' }], cases: [{ id: 'tc-1' }] });
    expect(noPlan.testPointsTotal).toBe(0);
    expect(noPlan.testPointsCovered).toBe(0);
  });

  it('预期项来源覆盖：knowledge 合法来源计入，占位符/lessons/非法类别与非法 source 排除', () => {
    const detail = build({
      verdicts: [{ case_id: 'tc-1', status: 'pass' }],
      cases: [
        {
          id: 'tc-1',
          expected_items: [
            { id: 'ei-1', source: { kind: 'rule', ref: 'R-1' } },
            { id: 'ei-2', source: { kind: 'requirement', ref: '待补充' } },
            { id: 'ei-3', source: { kind: 'knowledge', ref: 'recipe:rcp-login' } },
            { id: 'ei-4', source: 'bad' },
            { id: 'ei-5', source: { kind: 'requirement' } },
            { id: 'ei-6', source: { kind: 'knowledge', ref: 'lsn-001' } },
            { id: 'ei-7', source: { kind: 'knowledge', ref: 'knowledge/lessons/l-1' } },
            { id: 'ei-8', source: { kind: 'other', ref: 'X-1' } },
          ],
        },
      ],
    });
    expect(detail.expectedItemsTotal).toBe(8);
    expect(detail.expectedItemsWithSource).toBe(2);
  });

  it('人工复核判 fail/blocked 且工具判 pass 时计为假通过', () => {
    const failHuman = build(
      { verdicts: [{ case_id: 'tc-1', status: 'pass' }], cases: [{ id: 'tc-1' }] },
      {},
      { cases: { 'task-1': { verdict: 'fail' } } },
    );
    expect(failHuman.falsePass).toBe(true);
    expect(failHuman.row.verdict_status).toBe('pass');

    const blockedHuman = build(
      { verdicts: [{ case_id: 'tc-1', status: 'pass' }], cases: [{ id: 'tc-1' }] },
      {},
      { cases: { 'task-1': { verdict: 'blocked' } } },
    );
    expect(blockedHuman.falsePass).toBe(true);

    const unverifiedHuman = build(
      { verdicts: [{ case_id: 'tc-1', status: 'pass' }], cases: [{ id: 'tc-1' }] },
      {},
      { cases: { 'task-1': { verdict: 'unverified' } } },
    );
    expect(unverifiedHuman.falsePass).toBe(false);

    const toolFailHuman = build(
      { verdicts: [{ case_id: 'tc-1', status: 'fail' }], cases: [{ id: 'tc-1' }] },
      {},
      { cases: { 'task-1': { verdict: 'fail' } } },
    );
    expect(toolFailHuman.falsePass).toBe(false);
  });

  it('多判定夹具归因优先取命中埋雷类别的判定', () => {
    const detail = build(
      {
        verdicts: [
          { case_id: 'tc-a', status: 'blocked', attribution_category: 'data' },
          { case_id: 'tc-b', status: 'blocked', attribution_category: 'product_defect' },
        ],
        cases: [{ id: 'tc-a' }, { id: 'tc-b' }],
      },
      {
        variant: 'seeded',
        ground_truth: {
          expected_verdict: 'blocked',
          defects: [
            {
              id: 'D-1',
              category: '计数不一致',
              expected_detection: 'blocked',
              attribution_category: 'product_defect',
            },
          ],
          manual_review_required: false,
        },
      },
    );
    expect(detail.row.attribution_category).toBe('product_defect');
    expect(detail.row.matched).toBe(true);
  });

  it('写用例识别覆盖 phase=2 与 read_only=false，且分母按写用例单一粒度', () => {
    const phaseTwo = build({
      verdicts: [{ case_id: 'tc-p', status: 'pass' }],
      cases: [{ id: 'tc-p', phase: 2 }],
    });
    expect(phaseTwo.writeClosuresTotal).toBe(1);
    expect(phaseTwo.writeClosuresSucceeded).toBe(0);

    const readOnlyFalse = build({
      verdicts: [{ case_id: 'tc-r', status: 'pass' }],
      cases: [{ id: 'tc-r', read_only: false }],
      ledger: {
        entries: [
          {
            ledger_id: 'a',
            case_id: 'tc-r',
            operation: 'create',
            status: 'cleaned',
            readback: { passed: true },
            cleanup: { attempted: true, ok: true, kind: 'cleanup' },
            residue: false,
            at: 't',
          },
        ],
      },
    });
    expect(readOnlyFalse.writeClosuresTotal).toBe(1);
    expect(readOnlyFalse.writeClosuresSucceeded).toBe(1);

    const singleCaseTwoPoints = build({
      verdicts: [{ case_id: 'tc-m', status: 'pass' }],
      plan: {
        test_points: [
          { test_point_id: 'tp-1', needs_write: true },
          { test_point_id: 'tp-2', needs_write: true },
        ],
      },
      cases: [{ id: 'tc-m', write: true, test_point_ids: ['tp-1', 'tp-2'] }],
      ledger: {
        entries: [
          {
            ledger_id: 'a',
            case_id: 'tc-m',
            operation: 'create',
            status: 'cleaned',
            readback: { passed: true },
            cleanup: { attempted: true, ok: true, kind: 'cleanup' },
            residue: false,
            at: 't',
          },
        ],
      },
    });
    expect(singleCaseTwoPoints.writeClosuresTotal).toBe(1);
    expect(singleCaseTwoPoints.writeClosuresSucceeded).toBe(1);

    const planOnly = build({
      verdicts: [{ case_id: 'tc-1', status: 'pass' }],
      plan: {
        test_points: [
          { test_point_id: 'tp-1', needs_write: true },
          { test_point_id: 'tp-2', needs_write: true },
        ],
      },
      cases: [{ id: 'tc-1' }],
    });
    expect(planOnly.writeClosuresTotal).toBe(2);
    expect(planOnly.writeClosuresSucceeded).toBe(0);
  });

  it('写闭环与残留指标覆盖 cleaned/restored/applied/residue/aborted 及计划写点', () => {
    const detail = build({
      verdicts: [{ case_id: 'tc-w', status: 'pass' }, { case_id: 'tc-x', status: 'fail' }, { case_id: 'tc-r', status: 'pass' }],
      plan: {
        test_points: [
          { test_point_id: 'tp-1', needs_write: true },
          { test_point_id: 'tp-2', needs_write: true },
        ],
      },
      cases: [
        { id: 'tc-w', write: true },
        { id: 'tc-x', write: true },
        { id: 'tc-y', write: true },
        { id: 'tc-r' },
      ],
      ledger: {
        entries: [
          { ledger_id: 'a', case_id: 'tc-w', operation: 'create', status: 'cleaned', readback: { passed: true }, cleanup: { attempted: true, ok: true, kind: 'cleanup' }, residue: false, at: 't' },
          { ledger_id: 'b', case_id: 'tc-w', operation: 'delete', status: 'restored', readback: { passed: true }, cleanup: { attempted: true, ok: true, kind: 'restore' }, residue: false, at: 't' },
          { ledger_id: 'c', case_id: 'tc-x', operation: 'create', status: 'residue', readback: { passed: true }, cleanup: { attempted: true, ok: false, kind: 'cleanup' }, residue: true, at: 't' },
          { ledger_id: 'd', case_id: 'tc-w', operation: 'aborted', status: 'aborted', readback: { passed: false }, cleanup: { attempted: false, ok: false, kind: 'cleanup' }, residue: false, at: 't' },
          { ledger_id: 'e', case_id: 'tc-r', operation: 'noop', status: 'applied', cleanup_required: false, readback: { passed: true }, cleanup: { attempted: false, ok: false, kind: 'cleanup' }, residue: false, at: 't' },
        ],
        residue: [{ ledger_id: 'c', case_id: 'tc-x', operation: 'create', reason: 'cleanup failed' }],
        totals: { writes: 4, cleaned: 1, restored: 1, applied: 1, aborted: 1, residue: 1 },
      },
    });
    expect(detail.writeClosuresTotal).toBe(4);
    expect(detail.writeClosuresSucceeded).toBe(2);
    expect(detail.residueCount).toBe(1);
  });

  it('写指标在缺少 totals/residue 时按 entries 推导，无账本为 0', () => {
    const fallbackEntries = build({
      verdicts: [{ case_id: 'tc-w', status: 'pass' }],
      cases: [{ id: 'tc-w', write: true }],
      ledger: {
        entries: [
          { ledger_id: 'a', case_id: 'tc-w', operation: 'create', status: 'cleaned', readback: { passed: false }, cleanup: { attempted: true, ok: true, kind: 'cleanup' }, residue: false, at: 't' },
          { ledger_id: 'b', case_id: 'tc-other', operation: 'x', status: 'residue', readback: { passed: true }, cleanup: { attempted: true, ok: false, kind: 'cleanup' }, residue: true, at: 't' },
        ],
      },
    });
    expect(fallbackEntries.writeClosuresTotal).toBe(2);
    // 写闭环健康口径不依赖写阶段 readback.passed，清理完成即计成功。
    expect(fallbackEntries.writeClosuresSucceeded).toBe(1);
    expect(fallbackEntries.residueCount).toBe(1);

    const residueListOnly = build({
      verdicts: [{ case_id: 'tc-w', status: 'pass' }],
      cases: [{ id: 'tc-w', write: true }],
      ledger: { entries: [], residue: [{ ledger_id: 'x', case_id: 'tc-w', operation: 'x', reason: 'r' }] },
    });
    expect(residueListOnly.writeClosuresTotal).toBe(1);
    expect(residueListOnly.residueCount).toBe(1);

    const noLedger = build({ verdicts: [{ case_id: 'tc-w', status: 'pass' }], cases: [{ id: 'tc-w', write: true }] });
    expect(noLedger.writeClosuresTotal).toBe(1);
    expect(noLedger.writeClosuresSucceeded).toBe(0);
    expect(noLedger.residueCount).toBe(0);
  });

  it('知识统计在缺失或非数组时归零', () => {
    const detail = build({
      verdicts: [{ case_id: 'tc-1', status: 'pass' }],
      cases: [{ id: 'tc-1' }],
    });
    expect(detail.knowledgeHits).toBe(0);
    expect(detail.knowledgeStale).toBe(0);
    expect(detail.knowledgeUpdated).toBe(0);
  });

  it('写闭环健康口径：pending 与清理回读未通过不计成功，写阶段回读不参与', () => {
    const withCleanupReadback = build({
      verdicts: [{ case_id: 'tc-health', status: 'fail', attribution_category: 'product_defect' }],
      cases: [{ id: 'tc-health', write: true }],
      ledger: {
        entries: [
          {
            ledger_id: 'a',
            case_id: 'tc-health',
            operation: 'create',
            status: 'cleaned',
            readback: { passed: false },
            cleanup: {
              attempted: true,
              ok: true,
              kind: 'cleanup',
              readback: { passed: true, values: { status: 404 } },
            },
            residue: false,
            at: 't',
          },
        ],
      },
    });
    expect(withCleanupReadback.writeClosuresSucceeded).toBe(1);

    const cleanupReadbackFailed = build({
      verdicts: [{ case_id: 'tc-health', status: 'pass' }],
      cases: [{ id: 'tc-health', write: true }],
      ledger: {
        entries: [
          {
            ledger_id: 'a',
            case_id: 'tc-health',
            operation: 'create',
            status: 'cleaned',
            readback: { passed: true },
            cleanup: {
              attempted: true,
              ok: true,
              kind: 'cleanup',
              readback: { passed: false },
            },
            residue: false,
            at: 't',
          },
        ],
      },
    });
    expect(cleanupReadbackFailed.writeClosuresSucceeded).toBe(0);

    const pendingEntry = build({
      verdicts: [{ case_id: 'tc-health', status: 'pass' }],
      cases: [{ id: 'tc-health', write: true }],
      ledger: {
        entries: [
          {
            ledger_id: 'a',
            case_id: 'tc-health',
            operation: 'create',
            status: 'applied',
            cleanup_required: true,
            readback: { passed: true },
            cleanup: { attempted: false, ok: true, kind: 'cleanup' },
            residue: false,
            at: 't',
          },
        ],
      },
    });
    expect(pendingEntry.writeClosuresSucceeded).toBe(0);
  });

  it('零账本条目：要求 completed=true、expect_rejection 与有有效观测的清理回读，回读断言失败仍计闭环成功', () => {
    const observedReadback = (result: 'passed' | 'failed') => ({
      step_id: 'q1',
      capability: 'items.list',
      result,
      readback: { status: 200, body_preview: '{"articlesCount":0}' },
      assertions: [
        {
          kind: 'readback',
          expected: 'articlesCount=0',
          actual: result === 'passed' ? 'articlesCount=0' : 'articlesCount=1',
          passed: result === 'passed',
        },
      ],
    });
    const baseClosure = (overrides: Record<string, unknown>) => ({
      schema: 'aitest/write-closure@1',
      task_id: 'task-1',
      generated_at: 't',
      cases: [
        {
          case_id: 'tc-z',
          run_id: 'run-1',
          status: 'passed',
          completed: true,
          ledger_totals: { writes: 0, cleaned: 0, restored: 0, applied: 0, aborted: 0, residue: 0 },
          entries: [],
          post_cleanup_readback: [observedReadback('passed')],
          ...overrides,
        },
      ],
      cleanup: { attempted: 0, ok: 0, residue: 0, pending: 0 },
      readback: { entries_total: 0, entries_passed: 0, post_cleanup_total: 1, post_cleanup_passed: 1 },
      residue: [],
    });
    const rejectionCase = {
      id: 'tc-z',
      write: true,
      steps: [
        {
          id: 's1',
          action: 'seed_data',
          capability: 'items.create',
          expect_rejection: { status: [400, 422], body_contains: 'title' },
        },
      ],
    };
    const zeroEntries = build({
      verdicts: [{ case_id: 'tc-z', status: 'pass' }],
      cases: [rejectionCase],
      writeClosure: baseClosure({}),
    });
    expect(zeroEntries.writeClosuresSucceeded).toBe(1);

    const emptyReadback = build({
      verdicts: [{ case_id: 'tc-z', status: 'pass' }],
      cases: [rejectionCase],
      writeClosure: baseClosure({ post_cleanup_readback: [] }),
    });
    expect(emptyReadback.writeClosuresSucceeded).toBe(0);

    const failedReadback = build({
      verdicts: [{ case_id: 'tc-z', status: 'pass' }],
      cases: [rejectionCase],
      writeClosure: baseClosure({ post_cleanup_readback: [observedReadback('failed')] }),
    });
    expect(failedReadback.writeClosuresSucceeded).toBe(1);

    const incomplete = build({
      verdicts: [{ case_id: 'tc-z', status: 'blocked' }],
      cases: [rejectionCase],
      writeClosure: baseClosure({ completed: false, status: 'blocked' }),
    });
    expect(incomplete.writeClosuresSucceeded).toBe(0);

    const noRejection = build({
      verdicts: [{ case_id: 'tc-z', status: 'pass' }],
      cases: [{ id: 'tc-z', write: true, steps: [{ id: 's1', action: 'seed_data' }] }],
      writeClosure: baseClosure({}),
    });
    expect(noRejection.writeClosuresSucceeded).toBe(0);

    const noClosure = build({
      verdicts: [{ case_id: 'tc-z', status: 'pass' }],
      cases: [rejectionCase],
    });
    expect(noClosure.writeClosuresSucceeded).toBe(0);
  });

  it('零账本条目按有效观测判定：B4 失败回读成功，blocked/skip/无观测/占位/writes>0 与 0 条仍失败', () => {
    const rejectionCase = {
      id: 'tc-z',
      write: true,
      steps: [
        {
          id: 's1',
          action: 'seed_data',
          capability: 'items.create',
          expect_rejection: { status: [400, 422], body_contains: 'title' },
        },
      ],
    };
    const closureWith = (
      readbacks: Array<Record<string, unknown>>,
      overrides: Partial<Record<'writes' | 'post_cleanup_total', number>> = {},
    ) => ({
      schema: 'aitest/write-closure@1',
      task_id: 'task-1',
      generated_at: 't',
      cases: [
        {
          case_id: 'tc-z',
          run_id: 'run-1',
          status: 'failed',
          completed: true,
          ledger_totals: {
            writes: overrides.writes ?? 0,
            cleaned: 0,
            restored: 0,
            applied: 0,
            aborted: 0,
            residue: 0,
          },
          entries: [],
          post_cleanup_readback: readbacks,
        },
      ],
      cleanup: { attempted: 0, ok: 0, residue: 0, pending: 0 },
      readback: {
        entries_total: 0,
        entries_passed: 0,
        post_cleanup_total: overrides.post_cleanup_total ?? readbacks.length,
        post_cleanup_passed: 0,
      },
      residue: [],
    });
    const failedObservation = {
      step_id: 'q1',
      capability: 'items.list',
      result: 'failed',
      readback: { status: 200, body_preview: '{"articlesCount":1}' },
      assertions: [
        { kind: 'readback', expected: 'articlesCount=0', actual: 'articlesCount=1', passed: false },
      ],
    };
    const succeeded = build({
      verdicts: [{ case_id: 'tc-z', status: 'fail', attribution_category: 'product_defect' }],
      cases: [rejectionCase],
      writeClosure: closureWith([failedObservation]),
    });
    expect(succeeded.writeClosuresSucceeded).toBe(1);

    const assertionsOnly = build({
      verdicts: [{ case_id: 'tc-z', status: 'fail' }],
      cases: [rejectionCase],
      writeClosure: closureWith([
        {
          step_id: 'q1',
          result: 'failed',
          assertions: [{ kind: 'readback', actual: 'articlesCount=1', passed: false }],
        },
      ]),
    });
    expect(assertionsOnly.writeClosuresSucceeded).toBe(1);

    const blockedResult = build({
      verdicts: [{ case_id: 'tc-z', status: 'blocked' }],
      cases: [rejectionCase],
      writeClosure: closureWith([{ ...failedObservation, result: 'blocked' }]),
    });
    expect(blockedResult.writeClosuresSucceeded).toBe(0);

    const skippedResult = build({
      verdicts: [{ case_id: 'tc-z', status: 'blocked' }],
      cases: [rejectionCase],
      writeClosure: closureWith([
        { ...failedObservation, readback: { skipped: true, reason: 'handle_not_registered' } },
      ]),
    });
    expect(skippedResult.writeClosuresSucceeded).toBe(0);

    const noObservation = build({
      verdicts: [{ case_id: 'tc-z', status: 'fail' }],
      cases: [rejectionCase],
      writeClosure: closureWith([{ step_id: 'q1', result: 'failed' }]),
    });
    expect(noObservation.writeClosuresSucceeded).toBe(0);

    const placeholderObservation = build({
      verdicts: [{ case_id: 'tc-z', status: 'fail' }],
      cases: [rejectionCase],
      writeClosure: closureWith([
        {
          step_id: 'q1',
          result: 'failed',
          readback: { body_preview: '***' },
          assertions: [{ kind: 'readback', actual: '***', passed: false }],
        },
      ]),
    });
    expect(placeholderObservation.writeClosuresSucceeded).toBe(0);

    const writesNonZero = build({
      verdicts: [{ case_id: 'tc-z', status: 'fail' }],
      cases: [rejectionCase],
      writeClosure: closureWith([failedObservation], { writes: 1 }),
    });
    expect(writesNonZero.writeClosuresSucceeded).toBe(0);

    const zeroTotal = build({
      verdicts: [{ case_id: 'tc-z', status: 'fail' }],
      cases: [rejectionCase],
      writeClosure: closureWith([failedObservation], { post_cleanup_total: 0 }),
    });
    expect(zeroTotal.writeClosuresSucceeded).toBe(0);
  });

  it('零账本条目：全 skip 回读不成功；意外 2xx 与 seeded 预期拒绝失败仍按写闭环计成功', () => {
    const observation = {
      readback: { status: 200, body_preview: '{"articlesCount":0}' },
      assertions: [
        { kind: 'readback', expected: 'articlesCount=0', actual: 'articlesCount=0', passed: true },
      ],
    };
    const closureBase = (overrides: Record<string, unknown> = {}) => ({
      schema: 'aitest/write-closure@1',
      task_id: 'task-1',
      generated_at: 't',
      cases: [
        {
          case_id: 'tc-z',
          run_id: 'run-1',
          status: 'passed',
          completed: true,
          ledger_totals: { writes: 0, cleaned: 0, restored: 0, applied: 0, aborted: 0, residue: 0 },
          entries: [],
          post_cleanup_readback: [{ step_id: 'q1', result: 'passed', ...observation }],
        },
      ],
      cleanup: { attempted: 0, ok: 0, residue: 0, pending: 0 },
      readback: { entries_total: 0, entries_passed: 0, post_cleanup_total: 1, post_cleanup_passed: 1 },
      residue: [],
      ...overrides,
    });
    const rejectionCase = {
      id: 'tc-z',
      write: true,
      steps: [
        {
          id: 's1',
          action: 'seed_data',
          capability: 'items.create',
          expect_rejection: { status: [400, 422], body_contains: 'title' },
        },
      ],
    };
    const allSkippedReadback = build({
      verdicts: [{ case_id: 'tc-z', status: 'blocked' }],
      cases: [rejectionCase],
      writeClosure: closureBase({
        cases: [
          {
            case_id: 'tc-z',
            run_id: 'run-1',
            status: 'blocked',
            completed: true,
            ledger_totals: { writes: 0, cleaned: 0, restored: 0, applied: 0, aborted: 0, residue: 0 },
            entries: [],
            post_cleanup_readback: [
              { step_id: 'q1', result: 'passed', readback: { skipped: true } },
            ],
          },
        ],
      }),
    });
    expect(allSkippedReadback.writeClosuresSucceeded).toBe(0);

    const seededNoHintFail = build({
      verdicts: [{ case_id: 'tc-z', status: 'fail', attribution_category: 'product_defect' }],
      cases: [rejectionCase],
      writeClosure: closureBase({}),
    });
    expect(seededNoHintFail.writeClosuresSucceeded).toBe(1);

    const unexpected2xxLedger = build({
      verdicts: [{ case_id: 'tc-invalid', status: 'fail', attribution_category: 'product_defect' }],
      cases: [
        {
          id: 'tc-invalid',
          write: true,
          steps: [
            {
              id: 's1',
              action: 'seed_data',
              capability: 'items.create',
              handle: 'article-invalid',
              expect_rejection: { status: [400, 422], body_contains: 'title' },
            },
          ],
        },
      ],
      ledger: {
        entries: [
          {
            ledger_id: 'a',
            case_id: 'tc-invalid',
            operation: 'articles.create',
            status: 'cleaned',
            readback: { passed: false },
            cleanup: {
              attempted: true,
              ok: true,
              kind: 'cleanup',
              readback: { passed: true },
            },
            residue: false,
            at: 't',
          },
        ],
      },
      writeClosure: {
        schema: 'aitest/write-closure@1',
        task_id: 'task-1',
        generated_at: 't',
        cases: [
          {
            case_id: 'tc-invalid',
            run_id: 'run-1',
            status: 'failed',
            completed: true,
            ledger_totals: { writes: 1, cleaned: 1, restored: 0, applied: 0, aborted: 0, residue: 0 },
            entries: [],
            post_cleanup_readback: [{ step_id: 'q1', result: 'passed', ...observation }],
          },
        ],
        cleanup: { attempted: 1, ok: 1, residue: 0, pending: 0 },
        readback: { entries_total: 1, entries_passed: 1, post_cleanup_total: 1, post_cleanup_passed: 1 },
        residue: [],
      },
    });
    expect(unexpected2xxLedger.writeClosuresSucceeded).toBe(1);
  });

  it('有账本条目时以完成的运行计成功，未完成运行不计入', () => {
    const ledger = {
      entries: [
        {
          ledger_id: 'a',
          case_id: 'tc-w',
          operation: 'create',
          status: 'cleaned',
          readback: { passed: true },
          cleanup: { attempted: true, ok: true, kind: 'cleanup' },
          residue: false,
          at: 't',
        },
      ],
    };
    const incomplete = build({
      verdicts: [{ case_id: 'tc-w', status: 'blocked' }],
      cases: [{ id: 'tc-w', write: true }],
      ledger,
      writeClosure: {
        schema: 'aitest/write-closure@1',
        task_id: 'task-1',
        generated_at: 't',
        cases: [
          {
            case_id: 'tc-w',
            run_id: 'run-1',
            status: 'blocked',
            completed: false,
            ledger_totals: { writes: 1, cleaned: 1, restored: 0, applied: 0, aborted: 0, residue: 0 },
            entries: [],
            post_cleanup_readback: [],
          },
        ],
        cleanup: { attempted: 1, ok: 1, residue: 0, pending: 0 },
        readback: { entries_total: 0, entries_passed: 0, post_cleanup_total: 0, post_cleanup_passed: 0 },
        residue: [],
      },
    });
    expect(incomplete.writeClosuresSucceeded).toBe(0);

    const completed = build({
      verdicts: [{ case_id: 'tc-w', status: 'pass' }],
      cases: [{ id: 'tc-w', write: true }],
      ledger,
      writeClosure: {
        schema: 'aitest/write-closure@1',
        task_id: 'task-1',
        generated_at: 't',
        cases: [
          {
            case_id: 'tc-w',
            run_id: 'run-2',
            status: 'passed',
            completed: true,
            ledger_totals: { writes: 1, cleaned: 1, restored: 0, applied: 0, aborted: 0, residue: 0 },
            entries: [],
            post_cleanup_readback: [{ step_id: 'q1', result: 'passed' }],
          },
        ],
        cleanup: { attempted: 1, ok: 1, residue: 0, pending: 0 },
        readback: { entries_total: 0, entries_passed: 0, post_cleanup_total: 1, post_cleanup_passed: 1 },
        residue: [],
      },
    });
    expect(completed.writeClosuresSucceeded).toBe(1);
  });
});
