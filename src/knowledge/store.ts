import fs from 'node:fs';
import path from 'node:path';

import { canonicalJson } from '../contracts/loader.js';
import { formatValidationErrors } from '../contracts/schemaValidator.js';
import { validateWithSchema } from '../contracts/loader.js';
import { configError, notFoundError, usageError } from '../core/errors.js';
import { exists, isDirectory, nowIso } from '../core/fsx.js';
import {
  readJsonLinesStrict,
  readJsonStrict,
  readYamlFileOptional,
  withKnowledgeLock,
  writeJsonAtomic,
  writeJsonLinesAtomic,
  writeYamlFile,
} from './io.js';
import {
  KNOWLEDGE_V1_RELATIVE_DIR,
  type KnowledgeImportStateDoc,
  type KnowledgeIndexDoc,
  type KnowledgeLessonDoc,
  type KnowledgeMapDoc,
  type KnowledgeProfileDoc,
  type KnowledgeRecipeDoc,
  type KnowledgeStatusEntry,
  type KnowledgeStatusSummary,
} from './types.js';

const RECIPE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const DEFAULT_LIST_LIMIT = 50;
const DEFAULT_MAX_LESSONS = 500;
const DEFAULT_MAX_LESSONS_BYTES = 1024 * 1024;

export interface KnowledgeStoreOptions {
  subdir?: string;
  now?: () => Date;
  maxLessons?: number;
  maxLessonsBytes?: number;
}

export interface KnowledgeListOptions {
  limit?: number;
  cursor?: string;
  now?: Date;
}

function assertSchema(schemaName: string, data: unknown, file: string): void {
  const result = validateWithSchema(schemaName, data);
  if (!result.valid) {
    throw configError(
      `知识文件不符合 ${schemaName} Schema：${file}`,
      formatValidationErrors(result.errors),
    );
  }
}

function assertUniqueIds(values: readonly string[], label: string, file: string): void {
  const seen = new Set<string>();
  for (const value of values) {
    if (seen.has(value)) {
      throw configError(`知识文件存在重复的 ${label}：${value}`, file);
    }
    seen.add(value);
  }
}

function omitKeys(
  value: Record<string, unknown>,
  keys: readonly string[],
): Record<string, unknown> {
  const copy: Record<string, unknown> = { ...value };
  for (const key of keys) {
    delete copy[key];
  }
  return copy;
}

function stripProfileVolatile(doc: KnowledgeProfileDoc): Record<string, unknown> {
  return omitKeys(doc, ['version', 'created_at', 'updated_at']);
}

function stripRecipeVolatile(doc: KnowledgeRecipeDoc): Record<string, unknown> {
  return omitKeys(doc, ['version', 'created_at', 'updated_at']);
}

function stripLessonVolatile(doc: KnowledgeLessonDoc): Record<string, unknown> {
  return omitKeys(doc, ['created_at', 'updated_at']);
}

function assertLessonSource(doc: KnowledgeLessonDoc, file: string): void {
  const evidenceRefs = Array.isArray(doc.evidence_refs)
    ? doc.evidence_refs.filter((item) => typeof item === 'string' && item.trim().length > 0)
    : [];
  if (evidenceRefs.length === 0) {
    throw configError('知识经验缺少证据来源，不得写入', file);
  }
  if (typeof doc.source_task_id !== 'string' || doc.source_task_id.trim().length === 0) {
    throw configError('知识经验缺少 source_task_id，不得写入', file);
  }
}

function isExpired(expiresAt: unknown, now: Date): boolean {
  if (typeof expiresAt !== 'string' || expiresAt.trim().length === 0) {
    return false;
  }
  const timestamp = Date.parse(expiresAt);
  return !Number.isNaN(timestamp) && timestamp <= now.getTime();
}

function normalizeRecipeId(id: string, file: string): void {
  if (!RECIPE_ID_PATTERN.test(id)) {
    throw configError(`配方 ID 不合法：${id}`, `${file}；ID 只能包含字母、数字、点、下划线和短横线`);
  }
}

export class KnowledgeStore {
  readonly projectDir: string;
  readonly dir: string;
  private readonly nowFn: () => Date;
  private readonly maxLessons: number;
  private readonly maxLessonsBytes: number;

  constructor(projectDir: string, options: KnowledgeStoreOptions = {}) {
    this.projectDir = path.resolve(projectDir);
    this.dir = path.join(this.projectDir, options.subdir ?? KNOWLEDGE_V1_RELATIVE_DIR);
    this.nowFn = options.now ?? (() => new Date());
    this.maxLessons = Math.max(1, options.maxLessons ?? DEFAULT_MAX_LESSONS);
    this.maxLessonsBytes = Math.max(1, options.maxLessonsBytes ?? DEFAULT_MAX_LESSONS_BYTES);
  }

  profileFile(): string {
    return path.join(this.dir, 'profile.yaml');
  }

  mapFile(): string {
    return path.join(this.dir, 'map.json');
  }

  recipesDir(): string {
    return path.join(this.dir, 'recipes');
  }

  recipeFile(recipeId: string): string {
    normalizeRecipeId(recipeId, this.recipesDir());
    return path.join(this.recipesDir(), `${recipeId}.yaml`);
  }

  lessonsFile(): string {
    return path.join(this.dir, 'lessons.jsonl');
  }

  lessonsArchiveFile(): string {
    return path.join(this.dir, 'lessons-archive.jsonl');
  }

  indexFile(): string {
    return path.join(this.dir, 'index.json');
  }

  importStateFile(): string {
    return path.join(this.dir, 'import-state.json');
  }

  transaction<T>(action: () => T): T {
    return withKnowledgeLock(this.dir, action);
  }

  private now(): string {
    return nowIso(this.nowFn());
  }

  readProfile(): KnowledgeProfileDoc | null {
    const file = this.profileFile();
    if (!exists(file)) {
      return null;
    }
    const raw = readYamlFileOptional(file);
    assertSchema('knowledge-profile', raw, file);
    const doc = raw as KnowledgeProfileDoc;
    assertUniqueIds(
      doc.environments.map((item) => item.id),
      'environment.id',
      file,
    );
    assertUniqueIds(
      doc.roles.map((item) => item.role_id),
      'role_id',
      file,
    );
    return doc;
  }

  readMap(): KnowledgeMapDoc | null {
    const file = this.mapFile();
    if (!exists(file)) {
      return null;
    }
    const doc = readJsonStrict<KnowledgeMapDoc>(file);
    assertSchema('knowledge-map', doc, file);
    assertUniqueIds(
      doc.pages.map((page) => page.page_id),
      'page_id',
      file,
    );
    assertUniqueIds(
      doc.nav_graph.nodes.map((node) => node.node_id),
      'node_id',
      file,
    );
    assertUniqueIds(
      doc.nav_graph.edges.map((edge) => edge.edge_id),
      'edge_id',
      file,
    );
    assertUniqueIds(doc.recipe_ids, 'recipe_id', file);
    return doc;
  }

  readRecipe(recipeId: string): KnowledgeRecipeDoc | null {
    const file = this.recipeFile(recipeId);
    if (!exists(file)) {
      return null;
    }
    const raw = readYamlFileOptional(file);
    assertSchema('knowledge-recipe', raw, file);
    const doc = raw as KnowledgeRecipeDoc;
    if (doc.recipe_id !== recipeId) {
      throw configError(
        `配方文件与 recipe_id 不一致：${file}`,
        `文件名为 ${recipeId}，内容为 ${doc.recipe_id}`,
      );
    }
    assertUniqueIds(
      doc.steps.map((step) => step.step_id),
      'step_id',
      file,
    );
    return doc;
  }

  readRecipes(): KnowledgeRecipeDoc[] {
    const dir = this.recipesDir();
    if (!isDirectory(dir)) {
      return [];
    }
    const recipes: KnowledgeRecipeDoc[] = [];
    for (const name of fs.readdirSync(dir).sort()) {
      if (!name.endsWith('.yaml')) {
        continue;
      }
      const id = name.slice(0, -'.yaml'.length);
      normalizeRecipeId(id, path.join(dir, name));
      const recipe = this.readRecipe(id);
      if (recipe) {
        recipes.push(recipe);
      }
    }
    return recipes;
  }

  readLessons(): KnowledgeLessonDoc[] {
    const file = this.lessonsFile();
    const items = readJsonLinesStrict<unknown>(file);
    const lessons: KnowledgeLessonDoc[] = [];
    items.forEach((item, index) => {
      assertSchema('knowledge-lesson', item, `${file}:${index + 1}`);
      assertLessonSource(item as KnowledgeLessonDoc, `${file}:${index + 1}`);
      lessons.push(item as KnowledgeLessonDoc);
    });
    assertUniqueIds(
      lessons.map((lesson) => lesson.lesson_id),
      'lesson_id',
      file,
    );
    return lessons;
  }

  readIndex(): KnowledgeIndexDoc | null {
    const file = this.indexFile();
    if (!exists(file)) {
      return null;
    }
    const doc = readJsonStrict<KnowledgeIndexDoc>(file);
    assertSchema('knowledge-index', doc, file);
    assertUniqueIds(
      doc.recipes.map((item) => item.recipe_id),
      'recipe_id',
      file,
    );
    assertUniqueIds(
      doc.lessons.map((item) => item.lesson_id),
      'lesson_id',
      file,
    );
    return doc;
  }

  readImportState(): KnowledgeImportStateDoc | null {
    const file = this.importStateFile();
    if (!exists(file)) {
      return null;
    }
    const doc = readJsonStrict<KnowledgeImportStateDoc>(file);
    assertSchema('knowledge-import', doc, file);
    return doc;
  }

  saveProfile(input: KnowledgeProfileDoc): KnowledgeProfileDoc {
    return this.transaction(() => this.saveProfileUnlocked(input));
  }

  private saveProfileUnlocked(input: KnowledgeProfileDoc): KnowledgeProfileDoc {
    assertSchema('knowledge-profile', input, this.profileFile());
    const file = this.profileFile();
    assertUniqueIds(
      input.environments.map((item) => item.id),
      'environment.id',
      file,
    );
    assertUniqueIds(
      input.roles.map((item) => item.role_id),
      'role_id',
      file,
    );
    const existing = this.readProfile();
    if (existing && canonicalJson(stripProfileVolatile(existing)) === canonicalJson(stripProfileVolatile(input))) {
      return existing;
    }
    const timestamp = this.now();
    const next: KnowledgeProfileDoc = {
      ...input,
      schema: 'aitest/knowledge-profile@1',
      version: existing ? existing.version + 1 : Math.max(1, input.version),
      created_at: existing?.created_at ?? input.created_at ?? timestamp,
      updated_at: timestamp,
    };
    writeYamlFile(file, next);
    this.rebuildIndexUnlocked();
    return next;
  }

  saveMap(input: KnowledgeMapDoc): KnowledgeMapDoc {
    return this.transaction(() => this.saveMapUnlocked(input));
  }

  private saveMapUnlocked(input: KnowledgeMapDoc): KnowledgeMapDoc {
    const file = this.mapFile();
    assertSchema('knowledge-map', input, file);
    assertUniqueIds(
      input.pages.map((page) => page.page_id),
      'page_id',
      file,
    );
    assertUniqueIds(
      input.nav_graph.nodes.map((node) => node.node_id),
      'node_id',
      file,
    );
    assertUniqueIds(
      input.nav_graph.edges.map((edge) => edge.edge_id),
      'edge_id',
      file,
    );
    assertUniqueIds(input.recipe_ids, 'recipe_id', file);
    const timestamp = this.now();
    const next: KnowledgeMapDoc = {
      ...input,
      schema: 'aitest/knowledge-map@1',
      updated_at: timestamp,
      verified_at: input.verified_at ?? timestamp,
    };
    writeJsonAtomic(file, next);
    this.rebuildIndexUnlocked();
    return next;
  }

  saveRecipe(input: KnowledgeRecipeDoc): KnowledgeRecipeDoc {
    return this.transaction(() => this.saveRecipeUnlocked(input));
  }

  private saveRecipeUnlocked(input: KnowledgeRecipeDoc): KnowledgeRecipeDoc {
    normalizeRecipeId(input.recipe_id, this.recipesDir());
    const file = this.recipeFile(input.recipe_id);
    assertSchema('knowledge-recipe', input, file);
    assertUniqueIds(
      input.steps.map((step) => step.step_id),
      'step_id',
      file,
    );
    const existing = this.readRecipe(input.recipe_id);
    if (existing && canonicalJson(stripRecipeVolatile(existing)) === canonicalJson(stripRecipeVolatile(input))) {
      return existing;
    }
    const timestamp = this.now();
    const next: KnowledgeRecipeDoc = {
      ...input,
      schema: 'aitest/knowledge-recipe@1',
      version: existing ? existing.version + 1 : Math.max(1, input.version),
      created_at: existing?.created_at ?? input.created_at ?? timestamp,
      updated_at: timestamp,
      verified_at: input.verified_at ?? timestamp,
    };
    writeYamlFile(file, next);
    this.rebuildIndexUnlocked();
    return next;
  }

  upsertLesson(input: KnowledgeLessonDoc): KnowledgeLessonDoc {
    return this.transaction(() => this.upsertLessonUnlocked(input));
  }

  private upsertLessonUnlocked(input: KnowledgeLessonDoc): KnowledgeLessonDoc {
    const file = this.lessonsFile();
    assertSchema('knowledge-lesson', input, file);
    assertLessonSource(input, file);
    if (input.lesson_id.trim().length === 0) {
      throw configError('lesson_id 不能为空', file);
    }
    const existingLessons = this.readLessons();
    const index = existingLessons.findIndex((item) => item.lesson_id === input.lesson_id);
    const existing = index >= 0 ? existingLessons[index] : undefined;
    if (
      existing &&
      canonicalJson(stripLessonVolatile(existing)) === canonicalJson(stripLessonVolatile(input))
    ) {
      return existing;
    }
    const timestamp = this.now();
    const next: KnowledgeLessonDoc = {
      ...input,
      schema: 'aitest/knowledge-lesson@1',
      created_at: existing?.created_at ?? input.created_at ?? timestamp,
      updated_at: timestamp,
    };
    const lessons = [...existingLessons];
    if (index >= 0) {
      lessons[index] = next;
    } else {
      lessons.push(next);
    }
    this.writeLessonsWithArchive(lessons);
    this.rebuildIndexUnlocked();
    return next;
  }

  replaceLessons(input: KnowledgeLessonDoc[]): KnowledgeLessonDoc[] {
    return this.transaction(() => {
      const file = this.lessonsFile();
      let existingById = new Map<string, KnowledgeLessonDoc>();
      try {
        existingById = new Map(
          this.readLessons().map((lesson) => [lesson.lesson_id, lesson] as const),
        );
      } catch {
        existingById = new Map();
      }
      let timestamp: string | undefined;
      const normalized = input.map((lesson, index) => {
        assertSchema('knowledge-lesson', lesson, `${file}:${index + 1}`);
        assertLessonSource(lesson, `${file}:${index + 1}`);
        if (lesson.lesson_id.trim().length === 0) {
          throw configError('lesson_id 不能为空', `${file}:${index + 1}`);
        }
        const existing = existingById.get(lesson.lesson_id);
        if (!existing) {
          return lesson;
        }
        const contentChanged =
          canonicalJson(omitKeys(existing, ['updated_at'])) !==
          canonicalJson(omitKeys(lesson, ['updated_at']));
        const existingAt = Date.parse(existing.updated_at);
        const incomingAt = Date.parse(lesson.updated_at);
        if (contentChanged) {
          if (
            Number.isNaN(incomingAt) ||
            Number.isNaN(existingAt) ||
            incomingAt <= existingAt
          ) {
            timestamp ??= this.now();
            return { ...lesson, updated_at: timestamp };
          }
          return lesson;
        }
        if (!Number.isNaN(existingAt) && (Number.isNaN(incomingAt) || incomingAt < existingAt)) {
          return { ...lesson, updated_at: existing.updated_at };
        }
        return lesson;
      });
      assertUniqueIds(
        normalized.map((lesson) => lesson.lesson_id),
        'lesson_id',
        file,
      );
      this.writeLessonsWithArchive(normalized);
      this.rebuildIndexUnlocked();
      return normalized;
    });
  }

  updateRecipeState(
    recipeId: string,
    updater: (recipe: KnowledgeRecipeDoc) => KnowledgeRecipeDoc,
  ): KnowledgeRecipeDoc {
    return this.transaction(() => {
      const existing = this.readRecipe(recipeId);
      if (!existing) {
        throw notFoundError(`知识配方不存在：${recipeId}`, '先写入配方或重建知识索引');
      }
      const file = this.recipeFile(recipeId);
      const next = updater(existing);
      if (next.recipe_id !== recipeId) {
        throw configError(
          `配方更新不得修改 recipe_id：${file}`,
          `原值 ${recipeId}，新值 ${next.recipe_id}`,
        );
      }
      assertSchema('knowledge-recipe', next, file);
      assertUniqueIds(
        next.steps.map((step) => step.step_id),
        'step_id',
        file,
      );
      writeYamlFile(file, next);
      this.rebuildIndexUnlocked();
      return next;
    });
  }

  saveImportState(input: KnowledgeImportStateDoc): KnowledgeImportStateDoc {
    return this.transaction(() => {
      const file = this.importStateFile();
      assertSchema('knowledge-import', input, file);
      const next: KnowledgeImportStateDoc = {
        ...input,
        schema: 'aitest/knowledge-import@1',
        updated_at: input.updated_at ?? this.now(),
      };
      writeJsonAtomic(file, next);
      return next;
    });
  }

  rebuildIndex(): KnowledgeIndexDoc {
    return this.transaction(() => this.rebuildIndexUnlocked());
  }

  private rebuildIndexUnlocked(): KnowledgeIndexDoc {
    const file = this.indexFile();
    let existing: KnowledgeIndexDoc | null = null;
    try {
      existing = this.readIndex();
    } catch {
      existing = null;
    }
    const nowDate = this.nowFn();
    const profile = this.readProfile();
    const map = this.readMap();
    const recipes = this.readRecipes();
    const lessons = this.readLessons();
    const next: KnowledgeIndexDoc = {
      schema: 'aitest/knowledge-index@1',
      version: (existing?.version ?? 0) + 1,
      updated_at: this.now(),
      profile: profile
        ? {
            profile_id: profile.profile_id,
            name: profile.name,
            updated_at: profile.updated_at,
            stale: isExpired(profile.validity.expires_at, nowDate),
          }
        : null,
      map: map
        ? {
            map_id: map.map_id,
            verified_at: map.verified_at,
            stale: map.stale.is_stale === true,
            page_count: map.pages.length,
          }
        : null,
      recipes: recipes.map((recipe) => ({
        recipe_id: recipe.recipe_id,
        title: recipe.title,
        kind: recipe.kind,
        stale: recipe.stale?.is_stale === true,
        version: recipe.version,
      })),
      lessons: lessons.map((lesson) => ({
        lesson_id: lesson.lesson_id,
        title: lesson.title,
        status: lesson.status,
      })),
    };
    assertSchema('knowledge-index', next, file);
    writeJsonAtomic(file, next);
    return next;
  }

  status(options: KnowledgeListOptions = {}): KnowledgeStatusSummary {
    const nowDate = options.now ?? this.nowFn();
    const profile = this.readProfile();
    const map = this.readMap();
    const recipes = this.readRecipes();
    const lessons = this.readLessons();
    const entries: KnowledgeStatusEntry[] = [];
    if (profile) {
      const expired = isExpired(profile.validity.expires_at, nowDate);
      entries.push({
        kind: 'profile',
        id: profile.profile_id,
        title: profile.name,
        stale: expired,
        expired,
        updated_at: profile.updated_at,
      });
    }
    const mapExpired = false;
    const mapStale = map ? map.stale.is_stale === true : false;
    if (map) {
      if (map.pages.length === 0) {
        entries.push({
          kind: 'map',
          id: map.map_id,
          title: '页面地图',
          stale: mapStale,
          expired: mapExpired,
          updated_at: map.updated_at,
        });
      } else {
        for (const page of map.pages) {
          entries.push({
            kind: 'map',
            id: page.page_id,
            title: page.title,
            stale: mapStale,
            expired: mapExpired,
            updated_at: map.updated_at,
          });
        }
      }
    }
    const staleRecipes: string[] = [];
    const expiredRecipes: string[] = [];
    for (const recipe of recipes) {
      const expired = isExpired(recipe.validity.expires_at, nowDate);
      const stale = recipe.stale?.is_stale === true;
      if (stale) {
        staleRecipes.push(recipe.recipe_id);
      }
      if (expired) {
        expiredRecipes.push(recipe.recipe_id);
      }
      entries.push({
        kind: 'recipe',
        id: recipe.recipe_id,
        title: recipe.title,
        stale,
        expired,
        updated_at: recipe.updated_at,
      });
    }
    const staleLessons: string[] = [];
    const expiredLessons: string[] = [];
    for (const lesson of lessons) {
      const expired = isExpired(lesson.validity.expires_at, nowDate);
      if (lesson.status === 'stale') {
        staleLessons.push(lesson.lesson_id);
      }
      if (expired) {
        expiredLessons.push(lesson.lesson_id);
      }
      entries.push({
        kind: 'lesson',
        id: lesson.lesson_id,
        title: lesson.title,
        stale: lesson.status === 'stale' || expired,
        expired,
        updated_at: lesson.updated_at,
      });
    }
    const kindOrder: Record<KnowledgeStatusEntry['kind'], number> = {
      profile: 0,
      map: 1,
      recipe: 2,
      lesson: 3,
    };
    entries.sort(
      (left, right) =>
        kindOrder[left.kind] - kindOrder[right.kind] ||
        left.id.localeCompare(right.id),
    );
    const offset = this.parseCursor(options.cursor);
    const limit = options.limit ?? DEFAULT_LIST_LIMIT;
    if (!Number.isInteger(limit) || limit <= 0) {
      throw usageError('limit 必须是正整数');
    }
    const page = entries.slice(offset, offset + limit);
    const nextOffset = offset + limit;
    return {
      dir: this.dir,
      files: {
        profile: exists(this.profileFile()),
        map: exists(this.mapFile()),
        recipes: isDirectory(this.recipesDir()),
        lessons: exists(this.lessonsFile()),
        index: exists(this.indexFile()),
        import_state: exists(this.importStateFile()),
      },
      counts: {
        pages: map?.pages.length ?? 0,
        nav_nodes: map?.nav_graph.nodes.length ?? 0,
        nav_edges: map?.nav_graph.edges.length ?? 0,
        recipes: recipes.length,
        lessons: lessons.length,
        lessons_active: lessons.filter((lesson) => lesson.status === 'active').length,
        lessons_stale: lessons.filter((lesson) => lesson.status === 'stale').length,
        lessons_retracted: lessons.filter((lesson) => lesson.status === 'retracted').length,
      },
      stale: {
        map: mapStale,
        map_reasons: map?.stale.reasons ?? [],
        recipes: staleRecipes,
        lessons: staleLessons,
      },
      expired: {
        profile: profile ? isExpired(profile.validity.expires_at, nowDate) : false,
        map: mapExpired,
        recipes: expiredRecipes,
        lessons: expiredLessons,
      },
      entries: page,
      total_entries: entries.length,
      next_cursor: nextOffset < entries.length ? String(nextOffset) : null,
    };
  }

  private parseCursor(cursor: string | undefined): number {
    if (cursor === undefined || cursor.trim() === '') {
      return 0;
    }
    if (!/^\d+$/.test(cursor.trim())) {
      throw usageError(`游标不合法：${cursor}`, '游标来自上一次查询返回的 next_cursor');
    }
    return Number(cursor.trim());
  }

  private writeLessonsWithArchive(lessons: KnowledgeLessonDoc[]): void {
    const active = [...lessons];
    const archived: KnowledgeLessonDoc[] = [];
    while (
      active.length > 1 &&
      (active.length > this.maxLessons ||
        Buffer.byteLength(
          `${active.map((item) => JSON.stringify(item)).join('\n')}\n`,
          'utf8',
        ) > this.maxLessonsBytes)
    ) {
      let oldestIndex = 0;
      for (let index = 1; index < active.length; index += 1) {
        if (active[index].updated_at < active[oldestIndex].updated_at) {
          oldestIndex = index;
        }
      }
      const [removed] = active.splice(oldestIndex, 1);
      archived.push(removed);
    }
    if (archived.length > 0) {
      this.appendArchive(archived);
    }
    writeJsonLinesAtomic(this.lessonsFile(), active);
  }

  private appendArchive(entries: readonly KnowledgeLessonDoc[]): void {
    const file = this.lessonsArchiveFile();
    const existing = readJsonLinesStrict<KnowledgeLessonDoc>(file);
    const seen = new Set(existing.map((item) => `${item.lesson_id}|${item.updated_at}`));
    const appended = entries.filter((item) => !seen.has(`${item.lesson_id}|${item.updated_at}`));
    if (appended.length === 0) {
      return;
    }
    writeJsonLinesAtomic(file, [...existing, ...appended]);
  }
}

export function knowledgeV1Dir(projectDir: string): string {
  return path.join(path.resolve(projectDir), KNOWLEDGE_V1_RELATIVE_DIR);
}
