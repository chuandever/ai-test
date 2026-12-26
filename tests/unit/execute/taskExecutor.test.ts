import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { validateById } from '../../../src/contracts/loader.js';
import { capabilityProblems, parseCapability } from '../../../src/core/capability.js';
import { blockedEnvironmentError } from '../../../src/core/errors.js';
import { TaskBudget } from '../../../src/execute/budget.js';
import { CleanupLedger } from '../../../src/execute/cleanupLedger.js';
import {
  buildPreflightBlockedRunResult,
  executeTask,
  isWriteCaseDefinition,
  type DriverFactoryContext,
  type TaskCaseDefinition,
} from '../../../src/execute/taskExecutor.js';
import { judgeCase } from '../../../src/judge/verdictEngine.js';
import type {
  CapabilityLoadResult,
  CapabilitySpec,
  LoadedProject,
  WritePlan,
  WritePolicySpec,
} from '../../../src/types.js';
import { cleanup, createTestProject, FakeCaseDriver, FakeWriteDriver, tempDir } from '../../helpers.js';
import type { FakeWriteHandler } from '../../helpers.js';

const FIXED_NOW = () => new Date('2026-12-25T06:00:00.000Z');

function passCase(id = 'tc-1'): TaskCaseDefinition {
  const stepId = `${id}-check`;
  return {
    id,
    title: `只读用例 ${id}`,
    read_only: true,
    expected_items: [
      {
        id: 'ei-1',
        description: '页面可见',
        criterion: 'machine',
        source: { kind: 'requirement', ref: 'AC-1' },
        evidence_type: ['dom'],
        step_ids: [stepId],
      },
    ],
    evidence_plan: {
      items: [
        {
          evidence_id: 'ev-1',
          type: 'dom',
          step_id: stepId,
          expected_item_ids: ['ei-1'],
          purpose: '证明可见',
          required: true,
        },
      ],
      min_completeness: 0.95,
    },
    steps: [
      {
        id: stepId,
        action: 'expect_visible',
        selector: '#ok',
        covers: ['ei-1'],
        evidence: { types: ['dom'], on: 'always' },
      },
    ],
  };
}

function writeCase(id = 'tc-write'): TaskCaseDefinition {
  return {
    id,
    title: `写用例 ${id}`,
    read_only: false,
    write: true,
    phase: 2,
    expected_items: [],
    evidence_plan: { items: [] },
    steps: [
      {
        id: 'fill-name',
        action: 'fill',
        selector: '#name',
        value: '新项',
        write: true,
        covers: [],
      },
    ],
  };
}

function passingDriver(): FakeCaseDriver {
  return new FakeCaseDriver({
    queries: { '#ok': { visible: true, text: 'ok', count: 1 } },
  });
}

function cap(raw: Record<string, unknown>): CapabilitySpec {
  const parsed = parseCapability(raw);
  if (!parsed.capability || parsed.errors.length > 0) {
    throw new Error(parsed.errors.join('；'));
  }
  const problems = capabilityProblems(parsed.capability);
  if (problems.length > 0) {
    throw new Error(problems.join('；'));
  }
  return parsed.capability;
}

const createCap = cap({
  id: 'items.create',
  title: '创建',
  effect: 'write',
  operation: 'data.seed',
  scope: 'data',
  inputs: { name: { type: 'string', required: true } },
  request: { method: 'POST', path: '/api/items', body: { name: '${input.name}' } },
  readback: { path: '/api/items/${result.id}', json_path: 'name', equals: '${input.name}' },
  reversible: 'cleanup',
  cleanup: {
    method: 'DELETE',
    path: '/api/items/${result.id}',
    readback: { path: '/api/items/${result.id}', exists: false },
  },
});

function policy(overrides: Partial<WritePolicySpec> = {}): WritePolicySpec {
  return {
    status: 'approved',
    allowed_ops: ['data.seed', 'data.update', 'config.save'],
    allowed_environments: ['demo-test'],
    allowed_scopes: ['data', 'config'],
    approval_ref: 'ref-1',
    rollback: 'auto',
    forbidden_ops: [],
    max_writes_per_run: 10,
    allow_irreversible: false,
    ...overrides,
  };
}

function writableProject(policyOverrides: Partial<WritePolicySpec> = {}): LoadedProject {
  return createTestProject({
    mutate: (data) => {
      data.write_policy = policy(policyOverrides);
    },
  });
}

function loadedCapabilities(...items: CapabilitySpec[]): CapabilityLoadResult {
  return {
    capabilities: new Map(items.map((item) => [item.id, item])),
    errors: [],
  };
}

interface MemoryItem {
  id: number;
  name: string;
}

function memoryHandler(options: {
  items: Map<number, MemoryItem>;
  deleteStatus?: number;
  nextId?: { value: number };
}): FakeWriteHandler {
  const nextId = options.nextId ?? { value: 1 };
  return (request) => {
    const url = new URL(request.url, 'http://demo.test');
    const body = (request.body ?? {}) as Record<string, unknown>;
    if (url.pathname === '/api/items' && request.method === 'POST') {
      const item = { id: nextId.value, name: String(body.name ?? '') };
      nextId.value += 1;
      options.items.set(item.id, item);
      return { status: 201, body: item };
    }
    const match = /^\/api\/items\/(\d+)$/.exec(url.pathname);
    if (match) {
      const id = Number(match[1]);
      const item = options.items.get(id);
      if (request.method === 'GET') {
        return item ? { status: 200, body: item } : { status: 404, body: {} };
      }
      if (request.method === 'DELETE') {
        if (options.deleteStatus && options.deleteStatus >= 400) {
          return { status: options.deleteStatus, body: { error: 'delete_failed' } };
        }
        options.items.delete(id);
        return { status: 204, body: '' };
      }
    }
    return { status: 404, body: {} };
  };
}

function createPlan(stepCount = 1): WritePlan {
  const steps = Array.from({ length: stepCount }, (_value, index) => ({
    id: `create-${index + 1}`,
    action: 'save' as const,
    capability: 'items.create',
    input: { name: `新项-${index + 1}` },
    handle: `h${index + 1}`,
  }));
  return { id: 'plan-write', title: '写计划', read_only: false, scope: 'data', steps };
}

function planExecution(
  project: LoadedProject,
  driver: FakeWriteDriver,
  stepCount = 1,
) {
  return {
    plan: createPlan(stepCount),
    planFile: 'plans/write.yaml',
    capabilities: loadedCapabilities(createCap),
    driver,
    environment: project.data.environments[0]!,
  };
}

describe('只读执行编排', () => {
  it('执行只读用例、落盘运行产物、记录预算并供判定引擎得到 pass', async () => {
    const project = createTestProject();
    const records: string[] = [];
    const ledgerFile = path.join(project.dir, 'tasks', 'task-1', 'write-ledger.json');
    const result = await executeTask({
      taskId: 'task-1',
      project,
      cases: [{ definition: passCase(), caseFile: 'cases/tc-1.yaml' }],
      driver: passingDriver(),
      now: FIXED_NOW,
      strictRun: true,
      continueOnFailure: true,
      ledgerFile,
      onCaseExecuted: (record) => {
        records.push(record.case_id);
      },
    });
    expect(result.status).toBe('completed');
    expect(result.task_dir).toBe(path.join(project.dir, 'tasks', 'task-1'));
    expect(result.skipped_cases).toEqual([]);
    expect(result.blockers).toEqual([]);
    expect(result.budget.cases).toEqual({ used: 1, max: 50 });
    expect(result.ledger.entries).toEqual([]);
    expect(records).toEqual(['tc-1']);
    expect(fs.existsSync(ledgerFile)).toBe(true);

    const executed = result.cases[0]!;
    expect(executed.case_id).toBe('tc-1');
    expect(executed.route).toBe('readonly');
    expect(executed.attempts).toBe(1);
    expect(executed.retried).toBe(false);
    expect(executed.capability_missing).toEqual([]);
    expect(executed.ledger_entries).toEqual([]);
    expect(executed.run.status).toBe('passed');
    expect(executed.run_dir_relative).toMatch(/^tasks\/task-1\/runs\/case-.*-[0-9a-f]{8}$/);
    expect(executed.run.evidence_dir).toBe(`${executed.run_dir_relative}/screenshots`);
    expect(executed.run.audit_file).toBe(`${executed.run_dir_relative}/audit.jsonl`);
    expect(executed.run.summary.requests_read).toBe(0);
    expect(executed.run.summary.ui_blocked).toBe(0);

    const runDir = executed.run_dir;
    expect(fs.existsSync(path.join(runDir, 'result.json'))).toBe(true);
    expect(fs.existsSync(path.join(runDir, 'report.md'))).toBe(true);
    expect(fs.existsSync(path.join(runDir, 'audit.jsonl'))).toBe(true);
    expect(fs.readFileSync(path.join(runDir, 'audit.jsonl'), 'utf8')).toContain('"action":"execute"');

    const verdict = judgeCase({
      taskId: 'task-1',
      caseDefinition: executed.case_definition,
      run: executed.run,
      projectDir: project.dir,
    });
    expect(verdict.status).toBe('pass');
    expect(verdict.reason_code).toBe('all_expected_items_verified');
    expect(validateById('aitest/verdict@1', verdict).errors).toEqual([]);
  });

  it('按用例创建驱动并采集审计计数、网络与控制台证据文件', async () => {
    const project = createTestProject();
    const contexts: DriverFactoryContext[] = [];
    const result = await executeTask({
      taskId: 'task-2',
      project,
      cases: [
        { definition: passCase('tc-a'), caseFile: 'cases/tc-a.yaml' },
        { definition: passCase('tc-b'), caseFile: 'cases/tc-b.yaml' },
      ],
      now: FIXED_NOW,
      createDriver: async (context) => {
        contexts.push(context);
        if (context.caseIndex === 0) {
          fs.writeFileSync(path.join(context.runDir, 'network.jsonl'), '{"status":200}\n');
          fs.writeFileSync(path.join(context.runDir, 'console.jsonl'), '{"level":"error"}\n');
          context.audit.record({
            kind: 'case',
            action: 'request',
            effect: 'read',
            decision: 'allow',
            method: 'GET',
            url: 'http://demo.test/api/items',
          });
          context.audit.record({
            kind: 'case',
            action: 'request',
            effect: 'write',
            decision: 'deny',
            method: 'POST',
            url: 'http://demo.test/api/items',
          });
          context.audit.record({
            kind: 'case',
            action: 'session',
            effect: 'session',
            decision: 'allow',
            background: true,
          });
        }
        return passingDriver();
      },
    });
    expect(result.status).toBe('completed');
    expect(result.cases).toHaveLength(2);
    expect(contexts).toHaveLength(2);
    expect(contexts.map((item) => item.caseIndex)).toEqual([0, 1]);
    expect(contexts[0]?.caseDefinition.id).toBe('tc-a');
    expect(contexts[1]?.caseDefinition.id).toBe('tc-b');
    expect(contexts[0]?.runId).not.toBe(contexts[1]?.runId);
    expect(fs.existsSync(contexts[0]!.evidenceDir)).toBe(true);
    expect(result.budget.cases.used).toBe(2);

    const firstRun = result.cases[0]!.run;
    expect(firstRun.network_file).toBe(`${result.cases[0]!.run_dir_relative}/network.jsonl`);
    expect(firstRun.console_file).toBe(`${result.cases[0]!.run_dir_relative}/console.jsonl`);
    expect(firstRun.summary.requests_read).toBe(1);
    expect(firstRun.summary.requests_blocked).toBe(1);
    expect(firstRun.summary.requests_background).toBe(1);

    const secondRun = result.cases[1]!.run;
    expect(secondRun.network_file).toBeUndefined();
    expect(secondRun.console_file).toBeUndefined();
  });

  it('能力缺失在驱动前收口为 blocked/capability_missing，判定同因码', async () => {
    const project = createTestProject();
    const createDriver = vi.fn(() => passingDriver());
    const definition: TaskCaseDefinition = {
      ...passCase('tc-cap'),
      requires: ['api_data_assert'],
      capability_claims: [
        { capability: 'visual_compare', available_at_design_time: false, fallback: 'blocked' },
      ],
    };
    const result = await executeTask({
      taskId: 'task-cap',
      project,
      cases: [{ definition, caseFile: 'cases/tc-cap.yaml' }],
      createDriver,
      now: FIXED_NOW,
    });
    expect(createDriver).not.toHaveBeenCalled();
    expect(result.status).toBe('completed');
    const executed = result.cases[0]!;
    expect(executed.route).toBe('preflight');
    expect(executed.capability_missing).toEqual(['api_data_assert', 'visual_compare']);
    expect(executed.run.status).toBe('blocked');
    expect(executed.run.steps[0]).toMatchObject({
      id: 'preflight',
      action: 'preflight',
      status: 'blocked',
      error: {
        code: 'CAPABILITY_MISSING',
        category: 'tool',
        reason_code: 'capability_missing:api_data_assert',
      },
    });
    expect(executed.run.blockers[0]).toMatchObject({
      code: 'CAPABILITY_MISSING',
      category: 'tool',
      reason_code: 'capability_missing:api_data_assert',
    });
    expect(executed.run.summary.blocked_by_category).toEqual({ tool: 1 });
    expect(fs.existsSync(path.join(executed.run_dir, 'result.json'))).toBe(true);
    const verdict = judgeCase({
      taskId: 'task-cap',
      caseDefinition: executed.case_definition,
      run: executed.run,
    });
    expect(verdict.status).toBe('blocked');
    expect(verdict.reason_code).toBe('capability_missing');
  });

  it('只读阶段对写用例收口为 out_of_phase_write，判定为 write_not_authorized', async () => {
    const project = createTestProject();
    const result = await executeTask({
      taskId: 'task-readonly-write',
      project,
      cases: [{ definition: writeCase('tc-w'), caseFile: 'cases/tc-w.yaml' }],
      now: FIXED_NOW,
    });
    const executed = result.cases[0]!;
    expect(executed.route).toBe('preflight');
    expect(executed.run.status).toBe('blocked');
    expect(executed.run.steps[0]?.error).toMatchObject({
      code: 'OUT_OF_PHASE_WRITE',
      reason_code: 'out_of_phase_write',
    });
    expect(executed.run.case?.write).toBe(true);
    const verdict = judgeCase({
      taskId: 'task-readonly-write',
      caseDefinition: executed.case_definition,
      run: executed.run,
    });
    expect(verdict.status).toBe('blocked');
    expect(verdict.reason_code).toBe('write_not_authorized');
  });

  it('未提供写计划时写用例收口为 write_approval_required', async () => {
    const project = writableProject();
    const result = await executeTask({
      taskId: 'task-write-no-plan',
      project,
      cases: [{ definition: writeCase('tc-w2'), caseFile: 'cases/tc-w2.yaml' }],
      mode: 'full',
      now: FIXED_NOW,
    });
    const executed = result.cases[0]!;
    expect(executed.route).toBe('preflight');
    expect(executed.run.blockers[0]).toMatchObject({
      code: 'WRITE_APPROVAL_REQUIRED',
      reason_code: 'write_approval_required',
    });
    const verdict = judgeCase({
      taskId: 'task-write-no-plan',
      caseDefinition: executed.case_definition,
      run: executed.run,
    });
    expect(verdict.status).toBe('blocked');
    expect(verdict.reason_code).toBe('write_not_authorized');
  });

  it('驱动缺失或创建异常时返回 blocked 运行结果，不中断任务', async () => {
    const project = createTestProject();
    const noDriver = await executeTask({
      taskId: 'task-no-driver',
      project,
      cases: [{ definition: passCase('tc-no-driver'), caseFile: 'cases/tc.yaml' }],
      now: FIXED_NOW,
    });
    expect(noDriver.status).toBe('completed');
    const noDriverCase = noDriver.cases[0]!;
    expect(noDriverCase.route).toBe('readonly');
    expect(noDriverCase.run.status).toBe('blocked');
    expect(noDriverCase.run.blockers[0]).toMatchObject({
      category: 'environment',
      reason_code: 'browser_unavailable',
    });
    expect(
      judgeCase({
        taskId: 'task-no-driver',
        caseDefinition: noDriverCase.case_definition,
        run: noDriverCase.run,
      }).reason_code,
    ).toBe('blocked_environment');

    const throwing = await executeTask({
      taskId: 'task-driver-throws',
      project,
      cases: [{ definition: passCase('tc-throw'), caseFile: 'cases/tc.yaml' }],
      now: FIXED_NOW,
      createDriver: () => {
        throw new Error('驱动初始化失败');
      },
    });
    expect(throwing.status).toBe('completed');
    const throwingCase = throwing.cases[0]!;
    expect(throwingCase.run.status).toBe('blocked');
    expect(throwingCase.run.blockers[0]).toMatchObject({
      category: 'tool',
      reason_code: 'tool_limitation',
      message: '驱动初始化失败',
    });
    expect(throwingCase.run.steps[0]).toMatchObject({
      id: 'execute',
      action: 'execute',
      status: 'blocked',
    });
  });
});

describe('写执行与清理账本', () => {
  it('写模式下经 applyRunner 执行写用例，账本记录 cleaned 并满足预算', async () => {
    const project = writableProject();
    const items = new Map<number, MemoryItem>();
    const driver = new FakeWriteDriver(memoryHandler({ items }));
    const result = await executeTask({
      taskId: 'task-write',
      project,
      cases: [{ definition: writeCase('tc-w'), caseFile: 'cases/tc-w.yaml' }],
      mode: 'full',
      writePlanFor: () => planExecution(project, driver),
      now: FIXED_NOW,
    });
    expect(result.status).toBe('completed');
    const executed = result.cases[0]!;
    expect(executed.route).toBe('write');
    expect(executed.run.kind).toBe('apply');
    expect(executed.run.status).toBe('passed');
    expect(executed.run.write?.writes).toBe(1);
    expect(executed.ledger_entries).toHaveLength(1);
    expect(result.ledger.entries[0]).toMatchObject({
      case_id: 'tc-w',
      operation: 'data.seed',
      status: 'cleaned',
      residue: false,
      cleanup: { attempted: true, ok: true, kind: 'cleanup' },
    });
    expect(result.ledger.totals).toEqual({
      writes: 1,
      cleaned: 1,
      restored: 0,
      applied: 0,
      aborted: 0,
      residue: 0,
    });
    expect(result.budget.writes).toEqual({ used: 1, max: 10 });
    expect(driver.requests.map((request) => request.method)).toEqual(['POST', 'GET', 'DELETE', 'GET']);
    expect(items.size).toBe(0);
    expect(fs.existsSync(path.join(executed.run_dir, 'result.json'))).toBe(true);
    expect(fs.existsSync(path.join(project.dir, 'knowledge', 'state', 'write.lock'))).toBe(false);
  });

  it('清理失败时账本记录 residue，任务与判定均阻塞为 blocked_irreversible', async () => {
    const project = writableProject();
    const items = new Map<number, MemoryItem>();
    const driver = new FakeWriteDriver(memoryHandler({ items, deleteStatus: 500 }));
    const result = await executeTask({
      taskId: 'task-write-residue',
      project,
      cases: [{ definition: writeCase('tc-wr'), caseFile: 'cases/tc-wr.yaml' }],
      mode: 'full',
      writePlanFor: () => planExecution(project, driver),
      now: FIXED_NOW,
    });
    expect(result.status).toBe('blocked');
    expect(result.blockers.some((blocker) => blocker.reason_code === 'blocked_irreversible')).toBe(true);
    expect(result.ledger.totals.residue).toBe(1);
    expect(result.ledger.residue[0]).toMatchObject({
      case_id: 'tc-wr',
      operation: 'data.seed',
    });
    const executed = result.cases[0]!;
    expect(executed.run.status).toBe('blocked');
    expect(executed.run.blockers.some((blocker) => blocker.code === 'cleanup')).toBe(true);
    const verdict = judgeCase({
      taskId: 'task-write-residue',
      caseDefinition: executed.case_definition,
      run: executed.run,
    });
    expect(verdict.status).toBe('blocked');
    expect(verdict.reason_code).toBe('blocked_irreversible');
  });

  it('写预算为 0 时在加锁前跳过该用例并阻塞任务', async () => {
    const project = writableProject();
    const driver = new FakeWriteDriver(memoryHandler({ items: new Map() }));
    const budget = new TaskBudget({ limits: { max_writes: 0 }, now: () => 0 });
    const result = await executeTask({
      taskId: 'task-write-budget-0',
      project,
      cases: [{ definition: writeCase('tc-wb0'), caseFile: 'cases/tc.yaml' }],
      mode: 'full',
      budget,
      writePlanFor: () => planExecution(project, driver),
      now: FIXED_NOW,
    });
    expect(result.status).toBe('blocked');
    expect(result.cases).toEqual([]);
    expect(result.skipped_cases).toHaveLength(1);
    expect(result.skipped_cases[0]?.reason).toContain('write_budget_exceeded');
    expect(result.blockers[0]?.reason_code).toBe('write_budget_exceeded');
    expect(driver.requests).toEqual([]);
  });

  it('写入次数超过任务写预算时标记 blocked 并停止后续用例', async () => {
    const project = writableProject();
    const items = new Map<number, MemoryItem>();
    const driver = new FakeWriteDriver(memoryHandler({ items }));
    const budget = new TaskBudget({ limits: { max_writes: 1 }, now: () => 0 });
    const result = await executeTask({
      taskId: 'task-write-budget',
      project,
      cases: [
        { definition: writeCase('tc-wb1'), caseFile: 'cases/tc-wb1.yaml' },
        { definition: passCase('tc-after'), caseFile: 'cases/tc-after.yaml' },
      ],
      mode: 'full',
      budget,
      writePlanFor: () => planExecution(project, driver, 2),
      now: FIXED_NOW,
    });
    expect(result.status).toBe('blocked');
    expect(result.cases).toHaveLength(1);
    expect(result.skipped_cases).toHaveLength(1);
    expect(result.skipped_cases[0]?.case_id).toBe('tc-after');
    expect(result.blockers[0]?.reason_code).toBe('write_budget_exceeded');
    const executed = result.cases[0]!;
    expect(executed.run.status).toBe('blocked');
    expect(executed.run.blockers.some((blocker) => blocker.reason_code === 'write_budget_exceeded')).toBe(true);
    expect(result.ledger.totals.cleaned).toBe(2);
    expect(result.budget.writes.used).toBe(2);
  });
});

describe('预算、重试与辅助分支', () => {
  it('时间预算耗尽时跳过后续用例并阻塞任务', async () => {
    const project = createTestProject();
    let clock = 0;
    const budget = new TaskBudget({ limits: { max_seconds: 1 }, now: () => clock });
    const result = await executeTask({
      taskId: 'task-time',
      project,
      cases: [
        { definition: passCase('tc-first'), caseFile: 'cases/tc-first.yaml' },
        { definition: passCase('tc-second'), caseFile: 'cases/tc-second.yaml' },
      ],
      budget,
      now: FIXED_NOW,
      createDriver: () => {
        clock = 2000;
        return passingDriver();
      },
    });
    expect(result.status).toBe('blocked');
    expect(result.cases).toHaveLength(1);
    expect(result.skipped_cases).toHaveLength(1);
    expect(result.skipped_cases[0]?.reason).toContain('time_budget_exceeded');
    expect(result.blockers[0]?.reason_code).toBe('time_budget_exceeded');
    expect(result.budget.seconds.used).toBeGreaterThanOrEqual(2);
  });

  it('用例预算耗尽时跳过后续用例并阻塞任务', async () => {
    const project = createTestProject();
    const budget = new TaskBudget({ limits: { max_cases: 1 }, now: () => 0 });
    const result = await executeTask({
      taskId: 'task-case-budget',
      project,
      cases: [
        { definition: passCase('tc-one'), caseFile: 'cases/tc-one.yaml' },
        { definition: passCase('tc-two'), caseFile: 'cases/tc-two.yaml' },
      ],
      budget,
      driver: passingDriver(),
      now: FIXED_NOW,
    });
    expect(result.status).toBe('blocked');
    expect(result.cases).toHaveLength(1);
    expect(result.skipped_cases).toHaveLength(1);
    expect(result.blockers[0]?.reason_code).toBe('case_budget_exceeded');
  });

  it('瞬态只读失败按 case_retries 重试并成功；断言失败不重试', async () => {
    const project = createTestProject();
    let calls = 0;
    const retryDefinition = passCase('tc-retry');
    retryDefinition.steps = [
      { id: 'open', action: 'goto', path: '/app' },
      ...retryDefinition.steps,
    ];
    const retried = await executeTask({
      taskId: 'task-retry',
      project,
      cases: [{ definition: retryDefinition, caseFile: 'cases/tc-retry.yaml' }],
      retry: { case_retries: 1 },
      now: FIXED_NOW,
      createDriver: () => {
        calls += 1;
        if (calls === 1) {
          return new FakeCaseDriver({
            gotoError: blockedEnvironmentError('navigation_timeout', '导航超时'),
            queries: { '#ok': { visible: true, text: 'ok', count: 1 } },
          });
        }
        return passingDriver();
      },
    });
    expect(calls).toBe(2);
    expect(retried.cases[0]?.attempts).toBe(2);
    expect(retried.cases[0]?.retried).toBe(true);
    expect(retried.cases[0]?.run.status).toBe('passed');

    const assertRetryDefinition = passCase('tc-assert-no-retry');
    assertRetryDefinition.steps = [
      { id: 'goto-ok', action: 'goto', path: '/app' },
      ...assertRetryDefinition.steps,
    ];
    let assertCalls = 0;
    const assertionFailed = await executeTask({
      taskId: 'task-no-retry',
      project,
      cases: [{ definition: assertRetryDefinition, caseFile: 'cases/tc-no-retry.yaml' }],
      retry: { case_retries: 2 },
      now: FIXED_NOW,
      createDriver: () => {
        assertCalls += 1;
        return new FakeCaseDriver({
          queries: { '#ok': { visible: false, text: '', count: 0 } },
        });
      },
    });
    expect(assertCalls).toBe(1);
    expect(assertionFailed.cases[0]?.attempts).toBe(1);
    expect(assertionFailed.cases[0]?.retried).toBe(false);
    expect(assertionFailed.cases[0]?.run.status).toBe('failed');
  });

  it('step_retries 对只读瞬态步骤生效，耗尽后如实阻塞', async () => {
    class GotoFlakyDriver extends FakeCaseDriver {
      gotoCalls = 0;
      constructor(private readonly failures: number) {
        super({ queries: { '#ok': { visible: true, text: 'ok', count: 1 } } });
      }
      override async goto(url: string): Promise<string> {
        this.gotoCalls += 1;
        if (this.gotoCalls <= this.failures) {
          throw blockedEnvironmentError('navigation_timeout', '导航超时');
        }
        return super.goto(url);
      }
    }
    const project = createTestProject();
    const definition = passCase('tc-step-retry');
    definition.steps = [{ id: 'open', action: 'goto', path: '/app' }, ...definition.steps];
    let created = 0;
    const drivers: GotoFlakyDriver[] = [];
    const result = await executeTask({
      taskId: 'task-step-retry',
      project,
      cases: [{ definition, caseFile: 'cases/tc-step-retry.yaml' }],
      retry: { step_retries: 2, case_retries: 0 },
      now: FIXED_NOW,
      createDriver: () => {
        created += 1;
        const driver = new GotoFlakyDriver(1);
        drivers.push(driver);
        return driver;
      },
    });
    expect(result.status).toBe('completed');
    expect(created).toBe(1);
    expect(drivers[0]?.gotoCalls).toBe(2);
    expect(result.cases[0]?.attempts).toBe(1);
    expect(result.cases[0]?.run.status).toBe('passed');

    let exhaustedDriver: GotoFlakyDriver | undefined;
    const exhaustedDefinition = passCase('tc-step-retry-exhausted');
    exhaustedDefinition.steps = [
      { id: 'open', action: 'goto', path: '/app' },
      ...exhaustedDefinition.steps,
    ];
    const exhausted = await executeTask({
      taskId: 'task-step-retry-exhausted',
      project,
      cases: [{ definition: exhaustedDefinition, caseFile: 'cases/tc.yaml' }],
      retry: { step_retries: 2, case_retries: 0 },
      now: FIXED_NOW,
      createDriver: () => {
        exhaustedDriver = new GotoFlakyDriver(99);
        return exhaustedDriver;
      },
    });
    expect(exhaustedDriver?.gotoCalls).toBe(3);
    expect(exhausted.cases[0]?.run.status).toBe('blocked');
  });

  it('默认严格门禁：需求驱动且无预期项不得判 pass；显式 lenient 由判定兜底', async () => {
    const project = createTestProject();
    const definition: TaskCaseDefinition = {
      id: 'tc-requirement-only',
      title: '需求驱动用例',
      read_only: true,
      requirement_ids: ['AC-1'],
      expected_items: [],
      evidence_plan: { items: [] },
      steps: [
        {
          id: 'check',
          action: 'expect_visible',
          selector: '#ok',
          evidence: { types: ['dom'], on: 'always' },
        },
      ],
    };
    const strict = await executeTask({
      taskId: 'task-strict-default',
      project,
      cases: [{ definition, caseFile: 'cases/tc-req.yaml' }],
      driver: passingDriver(),
      now: FIXED_NOW,
    });
    const strictCase = strict.cases[0]!;
    expect(strictCase.run.status).toBe('blocked');
    expect(strictCase.run.blockers.some((blocker) => blocker.reason_code === 'expected_items_missing')).toBe(true);
    const strictVerdict = judgeCase({
      taskId: 'task-strict-default',
      caseDefinition: strictCase.case_definition,
      run: strictCase.run,
    });
    expect(strictVerdict.status).toBe('blocked');
    expect(strictVerdict.status).not.toBe('pass');

    const lenient = await executeTask({
      taskId: 'task-lenient',
      project,
      cases: [{ definition, caseFile: 'cases/tc-req.yaml' }],
      driver: passingDriver(),
      now: FIXED_NOW,
      strictRun: false,
    });
    const lenientCase = lenient.cases[0]!;
    expect(lenientCase.run.status).toBe('passed');
    const lenientVerdict = judgeCase({
      taskId: 'task-lenient',
      caseDefinition: lenientCase.case_definition,
      run: lenientCase.run,
    });
    expect(lenientVerdict.status).toBe('unverified');
    expect(lenientVerdict.reason_code).toBe('expected_item_uncovered');
  });

  it('createDriver 创建的驱动按用例与重试尝试释放，调用方提供的驱动不被释放', async () => {
    const project = createTestProject();
    class ClosableDriver extends FakeCaseDriver {
      closed = 0;
      close(): void {
        this.closed += 1;
      }
    }
    class DisposableDriver extends FakeCaseDriver {
      disposed = false;
      dispose(): void {
        this.disposed = true;
      }
    }
    const created: ClosableDriver[] = [];
    await executeTask({
      taskId: 'task-dispose',
      project,
      cases: [{ definition: passCase('tc-dispose'), caseFile: 'cases/tc.yaml' }],
      now: FIXED_NOW,
      createDriver: () => {
        const driver = new ClosableDriver({
          queries: { '#ok': { visible: true, text: 'ok', count: 1 } },
        });
        created.push(driver);
        return driver;
      },
    });
    expect(created[0]?.closed).toBe(1);

    const disposable = new DisposableDriver({
      queries: { '#ok': { visible: true, text: 'ok', count: 1 } },
    });
    await executeTask({
      taskId: 'task-dispose-method',
      project,
      cases: [{ definition: passCase('tc-dispose-method'), caseFile: 'cases/tc.yaml' }],
      now: FIXED_NOW,
      createDriver: () => disposable,
    });
    expect(disposable.disposed).toBe(true);

    class RetryClosableDriver extends FakeCaseDriver {
      closed = 0;
      constructor(private readonly failGoto: boolean) {
        super({ queries: { '#ok': { visible: true, text: 'ok', count: 1 } } });
      }
      override async goto(url: string): Promise<string> {
        if (this.failGoto) {
          throw blockedEnvironmentError('navigation_timeout', '导航超时');
        }
        return super.goto(url);
      }
      close(): void {
        this.closed += 1;
      }
    }
    const retryDefinition = passCase('tc-dispose-retry');
    retryDefinition.steps = [{ id: 'open', action: 'goto', path: '/app' }, ...retryDefinition.steps];
    const retryDrivers: RetryClosableDriver[] = [];
    await executeTask({
      taskId: 'task-dispose-retry',
      project,
      cases: [{ definition: retryDefinition, caseFile: 'cases/tc.yaml' }],
      retry: { case_retries: 1 },
      now: FIXED_NOW,
      createDriver: () => {
        const driver = new RetryClosableDriver(retryDrivers.length === 0);
        retryDrivers.push(driver);
        return driver;
      },
    });
    expect(retryDrivers).toHaveLength(2);
    expect(retryDrivers.every((driver) => driver.closed === 1)).toBe(true);

    const external = new ClosableDriver({
      queries: { '#ok': { visible: true, text: 'ok', count: 1 } },
    });
    await executeTask({
      taskId: 'task-external-driver',
      project,
      cases: [{ definition: passCase('tc-external'), caseFile: 'cases/tc.yaml' }],
      driver: external,
      now: FIXED_NOW,
    });
    expect(external.closed).toBe(0);

    const hooked: ClosableDriver[] = [];
    await executeTask({
      taskId: 'task-dispose-hook',
      project,
      cases: [{ definition: passCase('tc-dispose-hook'), caseFile: 'cases/tc.yaml' }],
      now: FIXED_NOW,
      createDriver: () => {
        const driver = new ClosableDriver({
          queries: { '#ok': { visible: true, text: 'ok', count: 1 } },
        });
        hooked.push(driver);
        return driver;
      },
      disposeDriver: (driver) => {
        hooked.push(driver as ClosableDriver);
      },
    });
    expect(hooked).toHaveLength(2);
    expect(hooked[0]).toBe(hooked[1]);
    expect(hooked[0]?.closed).toBe(0);

    class ThrowingCloseDriver extends FakeCaseDriver {
      close(): void {
        throw new Error('close failed');
      }
    }
    const stillCompleted = await executeTask({
      taskId: 'task-dispose-throw',
      project,
      cases: [{ definition: passCase('tc-dispose-throw'), caseFile: 'cases/tc.yaml' }],
      now: FIXED_NOW,
      createDriver: () =>
        new ThrowingCloseDriver({
          queries: { '#ok': { visible: true, text: 'ok', count: 1 } },
        }),
    });
    expect(stillCompleted.cases[0]?.run.status).toBe('passed');
  });

  it('isWriteCaseDefinition 与预检结果构造器覆盖各类写声明', () => {
    expect(isWriteCaseDefinition(passCase('tc-ro'))).toBe(false);
    expect(isWriteCaseDefinition({ ...passCase('tc-w1'), write: true })).toBe(true);
    expect(isWriteCaseDefinition({ ...passCase('tc-w2'), read_only: false, phase: 2 })).toBe(true);
    expect(isWriteCaseDefinition({ ...passCase('tc-w3'), read_only: false })).toBe(true);
    expect(
      isWriteCaseDefinition({
        ...passCase('tc-w4'),
        steps: [{ id: 'fill', action: 'fill', write: true }],
      }),
    ).toBe(true);

    const project = createTestProject();
    const preflight = buildPreflightBlockedRunResult({
      project,
      definition: passCase('tc-preflight'),
      caseFile: 'cases/tc-preflight.yaml',
      runId: 'run-preflight',
      reason: { kind: 'write_approval_required' },
      startedAt: '2026-12-25T06:00:00.000Z',
    });
    expect(preflight.started_at).toBe('2026-12-25T06:00:00.000Z');
    expect(preflight.finished_at).toBe('2026-12-25T06:00:00.000Z');
    expect(preflight.status).toBe('blocked');
    expect(preflight.blockers[0]?.reason_code).toBe('write_approval_required');
  });

  it('onCaseExecuted 抛错向上传播；账本文件持久化可加载', async () => {
    const project = createTestProject();
    await expect(
      executeTask({
        taskId: 'task-hook',
        project,
        cases: [{ definition: passCase('tc-hook'), caseFile: 'cases/tc-hook.yaml' }],
        driver: passingDriver(),
        now: FIXED_NOW,
        onCaseExecuted: () => {
          throw new Error('钩子失败');
        },
      }),
    ).rejects.toThrow('钩子失败');

    const dir = tempDir('aitest-task-ledger-');
    try {
      const ledgerFile = path.join(dir, 'ledger.json');
      const result = await executeTask({
        taskId: 'task-ledger',
        project: createTestProject(),
        cases: [{ definition: passCase('tc-ledger'), caseFile: 'cases/tc-ledger.yaml' }],
        driver: passingDriver(),
        now: FIXED_NOW,
        ledgerFile,
      });
      expect(result.status).toBe('completed');
      const loaded = CleanupLedger.load(ledgerFile);
      expect(loaded?.snapshot()).toEqual(result.ledger);
    } finally {
      cleanup(dir);
    }
  });
});

describe('executeTask 步骤重试计数（用于 task.json.retries.step 落账）', () => {
  it('记录用例级与任务级只读步骤重试次数，未重试时为 0', async () => {
    const project = createTestProject();
    const plain = await executeTask({
      taskId: 'task-step-count-zero',
      project,
      cases: [{ definition: passCase('tc-zero'), caseFile: 'cases/tc-zero.yaml' }],
      driver: passingDriver(),
      now: FIXED_NOW,
    });
    expect(plain.cases[0]?.step_retries_used).toBe(0);
    expect(plain.step_retries_used).toBe(0);

    class FlakyGotoDriver extends FakeCaseDriver {
      gotoCount = 0;
      constructor(private readonly failures: number) {
        super({ queries: { '#ok': { visible: true, text: 'ok', count: 1 } } });
      }
      override async goto(url: string): Promise<string> {
        this.gotoCount += 1;
        if (this.gotoCount <= this.failures) {
          throw blockedEnvironmentError('navigation_timeout', '导航超时');
        }
        return super.goto(url);
      }
    }

    const flakyDefinition = passCase('tc-step-count');
    flakyDefinition.steps = [{ id: 'open', action: 'goto', path: '/app' }, ...flakyDefinition.steps];
    let flakyDriver: FlakyGotoDriver | undefined;
    const retried = await executeTask({
      taskId: 'task-step-count',
      project,
      cases: [{ definition: flakyDefinition, caseFile: 'cases/tc-step-count.yaml' }],
      retry: { step_retries: 2, case_retries: 0 },
      now: FIXED_NOW,
      createDriver: () => {
        flakyDriver = new FlakyGotoDriver(1);
        return flakyDriver;
      },
    });
    expect(flakyDriver?.gotoCount).toBe(2);
    expect(retried.cases[0]?.run.status).toBe('passed');
    expect(retried.cases[0]?.step_retries_used).toBe(1);
    expect(retried.step_retries_used).toBe(1);

    const exhaustedDefinition = passCase('tc-step-count-exhausted');
    exhaustedDefinition.steps = [{ id: 'open', action: 'goto', path: '/app' }, ...exhaustedDefinition.steps];
    const exhausted = await executeTask({
      taskId: 'task-step-count-exhausted',
      project,
      cases: [{ definition: exhaustedDefinition, caseFile: 'cases/tc-exhausted.yaml' }],
      retry: { step_retries: 2, case_retries: 0 },
      now: FIXED_NOW,
      createDriver: () => new FlakyGotoDriver(99),
    });
    expect(exhausted.cases[0]?.run.status).toBe('blocked');
    expect(exhausted.cases[0]?.step_retries_used).toBe(2);
    expect(exhausted.step_retries_used).toBe(2);
  });

  it('写计划工厂拿到运行上下文并返回编译失败时按原因码生成预检阻塞', async () => {
    const project = writableProject();
    const contexts: Array<Record<string, unknown>> = [];
    const approval = {
      schema: 'aitest/write-approval@1' as const,
      task_id: 'task-compile-0',
      capability_ids: ['items.create'],
      scopes: ['data'],
      environment: 'demo-test',
      approval_ref: 'ref-1',
      approved_by: 'tester',
      approved_at: '2026-12-26T10:00:00.000Z',
      irreversible: false,
      write_policy_hash: 'hash',
    };
    const environment = project.data.environments[0]!;
    const cases: Array<{
      reasonCode: 'case_static_invalid' | 'capability_missing' | 'out_of_phase_write' | 'write_approval_required';
      details?: Record<string, unknown>;
      message: string;
      expectedCode: string;
      expectedReason: string;
    }> = [
      {
        reasonCode: 'case_static_invalid',
        message: '步骤缺少 handle',
        expectedCode: 'BLOCKED',
        expectedReason: 'case_static_invalid',
      },
      {
        reasonCode: 'capability_missing',
        details: { capability: 'items.create' },
        message: '能力不可用',
        expectedCode: 'CAPABILITY_MISSING',
        expectedReason: 'capability_missing:items.create',
      },
      {
        reasonCode: 'capability_missing',
        message: '能力不可用（未附带能力标识）',
        expectedCode: 'CAPABILITY_MISSING',
        expectedReason: 'capability_missing',
      },
      {
        reasonCode: 'out_of_phase_write',
        message: '阶段外写',
        expectedCode: 'OUT_OF_PHASE_WRITE',
        expectedReason: 'out_of_phase_write',
      },
      {
        reasonCode: 'write_approval_required',
        message: '缺少审批',
        expectedCode: 'WRITE_APPROVAL_REQUIRED',
        expectedReason: 'write_approval_required',
      },
    ];
    for (const [index, item] of cases.entries()) {
      const result = await executeTask({
        taskId: `task-compile-${index}`,
        project,
        cases: [{ definition: writeCase(`tc-${index}`), caseFile: 'cases/tc.yaml' }],
        mode: 'full',
        now: FIXED_NOW,
        approval,
        environment,
        writePlanFor: (_definition, caseIndex, context) => {
          contexts.push({ caseIndex, ...context });
          return {
            ok: false as const,
            reasonCode: item.reasonCode,
            message: item.message,
            ...(item.details ? { details: item.details } : {}),
          };
        },
      });
      const executed = result.cases[0]!;
      expect(executed.route).toBe('preflight');
      expect(executed.run.status).toBe('blocked');
      expect(executed.run.blockers[0]).toMatchObject({
        code: item.expectedCode,
        category: 'tool',
        reason_code: item.expectedReason,
      });
      expect(executed.run.steps[0]?.action).toBe('preflight');
    }
    expect(contexts[0]).toMatchObject({
      caseIndex: 0,
      runId: expect.any(String),
      project,
      approval,
      environment,
    });
    expect(contexts[0]?.definition).toBeDefined();
    expect(contexts[0]?.audit).toBeDefined();
  });

  it('写计划执行的 dispose 会被调用，抛错不影响用例结果', async () => {
    const project = writableProject();
    const driver = new FakeWriteDriver(memoryHandler({ items: new Map() }));
    const calls: string[] = [];
    const result = await executeTask({
      taskId: 'task-write-dispose',
      project,
      cases: [{ definition: writeCase('tc-wd'), caseFile: 'cases/tc.yaml' }],
      mode: 'full',
      now: FIXED_NOW,
      writePlanFor: () => ({
        ...planExecution(project, driver),
        dispose: () => {
          calls.push('sync');
        },
      }),
    });
    expect(result.status).toBe('completed');
    expect(calls).toEqual(['sync']);

    const throwing = await executeTask({
      taskId: 'task-write-dispose-throw',
      project,
      cases: [{ definition: writeCase('tc-wdt'), caseFile: 'cases/tc.yaml' }],
      mode: 'full',
      now: FIXED_NOW,
      writePlanFor: () => ({
        ...planExecution(project, new FakeWriteDriver(memoryHandler({ items: new Map() }))),
        dispose: async () => {
          throw new Error('dispose failed');
        },
      }),
    });
    expect(throwing.status).toBe('completed');
    expect(throwing.cases[0]?.run.status).toBe('passed');
  });

  it('写预算跳过与写锁占用路径都释放写会话', async () => {
    const project = writableProject();
    const driver = new FakeWriteDriver(memoryHandler({ items: new Map() }));
    let budgetDisposed = 0;
    const budgetResult = await executeTask({
      taskId: 'task-dispose-budget',
      project,
      cases: [{ definition: writeCase('tc-db'), caseFile: 'cases/tc.yaml' }],
      mode: 'full',
      budget: new TaskBudget({ limits: { max_writes: 0 }, now: () => 0 }),
      now: FIXED_NOW,
      writePlanFor: () => ({
        ...planExecution(project, driver),
        dispose: () => {
          budgetDisposed += 1;
        },
      }),
    });
    expect(budgetResult.status).toBe('blocked');
    expect(budgetDisposed).toBe(1);

    const lockProject = writableProject();
    const lockDir = path.join(lockProject.dir, 'knowledge', 'state');
    fs.mkdirSync(lockDir, { recursive: true });
    fs.writeFileSync(
      path.join(lockDir, 'write.lock'),
      JSON.stringify({ pid: process.pid, run_id: 'other-run', at: new Date().toISOString() }),
      'utf8',
    );
    let lockDisposed = 0;
    const lockResult = await executeTask({
      taskId: 'task-dispose-lock',
      project: lockProject,
      cases: [{ definition: writeCase('tc-dl'), caseFile: 'cases/tc.yaml' }],
      mode: 'full',
      now: FIXED_NOW,
      writePlanFor: () => ({
        ...planExecution(lockProject, new FakeWriteDriver(memoryHandler({ items: new Map() }))),
        dispose: () => {
          lockDisposed += 1;
        },
      }),
    });
    expect(lockDisposed).toBe(1);
    expect(lockResult.cases[0]?.run.status).toBe('blocked');
  });

  it('shouldCancel 透传到写计划执行器并在步骤边界返回 blocked:tool', async () => {
    const project = writableProject();
    const driver = new FakeWriteDriver(memoryHandler({ items: new Map() }));
    const result = await executeTask({
      taskId: 'task-write-cancel',
      project,
      cases: [{ definition: writeCase('tc-wc'), caseFile: 'cases/tc.yaml' }],
      mode: 'full',
      now: FIXED_NOW,
      shouldCancel: () => true,
      writePlanFor: () => planExecution(project, driver),
    });
    const executed = result.cases[0]!;
    expect(executed.run.status).toBe('blocked');
    expect(executed.run.blockers.some((blocker) => blocker.code === 'blocked:tool')).toBe(true);
  });
});
