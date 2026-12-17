import fs from 'node:fs';
import path from 'node:path';
import type { Command } from 'commander';

import { errorMessage, usageError } from '../core/errors.js';
import {
  KnowledgeStore,
  isKnowledgeTypeName,
  knowledgeTypeList,
} from '../core/kb.js';
import { loadProject, saveProject } from '../core/project.js';
import { RegistryStore } from '../core/registry.js';
import { emit, jsonMode, projectOf, type CliContext } from './context.js';
import { optionalEnum, optionalPositiveInt } from './options.js';
import type {
  Confidence,
  KnowledgeEntry,
  KnowledgeSource,
  KnowledgeStatus,
  KnowledgeType,
} from '../types.js';

const STATUSES: KnowledgeStatus[] = ['confirmed', 'inferred', 'stale', 'conflicting', 'version_mismatch'];
const CONFIDENCES: Confidence[] = ['high', 'medium', 'low'];

function asOptionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value : undefined;
}

function collect(value: string, previous: string[]): string[] {
  return [...previous, value];
}

function parseType(value: unknown): KnowledgeType | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== 'string' || !isKnowledgeTypeName(value)) {
    throw usageError(`知识类型不合法：${String(value)}`, `可选：${knowledgeTypeList().join(', ')}`);
  }
  return value;
}

function parseStatus(value: unknown): KnowledgeStatus | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== 'string' || !STATUSES.includes(value as KnowledgeStatus)) {
    throw usageError(`知识状态不合法：${String(value)}`, `可选：${STATUSES.join(', ')}`);
  }
  return value as KnowledgeStatus;
}

function inferSource(locator: string): KnowledgeSource {
  if (/^https?:\/\//i.test(locator)) {
    return { kind: 'runtime', locator };
  }
  if (/^[A-Za-z0-9._-]+@[^:]+:.+:\d+$/.test(locator)) {
    return { kind: 'code', locator };
  }
  return { kind: 'doc', locator };
}

function entrySummary(entry: KnowledgeEntry): string {
  return `${entry.id}  [${entry.type}/${entry.status}/${entry.confidence}]  ${entry.title}`;
}

function humanEntry(entry: KnowledgeEntry): string[] {
  const lines = [
    `条目：${entry.title}`,
    `ID：${entry.id}`,
    `类型：${entry.type}，状态：${entry.status}，置信度：${entry.confidence}`,
  ];
  if (entry.version_ref) {
    lines.push(`版本：${entry.version_ref}`);
  }
  if (entry.tags.length > 0) {
    lines.push(`标签：${entry.tags.join(', ')}`);
  }
  if (entry.summary) {
    lines.push('', entry.summary);
  }
  lines.push('', '详情：', JSON.stringify(entry.details, null, 2));
  if (entry.sources.length > 0) {
    lines.push('', '来源：');
    for (const source of entry.sources) {
      lines.push(`- [${source.kind}] ${source.locator}`);
    }
  }
  if (entry.evidence.length > 0) {
    lines.push('', '证据：');
    for (const item of entry.evidence) {
      lines.push(`- [${item.kind}] ${item.path}（${item.captured_at}）`);
    }
  }
  return lines;
}

export function registerKbCommands(program: Command, context: CliContext): void {
  const kb = program.command('kb').description('知识库：列出、检索、查看、确认、导出');

  kb.command('list')
    .description('列出知识条目')
    .option('--type <type>', `类型：${knowledgeTypeList().join('/')}`)
    .option('--status <status>', `状态：${STATUSES.join('/')}`)
    .option('--tag <tag>', '按标签过滤')
    .option('--limit <n>', '最多返回条数，默认 20')
    .action((options: Record<string, unknown>) => {
      const json = jsonMode(program);
      const project = projectOf(context, program);
      const store = new KnowledgeStore(project);
      const entries = store.list({
        type: parseType(options.type),
        status: parseStatus(options.status),
        tag: asOptionalString(options.tag),
        limit: optionalPositiveInt(options.limit, '--limit') ?? 20,
      });
      emit(
        context,
        json,
        entries.length === 0
          ? ['没有符合条件的知识条目。先执行 aitest explore。']
          : entries.map(entrySummary),
        { entries },
      );
    });

  kb.command('search')
    .description('按关键词检索知识库；--all 时检索注册表中的全部项目')
    .argument('<query>', '关键词，可用空格分隔多个词')
    .option('--type <type>', '限定知识类型')
    .option('--status <status>', '限定状态')
    .option('--limit <n>', '全局最多返回条数，默认 20')
    .option('--all', '检索全部已登记项目', false)
    .action((query: string, options: Record<string, unknown>) => {
      const json = jsonMode(program);
      const limit = optionalPositiveInt(options.limit, '--limit') ?? 20;
      const type = parseType(options.type);
      const status = parseStatus(options.status);

      if (options.all === true) {
        const registry = new RegistryStore(context.home).load();
        const results: Array<{
          project: string;
          project_path: string;
          score: number;
          entry: KnowledgeEntry;
        }> = [];
        const skipped: Array<{ project: string; path: string; reason: string }> = [];
        const visited = new Set<string>();
        for (const entry of registry.projects) {
          const projectPath = path.resolve(entry.path);
          if (visited.has(projectPath)) {
            continue;
          }
          visited.add(projectPath);
          try {
            const loaded = loadProject(projectPath);
            const store = new KnowledgeStore(loaded);
            const found = store.search(query, { type, status, limit: 1_000_000 });
            for (const item of found) {
              results.push({
                project: loaded.data.identity.name,
                project_path: loaded.dir,
                score: item.score,
                entry: item.entry,
              });
            }
          } catch (error) {
            skipped.push({
              project: entry.name,
              path: entry.path,
              reason: errorMessage(error),
            });
          }
        }
        results.sort(
          (a, b) =>
            b.score - a.score ||
            a.project.localeCompare(b.project) ||
            b.entry.updated_at.localeCompare(a.entry.updated_at),
        );
        const limited = results.slice(0, limit);
        const lines =
          limited.length === 0
            ? [`未在已登记项目中找到匹配 "${query}" 的知识条目。`]
            : limited.map(
                (item) => `${item.project}  ${entrySummary(item.entry)}  score=${item.score}`,
              );
        for (const item of skipped) {
          lines.push(`跳过项目 ${item.project}（${item.path}）：${item.reason}`);
        }
        emit(context, json, lines, { query, limit, results: limited, skipped });
        return;
      }

      const project = projectOf(context, program);
      const store = new KnowledgeStore(project);
      const results = store.search(query, {
        type,
        status,
        limit,
      });
      emit(
        context,
        json,
        results.length === 0
          ? [`没有找到匹配 "${query}" 的知识条目。`]
          : results.map((item) => `${entrySummary(item.entry)}  score=${item.score}`),
        {
          query,
          results: results.map((item) => ({ score: item.score, entry: item.entry })),
        },
      );
    });

  kb.command('get')
    .description('查看一条知识条目（含来源、证据与详情）')
    .argument('<id>', '条目 ID，可传前缀')
    .action((id: string) => {
      const json = jsonMode(program);
      const project = projectOf(context, program);
      const store = new KnowledgeStore(project);
      const entry = store.require(id);
      emit(context, json, humanEntry(entry), entry);
    });

  kb.command('confirm')
    .description('人工确认一条知识，状态升级为 confirmed')
    .argument('<id>', '条目 ID')
    .option('--note <note>', '确认备注')
    .action((id: string, options: Record<string, unknown>) => {
      const json = jsonMode(program);
      const project = projectOf(context, program);
      const store = new KnowledgeStore(project);
      const entry = store.confirm(id, asOptionalString(options.note));
      store.refreshProjectCounts();
      saveProject(project);
      emit(
        context,
        json,
        [`已确认：${entry.title}`, `状态：${entry.status}，复核时间：${entry.last_verified}`],
        { status: 'ok', entry },
      );
    });

  kb.command('export')
    .description('导出知识库（Markdown 或 JSON）')
    .option('--format <format>', 'md 或 json，默认 md')
    .option('--out <file>', '输出文件；省略时打印到终端')
    .action((options: Record<string, unknown>) => {
      const json = jsonMode(program);
      const project = projectOf(context, program);
      const store = new KnowledgeStore(project);
      const format = optionalEnum(options.format, ['md', 'json'] as const, '--format') ?? 'md';
      const content =
        format === 'json'
          ? `${JSON.stringify(store.exportJson(), null, 2)}\n`
          : store.exportMarkdown();
      const out = asOptionalString(options.out);
      if (!out) {
        context.out(content.trimEnd());
        return;
      }
      const target = path.resolve(context.cwd, out);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, content, 'utf8');
      emit(context, json, [`已导出知识库：${target}`], {
        status: 'ok',
        path: target,
        format,
        entries: store.exportJson().length,
      });
    });

  kb.command('add')
    .description('写入一条知识（供宿主 AI 或人工补充）')
    .requiredOption('--type <type>', `类型：${knowledgeTypeList().join('/')}`)
    .requiredOption('--title <title>', '标题')
    .option('--id <id>', '指定条目 ID')
    .option('--summary <summary>', '一句话摘要')
    .option('--details <json>', '详情 JSON 对象')
    .option('--tag <tag>', '标签，可重复', collect, [])
    .option('--source <locator>', '来源：URL、文档路径或 name@commit:path:line', collect, [])
    .option('--status <status>', '状态，默认 inferred', 'inferred')
    .option('--confidence <confidence>', '置信度：high/medium/low', 'medium')
    .action((options: Record<string, unknown>) => {
      const json = jsonMode(program);
      const project = projectOf(context, program);
      const type = parseType(options.type);
      if (!type) {
        throw usageError('必须提供 --type');
      }
      const status = parseStatus(options.status) ?? 'inferred';
      const confidence = options.confidence as Confidence;
      if (!CONFIDENCES.includes(confidence)) {
        throw usageError(`置信度不合法：${String(options.confidence)}`, `可选：${CONFIDENCES.join(', ')}`);
      }
      let details: Record<string, unknown> = {};
      if (typeof options.details === 'string') {
        try {
          const parsed = JSON.parse(options.details) as unknown;
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            throw new Error('details 必须是 JSON 对象');
          }
          details = parsed as Record<string, unknown>;
        } catch (error) {
          throw usageError(`--details 不是合法 JSON 对象`, (error as Error).message);
        }
      }
      const store = new KnowledgeStore(project);
      const result = store.upsert({
        id: asOptionalString(options.id),
        type,
        title: String(options.title),
        summary: asOptionalString(options.summary),
        details,
        status,
        confidence,
        tags: options.tag as string[],
        sources: (options.source as string[]).map(inferSource),
      });
      store.refreshProjectCounts();
      saveProject(project);
      emit(
        context,
        json,
        [`已${result.created ? '新增' : '更新'}知识：${result.entry.title}`, `ID：${result.entry.id}`],
        { status: 'ok', created: result.created, entry: result.entry },
      );
    });
}