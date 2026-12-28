import type { AssertionResult } from '../types.js';

function display(value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export function equalsAssertion(actual: unknown, expected: unknown, kind = 'equals'): AssertionResult {
  const passed = display(actual) === display(expected);
  return {
    kind,
    expected: display(expected),
    actual: display(actual),
    passed,
  };
}

export function containsAssertion(actual: string, expected: string): AssertionResult {
  return {
    kind: 'contains',
    expected: `包含 "${expected}"`,
    actual,
    passed: actual.toLowerCase().includes(expected.toLowerCase()),
  };
}

export function regexAssertion(actual: string, pattern: string): AssertionResult {
  let passed = false;
  let errorText = '';
  try {
    const regex = new RegExp(pattern);
    passed = regex.test(actual);
  } catch (error) {
    errorText = `（正则无效：${(error as Error).message}）`;
  }
  return {
    kind: 'regex',
    expected: `匹配 /${pattern}/${errorText}`,
    actual,
    passed,
  };
}

export interface CountExpectation {
  equals?: number;
  min?: number;
  max?: number;
}

export function countAssertion(actual: number, expected: CountExpectation): AssertionResult {
  const clauses: string[] = [];
  let passed = true;
  if (expected.equals !== undefined) {
    clauses.push(`等于 ${expected.equals}`);
    passed = passed && actual === expected.equals;
  }
  if (expected.min !== undefined) {
    clauses.push(`不少于 ${expected.min}`);
    passed = passed && actual >= expected.min;
  }
  if (expected.max !== undefined) {
    clauses.push(`不多于 ${expected.max}`);
    passed = passed && actual <= expected.max;
  }
  if (clauses.length === 0) {
    clauses.push('未提供期望值');
    passed = false;
  }
  return {
    kind: 'count',
    expected: clauses.join('，'),
    actual: String(actual),
    passed,
  };
}

export function urlAssertion(actualUrl: string, options: { contains?: string; equals?: string }): AssertionResult {
  if (options.equals !== undefined) {
    const expected = options.equals.trim();
    let passed = actualUrl === expected;
    // 相对路径（如 "/"）按当前站点源解析后与绝对 URL 比较，兼容手写/历史用例；
    // 生成用例仍由 G4 要求写完整 URL。
    if (!passed && expected.startsWith('/')) {
      try {
        const actual = new URL(actualUrl);
        const expectedUrl = new URL(expected, actual.origin);
        const actualKey = `${actual.origin}${actual.pathname}${actual.search}`;
        const expectedKey = `${expectedUrl.origin}${expectedUrl.pathname}${expectedUrl.search}`;
        passed = actualKey === expectedKey;
      } catch {
        passed = false;
      }
    }
    return {
      kind: 'url',
      expected: options.equals,
      actual: actualUrl,
      passed,
    };
  }
  const expected = options.contains ?? '';
  return {
    kind: 'url',
    expected: `包含 "${expected}"`,
    actual: actualUrl,
    passed: actualUrl.includes(expected),
  };
}

export function getJsonPath(data: unknown, expression: string): unknown {
  const trimmed = expression.trim();
  if (!trimmed || trimmed === '$') {
    return data;
  }
  const normalized = trimmed.startsWith('$') ? trimmed.slice(1) : trimmed;
  const tokens: string[] = [];
  for (const part of normalized.split('.')) {
    if (!part) {
      continue;
    }
    const regex = /([^[\]]+)|\[(\d+)\]|\["([^"]+)"\]|\['([^']+)'\]/g;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(part)) !== null) {
      const token = match[1] ?? match[2] ?? match[3] ?? match[4];
      if (token !== undefined) {
        tokens.push(token);
      }
    }
  }
  let current: unknown = data;
  for (const token of tokens) {
    if (current === null || current === undefined) {
      return undefined;
    }
    if (Array.isArray(current)) {
      const index = Number(token);
      if (!Number.isInteger(index) || index < 0 || index >= current.length) {
        return undefined;
      }
      current = current[index];
      continue;
    }
    if (typeof current === 'object') {
      current = (current as Record<string, unknown>)[token];
      continue;
    }
    return undefined;
  }
  return current;
}

export function jsonPathExistsAssertion(data: unknown, expression: string): AssertionResult {
  const value = getJsonPath(data, expression);
  return {
    kind: 'jsonPathExists',
    expected: `JSON 路径 ${expression} 存在`,
    actual: value === undefined ? '不存在' : display(value).slice(0, 200),
    passed: value !== undefined,
  };
}

export function lengthAssertion(value: unknown, expectation: CountExpectation): AssertionResult {
  const length = Array.isArray(value)
    ? value.length
    : typeof value === 'string'
      ? value.length
      : value && typeof value === 'object'
        ? Object.keys(value as Record<string, unknown>).length
        : -1;
  return countAssertion(length, expectation);
}