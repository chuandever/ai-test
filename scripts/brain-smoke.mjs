#!/usr/bin/env node
// 大脑冒烟：使用导出的 agent 模型与提示词发起真实调用，校验输出 schema 并落证据。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { HttpBrainClient, loadAgentProfile } from '../dist/core/brain.js';
import { validateJsonSchema } from '../dist/core/brainSchema.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SMOKE_TASKS = ['understand', 'design'];

function usage() {
  console.log(`用法：node scripts/brain-smoke.mjs [选项]

选项：
  --task <understand|design>      要冒烟的任务；可重复，默认 understand 与 design
  --profile <file>                导出的 agent 档案（默认 examples/brain/agent-profile.json）
  --out <file>                    证据输出路径（默认 logs/brain-smoke/evidence-<时间>.json）
  --endpoint <url>                Anthropic 兼容端点；默认读取 ANTHROPIC_BASE_URL
  --api-key-file <file>           只读凭据文件；也可用 AITEST_BRAIN_API_KEY 环境变量
  --timeout-ms <n>                单次调用超时（默认 180000）
  --max-retries <n>               失败重试次数（默认 2）
  --max-tokens <n>                单次输出上限（默认 16384）
  --forbidden-marker <text>       指令扫描额外标记；可重复，也可用 AITEST_BRAIN_FORBIDDEN_MARKERS 逗号分隔

环境变量：
  ANTHROPIC_BASE_URL / AITEST_BRAIN_ENDPOINT   模型端点根路径
  AITEST_BRAIN_API_KEY                          模型凭据（优先于 AITEST_BRAIN_API_KEY_FILE）
  AITEST_BRAIN_API_KEY_FILE                     只读凭据文件路径`);
}

function parseArgs(argv) {
  const options = {
    tasks: [],
    profile: path.join(root, 'examples/brain/agent-profile.json'),
    out: '',
    endpoint: process.env.AITEST_BRAIN_ENDPOINT ?? process.env.ANTHROPIC_BASE_URL ?? '',
    apiKey: process.env.AITEST_BRAIN_API_KEY ?? '',
    apiKeyFile: process.env.AITEST_BRAIN_API_KEY_FILE ?? '',
    timeoutMs: 180_000,
    maxRetries: 2,
    maxTokens: 16_384,
    markers: (process.env.AITEST_BRAIN_FORBIDDEN_MARKERS ?? '')
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean),
  };
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === '--task') {
      options.tasks.push(argv[++index] ?? '');
    } else if (token === '--profile') {
      options.profile = path.resolve(argv[++index] ?? '');
    } else if (token === '--out') {
      options.out = path.resolve(argv[++index] ?? '');
    } else if (token === '--endpoint') {
      options.endpoint = argv[++index] ?? '';
    } else if (token === '--api-key-file') {
      options.apiKeyFile = path.resolve(argv[++index] ?? '');
    } else if (token === '--timeout-ms') {
      options.timeoutMs = Number.parseInt(argv[++index] ?? '', 10);
    } else if (token === '--max-retries') {
      options.maxRetries = Number.parseInt(argv[++index] ?? '', 10);
    } else if (token === '--max-tokens') {
      options.maxTokens = Number.parseInt(argv[++index] ?? '', 10);
    } else if (token === '--forbidden-marker') {
      const marker = (argv[++index] ?? '').trim();
      if (marker) {
        options.markers.push(marker);
      }
    } else if (token === '--help' || token === '-h') {
      usage();
      process.exit(0);
    } else {
      throw new Error(`未知参数：${token}`);
    }
  }
  if (options.tasks.length === 0) {
    options.tasks = [...SMOKE_TASKS];
  }
  for (const task of options.tasks) {
    if (!SMOKE_TASKS.includes(task)) {
      throw new Error(`冒烟仅内置 ${SMOKE_TASKS.join(' / ')}；收到：${task}`);
    }
  }
  return options;
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function scanInstructions(instructions, markers) {
  const patterns = [
    { label: 'issue-id', regex: /\b(?:AE|MUL|POC4C|TASK)-\d+\b/gi },
    {
      label: 'internal-ip',
      regex: /\b(?:10\.\d{1,3}|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}\b/g,
    },
    { label: 'credential', regex: /\b(?:mat_|sk-)[A-Za-z0-9_-]{8,}\b/g },
    { label: 'email', regex: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g },
    { label: 'url', regex: /https?:\/\/[^\s)]+/gi },
  ];
  for (const marker of markers) {
    patterns.push({ label: 'marker', regex: new RegExp(escapeRegExp(marker), 'gi') });
  }
  const hits = [];
  for (const { label, regex } of patterns) {
    const matches = [...new Set([...instructions.matchAll(regex)].map((match) => match[0]))];
    if (matches.length > 0) {
      hits.push({ label, matches });
    }
  }
  return { clean: hits.length === 0, hits, markers_checked: markers.length };
}

function loadApiKey(options) {
  if (options.apiKey.trim() !== '') {
    return options.apiKey.trim();
  }
  if (options.apiKeyFile !== '') {
    return fs.readFileSync(options.apiKeyFile, 'utf8').trim();
  }
  throw new Error(
    '缺少模型凭据：设置 AITEST_BRAIN_API_KEY 或通过 --api-key-file / AITEST_BRAIN_API_KEY_FILE 提供只读密钥文件。',
  );
}

function defaultOutPath() {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  return path.join(root, 'logs/brain-smoke', `evidence-${stamp}.json`);
}

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.endpoint.trim() === '') {
    throw new Error('缺少模型端点：设置 ANTHROPIC_BASE_URL 或传 --endpoint。');
  }
  const apiKey = loadApiKey(options);
  const profile = loadAgentProfile(options.profile);
  const instructionScan = scanInstructions(profile.instructions, options.markers);
  const evidence = {
    run_at: new Date().toISOString(),
    node_version: process.version,
    endpoint_kind: 'anthropic-messages',
    agent: {
      agent_id: profile.agentId ?? null,
      name: profile.name ?? null,
      model: profile.model,
      instructions_chars: profile.instructions.length,
      instructions_sha256: crypto
        .createHash('sha256')
        .update(profile.instructions)
        .digest('hex'),
      instruction_scan: instructionScan,
    },
    calls: [],
    summary: {
      tasks: [],
      instructions_clean: instructionScan.clean,
      all_valid: false,
    },
  };

  if (instructionScan.clean) {
    const client = new HttpBrainClient({
      endpoint: options.endpoint,
      apiKey,
      model: profile.model,
      instructions: profile.instructions,
      timeoutMs: options.timeoutMs,
      maxRetries: options.maxRetries,
      maxTokens: options.maxTokens,
    });
    for (const task of options.tasks) {
      const schemaPath = path.join(root, 'examples/brain/schemas', `${task}.schema.json`);
      const contextPath = path.join(root, 'examples/brain/fixtures', `${task}.context.json`);
      const schema = readJson(schemaPath);
      const context = readJson(contextPath);
      const request = { task, schema, context };
      try {
        const response = await client.call(request);
        const validationErrors = validateJsonSchema(schema, response.output);
        evidence.calls.push({
          task,
          request,
          response: {
            model: response.model,
            attempts: response.attempts,
            duration_ms: response.durationMs,
            usage: response.usage ?? null,
            raw_text: response.rawText,
          },
          validation: { valid: validationErrors.length === 0, errors: validationErrors },
        });
      } catch (error) {
        evidence.calls.push({
          task,
          request,
          error: {
            name: error instanceof Error ? error.name : typeof error,
            code: error?.code ?? null,
            message: error instanceof Error ? error.message : String(error),
            hint: error?.hint ?? null,
            details: error?.details ?? null,
          },
          validation: { valid: false, errors: [] },
        });
      }
    }
  }

  evidence.summary.tasks = evidence.calls.map((item) => item.task);
  evidence.summary.all_valid =
    instructionScan.clean &&
    evidence.calls.length === options.tasks.length &&
    evidence.calls.every((item) => item.validation.valid);
  evidence.summary.all_passed = evidence.summary.all_valid;

  const outPath = options.out || defaultOutPath();
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, `${JSON.stringify(evidence, null, 2)}\n`, 'utf8');

  console.log(`agent=${profile.name ?? 'unknown'} model=${profile.model}`);
  console.log(
    `指令扫描：${instructionScan.clean ? '干净（0 命中）' : `命中 ${instructionScan.hits.length} 类`}；长度 ${profile.instructions.length} 字符`,
  );
  if (!instructionScan.clean) {
    for (const hit of instructionScan.hits) {
      console.log(`- ${hit.label}: ${hit.matches.join(', ')}`);
    }
  }
  for (const call of evidence.calls) {
    if (call.validation.valid) {
      console.log(
        `${call.task}: 通过（attempts=${call.response.attempts}，耗时 ${call.response.duration_ms}ms）`,
      );
    } else if (call.error) {
      console.log(`${call.task}: 失败（${call.error.details?.brain_code ?? call.error.code}）`);
    } else {
      console.log(`${call.task}: 输出未通过 schema 校验（${call.validation.errors.length} 项）`);
    }
  }
  console.log(`证据：${outPath}`);
  if (!evidence.summary.all_passed) {
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(`冒烟失败：${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
