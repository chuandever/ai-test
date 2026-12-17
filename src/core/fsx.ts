import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { configError } from './errors.js';

export function ensureDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
}

export function exists(target: string): boolean {
  return fs.existsSync(target);
}

export function isDirectory(target: string): boolean {
  try {
    return fs.statSync(target).isDirectory();
  } catch {
    return false;
  }
}

export function readTextFile(file: string): string {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (error) {
    throw configError(`无法读取文件：${file}`, (error as Error).message);
  }
}

export function writeTextFile(file: string, content: string): void {
  ensureDir(path.dirname(file));
  fs.writeFileSync(file, content, 'utf8');
}

export function readJsonFile<T>(file: string, fallback?: T): T {
  if (!fs.existsSync(file)) {
    if (fallback === undefined) {
      throw configError(`文件不存在：${file}`);
    }
    return fallback;
  }
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch (error) {
    throw configError(`JSON 解析失败：${file}`, (error as Error).message);
  }
}

export function readJsonFileOptional<T>(file: string): T | undefined {
  if (!fs.existsSync(file)) {
    return undefined;
  }
  return readJsonFile<T>(file);
}

export function writeJsonFile(file: string, data: unknown): void {
  ensureDir(path.dirname(file));
  const temporary = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(temporary, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  fs.renameSync(temporary, file);
}

export function appendJsonLine(file: string, data: unknown): void {
  ensureDir(path.dirname(file));
  fs.appendFileSync(file, `${JSON.stringify(data)}\n`, 'utf8');
}

export function readJsonLines<T>(file: string): T[] {
  if (!fs.existsSync(file)) {
    return [];
  }
  return fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as T);
}

export function sha256Text(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

export function sha256File(file: string): string {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

export function shortHash(text: string, length = 8): string {
  return sha256Text(text).slice(0, length);
}

export function nowIso(date: Date = new Date()): string {
  return date.toISOString();
}

export function timestampId(prefix: string, date: Date = new Date()): string {
  const stamp = date
    .toISOString()
    .replace(/[-:]/g, '')
    .replace('.', '')
    .replace('T', '-');
  return `${prefix}-${stamp}`;
}

export function isoMonth(date: Date = new Date()): string {
  return date.toISOString().slice(0, 7);
}

export function slugify(text: string, fallback = 'item'): string {
  const normalized = text
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9一-龥]+/g, '-')
    .replace(/^[-\s]+|[-\s]+$/g, '');
  const ascii = normalized.replace(/[^a-z0-9-]+/g, '');
  if (ascii.replace(/-/g, '').length >= 2) {
    return ascii.replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 48);
  }
  return `${fallback}-${shortHash(text)}`;
}

export function safeSegment(text: string): string {
  const cleaned = text.replace(/[\\/:*?"<>|]+/g, '_').replace(/\s+/g, '_').slice(0, 120);
  return cleaned.replace(/[_.]+/g, '').length > 0 ? cleaned : 'host';
}

export function toPosix(filePath: string): string {
  return filePath.split(path.sep).join('/');
}

export function relativePosix(from: string, to: string): string {
  return toPosix(path.relative(from, to));
}

export function fileSize(file: string): number {
  return fs.statSync(file).size;
}

export interface WalkOptions {
  ignoreDirs?: string[];
  ignoreExtensions?: string[];
  maxFileSize?: number;
}

const DEFAULT_IGNORE_DIRS = [
  'node_modules',
  '.git',
  'dist',
  'build',
  'coverage',
  'bin',
  'obj',
  'target',
  '.idea',
  '.vscode',
];

const DEFAULT_IGNORE_EXTENSIONS = [
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.ico',
  '.pdf',
  '.docx',
  '.xlsx',
  '.zip',
  '.gz',
  '.tgz',
  '.7z',
  '.woff',
  '.woff2',
  '.ttf',
  '.eot',
  '.mp4',
  '.mov',
  '.exe',
  '.dll',
  '.so',
  '.node',
];

export interface WalkedFile {
  relative: string;
  absolute: string;
  size: number;
}

export function walkFiles(root: string, options: WalkOptions = {}): WalkedFile[] {
  const ignoreDirs = new Set(options.ignoreDirs ?? DEFAULT_IGNORE_DIRS);
  const ignoreExtensions = new Set(options.ignoreExtensions ?? DEFAULT_IGNORE_EXTENSIONS);
  const maxFileSize = options.maxFileSize ?? 1024 * 1024;
  const results: WalkedFile[] = [];

  const visit = (dir: string): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const absolute = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!ignoreDirs.has(entry.name)) {
          visit(absolute);
        }
        continue;
      }
      if (!entry.isFile()) {
        continue;
      }
      if (ignoreExtensions.has(path.extname(entry.name).toLowerCase())) {
        continue;
      }
      let size = 0;
      try {
        size = fs.statSync(absolute).size;
      } catch {
        continue;
      }
      if (size > maxFileSize) {
        continue;
      }
      results.push({
        relative: relativePosix(root, absolute),
        absolute,
        size,
      });
    }
  };

  visit(root);
  return results.sort((a, b) => a.relative.localeCompare(b.relative));
}

export function directoryHash(root: string): string {
  const files = walkFiles(root);
  const lines = files.map((file) => `${file.relative}:${sha256File(file.absolute)}`);
  return sha256Text(lines.join('\n'));
}

export function directoryHasContent(dir: string): boolean {
  if (!exists(dir)) {
    return false;
  }
  return fs.readdirSync(dir).length > 0;
}

export function copyFileEnsured(source: string, target: string): void {
  ensureDir(path.dirname(target));
  fs.copyFileSync(source, target);
}

export function removeDirectory(target: string): void {
  fs.rmSync(target, { recursive: true, force: true });
}

export function listDirectories(dir: string): string[] {
  if (!isDirectory(dir)) {
    return [];
  }
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

export function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}