import fs from 'node:fs';
import path from 'node:path';

import YAML from 'yaml';
import { afterEach, describe, expect, it } from 'vitest';

import { V1Error } from '../../../src/contracts/errors.js';
import { listCases } from '../../../src/core/caseWorkflow.js';
import { loadProject, saveProject } from '../../../src/core/project.js';
import type { InputBundle, TestCaseV1, TestPlan } from '../../../src/contracts/types.js';
import type { LoadedProject } from '../../../src/types.js';
import {
  normalizeCapabilityHashes,
  caseApprovalRecord,
  createPlanApproval,
  createTaskCaseConfirmation,
  createWriteApproval,
  planApprovalRecord,
  planHashOf,
  upsertApprovalRecord,
  taskConfirmationPath,
  taskConfirmedCasePath,
  verifyCaseConfirmation,
  verifyPlanApproval,
  verifyWriteApproval,
  writeApprovalFileName,
  writeApprovalRecord,
  writeAutoCaseConfirmation,
  writePolicyHashOf,
} from '../../../src/orchestrator/approvals.js';

import { cleanup, createTestProject, tempDir } from '../../helpers.js';

const NOW = new Date('2026-12-25T05:00:00.000Z');
const dirs: string[] = [];
afterEach(() => {
  while (dirs.length > 0) {
    cleanup(dirs.pop() as string);
  }
});

function expectV1(fn: () => unknown, code: string, reasonCode?: string): V1Error {
  try {
    fn();
    throw new Error('expected V1Error');
  } catch (error) {
    expect(error).toBeInstanceOf(V1Error);
    const v1 = error as V1Error;
    expect(v1.code).toBe(code);
    if (reasonCode) {
      expect(v1.reasonCode).toBe(reasonCode);
    }
    return v1;
  }
}

function plan(overrides: Partial<TestPlan> = {}): TestPlan {
  return {
    schema: 'aitest/test-plan@1',
    plan_id: 'plan-1',
    task_id: 'task-1',
    system_model_id: 'model-1',
    model_hash: 'sha256:abc',
    version: 1,
    created_at: NOW.toISOString(),
    objective: 'demo',
    scope: { in_scope: ['x'], out_of_scope: [] },
    strategy: {
      risk_formula: 'likelihood * impact',
      scale: '1-5',
      high_risk_threshold: 12,
      autonomy_level: 'L1',
      phases: [{ phase: 'readonly', test_point_ids: ['tp-r'] }],
    },
    coverage_targets: [],
    test_points: [
      {
        test_point_id: 'tp-r',
        title: '只读点',
        description: '只读点',
        kind: 'functional',
        method: 'equivalence_class',
        priority: 'P0',
        risk_score: 5,
        acceptance_criterion_ids: ['AC-1'],
        oracle: { expected_summary: 'ok', evidence_types: ['dom'], source_refs: ['src-1'] },
        preconditions: [],
        needs_write: false,
        capability_requirements: [],
      },
    ],
    data_plan: { datasets: [], accounts: [] },
    capability_plan: { required: [] },
    budgets: { brain_calls: 2, tokens: 1000, cost_usd: 1, seconds: 60, pages: 5, writes: 0, cases: 5 },
    gates: {},
    unknowns: [],
    questions: [],
    sources: [],
    ...overrides,
  };
}

function testCase(id: string, overrides: Partial<TestCaseV1> = {}): TestCaseV1 {
  return {
    schema: 'aitest/case@1',
    id,
    title: `用例 ${id}`,
    read_only: true,
    plan_id: 'plan-1',
    test_point_ids: ['tp-r'],
    source: { kind: 'generated', generator: 'aitest-brain' },
    expected_items: [
      {
        id: 'ei-1',
        description: '可见',
        criterion: 'machine',
        source: { kind: 'requirement', ref: 'AC-1' },
        evidence_type: ['dom'],
        step_ids: ['s1'],
      },
    ],
    evidence_plan: { items: [] },
    steps: [{ id: 's1', action: 'expect_visible', selector: '#ok', covers: ['ei-1'] }],
    ...overrides,
  };
}

function writeCaseFile(projectDir: string, candidate: TestCaseV1): string {
  const file = path.join(projectDir, 'tasks', 'task-1', 'cases', 'draft', `${candidate.id}.yaml`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, YAML.stringify(candidate), 'utf8');
  return file;
}

function writeCapability(projectDir: string, id: string, options: { irreversible?: boolean } = {}): void {
  const dir = path.join(projectDir, 'capabilities');
  fs.mkdirSync(dir, { recursive: true });
  const content = `id: ${id}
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
${options.irreversible ? 'irreversible: true\n' : ''}cleanup:
  method: DELETE
  path: /api/items/\${result.id}
`;
  fs.writeFileSync(path.join(dir, `${id}.yaml`), content, 'utf8');
}

function writeProject(options: { approved?: boolean; allowIrreversible?: boolean } = {}) {
  const project = createTestProject();
  dirs.push(path.dirname(path.dirname(project.dir)));
  project.data.write_policy = {
    status: options.approved === false ? 'denied' : 'approved',
    allowed_ops: ['data.seed'],
    allowed_environments: ['local'],
    allowed_scopes: ['data'],
    approval_ref: 'ref-1',
    rollback: 'auto',
    forbidden_ops: [],
    max_writes_per_run: 10,
    allow_irreversible: options.allowIrreversible === true,
  };
  saveProject(project);
  writeCapability(project.dir, 'items.create');
  writeCapability(project.dir, 'items.destroy', { irreversible: true });
  return loadProject(project.dir);
}

function bundle(targetEnvironments: unknown[] = [{ id: 'local', base_url: 'http://127.0.0.1:4173', allowed_hosts: ['127.0.0.1'] }], approvalRef: string | null = 'ref-1'): InputBundle {
  return {
    schema: 'aitest/input-bundle@1',
    bundle_id: 'bundle-1a2b3c4d',
    created_at: NOW.toISOString(),
    project: { language: 'zh-CN' },
    task: {
      goal: '写闭环',
      scope: { in_scope: ['写'], out_of_scope: [] },
      acceptance_criteria: [{ id: 'AC-1', text: '可创建' }],
      autonomy_level: 'L1',
      delivery: { formats: ['json'], language: 'zh-CN', include_evidence: true },
      execution_mode: 'readonly_then_write',
    },
    target: { environments: targetEnvironments },
    materials: [],
    execution: {
      write_policy: {
        status: 'approved',
        ...(approvalRef !== null ? { approval_ref: approvalRef } : {}),
      },
      capabilities_available: ['items.create'],
    },
    gaps: [],
    assumptions: [],
    provenance: { built_by: 'aitest', tool_version: '1.0.0', source_hashes: [] },
  };
}

describe('orchestrator/approvals plan approval', () => {
  it('创建计划审批、幂等读取、哈希绑定与失效', () => {
    const dir = tempDir('aitest-approvals-');
    dirs.push(dir);
    const targetPlan = plan();
    expect(() =>
      createPlanApproval({ projectDir: dir, taskId: 'task-1', plan: targetPlan, approvedBy: '  ' }),
    ).toThrow(V1Error);
    const created = createPlanApproval({
      projectDir: dir,
      taskId: 'task-1',
      plan: targetPlan,
      approvedBy: 'reviewer',
      note: 'ok',
      now: NOW,
    });
    expect(created.already).toBe(false);
    expect(created.approval.plan_hash).toBe(planHashOf(targetPlan));
    expect(fs.existsSync(created.file)).toBe(true);
    const again = createPlanApproval({
      projectDir: dir,
      taskId: 'task-1',
      plan: targetPlan,
      approvedBy: 'reviewer',
    });
    expect(again.already).toBe(true);

    expect(() =>
      createPlanApproval({
        projectDir: dir,
        taskId: 'task-1',
        plan: {} as TestPlan,
        approvedBy: 'reviewer',
      }),
    ).toThrow(V1Error);

    const record = planApprovalRecord(created);
    expect(record.approval_type).toBe('plan');
    expect(verifyPlanApproval({ projectDir: dir, taskId: 'task-1', plan: targetPlan, approvals: [record] }).ok).toBe(true);
    expect(verifyPlanApproval({ projectDir: dir, taskId: 'task-1', plan: targetPlan, approvals: [] })).toEqual({
      ok: false,
      reason: 'missing',
    });

    const changedPlan = plan({ objective: 'changed' });
    expectV1(
      () =>
        verifyPlanApproval({
          projectDir: dir,
          taskId: 'task-1',
          plan: changedPlan,
          approvals: [record],
        }),
      'CONFIG',
      'confirmation_hash_mismatch',
    );

    // 审批文件缺失
    expectV1(
      () =>
        verifyPlanApproval({
          projectDir: dir,
          taskId: 'task-1',
          plan: targetPlan,
          approvals: [{ ...record, approval_ref: 'tasks/task-1/approvals/missing.json' }],
        }),
      'CONFIG',
      'schema_invalid',
    );

    // 审批文件 schema 非法
    const badFile = path.join(dir, 'tasks', 'task-1', 'approvals', 'bad.json');
    fs.writeFileSync(badFile, JSON.stringify({ schema: 'aitest/plan-approval@1' }), 'utf8');
    expectV1(
      () =>
        verifyPlanApproval({
          projectDir: dir,
          taskId: 'task-1',
          plan: targetPlan,
          approvals: [{ ...record, approval_ref: 'tasks/task-1/approvals/bad.json' }],
        }),
      'CONFIG',
      'schema_invalid',
    );

    // 文件内容与任务/计划不一致
    const mismatchFile = path.join(dir, 'tasks', 'task-1', 'approvals', 'mismatch.json');
    fs.writeFileSync(
      mismatchFile,
      JSON.stringify({ ...created.approval, plan_id: 'plan-other', plan_hash: planHashOf(targetPlan) }),
      'utf8',
    );
    expectV1(
      () =>
        verifyPlanApproval({
          projectDir: dir,
          taskId: 'task-1',
          plan: targetPlan,
          approvals: [{ ...record, approval_ref: 'tasks/task-1/approvals/mismatch.json' }],
        }),
      'CONFIG',
      'confirmation_hash_mismatch',
    );
  });
});

describe('orchestrator/approvals case confirmation', () => {
  it('任务级自动确认记录写入并在人工要求下不可用；哈希失效与缺失被拦截', () => {
    const project = createTestProject();
    dirs.push(path.dirname(path.dirname(project.dir)));
    const loaded = loadProject(project.dir);
    const candidate = testCase('tc-1');
    const caseFile = writeCaseFile(project.dir, candidate);
    const taskId = 'task-1';

    expect(
      verifyCaseConfirmation({ project: loaded, taskId, caseFile, caseId: 'tc-1', requireHuman: true }),
    ).toEqual({ ok: false, reason: 'missing' });

    const auto = writeAutoCaseConfirmation({ project: loaded, taskId, caseFile, level: 'L2', now: NOW });
    expect(auto.confirmation.auto).toBe(true);
    expect(auto.confirmation.confirmed_by).toBe('autonomy:L2');
    expect(fs.existsSync(auto.file)).toBe(true);
    expect(auto.file).toContain(path.join('cases', 'confirmed', 'task-1__tc-1.yaml'));
    const stored = JSON.parse(
      fs.readFileSync(taskConfirmationPath(loaded.dir, taskId, 'tc-1'), 'utf8'),
    ) as { auto?: boolean };
    expect(stored.auto).toBe(true);
    expect(fs.existsSync(path.join(loaded.dir, 'cases', 'confirmations', 'tc-1.json'))).toBe(false);
    expect(fs.existsSync(taskConfirmationPath(loaded.dir, taskId, 'tc-1'))).toBe(true);

    expect(
      verifyCaseConfirmation({ project: loaded, taskId, caseFile, caseId: 'tc-1', requireHuman: false }).ok,
    ).toBe(true);
    expect(
      verifyCaseConfirmation({ project: loaded, taskId, caseFile, caseId: 'tc-1', requireHuman: true }),
    ).toEqual({ ok: false, reason: 'missing' });

    const record = caseApprovalRecord(loaded.dir, taskId, undefined, auto.confirmation);
    expect(record.approval_type).toBe('cases');
    expect(record.artifact_hash).toBe(auto.confirmation.case_hash);

    // 确认记录 case_id 不一致
    const recordFile = taskConfirmationPath(loaded.dir, taskId, 'tc-1');
    const original = fs.readFileSync(recordFile, 'utf8');
    fs.writeFileSync(recordFile, JSON.stringify({ ...auto.confirmation, case_id: 'tc-other' }), 'utf8');
    expectV1(
      () => verifyCaseConfirmation({ project: loaded, taskId, caseFile, caseId: 'tc-1', requireHuman: false }),
      'CONFIG',
      'confirmation_hash_mismatch',
    );
    fs.writeFileSync(recordFile, original, 'utf8');

    // 确认 hash 被篡改
    fs.writeFileSync(
      recordFile,
      JSON.stringify({ ...auto.confirmation, case_hash: 'b'.repeat(64) }),
      'utf8',
    );
    expectV1(
      () => verifyCaseConfirmation({ project: loaded, taskId, caseFile, caseId: 'tc-1', requireHuman: false }),
      'CONFIG',
      'confirmation_hash_mismatch',
    );
    fs.writeFileSync(recordFile, original, 'utf8');

    // 用例文件在确认后被修改
    fs.writeFileSync(caseFile, YAML.stringify({ ...candidate, title: 'changed' }), 'utf8');
    expectV1(
      () => verifyCaseConfirmation({ project: loaded, taskId, caseFile, caseId: 'tc-1', requireHuman: false }),
      'CONFIG',
      'confirmation_hash_mismatch',
    );
    fs.writeFileSync(caseFile, YAML.stringify(candidate), 'utf8');

    // 确认后的副本缺失
    const confirmedFile = taskConfirmedCasePath(loaded.dir, taskId, 'tc-1');
    fs.rmSync(confirmedFile);
    expectV1(
      () => verifyCaseConfirmation({ project: loaded, taskId, caseFile, caseId: 'tc-1', requireHuman: false }),
      'CONFIG',
      'confirmation_hash_mismatch',
    );
  });

  it('任务级确认记录 source_file 归一为任务相对路径且跨任务隔离', () => {
    const project = createTestProject();
    dirs.push(path.dirname(path.dirname(project.dir)));
    const loaded = loadProject(project.dir);
    const external = tempDir('aitest-external-confirm-');
    dirs.push(external);
    const externalCase = path.join(external, 'cases', 'draft', 'tc-1.yaml');
    fs.mkdirSync(path.dirname(externalCase), { recursive: true });
    fs.writeFileSync(externalCase, YAML.stringify(testCase('tc-1')), 'utf8');
    const externalResult = createTaskCaseConfirmation({
      project: loaded,
      taskId: 'task-out',
      taskDir: external,
      caseFile: externalCase,
      by: 'reviewer',
      now: NOW,
    });
    expect(externalResult.confirmation.source_file).toBe('cases/draft/tc-1.yaml');
    expect(externalResult.confirmation.source_file).not.toContain('..');
    const stored = JSON.parse(
      fs.readFileSync(taskConfirmationPath(loaded.dir, 'task-out', 'tc-1'), 'utf8'),
    ) as { source_file?: string };
    expect(stored.source_file).toBe('cases/draft/tc-1.yaml');
    expect(externalResult.confirmation_ref).toBe('cases/confirmations/task-out__tc-1.json');
    expect(fs.existsSync(path.join(loaded.dir, 'cases', 'confirmed', 'task-out__tc-1.yaml'))).toBe(true);

    const internalFile = writeCaseFile(loaded.dir, testCase('tc-1'));
    const internalResult = createTaskCaseConfirmation({
      project: loaded,
      taskId: 'task-1',
      caseFile: internalFile,
      by: 'reviewer',
      now: NOW,
    });
    expect(internalResult.confirmation.source_file).toBe('cases/draft/tc-1.yaml');
    expect(fs.existsSync(taskConfirmationPath(loaded.dir, 'task-out', 'tc-1'))).toBe(true);
    expect(fs.existsSync(taskConfirmationPath(loaded.dir, 'task-1', 'tc-1'))).toBe(true);
  });

  it('外部任务迁移草稿确认保留迁移门禁并归一来源路径', () => {
    const project = createTestProject();
    dirs.push(path.dirname(path.dirname(project.dir)));
    const loaded = loadProject(project.dir);
    const external = tempDir('aitest-external-migrate-');
    dirs.push(external);
    const migrated = {
      ...testCase('tc-mig'),
      migration: {
        schema: 'aitest/case-migration@1',
        status: 'draft',
        generated_at: NOW.toISOString(),
        generated_by: 'legacy-migrator',
        source_file: 'cases/legacy/tc-mig.yaml',
        source_sha256: 'a'.repeat(64),
      },
    };
    const externalCase = path.join(external, 'cases', 'draft', 'tc-mig.yaml');
    fs.mkdirSync(path.dirname(externalCase), { recursive: true });
    fs.writeFileSync(externalCase, YAML.stringify(migrated), 'utf8');
    const rejected = expectV1(
      () =>
        createTaskCaseConfirmation({
          project: loaded,
          taskId: 'task-out-mig',
          taskDir: external,
          caseFile: externalCase,
          by: 'reviewer',
          now: NOW,
        }),
      'CONFIG',
      'validation_failed',
    );
    expect(rejected.message).toContain('迁移草稿');
    const accepted = createTaskCaseConfirmation({
      project: loaded,
      taskId: 'task-out-mig',
      taskDir: external,
      caseFile: externalCase,
      by: 'reviewer',
      acceptMigration: true,
      now: NOW,
    });
    expect(accepted.confirmation.source_file).toBe('cases/draft/tc-mig.yaml');
    expect(accepted.confirmation.migration?.accepted_by).toBe('reviewer');
  });

  it('任务级自动确认副本不被 case list 误列', () => {
    const project = createTestProject();
    dirs.push(path.dirname(path.dirname(project.dir)));
    const loaded = loadProject(project.dir);
    const caseFile = writeCaseFile(project.dir, testCase('tc-1'));
    writeAutoCaseConfirmation({ project: loaded, taskId: 'task-1', caseFile, level: 'L2', now: NOW });
    expect(fs.existsSync(path.join(loaded.dir, 'cases', 'confirmed', 'task-1__tc-1.yaml'))).toBe(true);
    expect(listCases(loaded)).toEqual([]);
  });

  it('审批记录 upsert 去重更新', () => {
    const doc = { approvals: [] as ReturnType<typeof planApprovalRecord>[] };
    const record = {
      approval_type: 'cases' as const,
      approval_ref: 'cases/confirmations/tc-1.json',
      approved_by: 'reviewer',
      approved_at: NOW.toISOString(),
      scope: 'cases',
      artifact_hash: 'a'.repeat(64),
    };
    upsertApprovalRecord(doc, record);
    upsertApprovalRecord(doc, { ...record, approved_by: 'reviewer2' });
    expect(doc.approvals).toHaveLength(1);
    expect(doc.approvals[0]?.approved_by).toBe('reviewer2');
  });
});

describe('orchestrator/approvals write approval', () => {
  it('按选择用例/--all 推导能力、范围、环境、引用与不可逆标记', () => {
    const project = writeProject();
    const targetPlan = plan();
    targetPlan.strategy.phases = [{ phase: 'write_sandbox', test_point_ids: ['tp-w'] }];
    targetPlan.test_points = [
      {
        ...targetPlan.test_points[0]!,
        test_point_id: 'tp-w',
        needs_write: true,
        capability_requirements: ['items.create'],
      },
    ];
    const writeCandidate = testCase('tc-w', {
      read_only: false,
      write: true,
      phase: 2,
      requires: ['items.create'],
      cleanup: { steps: [{ id: 'cleanup', action: 'cleanup_data' }], always_run: true },
    });
    const readOnly = testCase('tc-r');

    expectV1(
      () =>
        createWriteApproval({
          project,
          projectDir: project.dir,
          taskId: 'task-1',
          bundle: bundle(),
          plan: targetPlan,
          cases: [writeCandidate],
          selectedCaseIds: ['tc-w'],
          approvedBy: '  ',
        }),
      'USAGE',
      'invalid_argument',
    );

    const denied = writeProject({ approved: false });
    expectV1(
      () =>
        createWriteApproval({
          project: denied,
          projectDir: denied.dir,
          taskId: 'task-1',
          bundle: bundle(),
          plan: targetPlan,
          cases: [writeCandidate],
          selectedCaseIds: ['tc-w'],
          approvedBy: 'operator',
        }),
      'BLOCKED',
      'no_write_auth',
    );

    expectV1(
      () =>
        createWriteApproval({
          project,
          projectDir: project.dir,
          taskId: 'task-1',
          bundle: bundle(),
          plan: targetPlan,
          cases: [writeCandidate],
          approvedBy: 'operator',
        }),
      'USAGE',
      'invalid_argument',
    );
    expectV1(
      () =>
        createWriteApproval({
          project,
          projectDir: project.dir,
          taskId: 'task-1',
          bundle: bundle(),
          plan: targetPlan,
          cases: [writeCandidate],
          selectedCaseIds: ['missing'],
          approvedBy: 'operator',
        }),
      'USAGE',
      'invalid_argument',
    );
    expectV1(
      () =>
        createWriteApproval({
          project,
          projectDir: project.dir,
          taskId: 'task-1',
          bundle: bundle(),
          plan: targetPlan,
          cases: [readOnly],
          selectedCaseIds: ['tc-r'],
          approvedBy: 'operator',
        }),
      'USAGE',
      'invalid_argument',
    );
    const noCapabilities = testCase('tc-w', {
      read_only: false,
      write: true,
      phase: 2,
      cleanup: { steps: [{ id: 'cleanup', action: 'cleanup_data' }], always_run: true },
    });
    expectV1(
      () =>
        createWriteApproval({
          project,
          projectDir: project.dir,
          taskId: 'task-1',
          bundle: bundle(),
          plan: targetPlan,
          cases: [noCapabilities],
          selectedCaseIds: ['tc-w'],
          approvedBy: 'operator',
        }),
      'USAGE',
      'invalid_argument',
    );

    const readOnlyPlan = plan();
    expectV1(
      () =>
        createWriteApproval({
          project,
          projectDir: project.dir,
          taskId: 'task-1',
          bundle: bundle(),
          plan: readOnlyPlan,
          cases: [writeCandidate],
          all: true,
          approvedBy: 'operator',
        }),
      'USAGE',
      'invalid_argument',
    );

    const missingCapability = testCase('tc-w', {
      read_only: false,
      write: true,
      phase: 2,
      requires: ['cap-missing'],
      cleanup: { steps: [{ id: 'cleanup', action: 'cleanup_data' }], always_run: true },
    });
    expectV1(
      () =>
        createWriteApproval({
          project,
          projectDir: project.dir,
          taskId: 'task-1',
          bundle: bundle(),
          plan: targetPlan,
          cases: [missingCapability],
          selectedCaseIds: ['tc-w'],
          approvedBy: 'operator',
        }),
      'CONFIG',
      'validation_failed',
    );
    expectV1(
      () =>
        createWriteApproval({
          project,
          projectDir: project.dir,
          taskId: 'task-1',
          bundle: bundle([]),
          plan: targetPlan,
          cases: [writeCandidate],
          selectedCaseIds: ['tc-w'],
          approvedBy: 'operator',
        }),
      'CONFIG_MISSING_INPUT',
      'input_missing_target',
    );

    const noRefBundle = bundle(undefined, null);
    expectV1(
      () =>
        createWriteApproval({
          project,
          projectDir: project.dir,
          taskId: 'task-1',
          bundle: noRefBundle,
          plan: targetPlan,
          cases: [writeCandidate],
          selectedCaseIds: ['tc-w'],
          approvedBy: 'operator',
        }),
      'CONFIG_MISSING_INPUT',
      'input_missing_approval_ref',
    );
    expectV1(
      () =>
        createWriteApproval({
          project,
          projectDir: project.dir,
          taskId: 'task-1',
          bundle: bundle(undefined, 'ref-other'),
          plan: targetPlan,
          cases: [writeCandidate],
          selectedCaseIds: ['tc-w'],
          approvedBy: 'operator',
        }),
      'BLOCKED',
      'no_write_auth',
    );

    const byAll = createWriteApproval({
      project,
      projectDir: project.dir,
      taskId: 'task-1',
      bundle: bundle(),
      plan: targetPlan,
      cases: [writeCandidate],
      all: true,
      approvedBy: 'operator',
      note: '沙箱写',
      now: NOW,
    });
    expect(byAll.approval.capability_ids).toEqual(['items.create']);
    expect(byAll.approval.scopes).toEqual(['data']);
    // 环境解析为项目执行环境 id（fixture 项目仅一个环境 demo-test）
    expect(byAll.approval.environment).toBe('demo-test');
    expect(byAll.approval.capability_hashes).toEqual([
      {
        capability_id: 'items.create',
        sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
      },
    ]);
    expect(byAll.approval.approval_ref).toBe('ref-1');
    expect(byAll.approval.irreversible).toBe(false);
    expect(byAll.approval.write_policy_hash).toBe(writePolicyHashOf(project.data.write_policy));
    expect(byAll.file).toContain(writeApprovalFileName(byAll.approval));
    expect(byAll.already).toBe(false);

    const byCase = createWriteApproval({
      project,
      projectDir: project.dir,
      taskId: 'task-1',
      bundle: bundle(),
      plan: targetPlan,
      cases: [writeCandidate],
      selectedCaseIds: ['tc-w'],
      approvalRef: 'ref-1',
      approvedBy: 'operator',
      now: NOW,
    });
    expect(byCase.already).toBe(true);

    const claimCap = testCase('tc-w2', {
      read_only: false,
      write: true,
      phase: 2,
      capability_claims: [{ capability: 'items.create', available_at_design_time: true, fallback: 'blocked' }],
      cleanup: { steps: [{ id: 'cleanup', action: 'cleanup_data' }], always_run: true },
    });
    const withClaim = createWriteApproval({
      project,
      projectDir: project.dir,
      taskId: 'task-1',
      bundle: bundle(),
      plan: targetPlan,
      cases: [claimCap],
      selectedCaseIds: ['tc-w2'],
      approvedBy: 'operator',
      now: NOW,
    });
    expect(withClaim.approval.capability_ids).toEqual(['items.create']);

    const irreversibleCase = testCase('tc-irrev', {
      read_only: false,
      write: true,
      phase: 2,
      requires: ['items.destroy'],
      cleanup: { steps: [{ id: 'cleanup', action: 'cleanup_data' }], always_run: true },
    });
    const irreversible = createWriteApproval({
      project,
      projectDir: project.dir,
      taskId: 'task-1',
      bundle: bundle(),
      plan: targetPlan,
      cases: [irreversibleCase],
      selectedCaseIds: ['tc-irrev'],
      approvedBy: 'operator',
      now: NOW,
    });
    expect(irreversible.approval.irreversible).toBe(true);
  });

  it('校验写审批：缺失、策略变化、文件异常、任务不一致与不可逆拒绝', () => {
    const project = writeProject();
    const targetPlan = plan();
    const writeCandidate = testCase('tc-w', {
      read_only: false,
      write: true,
      phase: 2,
      requires: ['items.create'],
      cleanup: { steps: [{ id: 'cleanup', action: 'cleanup_data' }], always_run: true },
    });
    expect(
      verifyWriteApproval({ project, projectDir: project.dir, taskId: 'task-1', approvals: [] }),
    ).toEqual({ ok: false, reason: 'missing' });

    const created = createWriteApproval({
      project,
      projectDir: project.dir,
      taskId: 'task-1',
      bundle: bundle(),
      plan: targetPlan,
      cases: [writeCandidate],
      selectedCaseIds: ['tc-w'],
      approvedBy: 'operator',
      now: NOW,
    });
    const record = writeApprovalRecord(created);
    expect(record.approval_type).toBe('write');
    expect(
      verifyWriteApproval({ project, projectDir: project.dir, taskId: 'task-1', approvals: [record] }).ok,
    ).toBe(true);

    const changedPolicy = createTestProject();
    dirs.push(path.dirname(path.dirname(changedPolicy.dir)));
    changedPolicy.data.write_policy = { ...project.data.write_policy, max_writes_per_run: 99 };
    saveProject(changedPolicy);
    expectV1(
      () =>
        verifyWriteApproval({
          project: loadProject(changedPolicy.dir),
          projectDir: changedPolicy.dir,
          taskId: 'task-1',
          approvals: [record],
        }),
      'CONFIG',
      'confirmation_hash_mismatch',
    );
    expectV1(
      () =>
        verifyWriteApproval({
          project,
          projectDir: project.dir,
          taskId: 'task-1',
          approvals: [{ ...record, approval_ref: 'tasks/task-1/approvals/missing.json' }],
        }),
      'CONFIG',
      'schema_invalid',
    );
    const badFile = path.join(project.dir, 'tasks', 'task-1', 'approvals', 'bad.json');
    fs.writeFileSync(badFile, JSON.stringify({ schema: 'aitest/write-approval@1' }), 'utf8');
    expectV1(
      () =>
        verifyWriteApproval({
          project,
          projectDir: project.dir,
          taskId: 'task-1',
          approvals: [{ ...record, approval_ref: 'tasks/task-1/approvals/bad.json' }],
        }),
      'CONFIG',
      'schema_invalid',
    );
    const mismatchFile = path.join(project.dir, 'tasks', 'task-1', 'approvals', 'mismatch.json');
    fs.writeFileSync(
      mismatchFile,
      JSON.stringify({ ...created.approval, task_id: 'task-other' }),
      'utf8',
    );
    expectV1(
      () =>
        verifyWriteApproval({
          project,
          projectDir: project.dir,
          taskId: 'task-1',
          approvals: [{ ...record, approval_ref: 'tasks/task-1/approvals/mismatch.json' }],
        }),
      'CONFIG',
      'confirmation_hash_mismatch',
    );

    const irreversibleCase = testCase('tc-irrev', {
      read_only: false,
      write: true,
      phase: 2,
      requires: ['items.destroy'],
      cleanup: { steps: [{ id: 'cleanup', action: 'cleanup_data' }], always_run: true },
    });
    const irreversible = createWriteApproval({
      project,
      projectDir: project.dir,
      taskId: 'task-1',
      bundle: bundle(),
      plan: targetPlan,
      cases: [irreversibleCase],
      selectedCaseIds: ['tc-irrev'],
      approvedBy: 'operator',
      now: NOW,
    });
    expectV1(
      () =>
        verifyWriteApproval({
          project,
          projectDir: project.dir,
          taskId: 'task-1',
          approvals: [writeApprovalRecord(irreversible)],
        }),
      'IRREVERSIBLE_DENIED',
      'irreversible_not_allowed',
    );
    const allowedIrreversible = writeProject({ allowIrreversible: true });
    expect(
      verifyWriteApproval({
        project: allowedIrreversible,
        projectDir: allowedIrreversible.dir,
        taskId: 'task-1',
        approvals: [writeApprovalRecord(createWriteApproval({
          project: allowedIrreversible,
          projectDir: allowedIrreversible.dir,
          taskId: 'task-1',
          bundle: bundle(),
          plan: targetPlan,
          cases: [irreversibleCase],
          selectedCaseIds: ['tc-irrev'],
          approvedBy: 'operator',
          now: NOW,
        }))],
      }).ok,
    ).toBe(true);
  });
});

describe('orchestrator/approvals 写审批 contract-v2 增量', () => {
  function writeCase(id: string, capabilities: string[]): TestCaseV1 {
    return testCase(id, {
      read_only: false,
      write: true,
      phase: 2,
      capability_claims: capabilities.map((capability) => ({
        capability,
        available_at_design_time: true,
        fallback: 'blocked' as const,
      })),
      cleanup: { steps: [{ id: 'cleanup', action: 'cleanup_data' }], always_run: true },
    });
  }

  function multiEnvProject(): LoadedProject {
    const project = writeProject();
    project.data.environments = [
      { id: 'local', base_url: 'http://127.0.0.1:4173', allowed_hosts: ['127.0.0.1'], tls: 'default' },
      { id: 'staging', base_url: 'http://staging.test', allowed_hosts: ['staging.test'], tls: 'default' },
    ];
    saveProject(project);
    return loadProject(project.dir);
  }

  it('environment 按项目环境解析：id/base_url 唯一匹配，多环境无匹配拒绝，单环境回退', () => {
    const project = multiEnvProject();
    const targetPlan = plan();
    targetPlan.strategy.phases = [{ phase: 'write_sandbox', test_point_ids: ['tp-w'] }];
    targetPlan.test_points = [
      { ...targetPlan.test_points[0]!, test_point_id: 'tp-w', needs_write: true, capability_requirements: [] },
    ];
    const candidate = writeCase('tc-w', ['items.create']);
    const base = {
      project,
      projectDir: project.dir,
      taskId: 'task-1',
      bundle: bundle(),
      plan: targetPlan,
      cases: [candidate],
      selectedCaseIds: ['tc-w'],
      approvedBy: 'operator',
      now: NOW,
    };
    expectV1(
      () =>
        createWriteApproval({
          ...base,
          bundle: bundle([{ id: 'other', base_url: 'http://other.test' }]),
        }),
      'CONFIG',
      'validation_failed',
    );
    const byId = createWriteApproval({
      ...base,
      taskId: 'task-env-id',
      bundle: bundle([{ id: 'staging', base_url: 'http://nomatch.test' }]),
    });
    expect(byId.approval.environment).toBe('staging');
    const byUrl = createWriteApproval({
      ...base,
      taskId: 'task-env-url',
      bundle: bundle([{ id: 'unknown', base_url: 'http://staging.test' }]),
    });
    expect(byUrl.approval.environment).toBe('staging');

    const single = writeProject();
    single.data.environments = [
      { id: 'only', base_url: 'http://only.test', allowed_hosts: ['only.test'], tls: 'default' },
    ];
    saveProject(single);
    const loadedSingle = loadProject(single.dir);
    const fallback = createWriteApproval({
      ...base,
      project: loadedSingle,
      projectDir: loadedSingle.dir,
      taskId: 'task-env-single',
      bundle: bundle([{ id: 'unknown', base_url: 'http://elsewhere.test' }]),
    });
    expect(fallback.approval.environment).toBe('only');

    const ambiguous = multiEnvProject();
    ambiguous.data.environments = [
      { id: 'a', base_url: 'http://same.test', allowed_hosts: ['same.test'], tls: 'default' },
      { id: 'b', base_url: 'http://same.test', allowed_hosts: ['same.test'], tls: 'default' },
    ];
    saveProject(ambiguous);
    expectV1(
      () =>
        createWriteApproval({
          ...base,
          project: loadProject(ambiguous.dir),
          projectDir: ambiguous.dir,
          bundle: bundle([{ id: 'a', base_url: 'http://same.test' }]),
        }),
      'CONFIG',
      'validation_failed',
    );
  });

  it('capability_hashes 按 capability_id 排序去重；v2 审批校验环境、哈希与冲突', () => {
    const project = writeProject();
    writeCapability(project.dir, 'items.read');
    const loaded = loadProject(project.dir);
    const targetPlan = plan();
    targetPlan.strategy.phases = [{ phase: 'write_sandbox', test_point_ids: ['tp-w'] }];
    targetPlan.test_points = [
      { ...targetPlan.test_points[0]!, test_point_id: 'tp-w', needs_write: true, capability_requirements: [] },
    ];
    const candidate = writeCase('tc-w', ['items.read', 'items.create']);
    const created = createWriteApproval({
      project: loaded,
      projectDir: loaded.dir,
      taskId: 'task-hash',
      bundle: bundle(),
      plan: targetPlan,
      cases: [candidate],
      selectedCaseIds: ['tc-w'],
      approvedBy: 'operator',
      now: NOW,
    });
    expect(created.approval.capability_ids).toEqual(['items.create', 'items.read']);
    expect(created.approval.capability_hashes?.map((item) => item.capability_id)).toEqual([
      'items.create',
      'items.read',
    ]);
    const record = writeApprovalRecord(created);
    expect(
      verifyWriteApproval({
        project: loaded,
        projectDir: loaded.dir,
        taskId: 'task-hash',
        approvals: [record],
        bundle: bundle(),
      }).ok,
    ).toBe(true);
    const original = JSON.parse(fs.readFileSync(created.file, 'utf8')) as Record<string, unknown>;
    // 同一 capability_id 不同 sha256：按 confirmation_hash_mismatch 拒绝
    const conflictFile = path.join(loaded.dir, 'tasks', 'task-hash', 'approvals', 'conflict.json');
    fs.writeFileSync(
      conflictFile,
      JSON.stringify({
        ...original,
        capability_hashes: ((original.capability_hashes as Array<Record<string, unknown>>) ?? []).concat({
          capability_id: 'items.create',
          sha256: 'f'.repeat(64),
        }),
      }),
      'utf8',
    );
    expectV1(
      () =>
        verifyWriteApproval({
          project: loaded,
          projectDir: loaded.dir,
          taskId: 'task-hash',
          approvals: [{ ...record, approval_ref: 'tasks/task-hash/approvals/conflict.json' }],
          bundle: bundle(),
        }),
      'CONFIG',
      'confirmation_hash_mismatch',
    );
    // 缺少某能力的哈希
    const missingFile = path.join(loaded.dir, 'tasks', 'task-hash', 'approvals', 'missing.json');
    fs.writeFileSync(
      missingFile,
      JSON.stringify({
        ...original,
        capability_hashes: ((original.capability_hashes as Array<Record<string, unknown>>) ?? []).slice(0, 1),
      }),
      'utf8',
    );
    expectV1(
      () =>
        verifyWriteApproval({
          project: loaded,
          projectDir: loaded.dir,
          taskId: 'task-hash',
          approvals: [{ ...record, approval_ref: 'tasks/task-hash/approvals/missing.json' }],
          bundle: bundle(),
        }),
      'CONFIG',
      'confirmation_hash_mismatch',
    );
    // 环境不一致：BLOCKED/write_scope
    const envMismatch = expectV1(
      () =>
        verifyWriteApproval({
          project: loaded,
          projectDir: loaded.dir,
          taskId: 'task-hash',
          approvals: [record],
          environmentId: 'other',
        }),
      'BLOCKED',
      'write_scope',
    );
    expect(envMismatch.details).toMatchObject({ expected_environment: 'other' });
    // 能力文件变化：哈希不一致
    writeCapability(loaded.dir, 'items.create', { irreversible: true });
    expectV1(
      () =>
        verifyWriteApproval({
          project: loadProject(loaded.dir),
          projectDir: loaded.dir,
          taskId: 'task-hash',
          approvals: [record],
          bundle: bundle(),
        }),
      'CONFIG',
      'confirmation_hash_mismatch',
    );
  });

  it('normalizeCapabilityHashes 按 capability_id 去重排序，同一能力不同 sha256 拒绝', () => {
    expect(
      normalizeCapabilityHashes([
        { capability_id: 'b', sha256: 'b'.repeat(64) },
        { capability_id: 'a', sha256: 'a'.repeat(64) },
        { capability_id: 'b', sha256: 'b'.repeat(64) },
      ]),
    ).toEqual([
      { capability_id: 'a', sha256: 'a'.repeat(64) },
      { capability_id: 'b', sha256: 'b'.repeat(64) },
    ]);
    expectV1(
      () =>
        normalizeCapabilityHashes([
          { capability_id: 'a', sha256: 'a'.repeat(64) },
          { capability_id: 'a', sha256: 'c'.repeat(64) },
        ]),
      'CONFIG',
      'confirmation_hash_mismatch',
    );
  });

  it('旧审批（无 capability_hashes）legacy 跳过环境与能力哈希校验', () => {
    const project = writeProject();
    const candidate = writeCase('tc-w', ['items.create']);
    const created = createWriteApproval({
      project,
      projectDir: project.dir,
      taskId: 'task-legacy',
      bundle: bundle(),
      plan: plan(),
      cases: [candidate],
      selectedCaseIds: ['tc-w'],
      approvedBy: 'operator',
      now: NOW,
    });
    const original = JSON.parse(fs.readFileSync(created.file, 'utf8')) as Record<string, unknown>;
    delete original.capability_hashes;
    original.environment = 'old-env';
    const legacyFile = path.join(project.dir, 'tasks', 'task-legacy', 'approvals', 'legacy.json');
    fs.writeFileSync(legacyFile, JSON.stringify(original), 'utf8');
    const record = {
      ...writeApprovalRecord({ ...created, approval: original as never }),
      approval_ref: 'tasks/task-legacy/approvals/legacy.json',
    };
    // 能力文件变化且环境不一致仍通过（legacy 跳过）
    writeCapability(project.dir, 'items.create', { irreversible: true });
    expect(
      verifyWriteApproval({
        project: loadProject(project.dir),
        projectDir: project.dir,
        taskId: 'task-legacy',
        approvals: [record],
        bundle: bundle([{ id: 'other', base_url: 'http://elsewhere.test' }]),
      }).ok,
    ).toBe(true);
  });

  it('--all 能力取写测试点 capability_requirements 与写用例 requires/capability_claims 并集', () => {
    const project = writeProject();
    writeCapability(project.dir, 'items.read');
    const loaded = loadProject(project.dir);
    const targetPlan = plan();
    targetPlan.strategy.phases = [{ phase: 'write_sandbox', test_point_ids: ['tp-w'] }];
    targetPlan.test_points = [
      {
        ...targetPlan.test_points[0]!,
        test_point_id: 'tp-w',
        needs_write: true,
        capability_requirements: ['items.read'],
      },
    ];
    const candidate = writeCase('tc-w', ['items.create']);
    const created = createWriteApproval({
      project: loaded,
      projectDir: loaded.dir,
      taskId: 'task-union',
      bundle: bundle(),
      plan: targetPlan,
      cases: [candidate],
      all: true,
      approvedBy: 'operator',
      now: NOW,
    });
    expect(created.approval.capability_ids).toEqual(['items.create', 'items.read']);
    expect(created.approval.capability_hashes?.map((item) => item.capability_id)).toEqual([
      'items.create',
      'items.read',
    ]);
  });
});
