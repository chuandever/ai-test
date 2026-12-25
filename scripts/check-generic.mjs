#!/usr/bin/env node
// 通用性自检：内核、契约与面向用户的文档不得出现具体项目或业务名词。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const forbidden = [
  'poae',
  'poc4c',
  'tenglong',
  'moduleKey',
  '租户',
  '通道',
  '编辑态',
  '运行态',
  '下装',
  '资产模板',
  '健康报告',
  '微前端',
];
const internalIp = /\b(?:10\.\d{1,3}|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}\b/;

function walk(dir, pattern) {
  const files = [];
  if (!fs.existsSync(dir)) {
    return files;
  }
  const visit = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const absolute = path.join(current, entry.name);
      if (entry.isDirectory()) {
        visit(absolute);
      } else if (entry.isFile() && pattern.test(entry.name)) {
        files.push(absolute);
      }
    }
  };
  visit(dir);
  return files.sort();
}

function scan(files, checkIp = false) {
  const hits = [];
  for (const file of files) {
    const lines = fs.readFileSync(file, 'utf8').split('\n');
    lines.forEach((line, index) => {
      const lowered = line.toLowerCase();
      for (const word of forbidden) {
        if (lowered.includes(word.toLowerCase())) {
          hits.push({ file, line: index + 1, word, text: line.trim().slice(0, 160) });
        }
      }
      if (checkIp && internalIp.test(line)) {
        hits.push({ file, line: index + 1, word: '内网地址', text: line.trim().slice(0, 160) });
      }
    });
  }
  return hits;
}

const coreDirs = ['src', 'dist'].filter((target) => fs.existsSync(path.join(root, target)));
if (coreDirs.length === 0) {
  console.error('找不到 src/ 或 dist/，无法执行通用性检查。');
  process.exit(1);
}
const coreFiles = coreDirs.flatMap((target) =>
  walk(path.join(root, target), /\.(ts|js|md|json)$/),
);
const schemaFiles = walk(path.join(root, 'schemas', 'v1'), /\.json$/);
const docFiles = [
  ...['README.md', 'QUICKSTART.md', 'PROJECT_LAYOUT.md', 'CHANGELOG.md']
    .map((name) => path.join(root, name))
    .filter((file) => fs.existsSync(file)),
  ...walk(path.join(root, 'docs', 'contracts'), /\.md$/),
];
const sampleFiles = [
  ...walk(path.join(root, 'examples'), /\.(ts|js|mjs|yaml|yml|json|md)$/),
  ...walk(path.join(root, 'tests'), /\.(ts|js|mjs|yaml|yml|json)$/),
];

const coreHits = scan(coreFiles);
const schemaHits = scan(schemaFiles, true);
const docHits = scan(docFiles, true);
const sampleHits = scan(sampleFiles, true);
const scannedAll = coreDirs.length === 2;

function printGroup(label, files, hits, failOnHit) {
  console.log(`T-03 扫描范围：${label}`);
  console.log(`T-03 扫描文件数：${files.length}`);
  console.log(`T-03 命中数：${hits.length}${failOnHit ? '' : '（示例数据允许保留）'}`);
  for (const hit of hits) {
    const relative = path.relative(root, hit.file).split(path.sep).join('/');
    const line = `- ${relative}:${hit.line} 命中 "${hit.word}"：${hit.text}`;
    if (failOnHit) {
      console.error(line);
    } else {
      console.log(line);
    }
  }
}

printGroup(`内核（${coreDirs.join('/')}，TS/JS/MD/JSON）`, coreFiles, coreHits, true);
printGroup('契约 Schema（schemas/v1，JSON）', schemaFiles, schemaHits, true);
printGroup('文档（根文档与 docs/contracts）', docFiles, docHits, true);
printGroup('示例与测试（examples/tests）', sampleFiles, sampleHits, false);

if (coreHits.length > 0 || schemaHits.length > 0 || docHits.length > 0) {
  console.error(
    `通用性检查失败：内核 ${coreHits.length} 处、契约 Schema ${schemaHits.length} 处、文档 ${docHits.length} 处命中；示例与测试 ${sampleHits.length} 处（允许）。`,
  );
  process.exit(1);
}

console.log(
  `通用性检查通过：扫描 ${coreFiles.length} 个内核/构建文件、${schemaFiles.length} 个契约 Schema、${docFiles.length} 个文档、${sampleFiles.length} 个示例/测试文件；内核、Schema 与文档 0 命中。${
    scannedAll ? '' : '（dist/ 不存在，仅扫描 src）'
  }`,
);
