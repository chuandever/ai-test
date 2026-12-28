import { Command, CommanderError } from 'commander';

import { AitestError, errorMessage, exitCodeFor } from '../core/errors.js';
import { TOOL_VERSION } from '../core/version.js';
import { createContext, type CliContext, type CliContextOverrides } from './context.js';
import { registerProjectCommands } from './projectCmds.js';
import { registerSourceCommands } from './sourceCmds.js';
import { registerAuthCommands } from './authCmds.js';
import { registerExploreCommands } from './exploreCmd.js';
import { registerKbCommands } from './kbCmds.js';
import { registerAskCommands } from './askCmds.js';
import { registerReqCommands } from './reqCmds.js';
import { registerCaseCommands } from './caseCmds.js';
import { registerReportCommands } from './reportCmds.js';
import { registerEvidenceCommands } from './evidenceCmds.js';
import { registerCapabilityCommands } from './capabilityCmds.js';
import { registerWriteCommands } from './writeCmds.js';
import { registerApplyCommands } from './applyCmds.js';
import { registerBrainCommands } from './brainCmds.js';
import { registerTaskCommands } from './taskCmds.js';
import { registerKnowledgeCommands } from './knowledgeCmds.js';
import { registerEvalCommands } from './evalCmds.js';

export const VERSION = TOOL_VERSION;

const HELP_AFTER = `
常用流程：
  aitest init demo --base-url http://127.0.0.1:4173
  aitest source add --path ../my-app
  aitest source index
  aitest auth set --username-ref env:AITEST_USER --password-ref env:AITEST_PASSWORD
  aitest login
  aitest explore --module <模块名>
  aitest kb search "关键词" [--all]
  aitest init demo-b --template web-readonly
  aitest project validate
  aitest req add requirements/需求.md
  aitest case draft --req <需求ID> --out cases/context/<需求ID>.json
  aitest case validate cases/draft/<用例>.yaml
  aitest case confirm cases/draft/<用例>.yaml --by <确认人>
  aitest case run cases/confirmed/<用例>.yaml
  aitest case migrate cases/confirmed/<历史用例>.yaml
  aitest evidence pack iterations/<月>/runs/<run-id> --out evidence.zip
  aitest evidence scan iterations/<月>/runs/<run-id>
  aitest capability list
  aitest write policy set --status approved --allow-op data.seed --allow-env local --allow-scope data --approval-ref <授权引用>
  aitest apply run examples/demo-app/plans/items-write.yaml
  aitest report show
  aitest brain check --smoke

写操作默认拒绝；只有 write_policy 显式授权、能力声明了回读与清理/恢复的计划才会执行，并全程写入审计日志。
`;

export interface BuildProgramOptions {
  jsonErrors?: boolean;
}

export function buildProgram(context: CliContext, options: BuildProgramOptions = {}): Command {
  const program = new Command();
  program
    .name('aitest')
    .description(
      '通用 AI 网页测试工具：项目档案 + 知识库 + 源码索引 + 只读探索 + 需求→用例确认→执行 + 授权写能力',
    )
    .version(VERSION)
    .option('--json', '以 JSON 输出，便于宿主 AI 解析', false)
    .option('--project <name-or-path>', '指定项目（名称或目录）')
    .configureOutput({
      writeOut: (text) => context.out(text.replace(/\n$/, '')),
      writeErr: (text) => {
        if (!options.jsonErrors) {
          context.err(text.replace(/\n$/, ''));
        }
      },
    })
    .showHelpAfterError('执行 aitest --help 查看用法');

  registerProjectCommands(program, context);
  registerSourceCommands(program, context);
  registerAuthCommands(program, context);
  registerExploreCommands(program, context);
  registerKbCommands(program, context);
  registerAskCommands(program, context);
  registerReqCommands(program, context);
  registerCaseCommands(program, context);
  registerReportCommands(program, context);
  registerEvidenceCommands(program, context);
  registerCapabilityCommands(program, context);
  registerWriteCommands(program, context);
  registerApplyCommands(program, context);
  registerBrainCommands(program, context);
  registerTaskCommands(program, context);
  registerKnowledgeCommands(program, context);
  registerEvalCommands(program, context);

  program.addHelpText('after', HELP_AFTER);
  return program;
}

function applyExitOverride(command: Command): void {
  command.exitOverride();
  for (const child of command.commands) {
    applyExitOverride(child);
  }
}

export async function runCli(
  argv: string[],
  overrides: CliContextOverrides = {},
): Promise<number> {
  const context = createContext(overrides);
  const wantsJson = argv.includes('--json');
  const program = buildProgram(context, { jsonErrors: wantsJson });
  applyExitOverride(program);
  try {
    await program.parseAsync(argv, { from: 'user' });
    return context.exitCode;
  } catch (error) {
    if (error instanceof CommanderError) {
      if (
        error.code === 'commander.helpDisplayed' ||
        error.code === 'commander.help' ||
        error.code === 'commander.version'
      ) {
        return 0;
      }
      if (wantsJson) {
        context.out(
          JSON.stringify(
            {
              status: 'error',
              code: 'USAGE',
              message: error.message,
              hint: '执行 aitest --help 查看用法',
            },
            null,
            2,
          ),
        );
      }
      return 2;
    }
    if (error instanceof AitestError) {
      if (wantsJson) {
        context.out(
          JSON.stringify(
            {
              status: 'error',
              code: error.code,
              message: error.message,
              hint: error.hint ?? null,
              reason_code:
                typeof error.details?.reason_code === 'string' ? error.details.reason_code : null,
              details: error.details ?? null,
            },
            null,
            2,
          ),
        );
      } else {
        context.err(`错误：${error.message}`);
        if (error.hint) {
          context.err(`提示：${error.hint}`);
        }
      }
      return exitCodeFor(error);
    }
    if (wantsJson) {
      context.out(
        JSON.stringify(
          { status: 'error', code: 'INTERNAL', message: errorMessage(error) },
          null,
          2,
        ),
      );
    } else {
      context.err(`内部错误：${errorMessage(error)}`);
    }
    return 1;
  }
}