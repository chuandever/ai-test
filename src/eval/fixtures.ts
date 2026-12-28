import fs from 'node:fs';
import path from 'node:path';

import YAML from 'yaml';

import { V1Error } from '../contracts/errors.js';
import { VERDICT_STATUSES } from '../contracts/constants.js';
import { shortHash8, validateWithSchema } from '../contracts/loader.js';
import type { InputBundle, Material } from '../contracts/types.js';
import { errorMessage } from '../core/errors.js';
import { copyFileEnsured, exists, isDirectory, readTextFile, sha256File } from '../core/fsx.js';
import { TOOL_VERSION } from '../core/version.js';
import { getDefaultAdapterRegistry } from '../intake/registry.js';
import type {
  EvalVariant,
  EvaluationFixture,
  HumanReviewEntry,
  HumanReviewRecords,
  LoadedEvaluationFixture,
  LoadedEvaluationSuite,
} from './types.js';

const MATERIAL_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const CONTENT_EXTENSION_PATTERN = /^\.[A-Za-z0-9_-]{1,16}$/;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const MATERIAL_KINDS = new Set<Material['kind']>([
  'requirement',
  'doc',
  'ui_design',
  'pdf',
  'image',
  'code_ref',
  'env_note',
  'legacy_case',
  'legacy_defect',
  'history_note',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asNonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

export function suiteInvalid(message: string, details: Record<string, unknown> = {}): V1Error {
  return new V1Error('EVAL_INVALID', message, {
    reasonCode: 'suite_schema_invalid',
    details,
  });
}

function parseJsonRecord(file: string, label: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readTextFile(file)) as unknown;
  } catch (error) {
    throw suiteInvalid(`${label} 解析失败：${file}`, { cause: errorMessage(error) });
  }
  if (!isRecord(parsed)) {
    throw suiteInvalid(`${label} 根节点必须是对象：${file}`);
  }
  return parsed;
}

function loadHumanReview(suiteDir: string): HumanReviewRecords {
  const file = path.join(suiteDir, 'human-review.json');
  if (!exists(file)) {
    return { cases: {} };
  }
  const raw = parseJsonRecord(file, 'human-review.json');
  const cases: Record<string, HumanReviewEntry> = {};
  if (raw.cases !== undefined) {
    if (!isRecord(raw.cases)) {
      throw suiteInvalid('human-review.json 的 cases 必须是对象', { file });
    }
    for (const [key, entry] of Object.entries(raw.cases)) {
      if (!isRecord(entry)) {
        throw suiteInvalid(`human-review.json 的复核条目必须是对象：${key}`, { file });
      }
      const verdict = asNonEmptyString(entry.verdict);
      if (verdict !== undefined && !(VERDICT_STATUSES as readonly string[]).includes(verdict)) {
        throw suiteInvalid(`human-review.json 存在非法 verdict：${verdict}`, { file, key });
      }
      cases[key] = {
        ...(verdict !== undefined ? { verdict } : {}),
        ...(typeof entry.notes === 'string' ? { notes: entry.notes } : {}),
      };
    }
  }
  const reviewer = asNonEmptyString(raw.reviewer);
  const method = asNonEmptyString(raw.method);
  return {
    ...(reviewer !== undefined ? { reviewer } : {}),
    ...(method !== undefined ? { method } : {}),
    cases,
  };
}

export function loadEvaluationSuite(suiteDir: string): LoadedEvaluationSuite {
  const resolved = path.resolve(suiteDir);
  if (!exists(resolved) || !isDirectory(resolved)) {
    throw suiteInvalid(`评估套件目录不存在：${resolved}`);
  }
  const metaFile = path.join(resolved, 'suite.json');
  const meta = exists(metaFile) ? parseJsonRecord(metaFile, 'suite.json') : {};
  const suiteId = asNonEmptyString(meta.suite_id) ?? path.basename(resolved);
  const humanReview = loadHumanReview(resolved);
  const fixturesDir = path.join(resolved, 'fixtures');
  if (!exists(fixturesDir) || !isDirectory(fixturesDir)) {
    throw suiteInvalid(`评估套件缺少 fixtures 目录：${fixturesDir}`);
  }
  const files = fs
    .readdirSync(fixturesDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.ya?ml$/i.test(entry.name))
    .map((entry) => path.join(fixturesDir, entry.name))
    .sort();
  if (files.length === 0) {
    throw suiteInvalid(`评估套件未包含夹具（fixtures/*.yaml）：${fixturesDir}`);
  }
  const fixtures: LoadedEvaluationFixture[] = [];
  const seen = new Set<string>();
  for (const file of files) {
    let parsed: unknown;
    try {
      parsed = YAML.parse(readTextFile(file)) as unknown;
    } catch (error) {
      throw suiteInvalid(`夹具 YAML 解析失败：${file}`, { cause: errorMessage(error) });
    }
    const validation = validateWithSchema('evaluation-fixture', parsed);
    if (!validation.valid) {
      throw suiteInvalid(`夹具不符合 aitest/evaluation-fixture@1：${file}`, {
        file,
        errors: validation.errors,
      });
    }
    const fixture = parsed as EvaluationFixture;
    if (seen.has(fixture.fixture_id)) {
      throw suiteInvalid(`夹具 fixture_id 重复：${fixture.fixture_id}`, { file });
    }
    seen.add(fixture.fixture_id);
    fixtures.push({ fixture, file, dir: path.dirname(file) });
  }
  return { suiteDir: resolved, suiteId, meta, fixtures, humanReview };
}

export function selectEvaluationFixtures(
  suite: LoadedEvaluationSuite,
  variant: EvalVariant,
): LoadedEvaluationFixture[] {
  const selected =
    variant === 'mixed'
      ? [...suite.fixtures]
      : suite.fixtures.filter((item) => item.fixture.variant === variant);
  if (selected.length === 0) {
    throw suiteInvalid(`评估套件不包含 variant=${variant} 的夹具`, {
      suite_id: suite.suiteId,
      variant,
    });
  }
  return selected;
}

function resolveLocalRef(ref: string, dirs: readonly string[]): string | undefined {
  const raw = ref.startsWith('file:') ? ref.slice(5) : ref;
  const candidates = path.isAbsolute(raw) ? [raw] : dirs.map((dir) => path.resolve(dir, raw));
  for (const candidate of candidates) {
    try {
      if (fs.statSync(candidate).isFile()) {
        return candidate;
      }
    } catch {
      // 候选路径不存在时继续尝试下一个基准目录。
    }
  }
  return undefined;
}

function safeExtension(locator: string): string {
  const ext = path.extname(locator.replace(/[?#].*$/, ''));
  return CONTENT_EXTENSION_PATTERN.test(ext) ? ext : '';
}

function copyMaterialIntoProject(
  absoluteSource: string,
  materialId: string,
  bundleId: string,
  projectDir: string,
): { locator: string; sha256: string } {
  const ext = safeExtension(absoluteSource);
  const locator = `inputs/${bundleId}/eval-sources/${materialId}${ext}`;
  const target = path.resolve(projectDir, locator);
  copyFileEnsured(absoluteSource, target);
  return { locator, sha256: sha256File(absoluteSource) };
}

function defaultAdapterForKind(kind: Material['kind']): string {
  return getDefaultAdapterRegistry().resolve({ kind, source: { kind: 'text', locator: kind } })
    .adapter.kind;
}

interface MaterialBuildContext {
  bundleId: string;
  projectDir: string;
  searchDirs: readonly string[];
  now: Date;
  usedIds: Set<string>;
  fixtureId: string;
  sourceHashes: Array<{ ref: string; sha256: string }>;
}

function nextMaterialId(index: number, used: Set<string>): string {
  let counter = index + 1;
  let candidate = `mat-${String(counter).padStart(3, '0')}`;
  while (used.has(candidate)) {
    counter += 1;
    candidate = `mat-${String(counter).padStart(3, '0')}`;
  }
  return candidate;
}

function resolveMaterialSource(
  entry: Record<string, unknown>,
  materialId: string,
  context: MaterialBuildContext,
): { source: Material['source']; inlineContent?: string } {
  if (isRecord(entry.source)) {
    const kind = asNonEmptyString(entry.source.kind) ?? 'file';
    const locator = asNonEmptyString(entry.source.locator) ?? materialId;
    const commit = asNonEmptyString(entry.source.commit);
    const sourceRef = asNonEmptyString(entry.source.ref);
    if (kind === 'file') {
      const absolute = resolveLocalRef(locator, context.searchDirs);
      if (absolute !== undefined) {
        const copied = copyMaterialIntoProject(absolute, materialId, context.bundleId, context.projectDir);
        return {
          source: {
            kind: 'file',
            locator: copied.locator,
            sha256: copied.sha256,
            ...(commit !== undefined ? { commit } : {}),
            ...(sourceRef !== undefined ? { ref: sourceRef } : {}),
          },
        };
      }
    }
    const source: Material['source'] = {
      kind: kind as Material['source']['kind'],
      locator,
      ...(commit !== undefined ? { commit } : {}),
      ...(sourceRef !== undefined ? { ref: sourceRef } : {}),
    };
    return { source };
  }
  const ref = asNonEmptyString(entry.ref);
  const content = typeof entry.content === 'string' ? entry.content : undefined;
  if (content !== undefined) {
    return { source: { kind: 'text', locator: ref ?? materialId }, inlineContent: content };
  }
  if (ref !== undefined) {
    const absolute = resolveLocalRef(ref, context.searchDirs);
    if (absolute !== undefined) {
      const copied = copyMaterialIntoProject(absolute, materialId, context.bundleId, context.projectDir);
      return { source: { kind: 'file', locator: copied.locator, sha256: copied.sha256 } };
    }
    if (/^https?:\/\//i.test(ref)) {
      return { source: { kind: 'url', locator: ref } };
    }
    return { source: { kind: 'file', locator: ref } };
  }
  return { source: { kind: 'text', locator: materialId } };
}

function buildMaterialEntry(
  entry: unknown,
  index: number,
  context: MaterialBuildContext,
): Material {
  if (!isRecord(entry)) {
    throw suiteInvalid(`夹具 ${context.fixtureId} 的 input_materials[${index}] 必须是对象`, {
      fixture_id: context.fixtureId,
      index,
    });
  }
  const explicitId = asNonEmptyString(entry.material_id);
  if (explicitId !== undefined && !MATERIAL_ID_PATTERN.test(explicitId)) {
    throw suiteInvalid(`夹具 ${context.fixtureId} 的材料 material_id 不合法：${explicitId}`, {
      fixture_id: context.fixtureId,
      index,
    });
  }
  const materialId = explicitId ?? nextMaterialId(index, context.usedIds);
  if (context.usedIds.has(materialId)) {
    throw suiteInvalid(`夹具 ${context.fixtureId} 的材料 material_id 重复：${materialId}`, {
      fixture_id: context.fixtureId,
      index,
    });
  }
  context.usedIds.add(materialId);
  const kindRaw = asNonEmptyString(entry.kind);
  const kind = (kindRaw ?? 'doc') as Material['kind'];
  if (!MATERIAL_KINDS.has(kind)) {
    throw suiteInvalid(`夹具 ${context.fixtureId} 的材料类型不支持：${String(kind)}`, {
      fixture_id: context.fixtureId,
      index,
      kind,
    });
  }
  const fullMaterial =
    isRecord(entry.source) &&
    asNonEmptyString(entry.source.kind) !== undefined &&
    asNonEmptyString(entry.source.locator) !== undefined &&
    asNonEmptyString(entry.adapter) !== undefined &&
    isRecord(entry.extracted);
  const { source, inlineContent } = resolveMaterialSource(entry, materialId, context);
  if (typeof source.sha256 === 'string' && SHA256_PATTERN.test(source.sha256)) {
    if (!context.sourceHashes.some((item) => item.ref === source.locator)) {
      context.sourceHashes.push({ ref: source.locator, sha256: source.sha256 });
    }
  }
  const extracted = fullMaterial
    ? (entry.extracted as Material['extracted'])
    : { status: 'ok' as const };
  const adapter = asNonEmptyString(entry.adapter) ?? defaultAdapterForKind(kind);
  const contentRef = `inputs/${context.bundleId}/materials/${materialId}${safeExtension(source.locator)}`;
  const material: Material & { content?: string } = {
    material_id: materialId,
    kind,
    adapter,
    source,
    ...(asNonEmptyString(entry.title) !== undefined ? { title: asNonEmptyString(entry.title) } : {}),
    content_ref: contentRef,
    extracted,
    trust: entry.trust === 'user_provided' ? 'user_provided' : 'untrusted',
    captured_at: asNonEmptyString(entry.captured_at) ?? context.now.toISOString(),
    ...(asNonEmptyString(entry.notes) !== undefined ? { notes: asNonEmptyString(entry.notes) } : {}),
    ...(inlineContent !== undefined ? { content: inlineContent } : {}),
  };
  return material;
}

function hostOf(baseUrl: string): string {
  try {
    return new URL(baseUrl).hostname || 'localhost';
  } catch {
    return 'localhost';
  }
}

export interface BuildBundleOptions {
  fixture: LoadedEvaluationFixture;
  suite: LoadedEvaluationSuite;
  projectDir: string;
  taskId: string;
  repeat: number;
  now: Date;
}

export function buildFixtureInputBundle(options: BuildBundleOptions): InputBundle {
  const { fixture, suite, projectDir, taskId, repeat, now } = options;
  const spec = fixture.fixture;
  const bundleId = `bundle-${shortHash8(
    `${suite.suiteId}:${spec.fixture_id}:${spec.variant}:${repeat}:${taskId}:${now.toISOString()}`,
  )}`;
  const context: MaterialBuildContext = {
    bundleId,
    projectDir,
    searchDirs: [fixture.dir, suite.suiteDir, projectDir],
    now,
    usedIds: new Set<string>(),
    fixtureId: spec.fixture_id,
    sourceHashes: [],
  };
  const materials = (spec.input_materials ?? []).map((entry, index) =>
    buildMaterialEntry(entry, index, context),
  );
  const baseUrl = typeof spec.target.base_url === 'string' ? spec.target.base_url : '';
  const configuredHosts = Array.isArray(spec.target.allowed_hosts)
    ? spec.target.allowed_hosts.filter((item): item is string => typeof item === 'string' && item.trim() !== '')
    : [];
  const environment: Record<string, unknown> = {
    id: 'eval',
    base_url: baseUrl,
    allowed_hosts: configuredHosts.length > 0 ? configuredHosts : [hostOf(baseUrl)],
    ...(isRecord(spec.target.auth) ? { auth: spec.target.auth } : {}),
    ...(asNonEmptyString(spec.target.reset_ref) !== undefined
      ? { reset: { mode: 'script', ref: asNonEmptyString(spec.target.reset_ref) } }
      : {}),
  };
  const autonomyLevel: 'L1' | 'L2' | 'L3' =
    spec.autonomy_level === 'L1' || spec.autonomy_level === 'L2' || spec.autonomy_level === 'L3'
      ? spec.autonomy_level
      : 'L3';
  const executionMode: 'readonly' | 'readonly_then_write' | 'full' =
    spec.execution_mode === 'readonly' ||
    spec.execution_mode === 'readonly_then_write' ||
    spec.execution_mode === 'full'
      ? spec.execution_mode
      : 'readonly';
  const execution = isRecord(spec.execution)
    ? {
        write_policy: { status: 'denied' },
        capabilities_available: [],
        ...spec.execution,
      }
    : { write_policy: { status: 'denied' }, capabilities_available: [] };
  const bundle: InputBundle = {
    schema: 'aitest/input-bundle@1',
    bundle_id: bundleId,
    created_at: now.toISOString(),
    project: {
      name: asNonEmptyString(suite.meta.project_name) ?? suite.suiteId,
      language: 'zh-CN',
    },
    task: {
      task_id: taskId,
      goal: spec.task_goal,
      scope: { in_scope: [...spec.function_point_ids], out_of_scope: [] },
      acceptance_criteria: spec.acceptance_criteria.map((item) => ({ id: item.id, text: item.text })),
      autonomy_level: autonomyLevel,
      execution_mode: executionMode,
      delivery: { formats: ['json', 'markdown'], language: 'zh-CN', include_evidence: true },
    },
    target: { environments: [environment], entry_points: [] },
    materials: materials as Material[],
    execution,
    gaps: [],
    assumptions: [],
    provenance: {
      built_by: 'aitest',
      tool_version: TOOL_VERSION,
      source_hashes: context.sourceHashes,
    },
  };
  const validation = validateWithSchema('input-bundle', bundle);
  if (!validation.valid) {
    throw suiteInvalid(`夹具 ${spec.fixture_id} 生成的 InputBundle 不符合契约`, {
      fixture_id: spec.fixture_id,
      errors: validation.errors,
    });
  }
  return bundle;
}
