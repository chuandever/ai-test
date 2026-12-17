import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
  blockedError,
  configError,
  envError,
  errorMessage,
  exitCodeFor,
  failedError,
  needsInputError,
  notFoundError,
  usageError,
} from '../../src/core/errors.js';
import { KnowledgeStore } from '../../src/core/kb.js';
import { loadProject, saveProject } from '../../src/core/project.js';
import { renderReportMarkdown } from '../../src/core/report.js';
import {
  addSource,
  indexSource,
  listSourceRecords,
  readSourceRecord,
  sourceFilePath,
  syncSource,
  writeSourceRecord,
} from '../../src/core/sources.js';
import { createZip, extractZip, readZipEntries } from '../../src/core/zip.js';
import { runCase } from '../../src/core/caseRunner.js';
import type { CaseDefinition, RunResult } from '../../src/types.js';
import {
  FakeCaseDriver,
  cleanup,
  createTestProject,
  tempDir,
} from '../helpers.js';

const dirs: string[] = [];
function project() {
  const created = createTestProject();
  dirs.push(path.dirname(path.dirname(created.dir)));
  return created;
}

function def(raw: Record<string, unknown>): CaseDefinition {
  const parsed = raw as unknown as CaseDefinition;
  parsed.read_only = true;
  return parsed;
}

afterEach(() => {
  while (dirs.length > 0) {
    cleanup(dirs.pop() as string);
  }
});

describe('errors', () => {
  it('映射退出码与错误信息', () => {
    expect(exitCodeFor(usageError('a'))).toBe(2);
    expect(exitCodeFor(blockedError('a'))).toBe(3);
    expect(exitCodeFor(needsInputError('a'))).toBe(3);
    expect(exitCodeFor(configError('a'))).toBe(1);
    expect(exitCodeFor(notFoundError('a'))).toBe(1);
    expect(exitCodeFor(failedError('a'))).toBe(1);
    expect(exitCodeFor(envError('a'))).toBe(1);
    expect(exitCodeFor(new Error('a'))).toBe(1);
    expect(exitCodeFor('a')).toBe(1);
    expect(errorMessage(new Error('x'))).toBe('x');
    expect(errorMessage('x')).toBe('x');
    expect(usageError('x', 'hint').hint).toBe('hint');
  });
});

describe('zip extra branches', () => {
  it('读取目录条目并检测校验失败', () => {
    const dir = tempDir();
    dirs.push(dir);
    const buffer = createZip([
      { name: 'folder/', data: '' },
      { name: 'folder/a.txt', data: 'hello' },
    ]);
    const file = path.join(dir, 'a.zip');
    fs.writeFileSync(file, buffer);
    expect(readZipEntries(file)).toEqual([
      { name: 'folder/', size: 0 },
      { name: 'folder/a.txt', size: 5 },
    ]);

    const corrupt = Buffer.from(buffer);
    const nameOffset = corrupt.indexOf(Buffer.from('folder/a.txt'));
    const dataOffset = nameOffset + 'folder/a.txt'.length;
    corrupt[dataOffset] = corrupt[dataOffset] === 0 ? 1 : 0;
    expect(() => extractZip(corrupt, path.join(dir, 'out'))).toThrow();
  });

  it('拒绝空名称与重复名称', () => {
    const buffer = createZip([
      { name: '', data: 'x' },
      { name: 'a.txt', data: '1' },
      { name: 'a.txt', data: '2' },
    ]);
    const dir = tempDir();
    dirs.push(dir);
    expect(extractZip(buffer, dir)).toEqual(['a.txt']);
    expect(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8')).toBe('1');
  });
});

describe('knowledge extra branches', () => {
  it('条目文件缺失、过期标记与空导出', () => {
    const loaded = project();
    const store = new KnowledgeStore(loaded);
    const first = store.upsert({
      type: 'rule',
      title: '规则',
      sources: [{ kind: 'code', locator: 'src@abc:a.ts:1' }],
    });
    fs.rmSync(path.join(loaded.dir, 'knowledge', 'rules', `${first.entry.id}.json`));
    expect(store.get(first.entry.id)).toBeUndefined();
    expect(store.list({ type: 'rule' })).toEqual([]);
    expect(store.markStaleBySource('src')).toEqual([]);
    expect(store.search('规则')).toEqual([]);

    const empty = new KnowledgeStore(project());
    expect(empty.exportJson()).toEqual([]);
    expect(empty.exportMarkdown()).toContain('知识库导出');
  });

  it('按前缀确认条目', () => {
    const loaded = project();
    const store = new KnowledgeStore(loaded);
    const created = store.upsert({ type: 'page', title: '页面' });
    expect(store.confirm(created.entry.id.slice(0, 10)).status).toBe('confirmed');
  });
});

describe('sources extra branches', () => {
  it('本地源码缺清单时全量标记，非法记录报错', () => {
    const loaded = project();
    const home = path.join(path.dirname(path.dirname(loaded.dir)), 'home');
    const root = tempDir();
    dirs.push(root);
    fs.writeFileSync(path.join(root, 'a.ts'), 'a');
    const record = addSource(loaded, { kind: 'local', locator: root }, { home, cwd: root });
    expect(record.name).toMatch(/^aitest-/);

    fs.rmSync(path.join(loaded.dir, 'sources', 'index', `${record.name}.manifest.json`));
    const changed = syncSource(loaded, record.name);
    expect(changed.changed).toBe(true);
    expect(changed.changedFiles).toBeUndefined();
    expect(listSourceRecords(loaded)).toHaveLength(1);

    fs.writeFileSync(sourceFilePath(loaded, record.name), 'just-a-string');
    expect(() => readSourceRecord(loaded, record.name)).toThrow(/格式不正确/);
  });

  it('压缩包缓存缺失与索引目录缺失时报错', () => {
    const loaded = project();
    const home = path.join(path.dirname(path.dirname(loaded.dir)), 'home');
    const dir = tempDir();
    dirs.push(dir);
    const zipFile = path.join(dir, 'a.zip');
    fs.writeFileSync(zipFile, createZip([{ name: 'a.ts', data: 'a' }]));
    const record = addSource(loaded, { kind: 'zip', locator: zipFile }, { home, cwd: dir });
    writeSourceRecord(loaded, { ...record, cache_path: undefined });
    fs.writeFileSync(zipFile, createZip([{ name: 'a.ts', data: 'b' }]));
    expect(() => syncSource(loaded, record.name)).toThrow(/缓存缺失/);

    const localRecord = addSource(loaded, { kind: 'local', locator: dir }, { home, cwd: dir });
    fs.rmSync(localRecord.cache_path as string, { recursive: true, force: true });
    expect(() => indexSource(loaded, localRecord.name)).toThrow(/不可用/);
  });

  it('Git 缓存缺失时同步报错', () => {
    const loaded = project();
    const dir = tempDir();
    dirs.push(dir);
    expect(() => syncSource(loaded, 'fake')).toThrow(/未找到源码记录/);

    loaded.data.sources.push('fake');
    fs.writeFileSync(sourceFilePath(loaded, 'fake'), 'name: fake\nkind: git\nlocator: x\n');
    saveProject(loaded);
    expect(() => syncSource(loaded, 'fake')).toThrow(/缓存缺失/);
    expect(dir).toBeTruthy();
  });
});

describe('report extra branches', () => {
  it('渲染通过状态、无提示失败与无缺口探索', () => {
    const result: RunResult = {
      run_id: 'r',
      kind: 'explore',
      project: 'demo',
      started_at: '2026-01-01T00:00:00.000Z',
      finished_at: '2026-01-01T00:00:01.000Z',
      status: 'passed',
      summary: { total: 1, passed: 1, failed: 0, blocked: 0 },
      steps: [
        {
          index: 1,
          id: 's',
          action: 'goto',
          status: 'failed',
          started_at: '2026-01-01T00:00:00.000Z',
          duration_ms: 1,
          assertions: [],
          evidence: [],
          error: { code: 'X', message: '失败' },
        },
      ],
      blockers: [{ code: 'X', message: '阻塞' }],
      explore: { modules: [], base_url: 'http://demo.test', pages: [], gaps: [] },
      evidence_dir: '',
      audit_file: '',
    };
    const markdown = renderReportMarkdown(result);
    expect(markdown).toContain('状态：通过');
    expect(markdown).toContain('原因：失败');
    expect(markdown).not.toContain('建议：');
    expect(markdown).toContain('X：阻塞');
    expect(markdown).not.toContain('待确认缺口');
  });
});

describe('case runner extra branches', () => {
  it('覆盖文本相等、正则、最大数量、URL 相等与截图默认名', async () => {
    const loaded = project();
    const definition = def({
      id: 'extra',
      title: '额外分支',
      steps: [
        { id: 'eq', action: 'expect_text', selector: '#t', equals: '文本' },
        { id: 're', action: 'expect_text', selector: '#t', regex: '文.' },
        { id: 'max', action: 'expect_count', selector: '#t', max: 1 },
        { id: 'url', action: 'expect_url', equals: 'http://demo.test/login' },
        { id: 'shot', action: 'screenshot' },
      ],
    });
    const driver = new FakeCaseDriver({
      queries: { '#t': { visible: true, text: '文本', count: 1 } },
    });
    const result = await runCase({
      project: loaded,
      definition,
      caseFile: 'c.yaml',
      driver,
      runId: 'run',
    });
    expect(result.status).toBe('passed');
    expect(result.steps[4]?.evidence).toHaveLength(1);
    expect(driver.screenshots[0]).toBe('shot');
  });

  it('覆盖 HTTP 默认状态、exists=false 与 json 相等', async () => {
    const loaded = project();
    const definition = def({
      id: 'http-extra',
      title: '接口分支',
      steps: [
        { id: 'plain', action: 'http_get', path: '/a' },
        { id: 'no-exist', action: 'http_get', path: '/a', expect: { json_path: '$.missing', exists: false } },
        {
          id: 'equal',
          action: 'http_get',
          path: '/a',
          expect: { json_path: '$.code', equals: 'ok' },
        },
      ],
    });
    const driver = new FakeCaseDriver({
      http: {
        '/a': { status: 200, body: { code: 'ok' }, raw: '{"code":"ok"}' },
      },
    });
    const result = await runCase({
      project: loaded,
      definition,
      caseFile: 'c.yaml',
      driver,
      runId: 'run',
    });
    expect(result.status).toBe('passed');
    expect(result.steps[0]?.assertions[0]?.expected).toBe('2xx');
  });

  it('覆盖回读 URL 相等与失败回读', async () => {
    const loaded = project();
    const definition = def({
      id: 'rb',
      title: '回读',
      steps: [
        {
          id: 'rb',
          action: 'goto',
          path: '/login',
          timeout_ms: 0,
          readback: { url_equals: 'http://demo.test/other', url_contains: '/login' },
        },
      ],
    });
    const result = await runCase({
      project: loaded,
      definition,
      caseFile: 'c.yaml',
      driver: new FakeCaseDriver(),
      runId: 'run',
    });
    expect(result.status).toBe('failed');
    expect(result.steps[0]?.assertions.some((assertion) => assertion.kind === 'url' && !assertion.passed)).toBe(
      true,
    );
  });
});

describe('project save extra', () => {
  it('保存后重新加载保持一致', () => {
    const loaded = project();
    loaded.data.identity.description = '再次保存';
    saveProject(loaded);
    expect(loadProject(loaded.dir).data.identity.description).toBe('再次保存');
  });
});