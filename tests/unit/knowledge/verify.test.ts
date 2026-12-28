import { afterEach, describe, expect, it } from 'vitest';

import type { AitestError } from '../../../src/core/errors.js';
import {
  checkExpectedItemKnowledgeSource,
  KnowledgeStore,
  markKnowledgeStale,
  recordKnowledgeReuse,
  verifyKnowledgeOnUse,
  type KnowledgeRuntimeProbe,
} from '../../../src/knowledge/index.js';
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

function newStore(): KnowledgeStore {
  const dir = tempDir('aitest-verify-');
  dirs.push(dir);
  return new KnowledgeStore(dir);
}

function seed(store: KnowledgeStore): void {
  store.saveProfile(makeProfile());
  store.saveMap(makeMap());
  store.saveRecipe(makeRecipe());
  store.upsertLesson(makeLesson());
}

const okProbe: KnowledgeRuntimeProbe = {
  pageReachable: () => true,
  selectorPresent: () => true,
  recipeReachable: () => true,
};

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

describe('verifyKnowledgeOnUse 复用前核验', () => {
  it('全部通过时更新验证时间并保持可用', async () => {
    const store = newStore();
    seed(store);
    const probe: KnowledgeRuntimeProbe = {
      pageReachable: () => true,
      selectorPresent: () => true,
      recipeReachable: () => true,
    };
    const result = await verifyKnowledgeOnUse(store, {
      currentVersionRef: 'commit:abc1234',
      probe,
      now: new Date(T1),
    });
    expect(result.failed).toEqual([]);
    expect(result.stale).toEqual([]);
    expect(result.verified).toEqual(
      expect.arrayContaining([
        { kind: 'map', id: 'map-1', reasons: [] },
        { kind: 'recipe', id: 'rcp-login', reasons: [] },
        { kind: 'lesson', id: 'lsn-1', reasons: [] },
      ]),
    );
    expect(result.verified).toHaveLength(3);
    const map = store.readMap();
    expect(map?.verified_at).toBe(T1);
    expect(map?.stale.is_stale).toBe(false);
    const recipe = store.readRecipe('rcp-login');
    expect(recipe?.verified_at).toBe(T1);
    expect(recipe?.stale?.is_stale).toBe(false);
    const lesson = store.readLessons()[0];
    expect(lesson?.last_verified_at).toBe(T1);
    expect(lesson?.validity.verified_at).toBe(T1);
    expect(lesson?.status).toBe('active');
  });

  it('版本不一致、过期与运行时失效时标记 stale', async () => {
    const store = newStore();
    store.saveProfile(makeProfile());
    store.saveMap(makeMap());
    store.saveRecipe(makeRecipe());
    store.saveRecipe(
      makeRecipe('rcp-expired', {
        version_ref: 'commit:new',
        validity: { verify_on_use: true, version_ref: 'commit:new', expires_at: '2026-12-24T00:00:00.000Z' },
      }),
    );
    store.upsertLesson(makeLesson());
    store.upsertLesson(
      makeLesson('lsn-expired', {
        validity: { version_ref: 'commit:new', expires_at: '2026-12-24T00:00:00.000Z', verify_on_use: true },
      }),
    );
    const probe: KnowledgeRuntimeProbe = {
      pageReachable: () => false,
      selectorPresent: () => false,
      recipeReachable: () => false,
    };
    const result = await verifyKnowledgeOnUse(store, {
      currentVersionRef: 'commit:new',
      probe,
      now: new Date(T1),
    });
    expect(result.verified).toEqual([]);
    const staleMap = result.stale.find((item) => item.kind === 'map' && item.id === 'map-1');
    expect(staleMap?.reasons).toEqual([
      'knowledge_version_mismatch:expected=commit:new,actual=commit:abc1234',
    ]);
    const stalePage = result.stale.find((item) => item.id === 'pg-login');
    expect(stalePage?.reasons).toEqual(['runtime_unreachable:pg-login']);
    const staleRecipe = result.stale.find((item) => item.id === 'rcp-login');
    expect(staleRecipe?.reasons).toEqual(
      expect.arrayContaining([
        'knowledge_version_mismatch:expected=commit:new,actual=commit:abc1234',
        'runtime_unreachable:rcp-login',
      ]),
    );
    expect(result.stale.find((item) => item.id === 'rcp-expired')?.reasons).toContain(
      'knowledge_stale:expired',
    );
    expect(result.stale.find((item) => item.id === 'lsn-1')?.reasons).toContain(
      'knowledge_version_mismatch:expected=commit:new,actual=commit:abc1234',
    );
    expect(result.stale.find((item) => item.id === 'lsn-expired')?.reasons).toEqual(
      expect.arrayContaining(['knowledge_stale:expired']),
    );

    const map = store.readMap();
    expect(map?.stale.is_stale).toBe(true);
    expect(map?.stale.reasons).toEqual(
      expect.arrayContaining([
        'knowledge_version_mismatch:expected=commit:new,actual=commit:abc1234',
        'runtime_unreachable:pg-login',
      ]),
    );
    expect(store.readRecipe('rcp-login')?.stale?.is_stale).toBe(true);
    expect(store.readLessons().find((item) => item.lesson_id === 'lsn-1')?.status).toBe('stale');
  });

  it('缺少 version_ref 或未提供当前版本时按规则判定', async () => {
    const store = newStore();
    const map = makeMap();
    delete map.version_ref;
    store.saveMap(map);
    const recipeNoVersion = makeRecipe('rcp-nover', {
      validity: { verify_on_use: true },
    });
    delete (recipeNoVersion as unknown as Record<string, unknown>).version_ref;
    store.saveRecipe(recipeNoVersion);
    const withCurrent = await verifyKnowledgeOnUse(store, {
      currentVersionRef: 'commit:abc1234',
      probe: okProbe,
      now: new Date(T1),
    });
    expect(withCurrent.stale.find((item) => item.id === 'map-1')?.reasons).toContain(
      'knowledge_version_mismatch:missing(commit:abc1234)',
    );
    expect(withCurrent.stale.find((item) => item.id === 'rcp-nover')?.reasons).toContain(
      'knowledge_version_mismatch:missing(commit:abc1234)',
    );
    const withoutCurrent = await verifyKnowledgeOnUse(store, {
      probe: okProbe,
      now: new Date(T1),
    });
    expect(withoutCurrent.verified.find((item) => item.id === 'map-1')).toBeDefined();
    expect(withoutCurrent.verified.find((item) => item.id === 'rcp-nover')).toBeDefined();
  });

  it('探测异常归入 failed 且不误标 stale', async () => {
    const store = newStore();
    seed(store);
    const result = await verifyKnowledgeOnUse(store, {
      probe: {
        pageReachable: () => {
          throw new Error('network down');
        },
        recipeReachable: () => {
          throw new Error('timeout');
        },
      },
      now: new Date(T1),
    });
    expect(result.failed).toEqual(
      expect.arrayContaining([
        { kind: 'map', id: 'pg-login', reasons: ['probe_error:page:pg-login:network down'] },
        { kind: 'recipe', id: 'rcp-login', reasons: ['probe_error:recipe:rcp-login:timeout'] },
      ]),
    );
    expect(store.readMap()?.stale.is_stale).toBe(false);
    expect(store.readRecipe('rcp-login')?.stale?.is_stale).not.toBe(true);

    const selectorFailure = await verifyKnowledgeOnUse(store, {
      probe: {
        pageReachable: () => true,
        selectorPresent: () => {
          throw new Error('selector timeout');
        },
      },
      now: new Date(T1),
    });
    expect(selectorFailure.failed).toEqual(
      expect.arrayContaining([
        {
          kind: 'map',
          id: 'pg-login',
          reasons: ['probe_error:selector:pg-login:#username:selector timeout'],
        },
      ]),
    );
  });

  it('按 id 精确核验页面、地图、配方、经验与未知项', async () => {
    const store = newStore();
    store.saveProfile(makeProfile());
    const map = makeMap();
    map.pages.push({
      page_id: 'pg-articles',
      url_pattern: '/articles',
      title: '文章列表',
      key_selectors: [],
      fields_summary: [],
      state: 'view',
    });
    map.nav_graph.nodes.push({
      node_id: 'nav-articles',
      page_id: 'pg-articles',
      label: '文章',
      menu_path: ['文章'],
      selectors: ['nav a'],
      reachable_by: { kind: 'url' },
      verified: false,
    });
    store.saveMap(map);
    store.saveRecipe(makeRecipe());
    store.upsertLesson(makeLesson('lsn-1'));
    store.upsertLesson(makeLesson('lsn-retracted', { status: 'retracted' }));

    const pageVerified = await verifyKnowledgeOnUse(store, {
      ids: ['pg-login'],
      currentVersionRef: 'commit:abc1234',
      probe: okProbe,
      now: new Date(T1),
    });
    expect(pageVerified.verified).toEqual([{ kind: 'map', id: 'pg-login', reasons: [] }]);
    expect(pageVerified.stale).toEqual([]);

    const pageStale = await verifyKnowledgeOnUse(store, {
      ids: ['pg-login'],
      currentVersionRef: 'commit:other',
      probe: { pageReachable: () => false },
      now: new Date(T1),
    });
    expect(pageStale.stale).toEqual([
      {
        kind: 'map',
        id: 'pg-login',
        reasons: [
          'knowledge_version_mismatch:expected=commit:other,actual=commit:abc1234',
          'runtime_unreachable:pg-login',
        ],
      },
    ]);

    const mapVerified = await verifyKnowledgeOnUse(store, {
      ids: ['map-1'],
      probe: okProbe,
      now: new Date(T1),
    });
    expect(mapVerified.verified).toEqual([
      { kind: 'map', id: 'map-1', reasons: [] },
    ]);

    const mapFailed = await verifyKnowledgeOnUse(store, {
      ids: ['map-1'],
      probe: {
        pageReachable: () => {
          throw new Error('boom');
        },
      },
      now: new Date(T1),
    });
    expect(mapFailed.failed).toEqual([
      {
        kind: 'map',
        id: 'map-1',
        reasons: [
          'probe_error:page:pg-login:boom',
          'probe_error:page:pg-articles:boom',
        ],
      },
    ]);
    expect(store.readMap()?.verify_blocked?.reasons).toEqual([
      'probe_error:page:pg-login:boom',
      'probe_error:page:pg-articles:boom',
    ]);
    expect(
      checkExpectedItemKnowledgeSource({ kind: 'knowledge', ref: 'map:map-1' }, store).reason_code,
    ).toBe('knowledge_stale');

    const mapStale = await verifyKnowledgeOnUse(store, {
      ids: ['map-1'],
      probe: { pageReachable: () => false },
      now: new Date(T1),
    });
    expect(mapStale.stale).toEqual([
      {
        kind: 'map',
        id: 'map-1',
        reasons: ['runtime_unreachable:pg-login', 'runtime_unreachable:pg-articles'],
      },
    ]);

    const unknown = await verifyKnowledgeOnUse(store, {
      ids: ['pg-login', 'nope', 'lsn-retracted'],
      probe: okProbe,
      now: new Date(T1),
    });
    expect(unknown.failed).toEqual(
      expect.arrayContaining([
        { kind: 'unknown', id: 'nope', reasons: ['knowledge_not_found'] },
        { kind: 'lesson', id: 'lsn-retracted', reasons: ['lesson_retracted'] },
      ]),
    );

    const allMode = await verifyKnowledgeOnUse(store, {
      probe: okProbe,
      now: new Date(T1),
    });
    expect(allMode.verified.find((item) => item.id === 'lsn-retracted')).toBeUndefined();
    expect(allMode.failed.find((item) => item.id === 'lsn-retracted')).toBeUndefined();
  });

  it('缺少运行时探针时不得判 verified、不得清除 stale 或刷新 verified_at', async () => {
    const store = newStore();
    seed(store);
    markKnowledgeStale(store, {
      kind: 'map',
      reasons: ['runtime_unreachable:pg-login'],
      now: new Date(T0),
    });
    const beforeMap = store.readMap();
    const beforeRecipe = store.readRecipe('rcp-login');
    const result = await verifyKnowledgeOnUse(store, {
      currentVersionRef: 'commit:abc1234',
      now: new Date(T1),
    });
    expect(result.verified).toEqual([{ kind: 'lesson', id: 'lsn-1', reasons: [] }]);
    expect(result.failed).toEqual(
      expect.arrayContaining([
        { kind: 'map', id: 'pg-login', reasons: ['probe_unavailable:pageReachable'] },
        { kind: 'recipe', id: 'rcp-login', reasons: ['probe_unavailable:recipeReachable'] },
      ]),
    );
    expect(store.readMap()?.stale.is_stale).toBe(true);
    expect(store.readMap()?.verified_at).toBe(beforeMap?.verified_at);
    expect(store.readRecipe('rcp-login')?.verified_at).toBe(beforeRecipe?.verified_at);
  });

  it('缺少选择器探针或页面不可达时不判 verified', async () => {
    const store = newStore();
    seed(store);
    const missingSelector = await verifyKnowledgeOnUse(store, {
      probe: { pageReachable: () => true },
      now: new Date(T1),
    });
    expect(missingSelector.failed).toEqual(
      expect.arrayContaining([
        { kind: 'map', id: 'pg-login', reasons: ['probe_unavailable:selectorPresent'] },
        { kind: 'recipe', id: 'rcp-login', reasons: ['probe_unavailable:recipeReachable'] },
      ]),
    );
    expect(store.readMap()?.stale.is_stale).toBe(false);
    expect(store.readMap()?.verified_at).toBe(T0);

    const unreachable = await verifyKnowledgeOnUse(store, {
      probe: { pageReachable: () => false, recipeReachable: () => false },
      now: new Date(T1),
    });
    expect(unreachable.stale).toEqual(
      expect.arrayContaining([
        { kind: 'map', id: 'pg-login', reasons: ['runtime_unreachable:pg-login'] },
        { kind: 'recipe', id: 'rcp-login', reasons: ['runtime_unreachable:rcp-login'] },
      ]),
    );
  });

  it('异步探测期间的并发写入不会丢失', async () => {
    const store = newStore();
    store.saveMap(makeMap());
    const probe: KnowledgeRuntimeProbe = {
      pageReachable: async (page) => {
        if (page.page_id === 'pg-login') {
          const writer = new KnowledgeStore(store.projectDir);
          const current = writer.readMap();
          if (!current) {
            throw new Error('map missing');
          }
          writer.saveMap({
            ...current,
            pages: [
              ...current.pages,
              {
                page_id: 'pg-new',
                url_pattern: '/new',
                title: '新增页面',
                key_selectors: [],
                fields_summary: [],
                state: 'view',
              },
            ],
          });
        }
        return true;
      },
      selectorPresent: () => true,
    };
    const result = await verifyKnowledgeOnUse(store, { probe, now: new Date(T1) });
    const map = store.readMap();
    expect(map?.pages.map((page) => page.page_id)).toEqual(['pg-login', 'pg-new']);
    expect(result.failed).toEqual(
      expect.arrayContaining([
        {
          kind: 'map',
          id: 'pg-new',
          reasons: ['probe_unavailable:page_changed_during_verify'],
        },
      ]),
    );
    expect(map?.stale.is_stale).toBe(false);
  });

  it('配方在探测期间被并发修改时不套用旧探测结果', async () => {
    const store = newStore();
    store.saveRecipe(makeRecipe());
    const probe: KnowledgeRuntimeProbe = {
      recipeReachable: async () => {
        const writer = new KnowledgeStore(store.projectDir, { now: () => new Date(T2) });
        const current = writer.readRecipe('rcp-login');
        if (!current) {
          throw new Error('recipe missing');
        }
        writer.saveRecipe({ ...current, title: '并发更新' });
        return true;
      },
    };
    const result = await verifyKnowledgeOnUse(store, { probe, now: new Date(T1) });
    expect(result.failed).toEqual([
      {
        kind: 'recipe',
        id: 'rcp-login',
        reasons: ['probe_unavailable:recipe_changed_during_verify'],
      },
    ]);
    expect(store.readRecipe('rcp-login')).toMatchObject({ title: '并发更新', version: 2 });
  });

  it('markStale=false 时只做核验不写回', async () => {
    const store = newStore();
    seed(store);
    await verifyKnowledgeOnUse(store, {
      currentVersionRef: 'commit:other',
      markStale: false,
      now: new Date(T1),
    });
    expect(store.readMap()?.stale.is_stale).toBe(false);
    expect(store.readRecipe('rcp-login')?.stale?.is_stale).not.toBe(true);
    expect(store.readLessons()[0]?.status).toBe('active');
  });

  it('失效后经重新验证可恢复为 active', async () => {
    const store = newStore();
    seed(store);
    await verifyKnowledgeOnUse(store, {
      ids: ['lsn-1'],
      currentVersionRef: 'commit:other',
      now: new Date(T1),
    });
    expect(store.readLessons()[0]?.status).toBe('stale');
    await verifyKnowledgeOnUse(store, {
      ids: ['lsn-1'],
      currentVersionRef: 'commit:abc1234',
      now: new Date(T2),
    });
    expect(store.readLessons()[0]?.status).toBe('active');
  });

  it('页面可达但关键选择器缺失时标记 stale 并拒绝复用', async () => {
    const store = newStore();
    seed(store);
    const result = await verifyKnowledgeOnUse(store, {
      probe: {
        pageReachable: () => true,
        selectorPresent: () => false,
        recipeReachable: () => true,
      },
      currentVersionRef: 'commit:abc1234',
      now: new Date(T1),
    });
    expect(result.failed).toEqual([]);
    expect(result.stale).toEqual(
      expect.arrayContaining([
        {
          kind: 'map',
          id: 'pg-login',
          reasons: ['selector_missing:pg-login:#username'],
        },
      ]),
    );
    const map = store.readMap();
    expect(map?.stale.is_stale).toBe(true);
    expect(map?.stale.reasons).toContain('selector_missing:pg-login:#username');
    expect(map?.verify_blocked).toBeUndefined();
    expect(
      checkExpectedItemKnowledgeSource(
        { kind: 'knowledge', ref: 'map:map-1' },
        store,
        { currentVersionRef: 'commit:abc1234', now: new Date(T1) },
      ).reason_code,
    ).toBe('knowledge_stale');
  });

  it('未通过核验的资产被显式阻断复用，重新核验通过后恢复', async () => {
    const store = newStore();
    seed(store);
    const noProbe = await verifyKnowledgeOnUse(store, {
      currentVersionRef: 'commit:abc1234',
      now: new Date(T1),
    });
    expect(noProbe.failed).toEqual(
      expect.arrayContaining([
        { kind: 'map', id: 'pg-login', reasons: ['probe_unavailable:pageReachable'] },
        { kind: 'recipe', id: 'rcp-login', reasons: ['probe_unavailable:recipeReachable'] },
      ]),
    );
    expect(store.readMap()?.stale.is_stale).toBe(false);
    expect(store.readRecipe('rcp-login')?.stale?.is_stale).not.toBe(true);
    expect(store.readMap()?.verify_blocked?.reasons).toContain(
      'probe_unavailable:pageReachable',
    );
    expect(store.readRecipe('rcp-login')?.verify_blocked?.reasons).toContain(
      'probe_unavailable:recipeReachable',
    );
    expect(
      checkExpectedItemKnowledgeSource({ kind: 'knowledge', ref: 'map:map-1' }, store)
        .reason_code,
    ).toBe('knowledge_stale');
    expect(
      checkExpectedItemKnowledgeSource({ kind: 'knowledge', ref: 'recipe:rcp-login' }, store)
        .reason_code,
    ).toBe('knowledge_stale');

    const pageFailure = await verifyKnowledgeOnUse(store, {
      ids: ['pg-login'],
      probe: {
        pageReachable: () => {
          throw new Error('boom');
        },
      },
      now: new Date(T2),
    });
    expect(pageFailure.failed).toEqual([
      { kind: 'map', id: 'pg-login', reasons: ['probe_error:page:pg-login:boom'] },
    ]);
    expect(store.readMap()?.verify_blocked?.reasons).toEqual([
      'probe_error:page:pg-login:boom',
    ]);

    const probeError = await verifyKnowledgeOnUse(store, {
      currentVersionRef: 'commit:abc1234',
      probe: {
        pageReachable: () => {
          throw new Error('network');
        },
        recipeReachable: () => {
          throw new Error('timeout');
        },
      },
      now: new Date(T2),
    });
    expect(probeError.failed).toEqual(
      expect.arrayContaining([
        { kind: 'map', id: 'pg-login', reasons: ['probe_error:page:pg-login:network'] },
        { kind: 'recipe', id: 'rcp-login', reasons: ['probe_error:recipe:rcp-login:timeout'] },
      ]),
    );

    const recovered = await verifyKnowledgeOnUse(store, {
      currentVersionRef: 'commit:abc1234',
      probe: okProbe,
      now: new Date(T2),
    });
    expect(recovered.failed).toEqual([]);
    expect(store.readMap()?.verify_blocked).toBeUndefined();
    expect(store.readRecipe('rcp-login')?.verify_blocked).toBeUndefined();
    expect(
      checkExpectedItemKnowledgeSource({ kind: 'knowledge', ref: 'map:map-1' }, store).allowed,
    ).toBe(true);
    expect(
      checkExpectedItemKnowledgeSource({ kind: 'knowledge', ref: 'recipe:rcp-login' }, store)
        .allowed,
    ).toBe(true);
  });

  it('地图在探测期间仅更新元数据时不套用旧探测结果', async () => {
    const store = newStore();
    store.saveMap(makeMap());
    const probe: KnowledgeRuntimeProbe = {
      pageReachable: async () => {
        const writer = new KnowledgeStore(store.projectDir, { now: () => new Date(T2) });
        const current = writer.readMap();
        if (!current) {
          throw new Error('map missing');
        }
        writer.saveMap({
          ...current,
          stale: { is_stale: true, reasons: ['concurrent'], marked_at: T2 },
        });
        return true;
      },
      selectorPresent: () => true,
    };
    const result = await verifyKnowledgeOnUse(store, { probe, now: new Date(T1) });
    expect(result.failed).toContainEqual({
      kind: 'map',
      id: 'pg-login',
      reasons: ['probe_unavailable:map_changed_during_verify'],
    });
    expect(result.verified.find((item) => item.kind === 'map')).toBeUndefined();
    const map = store.readMap();
    expect(map?.stale).toMatchObject({ is_stale: true, reasons: ['concurrent'] });
    expect(map?.updated_at).toBe(T2);
    expect(map?.verify_blocked).toBeUndefined();
  });

  it('空页面地图在探测期间被写入时不套用旧结果', async () => {
    const store = newStore();
    store.saveMap(makeMap({ pages: [], nav_graph: { nodes: [], edges: [] }, recipe_ids: [] }));
    store.saveRecipe(makeRecipe());
    const concurrentProbe = (reason: string): KnowledgeRuntimeProbe => ({
      recipeReachable: async () => {
        const writer = new KnowledgeStore(store.projectDir, { now: () => new Date(T2) });
        const current = writer.readMap();
        if (!current) {
          throw new Error('map missing');
        }
        writer.saveMap({
          ...current,
          stale: { is_stale: true, reasons: [reason], marked_at: T2 },
        });
        return true;
      },
    });
    const all = await verifyKnowledgeOnUse(store, {
      probe: concurrentProbe('concurrent'),
      now: new Date(T1),
    });
    expect(all.failed).toContainEqual({
      kind: 'map',
      id: 'map-1',
      reasons: ['probe_unavailable:map_changed_during_verify'],
    });
    expect(store.readMap()?.stale).toMatchObject({
      is_stale: true,
      reasons: ['concurrent'],
    });

    const targeted = await verifyKnowledgeOnUse(store, {
      ids: ['map-1', 'rcp-login'],
      probe: concurrentProbe('concurrent-2'),
      now: new Date(T1),
    });
    expect(targeted.failed).toContainEqual({
      kind: 'map',
      id: 'map-1',
      reasons: ['probe_unavailable:map_changed_during_verify'],
    });
    expect(store.readMap()?.stale).toMatchObject({
      is_stale: true,
      reasons: ['concurrent-2'],
    });
  });

  it('配方在探测期间仅更新元数据时不套用旧探测结果', async () => {
    const store = newStore();
    store.saveRecipe(makeRecipe());
    const probe: KnowledgeRuntimeProbe = {
      recipeReachable: async () => {
        const writer = new KnowledgeStore(store.projectDir, { now: () => new Date(T2) });
        writer.updateRecipeState('rcp-login', (current) => ({
          ...current,
          stale: { is_stale: true, reasons: ['concurrent'], marked_at: T2 },
          updated_at: T2,
        }));
        return true;
      },
    };
    const result = await verifyKnowledgeOnUse(store, { probe, now: new Date(T1) });
    expect(result.failed).toEqual([
      {
        kind: 'recipe',
        id: 'rcp-login',
        reasons: ['probe_unavailable:recipe_changed_during_verify'],
      },
    ]);
    expect(result.verified.find((item) => item.id === 'rcp-login')).toBeUndefined();
    const recipe = store.readRecipe('rcp-login');
    expect(recipe?.version).toBe(1);
    expect(recipe?.stale).toMatchObject({ is_stale: true, reasons: ['concurrent'] });
    expect(recipe?.verify_blocked).toBeUndefined();
  });
});

describe('recordKnowledgeReuse 与 markKnowledgeStale', () => {
  it('记录复用会清除陈旧标记、累加计数并保留来源任务', () => {
    const store = newStore();
    seed(store);
    markKnowledgeStale(store, {
      kind: 'map',
      reasons: ['runtime_unreachable:pg-login', 'runtime_unreachable:pg-login'],
      now: new Date(T1),
    });
    markKnowledgeStale(store, {
      kind: 'recipe',
      id: 'rcp-login',
      reasons: ['selector_missing'],
      now: new Date(T1),
    });
    markKnowledgeStale(store, {
      kind: 'lesson',
      id: 'lsn-1',
      reasons: ['outdated'],
      now: new Date(T1),
    });

    const mapEntry = recordKnowledgeReuse(store, {
      kind: 'map',
      taskId: 'task-new',
      now: new Date(T2),
    });
    expect(mapEntry).toEqual({ kind: 'map', id: 'map-1', reasons: [] });
    expect(store.readMap()?.stale.is_stale).toBe(false);
    expect(store.readMap()?.source_task_id).toBe('task-origin');
    expect(store.readMap()?.verified_at).toBe(T2);

    const recipeEntry = recordKnowledgeReuse(store, {
      kind: 'recipe',
      id: 'rcp-login',
      taskId: 'task-new',
      now: new Date(T2),
    });
    expect(recipeEntry.id).toBe('rcp-login');
    expect(store.readRecipe('rcp-login')?.stale?.is_stale).toBe(false);
    expect(store.readRecipe('rcp-login')?.source_task_id).toBe('task-new');

    const lessonEntry = recordKnowledgeReuse(store, {
      kind: 'lesson',
      id: 'lsn-1',
      taskId: 'task-other',
      now: new Date(T2),
    });
    expect(lessonEntry.id).toBe('lsn-1');
    const lesson = store.readLessons()[0];
    expect(lesson?.status).toBe('active');
    expect(lesson?.usage_count).toBe(1);
    expect(lesson?.last_verified_at).toBe(T2);
    expect(lesson?.source_task_id).toBe('task-origin');
  });

  it('缺少资源与参数时给出稳定错误', () => {
    const empty = newStore();
    expect(errorOf(() => recordKnowledgeReuse(empty, { kind: 'map' })).code).toBe('NOT_FOUND');
    expect(errorOf(() => recordKnowledgeReuse(empty, { kind: 'recipe' })).code).toBe('USAGE');
    expect(errorOf(() => recordKnowledgeReuse(empty, { kind: 'recipe', id: 'x' })).code).toBe(
      'NOT_FOUND',
    );
    expect(errorOf(() => recordKnowledgeReuse(empty, { kind: 'lesson' })).code).toBe('USAGE');
    expect(errorOf(() => recordKnowledgeReuse(empty, { kind: 'lesson', id: 'x' })).code).toBe(
      'NOT_FOUND',
    );
    expect(errorOf(() => markKnowledgeStale(empty, { kind: 'map', reasons: ['x'] })).code).toBe(
      'NOT_FOUND',
    );
    expect(errorOf(() => markKnowledgeStale(empty, { kind: 'recipe', reasons: ['x'] })).code).toBe(
      'USAGE',
    );
    expect(errorOf(() => markKnowledgeStale(empty, { kind: 'lesson', reasons: ['x'] })).code).toBe(
      'USAGE',
    );
    expect(
      errorOf(() =>
        markKnowledgeStale(empty, { kind: 'map', reasons: ['   '] }),
      ).code,
    ).toBe('USAGE');
    expect(
      errorOf(() =>
        markKnowledgeStale(empty, { kind: 'lesson', id: 'x', reasons: ['y'] }),
      ).code,
    ).toBe('NOT_FOUND');
  });

  it('地图无来源任务时记录新来源任务', () => {
    const store = newStore();
    const map = makeMap();
    delete map.source_task_id;
    store.saveMap(map);
    recordKnowledgeReuse(store, { kind: 'map', taskId: 'task-9', now: new Date(T1) });
    expect(store.readMap()?.source_task_id).toBe('task-9');
  });

  it('记录复用缺少来源任务时不写 source_task_id', () => {
    const store = newStore();
    store.saveRecipe(makeRecipe());
    recordKnowledgeReuse(store, { kind: 'recipe', id: 'rcp-login', now: new Date(T1) });
    expect(store.readRecipe('rcp-login')?.source_task_id).toBeUndefined();
  });
});

describe('verify 边界', () => {
  it('无任何知识文件时返回空结果', async () => {
    const store = newStore();
    const result = await verifyKnowledgeOnUse(store, { now: new Date(T0) });
    expect(result).toEqual({ verified: [], stale: [], failed: [] });
  });

  it('无法解析的有效期按失效处理', async () => {
    const stub = {
      readMap: () => null,
      readRecipes: () => [
        makeRecipe('rcp-bad-expiry', {
          validity: { verify_on_use: true, expires_at: 'not-a-date' },
        }),
      ],
      readLessons: () => [],
      transaction: (action: () => unknown) => action(),
    } as unknown as KnowledgeStore;
    const result = await verifyKnowledgeOnUse(stub, {
      markStale: false,
      now: new Date(T0),
    });
    expect(result.stale).toEqual([
      { kind: 'recipe', id: 'rcp-bad-expiry', reasons: ['knowledge_stale:invalid_expires_at'] },
    ]);
  });
});
