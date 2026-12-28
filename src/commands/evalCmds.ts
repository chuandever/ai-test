import path from 'node:path';
import type { Command } from 'commander';

import { V1Error } from '../contracts/errors.js';
import {
  defaultOptionalModuleLoader,
  requireOptionalExport,
  type OptionalModuleLoader,
} from '../orchestrator/stages.js';
import { jsonMode, projectOf, type CliContext } from './context.js';
import { optionalPositiveInt } from './options.js';
import { emitV1Error, emitV1Ok } from './v1Response.js';
import { buildWriteExecutionDeps } from './writeExecutionDeps.js';

type AnyOptions = Record<string, unknown>;

interface EvalRunParams {
  projectDir: string;
  suite: string;
  variant: 'clean' | 'seeded' | 'mixed';
  repeat: number;
  outDir?: string;
  baseline?: string;
  configPath?: string;
  now: Date;
}

interface EvalRunResult {
  exit_code?: number;
  hard_gate_failed?: boolean;
  report_path?: string;
  summary?: unknown;
  [key: string]: unknown;
}

function stringOption(options: AnyOptions, name: string): string | undefined {
  const value = options[name];
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}

type EvalRunner = (
  params: EvalRunParams,
  deps?: Record<string, unknown>,
) => Promise<EvalRunResult> | EvalRunResult;

async function resolveEvalRunner(loader: OptionalModuleLoader): Promise<EvalRunner> {
  let loaded: Record<string, unknown>;
  try {
    loaded = await loader('../eval/index.js');
  } catch (error) {
    throw new V1Error('FAILED', '评估模块（src/eval）尚未接入或加载失败', {
      reasonCode: 'internal_error',
      details: { cause: error instanceof Error ? error.message : String(error) },
    });
  }
  const candidate = loaded.runEvalSuite ?? loaded.runEval;
  if (typeof candidate !== 'function') {
    const first = await requireOptionalExport(loader, '../eval/index.js', 'runEvalSuite');
    return first as unknown as (params: EvalRunParams) => Promise<EvalRunResult> | EvalRunResult;
  }
  return candidate as EvalRunner;
}

export function registerEvalCommands(program: Command, context: CliContext): void {
  const evalCommand = program.command('eval').description('评估套件：运行夹具并产出评估报告');

  evalCommand
    .command('run')
    .description('运行评估套件并产出评估报告；任一硬门禁失败退出码 3')
    .option('--suite <dir>', '评估套件目录')
    .option('--variant <variant>', 'clean|seeded|mixed')
    .option('--repeat <n>', '每夹具重复次数，默认 1')
    .option('--config <path>', 'aitest.yaml 路径')
    .option('--out <dir>', '评估输出目录')
    .option('--baseline <report.json>', '基线报告路径')
    .action(async (options: AnyOptions) => {
      const json = jsonMode(program);
      try {
        const project = projectOf(context, program);
        const suite = stringOption(options, 'suite');
        if (!suite) {
          throw new V1Error('USAGE', '缺少必需参数 --suite', { reasonCode: 'invalid_argument' });
        }
        const variantRaw = stringOption(options, 'variant');
        if (variantRaw !== 'clean' && variantRaw !== 'seeded' && variantRaw !== 'mixed') {
          throw new V1Error('USAGE', `--variant 取值不合法：${variantRaw ?? ''}`, {
            reasonCode: 'invalid_argument',
            hint: '可选：clean / seeded / mixed',
          });
        }
        const repeat = optionalPositiveInt(options.repeat, '--repeat') ?? 1;
        const loader = context.orchestrator?.moduleLoader ?? defaultOptionalModuleLoader;
        const runner = await resolveEvalRunner(loader);
        const out = stringOption(options, 'out');
        const baseline = stringOption(options, 'baseline');
        const config = stringOption(options, 'config');
        const resolved = buildWriteExecutionDeps({
          project,
          base: context.orchestrator,
          env: context.env,
        });
        let result: unknown;
        try {
          result = await Promise.resolve(
            runner(
              {
                projectDir: project.dir,
                suite: path.resolve(context.cwd, suite),
                variant: variantRaw,
                repeat,
                ...(out ? { outDir: path.resolve(context.cwd, out) } : {}),
                ...(baseline ? { baseline: path.resolve(context.cwd, baseline) } : {}),
                ...(config ? { configPath: path.resolve(context.cwd, config) } : {}),
                now: new Date(),
              },
              { orchestrator: resolved.deps },
            ),
          );
        } finally {
          await resolved.dispose();
        }
        const raw: EvalRunResult =
          typeof result === 'object' && result !== null ? (result as EvalRunResult) : {};
        const reportPath = typeof raw.report_path === 'string' ? raw.report_path : null;
        const exitCode =
          typeof raw.exit_code === 'number'
            ? raw.exit_code
            : raw.hard_gate_failed === true
              ? 3
              : 0;
        if (exitCode === 3) {
          throw new V1Error('BLOCKED', '评估硬门禁未通过', {
            reasonCode: 'gate_failed',
            hint: '评估报告已落盘；按报告中的门禁项修复后重跑',
            details: {
              ...(reportPath ? { report_path: reportPath } : {}),
              summary: raw.summary ?? null,
            },
          });
        }
        emitV1Ok(
          context,
          json,
          'eval.run',
          { report_path: reportPath, summary: raw.summary ?? null },
          [
            `评估完成：variant=${variantRaw} repeat=${repeat}`,
            `报告：${reportPath ?? '未返回路径'}`,
          ],
        );
      } catch (error) {
        emitV1Error(context, json, 'eval.run', error);
      }
    });
}
