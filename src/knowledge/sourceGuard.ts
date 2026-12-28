import { V1Error } from '../contracts/errors.js';
import type { ErrorCodeV1 } from '../contracts/errorRegistry.js';
import type { KnowledgeStore } from './store.js';
import type { KnowledgeMapDoc, KnowledgeProfileDoc, KnowledgeRecipeDoc } from './types.js';

export interface ExpectedItemSourceLike {
  kind: string;
  ref: string;
  locator?: string;
  quote?: string;
}

export type KnowledgeSourceReasonCode =
  | 'case_static_invalid'
  | 'case_expected_item_without_source'
  | 'knowledge_stale'
  | 'knowledge_version_mismatch';

export interface KnowledgeSourceCheck {
  allowed: boolean;
  reason_code: KnowledgeSourceReasonCode | null;
  message: string;
}

export interface CheckKnowledgeSourceOptions {
  now?: Date;
  currentVersionRef?: string;
}

type KnowledgeTarget =
  | { kind: 'profile'; id?: string }
  | { kind: 'map'; id?: string }
  | { kind: 'recipe'; id: string };

const LESSON_PREFIX_PATTERN = /^(lesson|lessons|lsn)[:/]/i;
const LESSON_FILE_PATTERN = /(^|\/)lessons(\.jsonl)?([#/?].*)?$/i;

/** 判断引用是否指向 lessons（经验只作提示，不能作为预期依据）。 */
export function isLessonKnowledgeRef(
  ref: string,
  lessonIds?: ReadonlySet<string>,
): boolean {
  const trimmed = ref.trim();
  if (trimmed.length === 0) {
    return false;
  }
  if (LESSON_PREFIX_PATTERN.test(trimmed) || LESSON_FILE_PATTERN.test(trimmed)) {
    return true;
  }
  if (trimmed.startsWith('lsn-')) {
    return true;
  }
  return lessonIds?.has(trimmed) === true;
}

function parseTargetRef(ref: string): KnowledgeTarget | null {
  const clean = ref.trim().split('#')[0].split('?')[0];
  const prefixed = /^(profile|map|recipe):(.+)$/i.exec(clean);
  if (prefixed) {
    const kind = prefixed[1].toLowerCase();
    const rawId = (prefixed[2] ?? '').replace(/^\/+/, '');
    if (kind === 'recipe') {
      return {
        kind: 'recipe',
        id: rawId.replace(/\.ya?ml$/i, '').replace(/^recipes\//, ''),
      };
    }
    return kind === 'map'
      ? { kind: 'map', id: rawId || undefined }
      : { kind: 'profile', id: rawId || undefined };
  }
  if (/profile\.ya?ml$/i.test(clean)) {
    return { kind: 'profile' };
  }
  if (/map\.json$/i.test(clean)) {
    return { kind: 'map' };
  }
  const recipePath = /(?:^|\/)recipes\/([A-Za-z0-9][A-Za-z0-9._-]*)\.ya?ml$/i.exec(clean);
  if (recipePath) {
    return { kind: 'recipe', id: recipePath[1] };
  }
  return null;
}

function checkVerifiedAt(
  verifiedAt: unknown,
  _now: Date,
  label: string,
): KnowledgeSourceCheck | null {
  if (typeof verifiedAt !== 'string' || Number.isNaN(Date.parse(verifiedAt))) {
    return {
      allowed: false,
      reason_code: 'knowledge_stale',
      message: `${label} 缺少有效的 verified_at`,
    };
  }
  return null;
}

function checkExpiry(
  expiresAt: unknown,
  now: Date,
  label: string,
): KnowledgeSourceCheck | null {
  if (typeof expiresAt !== 'string' || expiresAt.trim().length === 0) {
    return null;
  }
  const timestamp = Date.parse(expiresAt);
  if (Number.isNaN(timestamp) || timestamp <= now.getTime()) {
    return {
      allowed: false,
      reason_code: 'knowledge_stale',
      message: `${label} 已过期或有效期无效`,
    };
  }
  return null;
}

function checkVerifyBlocked(
  blocked: { reasons?: unknown } | undefined,
  label: string,
): KnowledgeSourceCheck | null {
  const reasons = Array.isArray(blocked?.reasons)
    ? blocked.reasons.filter((item): item is string => typeof item === 'string' && item.trim() !== '')
    : [];
  if (reasons.length === 0) {
    return null;
  }
  return {
    allowed: false,
    reason_code: 'knowledge_stale',
    message: `${label} 最近一次复用前核验未通过：${reasons.join('；')}`,
  };
}

function checkVersion(
  actual: string | undefined,
  expected: string | undefined,
  label: string,
): KnowledgeSourceCheck | null {
  if (expected === undefined) {
    return null;
  }
  if (!actual || actual !== expected) {
    return {
      allowed: false,
      reason_code: 'knowledge_version_mismatch',
      message: `${label} 版本不一致：当前 ${expected}，资产 ${actual ?? '缺失'}`,
    };
  }
  return null;
}

function checkProfile(
  profile: KnowledgeProfileDoc,
  options: CheckKnowledgeSourceOptions,
  now: Date,
): KnowledgeSourceCheck {
  const label = `profile ${profile.profile_id}`;
  const verified = checkVerifiedAt(profile.validity.verified_at, now, label);
  if (verified) {
    return verified;
  }
  const expired = checkExpiry(profile.validity.expires_at, now, label);
  if (expired) {
    return expired;
  }
  const version = checkVersion(profile.validity.version_ref, options.currentVersionRef, label);
  if (version) {
    return version;
  }
  return { allowed: true, reason_code: null, message: '' };
}

function checkMap(
  map: KnowledgeMapDoc,
  options: CheckKnowledgeSourceOptions,
  now: Date,
): KnowledgeSourceCheck {
  const label = `map ${map.map_id}`;
  if (map.stale.is_stale === true) {
    return {
      allowed: false,
      reason_code: 'knowledge_stale',
      message: `${label} 已标记为 stale`,
    };
  }
  const blocked = checkVerifyBlocked(map.verify_blocked, label);
  if (blocked) {
    return blocked;
  }
  const verified = checkVerifiedAt(map.verified_at, now, label);
  if (verified) {
    return verified;
  }
  const version = checkVersion(map.version_ref, options.currentVersionRef, label);
  if (version) {
    return version;
  }
  return { allowed: true, reason_code: null, message: '' };
}

function checkRecipe(
  recipe: KnowledgeRecipeDoc,
  options: CheckKnowledgeSourceOptions,
  now: Date,
): KnowledgeSourceCheck {
  const label = `recipe ${recipe.recipe_id}`;
  if (recipe.stale?.is_stale === true) {
    return {
      allowed: false,
      reason_code: 'knowledge_stale',
      message: `${label} 已标记为 stale`,
    };
  }
  const blocked = checkVerifyBlocked(recipe.verify_blocked, label);
  if (blocked) {
    return blocked;
  }
  const verified = checkVerifiedAt(recipe.verified_at, now, label);
  if (verified) {
    return verified;
  }
  const expired = checkExpiry(recipe.validity.expires_at, now, label);
  if (expired) {
    return expired;
  }
  const version = checkVersion(
    recipe.version_ref ?? recipe.validity.version_ref,
    options.currentVersionRef,
    label,
  );
  if (version) {
    return version;
  }
  return { allowed: true, reason_code: null, message: '' };
}

function resolveFromStore(
  ref: string,
  store: KnowledgeStore,
): { target: 'profile'; doc: KnowledgeProfileDoc }
  | { target: 'map'; doc: KnowledgeMapDoc }
  | { target: 'recipe'; doc: KnowledgeRecipeDoc }
  | null {
  const parsed = parseTargetRef(ref);
  const bareRef = ref.trim().split('#')[0].split('?')[0];
  if (parsed?.kind === 'profile') {
    const profile = store.readProfile();
    return profile && (!parsed.id || parsed.id === profile.profile_id)
      ? { target: 'profile', doc: profile }
      : null;
  }
  if (parsed?.kind === 'map') {
    const map = store.readMap();
    return map && (!parsed.id || parsed.id === map.map_id)
      ? { target: 'map', doc: map }
      : null;
  }
  if (parsed?.kind === 'recipe') {
    const recipe = store.readRecipe(parsed.id);
    return recipe ? { target: 'recipe', doc: recipe } : null;
  }
  const profile = store.readProfile();
  if (profile && (bareRef === profile.profile_id || bareRef === 'profile')) {
    return { target: 'profile', doc: profile };
  }
  const map = store.readMap();
  if (map && (bareRef === map.map_id || bareRef === 'map')) {
    return { target: 'map', doc: map };
  }
  const recipe = store.readRecipes().find((item) => item.recipe_id === bareRef);
  if (recipe) {
    return { target: 'recipe', doc: recipe };
  }
  return null;
}

/**
 * 校验 ExpectedItem.source 指向的知识资产：
 * lessons 直接拒绝；profile/map/recipe 必须存在、未失效、未过期且版本一致。
 */
export function checkExpectedItemKnowledgeSource(
  source: ExpectedItemSourceLike,
  store: KnowledgeStore | null,
  options: CheckKnowledgeSourceOptions = {},
): KnowledgeSourceCheck {
  if (source.kind !== 'knowledge') {
    return { allowed: true, reason_code: null, message: '' };
  }
  const lessonIds = store
    ? new Set(store.readLessons().map((lesson) => lesson.lesson_id))
    : undefined;
  if (
    isLessonKnowledgeRef(source.ref, lessonIds) ||
    (typeof source.locator === 'string' && /lessons(\.jsonl)?/i.test(source.locator))
  ) {
    return {
      allowed: false,
      reason_code: 'case_static_invalid',
      message: 'lessons 仅作提示，不得作为 ExpectedItem.source',
    };
  }
  if (!store) {
    return {
      allowed: false,
      reason_code: 'case_expected_item_without_source',
      message: `校验知识引用需要知识库存储，无法确认资产存在与验证状态：${source.ref}`,
    };
  }
  const now = options.now ?? new Date();
  let resolved: ReturnType<typeof resolveFromStore>;
  try {
    resolved = resolveFromStore(source.ref, store);
  } catch {
    resolved = null;
  }
  if (!resolved) {
    return {
      allowed: false,
      reason_code: 'case_expected_item_without_source',
      message: `知识引用未找到已验证资产：${source.ref}`,
    };
  }
  if (resolved.target === 'profile') {
    return checkProfile(resolved.doc, options, now);
  }
  if (resolved.target === 'map') {
    return checkMap(resolved.doc, options, now);
  }
  return checkRecipe(resolved.doc, options, now);
}

function errorCodeForReason(reason: KnowledgeSourceReasonCode | null): ErrorCodeV1 {
  if (reason === 'case_static_invalid' || reason === 'case_expected_item_without_source') {
    return 'BLOCKED';
  }
  if (reason === 'knowledge_stale' || reason === 'knowledge_version_mismatch') {
    return 'KNOWLEDGE_STALE';
  }
  return 'CONFIG';
}

export function assertExpectedItemKnowledgeSource(
  source: ExpectedItemSourceLike,
  store: KnowledgeStore | null,
  options: CheckKnowledgeSourceOptions = {},
): void {
  const result = checkExpectedItemKnowledgeSource(source, store, options);
  if (!result.allowed) {
    throw new V1Error(errorCodeForReason(result.reason_code), result.message, {
      reasonCode: result.reason_code ?? 'validation_failed',
    });
  }
}
