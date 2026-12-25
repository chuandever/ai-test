import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { PROMPT_VERSION } from '../contracts/constants.js';
import { V1Error } from '../contracts/errors.js';
import { sha256Hex } from '../contracts/loader.js';

const moduleDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(moduleDir, '..', '..');

const VERSION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export interface LoadedBrainPrompt {
  version: string;
  path: string;
  content: string;
  sha256: string;
}

export function promptPathCandidates(version: string): string[] {
  const fileName = `${version}.md`;
  return [
    path.join(moduleDir, 'prompts', fileName),
    path.join(repoRoot, 'src', 'brain', 'prompts', fileName),
    path.join(repoRoot, 'dist', 'brain', 'prompts', fileName),
  ];
}

export function resolvePromptPath(version: string): string {
  if (!VERSION_PATTERN.test(version)) {
    throw new V1Error('CONFIG', `prompt_version 不合法：${version}`, {
      reasonCode: 'validation_failed',
    });
  }
  for (const candidate of promptPathCandidates(version)) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  throw new V1Error('CONFIG', `找不到 Brain prompt 文件：${version}.md`, {
    reasonCode: 'brain_config_missing',
    hint: `确认 src/brain/prompts/${version}.md 存在，且 prompt_version 与文件一致`,
  });
}

export function loadBrainPrompt(version: string = PROMPT_VERSION): LoadedBrainPrompt {
  const file = resolvePromptPath(version);
  let content: string;
  try {
    content = fs.readFileSync(file, 'utf8');
  } catch (error) {
    throw new V1Error('CONFIG', `无法读取 Brain prompt：${file}`, {
      reasonCode: 'validation_failed',
      details: { cause: (error as Error).message },
    });
  }
  return { version, path: file, content, sha256: sha256Hex(content) };
}

const GENERIC_BINDING_PATTERNS: Array<{ label: string; pattern: RegExp }> = [
  { label: 'URL', pattern: /https?:\/\//i },
  { label: '邮箱', pattern: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/ },
  {
    label: '内网地址',
    pattern: /\b(?:10\.\d{1,3}|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}\b/,
  },
  {
    label: '凭据赋值',
    pattern: /\b(?:token|password|passwd|secret|api[_-]?key)\s*[:=]\s*\S+/i,
  },
  { label: '任务编号', pattern: /\b[A-Z]{2,}-\d{2,}\b/ },
  { label: '绝对路径', pattern: /(?:^|\s)\/(?:home|Users|var|etc|opt)\// },
];

/** 校验通用指令是否出现项目/环境/凭据绑定内容。 */
export function isInstructionsGeneric(text: string): boolean {
  if (typeof text !== 'string' || text.trim().length === 0) {
    return false;
  }
  return !GENERIC_BINDING_PATTERNS.some(({ pattern }) => pattern.test(text));
}

export function genericBindingHits(text: string): string[] {
  return GENERIC_BINDING_PATTERNS.filter(({ pattern }) => pattern.test(text)).map(
    ({ label }) => label,
  );
}
