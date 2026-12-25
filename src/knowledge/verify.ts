import { canonicalJson } from '../contracts/loader.js';
import { errorMessage, notFoundError, usageError } from '../core/errors.js';
import { nowIso } from '../core/fsx.js';
import type { KnowledgeStore } from './store.js';
import type {
  KnowledgeLessonDoc,
  KnowledgeMapPage,
  KnowledgeRecipeDoc,
} from './types.js';

export interface KnowledgeRuntimeProbe {
  pageReachable?(page: KnowledgeMapPage): boolean | Promise<boolean>;
  selectorPresent?(page: KnowledgeMapPage, selector: string): boolean | Promise<boolean>;
  recipeReachable?(recipe: KnowledgeRecipeDoc): boolean | Promise<boolean>;
}

export interface VerifyKnowledgeOptions {
  currentVersionRef?: string;
  probe?: KnowledgeRuntimeProbe;
  ids?: string[];
  now?: Date;
  markStale?: boolean;
}

export type VerifyKnowledgeKind = 'map' | 'recipe' | 'lesson' | 'unknown';

export interface VerifyKnowledgeEntry {
  kind: VerifyKnowledgeKind;
  id: string;
  reasons: string[];
}

export interface VerifyKnowledgeResult {
  verified: VerifyKnowledgeEntry[];
  stale: VerifyKnowledgeEntry[];
  failed: VerifyKnowledgeEntry[];
}

export interface RecordReuseInput {
  kind: 'map' | 'recipe' | 'lesson';
  id?: string;
  taskId?: string;
  now?: Date;
}

export interface MarkStaleInput {
  kind: 'map' | 'recipe' | 'lesson';
  id?: string;
  reasons: string[];
  now?: Date;
}

interface ProbeOutcome {
  ok: boolean;
  error?: string;
}

interface PageProbeResult {
  reasons: string[];
  failed?: string;
}

interface RecipeProbeResult extends PageProbeResult {
  version: number;
}

function unique(items: readonly string[]): string[] {
  return [...new Set(items)];
}

function versionReasons(actual: string | undefined, expected: string | undefined): string[] {
  if (expected === undefined) {
    return [];
  }
  if (!actual) {
    return [`knowledge_version_mismatch:missing(${expected})`];
  }
  if (actual !== expected) {
    return [`knowledge_version_mismatch:expected=${expected},actual=${actual}`];
  }
  return [];
}

function expiryReasons(expiresAt: string | undefined, now: Date): string[] {
  if (!expiresAt) {
    return [];
  }
  const timestamp = Date.parse(expiresAt);
  if (Number.isNaN(timestamp)) {
    return ['knowledge_stale:invalid_expires_at'];
  }
  return timestamp <= now.getTime() ? ['knowledge_stale:expired'] : [];
}

async function runProbe(
  probe: () => boolean | Promise<boolean>,
  label: string,
): Promise<ProbeOutcome> {
  try {
    const value = await probe();
    return { ok: value === true };
  } catch (error) {
    return { ok: false, error: `probe_error:${label}:${errorMessage(error)}` };
  }
}

function pageSignature(page: KnowledgeMapPage): string {
  return canonicalJson({
    url_pattern: page.url_pattern,
    key_selectors: page.key_selectors,
  });
}

/**
 * 页面运行时核验：缺页面可达探针时无法判定，缺选择器探针且页面声明了关键选择器时也无法判定；
 * 已确认页面不可达时不再探测选择器。
 */
async function probePage(
  probe: KnowledgeRuntimeProbe | undefined,
  page: KnowledgeMapPage,
): Promise<PageProbeResult> {
  if (!probe?.pageReachable) {
    return { reasons: [], failed: 'probe_unavailable:pageReachable' };
  }
  const reachable = await runProbe(
    () => probe.pageReachable!(page),
    `page:${page.page_id}`,
  );
  if (reachable.error) {
    return { reasons: [], failed: reachable.error };
  }
  if (!reachable.ok) {
    return { reasons: [`runtime_unreachable:${page.page_id}`] };
  }
  if (page.key_selectors.length === 0) {
    return { reasons: [] };
  }
  if (!probe.selectorPresent) {
    return { reasons: [], failed: 'probe_unavailable:selectorPresent' };
  }
  const reasons: string[] = [];
  for (const selector of page.key_selectors) {
    const outcome = await runProbe(
      () => probe.selectorPresent!(page, selector.selector),
      `selector:${page.page_id}:${selector.selector}`,
    );
    if (outcome.error) {
      return { reasons: [], failed: outcome.error };
    }
    if (!outcome.ok) {
      reasons.push(`selector_missing:${page.page_id}:${selector.selector}`);
    }
  }
  return { reasons };
}

async function probeRecipe(
  probe: KnowledgeRuntimeProbe | undefined,
  recipe: KnowledgeRecipeDoc,
): Promise<PageProbeResult> {
  if (!probe?.recipeReachable) {
    return { reasons: [], failed: 'probe_unavailable:recipeReachable' };
  }
  const outcome = await runProbe(
    () => probe.recipeReachable!(recipe),
    `recipe:${recipe.recipe_id}`,
  );
  if (outcome.error) {
    return { reasons: [], failed: outcome.error };
  }
  if (!outcome.ok) {
    return { reasons: [`runtime_unreachable:${recipe.recipe_id}`] };
  }
  return { reasons: [] };
}

/**
 * 复用前核验：版本一致、未过期、运行时可达；异步探测在锁外执行，
 * 评估与写回在知识写锁内基于最新文件完成，避免覆盖并发写入。
 */
export async function verifyKnowledgeOnUse(
  store: KnowledgeStore,
  options: VerifyKnowledgeOptions = {},
): Promise<VerifyKnowledgeResult> {
  const nowDate = options.now ?? new Date();
  const now = nowIso(nowDate);
  const mark = options.markStale !== false;
  const result: VerifyKnowledgeResult = { verified: [], stale: [], failed: [] };
  const ids = options.ids && options.ids.length > 0 ? new Set(options.ids) : null;

  const snapshotMap = store.readMap();
  const snapshotRecipes = store.readRecipes();
  const pageProbes = new Map<string, PageProbeResult>();
  const pageSignatures = new Map<string, string>();
  if (snapshotMap) {
    const mapIdRequested = ids?.has(snapshotMap.map_id) ?? false;
    const pages =
      ids === null || mapIdRequested
        ? snapshotMap.pages
        : snapshotMap.pages.filter((page) => ids.has(page.page_id));
    for (const page of pages) {
      pageSignatures.set(page.page_id, pageSignature(page));
      pageProbes.set(page.page_id, await probePage(options.probe, page));
    }
  }
  const recipeProbes = new Map<string, RecipeProbeResult>();
  for (const recipe of snapshotRecipes) {
    if (ids && !ids.has(recipe.recipe_id)) {
      continue;
    }
    const probed = await probeRecipe(options.probe, recipe);
    recipeProbes.set(recipe.recipe_id, { ...probed, version: recipe.version });
  }

  store.transaction(() => {
    const map = store.readMap();
    const recipes = store.readRecipes();
    const lessons = store.readLessons();
    const claimed = new Set<string>();
    let mapVerification: { staleReasons: string[]; verified: boolean } | null = null;
    const recipeUpdates = new Map<string, { kind: 'stale' | 'verified'; reasons: string[] }>();
    const lessonUpdates = new Map<string, { kind: 'stale' | 'verified'; reasons: string[] }>();

    if (map) {
      const mapIdRequested = ids?.has(map.map_id) ?? false;
      const pagesToVerify =
        ids === null || mapIdRequested
          ? map.pages
          : map.pages.filter((page) => ids.has(page.page_id));
      for (const page of pagesToVerify) {
        claimed.add(page.page_id);
      }
      if (mapIdRequested) {
        claimed.add(map.map_id);
      }
      const baseReasons = versionReasons(map.version_ref, options.currentVersionRef);
      const pageResults: Array<{ page: KnowledgeMapPage; reasons: string[]; failed?: string }> = [];
      for (const page of pagesToVerify) {
        const probed = pageProbes.get(page.page_id);
        const signature = pageSignatures.get(page.page_id);
        if (!probed || signature !== pageSignature(page)) {
          pageResults.push({
            page,
            reasons: [],
            failed: 'probe_unavailable:page_changed_during_verify',
          });
          continue;
        }
        pageResults.push({ page, ...probed });
      }
      if (ids === null) {
        const staleReasons = [...baseReasons];
        let anyFailure = false;
        if (baseReasons.length > 0) {
          result.stale.push({ kind: 'map', id: map.map_id, reasons: baseReasons });
        }
        for (const item of pageResults) {
          if (item.failed) {
            anyFailure = true;
            result.failed.push({ kind: 'map', id: item.page.page_id, reasons: [item.failed] });
          } else if (item.reasons.length > 0) {
            staleReasons.push(...item.reasons);
            result.stale.push({ kind: 'map', id: item.page.page_id, reasons: item.reasons });
          }
        }
        if (staleReasons.length > 0) {
          mapVerification = { staleReasons: unique(staleReasons), verified: false };
        } else if (!anyFailure) {
          result.verified.push({ kind: 'map', id: map.map_id, reasons: [] });
          mapVerification = { staleReasons: [], verified: true };
        }
      } else if (mapIdRequested) {
        const reasons = [...baseReasons];
        const failedReasons: string[] = [];
        for (const item of pageResults) {
          if (item.failed) {
            failedReasons.push(item.failed);
          } else {
            reasons.push(...item.reasons);
          }
        }
        if (failedReasons.length > 0) {
          result.failed.push({ kind: 'map', id: map.map_id, reasons: unique(failedReasons) });
        } else if (reasons.length > 0) {
          const merged = unique(reasons);
          result.stale.push({ kind: 'map', id: map.map_id, reasons: merged });
          mapVerification = { staleReasons: merged, verified: false };
        } else {
          result.verified.push({ kind: 'map', id: map.map_id, reasons: [] });
          mapVerification = { staleReasons: [], verified: true };
        }
      } else {
        const staleReasons: string[] = [...baseReasons];
        let anyFailure = false;
        for (const item of pageResults) {
          if (item.failed) {
            anyFailure = true;
            result.failed.push({ kind: 'map', id: item.page.page_id, reasons: [item.failed] });
            continue;
          }
          const reasons = unique([...baseReasons, ...item.reasons]);
          if (reasons.length > 0) {
            staleReasons.push(...reasons);
            result.stale.push({ kind: 'map', id: item.page.page_id, reasons });
          } else {
            result.verified.push({ kind: 'map', id: item.page.page_id, reasons: [] });
          }
        }
        if (staleReasons.length > 0) {
          mapVerification = { staleReasons: unique(staleReasons), verified: false };
        } else if (!anyFailure && pageResults.length > 0) {
          mapVerification = { staleReasons: [], verified: true };
        }
      }
    }

    for (const recipe of recipes) {
      if (ids && !ids.has(recipe.recipe_id)) {
        continue;
      }
      if (ids) {
        claimed.add(recipe.recipe_id);
      }
      const reasons = [
        ...versionReasons(
          recipe.version_ref ?? recipe.validity.version_ref,
          options.currentVersionRef,
        ),
        ...expiryReasons(recipe.validity.expires_at, nowDate),
      ];
      const probed = recipeProbes.get(recipe.recipe_id);
      if (!probed || probed.version !== recipe.version) {
        if (reasons.length > 0) {
          result.stale.push({ kind: 'recipe', id: recipe.recipe_id, reasons });
          recipeUpdates.set(recipe.recipe_id, { kind: 'stale', reasons });
        } else {
          result.failed.push({
            kind: 'recipe',
            id: recipe.recipe_id,
            reasons: ['probe_unavailable:recipe_changed_during_verify'],
          });
        }
        continue;
      }
      if (probed.failed) {
        if (reasons.length > 0) {
          result.stale.push({ kind: 'recipe', id: recipe.recipe_id, reasons });
          recipeUpdates.set(recipe.recipe_id, { kind: 'stale', reasons });
        } else {
          result.failed.push({ kind: 'recipe', id: recipe.recipe_id, reasons: [probed.failed] });
        }
        continue;
      }
      reasons.push(...probed.reasons);
      if (reasons.length > 0) {
        result.stale.push({ kind: 'recipe', id: recipe.recipe_id, reasons });
        recipeUpdates.set(recipe.recipe_id, { kind: 'stale', reasons });
      } else {
        result.verified.push({ kind: 'recipe', id: recipe.recipe_id, reasons: [] });
        recipeUpdates.set(recipe.recipe_id, { kind: 'verified', reasons: [] });
      }
    }

    for (const lesson of lessons) {
      if (ids && !ids.has(lesson.lesson_id)) {
        continue;
      }
      if (ids) {
        claimed.add(lesson.lesson_id);
      }
      if (lesson.status === 'retracted') {
        if (ids) {
          result.failed.push({ kind: 'lesson', id: lesson.lesson_id, reasons: ['lesson_retracted'] });
        }
        continue;
      }
      const reasons = [
        ...versionReasons(lesson.validity.version_ref, options.currentVersionRef),
        ...expiryReasons(lesson.validity.expires_at, nowDate),
      ];
      if (reasons.length > 0) {
        result.stale.push({ kind: 'lesson', id: lesson.lesson_id, reasons });
        lessonUpdates.set(lesson.lesson_id, { kind: 'stale', reasons });
      } else {
        result.verified.push({ kind: 'lesson', id: lesson.lesson_id, reasons: [] });
        lessonUpdates.set(lesson.lesson_id, { kind: 'verified', reasons: [] });
      }
    }

    if (ids) {
      for (const id of ids) {
        if (!claimed.has(id)) {
          result.failed.push({ kind: 'unknown', id, reasons: ['knowledge_not_found'] });
        }
      }
    }

    if (mark && (mapVerification || recipeUpdates.size > 0 || lessonUpdates.size > 0)) {
      if (map && mapVerification) {
        if (mapVerification.staleReasons.length > 0) {
          store.saveMap({
            ...map,
            stale: {
              is_stale: true,
              reasons: mapVerification.staleReasons,
              marked_at: now,
            },
            updated_at: now,
          });
        } else if (mapVerification.verified) {
          store.saveMap({
            ...map,
            stale: { is_stale: false, reasons: [] },
            verified_at: now,
            updated_at: now,
          });
        }
      }
      for (const [id, update] of recipeUpdates) {
        store.updateRecipeState(id, (recipe) =>
          update.kind === 'stale'
            ? {
                ...recipe,
                stale: { is_stale: true, reasons: update.reasons, marked_at: now },
                updated_at: now,
              }
            : {
                ...recipe,
                stale: { is_stale: false, reasons: [] },
                verified_at: now,
                updated_at: now,
              },
        );
      }
      if (lessonUpdates.size > 0) {
        const updated: KnowledgeLessonDoc[] = lessons.map((lesson) => {
          const update = lessonUpdates.get(lesson.lesson_id);
          if (!update) {
            return lesson;
          }
          if (update.kind === 'stale') {
            return { ...lesson, status: 'stale', updated_at: now };
          }
          return {
            ...lesson,
            status: lesson.status === 'stale' ? 'active' : lesson.status,
            last_verified_at: now,
            validity: { ...lesson.validity, verified_at: now },
            updated_at: now,
          };
        });
        store.replaceLessons(updated);
      }
    }
  });

  return result;
}

/** 复用成功后记录验证时间与使用计数，并保留来源任务标识；读改写在同一写锁内完成。 */
export function recordKnowledgeReuse(
  store: KnowledgeStore,
  input: RecordReuseInput,
): VerifyKnowledgeEntry {
  const now = nowIso(input.now ?? new Date());
  if (input.kind === 'map') {
    return store.transaction(() => {
      const map = store.readMap();
      if (!map) {
        throw notFoundError('知识地图不存在', '先写入 map.json 或重建知识索引');
      }
      store.saveMap({
        ...map,
        stale: { is_stale: false, reasons: [] },
        verified_at: now,
        updated_at: now,
        ...(map.source_task_id || !input.taskId ? {} : { source_task_id: input.taskId }),
      });
      return { kind: 'map', id: map.map_id, reasons: [] };
    });
  }
  if (input.kind === 'recipe') {
    if (!input.id) {
      throw usageError('记录配方复用需要 recipe_id');
    }
    const updated = store.updateRecipeState(input.id, (recipe) => ({
      ...recipe,
      stale: { is_stale: false, reasons: [] },
      verified_at: now,
      updated_at: now,
      ...(recipe.source_task_id || !input.taskId ? {} : { source_task_id: input.taskId }),
    }));
    return { kind: 'recipe', id: updated.recipe_id, reasons: [] };
  }
  if (!input.id) {
    throw usageError('记录经验复用需要 lesson_id');
  }
  const lessonId = input.id;
  return store.transaction(() => {
    const lessons = store.readLessons();
    const existing = lessons.find((lesson) => lesson.lesson_id === lessonId);
    if (!existing) {
      throw notFoundError(`知识经验不存在：${lessonId}`, '先写入经验或重建知识索引');
    }
    const next: KnowledgeLessonDoc = {
      ...existing,
      status: existing.status === 'stale' ? 'active' : existing.status,
      usage_count: existing.usage_count + 1,
      last_verified_at: now,
      validity: { ...existing.validity, verified_at: now },
      updated_at: now,
      ...(existing.source_task_id || !input.taskId ? {} : { source_task_id: input.taskId }),
    };
    store.replaceLessons(
      lessons.map((lesson) => (lesson.lesson_id === lessonId ? next : lesson)),
    );
    return { kind: 'lesson', id: lessonId, reasons: [] };
  });
}

/** 回退重探失败时显式标记失效，供后续更新与重探追踪。 */
export function markKnowledgeStale(
  store: KnowledgeStore,
  input: MarkStaleInput,
): VerifyKnowledgeEntry {
  const reasons = unique(input.reasons.filter((reason) => reason.trim().length > 0));
  if (reasons.length === 0) {
    throw usageError('标记失效需要至少一个原因');
  }
  const now = nowIso(input.now ?? new Date());
  if (input.kind === 'map') {
    return store.transaction(() => {
      const map = store.readMap();
      if (!map) {
        throw notFoundError('知识地图不存在', '先写入 map.json 或重建知识索引');
      }
      store.saveMap({
        ...map,
        stale: { is_stale: true, reasons, marked_at: now },
        updated_at: now,
      });
      return { kind: 'map', id: map.map_id, reasons };
    });
  }
  if (input.kind === 'recipe') {
    if (!input.id) {
      throw usageError('标记配方失效需要 recipe_id');
    }
    const updated = store.updateRecipeState(input.id, (recipe) => ({
      ...recipe,
      stale: { is_stale: true, reasons, marked_at: now },
      updated_at: now,
    }));
    return { kind: 'recipe', id: updated.recipe_id, reasons };
  }
  if (!input.id) {
    throw usageError('标记经验失效需要 lesson_id');
  }
  const lessonId = input.id;
  return store.transaction(() => {
    const lessons = store.readLessons();
    const existing = lessons.find((lesson) => lesson.lesson_id === lessonId);
    if (!existing) {
      throw notFoundError(`知识经验不存在：${lessonId}`, '先写入经验或重建知识索引');
    }
    store.replaceLessons(
      lessons.map((lesson) =>
        lesson.lesson_id === lessonId
          ? { ...lesson, status: 'stale', updated_at: now }
          : lesson,
      ),
    );
    return { kind: 'lesson', id: lessonId, reasons };
  });
}
