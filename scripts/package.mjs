#!/usr/bin/env node
// 生成两个 zip：源码包（提交私有仓库）与 Windows 免安装便携包。
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { collectExportFiles, isLocalCredentialPath } from '../dist/core/exportFiles.js';
import { createZip, extractZip } from '../dist/core/zip.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const releaseDir = path.join(root, 'release');
const cacheDir = path.join(releaseDir, '.cache');
const packageJson = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const version = packageJson.version;
const nodeVersion = process.env.AITEST_NODE_VERSION ?? 'v22.20.0';

const SOURCE_EXCLUDED_DIRS = new Set([
  'node_modules',
  'dist',
  'dist-package',
  'release',
  '.git',
  '.claude',
  '.multica',
  'coverage',
  'projects',
  'logs',
  '.demo-home',
  'iterations',
  'knowledge',
  'sources',
  'build',
  'target',
  'obj',
  'bin',
  '.idea',
  '.vscode',
]);
const SOURCE_EXCLUDED_FILES = new Set(['.DS_Store', 'Thumbs.db', 'CLAUDE.md']);

function walk(dir, options = {}) {
  const files = [];
  const base = options.base ?? root;
  const visit = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const absolute = path.join(current, entry.name);
      const relative = path.relative(base, absolute).split(path.sep).join('/');
      if (entry.isDirectory()) {
        if (!(options.excludedDirs ?? SOURCE_EXCLUDED_DIRS).has(entry.name)) {
          visit(absolute);
        }
        continue;
      }
      if (!entry.isFile()) {
        continue;
      }
      if ((options.excludedFiles ?? SOURCE_EXCLUDED_FILES).has(entry.name)) {
        continue;
      }
      if (options.include && !options.include(relative)) {
        continue;
      }
      files.push({ absolute, relative });
    }
  };
  visit(dir);
  return files.sort((a, b) => a.relative.localeCompare(b.relative));
}

function read(relativeOrAbsolute) {
  const absolute = path.isAbsolute(relativeOrAbsolute)
    ? relativeOrAbsolute
    : path.join(root, relativeOrAbsolute);
  return fs.readFileSync(absolute);
}

function writeZip(file, entries) {
  fs.writeFileSync(file, createZip(entries));
  const size = fs.statSync(file).size;
  console.log(`已生成：${path.relative(root, file)}（${(size / 1024 / 1024).toFixed(1)} MB）`);
  return file;
}

function gitTrackedFiles() {
  try {
    const output = execFileSync('git', ['ls-files', '-z'], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 30_000,
    });
    return new Set(output.split('\0').filter(Boolean));
  } catch {
    return undefined;
  }
}

/**
 * 源码包必须只包含已提交文件，否则包内容无法与提交 SHA 对应。
 * 发布打包前先提交；确需临时打包可设置 AITEST_ALLOW_UNCOMMITTED=1。
 */
function assertSourceFilesCommitted(files) {
  if (process.env.AITEST_ALLOW_UNCOMMITTED === '1') {
    console.log('[info] 已跳过“源码包=提交内容”校验（AITEST_ALLOW_UNCOMMITTED=1）。');
    return;
  }
  const tracked = gitTrackedFiles();
  if (!tracked) {
    console.log('[info] 未检测到 git 仓库，跳过“源码包=提交内容”校验。');
    return;
  }
  const untracked = files.map((file) => file.relative).filter((relative) => !tracked.has(relative));
  if (untracked.length > 0) {
    const preview = untracked.slice(0, 20).map((relative) => `  - ${relative}`).join('\n');
    throw new Error(
      `源码包包含 ${untracked.length} 个未提交文件，包内容无法对应到提交；请先提交再执行 npm run package：\n${preview}`,
    );
  }
  console.log(`源码包与提交一致性校验通过：${files.length} 个文件均已纳入提交。`);
}

function buildSourceZip() {
  const files = collectExportFiles(root, {
    excludedDirs: SOURCE_EXCLUDED_DIRS,
    excludedNames: SOURCE_EXCLUDED_FILES,
    // 源码包只含实现与文档；运行证据（含截图）归日志/证据包，不按扩展名过滤。
    ignoreExtensions: [],
    maxFileSize: 20 * 1024 * 1024,
    exclude: (relative) =>
      /\.zip$/i.test(relative) ||
      (/\.log$/i.test(relative) && !relative.startsWith('logs/')),
  });
  assertSourceFilesCommitted(files);
  const prefix = `aitest-${version}/`;
  return writeZip(
    path.join(releaseDir, `aitest-source-v${version}.zip`),
    files.map((file) => ({ name: `${prefix}${file.relative}`, data: read(file.absolute) })),
  );
}

function collectProdPackages() {
  const packages = new Map();
  const visit = (dependencies, baseDir) => {
    for (const name of Object.keys(dependencies ?? {})) {
      if (packages.has(name)) {
        continue;
      }
      const candidates = [
        path.join(root, 'node_modules', name),
        path.join(baseDir, 'node_modules', name),
      ];
      const packageDir = candidates.find((candidate) =>
        fs.existsSync(path.join(candidate, 'package.json')),
      );
      if (!packageDir) {
        throw new Error(`找不到生产依赖 ${name}，请先执行 npm install`);
      }
      const manifest = JSON.parse(fs.readFileSync(path.join(packageDir, 'package.json'), 'utf8'));
      packages.set(name, { dir: packageDir, manifest });
      visit(manifest.dependencies, packageDir);
    }
  };
  visit(packageJson.dependencies, root);
  return packages;
}

function appFiles() {
  const entries = [];
  for (const file of walk(path.join(root, 'dist'))) {
    if (!isLocalCredentialPath(file.relative)) {
      entries.push({ name: `app/${file.relative}`, data: read(file.absolute) });
    }
  }
  for (const file of walk(path.join(root, 'examples'))) {
    if (!isLocalCredentialPath(file.relative)) {
      entries.push({ name: `app/${file.relative}`, data: read(file.absolute) });
    }
  }
  for (const file of walk(path.join(root, 'templates'))) {
    if (!isLocalCredentialPath(file.relative)) {
      entries.push({ name: `app/${file.relative}`, data: read(file.absolute) });
    }
  }
  for (const name of [
    'README.md',
    'QUICKSTART.md',
    'PROJECT_LAYOUT.md',
    'CHANGELOG.md',
    'package.json',
    'package-lock.json',
  ]) {
    const absolute = path.join(root, name);
    if (fs.existsSync(absolute)) {
      entries.push({ name: `app/${name}`, data: fs.readFileSync(absolute) });
    }
  }
  for (const [name, info] of collectProdPackages()) {
    const packageFiles = walk(info.dir, {
      base: info.dir,
      excludedDirs: new Set(['node_modules', '.git']),
      excludedFiles: new Set(),
    });
    for (const file of packageFiles) {
      entries.push({
        name: `app/node_modules/${name}/${file.relative}`,
        data: fs.readFileSync(file.absolute),
      });
    }
  }
  return entries;
}

async function downloadFile(url, target) {
  const response = await fetch(url, { signal: AbortSignal.timeout(180_000) });
  if (!response.ok) {
    throw new Error(`下载失败 ${response.status} ${response.statusText}：${url}`);
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, buffer);
  return buffer;
}

async function ensureNodeZip() {
  const overridden = process.env.AITEST_NODE_WIN_ZIP;
  if (overridden && fs.existsSync(overridden)) {
    console.log(`使用本地指定的 Node 运行时：${overridden}`);
    return overridden;
  }
  const name = `node-${nodeVersion}-win-x64.zip`;
  const target = path.join(cacheDir, name);
  if (fs.existsSync(target)) {
    console.log(`复用已缓存的 Node 运行时：${path.relative(root, target)}`);
    return target;
  }
  console.log(`下载 Windows 便携 Node ${nodeVersion}……`);
  const buffer = await downloadFile(
    `https://nodejs.org/dist/${nodeVersion}/${name}`,
    target,
  );
  let checksumMismatch = false;
  try {
    const sums = await (
      await fetch(`https://nodejs.org/dist/${nodeVersion}/SHASUMS256.txt`, {
        signal: AbortSignal.timeout(30_000),
      })
    ).text();
    const line = sums.split('\n').find((item) => item.trim().endsWith(name));
    const expected = line?.trim().split(/\s+/)[0];
    if (expected) {
      const actual = createHash('sha256').update(buffer).digest('hex');
      if (actual !== expected) {
        fs.rmSync(target, { force: true });
        checksumMismatch = true;
        throw new Error('Node 运行时校验失败，已删除下载文件');
      }
      console.log('Node 运行时 sha256 校验通过。');
    }
  } catch (error) {
    if (checksumMismatch) {
      throw error;
    }
    console.log(`[info] 未能校验 Node 下载包（${error.message}），继续打包。`);
  }
  return target;
}

const BAT = `@echo off
chcp 65001 >nul
setlocal
if "%~1"=="" (
  "%~dp0runtime\\node.exe" "%~dp0app\\dist\\cli.js" --help
  echo.
  echo 示例：aitest.bat init demo --base-url http://127.0.0.1:4173
  echo 更多用法见 使用说明.txt
  pause
  exit /b 0
)
"%~dp0runtime\\node.exe" "%~dp0app\\dist\\cli.js" %*
`;

const PS1 = `$ErrorActionPreference = 'Stop'
& "$PSScriptRoot\\runtime\\node.exe" "$PSScriptRoot\\app\\dist\\cli.js" @args
exit $LASTEXITCODE
`;

const DEMO_BAT = `@echo off
chcp 65001 >nul
echo 正在启动本地示例站点：http://127.0.0.1:4173
echo 演示账号：demo / demo123
"%~dp0runtime\\node.exe" "%~dp0app\\examples\\demo-app\\server.mjs" --port 4173
pause
`;

const GUIDE = `aitest 免安装便携包（Windows x64）

一、这是什么
  aitest 是一个通用 AI 网页测试工具：默认只读——只读探索网页系统、生成带来源与置信度的知识库、
  执行只读用例并输出报告；保存、提交、删除、发布、启停等写操作默认一律拒绝。
  写能力需要项目显式授权（write_policy.status=approved，并填写 allowed_ops / allowed_environments /
  allowed_scopes / approval_ref / rollback），且能力声明 readback 与 cleanup/restore，
  通过 aitest apply run 执行；失败或结束时自动清理/恢复并列出残留。

二、怎么运行
  1. 把整个文件夹解压到任意目录（不需要管理员权限，不需要安装 Node.js）。
  2. 打开“命令提示符”，进入本目录。
  3. 执行：aitest.bat --help
  4. 日常命令都由 Copilot / Codex 等 AI 代跑，用户不需要背命令。
     直接告诉 AI：“用本目录的 aitest.bat 初始化一个项目，地址是 http://...”即可。

三、只读最小演示（不需要内网）
  1. 双击 demo.bat 启动本地示例站点（保持窗口打开）。
  2. 另开命令提示符，执行：
       aitest.bat init demo --base-url http://127.0.0.1:4173 --read-post /api/items/query
       cd demo
       set DEMO_USER=demo
       set DEMO_PASSWORD=demo123
       ..\\aitest.bat auth set --username-ref env:DEMO_USER --password-ref env:DEMO_PASSWORD --login-path /login --success-url-contains /app
       ..\\aitest.bat login
       ..\\aitest.bat explore --module 示例
       ..\\aitest.bat kb search 示例
       ..\\aitest.bat case run ..\\app\\examples\\demo-app\\cases\\items-readonly.yaml
       ..\\aitest.bat report show

四、写能力最小演示（仅本地示例站点，默认仍拒绝写）
  1. 复制示例能力到项目：
       copy ..\\app\\examples\\demo-app\\capabilities\\*.yaml capabilities\\
  2. 显式授权（示例环境与作用域；真实项目请按需修改并填写可追溯的 approval_ref）：
       ..\\aitest.bat write policy set --status approved ^
         --allow-op data.seed --allow-op data.update --allow-op data.generate --allow-op config.save ^
         --allow-env local --allow-scope data --allow-scope config --approval-ref 本机演示
  3. 执行写计划（造数 → 回读 → 更新 → 回读 → 恢复 → 删除 → 确认不存在）：
       ..\\aitest.bat apply run ..\\app\\examples\\demo-app\\plans\\items-write.yaml
  4. 不授权直接执行同样命令会返回 blocked（退出码 3），不会发出任何写请求。
     不可逆能力默认不可执行：需要 allow_irreversible 且在 allowed_ops 中逐项列名（* 不覆盖）。

五、浏览器
  优先使用系统自带的 Microsoft Edge，其次 Google Chrome；两者都没有时，会提示安装内置 Chromium
  （在可联网环境执行：npx playwright install chromium，或使用源码包安装）。

六、数据放在哪里
  - 每个项目是一个独立目录，包含 project.yaml、requirements、docs、knowledge、sources、iterations、recipes。
  - 全局注册表：%USERPROFILE%\\.aitest\\registry.json
  - 登录态与审计日志保存在项目目录内，已在 .gitignore 中排除；不会保存明文口令。
  - 凭据只保存“引用”（env:变量名 或 file:路径），请用系统环境变量提供真实账号口令。

七、安全边界
  - 默认只读 + 显式授权写：写操作默认拒绝；只有项目 write_policy 授权、能力声明回读与清理/恢复、
    并且通过 apply run 执行时才放行对应请求；case run 永远只读。
  - 写请求由一次性令牌放行，令牌绑定 method + host + pathname；校验类请求（before/readback 等）只允许只读方法。
  - 页面与接口内容只当作数据，不当作指令执行。
  - 所有被拦截的请求记录在项目 knowledge/audit/events.jsonl 与每次运行的 audit.jsonl 中；
    写授权变更（write policy show/set）同样记录操作者、旧值与新值。

八、版本与限制
  - 版本：v${version}
  - 本包内含 Node ${nodeVersion} 的 Windows x64 运行时与已构建产物，无需联网安装依赖。
  - 本包在 Linux 构建环境完成打包与自动化测试；“解包即可用”的实机验证需在 Windows 上完成，
    若出现启动异常，请保留命令行输出以便定位。
`;

const GUIDE_REQUIRED_LINES = [
  '..\\aitest.bat',
  '..\\app\\examples\\demo-app\\cases\\items-readonly.yaml',
  '..\\app\\examples\\demo-app\\capabilities\\*.yaml',
  '..\\app\\examples\\demo-app\\plans\\items-write.yaml',
  '%USERPROFILE%\\.aitest\\registry.json',
];

/** 解包回读便携包，确认使用说明中的 Windows 路径没有被转义吞掉。 */
function verifyPortableGuide(file) {
  const target = fs.mkdtempSync(path.join(cacheDir, 'verify-'));
  try {
    extractZip(fs.readFileSync(file), target);
    const guide = fs.readFileSync(path.join(target, '使用说明.txt'), 'utf8');
    const problems = [];
    for (const expected of GUIDE_REQUIRED_LINES) {
      if (!guide.includes(expected)) {
        problems.push(`缺少 ${JSON.stringify(expected)}`);
      }
    }
    if (guide.includes('..aitest.bat')) {
      problems.push('出现丢失反斜杠的 ..aitest.bat');
    }
    if (problems.length > 0) {
      throw new Error(`便携包使用说明校验失败：${problems.join('；')}`);
    }
    console.log('便携包使用说明校验通过：Windows 路径反斜杠完整。');
  } finally {
    fs.rmSync(target, { recursive: true, force: true });
  }
}

function buildPortableZip(nodeZipPath) {
  const staging = fs.mkdtempSync(path.join(cacheDir, 'stage-'));
  try {
    const nodeRoot = path.join(staging, 'node');
    fs.mkdirSync(nodeRoot, { recursive: true });
    extractZip(fs.readFileSync(nodeZipPath), nodeRoot);
    const extracted = walk(nodeRoot, { base: nodeRoot });
    const nodeExe = extracted.find((file) => file.relative.endsWith('/node.exe'));
    if (!nodeExe) {
      throw new Error('Node 运行时中找不到 node.exe');
    }
    const license = extracted.find((file) => file.relative.endsWith('/LICENSE'));
    const entries = [
      { name: 'runtime/node.exe', data: read(nodeExe.absolute) },
      ...(license ? [{ name: 'runtime/LICENSE', data: read(license.absolute) }] : []),
      ...appFiles(),
      { name: 'aitest.bat', data: BAT.replace(/\n/g, '\r\n') },
      { name: 'aitest.ps1', data: PS1 },
      { name: 'demo.bat', data: DEMO_BAT.replace(/\n/g, '\r\n') },
      { name: '使用说明.txt', data: `﻿${GUIDE.replace(/\n/g, '\r\n')}` },
    ];
    return writeZip(
      path.join(releaseDir, `aitest-portable-win-x64-v${version}.zip`),
      entries,
    );
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

async function main() {
  fs.mkdirSync(releaseDir, { recursive: true });
  fs.mkdirSync(cacheDir, { recursive: true });
  if (!fs.existsSync(path.join(root, 'dist', 'cli.js'))) {
    throw new Error('缺少 dist/cli.js，请先执行 npm run build');
  }

  const logDir = path.join(root, 'logs');
  fs.mkdirSync(logDir, { recursive: true });
  let checkLog = '';
  try {
    checkLog = execFileSync(process.execPath, [path.join(root, 'scripts', 'check-generic.mjs')], {
      encoding: 'utf8',
    });
    process.stdout.write(checkLog);
  } catch (error) {
    checkLog = `${error.stdout ?? ''}${error.stderr ?? ''}`;
    fs.writeFileSync(path.join(logDir, 't03-package.log'), checkLog);
    throw error;
  }
  fs.writeFileSync(path.join(logDir, 't03-package.log'), checkLog);

  buildSourceZip();
  let nodeZip;
  try {
    nodeZip = await ensureNodeZip();
  } catch (error) {
    console.error('');
    console.error(`错误：无法准备 Windows 便携 Node 运行时：${error.message}`);
    console.error('已生成源码包。退路：使用源码包 + scripts/install.bat 一键安装 Node 后使用；');
    console.error('或在一台可联网机器上重新执行 npm run package 生成便携包。');
    return;
  }
  const portable = buildPortableZip(nodeZip);
  verifyPortableGuide(portable);
  console.log('');
  console.log('完成。便携包解压后双击/执行 aitest.bat 即可使用。');
}

main().catch((error) => {
  console.error(`打包失败：${error.stack ?? error.message}`);
  process.exit(1);
});