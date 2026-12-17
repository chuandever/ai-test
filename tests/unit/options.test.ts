import { describe, expect, it } from 'vitest';

import {
  optionalEnum,
  optionalPositiveInt,
  optionalPositiveNumber,
} from '../../src/commands/options.js';

describe('cli option parsing', () => {
  it('未提供时返回 undefined', () => {
    expect(optionalPositiveInt(undefined, '--x')).toBeUndefined();
    expect(optionalPositiveNumber(undefined, '--x')).toBeUndefined();
    expect(optionalEnum(undefined, ['a', 'b'] as const, '--x')).toBeUndefined();
  });

  it('接受正整数、正数与枚举', () => {
    expect(optionalPositiveInt('5', '--x')).toBe(5);
    expect(optionalPositiveNumber('1.5', '--x')).toBe(1.5);
    expect(optionalEnum('a', ['a', 'b'] as const, '--x')).toBe('a');
  });

  it('拒绝非法值与错误类型', () => {
    expect(() => optionalPositiveInt('0', '--x')).toThrow(/正整数/);
    expect(() => optionalPositiveInt('-1', '--x')).toThrow(/正整数/);
    expect(() => optionalPositiveInt('1.5', '--x')).toThrow(/正整数/);
    expect(() => optionalPositiveInt(5, '--x')).toThrow(/正整数/);
    expect(() => optionalPositiveNumber('0', '--x')).toThrow(/正数/);
    expect(() => optionalPositiveNumber('abc', '--x')).toThrow(/正数/);
    expect(() => optionalPositiveNumber('', '--x')).toThrow(/正数/);
    expect(() => optionalEnum('c', ['a', 'b'] as const, '--x')).toThrow(/取值不合法/);
    expect(() => optionalEnum(1, ['a'] as const, '--x')).toThrow(/取值不合法/);
  });
});
