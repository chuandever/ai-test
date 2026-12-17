import { describe, expect, it } from 'vitest';

import { addTemplateScope, renderTemplate, templateValue } from '../../src/core/template.js';

describe('模板渲染', () => {
  const scope = {
    run: { id: 'apply-1', short: '1' },
    input: { name: '示例', count: 3, enabled: true },
    item: { id: 9, result: { id: 9 }, before: { value: '旧值' } },
    empty: { value: null },
    array: [1, 2],
    object: { nested: { key: 'v' } },
  };

  it('整串变量保留原始类型', () => {
    expect(renderTemplate('${input.count}', scope)).toBe(3);
    expect(renderTemplate('${input.enabled}', scope)).toBe(true);
    expect(renderTemplate('${object.nested}', scope)).toEqual({ key: 'v' });
    expect(renderTemplate('${array}', scope)).toEqual([1, 2]);
  });

  it('混合文本按字符串拼接', () => {
    expect(renderTemplate('编号-${item.id}-${input.name}', scope)).toBe('编号-9-示例');
    expect(renderTemplate('${empty.value}', scope)).toBeNull();
    expect(renderTemplate('${item.before.value}', scope)).toBe('旧值');
  });

  it('递归渲染数组与对象', () => {
    expect(
      renderTemplate({ name: '${input.name}', list: ['${item.id}', 2], nested: { id: '${item.id}' } }, scope),
    ).toEqual({ name: '示例', list: [9, 2], nested: { id: 9 } });
  });

  it('非字符串原样返回', () => {
    expect(renderTemplate(5, scope)).toBe(5);
    expect(renderTemplate(null, scope)).toBeNull();
    expect(renderTemplate(undefined, scope)).toBeUndefined();
  });

  it('变量缺失时报配置错误', () => {
    expect(() => renderTemplate('${input.missing}', scope)).toThrow(/模板变量不存在/);
    expect(() => templateValue(scope, 'item.missing.deep')).toThrow(/模板变量不存在/);
    expect(() => templateValue({ scalar: 1 }, 'scalar.x')).toThrow(/模板变量不存在/);
  });

  it('对象插入到字符串时序列化', () => {
    expect(renderTemplate('值=${object.nested}', scope)).toBe('值={"key":"v"}');
  });

  it('可追加作用域', () => {
    const next = addTemplateScope(scope, 'extra', { id: 1 });
    expect(renderTemplate('${extra.id}', next)).toBe(1);
    expect(scope).not.toHaveProperty('extra');
  });
});