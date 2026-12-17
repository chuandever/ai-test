import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { configError, usageError } from './errors.js';
import { ensureDir, exists, isDirectory, nowIso, relativePosix, walkFiles } from './fsx.js';
import { accountToken, redactDeep, redactEvidenceText } from './redact.js';
import { TOOL_VERSION } from './version.js';
import { createZip, type ZipEntryInput } from './zip.js';
import type { LoadedProject } from '../types.js';

const TEXT_EXTENSIONS = new Set([
  '.json',
  '.jsonl',
  '.ndjson',
  '.md',
  '.txt',
  '.log',
  '.yaml',
  '.yml',
  '.xml',
  '.html',
  '.htm',
  '.js',
  '.mjs',
  '.cjs',
  '.ts',
  '.ps1',
  '.sh',
  '.bat',
  '.cmd',
  '.csv',
  '.ini',
  '.conf',
]);

const SECRET_KEY =
  '(password|passwd|pwd|token|access_token|refresh_token|id_token|cookie|authorization|storagestate|secret|client_secret|apikey|api_key)';

const SECRET_PAIR = new RegExp(
  `\\b${SECRET_KEY}\\b["']?\\s*[:=]\\s*(?:"([^"]*)"|'([^']*)'|\`([^\`]*)\`|([^\\s,;}{)\\]|&=<>"']+))`,
  'gi',
);

const COOKIE_HEADER = /^\s*(?:set-)?cookie\s*:\s*(.+)$/i;
const EMAIL_PATTERN = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

export interface EvidenceHit {
  file: string;
  line: number;
  kind: string;
  sample: string;
}

export interface EvidenceScanResult {
  root: string;
  files_scanned: number;
  hits: EvidenceHit[];
}

function isMasked(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) {
    return true;
  }
  return (
    trimmed === '***' ||
    trimmed === '$' ||
    /^u_[0-9a-f]{8}$/.test(trimmed) ||
    /^[-+]?\d+(\.\d+)?$/.test(trimmed) ||
    /^(true|false|null|undefined)$/i.test(trimmed) ||
    /^(process\.env|env:|\$\{|\$[A-Z_]+$|%[A-Z_]+%)/i.test(trimmed) ||
    trimmed.startsWith('<') ||
    trimmed === '...'
  );
}

/** 一行文本中的凭据模式；已脱敏的占位符不算命中。 */
export function scanLine(line: string): Array<{ kind: string; sample: string }> {
  const hits: Array<{ kind: string; sample: string }> = [];
  const isCookieLine = COOKIE_HEADER.test(line);
  SECRET_PAIR.lastIndex = 0;
  for (const match of line.matchAll(SECRET_PAIR)) {
    const keyName = match[1] ?? '';
    const value = match[2] ?? match[3] ?? match[4] ?? match[5] ?? '';
    if (keyName.toLowerCase() === 'cookie' && isCookieLine) {
      continue;
    }
    if (
      keyName.toLowerCase() === 'authorization' &&
      /\bbearer\s+(\*\*\*|u_[0-9a-f]{8})(?![0-9A-Za-z])/i.test(line)
    ) {
      continue;
    }
    if (isMasked(value)) {
      continue;
    }
    // 命中记录只保留键名，不把可疑值本身写进扫描报告。
    hits.push({ kind: 'key-value', sample: keyName });
  }
  const cookie = COOKIE_HEADER.exec(line);
  if (cookie) {
    const raw = cookie[1] ?? '';
    const pairs = raw
      .split(';')
      .map((part) => part.trim())
      .filter((part) => part.includes('='));
    if (pairs.some((pair) => !pair.endsWith('=***') && !pair.endsWith('='))) {
      hits.push({ kind: 'cookie-header', sample: 'cookie 值未脱敏' });
    }
  }
  if (/\bbearer\s+[A-Za-z0-9._~+/=-]{8,}/i.test(line)) {
    hits.push({ kind: 'bearer-token', sample: 'Bearer 令牌未脱敏' });
  }
  return hits;
}

function scanText(relative: string, text: string): EvidenceHit[] {
  const hits: EvidenceHit[] = [];
  text.split(/\r?\n/).forEach((line, index) => {
    for (const hit of scanLine(line)) {
      hits.push({ file: relative, line: index + 1, kind: hit.kind, sample: hit.sample });
    }
  });
  return hits;
}

function isTextFile(file: string): boolean {
  return TEXT_EXTENSIONS.has(path.extname(file).toLowerCase()) || path.extname(file) === '';
}

export function scanEvidence(root: string): EvidenceScanResult {
  const absolute = path.resolve(root);
  if (!isDirectory(absolute)) {
    throw configError(`证据目录不存在：${absolute}`);
  }
  const files = walkFiles(absolute, { ignoreExtensions: [], maxFileSize: 50 * 1024 * 1024 });
  const hits: EvidenceHit[] = [];
  for (const file of files) {
    if (!isTextFile(file.absolute)) {
      continue;
    }
    const text = fs.readFileSync(file.absolute, 'utf8');
    hits.push(...scanText(file.relative, text));
  }
  return { root: absolute, files_scanned: files.length, hits };
}

/** 文件名里的账号替换为稳定 token；键值型敏感片段统一掩码。 */
export function sanitizeEntryName(name: string): string {
  const extension = path.posix.extname(name);
  const stem = extension ? name.slice(0, name.length - extension.length) : name;
  const withToken = stem.replace(EMAIL_PATTERN, (email) => accountToken(email));
  const masked = withToken.replace(
    new RegExp(`\\b${SECRET_KEY}\\b=([^/\\\\\\s]+)`, 'gi'),
    (_match, key: string) => `${key}=***`,
  );
  return `${masked}${extension}`;
}

function uniqueName(name: string, used: Set<string>): string {
  if (!used.has(name)) {
    used.add(name);
    return name;
  }
  const extension = path.posix.extname(name);
  const base = name.slice(0, name.length - extension.length);
  let index = 2;
  for (;;) {
    const candidate = `${base}-${index}${extension}`;
    if (!used.has(candidate)) {
      used.add(candidate);
      return candidate;
    }
    index += 1;
  }
}

function redactAccountNames(text: string): string {
  return text.replace(EMAIL_PATTERN, (email) => accountToken(email));
}

function redactFileContent(relative: string, buffer: Buffer): Buffer {
  const extension = path.extname(relative).toLowerCase();
  const text = buffer.toString('utf8');
  if (extension === '.json') {
    try {
      return Buffer.from(
        redactAccountNames(`${JSON.stringify(redactDeep(JSON.parse(text)), null, 2)}\n`),
        'utf8',
      );
    } catch {
      return Buffer.from(redactAccountNames(redactEvidenceText(text)), 'utf8');
    }
  }
  if (extension === '.jsonl' || extension === '.ndjson') {
    const lines = text
      .split(/\r?\n/)
      .filter((line) => line.trim().length > 0)
      .map((line) => {
        try {
          return redactAccountNames(JSON.stringify(redactDeep(JSON.parse(line))));
        } catch {
          return redactAccountNames(redactEvidenceText(line));
        }
      });
    return Buffer.from(lines.length > 0 ? `${lines.join('\n')}\n` : '', 'utf8');
  }
  return Buffer.from(redactAccountNames(redactEvidenceText(text)), 'utf8');
}

interface CollectedFile {
  entryName: string;
  buffer: Buffer;
  size: number;
}

function collectDirectory(
  root: string,
  prefix: string,
  used: Set<string>,
): { files: CollectedFile[]; warnings: string[] } {
  const files: CollectedFile[] = [];
  const warnings: string[] = [];
  for (const file of walkFiles(root, { ignoreExtensions: [], maxFileSize: 50 * 1024 * 1024 })) {
    const raw = fs.readFileSync(file.absolute);
    const sanitizedRelative = sanitizeEntryName(file.relative);
    const entryName = uniqueName(`${prefix}/${sanitizedRelative}`, used);
    const buffer = isTextFile(file.absolute) ? redactFileContent(file.relative, raw) : raw;
    files.push({ entryName, buffer, size: buffer.length });
  }
  if (files.length === 0) {
    warnings.push(`目录为空：${root}`);
  }
  return { files, warnings };
}

interface RunIndexInfo {
  entry: string;
  runId: string;
  kind: string;
  status: string;
  caseId?: string;
  files: number;
  hasNetwork: boolean;
  hasConsole: boolean;
}

function readRunIndexInfo(runDir: string, entry: string, files: number): RunIndexInfo {
  const resultFile = path.join(runDir, 'result.json');
  let info: RunIndexInfo = {
    entry,
    runId: path.basename(runDir),
    kind: '未知',
    status: '未知',
    files,
    hasNetwork: exists(path.join(runDir, 'network.jsonl')),
    hasConsole: exists(path.join(runDir, 'console.jsonl')),
  };
  try {
    const parsed = JSON.parse(fs.readFileSync(resultFile, 'utf8')) as Record<string, unknown>;
    const caseInfo =
      parsed.case && typeof parsed.case === 'object'
        ? (parsed.case as Record<string, unknown>)
        : undefined;
    info = {
      ...info,
      runId: typeof parsed.run_id === 'string' ? parsed.run_id : info.runId,
      kind: typeof parsed.kind === 'string' ? parsed.kind : info.kind,
      status: typeof parsed.status === 'string' ? parsed.status : info.status,
      caseId: caseInfo && typeof caseInfo.id === 'string' ? caseInfo.id : undefined,
    };
  } catch {
    // 无法解析时保留目录名，后续 manifest 仍可核对。
  }
  return info;
}

function validateRunDir(runDir: string): void {
  const absolute = path.resolve(runDir);
  if (!isDirectory(absolute)) {
    throw configError(`运行目录不存在：${absolute}`);
  }
  for (const required of ['result.json', 'audit.jsonl']) {
    if (!exists(path.join(absolute, required))) {
      throw configError(
        `运行目录缺少 ${required}：${absolute}`,
        '证据包必须包含工具原始 result.json 与 audit.jsonl；缺失时不得打包。',
      );
    }
  }
}

const TOOL_ARTIFACT_NAMES = new Set([
  'result.json',
  'audit.jsonl',
  'network.jsonl',
  'console.jsonl',
  'report.md',
  'evidence.zip',
]);

function assertNoToolArtifacts(dir: string): void {
  for (const file of walkFiles(dir, { ignoreExtensions: [], maxFileSize: 50 * 1024 * 1024 })) {
    const base = path.basename(file.relative).toLowerCase();
    if (TOOL_ARTIFACT_NAMES.has(base)) {
      throw configError(
        `外部探针目录混入工具产物：${relativePosix(dir, file.absolute)}`,
        '外部探针必须放在独立目录，并在 index 中标注为非工具产物；与工具产物混用即拒绝打包。',
      );
    }
  }
}

export interface PackEvidenceInput {
  runs: string[];
  probeDir?: string;
  out: string;
  project?: LoadedProject;
  generatedAt?: string;
}

export interface PackEvidenceResult {
  zip: string;
  files: number;
  manifest: string;
  index: string;
  hits: EvidenceHit[];
  warnings: string[];
}

function renderIndex(input: {
  generatedAt: string;
  toolVersion: string;
  runs: RunIndexInfo[];
  probeEntry?: string;
  probeFiles: number;
  files: Array<{ entryName: string; sha256: string; size: number }>;
  warnings: string[];
}): string {
  const lines: string[] = ['# 证据包清单', ''];
  lines.push(`- 生成时间：${input.generatedAt}`);
  lines.push(`- 工具版本：${input.toolVersion}`);
  lines.push(`- 文件数：${input.files.length}`);
  lines.push('', '## 工具产物', '');
  for (const run of input.runs) {
    lines.push(`### ${run.entry}`);
    lines.push(`- run_id：${run.runId}`);
    lines.push(`- 类型 / 状态：${run.kind} / ${run.status}`);
    if (run.caseId) {
      lines.push(`- 用例：${run.caseId}`);
    }
    lines.push(`- 文件数：${run.files}`);
    lines.push(
      run.hasNetwork
        ? '- 响应体证据：network.jsonl 已在包内'
        : '- 响应体证据：无（未采集或未声明接口）',
    );
    lines.push(
      run.hasConsole
        ? '- 控制台采集：console.jsonl 已在包内'
        : '- 控制台采集：无（本次运行未启用采集）',
    );
    lines.push('');
  }
  if (input.probeEntry) {
    lines.push('## 外部探针产物（非工具产物）', '');
    lines.push(`- 目录：${input.probeEntry}`);
    lines.push(`- 文件数：${input.probeFiles}`);
    lines.push('- 说明：以下文件由人工探针产生，不属于工具原生执行证据，不得计入工具判定。');
    lines.push('');
  }
  lines.push('## 脱敏与扫描', '');
  lines.push('- 脱敏范围：JSON/JSONL 键值、文本键值、URL 查询串、Cookie 头、文件名中的账号。');
  lines.push('- 扫描结果：打包前全文扫描 0 命中；命中即拒绝打包。');
  if (input.warnings.length > 0) {
    lines.push('', '## 警告', '');
    for (const warning of input.warnings) {
      lines.push(`- ${warning}`);
    }
  }
  lines.push('', '## 文件清单', '', '| 文件 | sha256 | 字节 |', '| --- | --- | --- |');
  for (const file of input.files) {
    lines.push(`| ${file.entryName} | ${file.sha256} | ${file.size} |`);
  }
  return `${lines.join('\n')}\n`;
}

export function packEvidence(input: PackEvidenceInput): PackEvidenceResult {
  if (input.runs.length === 0) {
    throw usageError('至少需要一个工具运行目录', '示例：aitest evidence pack iterations/2026-01/runs/<run-id>');
  }
  const used = new Set<string>();
  const collected: CollectedFile[] = [];
  const runInfos: RunIndexInfo[] = [];
  const warnings: string[] = [];
  let runIndex = 0;
  for (const run of input.runs) {
    validateRunDir(run);
    // 工具产出的网络证据本应在写入时脱敏；这里出现明文视为上游脱敏缺陷，直接拒绝。
    const networkFile = path.join(path.resolve(run), 'network.jsonl');
    if (exists(networkFile)) {
      const rawHits = scanText('network.jsonl', fs.readFileSync(networkFile, 'utf8'));
      if (rawHits.length > 0) {
        throw configError(
          `工具运行证据存在未脱敏凭据：${networkFile}`,
          `${rawHits.length} 处命中（${rawHits[0]?.kind}）；请先修复捕获侧脱敏再打包。`,
        );
      }
    }
    runIndex += 1;
    const absolute = path.resolve(run);
    const base = sanitizeEntryName(path.basename(absolute)) || `run-${runIndex}`;
    const entry = uniqueName(`tool/${base}`, used);
    const part = collectDirectory(absolute, entry, used);
    collected.push(...part.files);
    warnings.push(...part.warnings);
    runInfos.push(readRunIndexInfo(absolute, entry, part.files.length));
  }
  let probeEntry: string | undefined;
  let probeFiles = 0;
  if (input.probeDir) {
    const probe = path.resolve(input.probeDir);
    if (!isDirectory(probe)) {
      throw configError(`外部探针目录不存在：${probe}`);
    }
    assertNoToolArtifacts(probe);
    probeEntry = 'probe';
    const part = collectDirectory(probe, probeEntry, used);
    collected.push(...part.files);
    warnings.push(...part.warnings);
    probeFiles = part.files.length;
  }
  const payloadHashes = collected.map((file) => ({
    entryName: file.entryName,
    sha256: createHash('sha256').update(file.buffer).digest('hex'),
    size: file.size,
  }));
  const generatedAt = input.generatedAt ?? nowIso();
  const index = renderIndex({
    generatedAt,
    toolVersion: `aitest ${TOOL_VERSION}`,
    runs: runInfos,
    probeEntry,
    probeFiles,
    files: payloadHashes,
    warnings,
  });
  const indexBuffer = Buffer.from(index, 'utf8');
  const indexEntry: CollectedFile = { entryName: 'index.md', buffer: indexBuffer, size: indexBuffer.length };
  const allFiles = [...collected, indexEntry];
  const manifestLines = [...allFiles]
    .sort((a, b) => a.entryName.localeCompare(b.entryName))
    .map(
      (file) =>
        `${createHash('sha256').update(file.buffer).digest('hex')}  ${file.entryName}`,
    );
  const manifest = `${manifestLines.join('\n')}\n`;
  const manifestBuffer = Buffer.from(manifest, 'utf8');

  const hits: EvidenceHit[] = [];
  for (const file of allFiles) {
    if (
      scanLine(file.entryName).length > 0 ||
      /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.test(file.entryName)
    ) {
      hits.push({ file: file.entryName, line: 0, kind: 'filename', sample: file.entryName });
    }
    if (isTextFile(file.entryName)) {
      hits.push(...scanText(file.entryName, file.buffer.toString('utf8')));
    }
  }
  if (hits.length > 0) {
    const preview = hits
      .slice(0, 20)
      .map((hit) => `${hit.file}${hit.line > 0 ? `:${hit.line}` : ''} (${hit.kind})`)
      .join('；');
    throw configError(
      `证据包脱敏扫描未通过：${hits.length} 处命中`,
      `${preview}；修复或补脱敏规则后重试，不得直接外发。`,
    );
  }

  const entries: ZipEntryInput[] = allFiles.map((file) => ({
    name: file.entryName,
    data: file.buffer,
  }));
  entries.push({ name: 'MANIFEST.sha256', data: manifestBuffer });
  const zipPath = path.resolve(input.out);
  ensureDir(path.dirname(zipPath));
  fs.writeFileSync(zipPath, createZip(entries));
  return {
    zip: zipPath,
    files: allFiles.length,
    manifest: 'MANIFEST.sha256',
    index: 'index.md',
    hits,
    warnings,
  };
}