import fs from 'node:fs';
import path from 'node:path';

import YAML from 'yaml';

import { V1Error } from './errors.js';
import { loadSchema, validateWithSchema } from './loader.js';
import type { ConfigV1 } from './types.js';

function defaultConfigObject(): ConfigV1 {
  return {
    schema: 'aitest/config@1',
    brain: {
      backend: 'mock',
      agent_id: null,
      base_url: null,
      token_ref: null,
      model: null,
      prompt_version: 'brain.v1',
      timeout_ms: 120000,
      max_attempts: 3,
      budget: {
        max_calls_per_task: 12,
        max_tokens_per_task: 200000,
        max_cost_usd_per_task: 5,
        cost_per_1k_tokens_usd: null,
      },
    },
    orchestrator: {
      autonomy_default: 'L1',
      retry: { brain_attempts: 3, step_retries: 1, case_retries: 0 },
      budgets: { max_seconds_per_task: 3600, max_cases: 50, max_pages: 50, max_writes: 10 },
      gates: { expected_source_coverage: 1.0, expected_coverage: 1.0, evidence_completeness: 0.95 },
    },
    knowledge: { dir: 'knowledge/v1', verify_on_use: true, stale_after_days: 30 },
    delivery: { formats: ['json', 'markdown'], language: 'zh-CN' },
  };
}

export function defaultConfigV1(): ConfigV1 {
  return JSON.parse(JSON.stringify(defaultConfigObject())) as ConfigV1;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function mergeDefaults(base: unknown, override: unknown): unknown {
  if (isRecord(base) && isRecord(override)) {
    const merged: Record<string, unknown> = { ...base };
    for (const [key, value] of Object.entries(override)) {
      merged[key] = key in base ? mergeDefaults(base[key], value) : value;
    }
    return merged;
  }
  return override === undefined ? base : override;
}

interface SchemaLike {
  properties?: Record<string, unknown>;
  additionalProperties?: unknown;
}

function isSchemaLike(value: unknown): value is SchemaLike {
  return isRecord(value);
}

function effectiveProperties(schema: unknown): Map<string, unknown> {
  const result = new Map<string, unknown>();
  if (!isSchemaLike(schema) || !isRecord(schema.properties)) {
    return result;
  }
  for (const [key, value] of Object.entries(schema.properties)) {
    result.set(key, value);
  }
  return result;
}

function collectUnknownFields(
  schema: unknown,
  value: unknown,
  prefix: string,
  warnings: string[],
): void {
  if (!isRecord(value) || !isSchemaLike(schema)) {
    return;
  }
  const known = effectiveProperties(schema);
  if (known.size === 0) {
    return;
  }
  for (const [key, item] of Object.entries(value)) {
    const nextPath = prefix.length === 0 ? key : `${prefix}.${key}`;
    if (!known.has(key)) {
      if (schema.additionalProperties !== false) {
        warnings.push(`未知字段已忽略：${nextPath}`);
      }
      continue;
    }
    collectUnknownFields(known.get(key), item, nextPath, warnings);
  }
}

function checkBackendRequirements(config: Record<string, unknown>): void {
  const brain = config.brain;
  if (!isRecord(brain)) {
    return;
  }
  const backend = brain.backend;
  if (backend === 'multica-agent') {
    const agentId = brain.agent_id;
    if (
      agentId === undefined ||
      agentId === null ||
      (typeof agentId === 'string' && agentId.trim() === '')
    ) {
      throw new V1Error('CONFIG_MISSING_INPUT', 'backend=multica-agent 时必须在 aitest.yaml 配置 brain.agent_id', {
        reasonCode: 'brain_config_missing',
        hint: '在 aitest.yaml 写入部署方的 Brain agent id 后重试',
      });
    }
  }
  if (backend === 'http') {
    const baseUrl = brain.base_url;
    const tokenRef = brain.token_ref;
    if (
      baseUrl === undefined ||
      baseUrl === null ||
      (typeof baseUrl === 'string' && baseUrl.trim() === '')
    ) {
      throw new V1Error('CONFIG_MISSING_INPUT', 'backend=http 时必须在 aitest.yaml 配置 brain.base_url', {
        reasonCode: 'brain_config_missing',
        hint: '在 aitest.yaml 写入 Brain HTTP 端点地址后重试',
      });
    }
    if (
      tokenRef === undefined ||
      tokenRef === null ||
      (typeof tokenRef === 'string' && tokenRef.trim() === '')
    ) {
      throw new V1Error('CONFIG_MISSING_INPUT', 'backend=http 时必须在 aitest.yaml 配置 brain.token_ref', {
        reasonCode: 'brain_config_missing',
        hint: '通过 env:变量名 或 file:路径#键名 引用 Brain 令牌',
      });
    }
  }
  const tokenRef = brain.token_ref;
  if (
    typeof tokenRef === 'string' &&
    tokenRef.trim() !== '' &&
    !tokenRef.startsWith('env:') &&
    !tokenRef.startsWith('file:')
  ) {
    throw new V1Error('CONFIG', 'brain.token_ref 只允许 env:/file: 引用，拒绝明文凭据', {
      reasonCode: 'validation_failed',
      hint: '把令牌放进环境变量或只读文件，并在配置中写 env:变量名 或 file:路径#键名',
    });
  }
}

export interface LoadedConfigV1 {
  config: ConfigV1;
  warnings: string[];
  path: string | null;
  defaultsApplied: boolean;
}

export function parseConfigV1(raw: unknown): { config: ConfigV1; warnings: string[] } {
  if (raw === undefined || raw === null) {
    throw new V1Error('CONFIG', 'aitest.yaml 内容为空或格式不正确', {
      reasonCode: 'validation_failed',
    });
  }
  if (!isRecord(raw)) {
    throw new V1Error('CONFIG', 'aitest.yaml 顶层必须是对象', { reasonCode: 'validation_failed' });
  }
  const merged = mergeDefaults(defaultConfigV1(), raw) as Record<string, unknown>;
  checkBackendRequirements(merged);
  const schema = validateWithSchema('config', merged);
  if (!schema.valid) {
    throw new V1Error('CONFIG', 'aitest.yaml 不符合 aitest/config@1 约束', {
      reasonCode: 'schema_invalid',
      details: { errors: schema.errors },
    });
  }
  const warnings: string[] = [];
  const configSchema = loadSchema('config');
  collectUnknownFields(configSchema, raw, '', warnings);
  return { config: merged as unknown as ConfigV1, warnings: Array.from(new Set(warnings)) };
}

export function loadConfigV1(projectDir: string): LoadedConfigV1 {
  const file = path.join(projectDir, 'aitest.yaml');
  if (!fs.existsSync(file)) {
    return { config: defaultConfigV1(), warnings: [], path: null, defaultsApplied: true };
  }
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    throw new V1Error('CONFIG', `无法读取 aitest.yaml：${file}`, {
      reasonCode: 'validation_failed',
      details: { cause: (error as Error).message },
    });
  }
  let parsed: unknown;
  try {
    parsed = YAML.parse(text);
  } catch (error) {
    throw new V1Error('CONFIG', `aitest.yaml 解析失败：${file}`, {
      reasonCode: 'validation_failed',
      details: { cause: (error as Error).message },
    });
  }
  const { config, warnings } = parseConfigV1(parsed);
  return { config, warnings, path: file, defaultsApplied: false };
}
