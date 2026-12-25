import YAML from 'yaml';

import { canonicalJson } from '../../contracts/loader.js';
import type { AdapterOutcome, InputAdapter, IntakeAdapterContext, IntakeMaterialInput } from '../types.js';
import { makeGap } from '../gaps.js';
import { readTextSource, truncateText } from './source.js';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export class LegacyCaseAdapter implements InputAdapter {
  readonly kind = 'legacy-case';

  accepts(input: IntakeMaterialInput): boolean {
    return input.kind === 'legacy_case';
  }

  normalize(input: IntakeMaterialInput, ctx: IntakeAdapterContext): AdapterOutcome {
    const read = readTextSource(input, ctx);
    if (!read.ok) {
      return {
        adapter: this.kind,
        title: input.title,
        extracted: { status: 'degraded', summary: read.message },
        gaps: [
          makeGap('material_unreadable', 'degrading', 'requirement', read.message, '旧用例材料被跳过', {
            needed_from: input.source.locator,
          }),
        ],
        notes: input.notes,
      };
    }
    let parsed: unknown;
    try {
      parsed = YAML.parse(read.text);
    } catch {
      parsed = undefined;
    }
    if (!isRecord(parsed)) {
      const message = `旧用例解析失败：${input.material_id ?? input.source.locator}`;
      return {
        adapter: this.kind,
        title: input.title,
        extracted: { status: 'degraded', summary: message },
        gaps: [
          makeGap('legacy_case_invalid', 'degrading', 'requirement', message, '旧用例未进入模型，仅保留忽略记录', {
            needed_from: input.source.locator,
          }),
        ],
        notes: input.notes,
      };
    }
    const schema = parsed.schema;
    if (schema !== undefined && schema !== 'aitest/case@1') {
      const message = `不支持的旧用例 schema：${String(schema)}`;
      return {
        adapter: this.kind,
        title: typeof parsed.title === 'string' ? parsed.title : input.title,
        extracted: { status: 'degraded', summary: message },
        gaps: [
          makeGap('legacy_case_unsupported', 'degrading', 'requirement', message, '仅支持 aitest/case@1 旧用例映射', {
            needed_from: input.source.locator,
          }),
        ],
        notes: input.notes,
      };
    }
    const id = typeof parsed.id === 'string' ? parsed.id.trim() : '';
    const steps = Array.isArray(parsed.steps) ? parsed.steps : undefined;
    if (id.length === 0 || steps === undefined) {
      const message = `旧用例缺少 id 或 steps：${input.material_id ?? input.source.locator}`;
      return {
        adapter: this.kind,
        title: typeof parsed.title === 'string' ? parsed.title : input.title,
        extracted: { status: 'degraded', summary: message },
        gaps: [
          makeGap('legacy_case_invalid', 'degrading', 'requirement', message, '旧用例未进入模型', {
            needed_from: input.source.locator,
          }),
        ],
        notes: input.notes,
      };
    }
    const title = typeof parsed.title === 'string' && parsed.title.trim().length > 0 ? parsed.title.trim() : id;
    const expectedCount = Array.isArray(parsed.expected_items) ? parsed.expected_items.length : 0;
    const summary = `旧用例 ${id}：${title}（步骤 ${steps.length}，预期项 ${expectedCount}）`;
    const text = `${summary}\nsource.kind=legacy_import\n${canonicalJson(parsed)}`;
    return {
      adapter: this.kind,
      title,
      extracted: {
        status: 'ok',
        text,
        summary: truncateText(summary, 200),
        structured_ref: `legacy_case:${id}`,
      },
      content: text,
      contentExtension: '.json',
      gaps: [],
      notes: input.notes ?? '旧用例仅作参考，需人工确认后转换为 v1 用例',
    };
  }
}
