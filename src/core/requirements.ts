import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';

import { configError, notFoundError, usageError } from './errors.js';
import {
  ensureDir,
  exists,
  nowIso,
  readTextFile,
  sha256Text,
  slugify,
  writeTextFile,
} from './fsx.js';
import type { LoadedProject } from '../types.js';

export const REQUIREMENT_SCHEMA = 'aitest/requirement@1';
export const REQUIREMENT_DIR = 'requirements';
export const REQUIREMENT_EXTENSIONS = ['.md', '.markdown', '.txt'];

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export interface RequirementSource {
  kind: 'file' | 'text';
  locator: string;
  sha256: string;
  captured_at: string;
}

export interface RequirementVersionRecord {
  version: number;
  sha256: string;
  source_locator: string;
  imported_at: string;
}

export interface RequirementEntry {
  schema: 'aitest/requirement@1';
  id: string;
  title: string;
  version: number;
  source: RequirementSource;
  tags: string[];
  content: string;
  history: RequirementVersionRecord[];
  created_at: string;
  updated_at: string;
}

export interface RequirementLoadResult {
  entries: RequirementEntry[];
  errors: Array<{ file: string; message: string }>;
}

export interface AddRequirementInput {
  project: LoadedProject;
  file?: string;
  content?: string;
  id?: string;
  title?: string;
  tags?: string[];
  sourceLocator?: string;
}

export interface AddRequirementResult {
  entry: RequirementEntry;
  created: boolean;
  previous_version?: number;
}

export function requirementsDir(project: LoadedProject): string {
  return path.join(project.dir, REQUIREMENT_DIR);
}

export function validateRequirementId(id: string): void {
  if (
    !id ||
    id.length > 120 ||
    id.includes('..') ||
    id.includes('/') ||
    id.includes('\\') ||
    !ID_PATTERN.test(id)
  ) {
    throw usageError(
      `需求 ID 不合法：${String(id)}`,
      'ID 只能包含字母、数字、点、下划线和短横线，且以字母或数字开头，例如 REQ-101',
    );
  }
}

export function makeRequirementId(title: string): string {
  const slug = slugify(title, 'req');
  return slug.startsWith('req-') ? slug : `req-${slug}`;
}

export function isSupportedRequirementFile(file: string): boolean {
  return REQUIREMENT_EXTENSIONS.includes(path.extname(file).toLowerCase());
}

function firstHeading(content: string): string | undefined {
  for (const line of content.split(/\r?\n/)) {
    const match = /^\s{0,3}#{1,6}\s+(.+?)\s*$/.exec(line);
    if (match?.[1]) {
      return match[1].trim();
    }
  }
  return undefined;
}

function firstNonEmptyLine(content: string): string | undefined {
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.replace(/^[-*>\s]+/, '').trim();
    if (trimmed) {
      return trimmed;
    }
  }
  return undefined;
}

export function inferRequirementTitle(content: string, locator?: string): string {
  const fromHeading = firstHeading(content);
  if (fromHeading) {
    return fromHeading.slice(0, 120);
  }
  const fromLine = firstNonEmptyLine(content);
  if (fromLine) {
    return fromLine.slice(0, 120);
  }
  if (locator) {
    const base = path.basename(locator, path.extname(locator));
    if (base.trim()) {
      return base.trim().slice(0, 120);
    }
  }
  return '未命名需求';
}

function requirementFile(project: LoadedProject, id: string): string {
  validateRequirementId(id);
  return path.join(requirementsDir(project), `${id}.yaml`);
}

function normalizeRequirement(raw: unknown, file: string): RequirementEntry {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw configError(`需求文件内容必须是 YAML 对象：${file}`);
  }
  const record = raw as Record<string, unknown>;
  if (record.schema !== REQUIREMENT_SCHEMA) {
    throw configError(`需求文件的 schema 不是 ${REQUIREMENT_SCHEMA}：${file}`);
  }
  const id = typeof record.id === 'string' ? record.id : '';
  validateRequirementId(id);
  const title = typeof record.title === 'string' && record.title.trim() ? record.title.trim() : '';
  const content = typeof record.content === 'string' ? record.content : '';
  if (!title) {
    throw configError(`需求文件缺少 title：${file}`);
  }
  if (!content.trim()) {
    throw configError(`需求文件缺少 content：${file}`);
  }
  const sourceRaw =
    record.source && typeof record.source === 'object' && !Array.isArray(record.source)
      ? (record.source as Record<string, unknown>)
      : {};
  const source: RequirementSource = {
    kind: sourceRaw.kind === 'text' ? 'text' : 'file',
    locator: typeof sourceRaw.locator === 'string' ? sourceRaw.locator : 'inline',
    sha256: typeof sourceRaw.sha256 === 'string' ? sourceRaw.sha256 : sha256Text(content),
    captured_at: typeof sourceRaw.captured_at === 'string' ? sourceRaw.captured_at : nowIso(),
  };
  const versionRaw = record.version;
  const version =
    typeof versionRaw === 'number' && Number.isSafeInteger(versionRaw) && versionRaw > 0
      ? versionRaw
      : 1;
  const tags = Array.isArray(record.tags)
    ? record.tags.filter((item): item is string => typeof item === 'string')
    : [];
  const historyRaw = Array.isArray(record.history) ? record.history : [];
  const history: RequirementVersionRecord[] = [];
  for (const item of historyRaw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      continue;
    }
    const entry = item as Record<string, unknown>;
    const historyVersion = entry.version;
    if (typeof historyVersion !== 'number' || !Number.isSafeInteger(historyVersion)) {
      continue;
    }
    history.push({
      version: historyVersion,
      sha256: typeof entry.sha256 === 'string' ? entry.sha256 : '',
      source_locator: typeof entry.source_locator === 'string' ? entry.source_locator : '',
      imported_at: typeof entry.imported_at === 'string' ? entry.imported_at : nowIso(),
    });
  }
  return {
    schema: REQUIREMENT_SCHEMA,
    id,
    title,
    version,
    source,
    tags,
    content,
    history,
    created_at: typeof record.created_at === 'string' ? record.created_at : nowIso(),
    updated_at: typeof record.updated_at === 'string' ? record.updated_at : nowIso(),
  };
}

export function loadRequirements(project: LoadedProject): RequirementLoadResult {
  const dir = requirementsDir(project);
  const entries: RequirementEntry[] = [];
  const errors: Array<{ file: string; message: string }> = [];
  if (!exists(dir)) {
    return { entries, errors };
  }
  for (const name of fs.readdirSync(dir).sort()) {
    if (!/\.ya?ml$/i.test(name)) {
      continue;
    }
    const file = path.join(dir, name);
    try {
      entries.push(normalizeRequirement(YAML.parse(readTextFile(file)), file));
    } catch (error) {
      errors.push({ file, message: (error as Error).message });
    }
  }
  return { entries, errors };
}

export function listRequirements(project: LoadedProject): RequirementEntry[] {
  return loadRequirements(project).entries.sort((a, b) => a.id.localeCompare(b.id));
}

export function getRequirement(project: LoadedProject, reference: string): RequirementEntry | undefined {
  const entries = listRequirements(project).filter(
    (entry) => entry.id === reference || entry.id.startsWith(reference),
  );
  if (entries.length === 0) {
    return undefined;
  }
  const exact = entries.find((entry) => entry.id === reference);
  if (exact) {
    return exact;
  }
  if (entries.length > 1) {
    throw usageError(
      `需求 ID 前缀匹配到多个条目：${reference}`,
      `候选：${entries.map((entry) => entry.id).join(', ')}`,
    );
  }
  return entries[0];
}

export function requireRequirement(project: LoadedProject, reference: string): RequirementEntry {
  const entry = getRequirement(project, reference);
  if (!entry) {
    throw notFoundError(
      `未找到需求条目：${reference}`,
      '执行 aitest req list 查看已导入需求，或执行 aitest req add <file> 导入',
    );
  }
  return entry;
}

function writeRequirement(project: LoadedProject, entry: RequirementEntry): void {
  ensureDir(requirementsDir(project));
  writeTextFile(requirementFile(project, entry.id), YAML.stringify(entry, { lineWidth: 0 }));
}

function readFileContent(file: string): string {
  const resolved = path.resolve(file);
  if (!exists(resolved)) {
    throw notFoundError(`需求文件不存在：${resolved}`);
  }
  if (!isSupportedRequirementFile(resolved)) {
    throw usageError(
      `不支持的需求文件类型：${path.extname(resolved) || '无扩展名'}`,
      `目前支持：${REQUIREMENT_EXTENSIONS.join(' / ')}`,
    );
  }
  return readTextFile(resolved);
}

export function addRequirement(input: AddRequirementInput): AddRequirementResult {
  const { project } = input;
  const content =
    input.content !== undefined
      ? input.content
      : input.file
        ? readFileContent(input.file)
        : undefined;
  if (content === undefined || !content.trim()) {
    throw usageError('需求内容为空', '传入 md/txt 文件路径，或通过 --text 提供需求正文');
  }
  const locator = input.sourceLocator ?? (input.file ? path.resolve(input.file) : 'inline');
  const title = (input.title?.trim() || inferRequirementTitle(content, locator)).slice(0, 200);
  const id = input.id?.trim() || makeRequirementId(title);
  validateRequirementId(id);
  const digest = sha256Text(content);
  const timestamp = nowIso();
  const existingFile = requirementFile(project, id);
  const existing = exists(existingFile)
    ? listRequirements(project).find((entry) => entry.id === id)
    : undefined;

  if (existing && existing.content === content && existing.title === title) {
    return { entry: existing, created: false, previous_version: existing.version };
  }

  const version = existing ? existing.version + 1 : 1;
  const history = existing ? [...existing.history] : [];
  if (existing) {
    history.push({
      version: existing.version,
      sha256: existing.source.sha256,
      source_locator: existing.source.locator,
      imported_at: existing.source.captured_at,
    });
  }
  const entry: RequirementEntry = {
    schema: REQUIREMENT_SCHEMA,
    id,
    title,
    version,
    source: {
      kind: input.file ? 'file' : 'text',
      locator,
      sha256: digest,
      captured_at: timestamp,
    },
    tags: [...new Set([...(existing?.tags ?? []), ...(input.tags ?? [])])],
    content,
    history,
    created_at: existing?.created_at ?? timestamp,
    updated_at: timestamp,
  };
  writeRequirement(project, entry);
  return {
    entry,
    created: !existing,
    previous_version: existing?.version,
  };
}

export function requirementSummary(entry: RequirementEntry): {
  id: string;
  title: string;
  version: number;
  source: string;
  tags: string[];
} {
  return {
    id: entry.id,
    title: entry.title,
    version: entry.version,
    source: entry.source.locator,
    tags: entry.tags,
  };
}

