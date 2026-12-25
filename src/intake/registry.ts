import { V1Error } from '../contracts/errors.js';
import type { InputAdapter, IntakeMaterialInput } from './types.js';
import type { GapLike } from './types.js';
import { areaForMaterialKind, makeGap } from './gaps.js';
import { TextAdapter } from './adapters/text.js';
import { RequirementAdapter } from './adapters/requirement.js';
import { UiDesignAdapter } from './adapters/uiDesign.js';
import { PdfAdapter } from './adapters/pdf.js';
import { CodeRefAdapter } from './adapters/codeRef.js';
import { EnvNoteAdapter } from './adapters/envNote.js';
import { LegacyCaseAdapter } from './adapters/legacyCase.js';

const DEFAULT_ADAPTER_BY_KIND: Readonly<Record<string, string>> = {
  doc: 'text-structured',
  history_note: 'text-structured',
  legacy_defect: 'text-structured',
  requirement: 'requirement-markdown',
  ui_design: 'ui-design',
  image: 'ui-design',
  pdf: 'pdf',
  code_ref: 'code-ref',
  env_note: 'env-note',
  legacy_case: 'legacy-case',
};

export interface AdapterResolution {
  adapter: InputAdapter;
  gap?: GapLike;
}

export class InputAdapterRegistry {
  private readonly adapters = new Map<string, InputAdapter>();

  register(adapter: InputAdapter): this {
    this.adapters.set(adapter.kind, adapter);
    return this;
  }

  get(kind: string): InputAdapter | undefined {
    return this.adapters.get(kind);
  }

  list(): InputAdapter[] {
    return Array.from(this.adapters.values());
  }

  resolve(input: IntakeMaterialInput): AdapterResolution {
    if (input.adapter !== undefined && input.adapter.trim() !== '') {
      const explicit = this.adapters.get(input.adapter.trim());
      if (explicit !== undefined) {
        return { adapter: explicit };
      }
      const fallback = this.defaultFor(input.kind);
      return {
        adapter: fallback,
        gap: makeGap(
          'adapter_unknown',
          'degrading',
          areaForMaterialKind(input.kind),
          `未找到材料适配器 ${input.adapter}，回退为 ${fallback.kind}`,
          '材料按默认适配器处理，抽取形式可能与预期不同',
        ),
      };
    }
    return { adapter: this.defaultFor(input.kind) };
  }

  private defaultFor(kind: string): InputAdapter {
    const name = DEFAULT_ADAPTER_BY_KIND[kind];
    const adapter = name === undefined ? undefined : this.adapters.get(name);
    if (adapter === undefined) {
      throw new V1Error('INPUT_INVALID', `不支持的材料类型：${kind}`, {
        reasonCode: 'material_unsupported',
        details: { kind },
      });
    }
    return adapter;
  }
}

let defaultRegistry: InputAdapterRegistry | undefined;

export function createDefaultAdapterRegistry(): InputAdapterRegistry {
  return new InputAdapterRegistry()
    .register(new TextAdapter())
    .register(new RequirementAdapter())
    .register(new UiDesignAdapter())
    .register(new PdfAdapter())
    .register(new CodeRefAdapter())
    .register(new EnvNoteAdapter())
    .register(new LegacyCaseAdapter());
}

export function getDefaultAdapterRegistry(): InputAdapterRegistry {
  defaultRegistry = defaultRegistry ?? createDefaultAdapterRegistry();
  return defaultRegistry;
}
