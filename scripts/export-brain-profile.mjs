#!/usr/bin/env node
// 从 Multica 导出大脑 agent 的模型与提示词配置，供本地适配器与冒烟脚本使用。
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function usage() {
  console.log(`用法：node scripts/export-brain-profile.mjs --agent-id <id> [--out <file>]

环境变量：
  MULTICA_CLI_PATH           Multica CLI 可执行文件路径（默认 multica）
  AITEST_BRAIN_AGENT_ID     未传 --agent-id 时使用的 agent id`);
}

function parseArgs(argv) {
  const options = {
    agentId: process.env.AITEST_BRAIN_AGENT_ID ?? '',
    out: path.join(root, 'examples/brain/agent-profile.json'),
  };
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === '--agent-id') {
      options.agentId = argv[++index] ?? '';
    } else if (token === '--out') {
      options.out = path.resolve(argv[++index] ?? '');
    } else if (token === '--help' || token === '-h') {
      usage();
      process.exit(0);
    } else {
      throw new Error(`未知参数：${token}`);
    }
  }
  if (!options.agentId.trim()) {
    throw new Error('缺少 agent id；使用 --agent-id 或设置 AITEST_BRAIN_AGENT_ID。');
  }
  return options;
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const cli = process.env.MULTICA_CLI_PATH || 'multica';
  const raw = execFileSync(cli, ['agent', 'get', options.agentId, '--output', 'json'], {
    encoding: 'utf8',
    maxBuffer: 5 * 1024 * 1024,
  });
  let record;
  try {
    record = JSON.parse(raw);
  } catch {
    throw new Error('agent get 返回的不是合法 JSON');
  }
  if (typeof record.model !== 'string' || record.model.trim() === '') {
    throw new Error('agent 记录缺少 model 字段');
  }
  if (typeof record.instructions !== 'string' || record.instructions.trim() === '') {
    throw new Error('agent 记录缺少 instructions 字段');
  }
  const profile = {
    agent_id: record.id,
    name: record.name,
    model: record.model.trim(),
    instructions: record.instructions,
  };
  fs.mkdirSync(path.dirname(options.out), { recursive: true });
  fs.writeFileSync(options.out, `${JSON.stringify(profile, null, 2)}\n`, 'utf8');
  const digest = crypto.createHash('sha256').update(profile.instructions).digest('hex').slice(0, 16);
  console.log(`已导出 agent 档案：${options.out}`);
  console.log(`agent=${profile.name ?? 'unknown'} id=${profile.agent_id ?? 'unknown'} model=${profile.model}`);
  console.log(`instructions=${profile.instructions.length} chars sha256=${digest}…`);
}

try {
  main();
} catch (error) {
  console.error(`导出失败：${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
