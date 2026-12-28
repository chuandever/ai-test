import fs from 'node:fs';
import path from 'node:path';

import { buildSourceIndex, readSourceIndex, summarizeIndex } from '../../indexer/indexer.js';
import { listSourceRecords } from '../../core/sources.js';
import { nowIso } from '../../core/fsx.js';
import type { SourceRecord } from '../../types.js';
import type { AdapterOutcome, InputAdapter, IntakeAdapterContext, IntakeMaterialInput } from '../types.js';
import { makeGap } from '../gaps.js';
import { sanitizeLocator } from '../credentials.js';
import { baseName, stripExtension } from './source.js';

const MAX_SUMMARY_CHARS = 8000;

function deriveSourceName(input: IntakeMaterialInput): string {
  if (input.index_name !== undefined && input.index_name.trim() !== '') {
    return input.index_name.trim();
  }
  const base = baseName(input.source.locator).replace(/\.git$/i, '');
  return stripExtension(base) || 'source';
}

function clipSummary(text: string): string {
  return text.length > MAX_SUMMARY_CHARS ? `${text.slice(0, MAX_SUMMARY_CHARS)}…` : text;
}

function summarizeFromIndex(index: ReturnType<typeof readSourceIndex>): string | undefined {
  if (index === undefined) {
    return undefined;
  }
  const lines = summarizeIndex(index, 5);
  lines.unshift(`索引记录 ${index.records.length} 条，文件 ${index.files_scanned} 个`);
  return clipSummary(lines.join('\n'));
}

export class CodeRefAdapter implements InputAdapter {
  readonly kind = 'code-ref';

  accepts(input: IntakeMaterialInput): boolean {
    return input.kind === 'code_ref';
  }

  normalize(input: IntakeMaterialInput, ctx: IntakeAdapterContext): AdapterOutcome {
    const name = deriveSourceName(input);
    const locator = sanitizeLocator(input.source.locator);
    const title = input.title ?? name;
    const gaps: AdapterOutcome['gaps'] = [];

    let summary: string | undefined;
    if (typeof input.index_summary === 'string' && input.index_summary.trim() !== '') {
      summary = clipSummary(input.index_summary.trim());
    }

    if (summary === undefined && ctx.sourceIndexes !== undefined) {
      const matched = ctx.sourceIndexes.find(
        (item) => item.source === name || item.source === input.index_name,
      );
      summary = summarizeFromIndex(matched);
    }

    if (summary === undefined && ctx.project !== undefined) {
      summary = this.fromProject(ctx, input, name);
    }

    if (summary === undefined) {
      const message = `未找到源码索引：${name}（${locator}）`;
      return {
        adapter: this.kind,
        title,
        extracted: { status: 'degraded', summary: message },
        gaps: [
          makeGap(
            'code_index_unavailable',
            'degrading',
            'code',
            message,
            '源码证据未进入模型摘要，理解阶段只能依赖需求/运行时证据',
            { needed_from: input.source.locator },
          ),
        ],
        notes: input.notes,
      };
    }

    if (input.source.kind === 'repo' && input.source.commit === undefined && input.source.ref === undefined) {
      gaps.push(
        makeGap(
          'code_ref_unpinned',
          'info',
          'code',
          `源码引用 ${name} 未记录 commit 或 ref`,
          '源码证据与版本对应关系只能依赖索引记录',
          { needed_from: input.source.locator },
        ),
      );
    }

    const firstLine = summary.split('\n')[0] ?? `源码摘要：${name}`;
    return {
      adapter: this.kind,
      title,
      extracted: {
        status: 'ok',
        summary: firstLine.slice(0, 200),
        text: summary,
        structured_ref: `source-index:${name}`,
      },
      content: summary,
      contentExtension: '.md',
      gaps,
      notes: input.notes,
    };
  }

  private fromProject(ctx: IntakeAdapterContext, input: IntakeMaterialInput, name: string): string | undefined {
    const project = ctx.project;
    if (project === undefined) {
      return undefined;
    }
    try {
      const records = listSourceRecords(project);
      const existing = records.find((record) => record.name === name);
      if (existing !== undefined) {
        const index = readSourceIndex(project, existing.name) ?? buildSourceIndex(project, existing);
        return summarizeFromIndex(index);
      }
      const prebuilt = readSourceIndex(project, name);
      if (prebuilt !== undefined) {
        return summarizeFromIndex(prebuilt);
      }
      if (input.source.kind !== 'file') {
        return undefined;
      }
      const localPath = path.resolve(ctx.baseDir ?? process.cwd(), input.source.locator.replace(/^file:/, ''));
      if (!fs.existsSync(localPath) || !fs.statSync(localPath).isDirectory()) {
        return undefined;
      }
      const record: SourceRecord = {
        id: name,
        name,
        kind: 'local',
        locator: localPath,
        added_at: nowIso(ctx.now),
        stack: [],
        status: 'ready',
      };
      const index = buildSourceIndex(project, record);
      return summarizeFromIndex(index);
    } catch {
      return undefined;
    }
  }
}
