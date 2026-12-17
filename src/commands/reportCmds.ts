import fs from 'node:fs';
import path from 'node:path';
import type { Command } from 'commander';

import { exists, readTextFile } from '../core/fsx.js';
import { listRuns, loadRun, renderReportMarkdown } from '../core/report.js';
import { emit, jsonMode, projectOf, type CliContext } from './context.js';
import { optionalEnum } from './options.js';

function asOptionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value : undefined;
}

export function registerReportCommands(program: Command, context: CliContext): void {
  const report = program.command('report').description('运行报告：列表、查看、导出');

  report
    .command('list')
    .description('列出最近的运行记录')
    .action(() => {
      const json = jsonMode(program);
      const project = projectOf(context, program);
      const runs = listRuns(project);
      emit(
        context,
        json,
        runs.length === 0
          ? ['还没有运行记录。先执行 aitest explore 或 aitest case run。']
          : runs.map(
              (run) =>
                `${run.run_id}  ${run.kind}/${run.status}  ${run.started_at}  ${run.dir}`,
            ),
        { runs },
      );
    });

  report
    .command('show')
    .description('查看运行报告（默认最近一次）')
    .argument('[run-id]', '运行 ID，可传前缀')
    .action((runId: string | undefined) => {
      const json = jsonMode(program);
      const project = projectOf(context, program);
      const loaded = loadRun(project, runId);
      if (json) {
        context.out(JSON.stringify(loaded.result, null, 2));
        return;
      }
      context.out(
        exists(loaded.reportFile)
          ? readTextFile(loaded.reportFile)
          : renderReportMarkdown(loaded.result),
      );
    });

  report
    .command('export')
    .description('导出运行报告（Markdown 或 JSON）')
    .argument('[run-id]', '运行 ID，可传前缀')
    .option('--format <format>', 'md 或 json，默认 md')
    .option('--out <file>', '输出文件；省略时打印到终端')
    .action((runId: string | undefined, options: Record<string, unknown>) => {
      const json = jsonMode(program);
      const format = optionalEnum(options.format, ['md', 'json'] as const, '--format') ?? 'md';
      const project = projectOf(context, program);
      const loaded = loadRun(project, runId);
      const content =
        format === 'json'
          ? `${JSON.stringify(loaded.result, null, 2)}\n`
          : exists(loaded.reportFile)
            ? readTextFile(loaded.reportFile)
            : renderReportMarkdown(loaded.result);
      const out = asOptionalString(options.out);
      if (!out) {
        context.out(content.trimEnd());
        return;
      }
      const target = path.resolve(context.cwd, out);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, content, 'utf8');
      emit(context, json, [`已导出报告：${target}`], {
        status: 'ok',
        path: target,
        format,
        run_id: loaded.result.run_id,
      });
    });
}