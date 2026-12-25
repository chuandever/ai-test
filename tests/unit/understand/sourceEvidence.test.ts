import fs from 'node:fs';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { writeSourceRecord } from '../../../src/core/sources.js';
import type { SourceIndex } from '../../../src/types.js';
import {
  collectSourceEvidence,
  estimatedSourceSummaryChars,
  sourceSummaryToContext,
} from '../../../src/understand/sourceEvidence.js';
import { cleanup, createTestProject, tempDir } from '../../helpers.js';

const dirs: string[] = [];
const now = new Date('2026-12-25T05:00:00.000Z');

afterEach(() => {
  while (dirs.length > 0) {
    cleanup(dirs.pop() as string);
  }
});

function makeIndex(source: string, commit: string, records: SourceIndex['records']): SourceIndex {
  const summary: Record<string, number> = {};
  for (const record of records) {
    summary[record.kind] = (summary[record.kind] ?? 0) + 1;
  }
  return {
    source,
    kind: 'local',
    commit,
    indexed_at: now.toISOString(),
    files_scanned: 3,
    records,
    summary,
  };
}

describe('collectSourceEvidence', () => {
  it('按类别裁剪、去重、脱敏并生成源码来源', () => {
    const index = makeIndex('demo', 'abc123', [
      { kind: 'route', file: 'app.ts', line: 1, value: '/login', detail: 'get', ref: 'demo@abc123:app.ts:1' },
      { kind: 'route', file: 'app.ts', line: 2, value: '/login', detail: 'get', ref: 'demo@abc123:app.ts:2' },
      { kind: 'api', file: 'app.ts', line: 3, value: '/api/items?token=secret', detail: 'GET', ref: 'demo@abc123:app.ts:3' },
      { kind: 'field', file: 'form.ts', line: 4, value: 'username', ref: 'demo@abc123:form.ts:4' },
      { kind: 'validation', file: 'form.ts', line: 5, value: 'required: true', ref: 'demo@abc123:form.ts:5' },
      { kind: 'permission', file: 'auth.ts', line: 6, value: 'admin:read', ref: 'demo@abc123:auth.ts:6' },
      { kind: 'module', file: 'app.ts', line: 7, value: 'orders', ref: 'demo@abc123:app.ts:7' },
      { kind: 'symbol', file: 'app.ts', line: 8, value: 'loadItems', ref: 'demo@abc123:app.ts:8' },
    ]);
    const result = collectSourceEvidence([index], { now });
    expect(result.indexCount).toBe(1);
    expect(result.recordCount).toBe(5);
    expect(result.truncated).toBe(false);
    expect(result.summary.routes).toHaveLength(1);
    expect(result.summary.routes[0]).toEqual({
      value: '/login',
      ref: 'demo@abc123:app.ts:1',
      detail: 'get',
    });
    expect(result.summary.apis[0]?.value).not.toContain('secret');
    expect(result.summary.fields[0]?.value).toBe('username');
    expect(result.summary.validations).toHaveLength(1);
    expect(result.summary.permissions).toHaveLength(1);
    expect(result.sources).toHaveLength(1);
    expect(result.sources[0]).toMatchObject({ kind: 'code', locator: 'code:demo@abc123', trust: 'untrusted' });
    expect(result.gaps).toEqual([]);
    const context = sourceSummaryToContext(result.summary);
    expect(Object.keys(context).sort()).toEqual(['apis', 'fields', 'permissions', 'routes', 'validations']);
    expect(estimatedSourceSummaryChars(result.summary)).toBeGreaterThan(0);
    expect(
      collectSourceEvidence({
        indexes: [index, makeIndex('demo', 'abc123', index.records.slice(0, 1))],
      }, { now }).sources,
    ).toHaveLength(1);
  });

  it('超限截断、空索引提示与长文本截断', () => {
    const records: SourceIndex['records'] = Array.from({ length: 4 }, (_, index) => ({
      kind: 'api',
      file: `f${index}.ts`,
      line: index + 1,
      value: `/api/${index}/${'x'.repeat(250)}`,
      detail: 'd'.repeat(200),
      ref: `demo@c:f${index}.ts:${index + 1}`,
    }));
    const result = collectSourceEvidence([makeIndex('demo', 'c', records)], {
      maxRecordsPerKind: 2,
      maxTotalRecords: 2,
      now,
    });
    expect(result.summary.apis).toHaveLength(2);
    expect(result.truncated).toBe(true);
    expect(result.gaps.some((gap) => gap.code === 'source_index_truncated')).toBe(true);
    expect(result.summary.apis[0]?.value.endsWith('…')).toBe(true);
    expect(result.summary.apis[0]?.detail?.endsWith('…')).toBe(true);

    const none = collectSourceEvidence(undefined, { now });
    expect(none.indexCount).toBe(0);
    expect(none.gaps[0]?.code).toBe('source_index_unavailable');
    expect(none.gaps[0]?.severity).toBe('info');
  });

  it('项目模式读取已建索引或按记录构建索引，损坏时降级', () => {
    const project = createTestProject({ name: 'src-proj' });
    dirs.push(project.dir);
    const srcDir = tempDir('aitest-src-');
    dirs.push(srcDir);
    fs.writeFileSync(path.join(srcDir, 'app.ts'), "router.get('/home', handler);\n", 'utf8');
    project.data.sources.push('local-src');
    writeSourceRecord(project, {
      id: 'local-src',
      name: 'local-src',
      kind: 'local',
      locator: srcDir,
      added_at: now.toISOString(),
      stack: ['typescript'],
      status: 'ready',
    });
    const first = collectSourceEvidence({ project }, { now });
    expect(first.indexCount).toBe(1);
    expect(first.summary.routes[0]?.value).toBe('/home');
    const second = collectSourceEvidence({ project, sourceNames: ['local-src'] }, { now });
    expect(second.indexCount).toBe(1);
    const filtered = collectSourceEvidence({ project, sourceNames: ['other'] }, { now });
    expect(filtered.indexCount).toBe(0);
    expect(filtered.gaps[0]?.code).toBe('source_index_unavailable');

    fs.mkdirSync(path.join(project.dir, 'sources'), { recursive: true });
    fs.writeFileSync(path.join(project.dir, 'sources', 'broken.yaml'), ': : bad', 'utf8');
    project.data.sources.push('broken');
    const broken = collectSourceEvidence({ project }, { now });
    expect(broken.gaps.some((gap) => gap.code === 'source_index_unavailable' && gap.severity === 'degrading')).toBe(true);
  });

  it('索引数组与对象两种入参形态等价', () => {
    const index = makeIndex('obj', 'c1', [
      { kind: 'route', file: 'a.ts', line: 1, value: '/x', ref: 'obj@c1:a.ts:1' },
    ]);
    const fromArray = collectSourceEvidence([index], { now });
    const fromObject = collectSourceEvidence({ indexes: [index] }, { now });
    expect(fromObject.summary).toEqual(fromArray.summary);
    expect(fromObject.sources).toEqual(fromArray.sources);
  });
});
