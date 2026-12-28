import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { V1Error } from './errors.js';
import { SCHEMA_FILE_BY_ID, SCHEMA_FILES, type SchemaFileName, type SchemaId } from './constants.js';
import { validateJsonSchema, type SchemaValidationResult } from './schemaValidator.js';

const moduleDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(moduleDir, '..', '..');

function schemaDirCandidates(): string[] {
  return [
    path.join(repoRoot, 'schemas', 'v1'),
    path.join(moduleDir, '..', 'schemas', 'v1'),
    path.join(repoRoot, 'dist', 'schemas', 'v1'),
  ];
}

let cachedSchemaDir: string | undefined;

export function resolveSchemaDir(): string {
  if (cachedSchemaDir !== undefined) {
    return cachedSchemaDir;
  }
  for (const candidate of schemaDirCandidates()) {
    if (fs.existsSync(path.join(candidate, 'brain-request.schema.json'))) {
      cachedSchemaDir = candidate;
      return candidate;
    }
  }
  throw new V1Error('CONFIG', '找不到契约 Schema 目录（schemas/v1）', {
    reasonCode: 'schema_invalid',
    hint: '确认仓库根目录存在 schemas/v1/*.schema.json，或重新构建以复制契约资源',
  });
}

export function normalizeSchemaName(name: string): SchemaFileName {
  const stripped = name.replace(/\.schema\.json$/i, '').replace(/\.json$/i, '');
  if (!(SCHEMA_FILES as readonly string[]).includes(stripped)) {
    throw new V1Error('CONFIG', `未知 Schema：${name}`, { reasonCode: 'schema_invalid' });
  }
  return stripped as SchemaFileName;
}

export function schemaPath(name: string): string {
  return path.join(resolveSchemaDir(), `${normalizeSchemaName(name)}.schema.json`);
}

const schemaCache = new Map<SchemaFileName, Record<string, unknown>>();

export function loadSchema(name: string): Record<string, unknown> {
  const normalized = normalizeSchemaName(name);
  const cached = schemaCache.get(normalized);
  if (cached !== undefined) {
    return cached;
  }
  const file = schemaPath(normalized);
  let raw: string;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (error) {
    throw new V1Error('CONFIG', `无法读取 Schema 文件：${file}`, {
      reasonCode: 'schema_invalid',
      details: { cause: (error as Error).message },
    });
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new V1Error('CONFIG', `Schema JSON 解析失败：${file}`, {
      reasonCode: 'schema_invalid',
      details: { cause: (error as Error).message },
    });
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new V1Error('CONFIG', `Schema 不是 JSON 对象：${file}`, { reasonCode: 'schema_invalid' });
  }
  schemaCache.set(normalized, parsed as Record<string, unknown>);
  return parsed as Record<string, unknown>;
}

export function loadAllSchemas(): Record<SchemaFileName, Record<string, unknown>> {
  const result = {} as Record<SchemaFileName, Record<string, unknown>>;
  for (const name of SCHEMA_FILES) {
    result[name] = loadSchema(name);
  }
  return result;
}

export function validateWithSchema(name: string, data: unknown): SchemaValidationResult {
  return validateJsonSchema(loadSchema(name), data);
}

export function validateById(schemaId: SchemaId | string, data: unknown): SchemaValidationResult {
  const file = (SCHEMA_FILE_BY_ID as Record<string, SchemaFileName | undefined>)[schemaId];
  if (file === undefined) {
    throw new V1Error('CONFIG', `未知契约 Schema 标识：${schemaId}`, {
      reasonCode: 'schema_invalid',
    });
  }
  return validateWithSchema(file, data);
}

export function assertValidWithSchema(
  name: string,
  data: unknown,
): SchemaValidationResult {
  const result = validateWithSchema(name, data);
  if (!result.valid) {
    throw new V1Error('CONFIG', `Schema 校验失败（${name}）`, {
      reasonCode: 'schema_invalid',
      details: { errors: result.errors },
    });
  }
  return result;
}

export interface SchemaInfo {
  file: string;
  schemaId: string;
  title: string | undefined;
}

export function listSchemaInfo(): SchemaInfo[] {
  return SCHEMA_FILES.map((name) => {
    const schema = loadSchema(name);
    const properties = schema.properties as Record<string, unknown> | undefined;
    const schemaProp = properties?.schema as Record<string, unknown> | undefined;
    return {
      file: `${name}.schema.json`,
      schemaId: typeof schemaProp?.const === 'string' ? schemaProp.const : '',
      title: typeof schema.title === 'string' ? schema.title : undefined,
    };
  });
}

function sortJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => sortJsonValue(item));
  }
  if (typeof value === 'object' && value !== null) {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const item = (value as Record<string, unknown>)[key];
      if (item !== undefined) {
        sorted[key] = sortJsonValue(item);
      }
    }
    return sorted;
  }
  return value;
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortJsonValue(value));
}

export function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

export function sha256Prefixed(text: string): string {
  return `sha256:${sha256Hex(text)}`;
}

export function shortHash8(text: string): string {
  return sha256Hex(text).slice(0, 8);
}

export function repoRootPath(): string {
  return repoRoot;
}
