import { inflateSync } from 'node:zlib';

import type { AdapterOutcome, InputAdapter, IntakeAdapterContext, IntakeMaterialInput } from '../types.js';
import { makeGap } from '../gaps.js';
import { baseName, readBinarySource, stripExtension, truncateText } from './source.js';

function decodePdfLiteral(literal: string): string {
  let result = '';
  for (let index = 0; index < literal.length; index += 1) {
    const char = literal[index];
    if (char !== '\\') {
      result += char;
      continue;
    }
    const next = literal[index + 1];
    if (next === undefined) {
      break;
    }
    index += 1;
    switch (next) {
      case 'n':
        result += '\n';
        break;
      case 'r':
        result += '\r';
        break;
      case 't':
        result += '\t';
        break;
      case 'b':
        result += '\b';
        break;
      case 'f':
        result += '\f';
        break;
      case '(':
      case ')':
      case '\\':
        result += next;
        break;
      case '\n':
        break;
      case '\r':
        if (literal[index + 1] === '\n') {
          index += 1;
        }
        break;
      default: {
        const octal = /^[0-7]{1,3}/.exec(literal.slice(index));
        if (octal) {
          result += String.fromCharCode(parseInt(octal[0], 8));
          index += octal[0].length - 1;
        } else {
          result += next;
        }
      }
    }
  }
  return result;
}

function extractLiterals(segment: string): string[] {
  const parts: string[] = [];
  const pattern = /\((?:\\(?:[\s\S])|[^\\)\\])*\)/g;
  for (const match of segment.matchAll(pattern)) {
    parts.push(decodePdfLiteral(match[0].slice(1, -1)));
  }
  return parts;
}

/** 从 PDF 内容流里抽取文本层；只依赖 zlib，不引入原生或第三方 PDF 库。 */
export function extractPdfText(bytes: Buffer): string {
  const raw = bytes.toString('latin1');
  if (!raw.includes('%PDF-')) {
    return '';
  }
  const chunks: string[] = [];
  let cursor = 0;
  for (;;) {
    const streamStart = raw.indexOf('stream', cursor);
    if (streamStart === -1) {
      break;
    }
    let dataStart = streamStart + 6;
    if (raw[dataStart] === '\r') {
      dataStart += 1;
    }
    if (raw[dataStart] === '\n') {
      dataStart += 1;
    }
    const end = raw.indexOf('endstream', dataStart);
    if (end === -1) {
      break;
    }
    cursor = end + 'endstream'.length;
    const dictStart = Math.max(0, streamStart - 400);
    const dict = raw.slice(dictStart, streamStart);
    let data: Buffer = bytes.subarray(dataStart, end);
    if (/\/FlateDecode/.test(dict)) {
      try {
        data = inflateSync(data);
      } catch {
        continue;
      }
    }
    const content = data.toString('latin1');
    for (const arrayMatch of content.matchAll(/\[([\s\S]*?)\]\s*TJ/g)) {
      chunks.push(...extractLiterals(arrayMatch[1] ?? ''));
    }
    for (const literalMatch of content.matchAll(/\((?:\\(?:[\s\S])|[^\\)\\])*\)\s*(?:Tj|')/g)) {
      chunks.push(...extractLiterals(literalMatch[0]));
    }
  }
  return chunks
    .join(' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .trim();
}

export class PdfAdapter implements InputAdapter {
  readonly kind = 'pdf';

  accepts(input: IntakeMaterialInput): boolean {
    return input.kind === 'pdf';
  }

  normalize(input: IntakeMaterialInput, ctx: IntakeAdapterContext): AdapterOutcome {
    const title = input.title ?? stripExtension(baseName(input.source.locator)) ?? 'pdf';
    const read = readBinarySource(input, ctx);
    if (!read.ok) {
      return {
        adapter: this.kind,
        title,
        extracted: { status: 'degraded', summary: read.message },
        gaps: [
          makeGap('material_unreadable', 'degrading', 'requirement', read.message, 'PDF 材料被跳过', {
            needed_from: input.source.locator,
          }),
        ],
        notes: input.notes,
      };
    }
    const text = extractPdfText(read.bytes);
    if (text.length === 0) {
      const isPdf = read.bytes.toString('latin1', 0, Math.min(read.bytes.length, 8)).includes('%PDF-');
      const message = isPdf
        ? `PDF ${input.material_id ?? title} 未检测到可抽取的文本层`
        : `PDF 文件头无效：${input.source.locator}`;
      return {
        adapter: this.kind,
        title,
        extracted: { status: 'degraded', summary: message },
        ...(isPdf && read.sourcePath !== undefined
          ? { sourceFile: read.sourcePath, contentExtension: '.pdf' }
          : {}),
        gaps: [
          makeGap(
            isPdf ? 'pdf_no_text_layer' : 'material_unreadable',
            'degrading',
            'requirement',
            message,
            isPdf ? 'PDF 可能为扫描件，需人工补充文字描述' : '该材料被跳过',
            { needed_from: input.source.locator },
          ),
        ],
        notes: input.notes,
      };
    }
    return {
      adapter: this.kind,
      title,
      extracted: { status: 'ok', text, summary: truncateText(text, 200) },
      content: text,
      contentExtension: '.txt',
      gaps: [],
      notes: input.notes,
    };
  }
}
