import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
  DEFAULT_EXPORTERS,
  exportDelivery,
  jsonExporter,
  listExporters,
  loadDeliveryBundle,
  markdownExporter,
  prepareEvidencePack,
  renderDeliveryReportMarkdown,
  supportedExportFormats,
  writeDelivery,
  type DeliveryBundle,
} from '../../../src/deliver/index.js';
import { cleanup, tempDir } from '../../helpers.js';
import {
  createRunDir,
  makeCase,
  makePlan,
  makeRun,
  makeTestPoint,
  makeVerdict,
} from './fixtures.js';

const dirs: string[] = [];

function temp(): string {
  const dir = tempDir('aitest-export-');
  dirs.push(dir);
  return dir;
}

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const absolute = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walk(absolute));
    } else {
      out.push(absolute);
    }
  }
  return out.sort();
}

function snapshot(dir: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const file of walk(dir)) {
    result[path.relative(dir, file)] = fs.readFileSync(file).toString('base64');
  }
  return result;
}

function buildDelivery(): { root: string; dir: string; bundle: DeliveryBundle } {
  const root = temp();
  const runDir = createRunDir(root, 'run-1', { runId: 'run-1', caseId: 'tc-1' });
  const result = writeDelivery({
    task_id: 'task-export',
    delivery_dir: path.join(root, 'delivery'),
    generated_at: '2026-12-25T09:00:00.000Z',
    plan: makePlan({
      task_id: 'task-export',
      plan_id: 'plan-1',
      objective: '导出验证',
      test_points: [makeTestPoint('tp-1', '登录')],
      questions: [],
    }),
    cases: [makeCase('tc-1', { raw: undefined })],
    runs: [
      {
        case_id: 'tc-1',
        run: makeRun({ run_id: 'run-1' }),
        verdict: makeVerdict({ taskId: 'task-export', caseId: 'tc-1', runId: 'run-1', status: 'pass' }),
      },
    ],
    evidence: { runs: [runDir] },
  });
  return { root, dir: result.delivery_dir, bundle: result.bundle };
}

afterEach(() => {
  while (dirs.length > 0) {
    cleanup(dirs.pop() as string);
  }
});

describe('导出器协议与只读保证', () => {
  it('json/markdown 导出到独立目录且不修改内核产物与输入包', async () => {
    const built = buildDelivery();
    const before = snapshot(built.dir);
    const bundleBefore = JSON.stringify(built.bundle);
    const outDir = path.join(built.root, 'exports');

    const jsonResult = await exportDelivery(built.bundle, { format: ' JSON ', outDir });
    expect(jsonResult).toEqual({
      format: 'json',
      exporter: 'json',
      files: [path.join(outDir, 'delivery-bundle.json')],
    });
    const exported = JSON.parse(fs.readFileSync(jsonResult.files[0], 'utf8')) as DeliveryBundle;
    expect(exported.task_id).toBe('task-export');
    expect(exported.delivery_report.overall_status).toBe('pass');

    const markdownResult = await exportDelivery(built.bundle, {
      format: 'markdown',
      outDir,
      fileName: 'report.md',
    });
    expect(markdownResult.exporter).toBe('markdown');
    expect(fs.readFileSync(markdownResult.files[0], 'utf8')).toContain('# 交付报告：task-export');
    expect(fs.readFileSync(markdownResult.files[0], 'utf8')).toBe(
      renderDeliveryReportMarkdown(built.bundle),
    );

    expect(snapshot(built.dir)).toEqual(before);
    expect(JSON.stringify(built.bundle)).toBe(bundleBefore);
  });

  it('从落盘交付包加载后可再次导出', async () => {
    const built = buildDelivery();
    const loaded = loadDeliveryBundle(built.dir);
    const outDir = path.join(built.root, 'exports');
    const result = await exportDelivery(loaded, { format: 'json', outDir });
    expect(JSON.parse(fs.readFileSync(result.files[0], 'utf8'))).toMatchObject({
      task_id: 'task-export',
    });
    const markdown = await exportDelivery(loaded, { format: 'markdown', outDir });
    expect(fs.readFileSync(markdown.files[0], 'utf8')).toContain('交付报告');
  });

  it('不支持的格式、缺失参数与无效交付包的错误', async () => {
    const built = buildDelivery();
    const outDir = path.join(built.root, 'exports');
    await expect(
      exportDelivery(built.bundle, { format: 'xmind', outDir }),
    ).rejects.toMatchObject({ code: 'USAGE' });
    await expect(exportDelivery(built.bundle, { format: '  ', outDir })).rejects.toMatchObject({
      code: 'USAGE',
    });
    await expect(
      exportDelivery(built.bundle, { format: 'json', outDir: '' }),
    ).rejects.toMatchObject({ code: 'USAGE' });
    await expect(
      exportDelivery(null as unknown as DeliveryBundle, { format: 'json', outDir }),
    ).rejects.toMatchObject({ code: 'CONFIG' });
    await expect(
      jsonExporter.export({ task_id: 'x' } as unknown as DeliveryBundle, { outDir }),
    ).rejects.toMatchObject({ code: 'CONFIG' });
    const markdown = await markdownExporter.export(built.bundle, { outDir });
    expect(markdown.files).toEqual([path.join(outDir, 'delivery-report.md')]);
  });

  it('拒绝路径穿越文件名与内核交付目录', async () => {
    const built = buildDelivery();
    const before = snapshot(built.dir);
    const outDir = path.join(built.root, 'safe-exports');
    for (const fileName of ['../escaped.json', 'sub/file.json', 'a\\b.json', '', '..', '/abs.json']) {
      await expect(
        exportDelivery(built.bundle, { format: 'json', outDir, fileName }),
      ).rejects.toMatchObject({ code: 'USAGE' });
    }
    expect(fs.existsSync(path.join(built.root, 'escaped.json'))).toBe(false);

    await expect(
      exportDelivery(built.bundle, { format: 'json', outDir: built.dir }),
    ).rejects.toMatchObject({ code: 'USAGE' });
    await expect(
      exportDelivery(built.bundle, {
        format: 'markdown',
        outDir: path.join(built.dir, 'nested'),
      }),
    ).rejects.toMatchObject({ code: 'USAGE' });
    expect(snapshot(built.dir)).toEqual(before);
    expect(fs.existsSync(path.join(built.dir, 'nested'))).toBe(false);
  });

  it('导出写入失败时不删除内核产物', async () => {
    const built = buildDelivery();
    const before = snapshot(built.dir);
    const badOut = path.join(built.root, 'occupied');
    fs.writeFileSync(badOut, 'file-blocking-dir');
    await expect(
      exportDelivery(built.bundle, { format: 'json', outDir: badOut }),
    ).rejects.toThrow();
    expect(snapshot(built.dir)).toEqual(before);
  });

  it('导出器清单与默认实例', () => {
    expect(listExporters()).toEqual([
      { id: 'json', formats: ['json'] },
      { id: 'markdown', formats: ['markdown'] },
    ]);
    expect(supportedExportFormats()).toEqual(['json', 'markdown']);
    expect(DEFAULT_EXPORTERS.map((item) => item.id)).toEqual(['json', 'markdown']);
  });

  it('Markdown 渲染覆盖空报告分支', async () => {
    const built = buildDelivery();
    const loaded = loadDeliveryBundle(built.dir);
    const minimal = JSON.parse(JSON.stringify(loaded)) as DeliveryBundle;
    minimal.delivery_report.defect_candidates = [];
    minimal.delivery_report.open_questions = [];
    minimal.delivery_report.warnings = [];
    minimal.delivery_report.case_results = [];
    minimal.delivery_report.plan.test_point_ids = [];
    minimal.delivery_report.coverage.evidence_completeness = null;
    delete minimal.delivery_report.target_commit;
    delete minimal.delivery_report.evidence_pack.sha256;
    minimal.delivery_report.evidence_pack.scans = [];
    const markdown = renderDeliveryReportMarkdown(minimal);
    expect(markdown).toContain('无缺陷候选');
    expect(markdown).toContain('无待确认问题');
    expect(markdown).toContain('无警告');
    expect(markdown).toContain('测试点：无');
    expect(markdown).toContain('证据完整度：无');
    expect(markdown).toContain('| - | - | - | - | - |');
    expect(markdown).not.toContain('目标版本');
    expect(markdown).not.toContain('SHA-256');
  });
});

describe('prepareEvidencePack 边界', () => {
  it('没有运行目录时拒绝打包', () => {
    const root = temp();
    expect(() => prepareEvidencePack({ deliveryDir: path.join(root, 'd') })).toThrow(
      /缺少运行目录/,
    );
  });
});
