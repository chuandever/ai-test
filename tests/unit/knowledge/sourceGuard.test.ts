import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { V1Error } from '../../../src/contracts/errors.js';
import {
  assertExpectedItemKnowledgeSource,
  checkExpectedItemKnowledgeSource,
  isLessonKnowledgeRef,
  KnowledgeStore,
} from '../../../src/knowledge/index.js';
import type {
  KnowledgeLessonDoc,
  KnowledgeMapDoc,
  KnowledgeProfileDoc,
  KnowledgeRecipeDoc,
} from '../../../src/knowledge/types.js';
import { cleanup, tempDir } from '../../helpers.js';
import {
  makeLesson,
  makeMap,
  makeProfile,
  makeRecipe,
  T0,
} from './fixtures.js';

const dirs: string[] = [];

function newStore(): KnowledgeStore {
  const dir = tempDir('aitest-guard-');
  dirs.push(dir);
  const store = new KnowledgeStore(dir, { now: () => new Date(T0) });
  store.saveProfile(makeProfile());
  store.saveMap(makeMap());
  store.saveRecipe(makeRecipe());
  store.upsertLesson(makeLesson());
  return store;
}

function stubStore(input: {
  profile?: KnowledgeProfileDoc | null;
  map?: KnowledgeMapDoc | null;
  recipes?: KnowledgeRecipeDoc[];
  lessons?: KnowledgeLessonDoc[];
}): KnowledgeStore {
  return {
    readProfile: () => input.profile ?? null,
    readMap: () => input.map ?? null,
    readRecipes: () => input.recipes ?? [],
    readRecipe: (id: string) => (input.recipes ?? []).find((item) => item.recipe_id === id) ?? null,
    readLessons: () => input.lessons ?? [],
  } as unknown as KnowledgeStore;
}

afterEach(() => {
  while (dirs.length > 0) {
    cleanup(dirs.pop() as string);
  }
});

describe('ExpectedItem.source 知识来源校验', () => {
  it('非 knowledge 来源直接放行', () => {
    expect(
      checkExpectedItemKnowledgeSource({ kind: 'requirement', ref: 'AC-1' }, null),
    ).toEqual({ allowed: true, reason_code: null, message: '' });
  });

  it('lessons 引用被拒绝', () => {
    const store = newStore();
    for (const ref of [
      'lesson:lsn-1',
      'lessons:lsn-1',
      'lsn-1',
      'lesson/lsn-1',
      'knowledge/v1/lessons.jsonl#lsn-1',
      'lessons.jsonl',
    ]) {
      const result = checkExpectedItemKnowledgeSource({ kind: 'knowledge', ref }, store);
      expect(result.allowed).toBe(false);
      expect(result.reason_code).toBe('case_static_invalid');
      expect(result.message).toContain('lessons');
    }
    expect(
      checkExpectedItemKnowledgeSource(
        { kind: 'knowledge', ref: 'custom-ref', locator: 'knowledge/v1/lessons.jsonl' },
        store,
      ).reason_code,
    ).toBe('case_static_invalid');
    expect(
      checkExpectedItemKnowledgeSource({ kind: 'knowledge', ref: 'lsn-1' }, null).allowed,
    ).toBe(false);
  });

  it('isLessonKnowledgeRef 识别各类写法', () => {
    expect(isLessonKnowledgeRef('')).toBe(false);
    expect(isLessonKnowledgeRef('rcp-login')).toBe(false);
    expect(isLessonKnowledgeRef('lesson:1')).toBe(true);
    expect(isLessonKnowledgeRef('LSNS/x')).toBe(false);
    expect(isLessonKnowledgeRef('lessons/abc')).toBe(true);
    expect(isLessonKnowledgeRef('abc', new Set(['abc']))).toBe(true);
    expect(isLessonKnowledgeRef('lsn-abc')).toBe(true);
  });

  it('按 store 解析 profile/map/recipe 引用', () => {
    const store = newStore();
    const allowedRefs = [
      'profile:profile-1',
      'knowledge/v1/profile.yaml',
      'profile-1',
      'profile',
      'map:map-1',
      'knowledge/v1/map.json',
      'knowledge/v1/map.json#pg-login',
      'knowledge/v1/map.json?x=1',
      'map-1',
      'map',
      'recipe:rcp-login',
      'recipe:rcp-login.yaml#step1',
      'recipe:rcp-login?x=1',
      'recipes/rcp-login.yaml',
      'knowledge/v1/recipes/rcp-login.yaml#step-1',
      'rcp-login',
    ];
    for (const ref of allowedRefs) {
      const result = checkExpectedItemKnowledgeSource(
        { kind: 'knowledge', ref },
        store,
        { currentVersionRef: 'commit:abc1234', now: new Date(T0) },
      );
      expect(result, ref).toEqual({ allowed: true, reason_code: null, message: '' });
    }
    for (const ref of ['profile:missing', 'map:missing', 'recipe:missing', 'unknown-ref', 'recipe:bad/id']) {
      const result = checkExpectedItemKnowledgeSource({ kind: 'knowledge', ref }, store);
      expect(result.allowed, ref).toBe(false);
      expect(result.reason_code, ref).toBe('case_expected_item_without_source');
    }
  });

  it('无 store 时 fail-closed 拒绝，空 store 也拒绝', () => {
    expect(
      checkExpectedItemKnowledgeSource({ kind: 'knowledge', ref: 'recipe:rcp-login' }, null),
    ).toMatchObject({
      allowed: false,
      reason_code: 'case_expected_item_without_source',
    });
    expect(() =>
      assertExpectedItemKnowledgeSource({ kind: 'knowledge', ref: 'recipe:rcp-login' }, null),
    ).toThrowError(/知识库存储/);
    const empty = new KnowledgeStore(tempDir('aitest-guard-empty-'));
    dirs.push(empty.projectDir);
    expect(
      checkExpectedItemKnowledgeSource({ kind: 'knowledge', ref: 'recipe:rcp-login' }, empty)
        .reason_code,
    ).toBe('case_expected_item_without_source');
  });

  it('stale、过期与版本不一致的知识资产被拒绝', () => {
    const staleStore = newStore();
    staleStore.saveMap(
      makeMap({ stale: { is_stale: true, reasons: ['runtime'], marked_at: T0 } }),
    );
    staleStore.saveRecipe(
      makeRecipe('rcp-login', { stale: { is_stale: true, reasons: ['old'] } }),
    );
    expect(
      checkExpectedItemKnowledgeSource({ kind: 'knowledge', ref: 'map:map-1' }, staleStore)
        .reason_code,
    ).toBe('knowledge_stale');
    expect(
      checkExpectedItemKnowledgeSource({ kind: 'knowledge', ref: 'recipe:rcp-login' }, staleStore)
        .reason_code,
    ).toBe('knowledge_stale');

    const expiredStore = newStore();
    expiredStore.saveProfile(
      makeProfile({
        validity: {
          version_ref: 'commit:abc1234',
          verified_at: T0,
          expires_at: '2026-12-01T00:00:00.000Z',
          verify_on_use: true,
        },
      }),
    );
    expiredStore.saveRecipe(
      makeRecipe('rcp-login', {
        validity: {
          verify_on_use: true,
          expires_at: '2026-12-01T00:00:00.000Z',
        },
      }),
    );
    expect(
      checkExpectedItemKnowledgeSource({ kind: 'knowledge', ref: 'profile:profile-1' }, expiredStore)
        .reason_code,
    ).toBe('knowledge_stale');
    expect(
      checkExpectedItemKnowledgeSource({ kind: 'knowledge', ref: 'recipe:rcp-login' }, expiredStore)
        .reason_code,
    ).toBe('knowledge_stale');

    const versionStore = newStore();
    expect(
      checkExpectedItemKnowledgeSource(
        { kind: 'knowledge', ref: 'map:map-1' },
        versionStore,
        { currentVersionRef: 'commit:other' },
      ).reason_code,
    ).toBe('knowledge_version_mismatch');
    expect(
      checkExpectedItemKnowledgeSource(
        { kind: 'knowledge', ref: 'profile:profile-1' },
        versionStore,
        { currentVersionRef: 'commit:other' },
      ).reason_code,
    ).toBe('knowledge_version_mismatch');
    expect(
      checkExpectedItemKnowledgeSource(
        { kind: 'knowledge', ref: 'recipe:rcp-login' },
        versionStore,
        { currentVersionRef: 'commit:other' },
      ).reason_code,
    ).toBe('knowledge_version_mismatch');
  });

  it('最近一次核验未通过的资产被阻断，原因为空或格式异常时不阻断', () => {
    const blockedStore = stubStore({
      map: makeMap({
        verify_blocked: { reasons: ['probe_unavailable:pageReachable'], blocked_at: T0 },
      }),
      recipes: [
        makeRecipe('rcp-blocked', {
          verify_blocked: { reasons: ['probe_error:recipe:rcp-blocked:timeout'], blocked_at: T0 },
        }),
      ],
      lessons: [],
    });
    for (const ref of ['map:map-1', 'recipe:rcp-blocked']) {
      const result = checkExpectedItemKnowledgeSource({ kind: 'knowledge', ref }, blockedStore);
      expect(result.allowed, ref).toBe(false);
      expect(result.reason_code, ref).toBe('knowledge_stale');
      expect(result.message, ref).toContain('最近一次复用前核验未通过');
    }

    const emptyReasonsStore = stubStore({
      map: makeMap({ verify_blocked: { reasons: [], blocked_at: T0 } }),
      recipes: [
        makeRecipe('rcp-empty', { verify_blocked: { reasons: ['  '], blocked_at: T0 } }),
      ],
      lessons: [],
    });
    expect(
      checkExpectedItemKnowledgeSource({ kind: 'knowledge', ref: 'map:map-1' }, emptyReasonsStore)
        .allowed,
    ).toBe(true);
    expect(
      checkExpectedItemKnowledgeSource(
        { kind: 'knowledge', ref: 'recipe:rcp-empty' },
        emptyReasonsStore,
      ).allowed,
    ).toBe(true);

    const malformedStore = stubStore({
      map: {
        ...makeMap(),
        verify_blocked: { reasons: 'invalid', blocked_at: T0 },
      } as unknown as KnowledgeMapDoc,
      lessons: [],
    });
    expect(
      checkExpectedItemKnowledgeSource({ kind: 'knowledge', ref: 'map:map-1' }, malformedStore)
        .allowed,
    ).toBe(true);
  });

  it('recipe 可从 validity 读取 version_ref 并覆盖无效 verified_at 分支', () => {
    const recipe = makeRecipe('rcp-validity', {
      validity: { verify_on_use: true, version_ref: 'commit:abc1234' },
    });
    delete (recipe as unknown as Record<string, unknown>).version_ref;
    const store = stubStore({ recipes: [recipe], lessons: [] });
    expect(
      checkExpectedItemKnowledgeSource(
        { kind: 'knowledge', ref: 'recipe:rcp-validity' },
        store,
        { currentVersionRef: 'commit:abc1234', now: new Date(T0) },
      ).allowed,
    ).toBe(true);

    const badProfile = makeProfile({
      validity: { verified_at: 'bad', verify_on_use: true },
    });
    const badMap = makeMap({ verified_at: 'bad' });
    const badRecipe = makeRecipe('rcp-bad', { verified_at: 'bad' });
    const badStore = stubStore({
      profile: badProfile,
      map: badMap,
      recipes: [badRecipe],
      lessons: [],
    });
    for (const ref of ['profile:profile-1', 'map:map-1', 'recipe:rcp-bad']) {
      const result = checkExpectedItemKnowledgeSource({ kind: 'knowledge', ref }, badStore);
      expect(result.reason_code, ref).toBe('knowledge_stale');
    }

    const badExpiryRecipe = makeRecipe('rcp-bad-expiry', {
      validity: { verify_on_use: true, expires_at: 'bad-date' },
    });
    const expiryStore = stubStore({ recipes: [badExpiryRecipe], lessons: [] });
    expect(
      checkExpectedItemKnowledgeSource(
        { kind: 'knowledge', ref: 'recipe:rcp-bad-expiry' },
        expiryStore,
      ).reason_code,
    ).toBe('knowledge_stale');
  });

  it('assert 版本抛出带原因码的 V1Error', () => {
    const store = newStore();
    expect(() =>
      assertExpectedItemKnowledgeSource(
        { kind: 'knowledge', ref: 'recipe:rcp-login' },
        store,
        { currentVersionRef: 'commit:abc1234', now: new Date(T0) },
      ),
    ).not.toThrow();
    try {
      assertExpectedItemKnowledgeSource({ kind: 'knowledge', ref: 'lesson:lsn-1' }, store);
      throw new Error('expected throw');
    } catch (error) {
      expect(error).toBeInstanceOf(V1Error);
      expect((error as V1Error).reasonCode).toBe('case_static_invalid');
      expect((error as V1Error).code).toBe('BLOCKED');
    }
    try {
      assertExpectedItemKnowledgeSource(
        { kind: 'knowledge', ref: 'recipe:rcp-login' },
        store,
        { currentVersionRef: 'commit:other' },
      );
      throw new Error('expected throw');
    } catch (error) {
      expect(error).toBeInstanceOf(V1Error);
      expect((error as V1Error).code).toBe('KNOWLEDGE_STALE');
      expect((error as V1Error).reasonCode).toBe('knowledge_version_mismatch');
    }
    try {
      assertExpectedItemKnowledgeSource({ kind: 'knowledge', ref: 'recipe:missing' }, store);
      throw new Error('expected throw');
    } catch (error) {
      expect(error).toBeInstanceOf(V1Error);
      expect((error as V1Error).code).toBe('BLOCKED');
      expect((error as V1Error).reasonCode).toBe('case_expected_item_without_source');
    }
  });

  it('损坏的知识文件按未找到处理', () => {
    const store = newStore();
    const broken = new KnowledgeStore(store.projectDir);
    broken.saveRecipe(makeRecipe());
    fs.writeFileSync(path.join(broken.recipesDir(), 'zzz.yaml'), 'steps: [broken');
    const result = checkExpectedItemKnowledgeSource(
      { kind: 'knowledge', ref: 'zzz' },
      broken,
    );
    expect(result.reason_code).toBe('case_expected_item_without_source');
  });
});
