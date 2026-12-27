import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { ToolBuildInfo, ToolBuildSource } from '../types.js';

const UNKNOWN = 'unknown';
const COMMIT_PATTERN = /^[0-9a-f]{7,40}$/i;
const SHA256_PATTERN = /^[0-9a-f]{64}$/i;

const moduleDir = path.dirname(fileURLToPath(import.meta.url));

function defaultRoot(): string {
  return path.resolve(moduleDir, '..', '..');
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function normalizeCommit(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return COMMIT_PATTERN.test(trimmed) ? trimmed : undefined;
}

function normalizeSha256(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return SHA256_PATTERN.test(trimmed) ? trimmed : undefined;
}

interface BuildInfoFile {
  git_commit?: string;
  artifact_sha256?: string;
}

function readBuildInfoFile(root: string): BuildInfoFile {
  for (const relative of [path.join('dist', 'build-info.json'), 'build-info.json']) {
    const file = path.join(root, relative);
    if (!fs.existsSync(file)) {
      continue;
    }
    try {
      const parsed = asRecord(JSON.parse(fs.readFileSync(file, 'utf8')) as unknown);
      return {
        git_commit: normalizeCommit(parsed.git_commit),
        artifact_sha256: normalizeSha256(parsed.artifact_sha256),
      };
    } catch {
      // 损坏的构建信息文件按不存在处理，继续尝试其他来源。
    }
  }
  return {};
}

function resolveGitDir(root: string): string | undefined {
  const dotGit = path.join(root, '.git');
  if (!fs.existsSync(dotGit)) {
    return undefined;
  }
  try {
    const stat = fs.statSync(dotGit);
    if (stat.isDirectory()) {
      return dotGit;
    }
    const pointer = fs.readFileSync(dotGit, 'utf8').trim();
    const match = /^gitdir:\s*(.+)$/i.exec(pointer);
    if (!match?.[1]) {
      return undefined;
    }
    const resolved = path.resolve(root, match[1].trim());
    return fs.existsSync(resolved) ? resolved : undefined;
  } catch {
    return undefined;
  }
}

function readPackedRef(gitDir: string, ref: string): string | undefined {
  const packed = path.join(gitDir, 'packed-refs');
  if (!fs.existsSync(packed)) {
    return undefined;
  }
  try {
    for (const line of fs.readFileSync(packed, 'utf8').split('\n')) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('^')) {
        continue;
      }
      const [sha, name] = trimmed.split(/\s+/);
      if (name === ref) {
        return normalizeCommit(sha);
      }
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function readGitHead(root: string): string | undefined {
  const gitDir = resolveGitDir(root);
  if (!gitDir) {
    return undefined;
  }
  try {
    const head = fs.readFileSync(path.join(gitDir, 'HEAD'), 'utf8').trim();
    if (!head.startsWith('ref:')) {
      return normalizeCommit(head);
    }
    const ref = head.slice('ref:'.length).trim();
    const loose = path.join(gitDir, ref);
    if (fs.existsSync(loose)) {
      return normalizeCommit(fs.readFileSync(loose, 'utf8'));
    }
    return readPackedRef(gitDir, ref);
  } catch {
    return undefined;
  }
}

function hashFile(file: string): string | undefined {
  try {
    if (!fs.existsSync(file)) {
      return undefined;
    }
    return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  } catch {
    return undefined;
  }
}

export interface ResolveToolBuildOptions {
  root?: string;
  env?: NodeJS.ProcessEnv;
}

/**
 * 解析工具自身的构建来源：优先环境变量，其次构建产物清单，最后回退到仓库 HEAD 与
 * dist 入口文件哈希；任一来源都取不到时如实返回 `unknown`，不做推断或伪造。
 */
export function resolveToolBuildInfo(options: ResolveToolBuildOptions = {}): ToolBuildInfo {
  const root = options.root ?? defaultRoot();
  const env = options.env ?? process.env;
  const envCommit = normalizeCommit(env.AITEST_BUILD_COMMIT);
  const envArtifact = normalizeSha256(env.AITEST_BUILD_ARTIFACT_SHA256);
  const fileInfo = readBuildInfoFile(root);
  const gitCommit = readGitHead(root);
  const artifactSha = hashFile(path.join(root, 'dist', 'cli.js'));

  const commit = envCommit ?? fileInfo.git_commit ?? gitCommit;
  const artifact = envArtifact ?? fileInfo.artifact_sha256 ?? artifactSha;
  let source: ToolBuildSource = 'none';
  if (envCommit !== undefined || envArtifact !== undefined) {
    source = 'env';
  } else if (fileInfo.git_commit !== undefined || fileInfo.artifact_sha256 !== undefined) {
    source = 'build-info';
  } else if (gitCommit !== undefined) {
    source = 'git';
  } else if (artifactSha !== undefined) {
    source = 'artifact';
  }
  return {
    git_commit: commit ?? UNKNOWN,
    artifact_sha256: artifact ?? UNKNOWN,
    source,
  };
}

export function toolBuildInfo(): ToolBuildInfo {
  return resolveToolBuildInfo();
}
