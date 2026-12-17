import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';

import { configError, envError, notFoundError, usageError } from './errors.js';
import {
  ensureDir,
  exists,
  isDirectory,
  nowIso,
  readJsonFileOptional,
  readTextFile,
  removeDirectory,
  sha256File,
  sha256Text,
  shortHash,
  walkFiles,
  writeJsonFile,
  writeTextFile,
} from './fsx.js';
import { extractZipFile } from './zip.js';
import { cacheDirFor } from './config.js';
import { saveProject } from './project.js';
import { buildSourceIndex, detectStack, readSourceIndex, resolveSourceRoot, sourceVersion } from '../indexer/indexer.js';
import { KnowledgeStore } from './kb.js';
import type { LoadedProject, SourceIndex, SourceRecord } from '../types.js';
import type { AuditLog } from './audit.js';

const SOURCE_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export type AddSourceInput =
  | { kind: 'git'; locator: string; name?: string; ref?: string }
  | { kind: 'local'; locator: string; name?: string }
  | { kind: 'zip'; locator: string; name?: string };

export interface SyncOutcome {
  name: string;
  changed: boolean;
  previous: string;
  current: string;
  changedFiles?: string[];
  staleCount: number;
  detail?: string;
}

export interface SourceManifest {
  version: 1;
  files: Record<string, string>;
}

function git(args: string[], cwd?: string): string {
  try {
    return execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      timeout: 300_000,
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch (error) {
    const failure = error as { stderr?: Buffer | string; message?: string; code?: string };
    const stderr = failure.stderr ? failure.stderr.toString().trim() : '';
    if (failure.code === 'ENOENT') {
      throw envError('未找到 git 命令', '请安装 Git，或改用 aitest source add --path / --zip 接入源码');
    }
    throw envError(
      `git 命令执行失败：git ${args.join(' ')}`,
      stderr || failure.message || '检查仓库地址、网络与访问权限',
    );
  }
}

export function sourceFilePath(project: LoadedProject, name: string): string {
  return path.join(project.dir, 'sources', `${name}.yaml`);
}

export function validateSourceName(name: string): void {
  if (!SOURCE_NAME_PATTERN.test(name)) {
    throw usageError(
      `源码名称不合法：${name}`,
      '名称只能包含字母、数字、点、下划线和短横线，且以字母或数字开头',
    );
  }
}

function defaultName(locator: string, kind: SourceRecord['kind']): string {
  const base = path.basename(kind === 'git' ? locator.replace(/\.git$/, '') : locator);
  const cleaned = base.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  return cleaned || `source-${shortHash(locator)}`;
}

function resolveName(project: LoadedProject, requested: string | undefined, locator: string, kind: SourceRecord['kind']): string {
  const name = requested ?? defaultName(locator, kind);
  validateSourceName(name);
  if (project.data.sources.includes(name)) {
    throw usageError(
      `源码名称已存在：${name}`,
      '换一个 --name，或执行 aitest source sync 更新现有源码',
    );
  }
  return name;
}

export function readSourceRecord(project: LoadedProject, name: string): SourceRecord {
  const file = sourceFilePath(project, name);
  if (!exists(file)) {
    throw notFoundError(
      `未找到源码记录：${name}`,
      '执行 aitest source list 查看已接入源码',
    );
  }
  const raw = YAML.parse(readTextFile(file)) as Record<string, unknown> | null;
  if (!raw || typeof raw !== 'object') {
    throw configError(`源码记录格式不正确：${file}`);
  }
  const kind = raw.kind;
  if (kind !== 'git' && kind !== 'local' && kind !== 'zip') {
    throw configError(`源码记录 kind 不合法：${file}`);
  }
  return {
    id: typeof raw.id === 'string' ? raw.id : name,
    name: typeof raw.name === 'string' ? raw.name : name,
    kind,
    locator: typeof raw.locator === 'string' ? raw.locator : '',
    ref: typeof raw.ref === 'string' ? raw.ref : undefined,
    commit: typeof raw.commit === 'string' ? raw.commit : undefined,
    cache_path: typeof raw.cache_path === 'string' ? raw.cache_path : undefined,
    added_at: typeof raw.added_at === 'string' ? raw.added_at : nowIso(),
    last_synced_at: typeof raw.last_synced_at === 'string' ? raw.last_synced_at : undefined,
    last_indexed_commit:
      typeof raw.last_indexed_commit === 'string' ? raw.last_indexed_commit : undefined,
    last_indexed_at: typeof raw.last_indexed_at === 'string' ? raw.last_indexed_at : undefined,
    files_hash: typeof raw.files_hash === 'string' ? raw.files_hash : undefined,
    stack: Array.isArray(raw.stack)
      ? raw.stack.filter((item): item is string => typeof item === 'string')
      : [],
    status: raw.status === 'error' ? 'error' : 'ready',
    error: typeof raw.error === 'string' ? raw.error : undefined,
  };
}

export function writeSourceRecord(project: LoadedProject, record: SourceRecord): void {
  ensureDir(path.join(project.dir, 'sources'));
  writeTextFile(
    sourceFilePath(project, record.name),
    YAML.stringify({ ...record, stack: record.stack }, { lineWidth: 0 }),
  );
}

export function listSourceRecords(project: LoadedProject): SourceRecord[] {
  const records: SourceRecord[] = [];
  for (const name of project.data.sources) {
    if (!exists(sourceFilePath(project, name))) {
      continue;
    }
    records.push(readSourceRecord(project, name));
  }
  return records;
}

function manifestFile(project: LoadedProject, name: string): string {
  return path.join(project.dir, 'sources', 'index', `${name}.manifest.json`);
}

export function buildManifest(root: string): SourceManifest {
  const files: Record<string, string> = {};
  for (const file of walkFiles(root)) {
    files[file.relative] = sha256File(file.absolute);
  }
  return { version: 1, files };
}

export function manifestHash(manifest: SourceManifest): string {
  const sorted = Object.entries(manifest.files).sort((a, b) => a[0].localeCompare(b[0]));
  return sha256Text(JSON.stringify(sorted));
}

function readManifest(project: LoadedProject, name: string): SourceManifest | undefined {
  return readJsonFileOptional<SourceManifest>(manifestFile(project, name));
}

function writeManifest(project: LoadedProject, name: string, manifest: SourceManifest): void {
  writeJsonFile(manifestFile(project, name), manifest);
}

function diffManifests(previous: SourceManifest | undefined, next: SourceManifest): string[] | undefined {
  if (!previous) {
    return undefined;
  }
  const changed = new Set<string>();
  for (const [file, hash] of Object.entries(next.files)) {
    if (previous.files[file] !== hash) {
      changed.add(file);
    }
  }
  for (const file of Object.keys(previous.files)) {
    if (!(file in next.files)) {
      changed.add(file);
    }
  }
  return [...changed].sort();
}

function cacheFor(project: LoadedProject, home: string, name: string): string {
  return cacheDirFor(home, project.data.identity.name, name);
}

function prepareGitCache(url: string, ref: string | undefined, destination: string): string {
  if (exists(destination) && fs.readdirSync(destination).length > 0) {
    throw usageError(
      `源码缓存目录已存在：${destination}`,
      '删除该目录后重试，或执行 aitest source sync 更新现有缓存',
    );
  }
  removeDirectory(destination);
  ensureDir(path.dirname(destination));
  git(['clone', '--depth', '1', '--no-tags', url, destination]);
  if (ref) {
    git(['fetch', '--depth', '1', '--no-tags', 'origin', ref], destination);
    git(['checkout', '--detach', 'FETCH_HEAD'], destination);
  }
  return git(['rev-parse', 'HEAD'], destination);
}

export interface AddSourceContext {
  home: string;
  cwd: string;
  audit?: AuditLog;
}

export function addSource(project: LoadedProject, input: AddSourceInput, context: AddSourceContext): SourceRecord {
  const name = resolveName(project, input.name, input.locator, input.kind);
  const addedAt = nowIso();
  let record: SourceRecord;

  if (input.kind === 'git') {
    const cache = cacheFor(project, context.home, name);
    const commit = prepareGitCache(input.locator, input.ref, cache);
    record = {
      id: name,
      name,
      kind: 'git',
      locator: input.locator,
      ref: input.ref,
      commit,
      cache_path: cache,
      added_at: addedAt,
      stack: detectStack(cache),
      status: 'ready',
      files_hash: commit,
    };
  } else if (input.kind === 'local') {
    const resolved = path.resolve(context.cwd, input.locator);
    if (!isDirectory(resolved)) {
      throw usageError(`本地源码目录不存在：${resolved}`);
    }
    const manifest = buildManifest(resolved);
    record = {
      id: name,
      name,
      kind: 'local',
      locator: resolved,
      cache_path: resolved,
      commit: `local-${shortHash(manifestHash(manifest))}`,
      added_at: addedAt,
      stack: detectStack(resolved),
      status: 'ready',
      files_hash: manifestHash(manifest),
    };
    writeManifest(project, name, manifest);
  } else {
    const file = path.resolve(context.cwd, input.locator);
    if (!exists(file) || isDirectory(file)) {
      throw usageError(`压缩包不存在：${file}`);
    }
    const cache = cacheFor(project, context.home, name);
    removeDirectory(cache);
    ensureDir(cache);
    extractZipFile(file, cache);
    const hash = sha256File(file);
    record = {
      id: name,
      name,
      kind: 'zip',
      locator: file,
      cache_path: cache,
      commit: `zip-${shortHash(hash)}`,
      added_at: addedAt,
      stack: detectStack(cache),
      status: 'ready',
      files_hash: hash,
    };
    writeManifest(project, name, buildManifest(cache));
  }

  writeSourceRecord(project, record);
  if (!project.data.sources.includes(name)) {
    project.data.sources.push(name);
  }
  saveProject(project);
  context.audit?.record({
    kind: 'source',
    action: 'source.add',
    effect: 'metadata',
    decision: 'allow',
    detail: `${input.kind}:${input.locator}`,
  });
  return record;
}

export function syncSource(project: LoadedProject, name: string, audit?: AuditLog): SyncOutcome {
  const record = readSourceRecord(project, name);
  const previous = record.commit ?? 'unknown';
  let changed = false;
  let changedFiles: string[] | undefined;
  let detail: string | undefined;

  if (record.kind === 'git') {
    if (!record.cache_path || !exists(record.cache_path)) {
      throw configError(`源码缓存缺失：${name}`, '执行 aitest source add 重新接入，或人工恢复缓存目录');
    }
    const reference = record.ref ?? 'HEAD';
    git(['fetch', '--depth', '1', '--no-tags', 'origin', reference], record.cache_path);
    const nextCommit = git(['rev-parse', 'FETCH_HEAD'], record.cache_path);
    if (nextCommit !== record.commit) {
      changed = true;
      try {
        changedFiles = git(['diff', '--name-only', record.commit ?? '', nextCommit], record.cache_path)
          .split('\n')
          .map((line) => line.trim())
          .filter(Boolean);
      } catch {
        changedFiles = undefined;
      }
      git(['checkout', '--detach', nextCommit], record.cache_path);
      record.commit = nextCommit;
      record.files_hash = nextCommit;
    } else {
      detail = '提交号未变化';
    }
  } else if (record.kind === 'local') {
    const root = resolveSourceRoot(record);
    const manifest = buildManifest(root);
    const previousManifest = readManifest(project, name);
    changedFiles = diffManifests(previousManifest, manifest);
    if (!previousManifest || (changedFiles && changedFiles.length > 0)) {
      changed = true;
      record.files_hash = manifestHash(manifest);
      record.commit = `local-${shortHash(record.files_hash)}`;
      writeManifest(project, name, manifest);
    } else {
      detail = '文件内容未变化';
    }
  } else {
    const hash = sha256File(record.locator);
    if (hash !== record.files_hash) {
      changed = true;
      const cache = record.cache_path;
      if (!cache) {
        throw configError(`源码缓存缺失：${name}`, '执行 aitest source add 重新接入压缩包');
      }
      removeDirectory(cache);
      ensureDir(cache);
      extractZipFile(record.locator, cache);
      record.cache_path = cache;
      record.files_hash = hash;
      record.commit = `zip-${shortHash(hash)}`;
      writeManifest(project, name, buildManifest(cache));
    } else {
      detail = '压缩包未变化';
    }
  }

  record.last_synced_at = nowIso();
  record.stack = detectStack(resolveSourceRoot(record));
  writeSourceRecord(project, record);

  let staleCount = 0;
  if (changed) {
    const stale = new KnowledgeStore(project).markStaleBySource(name, changedFiles);
    staleCount = stale.length;
  }
  saveProject(project);
  audit?.record({
    kind: 'source',
    action: 'source.sync',
    effect: 'metadata',
    decision: 'allow',
    detail: `${name}: ${previous} -> ${record.commit ?? 'unknown'}${changedFiles ? `，变更文件 ${changedFiles.length}` : ''}`,
  });
  return {
    name,
    changed,
    previous,
    current: record.commit ?? 'unknown',
    changedFiles,
    staleCount,
    detail,
  };
}

export interface IndexOutcome {
  index: SourceIndex;
  source: SourceRecord;
}

export function indexSource(project: LoadedProject, name: string, audit?: AuditLog): IndexOutcome {
  const record = readSourceRecord(project, name);
  const root = resolveSourceRoot(record);
  if (!isDirectory(root)) {
    throw configError(`源码目录不可用：${root}`, '执行 aitest source add 重新接入源码');
  }
  const index = buildSourceIndex(project, record);
  record.last_indexed_commit = index.commit;
  record.last_indexed_at = index.indexed_at;
  record.stack = detectStack(root);
  writeSourceRecord(project, record);
  saveProject(project);
  audit?.record({
    kind: 'source',
    action: 'source.index',
    effect: 'metadata',
    decision: 'allow',
    detail: `${name}@${index.commit}，记录 ${index.records.length} 条`,
  });
  return { index, source: record };
}

export function sourceTrace(source: SourceRecord, file: string, line: number): string {
  return `${source.name}@${sourceVersion(source)}:${file}:${line}`;
}

export function loadIndex(project: LoadedProject, name: string): SourceIndex | undefined {
  readSourceRecord(project, name);
  return readSourceIndex(project, name);
}