import type { Gap, Material } from '../contracts/types.js';
import type { GapLike } from './types.js';

export function makeGap(
  code: string,
  severity: Gap['severity'],
  area: Gap['area'],
  message: string,
  impact: string,
  extras: { needed_from?: string; question_id?: string } = {},
): GapLike {
  return {
    code,
    severity,
    area,
    message,
    impact,
    ...(extras.needed_from !== undefined ? { needed_from: extras.needed_from } : {}),
    ...(extras.question_id !== undefined ? { question_id: extras.question_id } : {}),
  };
}

/** 过滤重复缺口（按 code + severity + message），保留首次出现的顺序。 */
export function dedupeGaps(gaps: readonly GapLike[]): GapLike[] {
  const seen = new Set<string>();
  const result: GapLike[] = [];
  for (const gap of gaps) {
    const key = `${gap.code}|${gap.severity}|${gap.message}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    result.push(gap);
  }
  return result;
}

/** 为缺口补齐唯一 ID；已有且未冲突的 ID 保持稳定，其余按顺序补 gap-NNN。 */
export function assignGapIds(gaps: readonly GapLike[]): Gap[] {
  const reserved = new Set<string>();
  const keepExplicit = gaps.map((gap) => {
    const id = typeof gap.gap_id === 'string' && gap.gap_id.length > 0 ? gap.gap_id : undefined;
    if (id === undefined || reserved.has(id)) {
      return undefined;
    }
    reserved.add(id);
    return id;
  });
  const used = new Set(reserved);
  let counter = 1;
  const nextId = (): string => {
    for (;;) {
      const candidate = `gap-${String(counter).padStart(3, '0')}`;
      counter += 1;
      if (!used.has(candidate)) {
        used.add(candidate);
        return candidate;
      }
    }
  };
  return gaps.map((gap, index) => ({
    ...gap,
    gap_id: keepExplicit[index] ?? nextId(),
  })) as Gap[];
}

export function areaForMaterialKind(kind: Material['kind']): Gap['area'] {
  switch (kind) {
    case 'requirement':
    case 'legacy_case':
    case 'legacy_defect':
    case 'history_note':
      return 'requirement';
    case 'ui_design':
    case 'image':
      return 'design';
    case 'code_ref':
      return 'code';
    case 'env_note':
      return 'environment';
    case 'doc':
    case 'pdf':
    default:
      return 'requirement';
  }
}
