import { redactDeep } from '../core/redact.js';

export interface KnowledgeHits {
  profile: Record<string, unknown> | null;
  map_summary: Record<string, unknown> | null;
  recipes: Array<string | Record<string, unknown>>;
  lessons: Array<Record<string, unknown>>;
}

export interface KnowledgeBootstrapInput {
  profile?: Record<string, unknown> | null;
  map?: Record<string, unknown> | null;
  recipes?: ReadonlyArray<string | Record<string, unknown>>;
  lessons?: ReadonlyArray<Record<string, unknown>>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
}

function summarizeMap(map: Record<string, unknown>): Record<string, unknown> {
  const pages = Array.isArray(map.pages) ? map.pages.filter(isRecord) : [];
  const navGraph = isRecord(map.nav_graph) ? map.nav_graph : {};
  const stale = isRecord(map.stale) ? map.stale : {};
  return {
    page_ids: pages
      .map((page) => (typeof page.page_id === 'string' ? page.page_id : ''))
      .filter((id) => id.length > 0),
    nav_node_count: Array.isArray(navGraph.nodes) ? navGraph.nodes.length : 0,
    nav_edge_count: Array.isArray(navGraph.edges) ? navGraph.edges.length : 0,
    recipe_ids: asStringArray(navGraph.recipe_ids),
    stale: stale.is_stale === true,
  };
}

function summarizeLesson(lesson: Record<string, unknown>): Record<string, unknown> {
  const summary: Record<string, unknown> = {};
  for (const key of ['lesson_id', 'title', 'situation', 'lesson', 'confidence', 'status', 'applies_to']) {
    if (lesson[key] !== undefined) {
      summary[key] = lesson[key];
    }
  }
  return redactDeep(summary);
}

export function buildKnowledgeHits(input?: KnowledgeBootstrapInput): KnowledgeHits {
  if (input === undefined) {
    return { profile: null, map_summary: null, recipes: [], lessons: [] };
  }
  const profile = isRecord(input.profile) ? redactDeep(input.profile) : null;
  const mapSummary = isRecord(input.map) ? summarizeMap(input.map) : null;
  const recipes: Array<string | Record<string, unknown>> = [];
  for (const recipe of input.recipes ?? []) {
    if (typeof recipe === 'string' && recipe.trim().length > 0) {
      recipes.push(recipe.trim());
    } else if (isRecord(recipe) && typeof recipe.recipe_id === 'string' && recipe.recipe_id.trim().length > 0) {
      recipes.push({
        recipe_id: recipe.recipe_id,
        ...(typeof recipe.title === 'string' ? { title: recipe.title } : {}),
        ...(typeof recipe.kind === 'string' ? { kind: recipe.kind } : {}),
      });
    }
    if (recipes.length >= 50) {
      break;
    }
  }
  const lessons: Array<Record<string, unknown>> = [];
  for (const lesson of input.lessons ?? []) {
    if (isRecord(lesson)) {
      lessons.push(summarizeLesson(lesson));
    }
    if (lessons.length >= 50) {
      break;
    }
  }
  return { profile, map_summary: mapSummary, recipes, lessons };
}

export function recipeIdsFromKnowledgeHits(hits: KnowledgeHits): string[] {
  const ids: string[] = [];
  for (const recipe of hits.recipes) {
    if (typeof recipe === 'string') {
      ids.push(recipe);
    } else if (typeof recipe.recipe_id === 'string') {
      ids.push(recipe.recipe_id);
    }
  }
  return ids;
}
