import fs from 'node:fs';
import path from 'node:path';

import { nowIso, readTextFile, walkFiles, writeJsonFile } from '../core/fsx.js';
import { analyzeGeneric, analyzeJsTs, isGenericSourceFile, isJsTsFile } from './jsAnalyzer.js';
import type { AnalyzerRecord } from './types.js';
import type { IndexRecord, LoadedProject, SourceIndex, SourceRecord } from '../types.js';

const MAX_FILES = 5000;
const MAX_RECORDS = 30000;

export function resolveSourceRoot(source: SourceRecord): string {
  return source.cache_path ?? source.locator;
}

export function sourceVersion(source: SourceRecord): string {
  if (source.commit) {
    return source.commit;
  }
  if (source.kind === 'local') {
    return `local-${(source.files_hash ?? 'unknown').slice(0, 8)}`;
  }
  return `zip-${(source.files_hash ?? 'unknown').slice(0, 8)}`;
}

export function detectStack(root: string, files?: string[]): string[] {
  const list = files ?? walkFiles(root).map((file) => file.relative);
  const stacks = new Set<string>();
  for (const file of list) {
    const base = path.basename(file);
    if (base === 'package.json' || base === 'tsconfig.json') {
      stacks.add(base === 'tsconfig.json' ? 'typescript' : 'javascript');
    }
    if (base.endsWith('.csproj') || base.endsWith('.sln')) {
      stacks.add('dotnet');
    }
    if (base === 'pom.xml' || base === 'build.gradle' || base === 'build.gradle.kts') {
      stacks.add('java');
    }
    if (base === 'requirements.txt' || base === 'pyproject.toml') {
      stacks.add('python');
    }
  }
  if (stacks.has('typescript')) {
    stacks.add('javascript');
  }
  return [...stacks].sort();
}

function looksBinary(text: string): boolean {
  return text.includes('\u0000');
}

export function buildSourceIndex(project: LoadedProject, source: SourceRecord): SourceIndex {
  const root = resolveSourceRoot(source);
  const version = sourceVersion(source);
  const files = walkFiles(root).slice(0, MAX_FILES);
  const records: IndexRecord[] = [];
  let scanned = 0;

  for (const file of files) {
    if (!isJsTsFile(file.relative) && !isGenericSourceFile(file.relative)) {
      continue;
    }
    if (/\.min\.(?:js|css)$/i.test(file.relative)) {
      continue;
    }
    let content: string;
    try {
      content = readTextFile(file.absolute);
    } catch {
      continue;
    }
    if (looksBinary(content)) {
      continue;
    }
    scanned += 1;
    const analyzed: AnalyzerRecord[] = isJsTsFile(file.relative)
      ? analyzeJsTs(content, file.relative)
      : analyzeGeneric(content, file.relative);
    for (const item of analyzed) {
      records.push({
        kind: item.kind,
        file: file.relative,
        line: item.line,
        value: item.value,
        detail: item.detail,
        ref: `${source.name}@${version}:${file.relative}:${item.line}`,
      });
      if (records.length >= MAX_RECORDS) {
        break;
      }
    }
    if (records.length >= MAX_RECORDS) {
      break;
    }
  }

  const summary: Record<string, number> = {};
  for (const record of records) {
    summary[record.kind] = (summary[record.kind] ?? 0) + 1;
  }

  const index: SourceIndex = {
    source: source.name,
    kind: source.kind,
    commit: version,
    indexed_at: nowIso(),
    files_scanned: scanned,
    records,
    summary,
  };
  const target = path.join(project.dir, 'sources', 'index', `${source.name}.json`);
  writeJsonFile(target, index);
  return index;
}

export function readSourceIndex(project: LoadedProject, name: string): SourceIndex | undefined {
  const file = path.join(project.dir, 'sources', 'index', `${name}.json`);
  if (!fs.existsSync(file)) {
    return undefined;
  }
  return JSON.parse(fs.readFileSync(file, 'utf8')) as SourceIndex;
}

export function summarizeIndex(index: SourceIndex, limit = 10): string[] {
  const lines = [
    `源码：${index.source} @ ${index.commit}`,
    `扫描文件：${index.files_scanned}`,
    `索引记录：${index.records.length}`,
  ];
  const kinds = Object.entries(index.summary).sort((a, b) => b[1] - a[1]);
  if (kinds.length > 0) {
    lines.push(`分类：${kinds.map(([kind, count]) => `${kind}=${count}`).join(', ')}`);
  }
  const routes = index.records.filter((record) => record.kind === 'route').slice(0, limit);
  if (routes.length > 0) {
    lines.push('', '路由（前几条）：');
    for (const route of routes) {
      lines.push(`- ${route.value}  ${route.ref}`);
    }
  }
  const apis = index.records.filter((record) => record.kind === 'api').slice(0, limit);
  if (apis.length > 0) {
    lines.push('', '接口调用点（前几条）：');
    for (const api of apis) {
      lines.push(`- ${api.detail ? `${api.detail.toUpperCase()} ` : ''}${api.value}  ${api.ref}`);
    }
  }
  return lines;
}