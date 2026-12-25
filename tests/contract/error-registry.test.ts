import fs from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  ALL_ERROR_CODES,
  ALL_REASON_CODES,
  ERROR_CODES,
  REASON_CODE_GROUPS,
  defaultReasonCodeForErrorCode,
  exitCodeForErrorCode,
  isErrorCode,
  isReasonCode,
  typicalReasonCodes,
} from '../../src/contracts/errorRegistry.js';

const CONTRACT_FILE = path.join(process.cwd(), 'docs', 'contracts', 'contract-v1', 'api-contract.md');

function splitCells(row: string): string[] {
  const cells: string[] = [];
  let current = '';
  let inCode = false;
  let escaped = false;
  for (const ch of row) {
    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\') {
      current += ch;
      escaped = true;
      continue;
    }
    if (ch === '`') {
      inCode = !inCode;
      current += ch;
      continue;
    }
    if (ch === '|' && !inCode) {
      cells.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  return cells.slice(1, -1);
}

function sectionLines(lines: string[], startPattern: RegExp, endPattern: RegExp): string[] {
  const start = lines.findIndex((line) => startPattern.test(line));
  if (start < 0) {
    return [];
  }
  const result: string[] = [];
  for (let index = start + 1; index < lines.length; index += 1) {
    if (endPattern.test(lines[index])) {
      break;
    }
    result.push(lines[index]);
  }
  return result;
}

const CATEGORY_TO_GROUP: Record<string, string> = {
  '通用/参数': 'general',
  输入: 'input',
  模型: 'model',
  计划: 'plan',
  用例静态: 'case',
  确认: 'confirmation',
  判定: 'verdict',
  写授权: 'write',
  Brain: 'brain',
  '任务/编排': 'task',
  知识: 'knowledge',
  评估: 'evaluation',
};

describe('错误码与原因码 registry 与契约一致', () => {
  const lines = fs.readFileSync(CONTRACT_FILE, 'utf8').split('\n');

  it('错误码表与 ERROR_CODES 完全一致', () => {
    const section = sectionLines(lines, /^### 2\.2 /, /^### 2\.3 /);
    const docs: Array<{ code: string; exitCode: number; typical: string[] }> = [];
    for (const line of section) {
      if (!line.startsWith('| `')) {
        continue;
      }
      const cells = splitCells(line);
      const code = /`([A-Z_]+)`/.exec(cells[0] ?? '')?.[1];
      const exitCode = Number(cells[1]);
      const typical = Array.from((cells[3] ?? '').matchAll(/`([a-z][a-z0-9_]*)`/g)).map(
        (match) => match[1],
      );
      if (code) {
        docs.push({ code, exitCode, typical });
      }
    }
    expect(docs.map((item) => item.code).sort()).toEqual([...ALL_ERROR_CODES].sort());
    for (const doc of docs) {
      const spec = ERROR_CODES[doc.code as keyof typeof ERROR_CODES];
      expect(spec, doc.code).toBeDefined();
      expect(spec.exitCode, `${doc.code} 退出码`).toBe(doc.exitCode);
      expect(exitCodeForErrorCode(doc.code as keyof typeof ERROR_CODES)).toBe(doc.exitCode);
      expect([...spec.typicalReasonCodes].sort(), `${doc.code} 典型原因码`).toEqual(
        doc.typical.sort(),
      );
      expect(typicalReasonCodes(doc.code as keyof typeof ERROR_CODES)).toEqual(
        spec.typicalReasonCodes,
      );
      expect(defaultReasonCodeForErrorCode(doc.code as keyof typeof ERROR_CODES)).toBe(
        spec.typicalReasonCodes[0],
      );
      for (const reason of doc.typical) {
        expect(isReasonCode(reason), `${doc.code} -> ${reason}`).toBe(true);
      }
    }
  });

  it('原因码分组与 REASON_CODE_GROUPS 一致', () => {
    const section = sectionLines(lines, /^## 8\./, /^## 9\./);
    const docs = new Map<string, string[]>();
    for (const line of section) {
      if (!line.startsWith('|')) {
        continue;
      }
      const cells = splitCells(line);
      const category = cells[0] ?? '';
      const group = CATEGORY_TO_GROUP[category];
      if (!group) {
        continue;
      }
      const codes = Array.from((cells[1] ?? '').matchAll(/`([a-z][a-z0-9_]*)`/g)).map(
        (match) => match[1],
      );
      docs.set(group, codes);
    }
    expect(Array.from(docs.keys()).sort()).toEqual(Object.keys(REASON_CODE_GROUPS).sort());
    for (const [group, codes] of docs) {
      expect([...codes].sort(), `${group} 组`).toEqual(
        [...(REASON_CODE_GROUPS[group as keyof typeof REASON_CODE_GROUPS] as readonly string[])].sort(),
      );
    }
    const union = new Set<string>();
    for (const group of Object.values(REASON_CODE_GROUPS)) {
      for (const code of group) {
        expect(code).toMatch(/^[a-z][a-z0-9_]*$/);
        union.add(code);
      }
    }
    expect([...ALL_REASON_CODES].sort()).toEqual([...union].sort());
    for (const code of ALL_REASON_CODES) {
      expect(isReasonCode(code)).toBe(true);
    }
    expect(isReasonCode('not_a_reason_code')).toBe(false);
    expect(isReasonCode(123)).toBe(false);
  });

  it('错误码与典型原因码集合自洽', () => {
    for (const code of ALL_ERROR_CODES) {
      expect(isErrorCode(code)).toBe(true);
      expect(ERROR_CODES[code].typicalReasonCodes.length).toBeGreaterThan(0);
      for (const reason of ERROR_CODES[code].typicalReasonCodes) {
        expect(isReasonCode(reason), `${code} -> ${reason}`).toBe(true);
      }
    }
    expect(isErrorCode('UNKNOWN_CODE')).toBe(false);
    expect(isErrorCode(undefined)).toBe(false);
  });
});
