import fs from 'node:fs';
import path from 'node:path';

import { AitestError } from './errors.js';
import { DOCUMENT_ARCHIVE_LIMITS, extractZipFile, readZipEntries } from './zip.js';
import { ensureDir, removeDirectory } from './fsx.js';

export type DocumentFormat = 'csv' | 'json' | 'text' | 'docx';

export interface ParsedDocument {
  format: DocumentFormat;
  text: string;
  /** CSV 的行列；其余格式为空数组。 */
  rows: string[][];
  json?: unknown;
}

const EXTENSION_FORMAT: Record<string, DocumentFormat> = {
  '.csv': 'csv',
  '.json': 'json',
  '.txt': 'text',
  '.log': 'text',
  '.md': 'text',
  '.docx': 'docx',
};

export function detectDocumentFormat(
  file: string,
  declared?: string,
): DocumentFormat {
  const normalized = (declared ?? 'auto').toLowerCase();
  if (normalized !== 'auto') {
    if (normalized === 'txt') {
      return 'text';
    }
    if (['csv', 'json', 'text', 'docx'].includes(normalized)) {
      return normalized as DocumentFormat;
    }
    throw new AitestError('BLOCKED', `不支持的文档格式：${declared}`, {
      hint: '当前支持 csv、json、text、docx；其他格式会记为 blocked:tool。',
      details: { reason_code: 'document_format_unsupported' },
    });
  }
  const extension = path.extname(file).toLowerCase();
  const detected = EXTENSION_FORMAT[extension];
  if (!detected) {
    throw new AitestError('BLOCKED', `无法识别的文档格式：${extension || '无扩展名'}`, {
      hint: '用 format 显式声明 csv、json、text 或 docx。',
      details: { reason_code: 'document_format_unsupported' },
    });
  }
  return detected;
}

/** 解析带引号、逗号与换行的 CSV，供表格逐行比对使用。 */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quoted) {
      if (char === '"' && text[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else if (char === '"') {
        quoted = false;
      } else {
        cell += char;
      }
      continue;
    }
    if (char === '"') {
      quoted = true;
    } else if (char === ',') {
      row.push(cell.trim());
      cell = '';
    } else if (char === '\n') {
      row.push(cell.trim());
      if (row.some((value) => value.length > 0)) {
        rows.push(row);
      }
      row = [];
      cell = '';
    } else if (char !== '\r') {
      cell += char;
    }
  }
  row.push(cell.trim());
  if (row.some((value) => value.length > 0)) {
    rows.push(row);
  }
  return rows;
}

function decodeXml(text: string): string {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

/**
 * 文档解析失败属于工具/输入问题，不是被测系统失败：
 * 统一判 blocked:tool，避免把损坏文件、非 zip 记成产品断言失败。
 */
function documentParseError(message: string, hint?: string): AitestError {
  return new AitestError('BLOCKED', message, {
    hint: hint ?? '确认下载的是完整文件；无法解析时记为 blocked:tool，不判通过。',
    details: { reason_code: 'document_parse_failed' },
  });
}

/**
 * docx 本质是 zip + word/document.xml；用内置 zip 读取，避免新增解析依赖。
 * 只抽取正文文本，不处理样式、批注、页眉页脚。
 */
export function extractDocxText(file: string): string {
  let entries: Array<{ name: string; size: number }>;
  try {
    entries = readZipEntries(file, DOCUMENT_ARCHIVE_LIMITS);
  } catch (error) {
    throw toDocumentParseError(error);
  }
  if (!entries.some((entry) => entry.name === 'word/document.xml')) {
    throw documentParseError('docx 中缺少 word/document.xml，无法抽取正文');
  }
  const tempDir = path.join(
    path.dirname(file),
    `.docx-${path.basename(file).replace(/[^A-Za-z0-9._-]/g, '_')}-${process.pid}`,
  );
  ensureDir(tempDir);
  try {
    try {
      extractZipFile(file, tempDir, DOCUMENT_ARCHIVE_LIMITS);
    } catch (error) {
      throw toDocumentParseError(error);
    }
    const xml = fs.readFileSync(path.join(tempDir, 'word', 'document.xml'), 'utf8');
    // 至少做一次结构校验：缺根元素或未闭合的文档按解析失败处理，而不是产出半截文本。
    if (!xml.includes('<w:document') || !xml.includes('</w:document>')) {
      throw documentParseError('docx 正文结构损坏：缺少完整的 w:document 根元素');
    }
    return decodeXml(
      xml
        .replace(/<w:tab\/>/g, '\t')
        .replace(/<\/w:p>/g, '\n')
        .replace(/<[^>]+>/g, ''),
    ).trim();
  } finally {
    removeDirectory(tempDir);
  }
}

function toDocumentParseError(error: unknown): AitestError {
  if (error instanceof AitestError) {
    if (error.details?.reason_code === 'document_parse_failed') {
      return error;
    }
    return documentParseError(error.message, error.hint);
  }
  return documentParseError(
    `文档解析失败：${error instanceof Error ? error.message : String(error)}`,
  );
}

export function parseDocument(file: string, declared?: string): ParsedDocument {
  if (!fs.existsSync(file)) {
    throw documentParseError(`文档不存在：${file}`, '确认下载步骤成功且 file_from/path 指向实际文件。');
  }
  const format = detectDocumentFormat(file, declared);
  if (format === 'csv') {
    const text = fs.readFileSync(file, 'utf8');
    return { format, text, rows: parseCsv(text) };
  }
  if (format === 'json') {
    const text = fs.readFileSync(file, 'utf8');
    let json: unknown;
    try {
      json = JSON.parse(text) as unknown;
    } catch (error) {
      throw new AitestError('BLOCKED', `JSON 解析失败：${(error as Error).message}`, {
        hint: '确认下载的是完整 JSON；解析失败记为 blocked:tool，不判通过。',
        details: { reason_code: 'document_parse_failed' },
      });
    }
    return { format, text, rows: [], json };
  }
  if (format === 'docx') {
    const text = extractDocxText(file);
    return { format, text, rows: [] };
  }
  const text = fs.readFileSync(file, 'utf8');
  return { format, text, rows: [] };
}