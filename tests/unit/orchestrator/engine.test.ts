import fs from 'node:fs';
import path from 'node:path';

import YAML from 'yaml';
import { afterEach, describe, expect, it } from 'vitest';

import { V1Error } from '../../../src/contracts/errors.js';
import {
  taskConfirmationPath,
  verifyPlanApproval,
} from '../../../src/orchestrator/approvals.js';
import { validateWithSchema } from '../../../src/contracts/loader.js';
import { loadProject, saveProject } from '../../../src/core/project.js';
import type { TestPlan } from '../../../src/contracts/types.js';
import {
  parseFailOn,
  readTaskList,
  readTaskStatus,
  readTaskWithPaths,
  runTaskCancel,
  runTaskConfirm,
  runTaskResume,
  runTaskStart,
  type OrchestratorDeps,
} from '../../../src/orchestrator/index.js';
import { createTestProject, cleanup, tempDir, FakeCaseDriver } from '../../helpers.js';
import {
  NOW,
  bundle,
  caseDef,
  failingDriver,
  passingDriver,
  quickAdapter,
  stageHandlers,
  writeBundleFile,
  writeCaseDef,
  writePlan,
  ITEMS_VERIFY_CAPABILITY,
} from './helpers.js';

const roots: string[] = [];
afterEach(() => {
  while (roots.length > 0) {
    cleanup(roots.pop() as string);
  }
});

function project(options: { writeApproved?: boolean; capabilities?: boolean } = {}) {
  const created = createTestProject({ baseUrl: 'http://127.0.0.1:4173' });
  roots.push(path.dirname(path.dirname(created.dir)));
  if (options.writeApproved) {
    created.data.write_policy = {
      status: 'approved',
      allowed_ops: ['data.seed'],
      allowed_environments: ['local'],
      allowed_scopes: ['data'],
      approval_ref: 'ref-1',
      rollback: 'auto',
      forbidden_ops: [],
      max_writes_per_run: 10,
      allow_irreversible: false,
    };
    saveProject(created);
  }
  if (options.writeApproved || options.capabilities) {
    const capDir = path.join(created.dir, 'capabilities');
    fs.mkdirSync(capDir, { recursive: true });
    fs.writeFileSync(
      path.join(capDir, 'items-create.yaml'),
      `id: items.create
title: 创建记录
effect: write
operation: data.seed
scope: data
inputs:
  name:
    type: string
    required: true
request:
  method: POST
  path: /api/items
  body:
    name: "\${input.name}"
readback:
  path: /api/items/\${result.id}
  json_path: name
  equals: "\${input.name}"
reversible: cleanup
cleanup:
  method: DELETE
  path: /api/items/\${result.id}
`,
      'utf8',
    );
    fs.writeFileSync(path.join(capDir, 'items-verify.yaml'), ITEMS_VERIFY_CAPABILITY, 'utf8');
  }
  return loadProject(created.dir);
}

function depsWith(handlers: ReturnType<typeof stageHandlers>, extra: Partial<OrchestratorDeps> = {}): OrchestratorDeps {
  return {
    stages: handlers,
    driver: passingDriver(),
    adapter: quickAdapter(),
    now: () => NOW,
    ...extra,
  };
}

function expectV1(error: unknown): V1Error {
  expect(error).toBeInstanceOf(V1Error);
  return error as V1Error;
}

describe('orchestrator/engine start', () => {
  it('--dry-run 只做输入归一与 G1 门禁并停在 INTAKEN', async () => {
    const proj = project();
    const bundleFile = writeBundleFile(proj.dir, bundle());
    const outcome = await runTaskStart(
      { project: proj, bundlePath: bundleFile, dryRun: true },
      depsWith(stageHandlers()),
    );
    expect(outcome.state).toBe('INTAKEN');
    expect(outcome.next_action).toBe('none');
    expect(outcome.gaps.length).toBeGreaterThan(0);
    expect(outcome.blockers).toEqual([]);

    const { doc, paths } = readTaskWithPaths(proj.dir, outcome.task_id);
    expect(doc.state).toBe('INTAKEN');
    expect(doc.gates.find((gate) => gate.gate_id === 'G1')?.status).toBe('passed');
    expect(fs.existsSync(paths.inputBundle)).toBe(true);
    expect(validateWithSchema('task-state', doc).errors).toEqual([]);
    expect(outcome.task_dir).toBe(`tasks/${outcome.task_id}`);

    // 自定义任务目录
    const customDir = path.join(proj.dir, 'custom-task-dir');
    const custom = await runTaskStart(
      {
        project: proj,
        bundlePath: writeBundleFile(proj.dir, bundle({}, { task_id: 'task-custom' }), 'custom.yaml'),
        dryRun: true,
        outDir: customDir,
      },
      depsWith(stageHandlers()),
    );
    expect(custom.task_id).toBe('task-custom');
    expect(fs.existsSync(path.join(customDir, 'task.json'))).toBe(true);
    expect(readTaskStatus(proj.dir, 'task-custom').data.state).toBe('INTAKEN');
    expect(readTaskList(proj.dir).items.some((item) => item.task_id === 'task-custom')).toBe(true);
  });

  it('G1 缺目标/缺目标入口/凭据无法解析时记录 BLOCKED 并抛出契约错误', async () => {
    const proj = project();
    const missingGoal = writeBundleFile(proj.dir, bundle({}, { task_id: 'task-no-goal' }), 'no-goal.yaml');
    const noGoalBundle = YAML.parse(fs.readFileSync(missingGoal, 'utf8')) as Record<string, unknown>;
    // 构造通过 schema 校验但 goal 为空白的输入：schema minLength 1 会拦截，改为在归一阶段触发
    (noGoalBundle.task as Record<string, unknown>).goal = 'x';
    fs.writeFileSync(missingGoal, YAML.stringify(noGoalBundle), 'utf8');
    const ok = await runTaskStart(
      { project: proj, bundlePath: missingGoal, dryRun: true },
      depsWith(stageHandlers()),
    );
    expect(ok.state).toBe('INTAKEN');

    const badTarget = bundle({}, { task_id: 'task-bad-target' });
    (badTarget.target as { environments: Array<{ base_url: string }> }).environments[0]!.base_url = 'not-a-url';
    const badTargetFile = writeBundleFile(proj.dir, badTarget, 'bad-target.yaml');
    const targetError = expectV1(
      await runTaskStart({ project: proj, bundlePath: badTargetFile }, depsWith(stageHandlers())).catch((e) => e),
    );
    expect(targetError.code).toBe('INPUT_INVALID');
    expect(targetError.reasonCode).toBe('validation_failed');

    const blankGoal = bundle({}, { task_id: 'task-blank-goal', goal: '   ' });
    const blankGoalFile = writeBundleFile(proj.dir, blankGoal, 'blank-goal.yaml');
    const goalError = expectV1(
      await runTaskStart({ project: proj, bundlePath: blankGoalFile }, depsWith(stageHandlers())).catch((e) => e),
    );
    expect(goalError.code).toBe('CONFIG_MISSING_INPUT');
    expect(goalError.reasonCode).toBe('input_missing_goal');
    const blockedDoc = readTaskStatus(proj.dir, 'task-blank-goal').doc;
    expect(blockedDoc.state).toBe('BLOCKED');
    expect(blockedDoc.gates.find((gate) => gate.gate_id === 'G1')?.status).toBe('failed');
    expect(blockedDoc.blockers.length).toBeGreaterThan(0);

    const credentialBundle = bundle(
      {},
      { task_id: 'task-credentials' },
    );
    (credentialBundle.target as { environments: Array<Record<string, unknown>> }).environments[0]!.auth = {
      enabled: true,
      credential_refs: { username: 'env:MISSING_USER', password: 'env:MISSING_PASSWORD' },
    };
    const credentialFile = writeBundleFile(proj.dir, credentialBundle, 'credentials.yaml');
    const credentialError = expectV1(
      await runTaskStart({ project: proj, bundlePath: credentialFile }, depsWith(stageHandlers())).catch((e) => e),
    );
    expect(credentialError.code).toBe('CONFIG_MISSING_INPUT');
    expect(credentialError.reasonCode).toBe('credentials_missing');
  });

  it('输入文件缺失/解析失败/Schema 非法与 adapter 配置缺失被拦截', async () => {
    const proj = project();
    const missing = expectV1(
      await runTaskStart(
        { project: proj, bundlePath: path.join(proj.dir, 'missing.yaml') },
        depsWith(stageHandlers()),
      ).catch((error) => error),
    );
    expect(missing.code).toBe('INPUT_INVALID');
    expect(missing.reasonCode).toBe('material_unreadable');

    const badYaml = path.join(proj.dir, 'bad.yaml');
    fs.writeFileSync(badYaml, 'schema: [', 'utf8');
    const parse = expectV1(
      await runTaskStart({ project: proj, bundlePath: badYaml }, depsWith(stageHandlers())).catch((e) => e),
    );
    expect(parse.code).toBe('INPUT_INVALID');
    expect(parse.reasonCode).toBe('validation_failed');

    const badSchema = path.join(proj.dir, 'bad-schema.json');
    fs.writeFileSync(badSchema, JSON.stringify({ schema: 'aitest/input-bundle@1' }), 'utf8');
    const schema = expectV1(
      await runTaskStart({ project: proj, bundlePath: badSchema }, depsWith(stageHandlers())).catch((e) => e),
    );
    expect(schema.code).toBe('INPUT_INVALID');
    expect(schema.reasonCode).toBe('validation_failed');

    const configFile = path.join(proj.dir, 'bad-config.yaml');
    fs.writeFileSync(configFile, 'schema: [', 'utf8');
    const configParse = expectV1(
      await runTaskStart(
        { project: proj, bundlePath: writeBundleFile(proj.dir, bundle({}, { task_id: 'task-config-parse' })), configPath: configFile },
        depsWith(stageHandlers()),
      ).catch((e) => e),
    );
    expect(configParse.code).toBe('CONFIG');
    expect(configParse.reasonCode).toBe('validation_failed');

    const missingConfig = expectV1(
      await runTaskStart(
        { project: proj, bundlePath: writeBundleFile(proj.dir, bundle({}, { task_id: 'task-config-missing' })), configPath: path.join(proj.dir, 'nope.yaml') },
        depsWith(stageHandlers()),
      ).catch((e) => e),
    );
    expect(missingConfig.code).toBe('CONFIG');

    // multica-agent 缺 agent_id 触发 brain_config_missing
    const agentConfig = path.join(proj.dir, 'agent.yaml');
    fs.writeFileSync(agentConfig, 'schema: aitest/config@1\nbrain:\n  backend: multica-agent\n  agent_id: null\n', 'utf8');
    const brainMissing = expectV1(
      await runTaskStart(
        { project: proj, bundlePath: writeBundleFile(proj.dir, bundle({}, { task_id: 'task-brain-missing' })), configPath: agentConfig },
        depsWith(stageHandlers()),
      ).catch((e) => e),
    );
    expect(brainMissing.code).toBe('CONFIG_MISSING_INPUT');
    expect(brainMissing.reasonCode).toBe('brain_config_missing');
  });

  it('非法 --autonomy 覆盖与任务重复被拒绝', async () => {
    const proj = project();
    const bundleFile = writeBundleFile(proj.dir, bundle({}, { task_id: 'task-dup' }));
    const first = await runTaskStart(
      { project: proj, bundlePath: bundleFile, dryRun: true },
      depsWith(stageHandlers()),
    );
    expect(first.state).toBe('INTAKEN');
    const duplicate = expectV1(
      await runTaskStart({ project: proj, bundlePath: bundleFile }, depsWith(stageHandlers())).catch((e) => e),
    );
    expect(duplicate.code).toBe('CONFIG');
    expect(duplicate.reasonCode).toBe('validation_failed');

    const higher = expectV1(
      await runTaskStart(
        {
          project: proj,
          bundlePath: writeBundleFile(proj.dir, bundle({}, { task_id: 'task-autonomy', autonomy_level: 'L1' }), 'auto.yaml'),
          autonomy: 'L3',
        },
        depsWith(stageHandlers()),
      ).catch((e) => e),
    );
    expect(higher.code).toBe('USAGE');
    expect(higher.reasonCode).toBe('invalid_argument');
  });

  it('parseFailOn 解析与校验', () => {
    expect(parseFailOn(undefined)).toEqual([]);
    expect(parseFailOn('fail')).toEqual(['fail']);
    expect(parseFailOn('fail,blocked, unverified')).toEqual(['fail', 'blocked', 'unverified']);
    expect(() => parseFailOn('nope')).toThrow(V1Error);
    expect(() => parseFailOn(' , ')).toThrow(V1Error);
  });
});

describe('orchestrator/engine full pipeline', () => {
  it('L1：计划确认 → 用例确认 → 执行/判定/交付，用例 fail 仍 COMPLETED', async () => {
    const proj = project();
    const bundleFile = writeBundleFile(proj.dir, bundle({}, { task_id: 'task-l1' }));
    const handlers = stageHandlers();
    const deps = depsWith(handlers);

    const start = await runTaskStart({ project: proj, bundlePath: bundleFile }, deps);
    expect(start.state).toBe('AWAITING_CONFIRMATION');
    expect(start.pending_approvals).toEqual(['plan']);
    expect(start.next_action).toBe('confirm');
    const status = readTaskStatus(proj.dir, 'task-l1');
    expect(status.data.gates.find((gate) => gate.gate_id === 'G3')?.status).toBe('passed');
    expect(readTaskStatus(proj.dir, 'task-l1').doc.stages.understand?.status).toBe('done');
    expect(fs.existsSync(readTaskWithPaths(proj.dir, 'task-l1').paths.testPlan)).toBe(true);

    const planConfirm = await runTaskConfirm(
      { project: proj, taskId: 'task-l1', scope: 'plan', by: 'reviewer', note: '计划通过' },
      deps,
    );
    expect(planConfirm.approval_type).toBe('plan');
    expect(planConfirm.confirmation_refs).toHaveLength(1);
    expect(planConfirm.state).toBe('AWAITING_CONFIRMATION');
    expect(planConfirm.next_action).toBe('continue');
    const planAgain = await runTaskConfirm(
      { project: proj, taskId: 'task-l1', scope: 'plan', by: 'reviewer' },
      deps,
    );
    expect(planAgain.confirmation_refs).toEqual(planConfirm.confirmation_refs);

    const afterPlan = await runTaskResume({ project: proj, taskId: 'task-l1' }, deps);
    expect(afterPlan.state).toBe('AWAITING_CONFIRMATION');
    expect(afterPlan.pending_approvals).toEqual(['tc-1']);

    const casesConfirm = await runTaskConfirm(
      { project: proj, taskId: 'task-l1', scope: 'cases', caseIds: ['tc-1'], by: 'reviewer' },
      deps,
    );
    expect(casesConfirm.approval_type).toBe('cases');
    expect(casesConfirm.state).toBe('READY_TO_EXECUTE');
    expect(casesConfirm.next_action).toBe('continue');

    const done = await runTaskResume({ project: proj, taskId: 'task-l1' }, deps);
    expect(done.state).toBe('COMPLETED');
    expect(done.next_action).toBe('none');
    expect(done.artifacts.delivery_report).toContain('delivery-report.json');
    expect(done.artifacts.metrics).toContain('metrics.json');
    expect(done.artifacts.evidence_pack).toContain('04-evidence-pack');

    const finalDoc = readTaskStatus(proj.dir, 'task-l1').doc;
    expect(finalDoc.state).toBe('COMPLETED');
    expect(finalDoc.gates.find((gate) => gate.gate_id === 'G5')?.status).toBe('passed');
    expect(finalDoc.gates.find((gate) => gate.gate_id === 'G6')?.status).toBe('passed');
    expect(finalDoc.checkpoint?.last_safe_state).toBe('COMPLETED');
    const verdictFile = path.join(readTaskWithPaths(proj.dir, 'task-l1').paths.verdicts, 'tc-1.json');
    const verdict = JSON.parse(fs.readFileSync(verdictFile, 'utf8')) as { status: string; triage_source: string };
    expect(verdict.status).toBe('pass');
    expect(verdict.triage_source).toBe('none');

    // 终态重复 resume / cancel 行为
    const resumeDone = await runTaskResume({ project: proj, taskId: 'task-l1' }, deps);
    expect(resumeDone.state).toBe('COMPLETED');
    const cancelCompleted = expectV1(
      await runTaskCancel({ project: proj, taskId: 'task-l1' }, deps).catch((e) => e),
    );
    expect(cancelCompleted.code).toBe('USAGE');
  });

  it('L2 低风险只读自动确认并一次完成；--fail-on 命中时抛 BLOCKED/gate_failed 且任务保持 COMPLETED', async () => {
    const proj = project();
    const bundleFile = writeBundleFile(
      proj.dir,
      bundle({}, { task_id: 'task-l2', autonomy_level: 'L2' }),
      'l2.yaml',
    );
    const deps = depsWith(stageHandlers());
    const outcome = await runTaskStart({ project: proj, bundlePath: bundleFile }, deps);
    expect(outcome.state).toBe('COMPLETED');
    const doc = readTaskStatus(proj.dir, 'task-l2').doc;
    expect(doc.approvals.some((item) => item.approval_type === 'plan' && item.approved_by === 'autonomy:L2')).toBe(true);
    expect(doc.approvals.some((item) => item.approval_type === 'cases' && item.approved_by === 'autonomy:L2')).toBe(true);
    const confirmation = JSON.parse(
      fs.readFileSync(taskConfirmationPath(proj.dir, 'task-l2', 'tc-1'), 'utf8'),
    ) as { auto?: boolean };
    expect(confirmation.auto).toBe(true);

    const passing = writeBundleFile(
      proj.dir,
      bundle({}, { task_id: 'task-fail-on-pass', autonomy_level: 'L2' }),
      'fail-on-pass.yaml',
    );
    const passed = await runTaskStart(
      { project: proj, bundlePath: passing, failOn: ['fail'] },
      depsWith(stageHandlers()),
    );
    expect(passed.state).toBe('COMPLETED');

    const failingFile = writeBundleFile(
      proj.dir,
      bundle({}, { task_id: 'task-fail-on', autonomy_level: 'L2' }),
      'fail-on.yaml',
    );
    const failingDeps = depsWith(stageHandlers(), { driver: failingDriver() });
    const failOnError = expectV1(
      await runTaskStart(
        { project: proj, bundlePath: failingFile, failOn: ['fail', 'blocked'] },
        failingDeps,
      ).catch((e) => e),
    );
    expect(failOnError.code).toBe('BLOCKED');
    expect(failOnError.reasonCode).toBe('gate_failed');
    expect((failOnError.details as Record<string, unknown>).matched_cases).toEqual([
      expect.objectContaining({ case_id: 'tc-1', status: 'fail' }),
    ]);
    const afterFailOn = readTaskStatus(proj.dir, 'task-fail-on');
    expect(afterFailOn.doc.state).toBe('COMPLETED');
    expect(afterFailOn.exit_code).toBe(0);
    const failVerdict = JSON.parse(
      fs.readFileSync(path.join(readTaskWithPaths(proj.dir, 'task-fail-on').paths.verdicts, 'tc-1.json'), 'utf8'),
    ) as { status: string; reason_code: string; attribution: unknown };
    expect(failVerdict.status).toBe('fail');
    expect(failVerdict.reason_code).toBe('assertion_failed');

    // 未命中 fail-on 的 blocked 不报错
    const notMatched = await runTaskStart(
      { project: proj, bundlePath: writeBundleFile(proj.dir, bundle({}, { task_id: 'task-fail-on-miss', autonomy_level: 'L2' }), 'miss.yaml'), failOn: ['unverified'] },
      failingDeps,
    );
    expect(notMatched.state).toBe('COMPLETED');
  });

  it('L3 写用例仍需人工确认与写审批；无写策略授权时 confirm 返回 BLOCKED/no_write_auth', async () => {
    const proj = project({ writeApproved: true });
    const bundleFile = writeBundleFile(
      proj.dir,
      bundle({}, { task_id: 'task-l3-write', autonomy_level: 'L3', execution_mode: 'readonly_then_write' }),
      'l3.yaml',
    );
    const handlers = stageHandlers({ plan: writePlan(), cases: [writeCaseDef()] });
    const deps = depsWith(handlers);
    const start = await runTaskStart({ project: proj, bundlePath: bundleFile }, deps);
    expect(start.state).toBe('AWAITING_CONFIRMATION');
    expect(start.pending_approvals).toEqual(['tc-write', 'write']);

    const casesConfirm = await runTaskConfirm(
      { project: proj, taskId: 'task-l3-write', scope: 'cases', caseIds: ['tc-write'], by: 'reviewer' },
      deps,
    );
    expect(casesConfirm.state).toBe('AWAITING_CONFIRMATION');
    expect(casesConfirm.next_action).toBe('confirm');

    const writeConfirm = await runTaskConfirm(
      {
        project: proj,
        taskId: 'task-l3-write',
        scope: 'write',
        all: true,
        approvalRef: 'ref-1',
        by: 'operator',
      },
      deps,
    );
    expect(writeConfirm.approval_type).toBe('write');
    expect(writeConfirm.state).toBe('READY_TO_EXECUTE');
    expect(writeConfirm.next_action).toBe('continue');

    const done = await runTaskResume({ project: proj, taskId: 'task-l3-write' }, deps);
    expect(done.state).toBe('COMPLETED');
    const verdict = JSON.parse(
      fs.readFileSync(
        path.join(readTaskWithPaths(proj.dir, 'task-l3-write').paths.verdicts, 'tc-write.json'),
        'utf8',
      ),
    ) as { status: string; reason_code: string };
    expect(verdict.status).toBe('blocked');

    // 写策略未授权：confirm --scope write 返回 BLOCKED/no_write_auth
    const deniedProj = project({ capabilities: true });
    const deniedBundle = writeBundleFile(
      deniedProj.dir,
      bundle({}, { task_id: 'task-l3-denied', autonomy_level: 'L3', execution_mode: 'readonly_then_write' }),
      'denied.yaml',
    );
    const deniedDeps = depsWith(handlers);
    await runTaskStart({ project: deniedProj, bundlePath: deniedBundle }, deniedDeps);
    const denied = expectV1(
      await runTaskConfirm(
        { project: deniedProj, taskId: 'task-l3-denied', scope: 'write', all: true, approvalRef: 'ref-1', by: 'operator' },
        deniedDeps,
      ).catch((e) => e),
    );
    expect(denied.code).toBe('BLOCKED');
    expect(denied.reasonCode).toBe('no_write_auth');
  });

  it('产物或写策略变化后旧审批失效（confirmation_hash_mismatch）', async () => {
    const proj = project({ writeApproved: true });
    const bundleFile = writeBundleFile(proj.dir, bundle({}, { task_id: 'task-hash' }), 'hash.yaml');
    const handlers = stageHandlers();
    const deps = depsWith(handlers);
    await runTaskStart({ project: proj, bundlePath: bundleFile }, deps);
    const firstConfirm = await runTaskConfirm(
      { project: proj, taskId: 'task-hash', scope: 'plan', by: 'reviewer' },
      deps,
    );
    const planConfirmRef = firstConfirm.confirmation_refs[0];
    const { paths } = readTaskWithPaths(proj.dir, 'task-hash');
    const originalPlan = fs.readFileSync(paths.testPlan, 'utf8');
    const changed = YAML.parse(originalPlan) as Record<string, unknown>;
    changed.objective = '计划被修改';
    fs.writeFileSync(paths.testPlan, YAML.stringify(changed), 'utf8');
    // 旧审批与新计划哈希不一致（失效）
    const docBefore = readTaskStatus(proj.dir, 'task-hash').doc;
    const changedPlan = YAML.parse(fs.readFileSync(paths.testPlan, 'utf8')) as TestPlan;
    let mismatchError: unknown;
    try {
      verifyPlanApproval({
        projectDir: proj.dir,
        taskId: 'task-hash',
        plan: changedPlan,
        approvals: docBefore.approvals,
      });
    } catch (error) {
      mismatchError = error;
    }
    const mismatchV1 = expectV1(mismatchError);
    expect(mismatchV1.code).toBe('CONFIG');
    expect(mismatchV1.reasonCode).toBe('confirmation_hash_mismatch');
    // 重新确认可为新产物生成新的哈希绑定审批
    const reconfirmed = await runTaskConfirm(
      { project: proj, taskId: 'task-hash', scope: 'plan', by: 'reviewer' },
      deps,
    );
    expect(reconfirmed.approval_type).toBe('plan');
    expect(reconfirmed.confirmation_refs[0]).not.toBe(planConfirmRef);
    fs.writeFileSync(paths.testPlan, originalPlan, 'utf8');

    // 用例确认后在 READY_TO_EXECUTE 阶段修改用例 → 恢复时哈希不匹配
    const l2File = writeBundleFile(
      proj.dir,
      bundle({}, { task_id: 'task-case-hash', autonomy_level: 'L2' }),
      'case-hash.yaml',
    );
    await runTaskStart({ project: proj, bundlePath: l2File }, deps);
    const l2Paths = readTaskWithPaths(proj.dir, 'task-case-hash');
    const doc = readTaskStatus(proj.dir, 'task-case-hash').doc;
    doc.state = 'READY_TO_EXECUTE';
    fs.writeFileSync(path.join(l2Paths.paths.dir, 'task.json'), JSON.stringify(doc, null, 2), 'utf8');
    const confirmationFile = taskConfirmationPath(proj.dir, 'task-case-hash', 'tc-1');
    const confirmationRaw = fs.readFileSync(confirmationFile, 'utf8');
    const confirmation = JSON.parse(confirmationRaw) as Record<string, unknown>;
    fs.writeFileSync(
      confirmationFile,
      JSON.stringify({ ...confirmation, case_hash: 'b'.repeat(64) }),
      'utf8',
    );
    const readyMismatch = expectV1(
      await runTaskResume({ project: proj, taskId: 'task-case-hash' }, deps).catch((e) => e),
    );
    expect(readyMismatch.code).toBe('CONFIG');
    expect(readyMismatch.reasonCode).toBe('confirmation_hash_mismatch');
    fs.writeFileSync(confirmationFile, confirmationRaw, 'utf8');
  });
});

describe('orchestrator/engine additional branches', () => {
  it('自定义任务目录位于项目外时返回绝对 task_dir；阻塞性缺口在归一阶段被拦截', async () => {
    const proj = project();
    const external = tempDir('aitest-external-task-');
    roots.push(external);
    const file = writeBundleFile(
      proj.dir,
      bundle({}, { task_id: 'task-external' }),
      'external.yaml',
    );
    const outcome = await runTaskStart(
      { project: proj, bundlePath: file, dryRun: true, outDir: external },
      depsWith(stageHandlers()),
    );
    expect(outcome.task_dir).toBe(path.resolve(external));

    const gapBundle = bundle({}, { task_id: 'task-blocking-gap' });
    gapBundle.gaps = [
      {
        gap_id: 'gap-block',
        code: 'missing_required_data',
        severity: 'blocking',
        area: 'data',
        message: '缺少必需数据',
        impact: '无法执行',
      },
    ];
    const gapFile = writeBundleFile(proj.dir, gapBundle, 'gap.yaml');
    const gapError = expectV1(
      await runTaskStart({ project: proj, bundlePath: gapFile }, depsWith(stageHandlers())).catch((e) => e),
    );
    expect(gapError.code).toBe('CONFIG_MISSING_INPUT');
    const gapDoc = readTaskStatus(proj.dir, 'task-blocking-gap').doc;
    expect(gapDoc.state).toBe('BLOCKED');
    expect(gapDoc.stages.intake?.status).toBe('blocked');

    const degraded = bundle({}, { task_id: 'task-degraded', autonomy_level: 'L2' });
    degraded.gaps = [
      {
        gap_id: 'gap-degrading',
        code: 'missing_ui_design',
        severity: 'degrading',
        area: 'design',
        message: '无设计稿',
        impact: '视觉置信度降低',
      },
    ];
    const degradedFile = writeBundleFile(proj.dir, degraded, 'degraded.yaml');
    const degradedOutcome = await runTaskStart(
      { project: proj, bundlePath: degradedFile },
      depsWith(stageHandlers()),
    );
    expect(degradedOutcome.state).toBe('COMPLETED');
    expect(readTaskStatus(proj.dir, 'task-degraded').doc.input.degraded).toBe(true);
  });

  it('未注入 adapter 时使用配置默认适配器；createDriver/disposeDriver 钩子被调用', async () => {
    const proj = project();
    const file = writeBundleFile(
      proj.dir,
      bundle({}, { task_id: 'task-default-adapter', autonomy_level: 'L2' }),
      'default-adapter.yaml',
    );
    const outcome = await runTaskStart(
      { project: proj, bundlePath: file },
      { stages: stageHandlers(), driver: passingDriver(), now: () => NOW },
    );
    expect(outcome.state).toBe('COMPLETED');

    const created: FakeCaseDriver[] = [];
    const disposed: FakeCaseDriver[] = [];
    const hooked = await runTaskStart(
      { project: proj, bundlePath: writeBundleFile(proj.dir, bundle({}, { task_id: 'task-hooks', autonomy_level: 'L2' }), 'hooks.yaml') },
      {
        stages: stageHandlers(),
        adapter: quickAdapter(),
        now: () => NOW,
        createDriver: () => {
          const driver = new FakeCaseDriver({ queries: { '#ok': { visible: true, text: 'ok', count: 1 } } });
          created.push(driver);
          return driver;
        },
        disposeDriver: (driver) => {
          disposed.push(driver as FakeCaseDriver);
        },
      },
    );
    expect(hooked.state).toBe('COMPLETED');
    expect(created).toHaveLength(1);
    expect(disposed).toHaveLength(1);
  });

  it('执行预算耗尽时任务置 BLOCKED 并记录预算阻塞', async () => {
    const proj = project();
    fs.writeFileSync(
      path.join(proj.dir, 'aitest.yaml'),
      'schema: aitest/config@1\norchestrator:\n  budgets:\n    max_cases: 5\n',
      'utf8',
    );
    const cases = Array.from({ length: 6 }, (_, index) => caseDef(`tc-${index + 1}`));
    const file = writeBundleFile(
      proj.dir,
      bundle({}, { task_id: 'task-budget', autonomy_level: 'L2' }),
      'budget.yaml',
    );
    const error = expectV1(
      await runTaskStart(
        { project: proj, bundlePath: file },
        depsWith(stageHandlers({ cases })),
      ).catch((e) => e),
    );
    expect(error.code).toBe('BLOCKED');
    expect(error.reasonCode).toBe('case_budget_exceeded');
    const doc = readTaskStatus(proj.dir, 'task-budget').doc;
    expect(doc.state).toBe('BLOCKED');
    expect(doc.blockers.some((blocker) => blocker.reason_code === 'case_budget_exceeded')).toBe(true);
  });

  it('L1 在确认前恢复保持等待，确认计划后再次恢复仍等待用例确认', async () => {
    const proj = project();
    const file = writeBundleFile(proj.dir, bundle({}, { task_id: 'task-l1-await' }), 'l1-await.yaml');
    const deps = depsWith(stageHandlers());
    await runTaskStart({ project: proj, bundlePath: file }, deps);
    const stillPlan = await runTaskResume({ project: proj, taskId: 'task-l1-await' }, deps);
    expect(stillPlan.state).toBe('AWAITING_CONFIRMATION');
    expect(stillPlan.pending_approvals).toEqual(['plan']);

    await runTaskConfirm({ project: proj, taskId: 'task-l1-await', scope: 'plan', by: 'reviewer' }, deps);
    const awaitingCases = await runTaskResume({ project: proj, taskId: 'task-l1-await' }, deps);
    expect(awaitingCases.pending_approvals).toEqual(['tc-1']);
    const stillCases = await runTaskResume({ project: proj, taskId: 'task-l1-await' }, deps);
    expect(stillCases.state).toBe('AWAITING_CONFIRMATION');
    expect(stillCases.pending_approvals).toEqual(['tc-1']);
  });

  it('设计阶段写出非法用例 ID 时按配置错误拦截', async () => {
    const proj = project();
    const invalid = caseDef('bad id');
    const file = writeBundleFile(
      proj.dir,
      bundle({}, { task_id: 'task-bad-case-id', autonomy_level: 'L2' }),
      'bad-case-id.yaml',
    );
    const error = expectV1(
      await runTaskStart(
        { project: proj, bundlePath: file },
        depsWith(stageHandlers({ cases: [invalid] })),
      ).catch((e) => e),
    );
    expect(error.code).toBe('CONFIG');
    expect(error.reasonCode).toBe('validation_failed');
  });
});
