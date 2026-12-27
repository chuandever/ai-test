import fs from 'node:fs';
import path from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

const { openSessionMock, closeMock } = vi.hoisted(() => {
  const closeMock = vi.fn(async () => undefined);
  const openSessionMock = vi.fn<
    (project: { dir: string }, options?: Record<string, unknown>) => Promise<{ close: () => Promise<void> }>
  >(async () => ({ close: closeMock }));
  return { openSessionMock, closeMock };
});

vi.mock('../../src/core/browser.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/core/browser.js')>();
  return { ...actual, openSession: openSessionMock };
});

vi.mock('../../src/core/caseDriver.js', () => ({
  PlaywrightCaseDriver: class {
    private readonly session: unknown;
    constructor(session: unknown) {
      this.session = session;
    }
    async goto() {
      return 'http://demo.test/';
    }
    async login() {
      return 'http://demo.test/';
    }
    async clickLink() {
      return 'http://demo.test/';
    }
    async click() {
      return 'http://demo.test/';
    }
    async select() {
      return [];
    }
    async fill() {
      return undefined;
    }
    async query(selector: string) {
      return { visible: selector === '#ok', text: 'ok', count: 1 };
    }
    async texts() {
      return ['ok'];
    }
    async httpGet() {
      return { status: 200, body: {}, raw: '{}' };
    }
    async waitForResponse() {
      return undefined;
    }
    lastResponse() {
      return undefined;
    }
    responseMark() {
      return 0;
    }
    requestCount() {
      return 0;
    }
    async screenshot() {
      return undefined;
    }
    async guardViolations() {
      return [];
    }
    currentUrl() {
      return 'http://demo.test/';
    }
    consoleErrors() {
      return [];
    }
  },
}));

import { runCli } from '../../src/commands/index.js';
import { storageStatePath } from '../../src/core/browser.js';
import { cleanup, createTestProject } from '../helpers.js';

const dirs: string[] = [];

function makeProject() {
  const project = createTestProject({ baseUrl: 'http://demo.test' });
  dirs.push(path.dirname(path.dirname(project.dir)));
  return project;
}

function writeExternalCase(projectDir: string): string {
  const file = path.join(projectDir, 'external-case.yaml');
  fs.writeFileSync(
    file,
    [
      'schema: aitest/case@1',
      'id: external-isolation',
      'title: 首页标题可见',
      'read_only: true',
      'expected_items:',
      '  - id: e1',
      '    description: 标题可见',
      '    criterion: machine',
      '    step_ids: [s2]',
      'steps:',
      '  - id: s1',
      '    action: goto',
      '    path: /',
      '  - id: s2',
      '    action: expect_visible',
      '    selector: "#ok"',
      '    covers: [e1]',
    ].join('\n'),
    'utf8',
  );
  return file;
}

function runCaseCli(projectDir: string, caseFile: string): Promise<number> {
  return runCli(['case', 'run', caseFile], {
    cwd: projectDir,
    home: path.dirname(projectDir),
    out: () => undefined,
    err: () => undefined,
  });
}

afterEach(() => {
  vi.clearAllMocks();
  while (dirs.length > 0) {
    cleanup(dirs.pop() as string);
  }
});

describe('case run 单用例登录态隔离', () => {
  it('用例运行期间写入的登录态在结束后删除（基线不存在）', async () => {
    const project = makeProject();
    const caseFile = writeExternalCase(project.dir);
    const stateFile = storageStatePath(project, 'demo.test');
    openSessionMock.mockImplementationOnce(async (current) => {
      const written = path.join(current.dir, 'knowledge', 'state', 'demo.test.json');
      fs.mkdirSync(path.dirname(written), { recursive: true });
      fs.writeFileSync(written, '{"cookies":["new"]}', 'utf8');
      return { close: closeMock };
    });

    const code = await runCaseCli(project.dir, caseFile);
    expect(code).toBe(0);
    expect(closeMock).toHaveBeenCalled();
    expect(fs.existsSync(stateFile)).toBe(false);
  });

  it('运行前已有的登录态在用例结束后恢复为基线内容', async () => {
    const project = makeProject();
    const caseFile = writeExternalCase(project.dir);
    const stateFile = storageStatePath(project, 'demo.test');
    fs.mkdirSync(path.dirname(stateFile), { recursive: true });
    fs.writeFileSync(stateFile, '{"cookies":[]}', 'utf8');
    openSessionMock.mockImplementationOnce(async (current) => {
      const written = path.join(current.dir, 'knowledge', 'state', 'demo.test.json');
      fs.writeFileSync(written, '{"cookies":["changed"]}', 'utf8');
      return { close: closeMock };
    });

    const code = await runCaseCli(project.dir, caseFile);
    expect(code).toBe(0);
    expect(fs.readFileSync(stateFile, 'utf8')).toBe('{"cookies":[]}');
  });
});
