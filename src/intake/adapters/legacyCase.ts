import YAML from 'yaml';

import { parseCaseDefinition } from '../../core/caseRunner.js';
import { sha256Hex, validateWithSchema } from '../../contracts/loader.js';
import type { AdapterOutcome, InputAdapter, IntakeAdapterContext, IntakeMaterialInput } from '../types.js';
import { sanitizeLocator } from '../credentials.js';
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
      return this.invalid(input, '旧用例解析失败', '旧用例未进入模型，仅保留忽略记录');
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
    const validation = parseCaseDefinition(parsed);
    if (validation.errors.length > 0 || validation.definition === undefined) {
      const detail = validation.errors.slice(0, 5).join('；');
      return this.invalid(
        input,
        `旧用例不符合 aitest/case@1：${detail}`,
        '旧用例未进入模型，请修正后重试',
      );
    }
    const definition = validation.definition;
    const sourceRef = sanitizeLocator(input.source.locator);
    const mapped: Record<string, unknown> = {
      ...parsed,
      schema: 'aitest/case@1',
      source: {
        ...(isRecord(parsed.source) ? parsed.source : {}),
        kind: 'legacy_import',
        source_file: sourceRef,
        source_sha256: sha256Hex(read.text),
      },
    };
    const content = YAML.stringify(mapped, { lineWidth: 0 });
    const expectedCount = definition.expected_items?.length ?? 0;
    const summary = `旧用例 ${definition.id}：${definition.title}（步骤 ${definition.steps.length}，预期项 ${expectedCount}）`;
    const schemaCheck = validateWithSchema('test-case-v1', mapped);
    const notes = [
      input.notes ?? '旧用例仅作参考，需人工确认后转换为 v1 用例',
      schemaCheck.valid ? undefined : '旧用例已保留 case@1 结构，v1 必填字段需在后续规范化补齐',
    ]
      .filter((item): item is string => item !== undefined)
      .join('；');
    return {
      adapter: this.kind,
      title: definition.title,
      extracted: {
        status: 'ok',
        text: content,
        summary: truncateText(summary, 200),
        structured_ref: `legacy_case:${definition.id}`,
      },
      content,
      contentExtension: '.yaml',
      gaps: [],
      notes,
    };
  }

  private invalid(input: IntakeMaterialInput, message: string, impact: string): AdapterOutcome {
    return {
      adapter: this.kind,
      title: input.title,
      extracted: { status: 'degraded', summary: message },
      gaps: [
        makeGap('legacy_case_invalid', 'degrading', 'requirement', message, impact, {
          needed_from: input.source.locator,
        }),
      ],
      notes: input.notes,
    };
  }
}
