import fs from 'node:fs';
import path from 'node:path';

import { sha256File } from '../../core/fsx.js';
import type { AdapterOutcome, InputAdapter, IntakeAdapterContext, IntakeMaterialInput } from '../types.js';
import { makeGap } from '../gaps.js';
import { baseName, readBinarySource, stripExtension, truncateText } from './source.js';

function readSidecar(sidecar: string | undefined, ctx: IntakeAdapterContext): { text?: string; failed?: string } {
  if (sidecar === undefined || sidecar.trim() === '') {
    return {};
  }
  if (!sidecar.startsWith('file:')) {
    return { text: sidecar };
  }
  try {
    const file = path.resolve(ctx.baseDir ?? process.cwd(), sidecar.slice(5));
    return { text: fs.readFileSync(file, 'utf8') };
  } catch {
    return { failed: `无法读取设计说明文件：${sidecar}` };
  }
}

export class UiDesignAdapter implements InputAdapter {
  readonly kind = 'ui-design';

  accepts(input: IntakeMaterialInput): boolean {
    return input.kind === 'ui_design' || input.kind === 'image';
  }

  normalize(input: IntakeMaterialInput, ctx: IntakeAdapterContext): AdapterOutcome {
    const title = input.title ?? stripExtension(baseName(input.source.locator)) ?? 'ui_design';
    const sidecar = readSidecar(input.sidecar, ctx);
    const description = (sidecar.text ?? input.content ?? '').trim();
    const gaps: AdapterOutcome['gaps'] = [];
    if (sidecar.failed !== undefined) {
      gaps.push(
        makeGap('material_unreadable', 'degrading', 'design', sidecar.failed, '设计说明不可用，仅保留原始设计文件', {
          needed_from: input.source.locator,
        }),
      );
    }

    let sourceFile: string | undefined;
    let sha256: string | undefined;
    let fileReadFailed = false;
    if (input.source.kind === 'file' && input.content === undefined) {
      const binary = readBinarySource(input, ctx);
      if (binary.ok) {
        sourceFile = binary.sourcePath;
        if (sourceFile !== undefined) {
          try {
            sha256 = sha256File(sourceFile);
          } catch {
            sha256 = undefined;
          }
        }
      } else {
        fileReadFailed = true;
        gaps.push(
          makeGap('material_unreadable', 'degrading', 'design', binary.message, '设计原图缺失，仅保留文字描述', {
            needed_from: input.source.locator,
          }),
        );
      }
    }

    if (description.length > 0) {
      return {
        adapter: this.kind,
        title,
        extracted: {
          status: fileReadFailed ? 'degraded' : 'ok',
          text: description,
          summary: truncateText(description, 200),
          ...(sourceFile !== undefined ? { structured_ref: `file:${baseName(sourceFile)}` } : {}),
        },
        ...(sourceFile !== undefined
          ? { sourceFile, contentExtension: path.extname(sourceFile) || '.bin', sha256 }
          : { content: description, contentExtension: '.md' }),
        gaps,
        notes: input.notes,
      };
    }

    if (sourceFile !== undefined) {
      gaps.push(
        makeGap(
          'ui_design_no_sidecar',
          'degrading',
          'design',
          `设计稿 ${input.material_id ?? title} 未提供文字描述（sidecar）`,
          '视觉与布局信息只能依赖原图引用，无法进入模型文本推理',
          { needed_from: input.source.locator },
        ),
      );
      return {
        adapter: this.kind,
        title,
        extracted: { status: 'degraded', summary: '仅保留原始设计文件，未提供文字描述' },
        sourceFile,
        contentExtension: path.extname(sourceFile) || '.bin',
        sha256,
        gaps,
        notes: input.notes,
      };
    }

    if (input.source.kind === 'url') {
      gaps.push(
        makeGap(
          'material_url_not_fetched',
          'degrading',
          'design',
          `设计稿为外部 URL 且未内联：${input.source.locator}`,
          '未自动抓取外部设计稿，模型无法读取视觉信息',
          { needed_from: input.source.locator },
        ),
      );
    } else if (!fileReadFailed) {
      gaps.push(
        makeGap(
          'material_unreadable',
          'degrading',
          'design',
          `设计稿 ${input.material_id ?? title} 缺少可读取的内容`,
          '该材料被跳过',
          { needed_from: input.source.locator },
        ),
      );
    }
    return {
      adapter: this.kind,
      title,
      extracted: { status: 'degraded', summary: gaps[gaps.length - 1]?.message ?? '设计稿内容不可用' },
      gaps,
      notes: input.notes,
    };
  }
}
