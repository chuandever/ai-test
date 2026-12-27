import { describe, expect, it } from 'vitest';

import {
  matchOutOfScopeCriteria,
  outOfScopeItemTexts,
} from '../../../src/plan/outOfScope.js';

describe('plan/outOfScope 验收标准匹配', () => {
  it('只解析 item 或字符串条目，忽略 reason 与缺失 item 的记录', () => {
    expect(
      outOfScopeItemTexts([
        'AC-1 说明',
        { item: 'AC-2', reason: '因为 AC-10 仍待覆盖' },
        { reason: '只有理由' },
        { item: '   ' },
        42,
        null,
      ]),
    ).toEqual(['AC-1 说明', 'AC-2']);
  });

  it('ID 采用边界匹配，AC-1 不误匹配 AC-10', () => {
    const excluded = matchOutOfScopeCriteria(
      ['AC-1 不在范围', { item: 'AC-2', reason: '理由里提到 AC-10' }],
      [
        { id: 'AC-1', text: '首页可见' },
        { id: 'AC-10', text: '分页可见' },
        { id: 'AC-2', text: '写操作' },
      ],
    );
    expect(excluded.has('AC-1')).toBe(true);
    expect(excluded.has('AC-2')).toBe(true);
    expect(excluded.has('AC-10')).toBe(false);
  });

  it('完整验收标准文本出现在 item 中时命中，缺 id 的条目跳过', () => {
    const excluded = matchOutOfScopeCriteria(
      [{ item: '该标准「登录页提示」本轮不测', reason: '范围外' }],
      [
        { id: 'AC-3', text: '登录页提示' },
        { id: '', text: '空 ID' },
        { id: 'AC-4', text: '   ' },
      ],
    );
    expect([...excluded]).toEqual(['AC-3']);
  });

  it('无条目或条目均为空白时返回空集合', () => {
    expect(matchOutOfScopeCriteria([], [{ id: 'AC-1', text: '首页' }]).size).toBe(0);
    expect(matchOutOfScopeCriteria([{ reason: '无 item' }], [{ id: 'AC-1' }]).size).toBe(0);
  });

  it('带正则元字符的 ID 按字面量匹配', () => {
    const excluded = matchOutOfScopeCriteria(
      ['R.1 不测', 'R11x 不在范围'],
      [
        { id: 'R.1', text: '点号' },
        { id: 'R11', text: '普通' },
      ],
    );
    expect(excluded.has('R.1')).toBe(true);
    expect(excluded.has('R11')).toBe(false);
  });
});
