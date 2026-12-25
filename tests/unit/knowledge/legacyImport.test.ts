import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { shortHash8 } from '../../../src/contracts/loader.js';
import {
  checkExpectedItemKnowledgeSource,
  importLegacyKnowledge,
  KnowledgeStore,
  verifyKnowledgeOnUse,
} from '../../../src/knowledge/index.js';
import { cleanup, tempDir } from '../../helpers.js';
import { makeLesson, makeMap, makeRecipe, T0, T1, T2 } from './fixtures.js';

const dirs: string[] = [];

function projectDir(): string {
  const dir = tempDir('aitest-legacy-');
  dirs.push(dir);
  return dir;
}

function writeFile(dir: string, relative: string, content: string): void {
  const file = path.join(dir, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, 'utf8');
}

function writeJson(dir: string, relative: string, data: unknown): void {
  writeFile(dir, relative, `${JSON.stringify(data)}\n`);
}

function buildLegacyProject(): string {
  const dir = projectDir();

  writeJson(dir, 'knowledge/pages/page-articles.json', {
    id: 'page-articles',
    type: 'page',
    title: '文章列表',
    summary: '文章列表页',
    details: {
      url_pattern: '/articles',
      menu_path: ['文章'],
      breadcrumbs: ['首页', '文章'],
      selectors: ["nav a[href='/articles']"],
      key_selectors: [
        { selector: '[data-testid="article-list"]', role: 'container', note: '列表容器' },
        '#legacy-direct',
        { role: 'missing-selector' },
        123,
      ],
      fields: [
        { field_id: 'fld-title', label: '标题', selector: '#article-title', control: 'input' },
        { id: 'fld-body', selector: '#article-body' },
        { selector: '#missing-id' },
        'bad-field',
      ],
      state: 'view',
      disambiguator: '菜单路径唯一',
    },
    confidence: 'high',
    created_at: '2026-12-20T00:00:00.000Z',
    updated_at: '2026-12-20T00:00:00.000Z',
    sources: [{ kind: 'runtime', locator: 'page:http://127.0.0.1:4173/articles' }],
    evidence: [{ kind: 'dom', path: 'runs/r1/result.json', captured_at: T0 }],
    tags: ['article'],
    version_ref: 'commit:old',
  });
  writeJson(dir, 'knowledge/pages/page-home.json', {
    id: 'page-home',
    title: '首页',
    details: { url: '/' },
    confidence: 'unknown',
  });
  fs.mkdirSync(path.join(dir, 'knowledge/pages/dir.json'), { recursive: true });

  writeJson(dir, 'knowledge/actions/action-login.json', {
    id: 'action-login',
    title: '登录动作',
    details: {
      kind: 'login',
      steps: [
        { action: 'goto', url: '/login' },
        { action: 'fill', selector: '#username', value_ref: 'env:U' },
        { action: 'fill', selector: '#password', value_ref: 'literal:bad' },
        {
          action: 'click_link',
          selector: '#submit',
          expect_url_contains: '/app',
          wait_selector: '#home',
          optional: true,
        },
        { action: 'choose', selector: '#role', text: '管理员', path: '/ignored' },
        { action: 'wait_for_response', selector: '#resp' },
        { action: 'auth_prompt', text: '确认' },
        { action: 'press', selector: '#x', text: 'Enter' },
      ],
      preconditions: ['环境可用', { description: '已配置凭据', capability: 'cap-1' }, 123],
    },
    created_at: 'bad-date',
    confidence: 'unknown',
    sources: [{ kind: 'doc', locator: 'doc:login' }],
  });
  writeJson(dir, 'knowledge/actions/action-single.json', {
    id: 'action-single',
    title: '单步动作',
    details: { action: 'click', selector: '#single', kind: 'weird-kind' },
  });
  writeJson(dir, 'knowledge/actions/action-bad.json', {
    id: 'action-bad',
    title: '未知动作',
    details: { action: 'frobnicate' },
  });
  writeJson(dir, 'knowledge/actions/action-missing.json', {
    id: 'action-missing',
    title: '缺动作',
    details: { selector: '#a' },
  });
  writeJson(dir, 'knowledge/actions/action-step-bad.json', {
    id: 'action-step-bad',
    title: '非法步骤',
    details: { steps: ['not-object'] },
  });
  writeJson(dir, 'knowledge/actions/action-empty-steps.json', {
    id: 'action-empty-steps',
    title: '空步骤',
    details: { steps: [] },
  });

  writeJson(dir, 'knowledge/rules/rule-login.json', {
    id: 'rule-login',
    title: '未登录访问受限页面跳转登录',
    summary: '需要登录才能访问受限页面',
    details: {
      page_id: 'pg-articles',
      rule_id: 'rule-login',
      test_point_kinds: ['permission'],
      task_goal_terms: ['权限'],
    },
    evidence: [{ kind: 'dom', path: 'runs/r1/result.json', captured_at: T0 }],
    sources: [{ kind: 'doc', locator: 'req:REQ-001#L1' }],
    version_ref: 'commit:old',
    last_verified: '2026-12-21T00:00:00.000Z',
    confidence: 'high',
    tags: ['auth'],
  });
  writeJson(dir, 'knowledge/gaps/gap-1.json', {
    id: 'gap-1',
    title: '数据缺口',
    summary: '',
    details: { lesson: '补充测试数据' },
    tags: ['data'],
  });
  writeJson(dir, 'knowledge/permissions/permission-read.json', {
    id: 'permission-read',
    details: {},
  });
  writeJson(dir, 'knowledge/entities/entity-a.json', {
    id: 'entity-a',
    title: '文章实体',
    summary: '文章包含标题与正文',
  });
  writeJson(dir, 'knowledge/states/state-a.json', {
    id: 'state-a',
    title: '草稿状态',
    summary: '新文章默认草稿',
  });
  writeJson(dir, 'knowledge/index.json', { version: 1, entries: [] });

  writeFile(
    dir,
    'recipes/navigation.yaml',
    [
      'version: 1',
      'steps:',
      '  - action: goto',
      '    url: /home',
      '  - action: click',
      '    text: 项目卡',
      '  - action: hover',
      '    selector: "#menu"',
      '    expect_url_contains: /x',
      '    wait_selector: "#ready"',
      '',
    ].join('\n'),
  );
  return dir;
}

afterEach(() => {
  while (dirs.length > 0) {
    cleanup(dirs.pop() as string);
  }
});

describe('importLegacyKnowledge 旧知识库导入', () => {
  it('映射 pages/actions/rules/gaps 与旧导航配方并记录幂等状态', () => {
    const dir = buildLegacyProject();
    const beforePage = fs.readFileSync(path.join(dir, 'knowledge/pages/page-articles.json'), 'utf8');
    const first = importLegacyKnowledge({ projectDir: dir, now: new Date(T1) });
    expect(first.dry_run).toBe(false);
    expect(first.imported).toBe(10);
    expect(first.updated).toBe(0);
    expect(first.skipped).toBe(0);
    expect(first.skipped_conflict).toBe(0);
    expect(first.errors).toHaveLength(5);
    expect(first.errors.map((item) => item.path)).toEqual(
      expect.arrayContaining([
        'knowledge/pages/dir.json',
        'knowledge/actions/action-bad.json',
        'knowledge/actions/action-missing.json',
        'knowledge/actions/action-step-bad.json',
        'knowledge/actions/action-empty-steps.json',
      ]),
    );

    const store = new KnowledgeStore(dir);
    const map = store.readMap();
    expect(map?.pages.map((page) => page.page_id)).toHaveLength(2);
    const articles = map?.pages.find((page) => page.legacy_ref === 'page-articles');
    expect(articles).toMatchObject({
      url_pattern: '/articles',
      title: '文章列表',
      state: 'view',
      disambiguator: '菜单路径唯一',
      confidence: 'high',
    });
    expect(articles?.key_selectors).toHaveLength(2);
    expect(articles?.fields_summary).toHaveLength(2);
    expect(map?.nav_graph.nodes).toHaveLength(1);
    expect(map?.nav_graph.nodes[0]).toMatchObject({
      page_id: articles?.page_id,
      label: '文章列表',
      menu_path: ['文章'],
      selectors: ["nav a[href='/articles']"],
      reachable_by: { kind: 'menu_click' },
      verified: false,
    });
    const home = map?.pages.find((page) => page.legacy_ref === 'page-home');
    expect(home).toMatchObject({ url_pattern: '/', state: 'unknown', confidence: 'low' });
    expect(home?.key_selectors).toEqual([]);

    const recipes = store.readRecipes();
    expect(recipes.map((recipe) => recipe.recipe_id).sort()).toEqual([
      'action-login',
      'action-single',
      'rcp-legacy-navigation',
    ]);
    const login = recipes.find((recipe) => recipe.recipe_id === 'action-login');
    expect(login?.kind).toBe('login');
    expect(login?.steps).toHaveLength(8);
    expect(login?.steps[1]).toMatchObject({ action: 'fill', value_ref: 'env:U' });
    expect(login?.steps[2]).not.toHaveProperty('value_ref');
    expect(login?.steps[3]).toMatchObject({
      action: 'click',
      expect_url_contains: '/app',
      wait_selector: '#home',
      optional: true,
    });
    expect(login?.steps[4]).toMatchObject({ action: 'select', text: '管理员', url: '/ignored' });
    expect(login?.steps[5]?.action).toBe('wait');
    expect(login?.steps[6]?.action).toBe('login');
    expect(login?.preconditions).toHaveLength(2);
    expect(login?.confidence).toBe('low');
    expect(login?.tags).toEqual(['legacy', 'login']);
    expect(login?.legacy_ref).toBe('action-login');
    const single = recipes.find((recipe) => recipe.recipe_id === 'action-single');
    expect(single).toMatchObject({ kind: 'navigation', steps: [{ step_id: 's1', action: 'click', selector: '#single' }] });
    const nav = recipes.find((recipe) => recipe.recipe_id === 'rcp-legacy-navigation');
    expect(nav?.steps).toHaveLength(3);
    expect(nav?.steps[2]).toMatchObject({
      action: 'hover',
      selector: '#menu',
      expect_url_contains: '/x',
      wait_selector: '#ready',
    });

    const lessons = store.readLessons();
    expect(lessons).toHaveLength(5);
    const ruleLesson = lessons.find((lesson) => lesson.legacy_ref === 'rule-login');
    expect(ruleLesson).toMatchObject({
      legacy_type: 'rule',
      confidence: 'high',
      source_task_id: 'legacy-import',
    });
    expect(ruleLesson?.applies_to.page_ids).toEqual(['pg-articles']);
    expect(ruleLesson?.applies_to.rule_ids).toEqual(['rule-login']);
    expect(ruleLesson?.applies_to.task_goal_terms).toEqual(['权限', 'auth']);
    expect(ruleLesson?.evidence_refs).toEqual(
      expect.arrayContaining(['runs/r1/result.json', 'req:REQ-001#L1']),
    );
    expect(ruleLesson?.validity).toMatchObject({
      verify_on_use: true,
      version_ref: 'commit:old',
      verified_at: '2026-12-21T00:00:00.000Z',
    });
    const gapLesson = lessons.find((lesson) => lesson.legacy_ref === 'gap-1');
    expect(gapLesson?.lesson).toBe('补充测试数据');
    expect(gapLesson?.evidence_refs).toEqual(['knowledge/gaps/gap-1.json']);
    const permission = lessons.find((lesson) => lesson.legacy_ref === 'permission-read');
    expect(permission?.title).toBe('permission-read');
    expect(permission?.lesson).toBe('');
    expect(permission?.evidence_refs).toEqual([
      'knowledge/permissions/permission-read.json',
    ]);

    const state = store.readImportState();
    expect(state?.sources).toHaveLength(15);
    expect(state?.sources.find((item) => item.path === 'knowledge/pages/page-articles.json')).toMatchObject({
      target: 'knowledge/v1/map.json',
      result: 'imported',
    });
    expect(state?.sources.find((item) => item.path === 'recipes/navigation.yaml')).toMatchObject({
      target: 'knowledge/v1/recipes/rcp-legacy-navigation.yaml',
      result: 'imported',
    });
    expect(store.readIndex()).not.toBeNull();
    expect(fs.readFileSync(path.join(dir, 'knowledge/pages/page-articles.json'), 'utf8')).toBe(
      beforePage,
    );
    expect(first.state_file).toBe(store.importStateFile());
  });

  it('重复导入幂等跳过且不重写产物', () => {
    const dir = buildLegacyProject();
    importLegacyKnowledge({ projectDir: dir, now: new Date(T1) });
    const store = new KnowledgeStore(dir);
    const mapBefore = fs.readFileSync(store.mapFile(), 'utf8');
    const recipeBefore = fs.readFileSync(store.recipeFile('action-login'), 'utf8');

    const second = importLegacyKnowledge({ projectDir: dir, now: new Date(T2) });
    expect(second.imported).toBe(0);
    expect(second.updated).toBe(0);
    expect(second.skipped).toBe(10);
    expect(second.errors).toHaveLength(5);
    expect(fs.readFileSync(store.mapFile(), 'utf8')).toBe(mapBefore);
    expect(fs.readFileSync(store.recipeFile('action-login'), 'utf8')).toBe(recipeBefore);
  });

  it('dry-run 只返回计划不写文件', () => {
    const dir = buildLegacyProject();
    const store = new KnowledgeStore(dir);
    const result = importLegacyKnowledge({ projectDir: dir, dryRun: true, now: new Date(T1) });
    expect(result.dry_run).toBe(true);
    expect(result.imported).toBe(10);
    expect(fs.existsSync(store.mapFile())).toBe(false);
    expect(fs.existsSync(store.lessonsFile())).toBe(false);
    expect(fs.existsSync(store.importStateFile())).toBe(false);
    expect(fs.existsSync(store.indexFile())).toBe(false);
  });

  it('源文件变更时更新对应条目并递增版本', () => {
    const dir = buildLegacyProject();
    importLegacyKnowledge({ projectDir: dir, now: new Date(T1) });

    writeJson(dir, 'knowledge/pages/page-articles.json', {
      id: 'page-articles',
      type: 'page',
      title: '文章列表 v2',
      details: { url_pattern: '/articles', menu_path: ['文章'], selectors: ['nav a'] },
      confidence: 'high',
    });
    writeJson(dir, 'knowledge/actions/action-login.json', {
      id: 'action-login',
      title: '登录动作 v2',
      details: { action: 'login', selector: '#login' },
    });
    writeJson(dir, 'knowledge/gaps/gap-1.json', {
      id: 'gap-1',
      title: '数据缺口 v2',
      summary: '更新',
      details: {},
    });
    const second = importLegacyKnowledge({ projectDir: dir, now: new Date(T2) });
    expect(second.updated).toBe(3);
    expect(second.imported).toBe(0);
    const store = new KnowledgeStore(dir);
    expect(store.readMap()?.pages.find((page) => page.legacy_ref === 'page-articles')?.title).toBe(
      '文章列表 v2',
    );
    const recipe = store.readRecipe('action-login');
    expect(recipe?.title).toBe('登录动作 v2');
    expect(recipe?.version).toBe(2);
    expect(recipe?.created_at).toBe(T1);
    expect(store.readLessons().find((lesson) => lesson.legacy_ref === 'gap-1')?.title).toBe(
      '数据缺口 v2',
    );
  });

  it('v1 产物被手工修改后默认跳过冲突，force 时覆盖', () => {
    const dir = buildLegacyProject();
    importLegacyKnowledge({ projectDir: dir, now: new Date(T1) });

    const editStore = new KnowledgeStore(dir, { now: () => new Date(T2) });
    const map = editStore.readMap();
    if (!map) {
      throw new Error('map missing');
    }
    editStore.saveMap({
      ...map,
      pages: map.pages.map((page) =>
        page.legacy_ref === 'page-articles' ? { ...page, title: '人工修改' } : page,
      ),
    });
    const recipe = editStore.readRecipe('action-login');
    if (!recipe) {
      throw new Error('recipe missing');
    }
    editStore.updateRecipeState('action-login', (current) => ({
      ...current,
      title: '人工配方',
      updated_at: T2,
    }));
    const lessons = editStore.readLessons();
    editStore.replaceLessons(
      lessons.map((lesson) =>
        lesson.legacy_ref === 'gap-1'
          ? { ...lesson, title: '人工经验', updated_at: T2 }
          : lesson,
      ),
    );

    writeJson(dir, 'knowledge/pages/page-articles.json', {
      id: 'page-articles',
      title: '文章列表 v3',
      details: { url_pattern: '/articles' },
    });
    writeJson(dir, 'knowledge/actions/action-login.json', {
      id: 'action-login',
      title: '登录动作 v3',
      details: { action: 'click', selector: '#again' },
    });
    writeJson(dir, 'knowledge/gaps/gap-1.json', {
      id: 'gap-1',
      title: '数据缺口 v3',
      details: {},
    });

    const conflicted = importLegacyKnowledge({ projectDir: dir, now: new Date(T1) });
    expect(conflicted.skipped_conflict).toBe(3);
    expect(conflicted.updated).toBe(0);
    expect(conflicted.sources.filter((item) => item.result === 'skipped_conflict')).toHaveLength(3);

    const forced = importLegacyKnowledge({ projectDir: dir, force: true, now: new Date(T2) });
    expect(forced.updated).toBe(3);
    expect(forced.skipped_conflict).toBe(0);
    const finalStore = new KnowledgeStore(dir);
    expect(finalStore.readMap()?.pages.find((page) => page.legacy_ref === 'page-articles')?.title).toBe(
      '文章列表 v3',
    );
    expect(finalStore.readRecipe('action-login')?.title).toBe('登录动作 v3');
    expect(finalStore.readLessons().find((lesson) => lesson.legacy_ref === 'gap-1')?.title).toBe(
      '数据缺口 v3',
    );
  });

  it('已有同名非旧知识产物时记录冲突并标记地图陈旧', () => {
    const dir = projectDir();
    const pageId = `pg-legacy-${shortHash8('page:page-conflict')}`;
    writeJson(dir, 'knowledge/pages/page-conflict.json', {
      id: 'page-conflict',
      title: '冲突页面',
      details: { url: '/conflict' },
    });
    writeFile(
      dir,
      'recipes/navigation.yaml',
      'version: 1\nsteps:\n  - action: goto\n    url: /home\n',
    );
    const store = new KnowledgeStore(dir, { now: () => new Date(T0) });
    store.saveMap(
      makeMap({
        pages: [
          {
            page_id: pageId,
            url_pattern: '/conflict',
            title: '已有页面',
            key_selectors: [],
            fields_summary: [],
            state: 'view',
            legacy_ref: 'other',
          },
        ],
      }),
    );
    store.saveRecipe(makeRecipe('rcp-legacy-navigation', { legacy_ref: 'other' }));
    const ruleLessonId = `lsn-legacy-${shortHash8('rule:rule-x')}`;
    store.upsertLesson(makeLesson(ruleLessonId, { legacy_ref: 'other' }));
    writeJson(dir, 'knowledge/rules/rule-x.json', {
      id: 'rule-x',
      title: '规则 X',
      details: {},
    });

    const result = importLegacyKnowledge({ projectDir: dir, now: new Date(T1) });
    expect(result.skipped_conflict).toBe(3);
    expect(result.errors).toEqual([]);
    const map = store.readMap();
    expect(map?.stale.is_stale).toBe(true);
    expect(map?.stale.reasons).toContain(`legacy_conflict:${pageId}`);
    expect(store.readRecipe('rcp-legacy-navigation')?.legacy_ref).toBe('other');
    expect(store.readLessons().find((lesson) => lesson.lesson_id === ruleLessonId)?.legacy_ref).toBe(
      'other',
    );
  });

  it('无变更重跑不刷新 applied 时间，人工修改在改源与重复冲突中持续受保护', () => {
    const dir = buildLegacyProject();
    importLegacyKnowledge({ projectDir: dir, now: new Date(T1) });
    const store = new KnowledgeStore(dir);
    const sourcePath = 'knowledge/pages/page-articles.json';
    const firstState = store
      .readImportState()
      ?.sources.find((item) => item.path === sourcePath);
    expect(firstState).toMatchObject({ result: 'imported', imported_at: T1, applied_at: T1 });

    const manualEditAt = '2026-12-25T08:30:00.000Z';
    const editStore = new KnowledgeStore(dir, { now: () => new Date(manualEditAt) });
    const currentMap = editStore.readMap();
    if (!currentMap) {
      throw new Error('map missing');
    }
    editStore.saveMap({
      ...currentMap,
      pages: currentMap.pages.map((page) =>
        page.legacy_ref === 'page-articles' ? { ...page, title: '人工修改' } : page,
      ),
    });

    const rerun = importLegacyKnowledge({
      projectDir: dir,
      now: new Date('2026-12-25T08:40:00.000Z'),
    });
    expect(rerun.skipped).toBe(10);
    const afterRerun = store
      .readImportState()
      ?.sources.find((item) => item.path === sourcePath);
    expect(afterRerun).toMatchObject({
      result: 'skipped',
      imported_at: T1,
      applied_at: T1,
    });

    writeJson(dir, sourcePath, {
      id: 'page-articles',
      title: 'A v2',
      details: { url_pattern: '/articles' },
      version_ref: 'commit:old',
    });
    const conflicted = importLegacyKnowledge({
      projectDir: dir,
      now: new Date('2026-12-25T08:50:00.000Z'),
    });
    expect(
      conflicted.sources.find((item) => item.path === sourcePath),
    ).toMatchObject({ result: 'skipped_conflict', imported_at: T1, applied_at: T1 });
    expect(store.readMap()?.pages.find((page) => page.legacy_ref === 'page-articles')?.title).toBe(
      '人工修改',
    );

    const conflictedAgain = importLegacyKnowledge({
      projectDir: dir,
      now: new Date('2026-12-25T09:00:00.000Z'),
    });
    expect(
      conflictedAgain.sources.find((item) => item.path === sourcePath)?.result,
    ).toBe('skipped_conflict');
    expect(store.readMap()?.pages.find((page) => page.legacy_ref === 'page-articles')?.title).toBe(
      '人工修改',
    );

    const forced = importLegacyKnowledge({
      projectDir: dir,
      force: true,
      now: new Date('2026-12-25T09:10:00.000Z'),
    });
    expect(forced.updated).toBeGreaterThanOrEqual(1);
    expect(store.readMap()?.pages.find((page) => page.legacy_ref === 'page-articles')?.title).toBe(
      'A v2',
    );
  });

  it('核验刷新目标时间戳后再改源不误报冲突', async () => {
    const dir = buildLegacyProject();
    importLegacyKnowledge({ projectDir: dir, now: new Date(T1) });
    const store = new KnowledgeStore(dir, { now: () => new Date(T2) });
    const verified = await verifyKnowledgeOnUse(store, {
      probe: {
        pageReachable: () => true,
        selectorPresent: () => true,
        recipeReachable: () => true,
      },
      now: new Date(T2),
    });
    expect(verified.failed).toEqual([]);
    expect(store.readMap()?.updated_at).toBe(T2);
    expect(store.readMap()?.verified_at).toBe(T2);
    expect(store.readLessons().every((lesson) => lesson.last_verified_at === T2)).toBe(true);

    writeJson(dir, 'knowledge/pages/page-articles.json', {
      id: 'page-articles',
      title: '文章列表 v4',
      details: { url_pattern: '/articles' },
    });
    writeJson(dir, 'knowledge/rules/rule-login.json', {
      id: 'rule-login',
      title: '规则 v2',
    });
    const rerun = importLegacyKnowledge({
      projectDir: dir,
      now: new Date('2026-12-25T08:40:00.000Z'),
    });
    expect(rerun.skipped_conflict).toBe(0);
    const pageRecord = rerun.sources.find(
      (item) => item.path === 'knowledge/pages/page-articles.json',
    );
    const lessonRecord = rerun.sources.find(
      (item) => item.path === 'knowledge/rules/rule-login.json',
    );
    expect(pageRecord).toMatchObject({ result: 'updated' });
    expect(pageRecord?.target_sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(lessonRecord).toMatchObject({ result: 'updated' });
    expect(lessonRecord?.target_sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(store.readMap()?.pages.find((page) => page.legacy_ref === 'page-articles')?.title).toBe(
      '文章列表 v4',
    );
    expect(store.readLessons().find((lesson) => lesson.legacy_ref === 'rule-login')?.title).toBe(
      '规则 v2',
    );
  });

  it('人工撤回的经验在改源重导入时保持受保护', () => {
    const dir = buildLegacyProject();
    importLegacyKnowledge({ projectDir: dir, now: new Date(T1) });
    const store = new KnowledgeStore(dir, { now: () => new Date(T2) });
    const lessons = store.readLessons();
    const gap = lessons.find((lesson) => lesson.legacy_ref === 'gap-1');
    const permission = lessons.find((lesson) => lesson.legacy_ref === 'permission-read');
    if (!gap || !permission) {
      throw new Error('lesson missing');
    }
    store.replaceLessons(
      lessons.map((lesson) =>
        lesson.lesson_id === gap.lesson_id ? { ...lesson, status: 'retracted' } : lesson,
      ),
    );
    store.upsertLesson({ ...permission, status: 'retracted' });
    expect(
      store.readLessons().find((lesson) => lesson.lesson_id === gap.lesson_id)?.status,
    ).toBe('retracted');
    expect(
      store.readLessons().find((lesson) => lesson.lesson_id === permission.lesson_id)?.status,
    ).toBe('retracted');

    writeJson(dir, 'knowledge/gaps/gap-1.json', {
      id: 'gap-1',
      title: '数据缺口 v2',
      details: {},
    });
    writeJson(dir, 'knowledge/permissions/permission-read.json', {
      id: 'permission-read',
      title: '权限 v2',
      details: {},
    });
    const rerun = importLegacyKnowledge({
      projectDir: dir,
      now: new Date('2026-12-25T08:40:00.000Z'),
    });
    expect(rerun.skipped_conflict).toBe(2);
    expect(rerun.updated).toBe(0);
    const after = store.readLessons();
    expect(after.find((lesson) => lesson.lesson_id === gap.lesson_id)).toMatchObject({
      status: 'retracted',
      title: '数据缺口',
    });
    expect(
      after.find((lesson) => lesson.lesson_id === permission.lesson_id),
    ).toMatchObject({
      status: 'retracted',
      title: 'permission-read',
    });
  });

  it('地图重导入写回时清除旧的 verify_blocked 标记', async () => {
    const dir = buildLegacyProject();
    importLegacyKnowledge({ projectDir: dir, now: new Date(T1) });
    const store = new KnowledgeStore(dir, { now: () => new Date(T2) });
    const failed = await verifyKnowledgeOnUse(store, { now: new Date(T2) });
    expect(failed.failed.length).toBeGreaterThan(0);
    expect(store.readMap()?.verify_blocked?.reasons.length).toBeGreaterThan(0);

    writeJson(dir, 'knowledge/pages/page-articles.json', {
      id: 'page-articles',
      title: '文章列表 v4',
      details: { url_pattern: '/articles' },
    });
    const rerun = importLegacyKnowledge({
      projectDir: dir,
      now: new Date('2026-12-25T08:40:00.000Z'),
    });
    expect(
      rerun.sources.find((item) => item.path === 'knowledge/pages/page-articles.json')?.result,
    ).toBe('updated');
    const map = store.readMap();
    expect(map?.verify_blocked).toBeUndefined();
    expect(map?.stale.is_stale).toBe(true);
    expect(map?.stale.reasons).toContain('legacy_import_unverified');
  });

  it('replaceLessons 人工修改即使未刷新时间戳仍受冲突保护', () => {
    const dir = buildLegacyProject();
    importLegacyKnowledge({ projectDir: dir, now: new Date(T1) });
    const store = new KnowledgeStore(dir, { now: () => new Date(T2) });
    const baseline = store
      .readImportState()
      ?.sources.find((item) => item.path === 'knowledge/gaps/gap-1.json');
    expect(baseline?.target_sha256).toMatch(/^[0-9a-f]{64}$/);

    const lessons = store.readLessons();
    const gap = lessons.find((lesson) => lesson.legacy_ref === 'gap-1');
    if (!gap) {
      throw new Error('lesson missing');
    }
    store.replaceLessons(
      lessons.map((lesson) =>
        lesson.lesson_id === gap.lesson_id ? { ...lesson, title: '人工经验' } : lesson,
      ),
    );
    expect(
      store.readLessons().find((lesson) => lesson.lesson_id === gap.lesson_id)?.updated_at,
    ).toBe(T2);

    writeJson(dir, 'knowledge/gaps/gap-1.json', {
      id: 'gap-1',
      title: '数据缺口 v2',
      details: {},
    });
    const conflicted = importLegacyKnowledge({
      projectDir: dir,
      now: new Date('2026-12-25T08:50:00.000Z'),
    });
    expect(
      conflicted.sources.find((item) => item.path === 'knowledge/gaps/gap-1.json'),
    ).toMatchObject({ result: 'skipped_conflict', target_sha256: baseline?.target_sha256 });
    expect(
      store.readLessons().find((lesson) => lesson.lesson_id === gap.lesson_id)?.title,
    ).toBe('人工经验');
  });

  it('导航节点被手工修改后改源导入按冲突保护', () => {
    const dir = buildLegacyProject();
    importLegacyKnowledge({ projectDir: dir, now: new Date(T1) });
    const store = new KnowledgeStore(dir, { now: () => new Date(T2) });
    const map = store.readMap();
    if (!map) {
      throw new Error('map missing');
    }
    const target = map.pages.find((page) => page.legacy_ref === 'page-articles');
    if (!target) {
      throw new Error('page missing');
    }
    store.saveMap({
      ...map,
      nav_graph: {
        ...map.nav_graph,
        nodes: [
          ...map.nav_graph.nodes,
          {
            node_id: 'nav-manual',
            page_id: target.page_id,
            label: '人工节点',
            menu_path: [],
            selectors: [],
            reachable_by: { kind: 'url' },
            verified: false,
          },
        ],
      },
    });
    writeJson(dir, 'knowledge/pages/page-articles.json', {
      id: 'page-articles',
      title: '文章列表 v5',
      details: { url_pattern: '/articles' },
    });
    const conflicted = importLegacyKnowledge({
      projectDir: dir,
      now: new Date('2026-12-25T08:40:00.000Z'),
    });
    expect(
      conflicted.sources.find((item) => item.path === 'knowledge/pages/page-articles.json')
        ?.result,
    ).toBe('skipped_conflict');
    expect(
      store.readMap()?.pages.find((page) => page.legacy_ref === 'page-articles')?.title,
    ).toBe('文章列表');
  });

  it('旧导入状态缺少内容哈希基线时回退到时间戳代理', () => {
    const dir = buildLegacyProject();
    importLegacyKnowledge({ projectDir: dir, now: new Date(T1) });
    const store = new KnowledgeStore(dir, { now: () => new Date('2026-12-25T08:30:00.000Z') });
    const stripTargetHashes = (): void => {
      const state = store.readImportState();
      if (!state) {
        throw new Error('state missing');
      }
      const sources = state.sources.map((item) => {
        const copy = { ...item };
        delete copy.target_sha256;
        return copy;
      });
      store.saveImportState({ ...state, sources });
    };
    stripTargetHashes();
    const sourcePath = 'knowledge/pages/page-articles.json';
    writeJson(dir, sourcePath, {
      id: 'page-articles',
      title: '文章列表 v2',
      details: { url_pattern: '/articles' },
    });
    const updated = importLegacyKnowledge({
      projectDir: dir,
      now: new Date('2026-12-25T08:40:00.000Z'),
    });
    expect(updated.sources.find((item) => item.path === sourcePath)).toMatchObject({
      result: 'updated',
    });

    const manualStore = new KnowledgeStore(dir, {
      now: () => new Date('2026-12-25T09:00:00.000Z'),
    });
    const currentMap = manualStore.readMap();
    if (!currentMap) {
      throw new Error('map missing');
    }
    manualStore.saveMap({
      ...currentMap,
      pages: currentMap.pages.map((page) =>
        page.legacy_ref === 'page-articles' ? { ...page, title: '人工修改' } : page,
      ),
    });
    stripTargetHashes();
    writeJson(dir, sourcePath, {
      id: 'page-articles',
      title: '文章列表 v3',
      details: { url_pattern: '/articles' },
    });
    const conflicted = importLegacyKnowledge({
      projectDir: dir,
      now: new Date('2026-12-25T09:10:00.000Z'),
    });
    expect(conflicted.sources.find((item) => item.path === sourcePath)?.result).toBe(
      'skipped_conflict',
    );
    expect(
      manualStore.readMap()?.pages.find((page) => page.legacy_ref === 'page-articles')?.title,
    ).toBe('人工修改');
  });

  it('已导入目标被手工删除后重跑会补建', () => {
    const dir = buildLegacyProject();
    importLegacyKnowledge({ projectDir: dir, now: new Date(T1) });
    const store = new KnowledgeStore(dir);
    fs.rmSync(store.mapFile());
    fs.rmSync(store.recipeFile('action-single'));
    fs.rmSync(store.lessonsFile());

    const rerun = importLegacyKnowledge({ projectDir: dir, now: new Date(T2) });
    expect(rerun.imported).toBe(8);
    expect(rerun.skipped).toBe(2);
    expect(store.readMap()?.pages).toHaveLength(2);
    expect(store.readRecipe('action-single')).not.toBeNull();
    expect(store.readLessons()).toHaveLength(5);
  });

  it('导入产物标记未验证并脱敏映射字段，核验后才可作为预期来源', async () => {
    const dir = projectDir();
    writeJson(dir, 'knowledge/pages/page-secret.json', {
      id: 'page-secret',
      title: '含敏感字段',
      details: {
        url_pattern: 'http://127.0.0.1:4173/articles?token=secret-token',
        key_selectors: ['#content'],
        fields: [
          {
            field_id: 'fld-secret',
            label: '{"password":"pwd-secret"}',
            selector: '#fld',
            control: 'input',
          },
        ],
      },
      version_ref: 'commit:old',
    });
    writeJson(dir, 'knowledge/actions/action-secret.json', {
      id: 'action-secret',
      title: '含敏感动作',
      details: { action: 'goto', url: 'http://127.0.0.1:4173/login?token=step-secret' },
      version_ref: 'commit:old',
    });
    writeJson(dir, 'knowledge/rules/rule-secret.json', {
      id: 'rule-secret',
      title: '规则',
    });

    importLegacyKnowledge({ projectDir: dir, now: new Date(T1) });
    const store = new KnowledgeStore(dir);
    const map = store.readMap();
    const recipe = store.readRecipe('action-secret');
    expect(map?.stale.is_stale).toBe(true);
    expect(map?.stale.reasons).toContain('legacy_import_unverified');
    expect(recipe?.stale?.is_stale).toBe(true);
    expect(recipe?.stale?.reasons).toContain('legacy_import_unverified');
    const mapText = JSON.stringify(map);
    expect(mapText).not.toContain('secret-token');
    expect(mapText).not.toContain('pwd-secret');
    expect(JSON.stringify(recipe)).not.toContain('step-secret');

    expect(
      checkExpectedItemKnowledgeSource(
        { kind: 'knowledge', ref: `map:${map?.map_id ?? ''}` },
        store,
      ).reason_code,
    ).toBe('knowledge_stale');
    expect(
      checkExpectedItemKnowledgeSource(
        { kind: 'knowledge', ref: 'recipe:action-secret' },
        store,
      ).reason_code,
    ).toBe('knowledge_stale');

    const verified = await verifyKnowledgeOnUse(store, {
      probe: {
        pageReachable: () => true,
        selectorPresent: () => true,
        recipeReachable: () => true,
      },
      now: new Date(T2),
    });
    expect(verified.stale).toEqual([]);
    expect(store.readMap()?.stale.is_stale).toBe(false);
    expect(store.readRecipe('action-secret')?.stale?.is_stale).toBe(false);
    expect(
      checkExpectedItemKnowledgeSource(
        { kind: 'knowledge', ref: `map:${map?.map_id ?? ''}` },
        store,
      ).allowed,
    ).toBe(true);
    expect(
      checkExpectedItemKnowledgeSource(
        { kind: 'knowledge', ref: 'recipe:action-secret' },
        store,
      ).allowed,
    ).toBe(true);
  });

  it('空项目无旧文件时返回零计数并写入空导入状态', () => {
    const dir = projectDir();
    const result = importLegacyKnowledge({ projectDir: dir, now: new Date(T1) });
    expect(result).toMatchObject({
      imported: 0,
      updated: 0,
      skipped: 0,
      skipped_conflict: 0,
      errors: [],
    });
    const store = new KnowledgeStore(dir);
    expect(store.readImportState()?.sources).toEqual([]);
    expect(store.readMap()).toBeNull();
    expect(store.readLessons()).toEqual([]);
  });

  it('旧导航配方内容不合法时记录错误不阻塞其他导入', () => {
    const cases: Array<{ yaml: string; check?: (message: string) => void }> = [
      { yaml: 'steps: [unclosed' },
      { yaml: 'version: 1\nsteps: []\n' },
      {
        yaml: 'version: 1\nsteps:\n  - action: fill\n    selector: "#a"\n',
        check: (message) => expect(message).toContain('action 不合法'),
      },
      { yaml: 'version: 1\nsteps:\n  - not-object\n' },
    ];
    for (const item of cases) {
      const dir = projectDir();
      writeFile(dir, 'recipes/navigation.yaml', item.yaml);
      writeJson(dir, 'knowledge/rules/rule-ok.json', { id: 'rule-ok', title: '规则' });
      const result = importLegacyKnowledge({ projectDir: dir, now: new Date(T1) });
      expect(result.imported).toBe(1);
      expect(result.errors).toHaveLength(1);
      expect(result.errors[0].path).toBe('recipes/navigation.yaml');
      item.check?.(result.errors[0].message);
    }
  });

  it('旧配方步骤缺少对象与动作错误均记录为失败', () => {
    const dir = projectDir();
    writeJson(dir, 'knowledge/actions/action-null-step.json', {
      id: 'action-null-step',
      title: '空步骤对象',
      details: { steps: [null] },
    });
    writeJson(dir, 'knowledge/rules/rule-bad-title.json', { id: 'rule-bad-title' });
    const result = importLegacyKnowledge({ projectDir: dir, now: new Date(T1) });
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0].path).toBe('knowledge/actions/action-null-step.json');
    expect(result.imported).toBe(1);
  });
});
