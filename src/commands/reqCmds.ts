import path from 'node:path';
import type { Command } from 'commander';

import { usageError } from '../core/errors.js';
import {
  addRequirement,
  listRequirements,
  loadRequirements,
  requireRequirement,
  requirementSummary,
} from '../core/requirements.js';
import { emit, jsonMode, projectOf, type CliContext } from './context.js';

function splitTags(value: unknown): string[] {
  if (typeof value !== 'string') {
    return [];
  }
  return value
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

export function registerReqCommands(program: Command, context: CliContext): void {
  const req = program.command('req').description('需求条目：导入、列出、查看');

  req
    .command('add')
    .description('导入需求原文（md/txt）或内联文本，生成带 ID、来源与版本的需求条目')
    .argument('[file]', '需求文件路径（支持 .md / .markdown / .txt）')
    .option('--id <id>', '需求 ID；省略时按标题生成')
    .option('--title <title>', '需求标题；省略时取首个标题或首行')
    .option('--tag <tags>', '标签，多个用逗号分隔')
    .option('--text <text>', '直接传入需求正文（与文件二选一，便于脚本调用）')
    .action((file: string | undefined, options: Record<string, unknown>) => {
      const json = jsonMode(program);
      const project = projectOf(context, program);
      const text = typeof options.text === 'string' ? options.text : undefined;
      if (!file && text === undefined) {
        throw usageError('缺少需求文件', '传入文件路径，或用 --text 提供正文');
      }
      const result = addRequirement({
        project,
        file: file ? path.resolve(context.cwd, file) : undefined,
        content: text,
        id: typeof options.id === 'string' ? options.id : undefined,
        title: typeof options.title === 'string' ? options.title : undefined,
        tags: splitTags(options.tag),
      });
      const summary = requirementSummary(result.entry);
      emit(
        context,
        json,
        [
          `${result.created ? '已导入需求' : '已更新需求'}：${summary.id}（v${summary.version}）`,
          `标题：${summary.title}`,
          `来源：${summary.source}`,
          `内容长度：${result.entry.content.length} 字符`,
          '',
          '下一步：aitest case draft --req ' + summary.id,
        ],
        {
          status: 'ok',
          created: result.created,
          previous_version: result.previous_version ?? null,
          requirement: summary,
          content_chars: result.entry.content.length,
        },
      );
    });

  req
    .command('list')
    .description('列出声明的需求条目')
    .action(() => {
      const json = jsonMode(program);
      const project = projectOf(context, program);
      const loaded = loadRequirements(project);
      const entries = listRequirements(project).map(requirementSummary);
      emit(
        context,
        json,
        entries.length === 0
          ? ['还没有需求条目。执行 aitest req add <file> 导入。']
          : entries.map(
              (entry) =>
                `${entry.id}  v${entry.version}  ${entry.title}  ← ${entry.source}`,
            ),
        { requirements: entries, errors: loaded.errors },
      );
      if (loaded.errors.length > 0) {
        context.err(`警告：${loaded.errors.length} 个需求文件无法解析`);
      }
    });

  req
    .command('show')
    .description('查看需求正文与来源、版本历史')
    .argument('<id>', '需求 ID（支持唯一前缀）')
    .action((id: string) => {
      const json = jsonMode(program);
      const project = projectOf(context, program);
      const entry = requireRequirement(project, id);
      if (json) {
        context.out(JSON.stringify(entry, null, 2));
        return;
      }
      context.out(`# ${entry.title}`);
      context.out('');
      context.out(`- ID：${entry.id}`);
      context.out(`- 版本：v${entry.version}`);
      context.out(`- 来源：${entry.source.locator}`);
      context.out(`- 内容哈希：${entry.source.sha256}`);
      context.out(`- 导入时间：${entry.source.captured_at}`);
      if (entry.tags.length > 0) {
        context.out(`- 标签：${entry.tags.join(', ')}`);
      }
      context.out(`- 历史版本：${entry.history.length}`);
      for (const item of entry.history) {
        context.out(
          `  - v${item.version}  ${item.sha256}  来源 ${item.source_locator}  导入 ${item.imported_at}`,
        );
      }
      if (entry.history.length > 0) {
        context.out('  （历史仅保留版本元数据，旧正文不随版本保存，不能按版本回溯正文）');
      }
      context.out('');
      context.out(entry.content.trimEnd());
    });
}