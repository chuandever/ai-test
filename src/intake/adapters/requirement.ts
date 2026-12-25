import type { AdapterOutcome, InputAdapter, IntakeAdapterContext, IntakeMaterialInput } from '../types.js';
import { extractTextDocument, readTextSource } from './source.js';
import { documentOutcome, readFailureOutcome } from './text.js';

export class RequirementAdapter implements InputAdapter {
  readonly kind = 'requirement-markdown';

  accepts(input: IntakeMaterialInput): boolean {
    return input.kind === 'requirement';
  }

  normalize(input: IntakeMaterialInput, ctx: IntakeAdapterContext): AdapterOutcome {
    const read = readTextSource(input, ctx);
    if (!read.ok) {
      return readFailureOutcome(input, this.kind, read.code, read.message);
    }
    const doc = extractTextDocument(read.text, input.source.locator, input.title);
    const outcome = documentOutcome(input, ctx, this.kind, doc);
    if (outcome.extracted.status === 'ok' && outcome.extracted.summary !== undefined) {
      outcome.extracted.summary = `需求：${outcome.extracted.summary}`;
    }
    return outcome;
  }
}
