import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import YAML from 'yaml';

import type { AitestError } from '../../../src/core/errors.js';
import {
  KnowledgeStore,
  knowledgeV1Dir,
} from '../../../src/knowledge/index.js';
import type {
  KnowledgeImportStateDoc,
  KnowledgeLessonDoc,
} from '../../../src/knowledge/types.js';
import { cleanup, tempDir } from '../../helpers.js';
import {
  makeLesson,
  makeMap,
  makeProfile,
  makeRecipe,
  T0,
  T1,
  T2,
} from './fixtures.js';

const dirs: string[] = [];

function newStore(options: ConstructorParameters<typeof KnowledgeStore>[1] = {}): {
  store: KnowledgeStore;
  dir: string;
} {
  const dir = tempDir('aitest-knowledge-');
  dirs.push(dir);
  return { store: new KnowledgeStore(dir, options), dir };
}

function errorOf(action: () => unknown): AitestError {
  try {
    action();
  } catch (error) {
    return error as AitestError;
  }
  throw new Error('expected error');
}

afterEach(() => {
  while (dirs.length > 0) {
    cleanup(dirs.pop() as string);
  }
});

describe('KnowledgeStore profile 与 map', () => {
  it('profile 读写、幂等与版本递增', () => {
    let current = new Date(T0);
    const { store, dir } = newStore({ now: () => current });
    expect(knowledgeV1Dir(dir)).toBe(path.join(dir, 'knowledge/v1'));
    expect(store.readProfile()).toBeNull();

    const first = store.saveProfile(makeProfile());
    expect(first.version).toBe(1);
    expect(store.readProfile()).toMatchObject({ profile_id: 'profile-1', version: 1 });

    const same = store.saveProfile(makeProfile());
    expect(same.version).toBe(1);
    expect(same.updated_at).toBe(T0);

    current = new Date(T1);
    const next = store.saveProfile(makeProfile({ name: '新名称' }));
    expect(next.version).toBe(2);
    expect(next.created_at).toBe(T0);
    expect(next.updated_at).toBe(T1);

    const countDoc = path.join(store.profileFile());
    expect(fs.existsSync(countDoc)).toBe(true);
  });

  it('profile Schema 与重复 ID 校验', () => {
    const { store } = newStore();
    const missing = makeProfile();
    delete (missing as unknown as Record<string, unknown>).scope;
    expect(errorOf(() => store.saveProfile(missing)).code).toBe('CONFIG');

    const env = makeProfile().environments[0];
    expect(
      errorOf(() => store.saveProfile(makeProfile({ environments: [env, env] }))).code,
    ).toBe('CONFIG');
    expect(
      errorOf(() =>
        store.saveProfile(
          makeProfile({
            roles: [
              { role_id: 'r1', name: 'A' },
              { role_id: 'r1', name: 'B' },
            ],
          }),
        ),
      ).code,
    ).toBe('CONFIG');
  });

  it('map 读写与重复 ID 校验', () => {
    let current = new Date(T0);
    const { store } = newStore({ now: () => current });
    expect(store.readMap()).toBeNull();
    const saved = store.saveMap(makeMap());
    expect(saved.updated_at).toBe(T0);
    expect(store.readMap()?.pages).toHaveLength(1);
    expect(store.readIndex()?.map).toMatchObject({ map_id: 'map-1', page_count: 1, stale: false });

    current = new Date(T1);
    const page = makeMap().pages[0];
    expect(
      errorOf(() => store.saveMap(makeMap({ pages: [page, page] }))).code,
    ).toBe('CONFIG');
    const node = makeMap().nav_graph.nodes[0];
    expect(
      errorOf(() =>
        store.saveMap(
          makeMap({
            nav_graph: { nodes: [node, node], edges: [] },
          }),
        ),
      ).code,
    ).toBe('CONFIG');
    const edge = {
      edge_id: 'edge-1',
      from_node_id: 'nav-login',
      to_node_id: 'nav-login',
      action: 'click' as const,
      verified: true,
    };
    expect(
      errorOf(() =>
        store.saveMap(
          makeMap({
            nav_graph: { nodes: [node], edges: [edge, edge] },
          }),
        ),
      ).code,
    ).toBe('CONFIG');
    expect(
      errorOf(() => store.saveMap(makeMap({ recipe_ids: ['rcp-login', 'rcp-login'] }))).code,
    ).toBe('CONFIG');
    const invalid = makeMap();
    delete (invalid as unknown as Record<string, unknown>).stale;
    expect(errorOf(() => store.saveMap(invalid)).code).toBe('CONFIG');
  });
});

describe('KnowledgeStore recipes 与 lessons', () => {
  it('recipe 读写、文件名约束、版本递增与幂等', () => {
    let current = new Date(T0);
    const { store } = newStore({ now: () => current });
    expect(store.readRecipe('rcp-login')).toBeNull();
    expect(store.readRecipes()).toEqual([]);

    const first = store.saveRecipe(makeRecipe());
    expect(first.version).toBe(1);
    expect(store.readRecipe('rcp-login')?.title).toBe('登录并进入主页');
    expect(store.readRecipes()).toHaveLength(1);

    const same = store.saveRecipe(makeRecipe());
    expect(same.version).toBe(1);

    current = new Date(T1);
    const updated = store.saveRecipe(makeRecipe('rcp-login', { title: '更新后的标题' }));
    expect(updated.version).toBe(2);
    expect(updated.created_at).toBe(T0);
    expect(updated.updated_at).toBe(T1);

    expect(
      errorOf(() => store.saveRecipe(makeRecipe('../escape'))).code,
    ).toBe('CONFIG');
    expect(
      errorOf(() =>
        store.saveRecipe(
          makeRecipe('rcp-login', {
            steps: [
              { step_id: 's1', action: 'goto', url: '/a' },
              { step_id: 's1', action: 'click', selector: '#b' },
            ],
          }),
        ),
      ).code,
    ).toBe('CONFIG');
    expect(
      errorOf(() =>
        store.saveRecipe(makeRecipe('rcp-login', { steps: [{ step_id: 's1', action: 'raw' }] })),
      ).code,
    ).toBe('CONFIG');

    fs.writeFileSync(path.join(store.recipesDir(), 'notes.txt'), 'ignore');
    fs.writeFileSync(
      path.join(store.recipesDir(), 'mismatch.yaml'),
      YAML.stringify(makeRecipe('other')),
    );
    expect(errorOf(() => store.readRecipes()).code).toBe('CONFIG');
    expect(errorOf(() => store.readRecipe('mismatch')).code).toBe('CONFIG');
    fs.rmSync(path.join(store.recipesDir(), 'mismatch.yaml'));
    expect(errorOf(() => store.readRecipe('bad/id')).code).toBe('CONFIG');
    expect(store.readRecipes()).toHaveLength(1);

  });

  it('updateRecipeState 校验缺失与 ID 不可变', () => {
    const { store } = newStore();
    store.saveRecipe(makeRecipe());
    expect(
      errorOf(() => store.updateRecipeState('rcp-none', (recipe) => recipe)).code,
    ).toBe('NOT_FOUND');
    expect(
      errorOf(() =>
        store.updateRecipeState('rcp-login', (recipe) => ({ ...recipe, recipe_id: 'other' })),
      ).code,
    ).toBe('CONFIG');
    const changed = store.updateRecipeState('rcp-login', (recipe) => ({
      ...recipe,
      title: '改名',
    }));
    expect(changed.title).toBe('改名');
    expect(changed.version).toBe(1);
  });

  it('lessons 追加重写、幂等与校验', () => {
    let current = new Date(T0);
    const { store } = newStore({ now: () => current });
    expect(store.readLessons()).toEqual([]);

    const first = store.upsertLesson(makeLesson());
    expect(first.created_at).toBe(T0);
    expect(first.updated_at).toBe(T0);

    const same = store.upsertLesson(makeLesson());
    expect(same.updated_at).toBe(T0);

    current = new Date(T1);
    const updated = store.upsertLesson(makeLesson('lsn-1', { lesson: '新的经验' }));
    expect(updated.lesson).toBe('新的经验');
    expect(updated.created_at).toBe(T0);
    expect(updated.updated_at).toBe(T1);

    store.upsertLesson(makeLesson('lsn-2'));
    expect(store.readLessons()).toHaveLength(2);

    expect(
      errorOf(() => store.upsertLesson(makeLesson('  '))).code,
    ).toBe('CONFIG');
    expect(
      errorOf(() =>
        store.upsertLesson(makeLesson('lsn-nosrc', { evidence_refs: [] })),
      ).code,
    ).toBe('CONFIG');
    expect(
      errorOf(() =>
        store.upsertLesson(makeLesson('lsn-notask', { source_task_id: '   ' })),
      ).code,
    ).toBe('CONFIG');
    const invalid = makeLesson('lsn-x') as unknown as Record<string, unknown>;
    delete invalid.validity;
    expect(errorOf(() => store.upsertLesson(invalid as unknown as KnowledgeLessonDoc)).code).toBe(
      'CONFIG',
    );

    fs.writeFileSync(
      store.lessonsFile(),
      `${JSON.stringify(makeLesson('dup'))}\n${JSON.stringify(makeLesson('dup'))}\n`,
    );
    expect(errorOf(() => store.readLessons()).code).toBe('CONFIG');

    fs.writeFileSync(store.lessonsFile(), '{bad json}\n');
    expect(errorOf(() => store.readLessons()).code).toBe('CONFIG');

    fs.writeFileSync(store.lessonsFile(), '\n\n');
    expect(store.readLessons()).toEqual([]);
  });

  it('lessons 超过阈值时归档最旧条目', () => {
    let current = new Date(T0);
    const { store } = newStore({ now: () => current, maxLessons: 2 });
    store.upsertLesson(makeLesson('lsn-1'));
    current = new Date(T1);
    store.upsertLesson(makeLesson('lsn-2'));
    current = new Date(T2);
    store.upsertLesson(makeLesson('lsn-3'));
    expect(store.readLessons().map((item) => item.lesson_id)).toEqual(['lsn-2', 'lsn-3']);
    const archive = fs.readFileSync(store.lessonsArchiveFile(), 'utf8');
    expect(archive).toContain('lsn-1');
  });

  it('lessons 超过字节阈值与单条大记录边界', () => {
    let current = new Date(T0);
    const { store } = newStore({ now: () => current, maxLessonsBytes: 1 });
    store.upsertLesson(makeLesson('lsn-1'));
    expect(store.readLessons()).toHaveLength(1);
    current = new Date(T1);
    store.upsertLesson(makeLesson('lsn-2'));
    expect(store.readLessons().map((item) => item.lesson_id)).toEqual(['lsn-2']);
    expect(fs.existsSync(store.lessonsArchiveFile())).toBe(true);
  });

  it('replaceLessons 校验与替换', () => {
    const { store } = newStore();
    const replaced = store.replaceLessons([makeLesson('lsn-a'), makeLesson('lsn-b')]);
    expect(replaced).toHaveLength(2);
    expect(store.readLessons()).toHaveLength(2);
    expect(
      errorOf(() => store.replaceLessons([makeLesson('lsn-a'), makeLesson('lsn-a')])).code,
    ).toBe('CONFIG');
    const emptyId = makeLesson('  ');
    expect(errorOf(() => store.replaceLessons([emptyId])).code).toBe('CONFIG');
  });

  it('replaceLessons 可修复损坏的经验文件', () => {
    const { store } = newStore();
    fs.mkdirSync(store.dir, { recursive: true });
    fs.writeFileSync(store.lessonsFile(), '{broken\n');
    const replaced = store.replaceLessons([makeLesson('lsn-repaired')]);
    expect(replaced.map((lesson) => lesson.lesson_id)).toEqual(['lsn-repaired']);
    expect(store.readLessons().map((lesson) => lesson.lesson_id)).toEqual(['lsn-repaired']);
  });

  it('replaceLessons 内容变化时刷新时间戳，未变化时保持原时间', () => {
    let current = new Date(T0);
    const { store } = newStore({ now: () => current });
    store.replaceLessons([makeLesson('lsn-a')]);

    current = new Date(T1);
    const unchanged = store.replaceLessons([
      makeLesson('lsn-a', { title: '未登录访问受限页面需同时断言 URL 与列表不可见' }),
    ]);
    expect(unchanged[0]?.updated_at).toBe(T0);

    const edited = store.replaceLessons([makeLesson('lsn-a', { title: '人工修改' })]);
    expect(edited[0]?.updated_at).toBe(T1);
    expect(store.readLessons()[0]?.updated_at).toBe(T1);

    current = new Date(T2);
    const olderUnchanged = store.replaceLessons([
      makeLesson('lsn-a', { title: '人工修改', updated_at: T0 }),
    ]);
    expect(olderUnchanged[0]?.updated_at).toBe(T1);
  });
});

describe('KnowledgeStore index、status 与异常边界', () => {
  it('index 重建、增长与损坏恢复', () => {
    let current = new Date(T0);
    const { store } = newStore({ now: () => current });
    expect(store.readIndex()).toBeNull();
    store.saveProfile(makeProfile());
    const first = store.readIndex();
    expect(first?.version).toBe(1);
    expect(first?.profile).toMatchObject({ profile_id: 'profile-1', stale: false });
    expect(first?.map).toBeNull();

    store.saveMap(makeMap({ stale: { is_stale: true, reasons: ['runtime'] } }));
    store.saveRecipe(
      makeRecipe('rcp-login', {
        stale: { is_stale: true, reasons: ['selector_missing'] },
      }),
    );
    store.upsertLesson(makeLesson('lsn-1', { status: 'stale' }));
    current = new Date(T1);
    const index = store.readIndex();
    expect(index?.version).toBeGreaterThan(1);
    expect(index?.map).toMatchObject({ stale: true, page_count: 1 });
    expect(index?.recipes[0]).toMatchObject({ recipe_id: 'rcp-login', stale: true, version: 1 });
    expect(index?.lessons[0]).toMatchObject({ lesson_id: 'lsn-1', status: 'stale' });

    fs.writeFileSync(store.indexFile(), '{broken');
    const rebuilt = store.rebuildIndex();
    expect(rebuilt.version).toBe(1);

    fs.writeFileSync(store.indexFile(), JSON.stringify({ schema: 'aitest/knowledge-index@1' }));
    expect(errorOf(() => store.readIndex()).code).toBe('CONFIG');

    fs.writeFileSync(
      store.indexFile(),
      JSON.stringify({
        schema: 'aitest/knowledge-index@1',
        version: 1,
        updated_at: T0,
        recipes: [
          { recipe_id: 'r1', title: 'a', kind: 'login', stale: false },
          { recipe_id: 'r1', title: 'b', kind: 'login', stale: false },
        ],
        lessons: [],
      }),
    );
    expect(errorOf(() => store.readIndex()).code).toBe('CONFIG');
  });

  it('status 汇总文件、陈旧与过期标记及分页', () => {
    let current = new Date(T0);
    const { store } = newStore({ now: () => current });
    const empty = store.status();
    expect(empty.files).toEqual({
      profile: false,
      map: false,
      recipes: false,
      lessons: false,
      index: false,
      import_state: false,
    });
    expect(empty.counts).toMatchObject({ pages: 0, recipes: 0, lessons: 0 });
    expect(empty.entries).toEqual([]);
    expect(empty.next_cursor).toBeNull();

    store.saveProfile(
      makeProfile({
        validity: {
          version_ref: 'commit:abc1234',
          verified_at: T0,
          expires_at: '2026-12-01T00:00:00.000Z',
          verify_on_use: true,
        },
      }),
    );
    store.saveMap(
      makeMap({
        stale: { is_stale: true, reasons: ['runtime_unreachable:pg-login'], marked_at: T1 },
      }),
    );
    store.saveRecipe(
      makeRecipe('rcp-login', {
        stale: { is_stale: true, reasons: ['expired'] },
        validity: {
          verify_on_use: true,
          expires_at: '2026-12-01T00:00:00.000Z',
        },
      }),
    );
    store.upsertLesson(
      makeLesson('lsn-exp', {
        status: 'active',
        validity: {
          version_ref: 'commit:abc1234',
          expires_at: '2026-12-01T00:00:00.000Z',
          verify_on_use: true,
        },
      }),
    );
    store.upsertLesson(makeLesson('lsn-stale', { status: 'stale' }));
    store.upsertLesson(makeLesson('lsn-retracted', { status: 'retracted' }));
    current = new Date(T2);
    const status = store.status();
    expect(status.files.profile).toBe(true);
    expect(status.files.map).toBe(true);
    expect(status.files.recipes).toBe(true);
    expect(status.files.lessons).toBe(true);
    expect(status.files.index).toBe(true);
    expect(status.counts).toEqual({
      pages: 1,
      nav_nodes: 1,
      nav_edges: 0,
      recipes: 1,
      lessons: 3,
      lessons_active: 1,
      lessons_stale: 1,
      lessons_retracted: 1,
    });
    expect(status.stale.map).toBe(true);
    expect(status.stale.map_reasons).toEqual(['runtime_unreachable:pg-login']);
    expect(status.stale.recipes).toEqual(['rcp-login']);
    expect(status.stale.lessons).toEqual(['lsn-stale']);
    expect(status.expired.profile).toBe(true);
    expect(status.expired.recipes).toEqual(['rcp-login']);
    expect(status.expired.lessons).toEqual(['lsn-exp']);
    expect(status.total_entries).toBe(6);

    const pageOne = store.status({ limit: 2 });
    expect(pageOne.entries).toHaveLength(2);
    expect(pageOne.next_cursor).toBe('2');
    const pageTwo = store.status({ limit: 2, cursor: '2' });
    expect(pageTwo.entries).toHaveLength(2);
    expect(pageTwo.next_cursor).toBe('4');
    const pageThree = store.status({ limit: 2, cursor: '4' });
    expect(pageThree.entries).toHaveLength(2);
    expect(pageThree.next_cursor).toBeNull();

    expect(errorOf(() => store.status({ cursor: 'abc' })).code).toBe('USAGE');
    expect(errorOf(() => store.status({ limit: 0 })).code).toBe('USAGE');
  });

  it('status 处理空页面地图与无过期时间', () => {
    const { store } = newStore({ now: () => new Date(T0) });
    store.saveMap(
      makeMap({
        pages: [],
        nav_graph: { nodes: [], edges: [] },
        recipe_ids: [],
      }),
    );
    const status = store.status();
    expect(status.counts.pages).toBe(0);
    expect(status.entries).toHaveLength(1);
    expect(status.entries[0]).toMatchObject({ kind: 'map', id: 'map-1', stale: false });
    expect(status.expired.profile).toBe(false);
  });

  it('import-state 读写与 Schema 校验', () => {
    const { store } = newStore({ now: () => new Date(T0) });
    expect(store.readImportState()).toBeNull();
    const state: KnowledgeImportStateDoc = {
      schema: 'aitest/knowledge-import@1',
      updated_at: T0,
      sources: [
        {
          path: 'knowledge/pages/a.json',
          sha256: 'a'.repeat(64),
          imported_at: T0,
          target: 'knowledge/v1/map.json',
          result: 'imported',
          error: null,
        },
      ],
    };
    const saved = store.saveImportState({ ...state, updated_at: T1 });
    expect(saved.updated_at).toBe(T1);
    expect(store.readImportState()?.sources).toHaveLength(1);
    fs.writeFileSync(store.importStateFile(), JSON.stringify({ schema: 'bad' }));
    expect(errorOf(() => store.readImportState()).code).toBe('CONFIG');
  });

  it('损坏文件解析错误与缺失文件边界', () => {
    const { store } = newStore();
    expect(store.readMap()).toBeNull();
    expect(errorOf(() => store.updateRecipeState('x', (recipe) => recipe)).code).toBe('NOT_FOUND');
    fs.mkdirSync(store.dir, { recursive: true });
    fs.writeFileSync(store.profileFile(), 'scope: [unclosed');
    expect(errorOf(() => store.readProfile()).code).toBe('CONFIG');
    fs.writeFileSync(store.mapFile(), '{bad');
    expect(errorOf(() => store.readMap()).code).toBe('CONFIG');
    fs.mkdirSync(store.recipesDir(), { recursive: true });
    fs.writeFileSync(path.join(store.recipesDir(), 'broken.yaml'), 'steps: [unclosed');
    expect(errorOf(() => store.readRecipes()).code).toBe('CONFIG');
  });

  it('知识写锁：并发冲突、陈旧锁接管与可重入', () => {
    const { store } = newStore();
    fs.mkdirSync(store.dir, { recursive: true });
    const lockFile = path.join(store.dir, '.write.lock');
    fs.writeFileSync(
      lockFile,
      JSON.stringify({ pid: process.pid, at: new Date().toISOString() }),
    );
    expect(errorOf(() => store.saveProfile(makeProfile())).code).toBe('BLOCKED');
    fs.writeFileSync(
      lockFile,
      JSON.stringify({ pid: 999999, at: '2020-01-01T00:00:00.000Z' }),
    );
    store.saveProfile(makeProfile());
    expect(fs.existsSync(lockFile)).toBe(false);

    fs.writeFileSync(lockFile, 'not-json');
    store.saveMap(makeMap());
    expect(fs.existsSync(lockFile)).toBe(false);

    store.transaction(() => {
      store.saveRecipe(makeRecipe());
      store.upsertLesson(makeLesson());
    });
    expect(fs.existsSync(lockFile)).toBe(false);
  });
});
