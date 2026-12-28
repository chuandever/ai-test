import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';

import { canonicalJson, shortHash8 } from '../contracts/loader.js';
import { errorMessage, configError } from '../core/errors.js';
import { exists, isDirectory, nowIso, relativePosix, toPosix } from '../core/fsx.js';
import { redactDeep } from '../core/redact.js';
import { KnowledgeStore } from './store.js';
import type {
  KnowledgeImportResult,
  KnowledgeImportSourceRecord,
  KnowledgeImportStateDoc,
  KnowledgeLessonDoc,
  KnowledgeMapPage,
  KnowledgeNavNode,
  KnowledgeRecipeDoc,
  KnowledgeRecipeKind,
  KnowledgeRecipeStep,
} from './types.js';

const RECIPE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const LEGACY_RECIPE_ACTIONS = new Set([
  'goto',
  'click',
  'hover',
  'fill',
  'select',
  'press',
  'wait',
  'login',
  'http_get',
  'http_request',
  'expect_visible',
  'expect_text',
  'expect_url',
  'expect_response',
  'seed_data',
  'cleanup_data',
  'assert_json',
  'assert_data',
]);
const RECIPE_KINDS: readonly KnowledgeRecipeKind[] = [
  'navigation',
  'login',
  'setup',
  'data_prep',
  'cleanup',
  'verification',
];
const LEGACY_DIRS: Array<{ dir: string; type: string }> = [
  { dir: 'pages', type: 'page' },
  { dir: 'actions', type: 'action' },
  { dir: 'entities', type: 'entity' },
  { dir: 'states', type: 'state' },
  { dir: 'rules', type: 'rule' },
  { dir: 'permissions', type: 'permission' },
  { dir: 'gaps', type: 'gap' },
];

export interface ImportLegacyOptions {
  projectDir: string;
  dryRun?: boolean;
  force?: boolean;
  now?: Date;
  store?: KnowledgeStore;
}

export interface ImportLegacyError {
  path: string;
  message: string;
}

export interface ImportLegacyResult {
  dry_run: boolean;
  imported: number;
  updated: number;
  skipped: number;
  skipped_conflict: number;
  errors: ImportLegacyError[];
  sources: KnowledgeImportSourceRecord[];
  state_file: string;
}

type LegacyEntry = Record<string, unknown>;

interface PlannedRecord {
  path: string;
  sha256: string;
  target: string;
  result: KnowledgeImportResult;
  error: string | null;
  apply?: () => void;
  targetHash?: string;
  resolveTargetHash?: (store: KnowledgeStore) => string | undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
}

function normalizeConfidence(value: unknown): 'high' | 'medium' | 'low' {
  return value === 'high' || value === 'medium' || value === 'low' ? value : 'low';
}

function normalizeIso(value: unknown, fallback: string): string {
  if (typeof value === 'string') {
    const timestamp = Date.parse(value);
    if (!Number.isNaN(timestamp)) {
      return new Date(timestamp).toISOString();
    }
  }
  return fallback;
}

function sanitizeLegacyRecipeId(oldId: string): string {
  return RECIPE_ID_PATTERN.test(oldId)
    ? oldId
    : `legacy-${shortHash8(`legacy-recipe:${oldId}`)}`;
}

function mapLegacyAction(raw: string): string | null {
  const aliases: Record<string, string> = {
    click_link: 'click',
    choose: 'select',
    wait_for_response: 'wait',
    auth_prompt: 'login',
  };
  const mapped = aliases[raw] ?? raw;
  return LEGACY_RECIPE_ACTIONS.has(mapped) ? mapped : null;
}

function legacySources(entry: LegacyEntry, relPath: string): Array<Record<string, unknown>> {
  const raw = Array.isArray(entry.sources) ? entry.sources.filter(isRecord) : [];
  const sources = raw.map((source) => redactDeep(source) as Record<string, unknown>);
  if (sources.length === 0) {
    sources.push({ kind: 'legacy', locator: relPath });
  }
  return sources;
}

function buildMapPage(
  entry: LegacyEntry,
  oldId: string,
  fileStem: string,
): { page: KnowledgeMapPage; node?: KnowledgeNavNode } {
  const details = isRecord(entry.details) ? entry.details : {};
  const pageId = `pg-legacy-${shortHash8(`page:${oldId || fileStem}`)}`;
  const title = asString(entry.title) ?? oldId ?? fileStem;
  const urlPattern =
    asString(details.url_pattern) ?? asString(details.url) ?? asString(details.path) ?? '/';
  const selectorSource = Array.isArray(details.key_selectors)
    ? details.key_selectors
    : Array.isArray(details.selectors)
      ? details.selectors
      : [];
  const keySelectors = selectorSource
    .map((item) => {
      if (typeof item === 'string') {
        return { selector: item, role: 'element' };
      }
      if (!isRecord(item)) {
        return undefined;
      }
      const selector = asString(item.selector);
      if (!selector) {
        return undefined;
      }
      return {
        selector,
        role: asString(item.role) ?? 'element',
        ...(asString(item.note) ? { note: asString(item.note) } : {}),
      };
    })
    .filter((item): item is { selector: string; role: string; note?: string } => item !== undefined);
  const fieldSource = Array.isArray(details.fields) ? details.fields : [];
  const fieldsSummary = fieldSource
    .map((item) => {
      if (!isRecord(item)) {
        return undefined;
      }
      const fieldId = asString(item.field_id) ?? asString(item.id);
      const selector = asString(item.selector);
      if (!fieldId || !selector) {
        return undefined;
      }
      return {
        field_id: fieldId,
        label: asString(item.label) ?? fieldId,
        selector,
        control: asString(item.control) ?? 'input',
      };
    })
    .filter(
      (item): item is { field_id: string; label: string; selector: string; control: string } =>
        item !== undefined,
    );
  const stateValue = details.state;
  const state = stateValue === 'view' || stateValue === 'edit' ? stateValue : 'unknown';
  const menuPath = asStringArray(details.menu_path);
  const breadcrumbs = asStringArray(details.breadcrumbs);
  const page: KnowledgeMapPage = {
    page_id: pageId,
    url_pattern: urlPattern,
    title,
    ...(menuPath.length > 0 ? { menu_path: menuPath } : {}),
    ...(breadcrumbs.length > 0 ? { breadcrumbs } : {}),
    key_selectors: keySelectors,
    fields_summary: fieldsSummary,
    state,
    legacy_ref: oldId || fileStem,
    confidence: normalizeConfidence(entry.confidence),
  };
  const disambiguator = asString(details.disambiguator);
  if (disambiguator) {
    page.disambiguator = disambiguator;
  }
  const navSelectors = asStringArray(details.selectors);
  const hasNavInfo =
    menuPath.length > 0 || navSelectors.length > 0 || details.nav === true;
  const safePage = redactDeep(page);
  if (!hasNavInfo) {
    return { page: safePage };
  }
  const node: KnowledgeNavNode = {
    node_id: `nav-legacy-${shortHash8(`nav:${oldId || fileStem}`)}`,
    page_id: pageId,
    label: title,
    menu_path: menuPath,
    selectors: navSelectors,
    reachable_by: { kind: menuPath.length > 0 ? 'menu_click' : 'url' },
    verified: false,
  };
  return { page: safePage, node: redactDeep(node) };
}

function buildRecipeFromEntry(
  entry: LegacyEntry,
  oldId: string,
  relPath: string,
  now: string,
): KnowledgeRecipeDoc {
  const details = isRecord(entry.details) ? entry.details : {};
  const recipeId = sanitizeLegacyRecipeId(oldId);
  const rawSteps = Array.isArray(details.steps) ? details.steps : [details];
  if (rawSteps.length === 0) {
    throw configError('旧动作条目缺少可映射的步骤');
  }
  const steps: KnowledgeRecipeStep[] = [];
  rawSteps.forEach((rawStep, index) => {
    if (!isRecord(rawStep)) {
      throw configError(`旧动作条目第 ${index + 1} 步不是对象`);
    }
    const rawAction = asString(rawStep.action);
    if (!rawAction) {
      throw configError(`旧动作条目第 ${index + 1} 步缺少 action`);
    }
    const action = mapLegacyAction(rawAction);
    if (!action) {
      throw configError(`旧动作条目第 ${index + 1} 步无法映射：${rawAction}`);
    }
    const step: KnowledgeRecipeStep = { step_id: `s${index + 1}`, action };
    const selector = asString(rawStep.selector);
    const text = asString(rawStep.text);
    const url = asString(rawStep.url) ?? asString(rawStep.path);
    if (selector) {
      step.selector = selector;
    }
    if (text) {
      step.text = text;
    }
    if (url) {
      step.url = url;
    }
    const valueRef = asString(rawStep.value_ref);
    if (valueRef && /^(env:[A-Za-z_][A-Za-z0-9_]*|file:[^#]+#[^#]+)$/.test(valueRef)) {
      step.value_ref = valueRef;
    }
    const expectUrl = asString(rawStep.expect_url_contains);
    if (expectUrl) {
      step.expect_url_contains = expectUrl;
    }
    const waitSelector = asString(rawStep.wait_selector);
    if (waitSelector) {
      step.wait_selector = waitSelector;
    }
    if (typeof rawStep.optional === 'boolean') {
      step.optional = rawStep.optional;
    }
    steps.push(step);
  });
  const kindValue = details.kind;
  const kind: KnowledgeRecipeKind =
    typeof kindValue === 'string' && (RECIPE_KINDS as readonly string[]).includes(kindValue)
      ? (kindValue as KnowledgeRecipeKind)
      : 'navigation';
  const preconditions = (Array.isArray(details.preconditions) ? details.preconditions : [])
    .map((item) => {
      if (typeof item === 'string' && item.trim().length > 0) {
        return { description: item.trim() };
      }
      if (isRecord(item) && asString(item.description)) {
        return {
          description: asString(item.description) as string,
          ...(asString(item.capability) ? { capability: asString(item.capability) } : {}),
        };
      }
      return undefined;
    })
    .filter((item): item is { description: string; capability?: string } => item !== undefined);
  const createdAt = normalizeIso(entry.created_at, now);
  const updatedAt = normalizeIso(entry.updated_at, createdAt);
  const versionRef = asString(entry.version_ref);
  return redactDeep({
    schema: 'aitest/knowledge-recipe@1',
    recipe_id: recipeId,
    title: asString(entry.title) ?? oldId,
    kind,
    version: 1,
    created_at: createdAt,
    updated_at: updatedAt,
    verified_at: normalizeIso(entry.last_verified, updatedAt),
    ...(versionRef ? { version_ref: versionRef } : {}),
    preconditions,
    steps,
    postconditions: [],
    validity: { verify_on_use: true, ...(versionRef ? { version_ref: versionRef } : {}) },
    confidence: normalizeConfidence(entry.confidence),
    sources: legacySources(entry, relPath),
    tags: ['legacy', kind],
    stale: { is_stale: true, reasons: ['legacy_import_unverified'], marked_at: now },
    legacy_ref: oldId,
  });
}

function buildNavigationRecipe(
  relPath: string,
  rawText: string,
  now: string,
): KnowledgeRecipeDoc {
  let parsed: unknown;
  try {
    parsed = YAML.parse(rawText);
  } catch (error) {
    throw configError(`旧导航配方 YAML 解析失败：${errorMessage(error)}`);
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.steps) || parsed.steps.length === 0) {
    throw configError('旧导航配方缺少 steps 数组');
  }
  const steps: KnowledgeRecipeStep[] = parsed.steps.map((rawStep, index) => {
    if (!isRecord(rawStep)) {
      throw configError(`旧导航配方第 ${index + 1} 步不是对象`);
    }
    const action = asString(rawStep.action);
    if (action !== 'goto' && action !== 'click' && action !== 'hover') {
      throw configError(`旧导航配方第 ${index + 1} 步 action 不合法：${String(rawStep.action)}`);
    }
    const step: KnowledgeRecipeStep = { step_id: `s${index + 1}`, action };
    const text = asString(rawStep.text);
    const selector = asString(rawStep.selector);
    const url = asString(rawStep.url);
    const expectUrl = asString(rawStep.expect_url_contains);
    const waitSelector = asString(rawStep.wait_selector);
    if (text) {
      step.text = text;
    }
    if (selector) {
      step.selector = selector;
    }
    if (url) {
      step.url = url;
    }
    if (expectUrl) {
      step.expect_url_contains = expectUrl;
    }
    if (waitSelector) {
      step.wait_selector = waitSelector;
    }
    return step;
  });
  return redactDeep({
    schema: 'aitest/knowledge-recipe@1',
    recipe_id: 'rcp-legacy-navigation',
    title: '旧导航配方（navigation.yaml）',
    kind: 'navigation',
    version: 1,
    created_at: now,
    updated_at: now,
    verified_at: now,
    preconditions: [],
    steps,
    postconditions: [],
    validity: { verify_on_use: true },
    confidence: 'low',
    sources: [{ kind: 'legacy', locator: relPath }],
    tags: ['legacy', 'navigation'],
    stale: { is_stale: true, reasons: ['legacy_import_unverified'], marked_at: now },
    legacy_ref: relPath,
  });
}

function buildLessonFromEntry(
  entry: LegacyEntry,
  oldId: string,
  type: string,
  relPath: string,
  now: string,
): KnowledgeLessonDoc {
  const details = isRecord(entry.details) ? entry.details : {};
  const title = asString(entry.title) ?? oldId;
  const summary = asString(entry.summary) ?? '';
  const lessonText =
    asString(details.lesson) ?? summary ?? asString(details.description) ?? title;
  const situation =
    asString(details.situation) ??
    `旧知识库条目（${type}）：${title}`;
  const evidencePaths = Array.isArray(entry.evidence)
    ? entry.evidence
        .map((item) => (isRecord(item) ? asString(item.path) : undefined))
        .filter((item): item is string => item !== undefined)
    : [];
  const sourceLocators = Array.isArray(entry.sources)
    ? entry.sources
        .map((item) => (isRecord(item) ? asString(item.locator) : undefined))
        .filter((item): item is string => item !== undefined)
    : [];
  const evidenceRefs = [...new Set([...evidencePaths, ...sourceLocators])];
  if (evidenceRefs.length === 0) {
    evidenceRefs.push(relPath);
  }
  const createdAt = normalizeIso(entry.created_at, now);
  const updatedAt = normalizeIso(entry.updated_at, createdAt);
  const versionRef = asString(entry.version_ref);
  const verifiedAt = asString(entry.last_verified)
    ? normalizeIso(entry.last_verified, updatedAt)
    : undefined;
  const pageIds = asStringArray(details.page_ids);
  const pageId = asString(details.page_id);
  if (pageId) {
    pageIds.push(pageId);
  }
  const ruleIds = asStringArray(details.rule_ids);
  const ruleId = asString(details.rule_id) ?? (type === 'rule' ? oldId : undefined);
  if (ruleId) {
    ruleIds.push(ruleId);
  }
  return redactDeep({
    schema: 'aitest/knowledge-lesson@1',
    lesson_id: `lsn-legacy-${shortHash8(`${type}:${oldId}`)}`,
    title,
    situation,
    lesson: lessonText,
    applies_to: {
      page_ids: [...new Set(pageIds)],
      rule_ids: [...new Set(ruleIds)],
      test_point_kinds: asStringArray(details.test_point_kinds),
      task_goal_terms: [
        ...new Set([...asStringArray(details.task_goal_terms), ...asStringArray(entry.tags)]),
      ],
    },
    evidence_refs: evidenceRefs,
    source_task_id: 'legacy-import',
    created_at: createdAt,
    updated_at: updatedAt,
    confidence: normalizeConfidence(entry.confidence),
    status: 'active',
    validity: {
      verify_on_use: true,
      ...(versionRef ? { version_ref: versionRef } : {}),
      ...(verifiedAt ? { verified_at: verifiedAt } : {}),
    },
    usage_count: 0,
    legacy_ref: oldId,
    legacy_type: type,
    legacy_source: relPath,
  });
}

function isModifiedSince(updatedAt: string | undefined, since: string | undefined): boolean {
  if (!updatedAt || !since) {
    return false;
  }
  const updated = Date.parse(updatedAt);
  const previous = Date.parse(since);
  return !Number.isNaN(updated) && !Number.isNaN(previous) && updated > previous;
}

function parseLegacyEntry(rawText: string, fileStem: string): LegacyEntry {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch (error) {
    throw configError(`旧知识条目 JSON 解析失败：${errorMessage(error)}`);
  }
  if (!isRecord(parsed)) {
    throw configError('旧知识条目不是对象');
  }
  if (!asString(parsed.id)) {
    parsed.id = fileStem;
  }
  return parsed;
}

function listLegacyKnowledgeFiles(projectDir: string): Array<{
  type: string;
  dir: string;
  absolute: string;
  relative: string;
}> {
  const legacyRoot = path.join(projectDir, 'knowledge');
  const files: Array<{
    type: string;
    dir: string;
    absolute: string;
    relative: string;
  }> = [];
  for (const mapping of LEGACY_DIRS) {
    const dir = path.join(legacyRoot, mapping.dir);
    if (!isDirectory(dir)) {
      continue;
    }
    for (const name of fs.readdirSync(dir).sort()) {
      if (!name.endsWith('.json') || name === 'index.json') {
        continue;
      }
      const absolute = path.join(dir, name);
      files.push({
        type: mapping.type,
        dir: mapping.dir,
        absolute,
        relative: toPosix(relativePosix(projectDir, absolute)),
      });
    }
  }
  return files;
}

function appliedBaseline(record: KnowledgeImportSourceRecord | undefined): string | undefined {
  if (!record) {
    return undefined;
  }
  if (record.applied_at !== undefined && record.applied_at !== null) {
    return record.applied_at;
  }
  if (record.result === 'imported' || record.result === 'updated') {
    return record.imported_at;
  }
  return undefined;
}

function conflictWithManualEdit(
  updatedAt: string | undefined,
  appliedAt: string | undefined,
): boolean {
  if (!updatedAt) {
    return false;
  }
  if (!appliedAt) {
    return true;
  }
  return isModifiedSince(updatedAt, appliedAt);
}

const RECIPE_VOLATILE_FIELDS = [
  'version',
  'created_at',
  'updated_at',
  'verified_at',
  'stale',
  'source_task_id',
];
const LESSON_VOLATILE_FIELDS = [
  'created_at',
  'updated_at',
  'status',
  'usage_count',
  'last_verified_at',
];
const NAV_NODE_VOLATILE_FIELDS = ['verified', 'last_verified_at'];

function omitFields(
  value: Record<string, unknown>,
  fields: readonly string[],
): Record<string, unknown> {
  const copy: Record<string, unknown> = { ...value };
  for (const field of fields) {
    delete copy[field];
  }
  return copy;
}

function contentHash(value: unknown): string {
  return createHash('sha256').update(canonicalJson(value)).digest('hex');
}

function pageTargetHash(page: KnowledgeMapPage, nodes: readonly KnowledgeNavNode[]): string {
  return contentHash({
    page: omitFields(page, []),
    nodes: nodes
      .map((node) => omitFields(node, NAV_NODE_VOLATILE_FIELDS))
      .sort((left, right) => String(left.node_id).localeCompare(String(right.node_id))),
  });
}

function recipeTargetHash(recipe: KnowledgeRecipeDoc): string {
  return contentHash(omitFields(recipe, RECIPE_VOLATILE_FIELDS));
}

function lessonTargetHash(lesson: KnowledgeLessonDoc): string {
  const validity = omitFields(
    lesson.validity as unknown as Record<string, unknown>,
    ['verified_at'],
  );
  return contentHash({
    ...omitFields(lesson, LESSON_VOLATILE_FIELDS),
    // active/stale 属核验生命周期状态；retracted 是可人工撤回的语义状态，需参与冲突判定。
    status: lesson.status === 'retracted' ? 'retracted' : 'active',
    validity,
  });
}

/**
 * 优先与上次写入的目标内容哈希比对；旧状态文件没有基线哈希时回退到时间戳代理。
 */
function targetChangedSinceImport(
  currentHash: string,
  updatedAt: string | undefined,
  previous: KnowledgeImportSourceRecord | undefined,
): boolean {
  const baselineHash = previous?.target_sha256;
  if (typeof baselineHash === 'string' && baselineHash.length > 0) {
    return currentHash !== baselineHash;
  }
  return conflictWithManualEdit(updatedAt, appliedBaseline(previous));
}

function recipeIdFromTarget(target: string): string | null {
  const match = /\/recipes\/([^/]+)\.ya?ml$/.exec(target);
  return match ? (match[1] ?? null) : null;
}

function resolveAppliedAt(record: PlannedRecord, store: KnowledgeStore): string | undefined {
  if (record.target.endsWith('/map.json')) {
    return store.readMap()?.updated_at;
  }
  if (record.target.endsWith('/lessons.jsonl')) {
    return store
      .readLessons()
      .find((lesson) => lesson.legacy_source === record.path)?.updated_at;
  }
  const recipeId = recipeIdFromTarget(record.target);
  if (recipeId !== null) {
    return store.readRecipe(recipeId)?.updated_at;
  }
  return undefined;
}

/** 将 v0.6.0 旧知识库幂等导入 knowledge/v1；不修改或删除旧文件。 */
export function importLegacyKnowledge(options: ImportLegacyOptions): ImportLegacyResult {
  const projectDir = path.resolve(options.projectDir);
  const nowDate = options.now ?? new Date();
  const now = nowIso(nowDate);
  const dryRun = options.dryRun === true;
  const force = options.force === true;
  const store = options.store ?? new KnowledgeStore(projectDir, { now: () => nowDate });

  return store.transaction(() => {
    const previousState = store.readImportState();
    const previousByPath = new Map<string, KnowledgeImportSourceRecord>();
    for (const record of previousState?.sources ?? []) {
      previousByPath.set(record.path, record);
    }

    let mapDoc = store.readMap();
    const recipeDocs = new Map(
      store.readRecipes().map((recipe) => [recipe.recipe_id, recipe] as const),
    );
    let lessons = store.readLessons();
    let mapTouched = false;
    let recipesTouched = false;
    let lessonsTouched = false;
    const mapConflictReasons: string[] = [];
    const planned: PlannedRecord[] = [];

    const targetExists = (
      type: string,
      relative: string,
      rawText: string,
      previous: KnowledgeImportSourceRecord,
    ): boolean => {
      try {
        if (type === 'page') {
          const parsed = JSON.parse(rawText) as unknown;
          const entry = isRecord(parsed) ? parsed : {};
          const oldId = asString(entry.id) ?? path.basename(relative, '.json');
          const pageId = `pg-legacy-${shortHash8(`page:${oldId}`)}`;
          return store.readMap()?.pages.some((page) => page.page_id === pageId) === true;
        }
        if (type === 'action' || type === 'navigation-recipe') {
          const recipeId = recipeIdFromTarget(previous.target);
          return recipeId !== null && store.readRecipe(recipeId) !== null;
        }
        const parsed = JSON.parse(rawText) as unknown;
        const entry = isRecord(parsed) ? parsed : {};
        const oldId = asString(entry.id) ?? path.basename(relative, '.json');
        const lessonId = `lsn-legacy-${shortHash8(`${type}:${oldId}`)}`;
        return store.readLessons().some((lesson) => lesson.lesson_id === lessonId);
      } catch {
        return false;
      }
    };

    const processSource = (input: {
      type: string;
      relative: string;
      absolute: string;
      build: (rawText: string, fileStem: string, sha256: string) => PlannedRecord;
    }): void => {
      let rawBuffer: Buffer;
      try {
        rawBuffer = fs.readFileSync(input.absolute);
      } catch (error) {
        planned.push({
          path: input.relative,
          sha256: createHash('sha256').update(input.relative).digest('hex'),
          target: 'knowledge/v1',
          result: 'error',
          error: errorMessage(error),
        });
        return;
      }
      const sha256 = createHash('sha256').update(rawBuffer).digest('hex');
      const previous = previousByPath.get(input.relative);
      const reusableResult =
        previous !== undefined &&
        (previous.result === 'imported' ||
          previous.result === 'updated' ||
          previous.result === 'skipped');
      if (reusableResult && previous.sha256 === sha256) {
        const present = targetExists(
          input.type,
          input.relative,
          rawBuffer.toString('utf8'),
          previous,
        );
        if (present) {
          planned.push({
            path: input.relative,
            sha256,
            target: previous.target,
            result: 'skipped',
            error: null,
          });
          return;
        }
      }
      try {
        const record = input.build(
          rawBuffer.toString('utf8'),
          path.basename(input.absolute, '.json'),
          sha256,
        );
        planned.push(record);
      } catch (error) {
        planned.push({
          path: input.relative,
          sha256,
          target: 'knowledge/v1',
          result: 'error',
          error: errorMessage(error),
        });
      }
    };

    for (const file of listLegacyKnowledgeFiles(projectDir)) {
      processSource({
        type: file.type,
        relative: file.relative,
        absolute: file.absolute,
        build: (rawText, fileStem, sha256) => {
          const entry = parseLegacyEntry(rawText, fileStem);
          const oldId = asString(entry.id) ?? fileStem;
          const previous = previousByPath.get(file.relative);
          if (file.type === 'page') {
            const { page, node } = buildMapPage(entry, oldId, fileStem);
            const versionRef = asString(entry.version_ref);
            const target = 'knowledge/v1/map.json';
            const existingPage = mapDoc?.pages.find((item) => item.page_id === page.page_id);
            const existingNodes =
              mapDoc?.nav_graph.nodes.filter((item) => item.page_id === page.page_id) ?? [];
            if (existingPage && existingPage.legacy_ref !== page.legacy_ref) {
              if (!mapConflictReasons.includes(`legacy_conflict:${page.page_id}`)) {
                mapConflictReasons.push(`legacy_conflict:${page.page_id}`);
              }
              mapTouched = true;
              return {
                path: file.relative,
                sha256,
                target,
                result: 'skipped_conflict',
                error: '页面已存在且来源不是旧知识导入',
              };
            }
            if (
              existingPage &&
              !force &&
              targetChangedSinceImport(
                pageTargetHash(existingPage, existingNodes),
                mapDoc?.updated_at,
                previous,
              )
            ) {
              return {
                path: file.relative,
                sha256,
                target,
                result: 'skipped_conflict',
                error: 'v1 地图在导入后被修改，默认不覆盖',
              };
            }
            const existingNode = node
              ? existingNodes.find((item) => item.node_id === node.node_id)
              : undefined;
            return {
              path: file.relative,
              sha256,
              target,
              result: existingPage ? 'updated' : 'imported',
              error: null,
              targetHash: pageTargetHash(page, node ? [existingNode ?? node] : existingNodes),
              apply: () => {
                if (!mapDoc) {
                  mapDoc = {
                    schema: 'aitest/knowledge-map@1',
                    map_id: `map-legacy-${shortHash8('legacy-knowledge')}`,
                    ...(versionRef ? { version_ref: versionRef } : {}),
                    verified_at: now,
                    updated_at: now,
                    source_task_id: 'legacy-import',
                    pages: [],
                    nav_graph: { nodes: [], edges: [] },
                    recipe_ids: [],
                    stale: {
                      is_stale: true,
                      reasons: ['legacy_import_unverified'],
                      marked_at: now,
                    },
                    sources: [{ kind: 'legacy', locator: 'knowledge/pages' }],
                  };
                }
                if (existingPage) {
                  mapDoc.pages = mapDoc.pages.map((item) =>
                    item.page_id === page.page_id ? page : item,
                  );
                } else {
                  mapDoc.pages.push(page);
                }
                if (node && !mapDoc.nav_graph.nodes.some((item) => item.node_id === node.node_id)) {
                  mapDoc.nav_graph.nodes.push(node);
                }
                mapTouched = true;
              },
            };
          }
          if (file.type === 'action') {
            const recipe = buildRecipeFromEntry(entry, oldId, file.relative, now);
            const target = `knowledge/v1/recipes/${recipe.recipe_id}.yaml`;
            const existing = recipeDocs.get(recipe.recipe_id);
            if (existing && existing.legacy_ref !== recipe.legacy_ref) {
              return {
                path: file.relative,
                sha256,
                target,
                result: 'skipped_conflict',
                error: '同名配方已存在且来源不是旧知识导入',
              };
            }
            if (
              existing &&
              !force &&
              targetChangedSinceImport(
                recipeTargetHash(existing),
                existing.updated_at,
                previous,
              )
            ) {
              return {
                path: file.relative,
                sha256,
                target,
                result: 'skipped_conflict',
                error: '配方在导入后被修改，默认不覆盖',
              };
            }
            return {
              path: file.relative,
              sha256,
              target,
              result: existing ? 'updated' : 'imported',
              error: null,
              targetHash: recipeTargetHash(recipe),
              resolveTargetHash: (currentStore) => {
                const current = currentStore.readRecipe(recipe.recipe_id);
                return current ? recipeTargetHash(current) : undefined;
              },
              apply: () => {
                recipeDocs.set(
                  recipe.recipe_id,
                  existing
                    ? {
                        ...recipe,
                        version: existing.version + 1,
                        created_at: existing.created_at,
                      }
                    : recipe,
                );
                recipesTouched = true;
              },
            };
          }
          const lesson = buildLessonFromEntry(entry, oldId, file.type, file.relative, now);
          const target = 'knowledge/v1/lessons.jsonl';
          const existing = lessons.find((item) => item.lesson_id === lesson.lesson_id);
          if (existing && existing.legacy_ref !== lesson.legacy_ref) {
            return {
              path: file.relative,
              sha256,
              target,
              result: 'skipped_conflict',
              error: '同名经验已存在且来源不是旧知识导入',
            };
          }
          if (
            existing &&
            !force &&
            targetChangedSinceImport(
              lessonTargetHash(existing),
              existing.updated_at,
              previous,
            )
          ) {
            return {
              path: file.relative,
              sha256,
              target,
              result: 'skipped_conflict',
              error: '经验在导入后被修改，默认不覆盖',
            };
          }
          return {
            path: file.relative,
            sha256,
            target,
            result: existing ? 'updated' : 'imported',
            error: null,
            targetHash: lessonTargetHash(lesson),
            resolveTargetHash: (currentStore) => {
              const current = currentStore
                .readLessons()
                .find((item) => item.lesson_id === lesson.lesson_id);
              return current ? lessonTargetHash(current) : undefined;
            },
            apply: () => {
              if (existing) {
                lessons = lessons.map((item) =>
                  item.lesson_id === lesson.lesson_id ? lesson : item,
                );
              } else {
                lessons = [...lessons, lesson];
              }
              lessonsTouched = true;
            },
          };
        },
      });
    }

    const navigationFile = path.join(projectDir, 'recipes', 'navigation.yaml');
    if (exists(navigationFile)) {
      processSource({
        type: 'navigation-recipe',
        relative: 'recipes/navigation.yaml',
        absolute: navigationFile,
        build: (rawText, _fileStem, sha256) => {
          const recipe = buildNavigationRecipe('recipes/navigation.yaml', rawText, now);
          const target = `knowledge/v1/recipes/${recipe.recipe_id}.yaml`;
          const existing = recipeDocs.get(recipe.recipe_id);
          const previous = previousByPath.get('recipes/navigation.yaml');
          if (existing && existing.legacy_ref !== recipe.legacy_ref) {
            return {
              path: 'recipes/navigation.yaml',
              sha256,
              target,
              result: 'skipped_conflict',
              error: '同名配方已存在且来源不是旧导航配方',
            };
          }
          if (
            existing &&
            !force &&
            targetChangedSinceImport(
              recipeTargetHash(existing),
              existing.updated_at,
              previous,
            )
          ) {
            return {
              path: 'recipes/navigation.yaml',
              sha256,
              target,
              result: 'skipped_conflict',
              error: '配方在导入后被修改，默认不覆盖',
            };
          }
          return {
            path: 'recipes/navigation.yaml',
            sha256,
            target,
            result: existing ? 'updated' : 'imported',
            error: null,
            targetHash: recipeTargetHash(recipe),
            resolveTargetHash: (currentStore) => {
              const current = currentStore.readRecipe(recipe.recipe_id);
              return current ? recipeTargetHash(current) : undefined;
            },
            apply: () => {
              recipeDocs.set(
                recipe.recipe_id,
                existing
                  ? { ...recipe, version: existing.version + 1, created_at: existing.created_at }
                  : recipe,
              );
              recipesTouched = true;
            },
          };
        },
      });
    }

    if (!dryRun) {
      for (const record of planned) {
        record.apply?.();
      }
      if (mapTouched && mapDoc) {
        const reasonSet = new Set<string>([
          ...(mapDoc.stale.reasons ?? []),
          'legacy_import_unverified',
          ...mapConflictReasons,
        ]);
        const nextMap = {
          ...mapDoc,
          updated_at: now,
          stale: {
            is_stale: true,
            reasons: [...reasonSet],
            marked_at: now,
          },
        };
        delete nextMap.verify_blocked;
        store.saveMap(nextMap);
      }
      if (recipesTouched) {
        for (const recipe of recipeDocs.values()) {
          const existing = store.readRecipe(recipe.recipe_id);
          if (!existing || canonicalRecipeKey(existing) !== canonicalRecipeKey(recipe)) {
            store.saveRecipe(recipe);
          }
        }
      }
      if (lessonsTouched) {
        store.replaceLessons(lessons);
      }
    }

    const sources: KnowledgeImportSourceRecord[] = planned.map((record) => {
      const previous = previousByPath.get(record.path);
      const appliedResult = record.result === 'imported' || record.result === 'updated';
      let appliedAt: string | null;
      let importedAt: string;
      let targetSha256: string | null;
      if (appliedResult) {
        const actual = dryRun ? undefined : resolveAppliedAt(record, store);
        appliedAt = actual ?? now;
        importedAt = appliedAt;
        const resolvedHash = dryRun ? undefined : record.resolveTargetHash?.(store);
        targetSha256 = resolvedHash ?? record.targetHash ?? null;
      } else {
        const baseline = appliedBaseline(previous);
        appliedAt = baseline ?? null;
        importedAt = previous?.imported_at ?? baseline ?? now;
        targetSha256 = previous?.target_sha256 ?? null;
      }
      return {
        path: record.path,
        sha256: record.sha256,
        imported_at: importedAt,
        target: record.target,
        result: record.result,
        error: record.error,
        applied_at: appliedAt,
        target_sha256: targetSha256,
      };
    });

    if (!dryRun) {
      const nextStateSources = new Map<string, KnowledgeImportSourceRecord>();
      for (const record of previousState?.sources ?? []) {
        nextStateSources.set(record.path, record);
      }
      for (const record of sources) {
        nextStateSources.set(record.path, record);
      }
      const state: KnowledgeImportStateDoc = {
        schema: 'aitest/knowledge-import@1',
        updated_at: now,
        sources: [...nextStateSources.values()].sort((left, right) =>
          left.path.localeCompare(right.path),
        ),
      };
      store.saveImportState(state);
    }

    return {
      dry_run: dryRun,
      imported: sources.filter((item) => item.result === 'imported').length,
      updated: sources.filter((item) => item.result === 'updated').length,
      skipped: sources.filter((item) => item.result === 'skipped').length,
      skipped_conflict: sources.filter((item) => item.result === 'skipped_conflict').length,
      errors: sources
        .filter((item) => item.result === 'error')
        .map((item) => ({ path: item.path, message: item.error ?? '未知错误' })),
      sources,
      state_file: store.importStateFile(),
    };
  });
}
function canonicalRecipeKey(recipe: KnowledgeRecipeDoc): string {
  const copy: Record<string, unknown> = { ...recipe };
  delete copy.updated_at;
  delete copy.verified_at;
  delete copy.version;
  return canonicalJson(copy);
}
