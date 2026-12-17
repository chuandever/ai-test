import path from 'node:path';
import type { Command } from 'commander';

import { packEvidence, scanEvidence } from '../core/evidence.js';
import { timestampId } from '../core/fsx.js';
import { emit, jsonMode, type CliContext } from './context.js';

export function registerEvidenceCommands(program: Command, context: CliContext): void {
  const evidence = program
    .command('evidence')
    .description('证据出口：脱敏扫描、清单与统一打包');

  evidence
    .command('scan')
    .description('扫描目录中的凭据模式；命中时列出文件与行号')
    .argument('<dir>', '要扫描的目录')
    .action((dir: string) => {
      const json = jsonMode(program);
      const result = scanEvidence(path.resolve(context.cwd, dir));
      const ok = result.hits.length === 0;
      if (!ok) {
        context.exitCode = 3;
      }
      emit(
        context,
        json,
        ok
          ? [`扫描通过：${result.files_scanned} 个文件，0 命中`]
          : [
              `扫描未通过：${result.files_scanned} 个文件，${result.hits.length} 处命中`,
              ...result.hits.map(
                (hit) => `  - ${hit.file}${hit.line > 0 ? `:${hit.line}` : ''} (${hit.kind})`,
              ),
            ],
        {
          status: ok ? 'ok' : 'failed',
          root: result.root,
          files_scanned: result.files_scanned,
          hits: result.hits,
        },
      );
    });

  evidence
    .command('pack')
    .description('把工具运行目录与独立的外部探针目录打成统一证据包（含清单与逐文件 sha256）')
    .argument('[runs...]', '一个或多个工具运行目录')
    .option('--probe-dir <dir>', '外部探针目录（单独目录，内容标为非工具产物）')
    .option('--out <file>', '输出 zip；默认 evidence-<时间戳>.zip')
    .action((runs: string[], options: Record<string, unknown>) => {
      const json = jsonMode(program);
      const probeDir =
        typeof options.probeDir === 'string' && options.probeDir.trim()
          ? path.resolve(context.cwd, options.probeDir)
          : undefined;
      const out =
        typeof options.out === 'string' && options.out.trim()
          ? path.resolve(context.cwd, options.out)
          : path.resolve(context.cwd, `${timestampId('evidence')}.zip`);
      const result = packEvidence({
        runs: runs.map((run) => path.resolve(context.cwd, run)),
        probeDir,
        out,
      });
      emit(
        context,
        json,
        [
          `证据包已生成：${result.zip}`,
          `文件数：${result.files}；清单：${result.manifest}`,
          ...(probeDir ? ['外部探针目录已单独收录，index 标注为非工具产物'] : []),
          ...result.warnings.map((warning) => `警告：${warning}`),
        ],
        {
          status: 'ok',
          zip: result.zip,
          files: result.files,
          manifest: result.manifest,
          index: result.index,
          warnings: result.warnings,
        },
      );
    });
}