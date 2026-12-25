import type { Command } from 'commander';

import { findProjectRoot } from '../core/project.js';
import { redactDeep } from '../core/redact.js';
import {
  CLI_RESPONSE_SCHEMA,
  CONTRACT_VERSION,
  SCHEMA_IDS,
} from '../contracts/constants.js';
import { loadConfigV1 } from '../contracts/config.js';
import { V1Error, toV1Error } from '../contracts/errors.js';
import { exitCodeForErrorCode } from '../contracts/errorRegistry.js';
import type { BrainBackendInfo, CliResponse } from '../contracts/types.js';
import {
  buildBrainRequest,
  createBrainAdapter,
  isInstructionsGeneric,
  loadBrainPrompt,
  validateBrainResponse,
} from '../brain/index.js';
import { globalsOf, jsonMode, projectOf, type CliContext } from './context.js';

const COMMAND_NAME = 'brain.check';

interface BrainCheckData {
  backend: BrainBackendInfo['backend'];
  model: string | null;
  agent_id: string | null;
  prompt_version: string;
  contract_version: string;
  reachable: boolean | null;
  instructions_generic?: boolean;
  schema_check?: { passed: boolean; errors: Array<{ path: string; code: string; message: string }> };
  latency_ms?: number;
  warnings?: string[];
}

function resolveBaseDir(context: CliContext, program: Command): string {
  if (globalsOf(program).project !== undefined) {
    return projectOf(context, program).dir;
  }
  return findProjectRoot(context.cwd) ?? context.cwd;
}

function withWarnings(data: BrainCheckData, warnings: string[]): BrainCheckData {
  return warnings.length > 0 ? { ...data, warnings } : data;
}

function emitOk(context: CliContext, json: boolean, data: BrainCheckData, lines: string[]): void {
  if (!json) {
    for (const line of lines) {
      context.out(line);
    }
    return;
  }
  const payload: CliResponse<BrainCheckData> = {
    schema: CLI_RESPONSE_SCHEMA,
    status: 'ok',
    command: COMMAND_NAME,
    data,
  };
  context.out(JSON.stringify(redactDeep(payload), null, 2));
}

function emitError(context: CliContext, json: boolean, error: unknown): void {
  const v1 = toV1Error(error);
  context.exitCode = exitCodeForErrorCode(v1.code);
  if (json) {
    const payload: CliResponse = {
      schema: CLI_RESPONSE_SCHEMA,
      status: 'error',
      command: COMMAND_NAME,
      error: {
        code: v1.code,
        reason_code: v1.reasonCode ?? null,
        message: v1.message,
        hint: v1.hint ?? null,
        details: (v1.details as Record<string, unknown> | undefined) ?? null,
        retryable: v1.retryable,
      },
    };
    context.out(JSON.stringify(redactDeep(payload), null, 2));
    return;
  }
  context.err(`错误[${v1.code}${v1.reasonCode ? `/${v1.reasonCode}` : ''}]：${v1.message}`);
  if (v1.hint) {
    context.err(`提示：${v1.hint}`);
  }
}

export function registerBrainCommands(program: Command, context: CliContext): void {
  const brain = program.command('brain').description('Brain 适配器：配置校验与冒烟');

  brain
    .command('check')
    .description('校验 Brain 配置、凭据引用与 prompt 文件；--smoke 发送最小 understand 请求')
    .option('--smoke', '发送最小 understand 请求并校验响应 Schema', false)
    .action(async (options: Record<string, unknown>) => {
      const json = jsonMode(program);
      const smoke = options.smoke === true;
      try {
        const baseDir = resolveBaseDir(context, program);
        const loaded = loadConfigV1(baseDir);
        const config = loaded.config;
        const prompt = loadBrainPrompt(config.brain.prompt_version);
        if (!isInstructionsGeneric(prompt.content)) {
          throw new V1Error('CONFIG', 'Brain 通用指令出现项目/环境绑定内容', {
            reasonCode: 'validation_failed',
            hint: '通用指令只能包含通用规则与输出协议，不得写入项目、团队、环境或凭据信息',
          });
        }
        const adapter = createBrainAdapter(config.brain, {
          baseDir,
          env: context.env,
        });
        const info = adapter.describe();
        if (!smoke) {
          const data = withWarnings(
            {
              backend: info.backend,
              model: info.model,
              agent_id: info.agent_id,
              prompt_version: info.prompt_version,
              contract_version: CONTRACT_VERSION,
              reachable: null,
            },
            loaded.warnings,
          );
          emitOk(context, json, data, [
            `Brain 配置校验通过：backend=${data.backend} model=${data.model ?? 'default'} agent_id=${data.agent_id ?? '-'} prompt_version=${data.prompt_version} contract=${data.contract_version} reachable=未探测`,
            ...loaded.warnings,
          ]);
          return;
        }
        const request = buildBrainRequest({
          task: 'understand',
          context: {},
          untrusted_materials: [],
          output: {
            schema_id: `${SCHEMA_IDS.brainResponse}#understand`,
            json_schema: {
              type: 'object',
              required: ['system_model', 'gaps', 'questions', 'navigation_recipes'],
            },
          },
          prompt_version: config.brain.prompt_version,
          language: config.delivery.language,
        });
        const started = Date.now();
        const response = await adapter.invoke(request);
        const latencyMs = Date.now() - started;
        const validation = validateBrainResponse(response, request);
        const data = withWarnings(
          {
            backend: info.backend,
            model: response.usage?.model ?? info.model,
            agent_id: info.agent_id,
            prompt_version: info.prompt_version,
            contract_version: CONTRACT_VERSION,
            instructions_generic: true,
            schema_check: { passed: validation.valid, errors: validation.errors },
            reachable: true,
            latency_ms: latencyMs,
          },
          loaded.warnings,
        );
        if (!validation.valid) {
          context.exitCode = 1;
        }
        emitOk(context, json, data, [
          `Brain 冒烟${validation.valid ? '通过' : '未通过'}：backend=${data.backend} model=${data.model ?? 'default'} prompt_version=${data.prompt_version} schema_check=${validation.valid ? 'passed' : 'failed'} instructions_generic=true latency_ms=${latencyMs}`,
          ...loaded.warnings,
        ]);
      } catch (error) {
        emitError(context, json, error);
      }
    });
}
