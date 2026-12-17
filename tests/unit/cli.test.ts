import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { runCli } from '../../src/commands/index.js';
import { loadProject } from '../../src/core/project.js';
import { writeRunArtifacts } from '../../src/core/report.js';
import { createZip, readZipEntries } from '../../src/core/zip.js';
import type { RunResult } from '../../src/types.js';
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
  const root = tempDir('aitest-cli-');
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
        env: { DEMO_USER: 'demo', DEMO_PASSWORD: 'demo123' },
        out: (line) => outLines.push(line ?? ''),
        err: (line) => errLines.push(line ?? ''),
      });
    },
  };
}

async function createProject(h: Harness, extra: string[] = []): Promise<string> {
  const code = await h.run([
    'init',
    'demo',
    '--base-url',
    'http://127.0.0.1:4173',
    '--read-post',
    '/api/items/query',
    ...extra,
  ]);
  expect(code).toBe(0);
  return path.join(h.work, 'demo');
}

afterEach(() => {
  while (dirs.length > 0) {
    cleanup(dirs.pop() as string);
  }
});

describe('cli', () => {
  it('输出版本、帮助与未知命令', async () => {
    const h = harness();
    expect(await h.run(['--version'])).toBe(0);
    const version = JSON.parse(
      fs.readFileSync(path.join(process.cwd(), 'package.json'), 'utf8'),
    ).version as string;
    expect(h.out()).toContain(version);
    expect(await h.run(['--help'])).toBe(0);
    expect(h.out()).toContain('常用流程');
    expect(await h.run(['nope'])).toBe(2);
    expect(h.err()).toMatch(/unknown command|未知/);
  });

  it('init 与 project 子命令', async () => {
    const h = harness();
    const projectDir = await createProject(h);
    expect(fs.existsSync(path.join(projectDir, 'project.yaml'))).toBe(true);
    expect(h.out()).toContain('已创建项目');

    const jsonCode = await h.run([
      'init',
      'second',
      '--base-url',
      'http://demo.test',
      '--json',
    ]);
    expect(jsonCode).toBe(0);
    const created = JSON.parse(h.out()) as Record<string, unknown>;
    expect((created.project as Record<string, unknown>).name).toBe('second');

    expect(await h.run(['project', 'list'])).toBe(0);
    expect(h.out()).toContain('* second');
    expect(h.out()).toContain('demo');

    expect(await h.run(['project', 'use', 'demo'])).toBe(0);
    expect(h.out()).toContain('当前项目：demo');

    expect(await h.run(['project', 'status', '--json'])).toBe(0);
    const status = JSON.parse(h.out()) as Record<string, unknown>;
    expect(status.name).toBe('demo');
    expect(status.base_url).toBe('http://127.0.0.1:4173');

    expect(await h.run(['project', 'status'], projectDir)).toBe(0);
    expect(h.out()).toContain('写策略：denied');

    const exportFile = path.join(h.root, 'export.zip');
    expect(await h.run(['project', 'export', '--out', exportFile], projectDir)).toBe(0);
    expect(fs.existsSync(exportFile)).toBe(true);
    expect(h.out()).toContain('已导出项目');

    expect(await h.run(['project', 'use', 'missing'])).toBe(1);
    expect(h.err()).toMatch(/未找到项目/);
  });

  it('source 子命令与错误校验', async () => {
    const h = harness();
    const projectDir = await createProject(h);
    const src = path.join(h.root, 'src');
    fs.mkdirSync(path.join(src, 'src'), { recursive: true });
    fs.writeFileSync(path.join(src, 'package.json'), '{}');
    fs.writeFileSync(path.join(src, 'src', 'a.ts'), "router.get('/api/a', h);\n");

    expect(await h.run(['source', 'add'], projectDir)).toBe(2);
    expect(h.err()).toMatch(/必须且只能/);

    expect(
      await h.run(['source', 'add', '--path', src, '--name', 'app'], projectDir),
    ).toBe(0);
    expect(h.out()).toContain('已接入源码：app');

    expect(await h.run(['source', 'list', '--json'], projectDir)).toBe(0);
    const list = JSON.parse(h.out()) as { sources: Array<{ name: string }> };
    expect(list.sources[0]?.name).toBe('app');

    expect(await h.run(['source', 'index', 'app'], projectDir)).toBe(0);
    expect(h.out()).toContain('路由');

    expect(await h.run(['source', 'sync', 'app'], projectDir)).toBe(0);
    expect(h.out()).toContain('无变化');

    expect(await h.run(['source', 'sync'], projectDir)).toBe(0);
    expect(await h.run(['source', 'index'], projectDir)).toBe(0);

    expect(await h.run(['source', 'index', 'missing'], projectDir)).toBe(1);
    expect(h.err()).toMatch(/未找到源码记录/);
  });

  it('auth 配置校验与登录前置条件', async () => {
    const h = harness();
    const projectDir = await createProject(h);

    expect(
      await h.run(
        ['auth', 'set', '--username-ref', 'plain', '--password-ref', 'plain2'],
        projectDir,
      ),
    ).toBe(2);
    expect(h.err()).toMatch(/凭据引用/);
    expect(
      await h.run(
        [
          'auth',
          'set',
          '--username-ref',
          'env:DEMO_USER',
          '--password-ref',
          'env:DEMO_PASSWORD',
          '--auth-post',
          '/bff/sso/rest/signIn,/sso/acs',
        ],
        projectDir,
      ),
    ).toBe(0);
    expect(h.out()).toContain('登录配置已更新');
    expect(loadProject(projectDir).data.policy.auth_post_patterns).toEqual(
      expect.arrayContaining(['/bff/sso/rest/signIn', '/sso/acs']),
    );

    const authSize = await h.run(['auth', 'set'], projectDir);
    expect(authSize).toBe(2);
    expect(h.err()).toMatch(/至少提供一项/);

    expect(
      await h.run(['auth', 'set', '--username-ref', 'env:DEMO_USER'], projectDir),
    ).toBe(2);
    expect(h.err()).toMatch(/同时提供/);

    const noAuthDir = path.join(h.work, 'noauth');
    await h.run(['init', 'noauth', '--base-url', 'http://127.0.0.1:4173', '--json']);
    expect(await h.run(['login'], noAuthDir)).toBe(3);
    expect(h.err()).toMatch(/未启用登录/);
  });

  it('kb 子命令：增删查改导出', async () => {
    const h = harness();
    const projectDir = await createProject(h);

    expect(await h.run(['kb', 'list'], projectDir)).toBe(0);
    expect(h.out()).toContain('没有符合条件');

    expect(
      await h.run(
        [
          'kb',
          'add',
          '--type',
          'page',
          '--title',
          '示例列表',
          '--summary',
          '列表页面',
          '--tag',
          'items',
          '--source',
          'http://demo.test/items',
          '--source',
          'app@abc:src/a.ts:1',
          '--details',
          '{"route":"/items"}',
          '--confidence',
          'high',
        ],
        projectDir,
      ),
    ).toBe(0);
    expect(h.out()).toContain('已新增知识');

    expect(await h.run(['kb', 'list', '--type', 'page'], projectDir)).toBe(0);
    expect(h.out()).toContain('示例列表');

    expect(await h.run(['kb', 'search', '示例', '--json'], projectDir)).toBe(0);
    const search = JSON.parse(h.out()) as { results: Array<{ entry: { id: string } }> };
    const id = search.results[0]?.entry.id as string;
    expect(id).toBeTruthy();

    expect(await h.run(['kb', 'get', id], projectDir)).toBe(0);
    expect(h.out()).toContain('来源：');
    expect(h.out()).toContain('http://demo.test/items');

    expect(await h.run(['kb', 'confirm', id, '--note', 'ok'], projectDir)).toBe(0);
    expect(h.out()).toContain('已确认');

    const mdFile = path.join(h.root, 'kb.md');
    expect(await h.run(['kb', 'export', '--out', mdFile], projectDir)).toBe(0);
    expect(fs.readFileSync(mdFile, 'utf8')).toContain('示例列表');

    expect(await h.run(['kb', 'export'], projectDir)).toBe(0);
    expect(h.out()).toContain('# 知识库导出');

    const jsonFile = path.join(h.root, 'kb.json');
    expect(
      await h.run(['kb', 'export', '--format', 'json', '--out', jsonFile], projectDir),
    ).toBe(0);
    expect(JSON.parse(fs.readFileSync(jsonFile, 'utf8'))).toHaveLength(1);

    expect(await h.run(['kb', 'list', '--type', 'bad'], projectDir)).toBe(2);
    expect(
      await h.run(['kb', 'add', '--type', 'page', '--title', 'x', '--confidence', 'bad'], projectDir),
    ).toBe(2);
    expect(
      await h.run(
        ['kb', 'add', '--type', 'page', '--title', 'x', '--details', '[1]'],
        projectDir,
      ),
    ).toBe(2);
    expect(await h.run(['kb', 'get', 'missing'], projectDir)).toBe(1);
  });

  it('ask 与 answer 流程', async () => {
    const h = harness();
    const projectDir = await createProject(h);

    expect(await h.run(['ask', '--json'], projectDir)).toBe(0);
    const initial = JSON.parse(h.out()) as { questions: Array<{ id: string }> };
    expect(initial.questions.length).toBeGreaterThanOrEqual(1);

    expect(
      await h.run(
        ['ask', '--topic', 'scope', '--question', '需要测哪些模块？', '--blocking'],
        projectDir,
      ),
    ).toBe(0);
    expect(h.out()).toContain('已登记待确认问题');
    const id = /ID：(q-[0-9a-f]+)/.exec(h.out())?.[1] as string;

    expect(await h.run(['ask'], projectDir)).toBe(0);
    expect(h.out()).toContain('需要测哪些模块？');

    expect(await h.run(['answer', id, '--text', '示例列表'], projectDir)).toBe(0);
    expect(h.out()).toContain('已回答');

    expect(await h.run(['answer', id, '--text', 'x'], projectDir)).toBe(1);
    expect(await h.run(['answer', id], projectDir)).toBe(2);
    expect(h.err()).toMatch(/缺少回答内容/);

    expect(
      await h.run(['ask', '--topic', 'scope', '--question', '需要测哪些模块？'], projectDir),
    ).toBe(0);
    expect(h.out()).toContain('已答过');
  });

  it('case validate 与 report 子命令', async () => {
    const h = harness();
    const projectDir = await createProject(h);
    const caseFile = path.join(h.root, 'case.yaml');
    fs.writeFileSync(
      caseFile,
      [
        'id: demo',
        'title: 示例用例',
        'steps:',
        '  - id: open',
        '    action: goto',
        '    path: /login',
        '  - id: visible',
        '    action: expect_visible',
        '    selector: "#login"',
      ].join('\n'),
    );
    expect(await h.run(['case', 'validate', caseFile], projectDir)).toBe(0);
    expect(h.out()).toContain('用例校验通过');

    const badCase = path.join(h.root, 'bad.yaml');
    fs.writeFileSync(badCase, 'id: bad\n');
    expect(await h.run(['case', 'validate', badCase], projectDir)).toBe(1);
    expect(h.err()).toMatch(/校验失败/);

    const run: RunResult = {
      run_id: 'run-1',
      kind: 'case',
      project: 'demo',
      started_at: '2026-01-01T00:00:00.000Z',
      finished_at: '2026-01-01T00:00:01.000Z',
      status: 'passed',
      summary: { total: 1, passed: 1, failed: 0, blocked: 0 },
      steps: [],
      blockers: [],
      evidence_dir: '',
      audit_file: '',
    };
    writeRunArtifacts(
      loadProject(projectDir),
      path.join(projectDir, 'iterations', '2026-01', 'runs', 'run-1'),
      run,
    );

    expect(await h.run(['report', 'list'], projectDir)).toBe(0);
    expect(h.out()).toContain('run-1');
    expect(await h.run(['report', 'show', 'run-1'], projectDir)).toBe(0);
    expect(h.out()).toContain('# 运行报告：run-1');
    expect(await h.run(['report', 'show', 'run-1', '--json'], projectDir)).toBe(0);
    expect((JSON.parse(h.out()) as RunResult).status).toBe('passed');

    const mdOut = path.join(h.root, 'report.md');
    expect(
      await h.run(['report', 'export', 'run-1', '--out', mdOut], projectDir),
    ).toBe(0);
    expect(fs.existsSync(mdOut)).toBe(true);

    const jsonOut = path.join(h.root, 'report.json');
    expect(
      await h.run(['report', 'export', 'run-1', '--format', 'json', '--out', jsonOut], projectDir),
    ).toBe(0);
    expect(JSON.parse(fs.readFileSync(jsonOut, 'utf8')).run_id).toBe('run-1');

    expect(await h.run(['report', 'export', 'run-1'], projectDir)).toBe(0);
    expect(h.out()).toContain('运行报告');
    expect(await h.run(['report', 'show', 'missing'], projectDir)).toBe(1);
  });

  it('explore 的前置校验与全局 --project', async () => {
    const h = harness();
    const projectDir = await createProject(h);
    expect(
      await h.run(['explore', '--browser', 'bad'], projectDir),
    ).toBe(2);
    expect(h.err()).toMatch(/--browser 取值不合法/);

    const missingEnvDir = path.join(h.work, 'second');
    await h.run(['init', 'second', '--json']);
    expect(await h.run(['explore'], missingEnvDir)).toBe(1);
    expect(h.err()).toMatch(/尚未配置被测系统地址/);

    expect(await h.run(['project', 'status', '--project', 'demo', '--json'], h.root)).toBe(0);
    const status = JSON.parse(h.out()) as Record<string, unknown>;
    expect(status.name).toBe('demo');
  });

  it('JSON 模式输出结构化错误', async () => {
    const h = harness();
    expect(await h.run(['project', 'status', '--json'], h.root)).toBe(1);
    const error = JSON.parse(h.out()) as Record<string, unknown>;
    expect(error.status).toBe('error');
    expect(error.code).toBe('NOT_FOUND');
    expect(error.hint).toBeTruthy();
  });

  it('覆盖各命令的可选参数分支', async () => {
    const h = harness();
    const customDir = path.join(h.root, 'custom-project');
    fs.mkdirSync(customDir);
    fs.writeFileSync(path.join(customDir, 'keep.txt'), 'keep');
    expect(
      await h.run([
        'init',
        'custom',
        '--dir',
        customDir,
        '--description',
        '定制项目',
        '--base-url',
        'http://demo.test',
        '--force',
      ]),
    ).toBe(0);
    expect(fs.existsSync(path.join(customDir, 'keep.txt'))).toBe(true);

    expect(await h.run(['source', 'list'], customDir)).toBe(0);
    expect(h.out()).toContain('还没有接入源码');
    expect(await h.run(['source', 'sync'], customDir)).toBe(0);
    expect(await h.run(['source', 'index'], customDir)).toBe(0);

    const zipFile = path.join(h.root, 'src.zip');
    fs.writeFileSync(zipFile, createZip([{ name: 'src/a.ts', data: "fetch('/api/a');\n" }]));
    expect(
      await h.run(['source', 'add', '--zip', zipFile, '--name', 'zipped'], customDir),
    ).toBe(0);
    expect(h.out()).toContain('已接入源码：zipped');
    expect(await h.run(['source', 'add', '--path', '.', '--name', 'bad name'], customDir)).toBe(2);

    expect(
      await h.run(
        ['auth', 'set', '--login-path', '/signin', '--username-selector', '#u', '--submit-selector', '#s'],
        customDir,
      ),
    ).toBe(0);
    expect(h.out()).toContain('登录页：/signin');

    expect(
      await h.run(
        [
          'kb',
          'add',
          '--id',
          'page-custom',
          '--type',
          'page',
          '--title',
          '自定义',
          '--status',
          'confirmed',
          '--tag',
          'a',
        ],
        customDir,
      ),
    ).toBe(0);
    expect(await h.run(['kb', 'list', '--status', 'confirmed', '--tag', 'a', '--limit', '5'], customDir)).toBe(0);
    expect(await h.run(['kb', 'search', '自定义', '--type', 'page', '--status', 'confirmed', '--limit', '1'], customDir)).toBe(0);
    expect(await h.run(['kb', 'get', 'page-custom', '--json'], customDir)).toBe(0);

    expect(
      await h.run(
        ['ask', '--topic', 't', '--question', 'Q?', '--why', 'w', '--impact', 'i', '--default', 'd'],
        customDir,
      ),
    ).toBe(0);
    const id = /ID：(q-[0-9a-f]+)/.exec(h.out())?.[1] as string;
    expect(await h.run(['answer', id, '--text', 'A', '--by', 'reviewer'], customDir)).toBe(0);
    expect(h.out()).toContain('reviewer');

    const defaultExport = path.join(h.root, 'custom-export.zip');
    expect(await h.run(['project', 'export', '--out', defaultExport], customDir)).toBe(0);

    const caseFile = path.join(h.root, 'custom-case.yaml');
    fs.writeFileSync(
      caseFile,
      'id: c\ntitle: t\nsteps:\n  - id: open\n    action: goto\n    path: /\n  - id: visible\n    action: expect_visible\n    selector: "#app"\n',
    );
    fs.writeFileSync(
      path.join(customDir, 'project.yaml'),
      fs.readFileSync(path.join(customDir, 'project.yaml'), 'utf8').replace(
        'status: denied',
        'status: approved',
      ),
    );
    expect(await h.run(['case', 'validate', caseFile], customDir)).toBe(0);
    expect(h.out()).toMatch(/用例校验通过/);
  }, 60_000);
  it('跨项目检索 --all，跳过坏项目并应用全局上限', async () => {
    const h = harness();
    await h.run(['init', 'alpha', '--base-url', 'http://alpha.test', '--json']);
    await h.run(['init', 'beta', '--base-url', 'http://beta.test', '--json']);
    const alpha = path.join(h.work, 'alpha');
    const beta = path.join(h.work, 'beta');
    expect(
      await h.run(['kb', 'add', '--type', 'page', '--title', '共同页面 alpha'], alpha),
    ).toBe(0);
    expect(
      await h.run(['kb', 'add', '--type', 'page', '--title', '共同页面 beta'], beta),
    ).toBe(0);

    expect(await h.run(['kb', 'search', '共同', '--json'], alpha)).toBe(0);
    const single = JSON.parse(h.out()) as { results: unknown[] };
    expect(single.results).toHaveLength(1);

    expect(await h.run(['kb', 'search', '共同', '--all', '--json'], h.root)).toBe(0);
    const all = JSON.parse(h.out()) as {
      results: Array<{ project: string }>;
      skipped: unknown[];
    };
    expect(all.results.map((item) => item.project).sort()).toEqual(['alpha', 'beta']);
    expect(all.skipped).toHaveLength(0);

    expect(
      await h.run(['kb', 'search', '共同', '--all', '--limit', '1', '--json'], h.root),
    ).toBe(0);
    const limited = JSON.parse(h.out()) as { results: unknown[]; limit: number };
    expect(limited.results).toHaveLength(1);
    expect(limited.limit).toBe(1);

    await h.run(['init', 'gamma', '--base-url', 'http://gamma.test', '--json']);
    const gamma = path.join(h.work, 'gamma');
    fs.rmSync(path.join(gamma, 'project.yaml'));
    expect(await h.run(['kb', 'search', '共同', '--all', '--json'], h.root)).toBe(0);
    const withBad = JSON.parse(h.out()) as {
      results: Array<{ project: string }>;
      skipped: Array<{ project: string; reason: string }>;
    };
    expect(withBad.results).toHaveLength(2);
    expect(withBad.skipped).toHaveLength(1);
    expect(withBad.skipped[0]?.project).toBe('gamma');
    expect(withBad.skipped[0]?.reason).toMatch(/project\.yaml/);
  });

  it('拒绝非法知识条目 ID 与路径穿越', async () => {
    const h = harness();
    const projectDir = await createProject(h);
    for (const badId of ['../../escape', '../index']) {
      expect(
        await h.run(['kb', 'add', '--type', 'page', '--title', 'x', '--id', badId], projectDir),
      ).toBe(2);
      expect(h.err()).toMatch(/ID 不合法/);
    }
    expect(fs.existsSync(path.join(projectDir, 'escape.json'))).toBe(false);
    const index = JSON.parse(
      fs.readFileSync(path.join(projectDir, 'knowledge', 'index.json'), 'utf8'),
    ) as { entries: unknown[] };
    expect(Array.isArray(index.entries)).toBe(true);

    expect(await h.run(['kb', 'get', '../x'], projectDir)).toBe(2);
    expect(await h.run(['kb', 'confirm', '../../x'], projectDir)).toBe(2);

    expect(
      await h.run(
        ['kb', 'add', '--type', 'page', '--title', '正常', '--id', 'page.custom_1'],
        projectDir,
      ),
    ).toBe(0);
    expect(await h.run(['kb', 'get', 'page.custom_1'], projectDir)).toBe(0);
  });

  it('参数错误统一退出码 2，JSON 模式输出结构化错误', async () => {
    const h = harness();
    const projectDir = await createProject(h);
    expect(await h.run(['case', 'run', '--json'], projectDir)).toBe(2);
    const missingArg = JSON.parse(h.out()) as { status: string; code: string; message: string };
    expect(missingArg.status).toBe('error');
    expect(missingArg.code).toBe('USAGE');
    expect(missingArg.message).toMatch(/file/);

    expect(await h.run(['source', 'index', '--name', 'x', '--json'], projectDir)).toBe(2);
    const unknownOption = JSON.parse(h.out()) as { status: string; code: string };
    expect(unknownOption.status).toBe('error');
    expect(unknownOption.code).toBe('USAGE');

    expect(await h.run(['nope', '--json'])).toBe(2);
    expect((JSON.parse(h.out()) as { status: string }).status).toBe('error');
    expect(await h.run(['case', 'run'], projectDir)).toBe(2);
  });

  it('显式非法数字与枚举报参数错误', async () => {
    const h = harness();
    const projectDir = await createProject(h);
    const caseFile = path.join(h.root, 'numeric-case.yaml');
    fs.writeFileSync(
      caseFile,
      'id: c\ntitle: t\nsteps:\n  - id: open\n    action: goto\n    path: /\n  - id: visible\n    action: expect_visible\n    selector: "#app"\n',
    );

    const cases: Array<{ args: string[]; pattern: RegExp }> = [
      { args: ['explore', '--max-pages', 'abc'], pattern: /--max-pages/ },
      { args: ['explore', '--depth', '0'], pattern: /--depth/ },
      { args: ['explore', '--budget-seconds=-1'], pattern: /--budget-seconds/ },
      { args: ['kb', 'list', '--limit', 'abc'], pattern: /--limit/ },
      { args: ['kb', 'export', '--format', 'xml'], pattern: /--format/ },
      { args: ['report', 'export', '--format', 'xml'], pattern: /--format/ },
      { args: ['case', 'run', caseFile, '--timeout', 'abc'], pattern: /--timeout/ },
    ];
    for (const item of cases) {
      expect(await h.run(item.args, projectDir)).toBe(2);
      expect(h.err()).toMatch(item.pattern);
    }
    expect(await h.run(['kb', 'list', '--limit', '1'], projectDir)).toBe(0);
  });

  it('项目导出排除本地凭据且可复现', async () => {
    const h = harness();
    const projectDir = await createProject(h);
    fs.writeFileSync(path.join(projectDir, '.env'), 'SECRET=1');
    fs.writeFileSync(path.join(projectDir, '.npmrc'), 'token=secret');
    fs.writeFileSync(path.join(projectDir, 'notes.local'), 'secret');
    fs.mkdirSync(path.join(projectDir, 'knowledge', 'state'), { recursive: true });
    fs.writeFileSync(path.join(projectDir, 'knowledge', 'state', 'host.json'), '{}');

    const first = path.join(h.root, 'export-1.zip');
    const second = path.join(h.root, 'export-2.zip');
    expect(await h.run(['project', 'export', '--out', first], projectDir)).toBe(0);
    expect(await h.run(['project', 'export', '--out', second], projectDir)).toBe(0);

    const names = readZipEntries(first).map((entry) => entry.name);
    expect(names.some((name) => name.endsWith('project.yaml'))).toBe(true);
    expect(names.some((name) => /\.env|\.npmrc|\.local|knowledge\/state/.test(name))).toBe(false);
    expect(fs.readFileSync(first).equals(fs.readFileSync(second))).toBe(true);
  });

});