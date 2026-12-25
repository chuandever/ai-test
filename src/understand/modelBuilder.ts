import { nowIso, slugify } from '../core/fsx.js';
import { canonicalJson, shortHash8 } from '../contracts/loader.js';
import type {
  Gap,
  InputBundle,
  Material,
  QuestionV1,
  SourceRef,
  SystemModel,
} from '../contracts/types.js';
import type { CapturedRequest } from '../types.js';
import { assignGapIds, dedupeGaps, makeGap } from '../intake/gaps.js';
import type { GapLike } from '../intake/types.js';
import {
  assignPageIdentityCards,
  buildPageIdentityCard,
  fieldSignatureHash,
  inferRouteKind,
  menuPathSignature,
  normalizeUrlPattern,
  type KeySelector,
  type PageIdentityInput,
  type RouteKind,
} from './identityCard.js';
import {
  runtimePageLocator,
  runtimePageSourceId,
  type RuntimeEvidenceResult,
  type RuntimeFormField,
  type RuntimePageObservation,
} from './runtimeEvidence.js';
import type { SourceEvidenceResult } from './sourceEvidence.js';
import {
  semanticReasonCodeOf,
  validateSystemModel,
  type ModelValidationError,
} from './modelValidator.js';

type JsonRecord = Record<string, unknown>;

interface ConflictDraft {
  topic: string;
  claims: Array<{ source_ref: string; statement: string }>;
  resolution: 'unresolved' | 'chosen' | 'deferred';
  chosen_claim_ref?: string;
  note?: string;
}

type ConflictRecord = ConflictDraft & { conflict_id: string };

export interface ModelBuildInput {
  bundle: InputBundle;
  brainOutput: Record<string, unknown>;
  runtime: RuntimeEvidenceResult;
  sourceEvidence: SourceEvidenceResult;
  now?: Date;
  language?: string;
  recipeIds?: ReadonlySet<string>;
  extraGaps?: readonly GapLike[];
}

export interface ModelBuildResult {
  model: SystemModel;
  gaps: Gap[];
  questions: QuestionV1[];
  navigationRecipes: Array<Record<string, unknown>>;
  errors: ModelValidationError[];
  warnings: string[];
  reasonCode: string;
}

const VALID_CONFIDENCE = new Set(['high', 'medium', 'low']);
const VALID_STATUS = new Set(['observed', 'inferred', 'conflicting', 'unknown']);
const VALID_ROUTE_KINDS = new Set(['static', 'list', 'detail', 'form', 'dashboard', 'other']);
const VALID_CONTROL = new Set(['input', 'textarea', 'select', 'checkbox', 'radio', 'file', 'button', 'other']);
const VALID_DATA_TYPE = new Set(['string', 'number', 'date', 'enum', 'boolean', 'array', 'unknown']);
const VALID_FIELD_ROLE = new Set(['field', 'filter', 'search', 'submit', 'other']);
const VALID_METHOD = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']);
const VALID_PURPOSE = new Set(['query', 'auth', 'create', 'update', 'delete', 'other']);
const VALID_GAP_SEVERITY = new Set(['blocking', 'degrading', 'info']);
const VALID_GAP_AREA = new Set(['requirement', 'access', 'environment', 'data', 'code', 'design', 'delivery']);
const VALID_PERMISSION_ACTION = new Set(['read', 'create', 'update', 'delete', 'other']);
const VALID_PERMISSION_ENFORCED = new Set(['ui', 'api', 'both', 'unknown']);
const VALID_RULE_TYPE = new Set(['validation', 'behavior', 'data_invariant', 'permission', 'state', 'display', 'other']);
const VALID_RULE_OBSERVABLE = new Set(['dom', 'api', 'data', 'screenshot', 'file']);
const VALID_STATE_SCOPE = new Set(['page', 'entity', 'flow']);
const VALID_NAV_ACTION = new Set(['click', 'hover', 'goto', 'recipe']);
const VALID_REACHABLE = new Set(['url', 'menu_click', 'recipe']);
const STATIC_ASSET_PATTERN = /\.(?:js|mjs|cjs|css|png|jpe?g|gif|svg|ico|woff2?|ttf|eot|map|webp|avif)$/i;
const SENSITIVE_FIELD_PATTERN = /(?:password|passwd|pwd|密码|口令|secret|token|credential|令牌|验证码|otp)/i;

const MATERIAL_PREFIX: Record<Material['kind'], string> = {
  requirement: 'req',
  doc: 'doc',
  ui_design: 'ui',
  pdf: 'doc',
  image: 'ui',
  code_ref: 'code',
  env_note: 'env',
  legacy_case: 'legacy_case',
  legacy_defect: 'doc',
  history_note: 'doc',
};

const MATERIAL_SOURCE_KIND: Record<Material['kind'], SourceRef['kind']> = {
  requirement: 'requirement',
  doc: 'doc',
  ui_design: 'ui_design',
  pdf: 'doc',
  image: 'ui_design',
  code_ref: 'code',
  env_note: 'runtime',
  legacy_case: 'doc',
  legacy_defect: 'doc',
  history_note: 'doc',
};

export function materialSourceLocator(material: Material): string {
  const locator = material.source.locator;
  if (/^(?:req|requirement|doc|ui|ui_design|page|code|runtime|env|legacy_case|legacy_defect|history_note|file):/.test(locator)) {
    return locator;
  }
  return `${MATERIAL_PREFIX[material.kind]}:${locator}`;
}

export function materialSourceKind(kind: Material['kind']): SourceRef['kind'] {
  return MATERIAL_SOURCE_KIND[kind];
}

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asRecords(value: unknown): JsonRecord[] {
  return Array.isArray(value) ? value.filter((item): item is JsonRecord => isRecord(item)) : [];
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0).map((item) => item.trim());
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function uniqueStrings(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    if (value.length === 0 || seen.has(value)) {
      continue;
    }
    seen.add(value);
    result.push(value);
  }
  return result;
}

function firstEnvBaseUrl(bundle: InputBundle): string | undefined {
  const target = bundle.target as { environments?: Array<{ base_url?: string }> };
  return target.environments?.[0]?.base_url;
}

function downgradeConfidence(value: unknown): 'high' | 'medium' | 'low' {
  if (value === 'high') {
    return 'medium';
  }
  if (value === 'medium') {
    return 'low';
  }
  return 'low';
}

function validConfidence(value: unknown): 'high' | 'medium' | 'low' {
  return typeof value === 'string' && VALID_CONFIDENCE.has(value) ? (value as 'high' | 'medium' | 'low') : 'low';
}

function isSensitiveField(label: string, name: string | undefined): boolean {
  return SENSITIVE_FIELD_PATTERN.test(`${label} ${name ?? ''}`);
}

function fieldSlug(label: string, name: string | undefined): string {
  const source = name !== undefined && name.length > 0 ? name : label;
  return slugify(source, 'field').slice(0, 20);
}

function makeRuntimeFieldId(pageId: string, field: RuntimeFormField): string {
  const name = field.name ?? field.html_name ?? field.label ?? field.selector;
  return `fld-${fieldSlug(field.label ?? name, field.name)}-${shortHash8(`${pageId}|${field.selector}|${name}`)}`;
}

function normalizeCapabilities(raw: unknown): { can_read: boolean; can_write: boolean; write_ops: string[] } {
  const record = isRecord(raw) ? raw : {};
  return {
    can_read: typeof record.can_read === 'boolean' ? record.can_read : true,
    can_write: typeof record.can_write === 'boolean' ? record.can_write : false,
    write_ops: asStringArray(record.write_ops),
  };
}

function normalizeGap(raw: unknown): GapLike | undefined {
  if (!isRecord(raw)) {
    return undefined;
  }
  const code = nonEmptyString(raw.code);
  const message = nonEmptyString(raw.message);
  if (code === undefined || message === undefined) {
    return undefined;
  }
  const severity = typeof raw.severity === 'string' && VALID_GAP_SEVERITY.has(raw.severity) ? raw.severity : 'degrading';
  const area = typeof raw.area === 'string' && VALID_GAP_AREA.has(raw.area) ? raw.area : 'requirement';
  return {
    ...(typeof raw.gap_id === 'string' && raw.gap_id.length > 0 ? { gap_id: raw.gap_id } : {}),
    code,
    severity: severity as Gap['severity'],
    area: area as Gap['area'],
    message,
    impact: nonEmptyString(raw.impact) ?? message,
    ...(typeof raw.needed_from === 'string' ? { needed_from: raw.needed_from } : {}),
    ...(typeof raw.question_id === 'string' ? { question_id: raw.question_id } : {}),
  };
}

export function normalizeQuestions(raw: unknown): QuestionV1[] {
  const questions: QuestionV1[] = [];
  asRecords(raw).forEach((item, index) => {
    const topic = nonEmptyString(item.topic) ?? `question-${index + 1}`;
    const question = nonEmptyString(item.question) ?? topic;
    const askAt = item.ask_at === 'onboarding' || item.ask_at === 'task' || item.ask_at === 'resume' ? item.ask_at : 'task';
    questions.push({
      question_id: nonEmptyString(item.question_id) ?? `q-${shortHash8(`${topic}|${question}`)}`,
      topic,
      question,
      ...(typeof item.why === 'string' ? { why: item.why } : {}),
      options: asStringArray(item.options),
      ...(typeof item.default === 'string' ? { default: item.default } : {}),
      ...(typeof item.impact === 'string' ? { impact: item.impact } : {}),
      blocking: item.blocking === true,
      ask_at: askAt,
      ...(typeof item.answer === 'string' ? { answer: item.answer } : {}),
      ...(typeof item.answered_at === 'string' ? { answered_at: item.answered_at } : {}),
      ...(typeof item.confirmed_by === 'string' ? { confirmed_by: item.confirmed_by } : {}),
    });
  });
  return questions;
}

export function normalizeRecipes(raw: unknown): Array<Record<string, unknown>> {
  const recipes: Array<Record<string, unknown>> = [];
  const seen = new Set<string>();
  for (const item of asRecords(raw)) {
    const generatedId = `rcp-${shortHash8(canonicalJson(item))}`;
    const recipeId = nonEmptyString(item.recipe_id) ?? generatedId;
    if (seen.has(recipeId)) {
      continue;
    }
    seen.add(recipeId);
    recipes.push({ ...item, recipe_id: recipeId });
  }
  return recipes;
}

interface SourceRegistry {
  sources: SourceRef[];
  ids: Map<string, string>;
  add(candidate: SourceRef): string;
  has(id: string): boolean;
}

function createSourceRegistry(): SourceRegistry {
  const sources: SourceRef[] = [];
  const ids = new Map<string, string>();
  const locators = new Map<string, string>();
  return {
    sources,
    ids,
    has: (id) => ids.has(id),
    add(candidate) {
      const locator = candidate.locator;
      const existing = locators.get(locator);
      if (existing !== undefined) {
        return existing;
      }
      let refId = candidate.ref_id;
      if (ids.has(refId)) {
        let counter = 1;
        do {
          refId = `src-${candidate.kind}-${shortHash8(`${locator}|${counter}`)}`;
          counter += 1;
        } while (ids.has(refId));
      }
      const stored: SourceRef = { ...candidate, ref_id: refId };
      sources.push(stored);
      ids.set(refId, refId);
      locators.set(locator, refId);
      return refId;
    },
  };
}

interface MergedRuntimePage {
  pageId: string;
  urlPattern: string;
  urls: string[];
  title: string;
  menuPath: string[];
  breadcrumbs: string[];
  headings: string[];
  fields: RuntimeFormField[];
  tables: Array<{ headers: string[]; rowCount: number }>;
  links: Array<{ text: string; href: string }>;
  requests: CapturedRequest[];
  cards: ReturnType<typeof buildPageIdentityCard>[];
  record: JsonRecord;
}

function mergeRuntimePages(
  pages: readonly RuntimePageObservation[],
  baseUrl: string | undefined,
): Map<string, MergedRuntimePage> {
  const merged = new Map<string, MergedRuntimePage>();
  for (const page of pages) {
    const card = buildPageIdentityCard({
      url: page.url,
      baseUrl,
      title: page.title,
      headings: page.headings,
      menuPath: page.menu_path,
      breadcrumbs: page.breadcrumbs,
      fields: page.form_fields,
      tables: page.tables,
      state: page.state,
    });
    const existing = merged.get(card.page_id);
    if (existing === undefined) {
      merged.set(card.page_id, {
        pageId: card.page_id,
        urlPattern: card.url_pattern,
        urls: [page.url],
        title: card.title,
        menuPath: asStringArray(page.menu_path),
        breadcrumbs: asStringArray(page.breadcrumbs),
        headings: asStringArray(page.headings),
        fields: [...(page.form_fields ?? [])],
        tables: [...(page.tables ?? [])],
        links: [...(page.links ?? [])],
        requests: [...(page.requests ?? [])],
        cards: [card],
        record: { page_id: card.page_id },
      });
      continue;
    }
    existing.urls.push(page.url);
    if (existing.title.length === 0 && card.title.length > 0) {
      existing.title = card.title;
    }
    for (const field of page.form_fields ?? []) {
      if (!existing.fields.some((item) => item.selector === field.selector && (item.name ?? '') === (field.name ?? ''))) {
        existing.fields.push(field);
      }
    }
    for (const table of page.tables ?? []) {
      existing.tables.push(table);
    }
    for (const link of page.links ?? []) {
      existing.links.push(link);
    }
    for (const request of page.requests ?? []) {
      existing.requests.push(request);
    }
    existing.cards.push(card);
  }
  return merged;
}

function purposeForMethod(method: string, path: string): string {
  if (method === 'GET' || method === 'HEAD') {
    return 'query';
  }
  if (method === 'PUT' || method === 'PATCH') {
    return 'update';
  }
  if (method === 'DELETE') {
    return 'delete';
  }
  if (method === 'POST') {
    return /(?:login|signin|auth|token|session)/i.test(path) ? 'auth' : 'create';
  }
  return 'other';
}

function staticPathOf(rawUrl: string): string | undefined {
  try {
    const url = new URL(rawUrl);
    return url.pathname;
  } catch {
    return rawUrl.startsWith('/') ? rawUrl.split(/[?#]/)[0] : undefined;
  }
}

function nodeIdFor(pageId: string, label: string, menuPath: string[]): string {
  return `nav-${slugify(label, 'nav').slice(0, 20)}-${shortHash8(`${pageId}|${label}|${menuPathSignature(menuPath)}`)}`;
}

function buildPageIdentity(
  pageId: string,
  input: PageIdentityInput,
  cardOverrides: { disambiguator?: string; keySelectors?: KeySelector[]; state?: 'view' | 'edit' | 'unknown' },
): ReturnType<typeof buildPageIdentityCard> {
  const card = buildPageIdentityCard({
    ...input,
    keySelectors: cardOverrides.keySelectors ?? input.keySelectors,
    state: cardOverrides.state ?? input.state,
    ...(cardOverrides.disambiguator !== undefined ? { disambiguator: cardOverrides.disambiguator } : {}),
  });
  return { ...card, page_id: pageId };
}

export function buildSystemModel(input: ModelBuildInput): ModelBuildResult {
  const now = input.now ?? new Date();
  const bundle = input.bundle;
  const baseUrl = firstEnvBaseUrl(bundle);
  const warnings: string[] = [];
  const rawModel = isRecord(input.brainOutput.system_model) ? structuredClone(input.brainOutput.system_model) : {};
  const recipes = normalizeRecipes(input.brainOutput.navigation_recipes);
  const recipeIdSet = new Set<string>([...(input.recipeIds ?? [])]);
  for (const recipe of recipes) {
    if (typeof recipe.recipe_id === 'string') {
      recipeIdSet.add(recipe.recipe_id);
    }
  }

  const registry = createSourceRegistry();
  for (const raw of asRecords(rawModel.sources)) {
    if (typeof raw.ref_id === 'string' && typeof raw.kind === 'string' && typeof raw.locator === 'string') {
      registry.add(raw as unknown as SourceRef);
    }
  }
  const runtimeRefByUrl = new Map<string, string>();
  const observation = input.runtime.observation;
  for (const page of observation.pages) {
    runtimeRefByUrl.set(
      page.url,
      registry.add({
        ref_id: runtimePageSourceId(page.url),
        kind: 'runtime',
        locator: runtimePageLocator(page.url),
        captured_at: now.toISOString(),
        trust: 'verified',
      }),
    );
  }
  const materialRefs = new Map<string, string>();
  for (const material of bundle.materials) {
    const refId = registry.add({
      ref_id: `src-${material.material_id}`,
      kind: materialSourceKind(material.kind),
      locator: materialSourceLocator(material),
      captured_at: material.captured_at,
      trust: material.trust === 'user_provided' ? 'verified' : 'untrusted',
      ...(material.source.sha256 !== undefined ? { sha256: material.source.sha256 } : {}),
    });
    materialRefs.set(material.material_id, refId);
  }
  for (const source of input.sourceEvidence.sources) {
    registry.add(source);
  }

  const runtimePages = mergeRuntimePages(observation.pages, observation.base_url ?? baseUrl);
  const runtimeRefsByPage = new Map<string, string[]>();
  for (const [pageId, merged] of runtimePages) {
    runtimeRefsByPage.set(
      pageId,
      uniqueStrings(merged.urls.map((url) => runtimeRefByUrl.get(url) ?? '').filter((id) => id.length > 0)),
    );
  }

  const rawFields = asRecords(rawModel.fields);
  const rawInterfaces = asRecords(rawModel.interfaces);
  const rawRules = asRecords(rawModel.rules);
  const rawPages = asRecords(rawModel.pages);
  const rawStates = asRecords(rawModel.states);

  const fieldsByOldPage = new Map<string, JsonRecord[]>();
  for (const field of rawFields) {
    if (typeof field.page_id === 'string') {
      const list = fieldsByOldPage.get(field.page_id) ?? [];
      list.push(field);
      fieldsByOldPage.set(field.page_id, list);
    }
  }

  const pageMap = new Map<string, string>();
  const brainPagesByCanonical = new Map<string, JsonRecord[]>();
  const brainInfoByCanonical = new Map<string, { raw: JsonRecord; card: ReturnType<typeof buildPageIdentityCard> }>();
  rawPages.forEach((raw, index) => {
    const oldId = nonEmptyString(raw.page_id) ?? `pg-raw-${index + 1}`;
    const cardInput = isRecord(raw.identity_card) ? raw.identity_card : {};
    const urlExample = asStringArray(raw.url_examples)[0];
    const urlPattern = normalizeUrlPattern(
      nonEmptyString(raw.url_pattern) ?? urlExample ?? '/',
      baseUrl,
    );
    const fieldsForPage = fieldsByOldPage.get(oldId) ?? [];
    const keySelectors = asRecords(cardInput.key_selectors)
      .filter((item) => typeof item.selector === 'string')
      .map((item) => ({
        selector: String(item.selector),
        role: nonEmptyString(item.role) ?? 'element',
        ...(typeof item.note === 'string' ? { note: item.note } : {}),
      }));
    const card = buildPageIdentityCard({
      url: urlExample,
      urlPattern,
      baseUrl,
      title: nonEmptyString(raw.title),
      headings: asStringArray(raw.headings),
      menuPath: asStringArray(raw.menu_path),
      breadcrumbs: asStringArray(raw.breadcrumbs),
      keySelectors,
      fields: fieldsForPage.map((field) => ({
        label: typeof field.label === 'string' ? field.label : undefined,
        name: typeof field.name === 'string' ? field.name : undefined,
        html_name: typeof field.html_name === 'string' ? field.html_name : undefined,
        selector: typeof field.selector === 'string' ? field.selector : undefined,
        control: typeof field.control === 'string' ? field.control : undefined,
        required: typeof field.required === 'boolean' ? field.required : null,
      })),
      state: cardInput.state === 'view' || cardInput.state === 'edit' ? cardInput.state : 'unknown',
      disambiguator: nonEmptyString(cardInput.disambiguator),
    });
    const canonicalId = card.page_id;
    pageMap.set(oldId, canonicalId);
    const list = brainPagesByCanonical.get(canonicalId) ?? [];
    list.push(raw);
    brainPagesByCanonical.set(canonicalId, list);
    if (!brainInfoByCanonical.has(canonicalId)) {
      brainInfoByCanonical.set(canonicalId, { raw, card });
    }
  });
  const mapPage = (oldId: unknown): string | undefined => {
    if (typeof oldId !== 'string') {
      return undefined;
    }
    return pageMap.get(oldId) ?? oldId;
  };
  const canonicalPageIds = uniqueStrings([
    ...runtimePages.keys(),
    ...brainPagesByCanonical.keys(),
  ]);

  // fields
  const finalFields: JsonRecord[] = [];
  const fieldIndex = new Map<string, number>();
  const usedFieldIds = new Set<string>();
  const fieldIdMap = new Map<string, string>();
  const runtimeFieldsByPage = new Map<string, JsonRecord[]>();
  const runtimeFieldByKey = new Map<string, JsonRecord>();
  for (const [pageId, merged] of runtimePages) {
    const refs = runtimeRefsByPage.get(pageId) ?? [];
    const list: JsonRecord[] = [];
    for (const field of merged.fields) {
      const fieldId = makeRuntimeFieldId(pageId, field);
      if (usedFieldIds.has(fieldId)) {
        continue;
      }
      usedFieldIds.add(fieldId);
      const label = nonEmptyString(field.label) ?? nonEmptyString(field.name) ?? field.selector;
      const name = nonEmptyString(field.name) ?? nonEmptyString(field.html_name);
      const htmlName = nonEmptyString(field.html_name) ?? name;
      const record: JsonRecord = {
        field_id: fieldId,
        page_id: pageId,
        label,
        ...(name !== undefined ? { name } : {}),
        ...(htmlName !== undefined ? { html_name: htmlName } : {}),
        selector: field.selector,
        role: field.role !== undefined && VALID_FIELD_ROLE.has(field.role) ? field.role : 'field',
        control: field.control !== undefined && VALID_CONTROL.has(field.control) ? field.control : 'input',
        data_type:
          field.data_type !== undefined && VALID_DATA_TYPE.has(field.data_type) ? field.data_type : 'unknown',
        required: typeof field.required === 'boolean' ? field.required : null,
        constraints: [],
        sensitive: field.sensitive === true || isSensitiveField(label, name),
        source_refs: refs.length > 0 ? refs : [],
      };
      list.push(record);
      runtimeFieldsByPage.set(pageId, list);
      runtimeFieldByKey.set(`${pageId}|${fieldId}`, record);
      fieldIndex.set(fieldId, finalFields.length);
      finalFields.push(record);
    }
  }

  const pendingConflicts: ConflictRecord[] = [];
  const conflictIds = new Set<string>(
    asRecords(rawModel.conflicts)
      .map((item) => (typeof item.conflict_id === 'string' ? item.conflict_id : ''))
      .filter((id) => id.length > 0),
  );
  const addConflict = (conflict: ConflictDraft & { conflict_id?: string }): void => {
    const conflictId =
      conflict.conflict_id ??
      `conf-${shortHash8(`${conflict.topic}|${conflict.claims.map((claim) => claim.source_ref).join(',')}`)}`;
    if (conflictIds.has(conflictId)) {
      return;
    }
    if (conflict.claims.some((claim) => !registry.has(claim.source_ref))) {
      return;
    }
    conflictIds.add(conflictId);
    pendingConflicts.push({ ...conflict, conflict_id: conflictId });
  };

  rawFields.forEach((raw, index) => {
    const oldFieldId = nonEmptyString(raw.field_id) ?? `fld-raw-${index + 1}`;
    const canonical = mapPage(raw.page_id);
    if (canonical === undefined || !canonicalPageIds.includes(canonical)) {
      warnings.push(`字段 ${oldFieldId} 指向的页面不存在，已忽略`);
      return;
    }
    const runtimeCandidates = runtimeFieldsByPage.get(canonical) ?? [];
    const brainSelector = nonEmptyString(raw.selector);
    const brainName = nonEmptyString(raw.name) ?? nonEmptyString(raw.html_name);
    const brainLabel = nonEmptyString(raw.label);
    const matched = runtimeCandidates.find((candidate) => {
      if (brainSelector !== undefined && candidate.selector === brainSelector) {
        return true;
      }
      if (
        brainName !== undefined &&
        ((typeof candidate.name === 'string' && candidate.name === brainName) ||
          (typeof candidate.html_name === 'string' && candidate.html_name === brainName))
      ) {
        return true;
      }
      return brainLabel !== undefined && candidate.label === brainLabel && candidate.label !== undefined;
    });
    if (matched !== undefined) {
      const runtimeId = String(matched.field_id);
      const runtimeRefs = asStringArray(matched.source_refs);
      const brainRefs = asStringArray(raw.source_refs).filter((ref) => registry.has(ref));
      const runtimeSelector = String(matched.selector);
      if (brainSelector !== undefined && brainSelector !== runtimeSelector) {
        const runtimeRef = runtimeRefs[0];
        const brainRef = brainRefs[0];
        if (runtimeRef !== undefined && brainRef !== undefined) {
          addConflict({
            topic: `字段选择器不一致：${brainLabel ?? brainName ?? String(matched.label ?? runtimeId)}`,
            claims: [
              { source_ref: runtimeRef, statement: `运行时观察选择器为 ${runtimeSelector}` },
              { source_ref: brainRef, statement: `模型候选选择器为 ${brainSelector}` },
            ],
            resolution: 'unresolved',
            note: '以运行时观察为准，同时保留冲突供人工确认',
          });
        }
      }
      const mergedField: JsonRecord = {
        ...raw,
        field_id: runtimeId,
        page_id: canonical,
        label: nonEmptyString(matched.label) ?? nonEmptyString(raw.label) ?? runtimeId,
        ...(typeof matched.name === 'string' ? { name: matched.name } : {}),
        ...(typeof matched.html_name === 'string' ? { html_name: matched.html_name } : {}),
        selector: runtimeSelector,
        role: matched.role ?? raw.role ?? 'field',
        control: matched.control ?? raw.control ?? 'input',
        data_type:
          typeof matched.data_type === 'string' && matched.data_type !== 'unknown'
            ? matched.data_type
            : typeof raw.data_type === 'string' && VALID_DATA_TYPE.has(raw.data_type)
              ? raw.data_type
              : 'unknown',
        required:
          typeof matched.required === 'boolean'
            ? matched.required
            : typeof raw.required === 'boolean'
              ? raw.required
              : null,
        constraints: Array.isArray(raw.constraints) ? raw.constraints : [],
        sensitive: matched.sensitive === true || raw.sensitive === true,
        source_refs: uniqueStrings([...runtimeRefs, ...brainRefs]),
        observed: isRecord(raw.observed) ? raw.observed : {},
      };
      const idx = fieldIndex.get(runtimeId);
      if (idx !== undefined) {
        finalFields[idx] = mergedField;
      }
      fieldIdMap.set(oldFieldId, runtimeId);
      return;
    }
    let fieldId = oldFieldId;
    if (usedFieldIds.has(fieldId)) {
      fieldId = `fld-${oldFieldId}-${shortHash8(`${canonical}|${oldFieldId}`)}`;
    }
    usedFieldIds.add(fieldId);
    const brainRefs = asStringArray(raw.source_refs).filter((ref) => registry.has(ref));
    const rawLabel = nonEmptyString(raw.label) ?? oldFieldId;
    const rawName = nonEmptyString(raw.name) ?? nonEmptyString(raw.html_name);
    const kept: JsonRecord = {
      ...raw,
      field_id: fieldId,
      page_id: canonical,
      label: rawLabel,
      selector: brainSelector ?? '',
      role: typeof raw.role === 'string' && VALID_FIELD_ROLE.has(raw.role) ? raw.role : 'field',
      control: typeof raw.control === 'string' && VALID_CONTROL.has(raw.control) ? raw.control : 'other',
      data_type: typeof raw.data_type === 'string' && VALID_DATA_TYPE.has(raw.data_type) ? raw.data_type : 'unknown',
      required: typeof raw.required === 'boolean' ? raw.required : null,
      constraints: Array.isArray(raw.constraints) ? raw.constraints : [],
      sensitive: raw.sensitive === true || isSensitiveField(rawLabel, rawName),
      source_refs: brainRefs,
    };
    fieldIndex.set(fieldId, finalFields.length);
    finalFields.push(kept);
    fieldIdMap.set(oldFieldId, fieldId);
  });

  // interfaces
  const finalInterfaces: JsonRecord[] = [];
  const interfaceIndex = new Map<string, number>();
  const usedInterfaceIds = new Set<string>();
  const interfaceIdMap = new Map<string, string>();
  const interfaceByMethodPath = new Map<string, JsonRecord>();
  rawInterfaces.forEach((raw, index) => {
    const oldId = nonEmptyString(raw.interface_id) ?? `if-raw-${index + 1}`;
    let interfaceId = oldId;
    if (usedInterfaceIds.has(interfaceId)) {
      interfaceId = `if-${oldId}-${shortHash8(`${oldId}|${index}`)}`;
    }
    usedInterfaceIds.add(interfaceId);
    interfaceIdMap.set(oldId, interfaceId);
    const method = typeof raw.method === 'string' && VALID_METHOD.has(raw.method.toUpperCase()) ? raw.method.toUpperCase() : 'GET';
    const path = nonEmptyString(raw.path) ?? '/';
    const calledFrom = uniqueStrings(
      asStringArray(raw.called_from_page_ids)
        .map((id) => mapPage(id))
        .filter((id): id is string => id !== undefined && canonicalPageIds.includes(id)),
    );
    const record: JsonRecord = {
      ...raw,
      interface_id: interfaceId,
      method,
      path,
      purpose: typeof raw.purpose === 'string' && VALID_PURPOSE.has(raw.purpose) ? raw.purpose : 'other',
      called_from_page_ids: calledFrom,
      source_refs: asStringArray(raw.source_refs).filter((ref) => registry.has(ref)),
    };
    interfaceIndex.set(interfaceId, finalInterfaces.length);
    finalInterfaces.push(record);
    const key = `${method} ${normalizeUrlPattern(path, baseUrl)}`;
    if (!interfaceByMethodPath.has(key)) {
      interfaceByMethodPath.set(key, record);
    }
  });
  const runtimeInterfaceKeys = new Set<string>();
  for (const [pageId, merged] of runtimePages) {
    const refs = runtimeRefsByPage.get(pageId) ?? [];
    for (const request of merged.requests) {
      const method = request.method.toUpperCase();
      if (!VALID_METHOD.has(method)) {
        continue;
      }
      const rawPath = staticPathOf(request.url);
      if (rawPath === undefined || STATIC_ASSET_PATTERN.test(rawPath)) {
        continue;
      }
      const path = normalizeUrlPattern(rawPath, baseUrl);
      const key = `${method} ${path}`;
      const existing = interfaceByMethodPath.get(key);
      if (existing !== undefined) {
        existing.called_from_page_ids = uniqueStrings([...asStringArray(existing.called_from_page_ids), pageId]);
        existing.source_refs = uniqueStrings([...asStringArray(existing.source_refs), ...refs]);
        continue;
      }
      if (runtimeInterfaceKeys.has(key)) {
        continue;
      }
      runtimeInterfaceKeys.add(key);
      const segment = path.split('/').filter((part) => part.length > 0 && !part.startsWith(':')).pop() ?? 'root';
      const interfaceId = `if-${slugify(segment, 'api').slice(0, 20)}-${shortHash8(key)}`;
      const record: JsonRecord = {
        interface_id: interfaceId,
        method,
        path,
        purpose: purposeForMethod(method, path),
        called_from_page_ids: [pageId],
        source_refs: refs,
      };
      usedInterfaceIds.add(interfaceId);
      interfaceIndex.set(interfaceId, finalInterfaces.length);
      finalInterfaces.push(record);
      interfaceByMethodPath.set(key, record);
    }
  }

  // rules
  const finalRules: JsonRecord[] = [];
  const usedRuleIds = new Set<string>();
  rawRules.forEach((raw, index) => {
    const scopeRaw = isRecord(raw.scope) ? raw.scope : {};
    const scope: JsonRecord = { ...scopeRaw };
    if (scope.page_id !== undefined) {
      const mapped = mapPage(scope.page_id);
      if (mapped === undefined || !canonicalPageIds.includes(mapped)) {
        warnings.push(`规则 ${String(raw.rule_id ?? index)} 的页面引用不存在，已忽略`);
        return;
      }
      scope.page_id = mapped;
    }
    if (scope.field_id !== undefined) {
      const mapped = typeof scope.field_id === 'string' ? fieldIdMap.get(scope.field_id) : undefined;
      if (mapped === undefined) {
        delete scope.field_id;
        warnings.push(`规则 ${String(raw.rule_id ?? index)} 的字段引用不存在，已移除字段范围`);
      } else {
        scope.field_id = mapped;
      }
    }
    if (scope.interface_id !== undefined) {
      const mapped = typeof scope.interface_id === 'string' ? interfaceIdMap.get(scope.interface_id) : undefined;
      if (mapped === undefined) {
        delete scope.interface_id;
        warnings.push(`规则 ${String(raw.rule_id ?? index)} 的接口引用不存在，已移除接口范围`);
      } else {
        scope.interface_id = mapped;
      }
    }
    let ruleId = nonEmptyString(raw.rule_id) ?? `rule-${shortHash8(canonicalJson(raw))}`;
    if (usedRuleIds.has(ruleId)) {
      ruleId = `rule-${ruleId}-${shortHash8(`${ruleId}|${index}`)}`;
    }
    usedRuleIds.add(ruleId);
    finalRules.push({
      ...raw,
      rule_id: ruleId,
      statement: nonEmptyString(raw.statement) ?? ruleId,
      type: typeof raw.type === 'string' && VALID_RULE_TYPE.has(raw.type) ? raw.type : 'other',
      scope,
      testable: raw.testable === true,
      ...(typeof raw.expected_observable === 'string' && VALID_RULE_OBSERVABLE.has(raw.expected_observable)
        ? { expected_observable: raw.expected_observable }
        : {}),
      source_refs: asStringArray(raw.source_refs).filter((ref) => registry.has(ref)),
      confidence: validConfidence(raw.confidence),
      status: typeof raw.status === 'string' && VALID_STATUS.has(raw.status) ? raw.status : 'inferred',
    });
  });

  // roles / entries / permissions / states / risks pass through with page remapping
  const roles = asRecords(rawModel.roles).map((item) => ({ ...item }));
  const entries = asRecords(rawModel.entries).map((item) => ({ ...item }));
  const permissions = asRecords(rawModel.permissions).map((item) => ({
    ...item,
    action: typeof item.action === 'string' && VALID_PERMISSION_ACTION.has(item.action) ? item.action : 'other',
    enforced_at:
      typeof item.enforced_at === 'string' && VALID_PERMISSION_ENFORCED.has(item.enforced_at) ? item.enforced_at : 'unknown',
  }));
  const states: JsonRecord[] = asRecords(rawStates).map((raw) => ({
    ...raw,
    scope: typeof raw.scope === 'string' && VALID_STATE_SCOPE.has(raw.scope) ? raw.scope : 'page',
    page_ids: uniqueStrings(
      asStringArray(raw.page_ids)
        .map((id) => mapPage(id))
        .filter((id): id is string => id !== undefined && canonicalPageIds.includes(id)),
    ),
    transitions: Array.isArray(raw.transitions) ? raw.transitions : [],
    source_refs: asStringArray(raw.source_refs).filter((ref) => registry.has(ref)),
  }));
  const stateIds = new Set(states.map((state) => (typeof state.state_id === 'string' ? state.state_id : '')));
  const risks = asRecords(rawModel.risks).map((item) => ({
    ...item,
    source_refs: asStringArray(item.source_refs).filter((ref) => registry.has(ref)),
  }));

  // nav nodes
  const rawBrainNodes = isRecord(rawModel.nav_graph) ? asRecords(rawModel.nav_graph.nodes) : [];
  const rawBrainEdges = isRecord(rawModel.nav_graph) ? asRecords(rawModel.nav_graph.edges) : [];
  const rawNavRecipes = isRecord(rawModel.nav_graph) ? asStringArray(rawModel.nav_graph.recipe_ids) : [];
  const finalNodes: JsonRecord[] = [];
  const usedNodeIds = new Set<string>();
  const nodeIdMap = new Map<string, string>();
  const nodeByOldId = new Map<string, JsonRecord>();
  const brainNodeIdsMerged = new Set<string>();
  rawBrainNodes.forEach((raw, index) => {
    const oldId = nonEmptyString(raw.node_id) ?? `nav-raw-${index + 1}`;
    const canonical = mapPage(raw.page_id);
    if (canonical === undefined || !canonicalPageIds.includes(canonical)) {
      warnings.push(`导航节点 ${oldId} 的页面引用不存在，已忽略`);
      return;
    }
    let nodeId = oldId;
    if (usedNodeIds.has(nodeId)) {
      nodeId = `nav-${oldId}-${shortHash8(`${oldId}|${index}`)}`;
    }
    usedNodeIds.add(nodeId);
    nodeIdMap.set(oldId, nodeId);
    const reachable = isRecord(raw.reachable_by) ? raw.reachable_by : {};
    const record: JsonRecord = {
      ...raw,
      node_id: nodeId,
      page_id: canonical,
      label: nonEmptyString(raw.label) ?? canonical,
      menu_path: asStringArray(raw.menu_path),
      selectors: asStringArray(raw.selectors),
      reachable_by:
        typeof reachable.kind === 'string' && VALID_REACHABLE.has(reachable.kind) ? reachable : { kind: 'url' },
      verified: false,
      ...(typeof raw.parent_node_id === 'string' ? { parent_node_id: raw.parent_node_id } : {}),
    };
    nodeByOldId.set(oldId, record);
    finalNodes.push(record);
  });
  const runtimeNodesByPage = new Map<string, JsonRecord[]>();
  const nodeIdByPageAndLabel = new Map<string, string>();
  for (const [pageId, merged] of runtimePages) {
    const observationNav = (observation.nav_items ?? []).find(
      (item) => merged.urls.includes(item.href ?? '') || merged.urls.includes(item.page_url ?? ''),
    );
    const label = nonEmptyString(observationNav?.label) ?? merged.menuPath[0] ?? merged.title ?? pageId;
    const menuPath = merged.menuPath;
    const pathname = staticPathOf(merged.urls[0] ?? '') ?? '/';
    const selectors = asStringArray(observationNav?.selectors);
    const resolvedSelectors = selectors.length > 0 ? selectors : [`a[href="${pathname.replace(/["\\]/g, '\\$&')}"]`];
    const reachableKind =
      observationNav?.reachable_by !== undefined && VALID_REACHABLE.has(observationNav.reachable_by)
        ? observationNav.reachable_by
        : menuPath.length > 0
          ? 'menu_click'
          : 'url';
    const brainCandidate = finalNodes.find(
      (node) =>
        node.page_id === pageId &&
        !brainNodeIdsMerged.has(String(node.node_id)) &&
        (node.label === label || menuPathSignature(asStringArray(node.menu_path)) === menuPathSignature(menuPath)),
    );
    if (brainCandidate !== undefined) {
      brainNodeIdsMerged.add(String(brainCandidate.node_id));
      const existingSelectors = asStringArray(brainCandidate.selectors);
      brainCandidate.verified = true;
      brainCandidate.last_verified_at = nowIso(now);
      brainCandidate.menu_path = menuPath;
      brainCandidate.selectors = uniqueStrings([...resolvedSelectors, ...existingSelectors]);
      brainCandidate.reachable_by = { kind: reachableKind };
      if (observationNav?.requires_role !== undefined && typeof brainCandidate.requires_role_id !== 'string') {
        brainCandidate.requires_role_id = observationNav.requires_role;
      }
      nodeIdByPageAndLabel.set(`${pageId}|${label}`, String(brainCandidate.node_id));
      const list = runtimeNodesByPage.get(pageId) ?? [];
      list.push(brainCandidate);
      runtimeNodesByPage.set(pageId, list);
      continue;
    }
    const nodeId = nodeIdFor(pageId, label, menuPath);
    const record: JsonRecord = {
      node_id: nodeId,
      page_id: pageId,
      label,
      menu_path: menuPath,
      selectors: resolvedSelectors,
      reachable_by: { kind: reachableKind },
      ...(observationNav?.requires_role !== undefined ? { requires_role_id: observationNav.requires_role } : {}),
      verified: true,
      last_verified_at: nowIso(now),
    };
    usedNodeIds.add(nodeId);
    finalNodes.push(record);
    nodeIdByPageAndLabel.set(`${pageId}|${label}`, nodeId);
    const list = runtimeNodesByPage.get(pageId) ?? [];
    list.push(record);
    runtimeNodesByPage.set(pageId, list);
  }
  for (const [pageId, merged] of runtimePages) {
    const observationNav = (observation.nav_items ?? []).find(
      (item) => merged.urls.includes(item.href ?? '') || merged.urls.includes(item.page_url ?? ''),
    );
    const parentLabel = nonEmptyString(observationNav?.parent_label);
    if (parentLabel === undefined) {
      continue;
    }
    const nodes = runtimeNodesByPage.get(pageId) ?? [];
    const target = nodes[0];
    const parentId = nodeIdByPageAndLabel.get(`${pageId}|${parentLabel}`) ??
      Array.from(nodeIdByPageAndLabel.entries()).find(([key]) => key.endsWith(`|${parentLabel}`))?.[1];
    if (target !== undefined && parentId !== undefined && parentId !== target.node_id) {
      target.parent_node_id = parentId;
    }
  }
  for (const node of finalNodes) {
    if (typeof node.parent_node_id === 'string' && !usedNodeIds.has(node.parent_node_id)) {
      delete node.parent_node_id;
    }
  }
  for (const node of finalNodes) {
    if (node.parent_node_id === undefined) {
      continue;
    }
    if (!finalNodes.some((candidate) => candidate.node_id === node.parent_node_id)) {
      delete node.parent_node_id;
    }
  }

  // nav edges
  const finalEdges: JsonRecord[] = [];
  const usedEdgeIds = new Set<string>();
  const edgeByKey = new Map<string, JsonRecord>();
  const matchedBrainEdges = new Set<JsonRecord>();
  const runtimeNodeForPage = (pageId: string, label?: string): JsonRecord | undefined => {
    const nodes = runtimeNodesByPage.get(pageId) ?? [];
    if (label !== undefined) {
      const byLabel = nodes.find((node) => node.label === label);
      if (byLabel !== undefined) {
        return byLabel;
      }
    }
    return nodes[0];
  };
  const urlToPageId = new Map<string, string>();
  for (const [pageId, merged] of runtimePages) {
    for (const url of merged.urls) {
      urlToPageId.set(url, pageId);
    }
  }
  for (const rawEdge of observation.nav_edges ?? []) {
    const fromPage = urlToPageId.get(rawEdge.from_url);
    const toPage = urlToPageId.get(rawEdge.to_url);
    if (fromPage === undefined || toPage === undefined) {
      continue;
    }
    const fromNode = runtimeNodeForPage(fromPage, rawEdge.label);
    const toNode = runtimeNodeForPage(toPage, rawEdge.label);
    if (fromNode === undefined || toNode === undefined) {
      continue;
    }
    const action = VALID_NAV_ACTION.has(rawEdge.action) ? rawEdge.action : 'click';
    const key = `${String(fromNode.node_id)}|${String(toNode.node_id)}|${action}`;
    const existing = edgeByKey.get(key);
    if (existing !== undefined) {
      existing.verified = true;
      continue;
    }
    const brainMatch = finalEdges.find(
      (edge) =>
        edge.from_node_id === fromNode.node_id &&
        edge.to_node_id === toNode.node_id &&
        edge.action === action,
    );
    if (brainMatch !== undefined) {
      brainMatch.verified = true;
      if (typeof rawEdge.selector === 'string' && typeof brainMatch.selector !== 'string') {
        brainMatch.selector = rawEdge.selector;
      }
      if (typeof rawEdge.label === 'string' && typeof brainMatch.label !== 'string') {
        brainMatch.label = rawEdge.label;
      }
      edgeByKey.set(key, brainMatch);
      continue;
    }
    const edgeId = `edge-${shortHash8(key)}`;
    const edge: JsonRecord = {
      edge_id: edgeId,
      from_node_id: fromNode.node_id,
      to_node_id: toNode.node_id,
      action,
      ...(typeof rawEdge.label === 'string' ? { label: rawEdge.label } : {}),
      ...(typeof rawEdge.selector === 'string' ? { selector: rawEdge.selector } : {}),
      verified: rawEdge.verified !== false,
    };
    usedEdgeIds.add(edgeId);
    finalEdges.push(edge);
    edgeByKey.set(key, edge);
  }
  rawBrainEdges.forEach((raw, index) => {
    const oldEdgeId = nonEmptyString(raw.edge_id) ?? `edge-raw-${index + 1}`;
    const from = typeof raw.from_node_id === 'string' ? (nodeIdMap.get(raw.from_node_id) ?? raw.from_node_id) : undefined;
    const to = typeof raw.to_node_id === 'string' ? (nodeIdMap.get(raw.to_node_id) ?? raw.to_node_id) : undefined;
    if (from === undefined || to === undefined || !usedNodeIds.has(from) || !usedNodeIds.has(to)) {
      warnings.push(`导航边 ${oldEdgeId} 的节点引用不存在，已忽略`);
      return;
    }
    let edgeId = oldEdgeId;
    if (usedEdgeIds.has(edgeId)) {
      edgeId = `edge-${oldEdgeId}-${shortHash8(`${oldEdgeId}|${index}`)}`;
    }
    usedEdgeIds.add(edgeId);
    const action = typeof raw.action === 'string' && VALID_NAV_ACTION.has(raw.action) ? raw.action : 'click';
    const existingRuntime = finalEdges.find(
      (edge) =>
        edge.from_node_id === from &&
        edge.to_node_id === to &&
        edge.action === action &&
        (edge.verified === true ||
          (typeof edge.edge_id === 'string' && edge.edge_id.startsWith('edge-'))),
    );
    if (existingRuntime !== undefined) {
      matchedBrainEdges.add(existingRuntime);
      existingRuntime.verified = true;
      return;
    }
    const record: JsonRecord = {
      ...raw,
      edge_id: edgeId,
      from_node_id: from,
      to_node_id: to,
      action,
      verified: false,
    };
    finalEdges.push(record);
  });
  for (const edge of finalEdges) {
    if (matchedBrainEdges.has(edge)) {
      continue;
    }
    if (edge.verified === true && typeof edge.edge_id === 'string' && !edge.edge_id.startsWith('edge-')) {
      edge.verified = false;
    }
  }

  // unknowns
  const unknowns = asRecords(rawModel.unknowns).map((item) => ({ ...item }));
  if (observation.pages.length === 0) {
    const existing = unknowns.some((item) => item.topic === '运行时观察缺失');
    if (!existing) {
      unknowns.push({
        unknown_id: `unk-${shortHash8('runtime-observation-missing')}`,
        topic: '运行时观察缺失',
        question: '页面与字段未经过运行时观察验证，是否以需求或源码推断继续？',
        blocking: false,
        impact: '选择器与页面存在性置信度低',
        suggested_action: '在可访问环境执行只读探索后重新运行理解阶段',
        needed_from: '环境/任务方',
      });
    }
  }

  // conflicts: brain conflicts + pending runtime conflicts
  const conflicts: JsonRecord[] = asRecords(rawModel.conflicts).map((item) => ({ ...item }));

  // pages
  const buildGaps: GapLike[] = [];
  const brainOnlyIds = Array.from(brainPagesByCanonical.keys()).filter((id) => !runtimePages.has(id));
  const pageRecords: JsonRecord[] = [];
  const identityInputs: PageIdentityInput[] = [];
  for (const pageId of canonicalPageIds) {
    const runtime = runtimePages.get(pageId);
    const brainRaws = brainPagesByCanonical.get(pageId) ?? [];
    const brainInfo = brainInfoByCanonical.get(pageId);
    const brainRaw = brainInfo?.raw ?? {};
    const brainCard = brainInfo?.card;
    const brainCardRaw = isRecord(brainRaw.identity_card) ? brainRaw.identity_card : {};
    const fieldsForPage = finalFields.filter((field) => field.page_id === pageId);
    const interfacesForPage = finalInterfaces.filter((item) =>
      asStringArray(item.called_from_page_ids).includes(pageId),
    );
    const rulesForPage = finalRules.filter((rule) => isRecord(rule.scope) && rule.scope.page_id === pageId);
    const nodesForPage = finalNodes.filter((node) => node.page_id === pageId);
    const brainKeySelectors = asRecords(brainCardRaw.key_selectors)
      .filter((item) => typeof item.selector === 'string')
      .map((item) => ({
        selector: String(item.selector),
        role: nonEmptyString(item.role) ?? 'element',
        ...(typeof item.note === 'string' ? { note: item.note } : {}),
      }));
    const brainSourceRefs = uniqueStrings(
      asStringArray(brainRaw.source_refs).filter((ref) => registry.has(ref)),
    );
    let title: string;
    let urlPattern: string;
    let urlExamples: string[];
    let routeKind: RouteKind;
    let menuPath: string[];
    let breadcrumbs: string[];
    let headings: string[];
    let status: string;
    let confidence: 'high' | 'medium' | 'low';
    let sourceRefs: string[];
    let stateId: string | undefined = nonEmptyString(brainRaw.state_id);
    if (stateId !== undefined && !stateIds.has(stateId)) {
      stateId = undefined;
    }
    const capabilities = normalizeCapabilities(brainRaw.capabilities);
    if (runtime !== undefined) {
      title = nonEmptyString(runtime.title) ?? nonEmptyString(brainRaw.title) ?? pageId;
      urlPattern = runtime.urlPattern;
      urlExamples = uniqueStrings([
        ...runtime.urls,
        ...asStringArray(brainRaw.url_examples).filter(
          (url) => normalizeUrlPattern(url, baseUrl) === runtime.urlPattern,
        ),
      ]);
      const inferred = inferRouteKind({
        urlPattern,
        title,
        headings: runtime.headings.length > 0 ? runtime.headings : asStringArray(brainRaw.headings),
        fields: fieldsForPage as unknown as PageIdentityInput['fields'],
        tables: runtime.tables,
        state: brainCardRaw.state === 'view' || brainCardRaw.state === 'edit' ? brainCardRaw.state : undefined,
      });
      routeKind =
        inferred !== 'other'
          ? inferred
          : typeof brainRaw.route_kind === 'string' && VALID_ROUTE_KINDS.has(brainRaw.route_kind)
            ? (brainRaw.route_kind as RouteKind)
            : inferred;
      menuPath = runtime.menuPath.length > 0 ? runtime.menuPath : asStringArray(brainRaw.menu_path);
      breadcrumbs = runtime.breadcrumbs.length > 0 ? runtime.breadcrumbs : asStringArray(brainRaw.breadcrumbs);
      headings = runtime.headings.length > 0 ? runtime.headings : asStringArray(brainRaw.headings);
      status = 'observed';
      confidence = 'high';
      sourceRefs = uniqueStrings([...(runtimeRefsByPage.get(pageId) ?? []), ...brainSourceRefs]);
      if (brainRaws.length > 0) {
        const brainTitle = nonEmptyString(brainRaw.title);
        const runtimeRef = (runtimeRefsByPage.get(pageId) ?? [])[0];
        const brainRef = brainSourceRefs[0];
        if (brainTitle !== undefined && brainTitle !== title && runtimeRef !== undefined && brainRef !== undefined) {
          addConflict({
            topic: `页面标题不一致：${pageId}`,
            claims: [
              { source_ref: runtimeRef, statement: `运行时观察标题为「${title}」` },
              { source_ref: brainRef, statement: `模型候选标题为「${brainTitle}」` },
            ],
            resolution: 'unresolved',
            note: '以运行时观察为准，同时保留冲突供人工确认',
          });
        }
      }
    } else {
      title = nonEmptyString(brainRaw.title) ?? brainCard?.title ?? pageId;
      urlPattern = brainCard?.url_pattern ?? normalizeUrlPattern(nonEmptyString(brainRaw.url_pattern) ?? '/', baseUrl);
      urlExamples = uniqueStrings([...asStringArray(brainRaw.url_examples), ...(urlPattern !== '/' ? [urlPattern] : [])]);
      if (urlExamples.length === 0) {
        urlExamples = [urlPattern];
      }
      routeKind =
        typeof brainRaw.route_kind === 'string' && VALID_ROUTE_KINDS.has(brainRaw.route_kind)
          ? (brainRaw.route_kind as RouteKind)
          : inferRouteKind({
              urlPattern,
              title,
              headings: asStringArray(brainRaw.headings),
              fields: fieldsForPage as unknown as PageIdentityInput['fields'],
            });
      menuPath = asStringArray(brainRaw.menu_path);
      breadcrumbs = asStringArray(brainRaw.breadcrumbs);
      headings = asStringArray(brainRaw.headings);
      status = brainRaw.status === 'observed' ? 'inferred' : typeof brainRaw.status === 'string' && VALID_STATUS.has(brainRaw.status) ? brainRaw.status : 'inferred';
      confidence = downgradeConfidence(brainRaw.confidence);
      sourceRefs = brainSourceRefs;
    }
    if (sourceRefs.length === 0) {
      const fallback = registry.sources[0]?.ref_id;
      if (fallback !== undefined) {
        sourceRefs = [fallback];
      }
    }
    const stateValue = brainCardRaw.state === 'view' || brainCardRaw.state === 'edit' ? brainCardRaw.state : 'unknown';
    const identityInput: PageIdentityInput = {
      url: urlExamples[0],
      urlPattern,
      baseUrl,
      title,
      headings,
      menuPath,
      breadcrumbs,
      fields: fieldsForPage as unknown as PageIdentityInput['fields'],
      tables: runtime?.tables,
      state: stateValue,
    };
    identityInputs.push(identityInput);
    const card = buildPageIdentity(pageId, identityInput, {
      disambiguator: nonEmptyString(brainCardRaw.disambiguator),
      keySelectors: brainKeySelectors,
      state: stateValue,
    });
    pageRecords.push({
      page_id: pageId,
      title,
      url_pattern: urlPattern,
      url_examples: urlExamples,
      route_kind: routeKind,
      menu_path: menuPath,
      breadcrumbs,
      headings,
      identity_card: card,
      nav_node_ids: nodesForPage.map((node) => String(node.node_id)),
      field_ids: fieldsForPage.map((field) => String(field.field_id)),
      interface_ids: interfacesForPage.map((item) => String(item.interface_id)),
      rule_ids: rulesForPage.map((rule) => String(rule.rule_id)),
      ...(stateId !== undefined ? { state_id: stateId } : {}),
      capabilities,
      status,
      confidence,
      source_refs: sourceRefs,
    });
  }
  const cardsWithDisambiguation = assignPageIdentityCards(identityInputs);
  pageRecords.forEach((page, index) => {
    const card = cardsWithDisambiguation[index];
    if (card === undefined) {
      return;
    }
    page.identity_card = { ...card, page_id: page.page_id };
  });

  if (brainOnlyIds.length > 0) {
    buildGaps.push(
      makeGap(
        'page_not_observed',
        observation.pages.length === 0 ? 'degrading' : 'info',
        'environment',
        `${brainOnlyIds.length} 个页面未在运行时观察到，状态降级为 inferred`,
        '这些页面的 URL 与字段存在性未经运行时验证，执行前需确认或重新探索',
      ),
    );
  }
  if (pendingConflicts.length > 0) {
    for (const conflict of pendingConflicts) {
      if (!conflicts.some((item) => item.conflict_id === conflict.conflict_id)) {
        conflicts.push(conflict as unknown as JsonRecord);
      }
    }
  }

  const brainGaps = Array.isArray(input.brainOutput.gaps)
    ? input.brainOutput.gaps.map(normalizeGap).filter((gap): gap is GapLike => gap !== undefined)
    : [];
  const gaps = assignGapIds(
    dedupeGaps([
      ...brainGaps,
      ...input.runtime.gaps,
      ...input.sourceEvidence.gaps,
      ...(input.extraGaps ?? []),
      ...buildGaps,
    ]),
  );

  const knownMaterialIds = bundle.materials.map((material) => material.material_id);
  const knownSet = new Set(knownMaterialIds);
  const usedRefs = new Set<string>();
  const collectRefs = (records: readonly JsonRecord[]): void => {
    for (const record of records) {
      for (const ref of asStringArray(record.source_refs)) {
        usedRefs.add(ref);
      }
    }
  };
  collectRefs(pageRecords);
  collectRefs(finalFields);
  collectRefs(finalInterfaces);
  collectRefs(finalRules);
  collectRefs(roles);
  collectRefs(entries);
  collectRefs(permissions);
  collectRefs(states);
  collectRefs(risks);
  for (const conflict of conflicts) {
    for (const claim of asRecords(conflict.claims)) {
      if (typeof claim.source_ref === 'string') {
        usedRefs.add(claim.source_ref);
      }
    }
  }
  const brainClaimed = new Set(
    isRecord(rawModel.coverage) ? asStringArray(rawModel.coverage.material_ids_used) : [],
  );
  const usedMaterialIds = knownMaterialIds.filter(
    (materialId) =>
      brainClaimed.has(materialId) ||
      (materialRefs.get(materialId) !== undefined && usedRefs.has(materialRefs.get(materialId) as string)),
  );
  const unmodeledMaterialIds = knownMaterialIds.filter((materialId) => !usedMaterialIds.includes(materialId));

  const navRecipeIds = uniqueStrings([
    ...rawNavRecipes,
    ...recipes.map((recipe) => String(recipe.recipe_id)),
  ]);
  const language =
    input.language ?? bundle.task.delivery.language ?? bundle.project.language ?? 'zh-CN';
  const systemName =
    nonEmptyString(rawModel.system_name) ?? nonEmptyString(bundle.project.name) ?? '被测系统';
  const versionRef = nonEmptyString(rawModel.version_ref) ?? nonEmptyString(bundle.project.version_ref);

  const modelDraft: Record<string, unknown> = {
    schema: 'aitest/system-model@1',
    built_at: now.toISOString(),
    language,
    system_name: systemName,
    ...(versionRef !== undefined ? { version_ref: versionRef } : {}),
    roles,
    entries,
    pages: pageRecords,
    nav_graph: { nodes: finalNodes, edges: finalEdges, recipe_ids: navRecipeIds },
    fields: finalFields,
    interfaces: finalInterfaces,
    permissions,
    states,
    rules: finalRules,
    risks,
    conflicts,
    unknowns,
    gaps,
    sources: registry.sources,
    coverage: {
      material_ids_used: usedMaterialIds,
      material_ids_unmodeled: unmodeledMaterialIds,
    },
  };
  const modelId = `model-${shortHash8(canonicalJson(modelDraft))}`;
  const model = { ...modelDraft, model_id: modelId } as unknown as SystemModel;
  const validation = validateSystemModel(model, {
    recipeIds: recipeIdSet,
    knownMaterialIds: knownSet,
  });
  return {
    model,
    gaps,
    questions: normalizeQuestions(input.brainOutput.questions),
    navigationRecipes: recipes,
    errors: validation.errors,
    warnings,
    reasonCode: semanticReasonCodeOf(validation.errors),
  };
}

export { fieldSignatureHash, buildPageIdentityCard };
