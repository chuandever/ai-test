import { describe, expect, it } from 'vitest';

import { validateJsonSchema } from '../../src/core/brainSchema.js';

describe('brainSchema / JSON Schema 最小校验器', () => {
  const objectSchema = {
    type: 'object',
    additionalProperties: false,
    required: ['name', 'steps'],
    properties: {
      name: { type: 'string', minLength: 1, maxLength: 20, pattern: '^[a-z]+$' },
      steps: {
        type: 'array',
        minItems: 1,
        maxItems: 2,
        items: {
          type: 'object',
          required: ['action'],
          properties: {
            action: { type: 'string' },
            count: { type: 'integer', minimum: 0, maximum: 5, exclusiveMinimum: -1, exclusiveMaximum: 6 },
            ratio: { type: 'number' },
            done: { type: 'boolean' },
            note: { type: ['string', 'null'] },
          },
        },
      },
    },
  };

  it('合法值返回空错误列表', () => {
    const value = {
      name: 'login',
      steps: [
        { action: 'open', count: 1, ratio: 0.5, done: true, note: null },
        { action: 'submit', count: 5 },
      ],
    };
    expect(validateJsonSchema(objectSchema, value)).toEqual([]);
  });

  it('布尔 schema 与非法 schema 节点', () => {
    expect(validateJsonSchema(true, { anything: 1 })).toEqual([]);
    expect(validateJsonSchema(false, 1)).toEqual([
      { path: '$', keyword: 'false', message: '该位置不允许出现值' },
    ]);
    expect(validateJsonSchema('string', 1)).toEqual([
      { path: '$', keyword: 'schema', message: 'schema 节点必须是对象或布尔值' },
    ]);
  });

  it('type 定义无效或类型不匹配时定位到路径', () => {
    expect(validateJsonSchema({ type: 123 }, 1)[0]).toMatchObject({ path: '$', keyword: 'type' });
    expect(validateJsonSchema({ type: 'unknown' }, 1)[0]).toMatchObject({ keyword: 'type' });
    expect(validateJsonSchema({ type: [] }, 1)[0]).toMatchObject({ keyword: 'type' });
    expect(validateJsonSchema({ type: ['string', 'number'] }, true)).toEqual([
      { path: '$', keyword: 'type', message: '类型应为 string | number，实际为 boolean' },
    ]);
    expect(validateJsonSchema({ type: 'object' }, [])[0].message).toContain('实际为 array');
    expect(validateJsonSchema({ type: 'string' }, null)[0].message).toContain('实际为 null');
    expect(validateJsonSchema({ type: 'integer' }, 1.5)[0].keyword).toBe('type');
    expect(validateJsonSchema({ type: 'number' }, Number.NaN)[0].keyword).toBe('type');
    expect(validateJsonSchema({ type: 'boolean' }, 'yes')[0].keyword).toBe('type');
    expect(validateJsonSchema({ type: 'null' }, 0)[0].keyword).toBe('type');
  });

  it('required / properties / additionalProperties', () => {
    const errors = validateJsonSchema(objectSchema, {
      name: 'LOGIN',
      steps: [],
      extra: true,
      'bad-key': 1,
    });
    expect(errors.map((item) => `${item.keyword}:${item.path}`)).toEqual(
      expect.arrayContaining([
        'pattern:$.name',
        'minItems:$.steps',
        'additionalProperties:$.extra',
        'additionalProperties:$["bad-key"]',
      ]),
    );
  });

  it('required 结构非法与缺失字段', () => {
    expect(validateJsonSchema({ type: 'object', required: 'x' }, {})[0]).toMatchObject({
      keyword: 'required',
      message: 'required 必须是字符串数组',
    });
    const errors = validateJsonSchema({ type: 'object', required: ['a', 1] }, {});
    expect(errors.some((item) => item.message === 'required 只能包含字符串')).toBe(true);
    expect(errors.some((item) => item.path === '$.a' && item.message === '缺少必填字段')).toBe(true);
    expect(validateJsonSchema({ type: 'object', properties: [] }, {})[0]).toMatchObject({
      keyword: 'properties',
    });
  });

  it('additionalProperties 支持子 schema 与非法定义', () => {
    const schema = {
      type: 'object',
      properties: { known: { type: 'string' } },
      additionalProperties: { type: 'integer' },
    };
    expect(validateJsonSchema(schema, { known: 'a', other: 2 })).toEqual([]);
    expect(validateJsonSchema(schema, { known: 'a', other: 'x' })).toEqual([
      { path: '$.other', keyword: 'type', message: '类型应为 integer，实际为 string' },
    ]);
    expect(
      validateJsonSchema({ type: 'object', additionalProperties: 'yes' }, { a: 1 })[0],
    ).toMatchObject({ keyword: 'additionalProperties' });
    expect(
      validateJsonSchema({ type: 'object', additionalProperties: true }, { a: 1 }),
    ).toEqual([]);
  });

  it('字符串、数字、数组约束逐项校验', () => {
    expect(validateJsonSchema({ type: 'string', minLength: 3 }, 'ab')[0].keyword).toBe('minLength');
    expect(validateJsonSchema({ type: 'string', maxLength: 1 }, 'ab')[0].keyword).toBe('maxLength');
    expect(validateJsonSchema({ type: 'string', pattern: '(' }, 'ab')[0]).toMatchObject({
      keyword: 'pattern',
      message: 'schema 的 pattern 不是合法正则',
    });
    expect(validateJsonSchema({ type: 'string', pattern: '^\\d+$' }, 'ab')[0].keyword).toBe(
      'pattern',
    );
    expect(validateJsonSchema({ type: 'number', minimum: 2 }, 1)[0].keyword).toBe('minimum');
    expect(validateJsonSchema({ type: 'number', maximum: 2 }, 3)[0].keyword).toBe('maximum');
    expect(validateJsonSchema({ type: 'number', exclusiveMinimum: 1 }, 1)[0].keyword).toBe(
      'exclusiveMinimum',
    );
    expect(validateJsonSchema({ type: 'number', exclusiveMaximum: 1 }, 1)[0].keyword).toBe(
      'exclusiveMaximum',
    );
    expect(validateJsonSchema({ type: 'array', minItems: 2 }, [1])[0].keyword).toBe('minItems');
    expect(validateJsonSchema({ type: 'array', maxItems: 1 }, [1, 2])[0].keyword).toBe('maxItems');
  });

  it('items 支持单个 schema 与元组数组', () => {
    const single = { type: 'array', items: { type: 'string' } };
    expect(validateJsonSchema(single, ['a', 'b'])).toEqual([]);
    expect(validateJsonSchema(single, ['a', 2])[0]).toMatchObject({ path: '$[1]', keyword: 'type' });

    const tuple = { type: 'array', items: [{ type: 'string' }, { type: 'integer' }] };
    expect(validateJsonSchema(tuple, ['a', 1])).toEqual([]);
    expect(validateJsonSchema(tuple, ['a', 'b'])[0]).toMatchObject({ path: '$[1]' });
    expect(validateJsonSchema(tuple, ['a'])).toEqual([]);
  });

  it('const 与 enum 做深比较', () => {
    expect(validateJsonSchema({ const: { a: 1, b: [1, 2] } }, { a: 1, b: [1, 2] })).toEqual([]);
    expect(validateJsonSchema({ const: { a: 1 } }, { a: 2 })[0].keyword).toBe('const');
    expect(validateJsonSchema({ const: [1, 2] }, [1])[0].keyword).toBe('const');
    expect(validateJsonSchema({ const: { a: 1 } }, { a: 1, b: 2 })[0].keyword).toBe('const');
    expect(validateJsonSchema({ enum: ['a', { b: 1 }] }, { b: 1 })).toEqual([]);
    expect(validateJsonSchema({ enum: ['a', 'b'] }, 'c')[0].keyword).toBe('enum');
    expect(validateJsonSchema({ enum: 'x' }, 'x')[0]).toMatchObject({
      keyword: 'enum',
      message: 'enum 必须是数组',
    });
  });

  it('allOf / anyOf / oneOf / not 组合关键字', () => {
    const base = { type: 'object', properties: { n: { type: 'integer' } } };
    expect(
      validateJsonSchema({ allOf: [base, { required: ['n'] }] }, { n: 1 }),
    ).toEqual([]);
    expect(
      validateJsonSchema({ allOf: [base, { required: ['n'] }] }, {})[0].keyword,
    ).toBe('required');

    const anyOf = { anyOf: [{ type: 'string' }, { type: 'integer' }] };
    expect(validateJsonSchema(anyOf, 1)).toEqual([]);
    expect(validateJsonSchema(anyOf, true)[0]).toMatchObject({ keyword: 'anyOf' });

    const oneOf = { oneOf: [{ type: 'number' }, { type: 'integer' }] };
    expect(validateJsonSchema(oneOf, 1.5)).toEqual([]);
    expect(validateJsonSchema(oneOf, 1)[0].keyword).toBe('oneOf');
    expect(validateJsonSchema(oneOf, 'x')[0].keyword).toBe('oneOf');

    expect(validateJsonSchema({ not: { type: 'string' } }, 1)).toEqual([]);
    expect(validateJsonSchema({ not: { type: 'string' } }, 'x')[0]).toMatchObject({
      keyword: 'not',
    });

    for (const keyword of ['allOf', 'anyOf', 'oneOf']) {
      const errors = validateJsonSchema({ [keyword]: [] }, 1);
      expect(errors[0]).toMatchObject({ keyword, message: `${keyword} 必须是非空数组` });
      expect(validateJsonSchema({ [keyword]: 'x' }, 1)[0].keyword).toBe(keyword);
    }
  });

  it('组合关键字与类型断言可以叠加报错', () => {
    const errors = validateJsonSchema({ anyOf: [{ type: 'boolean' }], type: 'integer' }, 'x');
    expect(errors.map((item) => item.keyword)).toEqual(['anyOf', 'type']);
  });
});
