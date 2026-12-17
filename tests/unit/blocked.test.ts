import { describe, expect, it } from 'vitest';

import {
  classifyBlockedCode,
  countBlockedByCategory,
  normalizeBlocker,
} from '../../src/core/blocked.js';

describe('blocked / 分类与原因码', () => {
  it('四类阻塞来源映射稳定', () => {
    expect(classifyBlockedCode('blocked:tool').category).toBe('tool');
    expect(classifyBlockedCode('blocked:environment').category).toBe('environment');
    expect(classifyBlockedCode('blocked:data').category).toBe('data');
    expect(classifyBlockedCode('blocked:irreversible').category).toBe('irreversible');
  });

  it('已知错误码保留业务原因码', () => {
    expect(classifyBlockedCode('READ_ONLY_GUARD')).toEqual({
      category: 'tool',
      reason_code: 'write_guard',
    });
    expect(classifyBlockedCode('credentials_missing')).toEqual({
      category: 'environment',
      reason_code: 'credentials_missing',
    });
  });

  it('显式原因码优先于错误码映射', () => {
    const blocker = normalizeBlocker({
      code: 'blocked:tool',
      reason_code: 'expected_item_uncovered',
      message: '未覆盖',
      step_id: 's3',
    });
    expect(blocker).toMatchObject({
      code: 'blocked:tool',
      category: 'tool',
      reason_code: 'expected_item_uncovered',
      step_id: 's3',
    });
  });

  it('未知错误码归到工具能力且保留可读原因码', () => {
    const blocker = normalizeBlocker({ code: 'SOME_NEW_LIMIT', message: 'x' });
    expect(blocker.category).toBe('tool');
    expect(blocker.reason_code).toBe('some_new_limit');
  });

  it('分类计数忽略未分类项', () => {
    const counts = countBlockedByCategory([
      normalizeBlocker({ code: 'blocked:data', message: 'a' }),
      normalizeBlocker({ code: 'blocked:data', message: 'b' }),
      normalizeBlocker({ code: 'credentials_missing', message: 'c' }),
      { code: 'LEGACY', message: 'd' },
    ]);
    expect(counts).toEqual({ data: 2, environment: 1 });
  });
});
