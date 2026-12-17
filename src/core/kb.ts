import fs from 'node:fs';
import path from 'node:path';

import { notFoundError, usageError } from './errors.js';
import { redactDeep, redactUrl } from './redact.js';
import {
  ensureDir,
  exists,
  nowIso,
  readJsonFile,
  readJsonFileOptional,
  shortHash,
  slugify,
  writeJsonFile,
} from './fsx.js';
import type {
  Confidence,
  EvidenceRef,
  KnowledgeEntry,
  KnowledgeSource,
  KnowledgeStatus,
  KnowledgeType,
  LoadedProject,
} from '../types.js';

export const KNOWLEDGE_TYPES: KnowledgeType[] = [
  'page',
  'action',
  'entity',
  'state',
  'rule',
  'permission',
  'gap',
];

const TYPE_DIR: Record<KnowledgeType, string> = {
  page: 'pages',
  action: 'actions',
  entity: 'entities',
  state: 'states',
  rule: 'rules',
  permission: 'permissions',
  gap: 'gaps',
};

const SEARCH_LIMIT_DEFAULT = 20;

export interface KnowledgeIndexEntry {
  id: string;
  type: KnowledgeType;
  title: string;
  summary: string;
  status: KnowledgeStatus;
  confidence: Confidence;
  tags: string[];
  updated_at: string;
}

export interface KnowledgeIndex {
  version: 1;
  updated_at: string;
  entries: KnowledgeIndexEntry[];
}

export interface UpsertInput {
  id?: string;
  type: KnowledgeType;
  title: string;
  summary?: string;
  details?: Record<string, unknown>;
  status?: KnowledgeStatus;
  confidence?: Confidence;
  sources?: KnowledgeSource[];
  evidence?: EvidenceRef[];
  relations?: string[];
  tags?: string[];
  version_ref?: string;
}

export interface UpsertResult {
  entry: KnowledgeEntry;
  created: boolean;
}

export interface KnowledgeFilter {
  type?: KnowledgeType;
  status?: KnowledgeStatus;
  tag?: string;
  limit?: number;
  includeStale?: boolean;
}

export interface SearchResult {
  entry: KnowledgeEntry;
  score: number;
}

function isKnowledgeType(value: string): value is KnowledgeType {
  return (KNOWLEDGE_TYPES as string[]).includes(value);
}

export function knowledgeDir(project: LoadedProject): string {
  return path.join(project.dir, 'knowledge');
}

const ENTRY_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export function validateEntryId(id: string): void {
  if (
    typeof id !== 'string' ||
    id.length === 0 ||
    id.length > 120 ||
    id.includes('..') ||
    id.includes('/') ||
    id.includes('\\') ||
    !ENTRY_ID_PATTERN.test(id)
  ) {
    throw usageError(
      `知识条目 ID 不合法：${String(id)}`,
      'ID 只能包含字母、数字、点、下划线和短横线，且以字母或数字开头，不能包含路径分隔符或 ..',
    );
  }
}

function entryFile(project: LoadedProject, type: KnowledgeType, id: string): string {
  validateEntryId(id);
  return path.join(knowledgeDir(project), TYPE_DIR[type], `${id}.json`);
}

function indexFile(project: LoadedProject): string {
  return path.join(knowledgeDir(project), 'index.json');
}

function uniqueBy<T>(items: T[], key: (item: T) => string): T[] {
  const seen = new Set<string>();
  const result: T[] = [];
  for (const item of items) {
    const value = key(item);
    if (seen.has(value)) {
      continue;
    }
    seen.add(value);
    result.push(item);
  }
  return result;
}

export function makeEntryId(
  projectName: string,
  type: KnowledgeType,
  title: string,
  seed = '',
): string {
  return `${type}-${slugify(title)}-${shortHash(`${projectName}|${type}|${title}|${seed}`)}`;
}

function toIndexEntry(entry: KnowledgeEntry): KnowledgeIndexEntry {
  return {
    id: entry.id,
    type: entry.type,
    title: entry.title,
    summary: entry.summary,
    status: entry.status,
    confidence: entry.confidence,
    tags: entry.tags,
    updated_at: entry.updated_at,
  };
}

export class KnowledgeStore {
  private readonly project: LoadedProject;

  constructor(project: LoadedProject) {
    this.project = project;
  }

  loadIndex(): KnowledgeIndex {
    const file = indexFile(this.project);
    const index = readJsonFileOptional<KnowledgeIndex>(file);
    if (!index) {
      return this.rebuildIndex();
    }
    return index;
  }

  rebuildIndex(): KnowledgeIndex {
    const entries: KnowledgeIndexEntry[] = [];
    for (const type of KNOWLEDGE_TYPES) {
      const dir = path.join(knowledgeDir(this.project), TYPE_DIR[type]);
      if (!exists(dir)) {
        continue;
      }
      for (const file of fs.readdirSync(dir)) {
        if (!file.endsWith('.json')) {
          continue;
        }
        const entry = readJsonFile<KnowledgeEntry>(path.join(dir, file));
        try {
          validateEntryId(entry.id);
        } catch {
          continue;
        }
        entries.push(toIndexEntry(entry));
      }
    }
    const index: KnowledgeIndex = { version: 1, updated_at: nowIso(), entries };
    this.saveIndex(index);
    return index;
  }

  saveIndex(index: KnowledgeIndex): void {
    index.updated_at = nowIso();
    ensureDir(knowledgeDir(this.project));
    writeJsonFile(indexFile(this.project), index);
  }

  get(id: string): KnowledgeEntry | undefined {
    validateEntryId(id);
    const index = this.loadIndex();
    const exact = index.entries.find((entry) => entry.id === id);
    const target = exact ?? index.entries.find((entry) => entry.id.startsWith(id));
    if (!target) {
      return undefined;
    }
    const file = entryFile(this.project, target.type, target.id);
    if (!exists(file)) {
      return undefined;
    }
    return readJsonFile<KnowledgeEntry>(file);
  }

  require(id: string): KnowledgeEntry {
    const entry = this.get(id);
    if (!entry) {
      throw notFoundError(`未找到知识条目：${id}`, '执行 aitest kb list 或 aitest kb search <关键词> 查看可用条目');
    }
    return entry;
  }

  upsert(input: UpsertInput): UpsertResult {
    if (!input.title.trim()) {
      throw usageError('知识条目标题不能为空');
    }
    const id = input.id ?? makeEntryId(this.project.data.identity.name, input.type, input.title);
    const file = entryFile(this.project, input.type, id);
    const timestamp = nowIso();
    const existing = exists(file) ? readJsonFile<KnowledgeEntry>(file) : undefined;
    const entry: KnowledgeEntry = {
      id,
      type: input.type,
      project: this.project.data.identity.name,
      title: input.title.trim(),
      summary: input.summary?.trim() ?? existing?.summary ?? '',
      details: redactDeep(input.details ?? existing?.details ?? {}),
      status: input.status ?? existing?.status ?? 'inferred',
      confidence: input.confidence ?? existing?.confidence ?? 'medium',
      sources: uniqueBy(
        [...(existing?.sources ?? []), ...(input.sources ?? [])].map((source) => ({
          ...source,
          locator: source.kind === 'runtime' ? redactUrl(source.locator) : source.locator,
        })),
        (source) => `${source.kind}|${source.locator}`,
      ),
      evidence: uniqueBy(
        [...(existing?.evidence ?? []), ...(input.evidence ?? [])],
        (item) => `${item.kind}|${item.path}`,
      ),
      relations: [...new Set([...(existing?.relations ?? []), ...(input.relations ?? [])])],
      version_ref: input.version_ref ?? existing?.version_ref,
      tags: [...new Set([...(existing?.tags ?? []), ...(input.tags ?? [])])],
      created_at: existing?.created_at ?? timestamp,
      updated_at: timestamp,
    };
    if (existing?.last_verified) {
      entry.last_verified = existing.last_verified;
    }
    if (existing?.verified_by) {
      entry.verified_by = existing.verified_by;
    }
    writeJsonFile(file, entry);
    const index = this.loadIndex();
    const next = index.entries.filter((item) => item.id !== id);
    next.push(toIndexEntry(entry));
    this.saveIndex({ ...index, entries: next });
    return { entry, created: !existing };
  }

  list(filter: KnowledgeFilter = {}): KnowledgeEntry[] {
    const limit = filter.limit ?? SEARCH_LIMIT_DEFAULT;
    const index = this.loadIndex();
    const candidates = index.entries
      .filter((item) => (filter.type ? item.type === filter.type : true))
      .filter((item) => (filter.status ? item.status === filter.status : true))
      .filter((item) => (filter.tag ? item.tags.includes(filter.tag) : true))
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
      .slice(0, limit);
    return candidates
      .map((item) => this.get(item.id))
      .filter((item): item is KnowledgeEntry => Boolean(item));
  }

  search(query: string, filter: KnowledgeFilter = {}): SearchResult[] {
    const trimmed = query.trim();
    if (!trimmed) {
      return this.list(filter).map((entry) => ({ entry, score: 0 }));
    }
    const tokens = trimmed.toLowerCase().split(/\s+/).filter(Boolean);
    const index = this.loadIndex();
    const results: SearchResult[] = [];
    for (const item of index.entries) {
      if (filter.type && item.type !== filter.type) {
        continue;
      }
      if (filter.status && item.status !== filter.status) {
        continue;
      }
      if (filter.tag && !item.tags.includes(filter.tag)) {
        continue;
      }
      let score = 0;
      const title = item.title.toLowerCase();
      const summary = item.summary.toLowerCase();
      const tags = item.tags.map((tag) => tag.toLowerCase());
      for (const token of tokens) {
        if (title.includes(token)) {
          score += 5;
        }
        if (tags.some((tag) => tag.includes(token))) {
          score += 4;
        }
        if (summary.includes(token)) {
          score += 3;
        }
        if (item.id.toLowerCase().includes(token)) {
          score += 2;
        }
      }
      if (score === 0) {
        continue;
      }
      const entry = this.get(item.id);
      if (entry) {
        results.push({ entry, score });
      }
    }
    return results
      .sort((a, b) => b.score - a.score || b.entry.updated_at.localeCompare(a.entry.updated_at))
      .slice(0, filter.limit ?? SEARCH_LIMIT_DEFAULT);
  }

  confirm(id: string, note?: string): KnowledgeEntry {
    const entry = this.require(id);
    entry.status = 'confirmed';
    entry.last_verified = nowIso();
    entry.verified_by = note ? `user: ${note}` : 'user';
    entry.updated_at = nowIso();
    writeJsonFile(entryFile(this.project, entry.type, entry.id), entry);
    const index = this.loadIndex();
    const target = index.entries.find((item) => item.id === entry.id);
    if (target) {
      target.status = entry.status;
      target.updated_at = entry.updated_at;
    }
    this.saveIndex(index);
    return entry;
  }

  counts(): Record<string, number> {
    const counts: Record<string, number> = {};
    for (const item of this.loadIndex().entries) {
      counts[item.type] = (counts[item.type] ?? 0) + 1;
    }
    return counts;
  }

  statusCounts(): Record<string, number> {
    const counts: Record<string, number> = {};
    for (const item of this.loadIndex().entries) {
      counts[item.status] = (counts[item.status] ?? 0) + 1;
    }
    return counts;
  }

  markStaleBySource(sourceName: string, files?: string[]): KnowledgeEntry[] {
    const index = this.loadIndex();
    const changed: KnowledgeEntry[] = [];
    for (const item of index.entries) {
      let entry: KnowledgeEntry | undefined;
      try {
        entry = this.get(item.id);
      } catch {
        continue;
      }
      if (!entry) {
        continue;
      }
      const matches = entry.sources.some((source) => {
        if (source.kind !== 'code' || !source.locator.startsWith(`${sourceName}@`)) {
          return false;
        }
        if (!files || files.length === 0) {
          return true;
        }
        const locatorPath = source.locator.split(':')[1] ?? '';
        return files.includes(locatorPath);
      });
      if (!matches) {
        continue;
      }
      entry.status = 'stale';
      entry.updated_at = nowIso();
      writeJsonFile(entryFile(this.project, entry.type, entry.id), entry);
      item.status = 'stale';
      item.updated_at = entry.updated_at;
      changed.push(entry);
    }
    if (changed.length > 0) {
      this.saveIndex(index);
    }
    return changed;
  }

  refreshProjectCounts(): void {
    this.project.data.knowledge.entry_counts = this.counts();
    this.project.data.knowledge.last_sync = nowIso();
  }

  exportJson(): KnowledgeEntry[] {
    const index = this.loadIndex();
    return index.entries
      .map((item) => this.get(item.id))
      .filter((item): item is KnowledgeEntry => Boolean(item));
  }

  exportMarkdown(): string {
    const entries = this.exportJson();
    const grouped = new Map<KnowledgeType, KnowledgeEntry[]>();
    for (const entry of entries) {
      const list = grouped.get(entry.type) ?? [];
      list.push(entry);
      grouped.set(entry.type, list);
    }
    const counts = this.counts();
    const lines: string[] = [
      `# 知识库导出：${this.project.data.identity.name}`,
      '',
      `导出时间：${nowIso()}`,
      '',
      '## 统计',
      '',
      ...KNOWLEDGE_TYPES.map((type) => `- ${type}: ${counts[type] ?? 0}`),
      '',
    ];
    for (const type of KNOWLEDGE_TYPES) {
      const list = grouped.get(type);
      if (!list || list.length === 0) {
        continue;
      }
      lines.push(`## ${type}`, '');
      for (const entry of list.sort((a, b) => a.title.localeCompare(b.title))) {
        lines.push(`### ${entry.title}`, '');
        lines.push(`- ID：${entry.id}`);
        lines.push(`- 状态：${entry.status} / 置信度：${entry.confidence}`);
        if (entry.version_ref) {
          lines.push(`- 版本：${entry.version_ref}`);
        }
        if (entry.tags.length > 0) {
          lines.push(`- 标签：${entry.tags.join(', ')}`);
        }
        if (entry.summary) {
          lines.push('', entry.summary);
        }
        if (entry.sources.length > 0) {
          lines.push('', '来源：');
          for (const source of entry.sources) {
            lines.push(`- [${source.kind}] \`${source.locator}\``);
          }
        }
        if (entry.evidence.length > 0) {
          lines.push('', '证据：');
          for (const item of entry.evidence) {
            lines.push(`- [${item.kind}] \`${item.path}\`（${item.captured_at}）`);
          }
        }
        if (Object.keys(entry.details).length > 0) {
          lines.push('', '```json', JSON.stringify(entry.details, null, 2), '```');
        }
        lines.push('');
      }
    }
    return lines.join('\n');
  }
}

export function knowledgeTypeList(): KnowledgeType[] {
  return [...KNOWLEDGE_TYPES];
}

export function isKnowledgeTypeName(value: string): value is KnowledgeType {
  return isKnowledgeType(value);
}