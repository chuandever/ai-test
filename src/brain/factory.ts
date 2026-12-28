import { AitestError } from '../core/errors.js';
import { resolveSecretRef } from '../core/secrets.js';
import { V1Error, toV1Error } from '../contracts/errors.js';
import type { BrainAdapter, BrainBackend, BrainConfigV1 } from '../contracts/types.js';
import { createBudgetFromConfig, type BrainBudget } from './budget.js';
import { loadBrainPrompt } from './prompt.js';
import type { BrainCallRecorder } from './recorder.js';
import { MockBrainAdapter } from './backends/mock.js';
import { HttpBrainAdapter } from './backends/http.js';
import { MulticaAgentBridgeAdapter } from './backends/multicaAgent.js';

export interface BridgeLaunchOptions {
  command?: string | string[];
  args?: string[];
  cwd?: string;
  env?: NodeJS.ProcessEnv;
}

export interface CreateBrainAdapterOptions {
  baseDir?: string;
  env?: NodeJS.ProcessEnv;
  recorder?: BrainCallRecorder;
  budget?: BrainBudget;
  sleep?: (ms: number) => Promise<void>;
  retryBaseDelayMs?: number;
  now?: () => Date;
  bridge?: BridgeLaunchOptions;
  connectTimeoutMs?: number;
}

export function resolveHttpToken(
  tokenRef: string,
  options: { baseDir: string; env: NodeJS.ProcessEnv },
): string {
  try {
    const resolved = resolveSecretRef(tokenRef, {
      env: options.env,
      baseDir: options.baseDir,
    });
    if (resolved.trim() === '') {
      throw new V1Error('CONFIG_MISSING_INPUT', 'Brain 凭据引用解析为空', {
        reasonCode: 'credentials_missing',
      });
    }
    return resolved;
  } catch (error) {
    if (error instanceof V1Error) {
      throw error;
    }
    if (error instanceof AitestError) {
      const converted = toV1Error(error);
      if (converted.code === 'CONFIG_MISSING_INPUT') {
        throw new V1Error('CONFIG_MISSING_INPUT', converted.message, {
          reasonCode: 'credentials_missing',
          hint: converted.hint,
          details: converted.details,
        });
      }
      if (converted.code === 'USAGE') {
        throw new V1Error('CONFIG', converted.message, {
          reasonCode: 'validation_failed',
          hint: converted.hint,
          details: converted.details,
        });
      }
      throw converted;
    }
    throw toV1Error(error);
  }
}

export function brainBackendOf(config: BrainConfigV1): BrainBackend {
  return config.backend;
}

export function createBrainAdapter(
  config: BrainConfigV1,
  options: CreateBrainAdapterOptions = {},
): BrainAdapter {
  const baseDir = options.baseDir ?? process.cwd();
  const env = options.env ?? process.env;
  const prompt = loadBrainPrompt(config.prompt_version);
  const budget = options.budget ?? createBudgetFromConfig(config.budget);
  const common = {
    timeoutMs: config.timeout_ms,
    maxAttempts: config.max_attempts,
    budget,
    recorder: options.recorder,
    sleep: options.sleep,
    retryBaseDelayMs: options.retryBaseDelayMs,
    now: options.now,
    prompt,
  };
  switch (config.backend) {
    case 'mock':
      return new MockBrainAdapter({
        ...common,
        model: config.model ?? undefined,
        promptVersion: config.prompt_version,
      });
    case 'http': {
      if (
        typeof config.base_url !== 'string' ||
        config.base_url.trim() === '' ||
        typeof config.token_ref !== 'string' ||
        config.token_ref.trim() === ''
      ) {
        throw new V1Error('CONFIG_MISSING_INPUT', 'backend=http 需要 brain.base_url 与 brain.token_ref', {
          reasonCode: 'brain_config_missing',
        });
      }
      const token = resolveHttpToken(config.token_ref, { baseDir, env });
      return new HttpBrainAdapter({
        ...common,
        baseUrl: config.base_url,
        token,
        tokenRef: config.token_ref,
        model: config.model,
        promptVersion: config.prompt_version,
        connectTimeoutMs: options.connectTimeoutMs,
      });
    }
    case 'multica-agent': {
      if (typeof config.agent_id !== 'string' || config.agent_id.trim() === '') {
        throw new V1Error('CONFIG_MISSING_INPUT', 'backend=multica-agent 时必须在 aitest.yaml 配置 brain.agent_id', {
          reasonCode: 'brain_config_missing',
        });
      }
      return new MulticaAgentBridgeAdapter({
        ...common,
        agentId: config.agent_id,
        command: options.bridge?.command ?? env.AITEST_BRAIN_BRIDGE_CMD,
        args: options.bridge?.args,
        cwd: options.bridge?.cwd,
        env: { ...env, ...(options.bridge?.env ?? {}) },
        model: config.model,
        promptVersion: config.prompt_version,
      });
    }
    default: {
      const unsupported: never = config.backend;
      throw new V1Error('CONFIG', `不支持的 Brain 后端：${String(unsupported)}`, {
        reasonCode: 'validation_failed',
      });
    }
  }
}
