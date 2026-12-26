import fs from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  assertValidWithSchema,
  canonicalJson,
  listSchemaInfo,
  loadAllSchemas,
  loadSchema,
  normalizeSchemaName,
  repoRootPath,
  resolveSchemaDir,
  schemaPath,
  sha256Hex,
  sha256Prefixed,
  shortHash8,
  validateById,
  validateWithSchema,
} from '../../../src/contracts/loader.js';
import {
  V1Error,
  BrainError,
  exitCodeForV1Error,
  fromAitestError,
  isV1Error,
  toV1Error,
} from '../../../src/contracts/errors.js';
import {
  childPath,
  deepEqual,
  formatValidationErrors,
  validateJsonSchema,
} from '../../../src/contracts/schemaValidator.js';
import { AitestError } from '../../../src/core/errors.js';

describe('schemaValidator', () => {
  it('校验基础类型、const、enum 与布尔 schema', () => {
    expect(validateJsonSchema({ type: 'string' }, 'x').valid).toBe(true);
    expect(validateJsonSchema({ type: 'string' }, 1).errors[0]?.code).toBe('type_mismatch');
    expect(validateJsonSchema({ type: 'number' }, 1.5).valid).toBe(true);
    expect(validateJsonSchema({ type: 'number' }, Number.NaN).valid).toBe(false);
    expect(validateJsonSchema({ type: 'integer' }, 1).valid).toBe(true);
    expect(validateJsonSchema({ type: 'integer' }, 1.5).valid).toBe(false);
    expect(validateJsonSchema({ type: 'boolean' }, true).valid).toBe(true);
    expect(validateJsonSchema({ type: 'null' }, null).valid).toBe(true);
    expect(validateJsonSchema({ type: 'object' }, []).valid).toBe(false);
    expect(validateJsonSchema({ type: 'object' }, null).valid).toBe(false);
    expect(validateJsonSchema({ type: 'array' }, []).valid).toBe(true);
    expect(validateJsonSchema({ type: ['string', 'null'] }, null).valid).toBe(true);
    expect(validateJsonSchema({ type: ['string', 'null'] }, 1).errors[0]?.message).toContain('string | null');
    expect(validateJsonSchema(true, 'anything').valid).toBe(true);
    expect(validateJsonSchema(undefined, 'anything').valid).toBe(true);
    expect(validateJsonSchema(false, 'anything').errors[0]?.code).toBe('false_schema');
    expect(validateJsonSchema('not-a-schema', 'x').valid).toBe(true);
    expect(validateJsonSchema({ const: { a: 1 } }, { a: 1 }).valid).toBe(true);
    expect(validateJsonSchema({ const: 1 }, 2).errors[0]?.code).toBe('const_mismatch');
    expect(validateJsonSchema({ enum: ['a', 'b'] }, 'b').valid).toBe(true);
    expect(validateJsonSchema({ enum: ['a', 'b'] }, 'c').errors[0]?.code).toBe('enum_mismatch');
  });

  it('校验字符串长度、模式与格式', () => {
    expect(validateJsonSchema({ type: 'string', minLength: 2, maxLength: 3 }, 'ab').valid).toBe(true);
    expect(validateJsonSchema({ type: 'string', minLength: 2 }, 'a').errors[0]?.code).toBe('min_length');
    expect(validateJsonSchema({ type: 'string', maxLength: 2 }, 'abc').errors[0]?.code).toBe('max_length');
    expect(validateJsonSchema({ type: 'string', minLength: 2 }, '一').errors[0]?.code).toBe('min_length');
    expect(validateJsonSchema({ type: 'string', pattern: '^a+$' }, 'aa').valid).toBe(true);
    expect(validateJsonSchema({ type: 'string', pattern: '^a+$' }, 'b').errors[0]?.code).toBe('pattern_mismatch');
    expect(validateJsonSchema({ type: 'string', pattern: '[' }, 'x').valid).toBe(true);
    expect(validateJsonSchema({ type: 'string', format: 'date-time' }, '2026-12-25T05:45:25.123Z').valid).toBe(true);
    expect(validateJsonSchema({ type: 'string', format: 'date-time' }, '2026-12-25T05:45:25Z').valid).toBe(true);
    expect(validateJsonSchema({ type: 'string', format: 'date-time' }, 'not-date').errors[0]?.code).toBe('format_invalid');
    expect(validateJsonSchema({ type: 'string', format: 'uri' }, 'http://127.0.0.1:8080').valid).toBe(true);
    expect(validateJsonSchema({ type: 'string', format: 'uri' }, 'not-a-uri').errors[0]?.code).toBe('format_invalid');
    expect(validateJsonSchema({ type: 'string', format: 'uri' }, '1://bad').valid).toBe(false);
    expect(validateJsonSchema({ type: 'string', format: 'unknown' }, 'x').valid).toBe(true);
  });

  it('校验数值边界与 exclusive 边界', () => {
    expect(validateJsonSchema({ type: 'number', minimum: 1, maximum: 5 }, 3).valid).toBe(true);
    expect(validateJsonSchema({ type: 'number', minimum: 1 }, 0).errors[0]?.code).toBe('minimum');
    expect(validateJsonSchema({ type: 'number', maximum: 5 }, 6).errors[0]?.code).toBe('maximum');
    expect(validateJsonSchema({ type: 'number', exclusiveMinimum: 1 }, 1).errors[0]?.code).toBe('exclusive_minimum');
    expect(validateJsonSchema({ type: 'number', exclusiveMaximum: 5 }, 5).errors[0]?.code).toBe('exclusive_maximum');
    expect(validateJsonSchema({ type: 'number', minimum: 1, exclusiveMinimum: true }, 1).valid).toBe(false);
    expect(validateJsonSchema({ type: 'number', maximum: 5, exclusiveMaximum: true }, 5).valid).toBe(false);
  });

  it('校验数组与对象约束', () => {
    expect(validateJsonSchema({ type: 'array', minItems: 2, maxItems: 3 }, [1, 2]).valid).toBe(true);
    expect(validateJsonSchema({ type: 'array', minItems: 2 }, [1]).errors[0]?.code).toBe('min_items');
    expect(validateJsonSchema({ type: 'array', maxItems: 1 }, [1, 2]).errors[0]?.code).toBe('max_items');
    expect(
      validateJsonSchema({ type: 'array', items: { type: 'string' } }, ['a', 1]).errors[0]?.path,
    ).toBe('$[1]');
    expect(
      validateJsonSchema({ type: 'array', items: [{ type: 'string' }, { type: 'number' }] }, ['a', 1]).valid,
    ).toBe(true);
    expect(validateJsonSchema({ type: 'array', uniqueItems: true }, [1, 1]).errors[0]?.code).toBe('unique_items');
    expect(
      validateJsonSchema(
        { type: 'object', required: ['a'], properties: { a: { type: 'string' } }, additionalProperties: false },
        { a: 'x', b: 1 },
      ).errors.map((error) => error.code),
    ).toEqual(['additional_property']);
    expect(
      validateJsonSchema(
        { type: 'object', properties: { a: { type: 'string' } }, additionalProperties: { type: 'number' } },
        { a: 'x', b: 'y' },
      ).errors[0]?.path,
    ).toBe('$.b');
    expect(
      validateJsonSchema({ type: 'object', minProperties: 1, maxProperties: 2 }, {}).errors[0]?.code,
    ).toBe('min_properties');
    expect(
      validateJsonSchema({ type: 'object', minProperties: 1, maxProperties: 2 }, { a: 1, b: 2, c: 3 }).errors[0]?.code,
    ).toBe('max_properties');
    expect(
      validateJsonSchema({ type: 'object', properties: { a: { type: 'string' } } }, { a: 'x', extra: true }).valid,
    ).toBe(true);
  });

  it('解析本地 $ref 与引号键路径', () => {
    const schema = {
      $defs: { item: { type: 'object', required: ['name'], properties: { name: { type: 'string' } } } },
      type: 'object',
      properties: { 'bad-key': { $ref: '#/$defs/item' } },
    };
    const result = validateJsonSchema(schema, { 'bad-key': { name: 1 } });
    expect(result.errors[0]?.path).toBe('$["bad-key"].name');
    expect(validateJsonSchema({ $ref: '#/$defs/missing' }, {}).errors[0]?.code).toBe('ref_unresolved');
    expect(validateJsonSchema({ $ref: 'https://example.com/x' }, {}).errors[0]?.code).toBe('ref_unresolved');
    const escaped = {
      $defs: { 'a/b': { type: 'string' }, 'c~d': { type: 'number' } },
      properties: { x: { $ref: '#/$defs/a~1b' }, y: { $ref: '#/$defs/c~0d' } },
    };
    expect(validateJsonSchema(escaped, { x: 'ok', y: 1 }).valid).toBe(true);
    expect(validateJsonSchema(escaped, { x: 1, y: 'no' }).errors).toHaveLength(2);
    expect(validateJsonSchema({ $ref: '#' }, null).valid).toBe(true);
    const arrayRef = {
      $defs: { list: [{ type: 'string' }] },
      properties: { x: { $ref: '#/$defs/list/0' } },
    };
    expect(validateJsonSchema(arrayRef, { x: 'ok' }).valid).toBe(true);
    expect(validateJsonSchema(arrayRef, { x: 1 }).valid).toBe(false);
    expect(
      validateJsonSchema({ $defs: { list: [] }, properties: { x: { $ref: '#/$defs/list/0' } } }, { x: 1 })
        .errors[0]?.code,
    ).toBe('ref_unresolved');
    expect(validateJsonSchema({ type: 'string', format: 'uri' }, 'http://[').valid).toBe(false);
  });

  it('组合关键字 allOf/anyOf/oneOf/not/if-then-else', () => {
    expect(validateJsonSchema({ allOf: [{ type: 'string' }, { minLength: 2 }] }, 'a').errors[0]?.code).toBe('min_length');
    expect(validateJsonSchema({ anyOf: [{ type: 'string' }, { type: 'number' }] }, 1).valid).toBe(true);
    expect(validateJsonSchema({ anyOf: [{ type: 'string' }, { type: 'number' }] }, true).errors[0]?.code).toBe(
      'any_of_mismatch',
    );
    expect(validateJsonSchema({ oneOf: [{ type: 'number' }, { type: 'integer' }] }, 1).errors[0]?.code).toBe(
      'one_of_mismatch',
    );
    expect(validateJsonSchema({ oneOf: [{ type: 'string' }, { type: 'number' }] }, 1).valid).toBe(true);
    expect(validateJsonSchema({ not: { type: 'string' } }, 'x').errors[0]?.code).toBe('not_mismatch');
    expect(validateJsonSchema({ not: { type: 'string' } }, 1).valid).toBe(true);
    const conditional = {
      if: { properties: { kind: { const: 'a' } }, required: ['kind'] },
      then: { required: ['a'] },
      else: { required: ['b'] },
    };
    expect(validateJsonSchema(conditional, { kind: 'a', a: 1 }).valid).toBe(true);
    expect(validateJsonSchema(conditional, { kind: 'a' }).errors[0]?.path).toBe('$.a');
    expect(validateJsonSchema(conditional, { kind: 'b', b: 1 }).valid).toBe(true);
    expect(validateJsonSchema(conditional, { kind: 'b' }).errors[0]?.path).toBe('$.b');
    expect(validateJsonSchema({ if: { required: ['x'] }, then: { required: ['y'] } }, {}).valid).toBe(true);
    const duplicate = validateJsonSchema(
      { allOf: [{ type: 'string' }, { type: 'string' }] },
      1,
    );
    expect(duplicate.errors).toHaveLength(1);
  });

  it('辅助函数输出稳定结果', () => {
    expect(childPath('$', 'a')).toBe('$.a');
    expect(childPath('$.a', 'b')).toBe('$.a.b');
    expect(childPath('$', 0)).toBe('$[0]');
    expect(childPath('$', 'a-b')).toBe('$["a-b"]');
    expect(deepEqual({ a: [1, { b: 2 }] }, { a: [1, { b: 2 }] })).toBe(true);
    expect(deepEqual({ a: 1 }, { a: 1, b: 2 })).toBe(false);
    expect(deepEqual([1], [1, 2])).toBe(false);
    const result = validateJsonSchema({ type: 'object', required: ['x'] }, {});
    expect(formatValidationErrors(result.errors)).toContain('$.x');
  });
});

describe('contracts loader', () => {
  it('加载 Schema、按标识校验与列举信息', () => {
    expect(resolveSchemaDir()).toContain('schemas');
    expect(schemaPath('brain-request')).toBe(schemaPath('brain-request.schema.json'));
    expect(normalizeSchemaName('brain-request.schema.json')).toBe('brain-request');
    expect(() => normalizeSchemaName('nope')).toThrow(V1Error);
    expect(loadAllSchemas()['brain-request'].title).toContain('BrainRequest');
    expect(loadSchema('brain-request')).toBe(loadSchema('brain-request'));
    expect(listSchemaInfo()).toHaveLength(24);
    expect(listSchemaInfo().map((info) => info.schemaId)).toEqual(
      expect.arrayContaining([
        'aitest/cleanup-ledger@1',
        'aitest/write-closure@1',
        'aitest/write-plans@1',
        'aitest/cancel-request@1',
      ]),
    );
    expect(validateById('aitest/brain-request@1', {}).valid).toBe(false);
    expect(() => validateById('aitest/nope@1', {})).toThrow(V1Error);
    expect(validateWithSchema('cli-response', { schema: 'aitest/cli-response@1', status: 'ok', command: 'x', data: {} }).valid).toBe(true);
    expect(() => assertValidWithSchema('cli-response', { status: 'ok' })).toThrow(V1Error);
    expect(assertValidWithSchema('cli-response', { schema: 'aitest/cli-response@1', status: 'ok', command: 'x', data: {} }).valid).toBe(true);
    expect(fs.existsSync(path.join(repoRootPath(), 'package.json'))).toBe(true);
  });

  it('canonicalJson 与哈希函数对键序稳定', () => {
    const left = canonicalJson({ b: [2, { d: 4, c: 3 }], a: 1, skip: undefined });
    const right = canonicalJson({ a: 1, b: [2, { c: 3, d: 4 }] });
    expect(left).toBe(right);
    expect(left).not.toContain('skip');
    expect(canonicalJson([1, { b: 1, a: 2 }])).toBe('[1,{"a":2,"b":1}]');
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(sha256Prefixed('abc')).toBe(`sha256:${sha256Hex('abc')}`);
    expect(shortHash8('abc')).toHaveLength(8);
  });
});

describe('v1 错误模型', () => {
  it('V1Error/BrainError 行为与退出码映射', () => {
    const error = new V1Error('CONFIG_MISSING_INPUT', '缺少配置', { reasonCode: 'brain_config_missing' });
    expect(error.name).toBe('V1Error');
    expect(error.reasonCode).toBe('brain_config_missing');
    expect(error.retryable).toBe(false);
    expect(error.reasonCode).toBeTruthy();
    expect(exitCodeForV1Error(error)).toBe(3);
    const defaultReason = new V1Error('BRAIN_TIMEOUT', '超时');
    expect(defaultReason.reasonCode).toBe('request_timeout');
    const brain = new BrainError('BRAIN_UNAVAILABLE', '不可达', { retryable: true });
    expect(brain).toBeInstanceOf(V1Error);
    expect(brain.name).toBe('BrainError');
    expect(isV1Error(error)).toBe(true);
    expect(isV1Error(new Error('x'))).toBe(false);
  });

  it('适配 AitestError 与未知错误', () => {
    const aitest = new AitestError('BLOCKED', '阻塞', { hint: 'hint', details: { reason_code: 'gate_failed' } });
    const converted = fromAitestError(aitest);
    expect(converted.code).toBe('BLOCKED');
    expect(converted.reasonCode).toBe('gate_failed');
    expect(converted.hint).toBe('hint');
    const unknownReason = new AitestError('FAILED', '失败', { details: { reason_code: 'Not A Reason' } });
    expect(fromAitestError(unknownReason).reasonCode).toBe('internal_error');
    const bogusCode = new AitestError('FAILED', 'x');
    Object.defineProperty(bogusCode, 'code', { value: 'OTHER' });
    expect(fromAitestError(bogusCode).code).toBe('FAILED');
    expect(toV1Error(aitest).reasonCode).toBe('gate_failed');
    expect(toV1Error(new Error('boom'))).toMatchObject({ code: 'FAILED', reasonCode: 'internal_error' });
    expect(toV1Error('text').message).toBe('text');
  });
});

describe('schemaValidator 引用循环与深度保护', () => {
  it('检测同一路径上的 $ref 自循环', () => {
    const schema = {
      $defs: { node: { $ref: '#/$defs/node' } },
      $ref: '#/$defs/node',
    };
    const result = validateJsonSchema(schema, {});
    expect(result.valid).toBe(false);
    expect(result.errors.some((error) => error.code === 'ref_cycle')).toBe(true);
  });

  it('递归 $ref 按数据路径展开，超深嵌套触发深度上限', () => {
    const schema = {
      $defs: {
        node: {
          type: 'object',
          properties: {
            value: { type: 'string' },
            next: { $ref: '#/$defs/node' },
          },
        },
      },
      $ref: '#/$defs/node',
    };
    const shallow = { value: 'a', next: { value: 'b' } };
    expect(validateJsonSchema(schema, shallow).valid).toBe(true);
    let deep: Record<string, unknown> = { value: 'leaf' };
    for (let index = 0; index < 80; index += 1) {
      deep = { next: deep };
    }
    const result = validateJsonSchema(schema, deep);
    expect(result.valid).toBe(false);
    expect(result.errors.some((error) => error.code === 'schema_depth_exceeded')).toBe(true);
  });

  it('组合器中的 $ref 循环同样受保护', () => {
    const schema = {
      $defs: {
        loop: { anyOf: [{ $ref: '#/$defs/loop' }, { type: 'string' }] },
      },
      $ref: '#/$defs/loop',
    };
    const result = validateJsonSchema(schema, 123);
    expect(result.valid).toBe(false);
    expect(
      result.errors.some((error) => error.code === 'ref_cycle' || error.code === 'any_of_mismatch'),
    ).toBe(true);
  });
});
