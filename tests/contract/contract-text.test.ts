import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  CASE_ACTIONS_V1,
  OBSERVATION_ACTIONS,
  SCHEMA_FILES,
} from '../../src/contracts/constants.js';
import { loadAllSchemas } from '../../src/contracts/loader.js';
import { CASE_ACTIONS } from '../../src/core/caseRunner.js';

const CONTRACT_FILE = path.join(process.cwd(), 'docs', 'contracts', 'contract-v2', 'api-contract.md');

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function resolveLocalRef(ref: string, root: Record<string, unknown>): unknown {
  if (!ref.startsWith('#/')) {
    return undefined;
  }
  let current: unknown = root;
  for (const raw of ref.slice(2).split('/')) {
    const key = raw.replace(/~1/g, '/').replace(/~0/g, '~');
    if (!isPlainObject(current)) {
      return undefined;
    }
    current = current[key];
  }
  return current;
}

function collectPatternStrings(schema: unknown, root: Record<string, unknown>, depth = 0): string[] {
  if (depth > 8 || !isPlainObject(schema)) {
    return [];
  }
  const patterns: string[] = [];
  if (typeof schema.$ref === 'string') {
    patterns.push(...collectPatternStrings(resolveLocalRef(schema.$ref, root), root, depth + 1));
  }
  if (typeof schema.pattern === 'string') {
    patterns.push(schema.pattern);
  }
  for (const key of ['oneOf', 'anyOf', 'allOf']) {
    const branches = schema[key];
    if (Array.isArray(branches)) {
      for (const branch of branches) {
        patterns.push(...collectPatternStrings(branch, root, depth + 1));
      }
    }
  }
  return patterns;
}

function acceptsSecretRef(schema: unknown, root: Record<string, unknown>): boolean {
  if (!isPlainObject(schema)) {
    return false;
  }
  if (typeof schema.$ref === 'string') {
    if (schema.$ref.endsWith('/secretRef')) {
      return true;
    }
    return acceptsSecretRef(resolveLocalRef(schema.$ref, root), root);
  }
  return collectPatternStrings(schema, root).some(
    (pattern) => pattern.includes('env:') && pattern.includes('file:') && pattern.startsWith('^('),
  );
}

const CREDENTIAL_KEYS = new Set([
  'username_ref',
  'password_ref',
  'credential_ref',
  'token_ref',
  'value_ref',
]);

function collectCredentialIssues(
  schema: unknown,
  root: Record<string, unknown>,
  pathParts: string[],
  issues: string[],
): void {
  if (!isPlainObject(schema)) {
    return;
  }
  let current = schema;
  if (typeof current.$ref === 'string') {
    const resolved = resolveLocalRef(current.$ref, root);
    if (isPlainObject(resolved)) {
      current = resolved;
    }
  }
  const properties = current.properties;
  if (!isPlainObject(properties)) {
    return;
  }
  for (const [key, value] of Object.entries(properties)) {
    const nextPath = [...pathParts, key];
    const nestedCredential =
      (key === 'username' || key === 'password') &&
      pathParts.some((part) => part === 'auth_refs' || part === 'credential_refs');
    if (CREDENTIAL_KEYS.has(key) || nestedCredential) {
      if (!acceptsSecretRef(value, root)) {
        issues.push(nextPath.join('.'));
      }
    }
    collectCredentialIssues(value, root, nextPath, issues);
  }
  if (isPlainObject(current.items)) {
    collectCredentialIssues(current.items, root, [...pathParts, '[]'], issues);
  }
  for (const key of ['oneOf', 'anyOf', 'allOf']) {
    if (Array.isArray(current[key])) {
      for (const branch of current[key] as unknown[]) {
        collectCredentialIssues(branch, root, pathParts, issues);
      }
    }
  }
}

describe('契约文本与静态约束', () => {
  it('contract-v2 正文无未处置 TBD', () => {
    const lines = fs.readFileSync(CONTRACT_FILE, 'utf8').split('\n');
    const unresolved: string[] = [];
    lines.forEach((line, index) => {
      if (/\bTBD\b/.test(line) && !/无(?:未处置的?)?\s*TBD/.test(line)) {
        unresolved.push(`${index + 1}: ${line.trim()}`);
      }
    });
    expect(unresolved).toEqual([]);
  });

  it('契约正文存在且标识 contract-v2', () => {
    const text = fs.readFileSync(CONTRACT_FILE, 'utf8');
    expect(text).toMatch(/\|\s*契约版本\s*\|/);
    expect(text).toContain('contract-v2');
    expect(text).toMatch(/\|\s*状态\s*\|/);
    expect(fs.existsSync(path.join(process.cwd(), 'docs', 'contracts', 'contract-v2'))).toBe(true);
  });

  it('Schema 中的凭据字段只接受 env:/file: 引用（secretRef 等价约束）', () => {
    const schemas = loadAllSchemas();
    const issues: string[] = [];
    for (const [name, schema] of Object.entries(schemas)) {
      collectCredentialIssues(schema, schema, [name], issues);
    }
    expect(issues).toEqual([]);
    const root = schemas['input-bundle'];
    // 直接验证 secretRef 定义本身拒绝明文。
    const defs = root.$defs as Record<string, Record<string, unknown>>;
    expect(String(defs.secretRef.pattern)).toMatch(/^\^\(env:/);
    expect(String(defs.secretRef.pattern)).toContain('file:');
  });

  it('check:generic 覆盖 src 的 ts/md/json 与 schemas/v1 全部 Schema', () => {
    const output = execFileSync(process.execPath, ['scripts/check-generic.mjs'], {
      cwd: process.cwd(),
      encoding: 'utf8',
    });
    const lines = output.split('\n');
    const countAfter = (label: string): number => {
      const index = lines.findIndex((line) => line.includes(label));
      expect(index, `未找到分组：${label}`).toBeGreaterThanOrEqual(0);
      const match = /T-03 扫描文件数：(\d+)/.exec(lines[index + 1] ?? '');
      expect(match, `缺少文件数：${label}`).not.toBeNull();
      return Number(match?.[1] ?? 0);
    };
    const coreCount = countAfter('T-03 扫描范围：内核');
    const schemaCount = countAfter('T-03 扫描范围：契约 Schema');
    const docCount = countAfter('T-03 扫描范围：文档');
    const srcFiles = countFiles(path.join(process.cwd(), 'src'), /\.(ts|md|json)$/);
    expect(coreCount).toBeGreaterThanOrEqual(srcFiles);
    expect(schemaCount).toBe(SCHEMA_FILES.length);
    expect(docCount).toBeGreaterThanOrEqual(5);
    expect(output).toContain('通用性检查通过');
    const script = fs.readFileSync(path.join(process.cwd(), 'scripts', 'check-generic.mjs'), 'utf8');
    expect(script).toContain('\\.(ts|js|md|json)$');
    expect(script).toContain("'schemas'");
  });

  it('通用 Brain 指令副本与 agent 指令原文一致且无项目绑定词', () => {
    const promptFile = path.join(process.cwd(), 'src', 'brain', 'prompts', 'brain.v1.md');
    const sourceDoc = path.join(process.cwd(), 'docs', 'brain', 'aitest-brain.md');
    const prompt = fs.readFileSync(promptFile, 'utf8');
    const doc = fs.readFileSync(sourceDoc, 'utf8');
    const fenced = /```\n([\s\S]*?)```/.exec(doc);
    expect(fenced).not.toBeNull();
    expect(prompt).toBe(fenced?.[1]);
    expect(prompt.trim().length).toBeGreaterThan(200);
    expect(prompt).not.toMatch(/https?:\/\//);
  });

  it('用例动作常量与 v0.6.0 CASE_ACTIONS 及 v1 预留动作一致', () => {
    expect(CASE_ACTIONS_V1.slice(0, CASE_ACTIONS.length)).toEqual([...CASE_ACTIONS]);
    expect(CASE_ACTIONS_V1.slice(CASE_ACTIONS.length)).toEqual([
      'http_request',
      'assert_json',
      'assert_data',
      'seed_data',
      'cleanup_data',
      'interact',
      'expect_visual',
      'expect_a11y',
    ]);
    expect(new Set(CASE_ACTIONS_V1).size).toBe(CASE_ACTIONS_V1.length);
    for (const action of OBSERVATION_ACTIONS) {
      expect(CASE_ACTIONS_V1 as readonly string[]).toContain(action);
    }
  });
});

function countFiles(dir: string, pattern: RegExp): number {
  let count = 0;
  const visit = (current: string): void => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const absolute = path.join(current, entry.name);
      if (entry.isDirectory()) {
        visit(absolute);
      } else if (pattern.test(entry.name)) {
        count += 1;
      }
    }
  };
  visit(dir);
  return count;
}
