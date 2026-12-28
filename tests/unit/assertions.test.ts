import { describe, expect, it } from 'vitest';

import {
  containsAssertion,
  countAssertion,
  equalsAssertion,
  getJsonPath,
  jsonPathExistsAssertion,
  lengthAssertion,
  regexAssertion,
  urlAssertion,
} from '../../src/core/assertions.js';

describe('assertions', () => {
  it('比较相等值', () => {
    expect(equalsAssertion('a', 'a').passed).toBe(true);
    expect(equalsAssertion({ a: 1 }, { a: 1 }).passed).toBe(true);
    expect(equalsAssertion(true, false).passed).toBe(false);
    expect(equalsAssertion(undefined, undefined).passed).toBe(true);
  });

  it('文本包含与正则', () => {
    expect(containsAssertion('Hello World', 'world').passed).toBe(true);
    expect(containsAssertion('Hello', 'x').passed).toBe(false);
    expect(regexAssertion('abc123', '\\d+').passed).toBe(true);
    expect(regexAssertion('abc', '\\d+').passed).toBe(false);
    const invalid = regexAssertion('abc', '[');
    expect(invalid.passed).toBe(false);
    expect(invalid.expected).toMatch(/正则无效/);
  });

  it('数量断言', () => {
    expect(countAssertion(3, { min: 2 }).passed).toBe(true);
    expect(countAssertion(3, { max: 2 }).passed).toBe(false);
    expect(countAssertion(3, { equals: 3 }).passed).toBe(true);
    expect(countAssertion(3, {}).passed).toBe(false);
    expect(countAssertion(1, { min: 1, max: 3, equals: 1 }).passed).toBe(true);
  });

  it('URL 断言', () => {
    expect(urlAssertion('http://a/b', { contains: '/b' }).passed).toBe(true);
    expect(urlAssertion('http://a/b', { equals: 'http://a/b' }).passed).toBe(true);
    expect(urlAssertion('http://a/b', { equals: 'http://a/c' }).passed).toBe(false);
    // 相对路径 equals 按当前站点源解析后比较
    expect(urlAssertion('http://a/', { equals: '/' }).passed).toBe(true);
    expect(urlAssertion('http://a/b?x=1', { equals: '/b?x=1' }).passed).toBe(true);
    expect(urlAssertion('http://a/b?x=1', { equals: '/' }).passed).toBe(false);
    expect(urlAssertion('http://a/b#hash', { equals: '/b' }).passed).toBe(true);
    expect(urlAssertion('not-a-url', { equals: '/' }).passed).toBe(false);
  });

  it('JSON 路径取值', () => {
    const data = { items: [{ id: 1, tags: ['a'] }, { id: 2 }], nested: { ok: true } };
    expect(getJsonPath(data, '$.items[0].id')).toBe(1);
    expect(getJsonPath(data, 'items[1].id')).toBe(2);
    expect(getJsonPath(data, '$.items[0].tags[0]')).toBe('a');
    expect(getJsonPath(data, 'nested.ok')).toBe(true);
    expect(getJsonPath(data, '')).toBe(data);
    expect(getJsonPath(data, '$')).toBe(data);
    expect(getJsonPath(data, '$.items[9]')).toBeUndefined();
    expect(getJsonPath(data, '$.items[abc]')).toBeUndefined();
    expect(getJsonPath(data, '$.nested.missing.deep')).toBeUndefined();
    expect(getJsonPath(42, 'a')).toBeUndefined();
    expect(getJsonPath(null, 'a')).toBeUndefined();
  });

  it('JSON 路径存在与长度断言', () => {
    const data = { items: [1, 2, 3] };
    expect(jsonPathExistsAssertion(data, '$.items').passed).toBe(true);
    expect(jsonPathExistsAssertion(data, '$.missing').passed).toBe(false);
    expect(lengthAssertion([1, 2], { min: 2 }).passed).toBe(true);
    expect(lengthAssertion('abc', { equals: 3 }).passed).toBe(true);
    expect(lengthAssertion({ a: 1 }, { max: 1 }).passed).toBe(true);
    expect(lengthAssertion(42, { min: 0 }).passed).toBe(false);
  });
});