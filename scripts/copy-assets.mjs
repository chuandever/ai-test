#!/usr/bin/env node
// 把运行时需要的契约 Schema 与 Brain prompt 复制进 dist，保证构建产物自包含。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function copyDir(source, target) {
  if (!fs.existsSync(source)) {
    throw new Error(`缺少复制源目录：${source}`);
  }
  fs.mkdirSync(target, { recursive: true });
  for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
    const from = path.join(source, entry.name);
    const to = path.join(target, entry.name);
    if (entry.isDirectory()) {
      copyDir(from, to);
    } else if (entry.isFile()) {
      fs.copyFileSync(from, to);
    }
  }
}

copyDir(path.join(root, 'schemas', 'v1'), path.join(root, 'dist', 'schemas', 'v1'));
copyDir(path.join(root, 'src', 'brain', 'prompts'), path.join(root, 'dist', 'brain', 'prompts'));
console.log('已复制契约 Schema 与 Brain prompt 到 dist/。');
