export interface OutOfScopeCriterion {
  id: string;
  text?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asNonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 标识符边界匹配：避免 `AC-1` 命中 `AC-10`，也避免被前导字母数字黏连。 */
function containsToken(text: string, token: string): boolean {
  if (token.length === 0) {
    return false;
  }
  const pattern = new RegExp(`(?:^|[^A-Za-z0-9_-])${escapeRegExp(token)}(?=$|[^A-Za-z0-9_-])`);
  return pattern.test(text);
}

/**
 * 解析计划级 `scope.out_of_scope` 条目中用于说明范围的文本。
 * 只取 `item`（或字符串条目本身），不解析 `reason`：理由里常会提及其他验收标准，
 * 不能据此把未在范围内的验收标准一并剔除。
 */
export function outOfScopeItemTexts(entries: readonly unknown[]): string[] {
  const texts: string[] = [];
  for (const entry of entries) {
    if (isRecord(entry)) {
      const item = asNonEmptyString(entry.item);
      if (item !== undefined) {
        texts.push(item);
      }
    } else {
      const text = asNonEmptyString(entry);
      if (text !== undefined) {
        texts.push(text);
      }
    }
  }
  return texts;
}

/** 返回被计划级 `out_of_scope` 显式排除的验收标准 ID 集合（ID 边界匹配或完整文本匹配）。 */
export function matchOutOfScopeCriteria(
  entries: readonly unknown[],
  criteria: readonly OutOfScopeCriterion[],
): Set<string> {
  const excluded = new Set<string>();
  const texts = outOfScopeItemTexts(entries);
  if (texts.length === 0) {
    return excluded;
  }
  for (const criterion of criteria) {
    const id = asNonEmptyString(criterion.id);
    if (id === undefined) {
      continue;
    }
    const text = asNonEmptyString(criterion.text);
    const matched = texts.some(
      (entry) => containsToken(entry, id) || (text !== undefined && entry.includes(text)),
    );
    if (matched) {
      excluded.add(id);
    }
  }
  return excluded;
}
