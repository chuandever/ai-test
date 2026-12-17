import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { runCli } from '../../src/commands/index.js';
import { cleanup, tempDir } from '../helpers.js';

const dirs: string[] = [];

interface Harness {
  run: (args: string[], cwd?: string) => Promise<number>;
  out: () => string;
  err: () => string;
  root: string;
  work: string;
  home: string;
}

function harness(): Harness {
  const root = tempDir('aitest-cli-workflow-');
  dirs.push(root);
  const work = path.join(root, 'work');
  const home = path.join(root, 'home');
  fs.mkdirSync(work, { recursive: true });
  let outLines: string[] = [];
  let errLines: string[] = [];
  return {
    root,
    work,
    home,
    out: () => outLines.join('\n'),
    err: () => errLines.join('\n'),
    run: async (args: string[], cwd?: string) => {
      outLines = [];
      errLines = [];
      return runCli(args, {
        cwd: cwd ?? work,
        home,
        out: (line) => outLines.push(line ?? ''),
        err: (line) => errLines.push(line ?? ''),
      });
    },
  };
}

async function createProject(h: Harness, args: string[] = []): Promise<string> {
  const code = await h.run([
    'init',
    'demo',
    '--base-url',
    'http://127.0.0.1:4173',
    ...args,
  ]);
  expect(code).toBe(0);
  return path.join(h.work, 'demo');
}

afterEach(() => {
  while (dirs.length > 0) {
    cleanup(dirs.pop() as string);
  }
});

describe('需求→用例→确认 CLI 闭环', () => {
  it('模板初始化、模板列表与项目校验', async () => {
    const h = harness();
    const projectDir = await createProject(h, ['--template', 'web-readonly']);
    expect(h.out()).toContain('模板：web-readonly');
    expect(fs.existsSync(path.join(projectDir, 'cases', 'draft'))).toBe(true);
    expect(await h.run(['project', 'template', 'list'], projectDir)).toBe(0);
    expect(h.out()).toContain('web-readonly');
    expect(await h.run(['project', 'validate'], projectDir)).toBe(0);
    expect(h.out()).toContain('结论：通过');
  });

  it('需求导入、列表与查看', async () => {
    const h = harness();
    const projectDir = await createProject(h);
    const reqFile = path.join(h.root, '需求.md');
    fs.writeFileSync(reqFile, '# 列表需求\n\n列表至少三条。\n', 'utf8');
    expect(await h.run(['req', 'add', reqFile, '--id', 'REQ-1', '--tag', 'list'], projectDir)).toBe(0);
    expect(h.out()).toContain('REQ-1');
    fs.writeFileSync(path.join(projectDir, 'requirements', 'broken.yaml'), 'schema: [', 'utf8');
    expect(await h.run(['req', 'list'], projectDir)).toBe(0);
    expect(h.out()).toContain('列表需求');
    expect(h.err()).toMatch(/无法解析/);
    expect(await h.run(['req', 'show', 'REQ-1'], projectDir)).toBe(0);
    expect(h.out()).toContain('列表至少三条');
    expect(await h.run(['req', 'show', 'REQ-1', '--json'], projectDir)).toBe(0);
    expect(JSON.parse(h.out()).version).toBe(1);
    expect(await h.run(['req', 'add'], projectDir)).toBe(2);
    expect(h.err()).toMatch(/缺少需求文件/);
    expect(await h.run(['req', 'add', path.join(h.root, 'missing.md')], projectDir)).toBe(1);
  });

  it('生成上下文、校验、确认与草稿执行拒绝', async () => {
    const h = harness();
    const projectDir = await createProject(h);
    expect(await h.run(['req', 'add', '--text', '# 需求\n\n列表可见。', '--id', 'REQ-1'], projectDir)).toBe(0);
    expect(
      await h.run(
        ['kb', 'add', '--type', 'page', '--id', 'page-list', '--title', '列表面'],
        projectDir,
      ),
    ).toBe(0);
    fs.copyFileSync(
      path.join(process.cwd(), 'examples/demo-app/capabilities/items.get.yaml'),
      path.join(projectDir, 'capabilities', 'items.get.yaml'),
    );
    expect(await h.run(['case', 'draft', '--req', 'REQ-1', '--out', 'cases/context/REQ-1.json'], projectDir)).toBe(0);
    expect(h.out()).toContain('相关知识');
    expect(h.out()).toContain('page-list');
    expect(h.out()).toContain('items.get');
    expect(fs.existsSync(path.join(projectDir, 'cases', 'context', 'REQ-1.json'))).toBe(true);
    expect(await h.run(['case', 'draft', '--req', 'REQ-1', '--json'], projectDir)).toBe(0);
    expect(JSON.parse(h.out()).requirement.id).toBe('REQ-1');

    const caseFile = path.join(projectDir, 'cases', 'draft', 'REQ-1-list.yaml');
    fs.writeFileSync(
      caseFile,
      [
        'id: REQ-1-list',
        'title: 列表可见',
        'requirement_ids: [REQ-1]',
        'knowledge_refs: [page-list]',
        'expected_items:',
        '  - id: e-list',
        '    description: 列表可见',
        'steps:',
        '  - id: visible',
        '    action: expect_visible',
        '    selector: "#list"',
        '    covers: [e-list]',
      ].join('\n'),
      'utf8',
    );
    expect(await h.run(['case', 'validate', 'cases/draft/REQ-1-list.yaml'], projectDir)).toBe(0);
    expect(await h.run(['case', 'list'], projectDir)).toBe(0);
    expect(h.out()).toContain('[草稿]');
    expect(await h.run(['case', 'run', 'cases/draft/REQ-1-list.yaml'], projectDir)).toBe(3);
    expect(h.err()).toMatch(/仍是草稿/);
    expect(await h.run(['case', 'confirm', 'cases/draft/REQ-1-list.yaml'], projectDir)).not.toBe(0);
    expect(h.err()).toMatch(/--by/);
    expect(await h.run(['case', 'confirm', 'cases/draft/REQ-1-list.yaml', '--by', 'cli-tester'], projectDir)).toBe(0);
    expect(h.out()).toContain('确认人：cli-tester');
    expect(fs.existsSync(caseFile)).toBe(false);
    expect(await h.run(['case', 'list'], projectDir)).toBe(0);
    expect(h.out()).toContain('[已确认]');

    fs.rmSync(path.join(projectDir, 'knowledge', 'pages', 'page-list.json'), { force: true });
    expect(await h.run(['case', 'run', 'cases/confirmed/REQ-1-list.yaml'], projectDir)).toBe(1);
    expect(h.err()).toMatch(/知识条目不存在/);
  });

  it('req show 列出历史版本元数据并说明不能回溯正文', async () => {
    const h = harness();
    const projectDir = await createProject(h);
    expect(await h.run(['req', 'add', '--text', '# v1\n\n第一版', '--id', 'REQ-1'], projectDir)).toBe(0);
    expect(await h.run(['req', 'add', '--text', '# v2\n\n第二版', '--id', 'REQ-1'], projectDir)).toBe(0);
    expect(await h.run(['req', 'show', 'REQ-1'], projectDir)).toBe(0);
    expect(h.out()).toContain('- 历史版本：1');
    expect(h.out()).toMatch(/v1\s+[0-9a-f]{64}/);
    expect(h.out()).toContain('不能按版本回溯正文');
    expect(h.out()).toContain('第二版');
  });

  it('不在项目内时按独立用例校验', async () => {
    const h = harness();
    const outside = path.join(h.root, 'outside');
    fs.mkdirSync(outside, { recursive: true });
    const file = path.join(outside, 'standalone.yaml');
    fs.writeFileSync(file, 'id: standalone\ntitle: 独立\nsteps:\n  - id: go\n    action: goto\n    path: /login\n', 'utf8');
    expect(await h.run(['case', 'validate', file], outside)).toBe(0);
    expect(h.out()).toContain('结构校验通过');
    expect(h.out()).toMatch(/仅结构/);
    expect(h.out()).toContain('未校验知识引用/断言目标');
  });

  it('无项目时带需求引用（用例级或步骤级）拒绝校验', async () => {
    const h = harness();
    const outside = path.join(h.root, 'outside-req');
    fs.mkdirSync(outside, { recursive: true });
    const caseLevel = path.join(outside, 'case-level.yaml');
    fs.writeFileSync(
      caseLevel,
      'id: case-level\ntitle: 用例级需求\nrequirement_ids: [REQ-1]\nsteps:\n  - id: v\n    action: expect_visible\n    selector: "#x"\n',
      'utf8',
    );
    expect(await h.run(['case', 'validate', caseLevel], outside)).toBe(1);
    expect(h.err()).toMatch(/无法校验需求引用/);
    expect(h.err()).toContain('REQ-1');

    const stepLevel = path.join(outside, 'step-level.yaml');
    fs.writeFileSync(
      stepLevel,
      'id: step-level\ntitle: 步骤级需求\nsteps:\n  - id: v\n    action: expect_visible\n    selector: "#x"\n    requirement_ids: [REQ-2]\n',
      'utf8',
    );
    expect(await h.run(['case', 'validate', stepLevel], outside)).toBe(1);
    expect(h.err()).toMatch(/无法校验需求引用/);
    expect(h.err()).toContain('REQ-2');
  });

  it('校验失败的项目返回非零退出码', async () => {
    const h = harness();
    const projectDir = await createProject(h);
    fs.rmSync(path.join(projectDir, 'requirements'), { recursive: true, force: true });
    expect(await h.run(['project', 'validate'], projectDir)).toBe(1);
    expect(h.out()).toContain('未通过');
    expect(h.out()).toContain('DIR_MISSING');
  });

  it('未知需求与非法用例给出明确错误', async () => {
    const h = harness();
    const projectDir = await createProject(h);
    expect(await h.run(['case', 'draft', '--req', 'REQ-404'], projectDir)).toBe(1);
    expect(h.err()).toMatch(/未找到需求条目/);
    const badCase = path.join(projectDir, 'cases', 'draft', 'bad.yaml');
    fs.writeFileSync(
      badCase,
      'id: bad\ntitle: 坏\nrequirement_ids: [REQ-404]\nsteps:\n  - id: v\n    action: expect_visible\n    selector: "#x"\n',
      'utf8',
    );
    expect(await h.run(['case', 'validate', 'cases/draft/bad.yaml'], projectDir)).toBe(1);
    expect(h.err()).toMatch(/需求不存在/);
  });

  it('空回读与未知回读键在 validate 阶段即被拒绝', async () => {
    const h = harness();
    const projectDir = await createProject(h);
    expect(await h.run(['req', 'add', '--text', '# 需求\n\n列表可见。', '--id', 'REQ-1'], projectDir)).toBe(0);
    fs.writeFileSync(
      path.join(projectDir, 'cases', 'draft', 'empty-readback.yaml'),
      [
        'id: empty-readback',
        'title: 空回读',
        'requirement_ids: [REQ-1]',
        'steps:',
        '  - id: open',
        '    action: goto',
        '    path: /login',
        '    readback: {}',
      ].join('\n'),
      'utf8',
    );
    expect(await h.run(['case', 'validate', 'cases/draft/empty-readback.yaml'], projectDir)).toBe(1);
    expect(h.err()).toMatch(/readback 不能为空/);

    fs.writeFileSync(
      path.join(projectDir, 'cases', 'draft', 'typo-readback.yaml'),
      [
        'id: typo-readback',
        'title: 拼错回读键',
        'requirement_ids: [REQ-1]',
        'steps:',
        '  - id: open',
        '    action: goto',
        '    path: /login',
        '    readback:',
        '      url_contain: /app',
      ].join('\n'),
      'utf8',
    );
    expect(await h.run(['case', 'validate', 'cases/draft/typo-readback.yaml'], projectDir)).toBe(1);
    expect(h.err()).toMatch(/未知键：url_contain/);
  });

  it('无断言或回读的用例在 validate/confirm/run 均被拒绝', async () => {
    const h = harness();
    const projectDir = await createProject(h);
    expect(await h.run(['req', 'add', '--text', '# 需求\n\n列表可见。', '--id', 'REQ-1'], projectDir)).toBe(0);
    const noAssertion = [
      'id: no-assertion',
      'title: 只有跳转和截图',
      'requirement_ids: [REQ-1]',
      'steps:',
      '  - id: open',
      '    action: goto',
      '    path: /login',
      '  - id: shot',
      '    action: screenshot',
      '    name: landing',
    ].join('\n');
    const draftFile = path.join(projectDir, 'cases', 'draft', 'no-assertion.yaml');
    fs.writeFileSync(draftFile, noAssertion, 'utf8');

    expect(await h.run(['case', 'validate', 'cases/draft/no-assertion.yaml'], projectDir)).toBe(1);
    expect(h.err()).toMatch(/至少一个断言或回读/);

    expect(
      await h.run(['case', 'confirm', 'cases/draft/no-assertion.yaml', '--by', 'tester'], projectDir),
    ).toBe(1);
    expect(h.err()).toMatch(/至少一个断言或回读/);

    const standaloneFile = path.join(projectDir, 'no-assertion-standalone.yaml');
    fs.writeFileSync(
      standaloneFile,
      noAssertion.replace('requirement_ids: [REQ-1]\n', ''),
      'utf8',
    );
    expect(await h.run(['case', 'run', standaloneFile], projectDir)).toBe(1);
    expect(h.err()).toMatch(/至少一个断言或回读/);

    fs.writeFileSync(
      draftFile,
      `${noAssertion.replace(
        'steps:',
        'expected_items:\n  - id: e-list\n    description: 列表可见\nsteps:',
      )}\n  - id: visible\n    action: expect_visible\n    selector: "#list"\n    covers: [e-list]\n`,
      'utf8',
    );
    expect(await h.run(['case', 'validate', 'cases/draft/no-assertion.yaml'], projectDir)).toBe(0);
    expect(
      await h.run(['case', 'confirm', 'cases/draft/no-assertion.yaml', '--by', 'tester'], projectDir),
    ).toBe(0);
  });
});