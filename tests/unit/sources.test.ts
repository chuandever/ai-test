import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { cacheDirFor } from '../../src/core/config.js';
import { KnowledgeStore } from '../../src/core/kb.js';
import {
  addSource,
  buildManifest,
  indexSource,
  listSourceRecords,
  loadIndex,
  manifestHash,
  readSourceRecord,
  sourceFilePath,
  sourceTrace,
  syncSource,
  validateSourceName,
  writeSourceRecord,
} from '../../src/core/sources.js';
import { createZip } from '../../src/core/zip.js';
import type { LoadedProject } from '../../src/types.js';
import { cleanup, createTestProject, tempDir } from '../helpers.js';

const dirs: string[] = [];
function makeDir(): string {
  const dir = tempDir();
  dirs.push(dir);
  return dir;
}

function makeProject(): { project: LoadedProject; home: string } {
  const project = createTestProject();
  const home = path.join(path.dirname(path.dirname(project.dir)), 'home');
  dirs.push(path.dirname(path.dirname(project.dir)));
  return { project, home };
}

function writeSource(root: string): void {
  fs.mkdirSync(path.join(root, 'src'), { recursive: true });
  fs.writeFileSync(path.join(root, 'package.json'), '{}');
  fs.writeFileSync(path.join(root, 'tsconfig.json'), '{}');
  fs.writeFileSync(
    path.join(root, 'src', 'routes.ts'),
    "router.get('/api/users', handler);\nconst route = { path: '/users' };\n",
  );
}

afterEach(() => {
  while (dirs.length > 0) {
    cleanup(dirs.pop() as string);
  }
});

describe('sources', () => {
  it('接入本地源码，索引后按文件变化标记过期', () => {
    const { project, home } = makeProject();
    const root = makeDir();
    writeSource(root);
    const record = addSource(project, { kind: 'local', locator: root, name: 'app' }, {
      home,
      cwd: root,
    });
    expect(record.kind).toBe('local');
    expect(record.commit).toMatch(/^local-/);
    expect(record.stack).toContain('typescript');
    expect(project.data.sources).toEqual(['app']);
    expect(readSourceRecord(project, 'app').locator).toBe(root);

    const indexed = indexSource(project, 'app');
    expect(indexed.index.records.length).toBeGreaterThan(0);
    expect(readSourceRecord(project, 'app').last_indexed_commit).toBe(indexed.index.commit);
    expect(loadIndex(project, 'app')?.records.length).toBe(indexed.index.records.length);

    const store = new KnowledgeStore(project);
    store.upsert({
      type: 'rule',
      title: '用户接口',
      sources: [{ kind: 'code', locator: `${record.name}@${record.commit}:src/routes.ts:1` }],
    });

    const unchanged = syncSource(project, 'app');
    expect(unchanged.changed).toBe(false);
    expect(unchanged.detail).toMatch(/未变化/);

    fs.appendFileSync(path.join(root, 'src', 'routes.ts'), "router.post('/api/users', handler);\n");
    const changed = syncSource(project, 'app');
    expect(changed.changed).toBe(true);
    expect(changed.changedFiles).toEqual(['src/routes.ts']);
    expect(changed.staleCount).toBe(1);
    expect(new KnowledgeStore(project).list({ type: 'rule' })[0]?.status).toBe('stale');
  });

  it('接入与同步压缩包源码', () => {
    const { project, home } = makeProject();
    const dir = makeDir();
    const zipFile = path.join(dir, 'src.zip');
    fs.writeFileSync(
      zipFile,
      createZip([
        { name: 'src/routes.ts', data: "router.get('/api/a', handler);\n" },
        { name: 'package.json', data: '{}' },
      ]),
    );
    const record = addSource(project, { kind: 'zip', locator: zipFile, name: 'zipped' }, {
      home,
      cwd: dir,
    });
    expect(record.kind).toBe('zip');
    expect(record.cache_path && fs.existsSync(record.cache_path)).toBe(true);
    expect(fs.existsSync(path.join(record.cache_path as string, 'src', 'routes.ts'))).toBe(true);

    expect(syncSource(project, 'zipped').changed).toBe(false);

    fs.writeFileSync(
      zipFile,
      createZip([{ name: 'src/routes.ts', data: "router.get('/api/b', handler);\n" }]),
    );
    const changed = syncSource(project, 'zipped');
    expect(changed.changed).toBe(true);
    expect(changed.staleCount).toBe(0);
    expect(fs.readFileSync(path.join(record.cache_path as string, 'src', 'routes.ts'), 'utf8')).toContain(
      '/api/b',
    );
  });

  it('接入 Git 源码并在新提交后同步', () => {
    const { project, home } = makeProject();
    const repo = makeDir();
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repo });
    execFileSync('git', ['config', 'user.name', 'tester'], { cwd: repo });
    writeSource(repo);
    execFileSync('git', ['add', '.'], { cwd: repo });
    execFileSync('git', ['commit', '-qm', 'init'], { cwd: repo });

    const record = addSource(
      project,
      { kind: 'git', locator: `file://${repo}`, name: 'gitapp', ref: 'main' },
      { home, cwd: repo },
    );
    expect(record.kind).toBe('git');
    expect(record.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(fs.existsSync(path.join(record.cache_path as string, '.git'))).toBe(true);

    expect(syncSource(project, 'gitapp').changed).toBe(false);

    fs.appendFileSync(path.join(repo, 'src', 'routes.ts'), "router.get('/api/extra', handler);\n");
    execFileSync('git', ['add', '.'], { cwd: repo });
    execFileSync('git', ['commit', '-qm', 'second'], { cwd: repo });
    const changed = syncSource(project, 'gitapp');
    expect(changed.changed).toBe(true);
    expect(changed.current).not.toBe(changed.previous);
    expect(changed.changedFiles).toEqual(['src/routes.ts']);
  });

  it('校验名称与路径，处理重复与缺失', () => {
    const { project, home } = makeProject();
    const root = makeDir();
    writeSource(root);
    addSource(project, { kind: 'local', locator: root, name: 'app' }, { home, cwd: root });

    expect(() =>
      addSource(project, { kind: 'local', locator: root, name: 'app' }, { home, cwd: root }),
    ).toThrow(/已存在/);
    expect(() =>
      addSource(project, { kind: 'local', locator: root, name: 'bad name' }, { home, cwd: root }),
    ).toThrow(/不合法/);
    expect(() =>
      addSource(project, { kind: 'local', locator: path.join(root, 'missing'), name: 'x' }, {
        home,
        cwd: root,
      }),
    ).toThrow(/不存在/);
    expect(() =>
      addSource(project, { kind: 'zip', locator: path.join(root, 'missing.zip'), name: 'x' }, {
        home,
        cwd: root,
      }),
    ).toThrow(/不存在/);
    expect(() =>
      addSource(project, { kind: 'git', locator: 'file:///definitely-missing-repo', name: 'g' }, {
        home,
        cwd: root,
      }),
    ).toThrow(/git/);

    expect(() => readSourceRecord(project, 'missing')).toThrow(/未找到源码记录/);

    fs.rmSync(sourceFilePath(project, 'app'));
    expect(listSourceRecords(project)).toEqual([]);
    expect(() => indexSource(project, 'app')).toThrow(/未找到源码记录/);

    expect(() => validateSourceName('ok-name')).not.toThrow();
    expect(() => validateSourceName('a/b')).toThrow(/不合法/);
  });

  it('缓存目录冲突、非法记录与索引缺失', () => {
    const { project, home } = makeProject();
    const root = makeDir();
    writeSource(root);
    const cache = cacheDirFor(home, project.data.identity.name, 'cached');
    fs.mkdirSync(cache, { recursive: true });
    fs.writeFileSync(path.join(cache, 'x.txt'), 'x');
    expect(() =>
      addSource(project, { kind: 'git', locator: 'file:///unused', name: 'cached' }, { home, cwd: root }),
    ).toThrow(/缓存目录已存在/);

    const record = addSource(project, { kind: 'local', locator: root, name: 'app' }, { home, cwd: root });
    fs.writeFileSync(
      sourceFilePath(project, 'app'),
      `name: app\nkind: unknown\nlocator: ${root}\n`,
    );
    expect(() => readSourceRecord(project, 'app')).toThrow(/kind 不合法/);
    fs.writeFileSync(sourceFilePath(project, 'app'), '');
    expect(() => readSourceRecord(project, 'app')).toThrow(/格式不正确/);

    writeSourceRecord(project, record);
    expect(sourceTrace(record, 'src/routes.ts', 3)).toBe(
      `app@${record.commit}:src/routes.ts:3`,
    );
    expect(sourceTrace({ ...record, commit: undefined, kind: 'local' }, 'a.ts', 1)).toMatch(
      /^app@local-[0-9a-f]{8}:a\.ts:1$/,
    );
  });

  it('生成稳定的文件清单哈希', () => {
    const dir = makeDir();
    fs.writeFileSync(path.join(dir, 'a.ts'), 'a');
    fs.mkdirSync(path.join(dir, 'src'));
    fs.writeFileSync(path.join(dir, 'src', 'b.ts'), 'b');
    const manifest = buildManifest(dir);
    expect(Object.keys(manifest.files).sort()).toEqual(['a.ts', 'src/b.ts']);
    expect(manifestHash(manifest)).toBe(manifestHash(buildManifest(dir)));
    fs.writeFileSync(path.join(dir, 'a.ts'), 'changed');
    expect(manifestHash(buildManifest(dir))).not.toBe(manifestHash(manifest));
  });
});