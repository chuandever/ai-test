import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { parseDocument } from '../../src/core/document.js';
import {
  parseCaseDefinition,
  runCase,
} from '../../src/core/caseRunner.js';
import type { DownloadInput, DownloadOutcome } from '../../src/core/caseRunner.js';
import { sha256File } from '../../src/core/fsx.js';
import { createZip } from '../../src/core/zip.js';
import type { CaseDefinition } from '../../src/types.js';
import { FakeCaseDriver, cleanup, createTestProject } from '../helpers.js';

const dirs: string[] = [];

function project() {
  const created = createTestProject();
  dirs.push(created.dir);
  return created;
}

function definition(raw: Record<string, unknown>): CaseDefinition {
  const validation = parseCaseDefinition(raw);
  if (!validation.definition) {
    throw new Error(validation.errors.join('; '));
  }
  return validation.definition;
}

function writeProjectFile(projectDir: string, relative: string, content: string | Buffer): string {
  const file = path.join(projectDir, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  return file;
}

class DownloadDriver extends FakeCaseDriver {
  readonly downloadCalls: DownloadInput[] = [];
  file = '';
  filename = 'report.csv';
  contentType: string | undefined = 'text/csv';
  rows: string[] = [];

  async download(input: DownloadInput): Promise<DownloadOutcome> {
    this.downloadCalls.push(input);
    return {
      record: {
        filename: this.filename,
        ...(this.contentType ? { content_type: this.contentType } : {}),
        size: fs.statSync(this.file).size,
        sha256: sha256File(this.file),
        evidence_path: path.relative(path.dirname(this.file), this.file),
      },
      file: this.file,
      evidence: {
        kind: 'file',
        path: this.file,
        captured_at: '2026-01-01T00:00:00.000Z',
        note: this.filename,
      },
    };
  }

  override async texts(): Promise<string[]> {
    return this.rows;
  }
}

afterEach(() => {
  while (dirs.length > 0) {
    cleanup(dirs.pop() as string);
  }
});

describe('OPT-15 文档解析', () => {
  it('CSV 支持引号、逗号与换行', () => {
    const root = project();
    const file = writeProjectFile(
      root.dir,
      'files/report.csv',
      'name,value\n"含,逗号",1\n"含""引号""",2\n',
    );
    const parsed = parseDocument(file, 'auto');
    expect(parsed.format).toBe('csv');
    expect(parsed.rows).toEqual([
      ['name', 'value'],
      ['含,逗号', '1'],
      ['含"引号"', '2'],
    ]);
  });

  it('docx 通过内置 zip 抽取正文，不依赖额外解析包', () => {
    const root = project();
    const xml =
      '<w:document><w:body><w:p><w:r><w:t>报告标题</w:t></w:r></w:p>' +
      '<w:p><w:r><w:t>老化率 12%</w:t></w:r></w:p></w:body></w:document>';
    const zip = createZip([
      { name: 'word/document.xml', data: Buffer.from(xml, 'utf8') },
      { name: '[Content_Types].xml', data: Buffer.from('<Types/>', 'utf8') },
    ]);
    const file = writeProjectFile(root.dir, 'files/report.docx', zip);
    const parsed = parseDocument(file, 'auto');
    expect(parsed.format).toBe('docx');
    expect(parsed.text).toContain('报告标题');
    expect(parsed.text).toContain('老化率 12%');
  });

  it('不支持的格式给出可识别原因码', () => {
    const root = project();
    const file = writeProjectFile(root.dir, 'files/report.xlsx', 'not-a-real-xlsx');
    expect(() => parseDocument(file, 'auto')).toThrowError(/无法识别的文档格式/);
    try {
      parseDocument(file, 'auto');
    } catch (error) {
      expect((error as { details?: { reason_code?: string } }).details?.reason_code).toBe(
        'document_format_unsupported',
      );
    }
  });
});

describe('OPT-15 下载与文件比对', () => {
  it('下载后可按大小、哈希、文件名与内容校验', async () => {
    const root = project();
    const csv = 'name,value\n甲,1\n乙,2\n';
    const file = writeProjectFile(root.dir, 'files/report.csv', csv);
    const driver = new DownloadDriver();
    driver.file = file;
    driver.rows = ['甲\t1', '乙\t2'];
    const def = definition({
      id: 'download-file',
      title: '下载并校验',
      steps: [
        { id: 'get', action: 'download', selector: '#export', name: 'report.csv' },
        {
          action: 'expect_file',
          file_from: 'get',
          filename_contains: 'report',
          min_size: 1,
          sha256: sha256File(file),
          mime_contains: 'csv',
        },
        { action: 'expect_document', file_from: 'get', format: 'csv', contains: ['甲'] },
        {
          action: 'expect_document',
          file_from: 'get',
          format: 'csv',
          table_selector: '#table',
          has_header: true,
        },
      ],
    });
    const result = await runCase({
      project: root,
      definition: def,
      caseFile: 'download.yaml',
      driver,
      runId: 'run',
    });
    expect(result.status).toBe('passed');
    expect(result.downloads?.[0]).toMatchObject({ step_id: 'get', filename: 'report.csv' });
    expect(result.steps[1].assertions.every((item) => item.passed)).toBe(true);
    expect(result.steps[3].assertions[0]).toMatchObject({ kind: 'tableEquals', passed: true });
  });

  it('表格值不一致时指出行列并判失败', async () => {
    const root = project();
    const file = writeProjectFile(root.dir, 'files/report.csv', 'name,value\n甲,1\n乙,2\n');
    const driver = new DownloadDriver();
    driver.file = file;
    driver.rows = ['甲\t1', '乙\t999'];
    const def = definition({
      id: 'table-mismatch',
      title: '表格不一致',
      steps: [
        { id: 'get', action: 'download', selector: '#export' },
        {
          action: 'expect_document',
          file_from: 'get',
          format: 'csv',
          table_selector: '#table',
          has_header: true,
        },
      ],
    });
    const result = await runCase({
      project: root,
      definition: def,
      caseFile: 'table.yaml',
      driver,
      runId: 'run',
    });
    expect(result.status).toBe('failed');
    expect(result.steps[1].assertions[0].actual).toContain('第 2 行第 2 列');
  });

  it('docx 内容比对走正文文本', async () => {
    const root = project();
    const xml =
      '<w:document><w:body><w:p><w:r><w:t>示例报告</w:t></w:r></w:p></w:body></w:document>';
    const zip = createZip([{ name: 'word/document.xml', data: Buffer.from(xml, 'utf8') }]);
    const file = writeProjectFile(root.dir, 'files/report.docx', zip);
    const driver = new DownloadDriver();
    driver.file = file;
    driver.filename = 'report.docx';
    driver.contentType =
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    const def = definition({
      id: 'docx',
      title: 'docx 比对',
      steps: [
        { id: 'get', action: 'download', url: '/api/report.docx' },
        { action: 'expect_document', file_from: 'get', format: 'docx', contains: ['示例报告'] },
      ],
    });
    const result = await runCase({
      project: root,
      definition: def,
      caseFile: 'docx.yaml',
      driver,
      runId: 'run',
    });
    expect(result.status).toBe('passed');
    expect(result.steps[1].readback).toMatchObject({ format: 'docx' });
  });

  it('下载步骤缺失时判失败而非通过', async () => {
    const root = project();
    const def = definition({
      id: 'missing-download',
      title: '缺下载',
      steps: [{ action: 'expect_file', file_from: 'not-run' }],
    });
    const result = await runCase({
      project: root,
      definition: def,
      caseFile: 'missing.yaml',
      driver: new DownloadDriver(),
      runId: 'run',
    });
    expect(result.status).toBe('failed');
    expect(result.steps[0].error?.message).toContain('找不到下载步骤');
  });

  it('path 只能指向项目目录内', () => {
    const errors = parseCaseDefinition({
      id: 'file',
      title: '文件',
      steps: [{ action: 'expect_file' }],
    }).errors;
    expect(errors.join(' ')).toContain('file_from');
  });
});