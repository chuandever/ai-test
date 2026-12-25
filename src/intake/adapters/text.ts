import type { AdapterOutcome, InputAdapter, IntakeAdapterContext, IntakeMaterialInput } from '../types.js';
import { areaForMaterialKind, makeGap } from '../gaps.js';
import { extractTextDocument, readTextSource, type ExtractedTextDocument } from './source.js';

const TEXT_KINDS: ReadonlySet<string> = new Set(['doc', 'history_note', 'legacy_defect']);

export function extensionForFormat(format: ExtractedTextDocument['format']): string {
  switch (format) {
    case 'markdown':
      return '.md';
    case 'html':
      return '.html';
    case 'json':
      return '.json';
    case 'yaml':
      return '.yaml';
    case 'text':
    default:
      return '.txt';
  }
}

export function documentOutcome(
  input: IntakeMaterialInput,
  ctx: IntakeAdapterContext,
  adapter: string,
  doc: ExtractedTextDocument,
): AdapterOutcome {
  const text = doc.text;
  if (text.trim().length === 0) {
    return {
      adapter,
      title: doc.title,
      extracted: { status: 'degraded', summary: '材料内容为空' },
      gaps: [
        makeGap(
          'material_empty',
          'degrading',
          areaForMaterialKind(input.kind),
          `材料 ${input.material_id ?? input.source.locator} 内容为空`,
          '该材料未能提供可用信息',
        ),
      ],
      notes: input.notes,
    };
  }
  return {
    adapter,
    title: doc.title,
    extracted: {
      status: 'ok',
      text,
      summary: doc.summary,
    },
    content: text,
    contentExtension: extensionForFormat(doc.format),
    gaps: [],
    notes: input.notes,
  };
}

export function readFailureOutcome(
  input: IntakeMaterialInput,
  adapter: string,
  code: string,
  message: string,
): AdapterOutcome {
  return {
    adapter,
    title: input.title,
    extracted: { status: 'degraded', summary: message },
    gaps: [
      makeGap(
        code,
        'degrading',
        areaForMaterialKind(input.kind),
        message,
        '该材料在本轮被跳过，模型仅使用其余可用输入',
        { needed_from: input.source.locator },
      ),
    ],
    notes: input.notes,
  };
}

export class TextAdapter implements InputAdapter {
  readonly kind = 'text-structured';

  accepts(input: IntakeMaterialInput): boolean {
    return TEXT_KINDS.has(input.kind);
  }

  normalize(input: IntakeMaterialInput, ctx: IntakeAdapterContext): AdapterOutcome {
    const read = readTextSource(input, ctx);
    if (!read.ok) {
      return readFailureOutcome(input, this.kind, read.code, read.message);
    }
    const doc = extractTextDocument(read.text, input.source.locator, input.title);
    return documentOutcome(input, ctx, this.kind, doc);
  }
}
