import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { configError, usageError } from '../core/errors.js';
import { ensureDir, exists } from '../core/fsx.js';
import { renderDeliveryReportMarkdown } from './render.js';
import type { DeliveryBundle, ExportOptions, ExportResult, Exporter } from './types.js';

function atomicWriteExport(file: string, content: string): void {
  ensureDir(path.dirname(file));
  const temporary = `${file}.tmp-${process.pid}-${randomUUID().slice(0, 8)}`;
  try {
    fs.writeFileSync(temporary, content, 'utf8');
    fs.renameSync(temporary, file);
  } catch (error) {
    fs.rmSync(temporary, { force: true });
    throw error;
  }
}

function assertNotKernelDeliveryDir(outDir: string): void {
  let current = outDir;
  for (;;) {
    if (
      exists(path.join(current, 'delivery-manifest.json')) ||
      (exists(path.join(current, '01-test-plan')) && exists(path.join(current, 'metrics.json')))
    ) {
      throw usageError(
        '导出目录不能指向内核交付目录',
        '请选择独立导出目录，避免覆盖五件套与指标等内核产物',
      );
    }
    const parent = path.dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }
}

function resolveExportTarget(
  outDirInput: string,
  fileName: string | undefined,
  defaultName: string,
): string {
  const outDir = path.resolve(outDirInput);
  const name = fileName ?? defaultName;
  if (
    name.trim().length === 0 ||
    name === '.' ||
    name === '..' ||
    name.includes('..') ||
    name.includes('/') ||
    name.includes('\\') ||
    path.isAbsolute(name)
  ) {
    throw usageError(
      `导出文件名不合法：${String(fileName)}`,
      '只允许安全基名，不能包含路径分隔符或 ..',
    );
  }
  assertNotKernelDeliveryDir(outDir);
  const file = path.join(outDir, name);
  if (path.dirname(file) !== outDir) {
    throw usageError('导出文件必须位于目标目录内');
  }
  return file;
}

function assertExportableBundle(bundle: DeliveryBundle): void {
  if (
    typeof bundle !== 'object' ||
    bundle === null ||
    typeof bundle.task_id !== 'string' ||
    bundle.task_id.trim().length === 0 ||
    typeof bundle.generated_at !== 'string' ||
    !bundle.delivery_report
  ) {
    throw configError('交付包不完整，无法导出', '先完成交付生成或通过 loadDeliveryBundle 加载');
  }
}

/** JSON 导出器：输出只读交付包全量内容。 */
export const jsonExporter: Exporter = {
  id: 'json',
  formats: ['json'],
  async export(bundle: DeliveryBundle, options: ExportOptions): Promise<{ files: string[] }> {
    assertExportableBundle(bundle);
    const file = resolveExportTarget(
      options.outDir,
      options.fileName,
      'delivery-bundle.json',
    );
    atomicWriteExport(file, `${JSON.stringify(bundle, null, 2)}\n`);
    return { files: [file] };
  },
};

/** Markdown 导出器：输出与交付报告一致的 Markdown 视图。 */
export const markdownExporter: Exporter = {
  id: 'markdown',
  formats: ['markdown'],
  async export(bundle: DeliveryBundle, options: ExportOptions): Promise<{ files: string[] }> {
    assertExportableBundle(bundle);
    const file = resolveExportTarget(
      options.outDir,
      options.fileName,
      'delivery-report.md',
    );
    atomicWriteExport(file, renderDeliveryReportMarkdown(bundle));
    return { files: [file] };
  },
};

export const DEFAULT_EXPORTERS: Exporter[] = [jsonExporter, markdownExporter];

export function listExporters(): Array<{ id: string; formats: string[] }> {
  return DEFAULT_EXPORTERS.map((exporter) => ({
    id: exporter.id,
    formats: [...exporter.formats],
  }));
}

export function supportedExportFormats(): string[] {
  return [...new Set(DEFAULT_EXPORTERS.flatMap((exporter) => exporter.formats))];
}

export interface ExportDeliveryOptions extends ExportOptions {
  format: string;
}

/** 选择导出器并执行导出；导出器只写目标目录，不修改内核产物。 */
export async function exportDelivery(
  bundle: DeliveryBundle,
  options: ExportDeliveryOptions,
): Promise<ExportResult> {
  const format = options.format.trim().toLowerCase();
  if (!format) {
    throw usageError('导出需要指定 format', `当前支持：${supportedExportFormats().join(', ')}`);
  }
  const exporter = DEFAULT_EXPORTERS.find((item) => item.formats.includes(format));
  if (!exporter) {
    throw usageError(
      `不支持的导出格式：${options.format}`,
      `当前支持：${supportedExportFormats().join(', ')}；xmind/xlsx/bug/自定义模板属于后续阶段`,
    );
  }
  if (!options.outDir || options.outDir.trim().length === 0) {
    throw usageError('导出需要 outDir');
  }
  const result = await exporter.export(bundle, options);
  return { format, exporter: exporter.id, files: result.files };
}
