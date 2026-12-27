#!/usr/bin/env node
// 在构建产物中记录本次构建的工具来源（git commit 与入口文件 sha256），供运行元数据读取。
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const output = path.join(root, 'dist', 'build-info.json');

function gitCommit() {
  const fromEnv = process.env.AITEST_BUILD_COMMIT?.trim();
  if (fromEnv) {
    return fromEnv;
  }
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 10_000,
    }).trim();
  } catch {
    return 'unknown';
  }
}

function artifactSha256() {
  const entry = path.join(root, 'dist', 'cli.js');
  if (!fs.existsSync(entry)) {
    return 'unknown';
  }
  return createHash('sha256').update(fs.readFileSync(entry)).digest('hex');
}

const info = {
  git_commit: gitCommit() || 'unknown',
  artifact_sha256: artifactSha256(),
};

fs.mkdirSync(path.dirname(output), { recursive: true });
fs.writeFileSync(output, `${JSON.stringify(info, null, 2)}\n`, 'utf8');
console.log(`已写入构建信息：dist/build-info.json（git_commit=${info.git_commit}）`);
