import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
  buildTraceability,
  caseDirs,
  checkCase,
  caseRequirementIds,
  confirmCase,
  listCases,
  loadConfirmation,
  resolveCase,
  validateCaseId,
  verifyRunGate,
} from '../../src/core/caseWorkflow.js';
import { KnowledgeStore } from '../../src/core/kb.js';
import { addRequirement } from '../../src/core/requirements.js';
import { loadCaseFile, runCase } from '../../src/core/caseRunner.js';
import type { RunResult } from '../../src/types.js';
import { FakeCaseDriver, cleanup, createTestProject, tempDir } from '../helpers.js';

const dirs: string[] = [];

function setup(): { project: ReturnType<typeof createTestProject>; kbId: string } {
  const project = createTestProject();
  dirs.push(project.dir);
  addRequirement({ project, content: '# 需求\n\n列表可见。', id: 'REQ-1', title: '列表' });
  const upserted = new KnowledgeStore(project).upsert({
    id: 'page-list',
    type: 'page',
    title: '列表面',
    status: 'confirmed',
  });
  return { project, kbId: upserted.entry.id };
}

function writeCase(
  project: ReturnType<typeof createTestProject>,
  name: string,
  body: string,
  location: 'draft' | 'confirmed' | 'root' = 'draft',
): string {
  const dirs = caseDirs(project);
  const dir = location === 'draft' ? dirs.draft : location === 'confirmed' ? dirs.confirmed : dirs.root;
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${name}.yaml`);
  fs.writeFileSync(file, body, 'utf8');
  return file;
}

const validCase = (kbId: string): string => `schema: aitest/case@1
id: REQ-1-list
title: 列表可见
read_only: true
requirement_ids: [REQ-1]
knowledge_refs: [${kbId}]
expected_items:
  - id: e-list
    description: 列表可见
steps:
  - id: visible
    action: expect_visible
    selector: '#list'
    covers: [e-list]
    requirement_ids: [REQ-1]
    knowledge_refs: [${kbId}]
  - id: capture
    action: screenshot
    name: list
`;

afterEach(() => {
  while (dirs.length > 0) {
    cleanup(dirs.pop() as string);
  }
});

describe('case 校验与需求/知识关联', () => {
  it('合法用例通过检查', () => {
    const { project, kbId } = setup();
    const file = writeCase(project, 'REQ-1-list', validCase(kbId));
    const definition = loadCaseFile(file);
    const check = checkCase(project, definition);
    expect(check.errors).toHaveLength(0);
    expect(check.warnings.some((item) => item.code === 'STEP_WITHOUT_EXPECTATION')).toBe(false);
  });

  it('识别未知需求、未知知识与缺少断言', () => {
    const { project } = setup();
    const file = writeCase(
      project,
      'bad',
      `id: bad-case
title: 坏用例
requirement_ids: [REQ-404]
knowledge_refs: [page-404]
steps:
  - id: go
    action: goto
    path: /login
    requirement_ids: [REQ-405]
    knowledge_refs: [page-405]
`,
    );
    const check = checkCase(project, loadCaseFile(file));
    const codes = check.errors.map((item) => item.code);
    expect(codes).toContain('REQUIREMENT_NOT_FOUND');
    expect(codes).toContain('KNOWLEDGE_NOT_FOUND');
    expect(codes).toContain('ASSERTION_MISSING');
    expect(check.errors.length).toBeGreaterThanOrEqual(4);
  });

  it('生成用例引用输入来源引用时只给出警告不阻断确认', () => {
    const { project } = setup();
    const file = writeCase(
      project,
      'generated-source-ref',
      `id: generated-source-ref
title: 生成用例来源引用
requirement_ids: [req:mat-001#F1.4]
source:
  kind: generated
  generator: aitest-brain
  prompt_version: brain.v1
steps:
  - id: go
    action: goto
    path: /login
    requirement_ids: [req:mat-001#selectors]
  - id: check
    action: expect_url
    contains: /login
`,
    );
    const definition = loadCaseFile(file);
    definition.source = {
      kind: 'generated',
      generator: 'aitest-brain',
      prompt_version: 'brain.v1',
    };
    const check = checkCase(project, definition);
    expect(check.errors.some((item) => item.code === 'REQUIREMENT_NOT_FOUND')).toBe(false);
    expect(check.warnings.filter((item) => item.code === 'REQUIREMENT_SOURCE_REF')).toHaveLength(2);
  });

  it('未关联需求的独立用例只给出警告', () => {
    const { project } = setup();
    const file = writeCase(
      project,
      'standalone',
      `id: standalone-case
title: 独立用例
steps:
  - id: go
    action: goto
    path: /login
`,
    );
    const check = checkCase(project, loadCaseFile(file));
    expect(check.errors).toHaveLength(0);
    expect(check.warnings.some((item) => item.code === 'REQUIREMENT_LINK_ABSENT')).toBe(true);
    const strict = checkCase(project, loadCaseFile(file), { requireRequirementLink: true });
    expect(strict.errors.some((item) => item.code === 'REQUIREMENT_LINK_MISSING')).toBe(true);
  });

  it('严格模式要求至少一个有效断言或回读（步骤级回读也算）', () => {
    const { project } = setup();
    const noExpectation = writeCase(
      project,
      'no-expectation',
      `id: no-expectation
title: 无观测用例
steps:
  - id: go
    action: goto
    path: /login
  - id: shot
    action: screenshot
    name: landing
`,
    );
    const strict = checkCase(project, loadCaseFile(noExpectation), { requireAssertion: true });
    expect(strict.errors.map((item) => item.code)).toContain('ASSERTION_MISSING');

    const withReadback = writeCase(
      project,
      'step-readback',
      `id: step-readback
title: 步骤级回读
steps:
  - id: go
    action: goto
    path: /login
    readback:
      url_contains: /login
  - id: shot
    action: screenshot
    name: landing
`,
    );
    expect(
      checkCase(project, loadCaseFile(withReadback), { requireAssertion: true }).errors,
    ).toHaveLength(0);
  });
});

describe('人工确认门禁', () => {
  it('确认草稿后移动到 confirmed 并记录确认人与哈希', () => {
    const { project, kbId } = setup();
    const file = writeCase(project, 'REQ-1-list', validCase(kbId));
    const result = confirmCase({ project, reference: file, by: 'tester' });
    expect(result.already).toBe(false);
    expect(fs.existsSync(file)).toBe(false);
    expect(fs.existsSync(result.file)).toBe(true);
    expect(result.confirmation.confirmed_by).toBe('tester');
    expect(result.confirmation.requirement_ids).toEqual(['REQ-1']);
    expect(result.confirmation.case_sha256).toHaveLength(64);
    const record = loadConfirmation(project, 'REQ-1-list');
    expect(record?.case_file).toBe('cases/confirmed/REQ-1-list.yaml');
  });

  it('仅步骤级需求关联的用例同样受确认门禁约束', () => {
    const { project } = setup();
    const stepOnlyBody = `id: step-level-only
title: 仅步骤级关联
expected_items:
  - id: e-list
    description: 列表可见
steps:
  - id: open
    action: goto
    path: /login
    requirement_ids: [REQ-1]
  - id: visible
    action: expect_visible
    selector: '#list'
    covers: [e-list]
    requirement_ids: [REQ-1]
`;
    const draft = writeCase(project, 'step-level-only', stepOnlyBody);
    const definition = loadCaseFile(draft);
    expect(caseRequirementIds(definition)).toEqual(['REQ-1']);
    expect(
      checkCase(project, definition, { requireRequirementLink: true }).errors.some(
        (item) => item.code === 'REQUIREMENT_LINK_MISSING',
      ),
    ).toBe(false);
    expect(checkCase(project, definition).errors).toHaveLength(0);

    const confirmed = writeCase(project, 'step-level-only', stepOnlyBody, 'confirmed');
    expect(() => verifyRunGate(project, resolveCase(project, confirmed))).toThrow(/尚未确认/);

    const result = confirmCase({ project, reference: draft, by: 'tester' });
    expect(result.confirmation.requirement_ids).toEqual(['REQ-1']);
    expect(verifyRunGate(project, resolveCase(project, result.relative)).required).toBe(true);
    expect(listCases(project).find((item) => item.id === 'step-level-only')?.requirement_ids).toEqual([
      'REQ-1',
    ]);
  });

  it('重复确认幂等，内容变化后重新确认生成新记录', () => {
    const { project, kbId } = setup();
    const file = writeCase(project, 'REQ-1-list', validCase(kbId));
    const first = confirmCase({ project, reference: file, by: 'tester' });
    const again = confirmCase({ project, reference: first.file, by: 'tester' });
    expect(again.already).toBe(true);
    expect(again.confirmation.confirmed_at).toBe(first.confirmation.confirmed_at);
    fs.appendFileSync(first.file, '\n# changed\n', 'utf8');
    const redo = confirmCase({ project, reference: first.file, by: 'reviewer' });
    expect(redo.already).toBe(false);
    expect(redo.confirmation.confirmed_by).toBe('reviewer');
    expect(redo.confirmation.case_sha256).not.toBe(first.confirmation.case_sha256);
  });

  it('拒绝缺少需求关联或断言的用例', () => {
    const { project } = setup();
    const noLink = writeCase(
      project,
      'no-link',
      'id: no-link\ntitle: 无关联\nsteps:\n  - id: go\n    action: goto\n    path: /login\n',
    );
    expect(() => confirmCase({ project, reference: noLink, by: 'tester' })).toThrow(
      /不符合确认条件/,
    );
    const noAssert = writeCase(
      project,
      'no-assert',
      'id: no-assert\ntitle: 无断言\nrequirement_ids: [REQ-1]\nsteps:\n  - id: go\n    action: goto\n    path: /login\n',
    );
    expect(() => confirmCase({ project, reference: noAssert, by: 'tester' })).toThrow(
      /不符合确认条件/,
    );
    expect(() => confirmCase({ project, reference: noAssert, by: '  ' })).toThrow(/确认人不能为空/);
  });

  it('外部用例可直接确认，不强制需求关联', () => {
    const { project } = setup();
    const file = writeCase(
      project,
      'external-case',
      `id: external-case
title: 外部用例
steps:
  - id: visible
    action: expect_visible
    selector: '#list'
`,
    );
    const confirmed = confirmCase({ project, reference: file, by: 'tester' });
    expect(confirmed.confirmation.requirement_ids).toEqual([]);
    expect(confirmed.confirmation.case_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(verifyRunGate(project, resolveCase(project, confirmed.relative))).toMatchObject({
      required: true,
      confirmation: { case_id: 'external-case' },
    });
  });

  it('缺 expected_items 的需求用例允许确认，由运行期门禁给出结构化 blocked', () => {
    const { project } = setup();
    const file = writeCase(
      project,
      'REQ-1-no-expected',
      `id: REQ-1-no-expected
title: 缺预期
requirement_ids: [REQ-1]
steps:
  - id: visible
    action: expect_visible
    selector: '#list'
`,
    );
    const confirmed = confirmCase({ project, reference: file, by: 'tester' });
    expect(confirmed.confirmation.requirement_ids).toEqual(['REQ-1']);
    expect(verifyRunGate(project, resolveCase(project, confirmed.relative)).required).toBe(true);
  });

  it('确认后追溯记录文件哈希与解析哈希并标记校验通过', () => {
    const { project } = setup();
    const file = writeCase(
      project,
      'external-trace',
      `id: external-trace
title: 外部追溯
steps:
  - id: visible
    action: expect_visible
    selector: '#list'
`,
    );
    const confirmed = confirmCase({ project, reference: file, by: 'tester' });
    const definition = loadCaseFile(confirmed.file);
    const trace = buildTraceability(
      project,
      definition,
      confirmed.relative,
      {
        run_id: 'r1',
        kind: 'case',
        project: 'demo',
        started_at: '2026-01-01T00:00:00.000Z',
        finished_at: '2026-01-01T00:00:01.000Z',
        status: 'passed',
        summary: { total: 0, passed: 0, failed: 0, blocked: 0 },
        steps: [],
        blockers: [],
        evidence_dir: '',
        audit_file: '',
      },
      confirmed.confirmation,
    );
    expect(trace.case.file_sha256).toBe(confirmed.confirmation.case_sha256);
    expect(trace.case.case_hash).toBe(confirmed.confirmation.case_hash);
    expect(trace.case.hash_verified).toBe(true);
  });

  it('确认→运行门禁→运行 全链路：缺预期项的需求用例产出结构化 blocked', async () => {
    const { project } = setup();
    const file = writeCase(
      project,
      'REQ-1-chain',
      `id: REQ-1-chain
title: 确认运行链路
requirement_ids: [REQ-1]
steps:
  - id: visible
    action: expect_visible
    selector: '#list'
`,
    );
    const confirmed = confirmCase({ project, reference: file, by: 'tester' });
    const resolved = resolveCase(project, confirmed.relative);
    expect(verifyRunGate(project, resolved).required).toBe(true);
    const result = await runCase({
      project,
      definition: loadCaseFile(confirmed.file),
      caseFile: confirmed.relative,
      driver: new FakeCaseDriver({
        queries: { '#list': { visible: true, text: '列表', count: 1 } },
      }),
      runId: 'run',
    });
    expect(result.status).toBe('blocked');
    expect(
      result.blockers.some(
        (item) => item.category === 'tool' && item.reason_code === 'expected_items_missing',
      ),
    ).toBe(true);
  });

  it('外部用例带预期项（无 requirements）正常执行，不被缺预期门禁阻断', async () => {
    const project = createTestProject();
    dirs.push(project.dir);
    const file = writeCase(
      project,
      'external-with-items',
      `id: external-with-items
title: 外部用例含预期
expected_items:
  - id: e-visible
    description: 列表可见
steps:
  - id: visible
    action: expect_visible
    selector: '#list'
    covers: [e-visible]
`,
    );
    const confirmed = confirmCase({ project, reference: file, by: 'tester' });
    const resolved = resolveCase(project, confirmed.relative);
    expect(verifyRunGate(project, resolved).required).toBe(true);
    const result = await runCase({
      project,
      definition: loadCaseFile(confirmed.file),
      caseFile: confirmed.relative,
      driver: new FakeCaseDriver({
        queries: { '#list': { visible: true, text: '列表', count: 1 } },
      }),
      runId: 'run',
    });
    expect(result.status).toBe('passed');
    expect(
      result.blockers.some((item) => item.reason_code === 'expected_items_missing'),
    ).toBe(false);
  });

  it('解析哈希与确认记录不一致时拒绝运行', () => {
    const { project } = setup();
    const file = writeCase(
      project,
      'external-hash',
      `id: external-hash
title: 外部哈希
steps:
  - id: visible
    action: expect_visible
    selector: '#list'
`,
    );
    const confirmed = confirmCase({ project, reference: file, by: 'tester' });
    const recordFile = path.join(project.dir, 'cases', 'confirmations', 'external-hash.json');
    const record = JSON.parse(fs.readFileSync(recordFile, 'utf8')) as Record<string, unknown>;
    fs.writeFileSync(recordFile, JSON.stringify({ ...record, case_hash: 'f'.repeat(64) }), 'utf8');
    expect(() => verifyRunGate(project, resolveCase(project, confirmed.relative))).toThrow(
      /解析内容与确认记录不一致/,
    );
  });

  it('执行门禁：草稿、未确认、确认后修改均拒绝，独立用例放行', () => {
    const { project, kbId } = setup();
    const draft = writeCase(project, 'REQ-1-list', validCase(kbId));
    expect(() => verifyRunGate(project, resolveCase(project, draft))).toThrow(/仍是草稿/);
    const moved = confirmCase({ project, reference: draft, by: 'tester' });
    expect(verifyRunGate(project, resolveCase(project, moved.relative)).required).toBe(true);
    fs.appendFileSync(moved.file, '\n# tampered\n', 'utf8');
    expect(() => verifyRunGate(project, resolveCase(project, moved.relative))).toThrow(
      /确认后被修改/,
    );

    const standalone = writeCase(
      project,
      'standalone',
      'id: standalone\ntitle: 独立\nsteps:\n  - id: go\n    action: goto\n    path: /login\n',
      'root',
    );
    expect(verifyRunGate(project, resolveCase(project, standalone)).required).toBe(false);
  });

  it('非法确认记录与未确认、错配的确认均阻止执行', () => {
    const { project, kbId } = setup();
    const file = writeCase(project, 'REQ-1-list', validCase(kbId));
    const confirmed = confirmCase({ project, reference: file, by: 'tester' });
    expect(() => validateCaseId('bad/id')).toThrow(/用例 id 不合法/);
    expect(() => validateCaseId('')).toThrow(/用例 id 不合法/);

    const recordFile = path.join(project.dir, 'cases', 'confirmations', 'REQ-1-list.json');
    fs.writeFileSync(recordFile, JSON.stringify({ schema: 'other' }), 'utf8');
    expect(() => loadConfirmation(project, 'REQ-1-list')).toThrow(/schema 不正确/);

    fs.rmSync(recordFile);
    expect(() => verifyRunGate(project, resolveCase(project, confirmed.file))).toThrow(
      /尚未确认/,
    );

    const record = confirmed.confirmation;
    fs.writeFileSync(
      recordFile,
      JSON.stringify({ ...record, case_id: 'other-case' }),
      'utf8',
    );
    expect(() => verifyRunGate(project, resolveCase(project, confirmed.file))).toThrow(
      /确认记录与用例不匹配/,
    );
  });

  it('独立用例确认后复制到 confirmed，不删除原文件', () => {
    const { project, kbId } = setup();
    const standalone = writeCase(
      project,
      'REQ-1-standalone',
      `id: REQ-1-standalone
title: 独立需求用例
requirement_ids: [REQ-1]
expected_items:
  - id: e-list
    description: 列表可见
steps:
  - id: visible
    action: expect_visible
    selector: '#list'
    covers: [e-list]
    knowledge_refs: [${kbId}]
`,
      'root',
    );
    const result = confirmCase({ project, reference: standalone, by: 'tester' });
    expect(fs.existsSync(standalone)).toBe(true);
    expect(fs.existsSync(result.file)).toBe(true);
    expect(result.confirmation.source_file).toBe('cases/REQ-1-standalone.yaml');
  });

  it('readback 步骤视为有判定，列表跳过损坏用例文件', () => {
    const { project } = setup();
    const file = writeCase(
      project,
      'readback-case',
      `id: readback-case
title: 回读
requirement_ids: [REQ-1]
expected_items:
  - id: e-url
    description: 进入应用页
steps:
  - id: go
    action: goto
    path: /app
    covers: [e-url]
    readback:
      url_contains: /app
`,
    );
    const check = checkCase(project, loadCaseFile(file));
    expect(check.warnings.some((item) => item.code === 'STEP_WITHOUT_EXPECTATION')).toBe(false);
    fs.writeFileSync(path.join(project.dir, 'cases', 'draft', 'broken.yaml'), 'id: [\n', 'utf8');
    expect(listCases(project).length).toBe(1);
  });

  it('用例 id 可解析，缺失时给出明确错误', () => {
    const { project, kbId } = setup();
    writeCase(project, 'REQ-1-list', validCase(kbId));
    expect(resolveCase(project, 'REQ-1-list').location).toBe('draft');
    expect(() => resolveCase(project, 'missing-case')).toThrow(/未找到用例/);
  });

  it('列出草稿与已确认用例及确认状态', () => {
    const { project, kbId } = setup();
    const draftFile = writeCase(project, 'REQ-1-list', validCase(kbId));
    confirmCase({ project, reference: draftFile, by: 'tester' });
    writeCase(
      project,
      'draft-2',
      'id: draft-2\ntitle: 草稿\nrequirement_ids: [REQ-1]\nsteps:\n  - id: v\n    action: expect_visible\n    selector: "#a"\n',
    );
    const entries = listCases(project);
    expect(entries).toHaveLength(2);
    expect(entries.find((item) => item.id === 'REQ-1-list')?.confirmed).toBe(true);
    expect(entries.find((item) => item.id === 'draft-2')?.confirmed).toBe(false);
  });

  it('确认记录 source_file 在基准目录外回退为项目相对或文件名，并对既有记录幂等归一', () => {
    const { project, kbId } = setup();
    const baseDir = tempDir('aitest-source-base-');
    dirs.push(baseDir);
    const internal = writeCase(project, 'REQ-1-list', validCase(kbId));
    const fromProject = confirmCase({
      project,
      reference: internal,
      by: 'tester',
      sourceRelativeBase: baseDir,
    });
    expect(fromProject.confirmation.source_file).toBe('cases/draft/REQ-1-list.yaml');

    const externalDir = tempDir('aitest-source-external-');
    dirs.push(externalDir);
    const externalFile = path.join(externalDir, 'external.yaml');
    fs.writeFileSync(
      externalFile,
      validCase(kbId).replace('id: REQ-1-list', 'id: REQ-1-external'),
      'utf8',
    );
    const fallback = confirmCase({
      project,
      reference: externalFile,
      by: 'tester',
      sourceRelativeBase: baseDir,
    });
    expect(fallback.confirmation.source_file).toBe('external.yaml');
    expect(fallback.confirmation.source_file).not.toContain('..');

    const taskDir = path.join(project.dir, 'tasks', 'task-normalize');
    const taskDraft = path.join(taskDir, 'cases', 'draft', 'REQ-1-list.yaml');
    fs.mkdirSync(path.dirname(taskDraft), { recursive: true });
    fs.writeFileSync(taskDraft, validCase(kbId), 'utf8');
    const recordFile = path.join(
      caseDirs(project).confirmations,
      'task-normalize__REQ-1-list.json',
    );
    const first = confirmCase({
      project,
      reference: taskDraft,
      by: 'tester',
      namespace: 'task-normalize',
      sourceRelativeBase: taskDir,
    });
    expect(first.confirmation.source_file).toBe('cases/draft/REQ-1-list.yaml');
    fs.writeFileSync(
      recordFile,
      JSON.stringify({ ...first.confirmation, source_file: '../../../legacy.yaml' }),
      'utf8',
    );
    const again = confirmCase({
      project,
      reference: taskDraft,
      by: 'tester',
      namespace: 'task-normalize',
      sourceRelativeBase: taskDir,
    });
    expect(again.already).toBe(true);
    expect(again.confirmation.source_file).toBe('cases/draft/REQ-1-list.yaml');
  });

  it('列出用例时跳过任务命名空间确认副本，不与项目同 ID 用例重复', () => {
    const { project, kbId } = setup();
    const caseBody = (id: string): string => validCase(kbId).replace('id: REQ-1-list', `id: ${id}`);
    const ownDraft = writeCase(project, 'own', caseBody('tc-1'));
    confirmCase({ project, reference: ownDraft, by: 'tester' });
    const taskDraft = writeCase(project, 'task-copy', caseBody('tc-1'));
    confirmCase({ project, reference: taskDraft, by: 'reviewer', namespace: 'task-a' });
    expect(fs.existsSync(path.join(caseDirs(project).confirmed, 'task-a__tc-1.yaml'))).toBe(true);
    const entries = listCases(project);
    expect(entries.filter((item) => item.id === 'tc-1')).toHaveLength(1);
    expect(entries[0]?.file).toBe('cases/confirmed/tc-1.yaml');
    expect(entries[0]?.confirmed).toBe(true);
    expect(entries.some((item) => item.file.includes('task-a__'))).toBe(false);
  });

  it('列出用例时保留项目自有双下划线用例并跳过无确认记录的任务副本', () => {
    const { project, kbId } = setup();
    const caseBody = (id: string): string => validCase(kbId).replace('id: REQ-1-list', `id: ${id}`);
    const ownDraft = writeCase(project, 'team-case', caseBody('team__case'));
    confirmCase({ project, reference: ownDraft, by: 'tester' });
    fs.mkdirSync(path.join(project.dir, 'tasks', 'team'), { recursive: true });
    fs.mkdirSync(path.join(project.dir, 'tasks', '.locations'), { recursive: true });
    fs.writeFileSync(
      path.join(project.dir, 'tasks', '.locations', 'task-out.json'),
      JSON.stringify({ task_id: 'task-out', task_dir: path.join(path.dirname(project.dir), 'external-task') }),
      'utf8',
    );
    const confirmedDir = caseDirs(project).confirmed;
    fs.writeFileSync(path.join(confirmedDir, 'team__tc-orphan.yaml'), caseBody('tc-orphan'), 'utf8');
    fs.writeFileSync(path.join(confirmedDir, 'task-out__tc-orphan.yaml'), caseBody('tc-orphan'), 'utf8');
    const entries = listCases(project);
    expect(entries.map((item) => item.id)).toEqual(['team__case']);
  });
});

describe('追溯与操作者', () => {
  it('构建需求→用例→步骤→证据链路，缺失条目仍可输出', () => {
    const { project, kbId } = setup();
    const file = writeCase(project, 'REQ-1-list', validCase(kbId));
    const definition = loadCaseFile(file);
    const confirmation = confirmCase({ project, reference: file, by: 'tester' }).confirmation;
    const result: RunResult = {
      run_id: 'r1',
      kind: 'case',
      project: 'demo',
      started_at: '2026-01-01T00:00:00.000Z',
      finished_at: '2026-01-01T00:00:01.000Z',
      status: 'passed',
      summary: { total: 2, passed: 2, failed: 0, blocked: 0 },
      steps: [
        {
          index: 1,
          id: 'visible',
          action: 'expect_visible',
          status: 'passed',
          started_at: '2026-01-01T00:00:00.000Z',
          duration_ms: 1,
          assertions: [],
          evidence: [{ kind: 'screenshot', path: 'a.png', captured_at: '2026-01-01T00:00:00.000Z' }],
        },
        {
          index: 2,
          id: 'capture',
          action: 'screenshot',
          status: 'passed',
          started_at: '2026-01-01T00:00:00.000Z',
          duration_ms: 1,
          assertions: [],
          evidence: [],
        },
      ],
      blockers: [],
      evidence_dir: '',
      audit_file: '',
    };
    const trace = buildTraceability(
      project,
      { ...definition, requirement_ids: ['REQ-1', 'REQ-404'] },
      'cases/confirmed/REQ-1-list.yaml',
      result,
      confirmation,
    );
    expect(trace.requirements.find((item) => item.id === 'REQ-1')?.found).toBe(true);
    expect(trace.requirements.find((item) => item.id === 'REQ-404')?.found).toBe(false);
    expect(trace.knowledge[0]?.found).toBe(true);
    expect(trace.steps[0]?.requirement_ids).toEqual(['REQ-1']);
    expect(trace.steps[0]?.evidence).toEqual(['a.png']);
    expect(trace.case.confirmed_by).toBe('tester');
    expect(trace.case.hash_verified).toBe(true);
  });
});
describe('capture interface 声明校验（response=all）', () => {
  it('capture.response=all 时引用未声明 interface 仍报 CAPTURE_INTERFACE_UNDECLARED', () => {
    const { project } = setup();
    const file = writeCase(
      project,
      'capture-all-interface',
      `id: capture-all-interface
title: capture all 但接口未声明
read_only: true
capture:
  response: all
  max_body_bytes: 1024
  interfaces: []
steps:
  - id: go
    action: goto
    path: /login
  - id: wait
    action: wait_for_response
    interface: if-login
    expect:
      status: 200
  - id: check
    action: expect_response
    interface: if-login
    expect:
      status: 200
`,
    );
    const check = checkCase(project, loadCaseFile(file));
    expect(check.errors.some((item) => item.code === 'CAPTURE_INTERFACE_UNDECLARED')).toBe(true);
  });
});
