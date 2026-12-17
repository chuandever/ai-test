#!/usr/bin/env node
// 计算本次改动（对比指定 git 基线）在 src/ 下的行增量覆盖率。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const base = process.argv[2] ?? 'HEAD';
const lcovFile = path.join(root, 'coverage', 'lcov.info');

if (!fs.existsSync(lcovFile)) {
  console.error('缺少 coverage/lcov.info，请先执行 npm run coverage');
  process.exit(1);
}

let diff = '';
try {
  diff = execFileSync('git', ['diff', '--unified=0', base, '--', 'src'], {
    cwd: root,
    encoding: 'utf8',
  });
} catch (error) {
  console.error(`无法获取 git diff（基线 ${base}）：${error.message}`);
  process.exit(1);
}

const added = new Map();
let current = null;
for (const line of diff.split('\n')) {
  if (line.startsWith('+++ b/')) {
    current = line.slice(6);
    if (!added.has(current)) {
      added.set(current, new Set());
    }
    continue;
  }
  if (line.startsWith('+++ /dev/null')) {
    current = null;
    continue;
  }
  const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
  if (hunk && current) {
    const start = Number(hunk[1]);
    const count = Number(hunk[2] ?? '1');
    const set = added.get(current);
    for (let index = 0; index < count; index += 1) {
      set.add(start + index);
    }
  }
}

const covered = new Map();
let file = null;
for (const line of fs.readFileSync(lcovFile, 'utf8').split('\n')) {
  if (line.startsWith('SF:')) {
    file = path.relative(root, line.slice(3).trim()).split(path.sep).join('/');
    if (!covered.has(file)) {
      covered.set(file, new Map());
    }
    continue;
  }
  if (line.startsWith('DA:') && file) {
    const [lineNumber, hits] = line.slice(3).split(',');
    covered.get(file)?.set(Number(lineNumber), Number(hits));
  }
}

let total = 0;
let hit = 0;
const rows = [];
for (const [filePath, lines] of added) {
  const hitsByLine = covered.get(filePath);
  if (!hitsByLine) {
    continue;
  }
  let fileTotal = 0;
  let fileHit = 0;
  for (const lineNumber of lines) {
    if (!hitsByLine.has(lineNumber)) {
      continue;
    }
    fileTotal += 1;
    if ((hitsByLine.get(lineNumber) ?? 0) > 0) {
      fileHit += 1;
    }
  }
  if (fileTotal === 0) {
    continue;
  }
  total += fileTotal;
  hit += fileHit;
  rows.push({ file: filePath, total: fileTotal, hit: fileHit });
}

if (total === 0) {
  console.log(`基线 ${base} 在 src/ 下没有可度量的新增行。`);
  process.exit(0);
}

rows.sort((a, b) => a.file.localeCompare(b.file));
for (const row of rows) {
  console.log(
    `${row.file}: ${row.hit}/${row.total} (${((row.hit / row.total) * 100).toFixed(1)}%)`,
  );
}
const percent = (hit / total) * 100;
console.log(`增量行覆盖率：${hit}/${total} (${percent.toFixed(2)}%)`);
if (percent < 90) {
  console.error('增量行覆盖率低于 90%。');
  process.exit(1);
}