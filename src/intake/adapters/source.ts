import fs from 'node:fs';
import path from 'node:path';

import YAML from 'yaml';

import type { IntakeAdapterContext, IntakeMaterialInput } from '../types.js';

export interface TextSourceSuccess {
  ok: true;
  text: string;
  sourcePath?: string;
}

export interface SourceFailure {
  ok: false;
  code: string;
  message: string;
}

export type TextSourceResult = TextSourceSuccess | SourceFailure;

export function baseName(locator: string): string {
  const cleaned = locator.replace(/[?#].*$/, '');
  const normalized = cleaned.replace(/\\/g, '/');
  const parts = normalized.split('/').filter((part) => part.length > 0);
  return parts[parts.length - 1] ?? cleaned;
}

export function stripExtension(name: string): string {
  const ext = path.extname(name);
  return ext.length > 0 ? name.slice(0, -ext.length) : name;
}

export function resolveLocalPath(locator: string, baseDir: string | undefined): string {
  const raw = locator.startsWith('file:') ? locator.slice(5) : locator;
  if (raw.startsWith('/')) {
    return raw;
  }
  return path.resolve(baseDir ?? process.cwd(), raw);
}

export function readTextSource(
  input: IntakeMaterialInput,
  ctx: IntakeAdapterContext,
): TextSourceResult {
  if (input.content !== undefined) {
    return { ok: true, text: input.content };
  }
  const source = input.source;
  switch (source.kind) {
    case 'file': {
      const file = resolveLocalPath(source.locator, ctx.baseDir);
      try {
        const stat = fs.statSync(file);
        if (!stat.isFile()) {
          return { ok: false, code: 'material_unreadable', message: `材料路径不是文件：${source.locator}` };
        }
        return { ok: true, text: fs.readFileSync(file, 'utf8'), sourcePath: file };
      } catch {
        return { ok: false, code: 'material_unreadable', message: `无法读取材料文件：${source.locator}` };
      }
    }
    case 'text':
      return { ok: false, code: 'material_unreadable', message: '文本材料缺少 content 或 locator 内容' };
    case 'url':
      return {
        ok: false,
        code: 'material_url_not_fetched',
        message: `外部 URL 材料未内联，未自动抓取：${source.locator}`,
      };
    case 'repo':
      return { ok: false, code: 'material_unreadable', message: `源码材料应使用 code_ref 类型：${source.locator}` };
    case 'env': {
      const value = ctx.env?.[source.locator];
      if (typeof value === 'string' && value.trim().length > 0) {
        return { ok: true, text: value };
      }
      return { ok: false, code: 'material_unreadable', message: `环境变量材料未设置：${source.locator}` };
    }
    default:
      return { ok: false, code: 'material_unreadable', message: `不支持的来源类型：${String(source.kind)}` };
  }
}

export interface BinarySourceSuccess {
  ok: true;
  bytes: Buffer;
  sourcePath?: string;
}

export type BinarySourceResult = BinarySourceSuccess | SourceFailure;

export function readBinarySource(
  input: IntakeMaterialInput,
  ctx: IntakeAdapterContext,
): BinarySourceResult {
  if (input.content !== undefined) {
    return { ok: true, bytes: Buffer.from(input.content, 'utf8') };
  }
  const source = input.source;
  if (source.kind !== 'file') {
    return { ok: false, code: 'material_unreadable', message: `二进制材料需要本地文件来源：${source.locator}` };
  }
  const file = resolveLocalPath(source.locator, ctx.baseDir);
  try {
    return { ok: true, bytes: fs.readFileSync(file), sourcePath: file };
  } catch {
    return { ok: false, code: 'material_unreadable', message: `无法读取材料文件：${source.locator}` };
  }
}

export function truncateText(text: string, max = 240): string {
  const trimmed = text.trim();
  return trimmed.length > max ? `${trimmed.slice(0, max)}…` : trimmed;
}

function decodeEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&amp;/gi, '&');
}

function stripTags(text: string): string {
  return decodeEntities(text.replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

export interface ExtractedTextDocument {
  format: 'markdown' | 'html' | 'json' | 'yaml' | 'text';
  text: string;
  title?: string;
  headings: string[];
  summary: string;
}

function firstMeaningfulLine(text: string): string | undefined {
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.length === 0 || trimmed.startsWith('#')) {
      continue;
    }
    return trimmed;
  }
  return undefined;
}

function markdownHeadings(text: string): string[] {
  const headings: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s{0,3}#{1,6}\s+(.+?)\s*$/.exec(line);
    if (match?.[1]) {
      headings.push(match[1].trim());
    }
  }
  return headings;
}

function extractHtml(content: string, fallbackTitle: string): ExtractedTextDocument {
  const headings = Array.from(content.matchAll(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi))
    .map((match) => stripTags(match[2] ?? ''))
    .filter((item) => item.length > 0);
  const titleTag = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(content)?.[1];
  const body = content
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<\/(?:p|div|li|tr|h[1-6]|section|article|br)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');
  const text = decodeEntities(body)
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();
  const title = headings[0] ?? (titleTag ? stripTags(titleTag) : undefined) ?? fallbackTitle;
  return {
    format: 'html',
    text,
    title,
    headings,
    summary: truncateText(firstMeaningfulLine(text) ?? title, 200),
  };
}

function extractStructured(content: string, format: 'json' | 'yaml', fallbackTitle: string): ExtractedTextDocument {
  let parsed: unknown;
  try {
    parsed = format === 'json' ? JSON.parse(content) : YAML.parse(content);
  } catch {
    return extractPlainText(content, 'text', fallbackTitle);
  }
  if (typeof parsed !== 'object' || parsed === null) {
    return extractPlainText(content, 'text', fallbackTitle);
  }
  if (Array.isArray(parsed)) {
    return {
      format,
      text: content,
      title: fallbackTitle,
      headings: [],
      summary: `结构化文档：数组 ${parsed.length} 项`,
    };
  }
  const record = parsed as Record<string, unknown>;
  const rawTitle = record.title ?? record.name;
  const title = typeof rawTitle === 'string' && rawTitle.trim().length > 0 ? rawTitle.trim() : fallbackTitle;
  const keys = Object.keys(record);
  return {
    format,
    text: content,
    title,
    headings: [],
    summary: `结构化文档：${keys.slice(0, 8).join(', ')}${keys.length > 8 ? ' …' : ''}`,
  };
}

function extractPlainText(
  content: string,
  format: 'markdown' | 'text',
  fallbackTitle: string,
): ExtractedTextDocument {
  const headings = format === 'markdown' ? markdownHeadings(content) : [];
  const title = headings[0] ?? fallbackTitle;
  const summary = truncateText(firstMeaningfulLine(content) ?? title, 200);
  return { format, text: content, title, headings, summary };
}

export function extractTextDocument(
  content: string,
  locator: string,
  declaredTitle?: string,
): ExtractedTextDocument {
  const ext = path.extname(locator.replace(/[?#].*$/, '')).toLowerCase();
  const fallbackTitle = declaredTitle ?? stripExtension(baseName(locator)) ?? 'document';
  const trimmed = content.trimStart();
  if (ext === '.html' || ext === '.htm' || /^<!doctype html/i.test(trimmed) || /^<html[\s>]/i.test(trimmed)) {
    return extractHtml(content, fallbackTitle);
  }
  if (ext === '.json' || trimmed.startsWith('{') || trimmed.startsWith('[')) {
    return extractStructured(content, 'json', fallbackTitle);
  }
  if (ext === '.yaml' || ext === '.yml') {
    return extractStructured(content, 'yaml', fallbackTitle);
  }
  if (ext === '.md' || ext === '.markdown') {
    return extractPlainText(content, 'markdown', fallbackTitle);
  }
  if (ext === '' && /^\s{0,3}#{1,6}\s+\S/m.test(content)) {
    return extractPlainText(content, 'markdown', fallbackTitle);
  }
  return extractPlainText(content, 'text', fallbackTitle);
}
