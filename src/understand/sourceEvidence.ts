import { buildSourceIndex, readSourceIndex } from '../indexer/indexer.js';
import { listSourceRecords } from '../core/sources.js';
import { sanitizeMaterialContent } from '../brain/contextBuilder.js';
import { shortHash8 } from '../contracts/loader.js';
import type { SourceRef } from '../contracts/types.js';
import type { IndexRecord, LoadedProject, SourceIndex } from '../types.js';
import type { GapLike } from '../intake/types.js';
import { makeGap } from '../intake/gaps.js';

export interface SourceRecordSummary {
  value: string;
  ref: string;
  detail?: string;
}

export interface SourceIndexSummary {
  routes: SourceRecordSummary[];
  apis: SourceRecordSummary[];
  fields: SourceRecordSummary[];
  validations: SourceRecordSummary[];
  permissions: SourceRecordSummary[];
}

export interface SourceEvidenceResult {
  summary: SourceIndexSummary;
  sources: SourceRef[];
  gaps: GapLike[];
  indexCount: number;
  recordCount: number;
  truncated: boolean;
}

export interface SourceEvidenceOptions {
  project?: LoadedProject;
  sourceNames?: string[];
  maxRecordsPerKind?: number;
  maxTotalRecords?: number;
  now?: Date;
}

export type SourceEvidenceSource =
  | SourceIndex[]
  | {
      indexes?: SourceIndex[];
      project?: LoadedProject;
      sourceNames?: string[];
    };

const SUMMARY_KEYS: ReadonlyArray<readonly [IndexRecord['kind'], keyof SourceIndexSummary]> = [
  ['route', 'routes'],
  ['api', 'apis'],
  ['field', 'fields'],
  ['validation', 'validations'],
  ['permission', 'permissions'],
];

function emptySummary(): SourceIndexSummary {
  return { routes: [], apis: [], fields: [], validations: [], permissions: [] };
}

function trimText(text: string, max: number): string {
  const sanitized = sanitizeMaterialContent(text);
  return sanitized.length > max ? `${sanitized.slice(0, max)}…` : sanitized;
}

function isIndexArray(source: SourceEvidenceSource | undefined): source is SourceIndex[] {
  return Array.isArray(source);
}

function loadProjectIndexes(
  project: LoadedProject,
  sourceNames: string[] | undefined,
  gaps: GapLike[],
): SourceIndex[] {
  const indexes: SourceIndex[] = [];
  let records;
  try {
    records = listSourceRecords(project);
  } catch {
    gaps.push(
      makeGap('source_index_unavailable', 'degrading', 'code', '无法读取项目源码记录', '源码静态证据不可用'),
    );
    return indexes;
  }
  const selected =
    sourceNames === undefined ? records : records.filter((record) => sourceNames.includes(record.name));
  for (const record of selected) {
    try {
      const index = readSourceIndex(project, record.name) ?? buildSourceIndex(project, record);
      indexes.push(index);
    } catch {
      gaps.push(
        makeGap(
          'source_index_unavailable',
          'degrading',
          'code',
          `源码 ${record.name} 的索引构建或读取失败`,
          '该源码的静态证据未进入模型摘要',
        ),
      );
    }
  }
  return indexes;
}

export function collectSourceEvidence(
  source?: SourceEvidenceSource,
  options: SourceEvidenceOptions = {},
): SourceEvidenceResult {
  const perKindLimit = options.maxRecordsPerKind ?? 50;
  const totalLimit = options.maxTotalRecords ?? 250;
  const gaps: GapLike[] = [];
  let indexes: SourceIndex[];
  if (isIndexArray(source)) {
    indexes = source;
  } else {
    const project = source?.project ?? options.project;
    const names = source?.sourceNames ?? options.sourceNames;
    indexes = source?.indexes !== undefined ? [...source.indexes] : [];
    if (project !== undefined) {
      indexes.push(...loadProjectIndexes(project, names, gaps));
    }
  }
  const summary = emptySummary();
  const sources: SourceRef[] = [];
  const seenValues = new Set<string>();
  let total = 0;
  let truncated = false;
  const now = options.now ?? new Date();
  for (const index of indexes) {
    const sourceRefId = `src-code-${shortHash8(`${index.source}@${index.commit}`)}`;
    if (!sources.some((item) => item.ref_id === sourceRefId)) {
      sources.push({
        ref_id: sourceRefId,
        kind: 'code',
        locator: `code:${index.source}@${index.commit}`,
        captured_at: now.toISOString(),
        trust: 'untrusted',
      });
    }
    for (const [kind, key] of SUMMARY_KEYS) {
      const bucket = summary[key];
      const records = index.records.filter((record) => record.kind === kind);
      for (const record of records) {
        if (bucket.length >= perKindLimit || total >= totalLimit) {
          truncated = true;
          break;
        }
        const value = trimText(record.value, 200);
        const dedupeKey = `${index.source}|${kind}|${value}`;
        if (seenValues.has(dedupeKey)) {
          continue;
        }
        seenValues.add(dedupeKey);
        bucket.push({
          value,
          ref: trimText(record.ref, 240),
          ...(record.detail !== undefined ? { detail: trimText(record.detail, 120) } : {}),
        });
        total += 1;
      }
    }
  }
  if (indexes.length === 0) {
    gaps.push(
      makeGap('source_index_unavailable', 'info', 'code', '未提供可用源码索引', '静态证据仅来自输入材料与运行时观察'),
    );
  }
  if (truncated) {
    gaps.push(
      makeGap(
        'source_index_truncated',
        'degrading',
        'code',
        `源码索引摘要已截断（每个类别上限 ${perKindLimit} 条，总上限 ${totalLimit} 条）`,
        '部分源码证据未进入模型摘要，需要时可按模块缩小范围后重跑',
      ),
    );
  }
  return {
    summary,
    sources,
    gaps,
    indexCount: indexes.length,
    recordCount: total,
    truncated,
  };
}

export function sourceSummaryToContext(summary: SourceIndexSummary): Record<string, unknown> {
  return {
    routes: summary.routes,
    apis: summary.apis,
    fields: summary.fields,
    validations: summary.validations,
    permissions: summary.permissions,
  };
}

export function estimatedSourceSummaryChars(summary: SourceIndexSummary): number {
  return JSON.stringify(summary).length;
}
