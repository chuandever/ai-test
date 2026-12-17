import type { Command } from 'commander';

import { usageError } from '../core/errors.js';
import {
  addSource,
  indexSource,
  listSourceRecords,
  syncSource,
  type AddSourceInput,
} from '../core/sources.js';
import { summarizeIndex } from '../indexer/indexer.js';
import { emit, jsonMode, projectOf, type CliContext } from './context.js';

function asOptionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

export function registerSourceCommands(program: Command, context: CliContext): void {
  const source = program.command('source').description('源码接入：Git 地址、本地路径、压缩包');

  source
    .command('add')
    .description('接入一份源码（只记录引用与提交号，不把仓库副本放进项目目录）')
    .option('--git <url>', 'Git 仓库地址')
    .option('--path <dir>', '本地源码目录')
    .option('--zip <file>', '源码压缩包')
    .option('--name <name>', '源码名称（默认取仓库或目录名）')
    .option('--ref <ref>', 'Git 分支、tag 或提交号')
    .action((options: Record<string, unknown>) => {
      const json = jsonMode(program);
      const project = projectOf(context, program);
      const git = asOptionalString(options.git);
      const localPath = asOptionalString(options.path);
      const zip = asOptionalString(options.zip);
      const provided = [git, localPath, zip].filter(Boolean);
      if (provided.length !== 1) {
        throw usageError(
          '必须且只能指定 --git、--path、--zip 之一',
          '示例：aitest source add --git https://example.com/repo.git --ref main',
        );
      }
      let input: AddSourceInput;
      if (git) {
        input = {
          kind: 'git',
          locator: git,
          name: asOptionalString(options.name),
          ref: asOptionalString(options.ref),
        };
      } else if (localPath) {
        input = {
          kind: 'local',
          locator: localPath,
          name: asOptionalString(options.name),
        };
      } else {
        input = {
          kind: 'zip',
          locator: zip as string,
          name: asOptionalString(options.name),
        };
      }
      const record = addSource(project, input, {
        home: context.home,
        cwd: context.cwd,
      });
      emit(
        context,
        json,
        [
          `已接入源码：${record.name}（${record.kind}）`,
          `位置：${record.locator}`,
          `提交/版本：${record.commit ?? '未知'}`,
          `技术栈：${record.stack.join(', ') || '未识别'}`,
          record.cache_path && record.kind !== 'local' ? `缓存：${record.cache_path}` : '',
          '',
          `下一步：aitest source index ${record.name}`,
        ].filter((line) => line !== ''),
        { status: 'ok', source: record },
      );
    });

  source
    .command('list')
    .description('列出已接入的源码')
    .action(() => {
      const json = jsonMode(program);
      const project = projectOf(context, program);
      const records = listSourceRecords(project);
      emit(
        context,
        json,
        records.length === 0
          ? ['还没有接入源码。执行 aitest source add --git/--path/--zip。']
          : records.map(
              (record) =>
                `${record.name}  ${record.kind}  ${record.commit ?? '未索引'}  ${record.locator}${
                  record.last_indexed_at ? `（索引于 ${record.last_indexed_at}）` : ''
                }`,
            ),
        { sources: records },
      );
    });

  source
    .command('sync')
    .description('检查源码版本变化，标记受影响的知识条目为可能过期')
    .argument('[name]', '源码名称；省略时同步全部')
    .action((name: string | undefined) => {
      const json = jsonMode(program);
      const project = projectOf(context, program);
      const targets = name
        ? [name]
        : listSourceRecords(project).map((record) => record.name);
      if (targets.length === 0) {
        emit(context, json, ['还没有接入源码。'], { status: 'ok', results: [] });
        return;
      }
      const results = targets.map((target) => syncSource(project, target));
      const lines: string[] = [];
      for (const result of results) {
        lines.push(
          `${result.name}：${result.changed ? '有变化' : '无变化'}  ${result.previous} → ${result.current}`,
        );
        if (result.changedFiles) {
          lines.push(`  变更文件：${result.changedFiles.length} 个`);
        }
        if (result.detail) {
          lines.push(`  ${result.detail}`);
        }
        if (result.staleCount > 0) {
          lines.push(`  标记为可能过期的知识：${result.staleCount} 条`);
        }
      }
      emit(context, json, lines, { status: 'ok', results });
    });

  source
    .command('index')
    .description('静态索引 JS/TS 路由、接口调用、字段校验与权限码（其他语言通用索引兜底）')
    .argument('[name]', '源码名称；省略时索引全部')
    .action((name: string | undefined) => {
      const json = jsonMode(program);
      const project = projectOf(context, program);
      const targets = name
        ? [name]
        : listSourceRecords(project).map((record) => record.name);
      if (targets.length === 0) {
        emit(context, json, ['还没有接入源码。'], { status: 'ok', results: [] });
        return;
      }
      const results = targets.map((target) => indexSource(project, target));
      const lines: string[] = [];
      for (const result of results) {
        lines.push(...summarizeIndex(result.index), '');
      }
      emit(context, json, lines, {
        status: 'ok',
        results: results.map((result) => ({
          source: result.index.source,
          commit: result.index.commit,
          files_scanned: result.index.files_scanned,
          records: result.index.records.length,
          summary: result.index.summary,
        })),
      });
    });
}