import { describe, expect, it } from 'vitest';

import {
  addTemplateScope,
  containsSecretReference,
  renderTemplate,
  templateValue,
} from '../../src/core/template.js';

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
describe('凭据引用模板', () => {
  it('解析 secret:env 与 secret:file 引用且不进入计划字段', () => {
    const scope = {
      input: { name: '示例' },
      $secret: (ref: string) => (ref === 'env:AITEST_TEST_TOKEN' ? 'tok-123' : `resolved:${ref}`),
    };
    expect(renderTemplate('${secret:env:AITEST_TEST_TOKEN}', scope)).toBe('tok-123');
    expect(renderTemplate('Token ${secret:env:AITEST_TEST_TOKEN}', scope)).toBe('Token tok-123');
    expect(renderTemplate('${secret:file:/secrets/token.json#key}', scope)).toBe('resolved:file:/secrets/token.json#key');
    expect(renderTemplate({ Authorization: 'Token ${secret:env:AITEST_TEST_TOKEN}' }, scope)).toEqual({
      Authorization: 'Token tok-123',
    });
  });

  it('缺少凭据时给出明确错误', () => {
    const previous = process.env.AITEST_TEMPLATE_MISSING_SECRET;
    delete process.env.AITEST_TEMPLATE_MISSING_SECRET;
    try {
      expect(() => renderTemplate('${secret:env:AITEST_TEMPLATE_MISSING_SECRET}', {})).toThrow(/未设置/);
    } finally {
      if (previous !== undefined) {
        process.env.AITEST_TEMPLATE_MISSING_SECRET = previous;
      }
    }
  });

  it('未提供解析器时从进程环境变量读取', () => {
    const previous = process.env.AITEST_TEMPLATE_TEST_TOKEN;
    process.env.AITEST_TEMPLATE_TEST_TOKEN = 'from-env';
    try {
      expect(renderTemplate('${secret:env:AITEST_TEMPLATE_TEST_TOKEN}', {})).toBe('from-env');
    } finally {
      if (previous === undefined) {
        delete process.env.AITEST_TEMPLATE_TEST_TOKEN;
      } else {
        process.env.AITEST_TEMPLATE_TEST_TOKEN = previous;
      }
    }
  });
});


describe('凭据引用模板检测', () => {
  it('识别字符串、数组与嵌套对象中的 secret 引用', () => {
    expect(containsSecretReference('${secret:env:A}')).toBe(true);
    expect(containsSecretReference('Token ${secret:file:a#b}')).toBe(true);
    expect(containsSecretReference(['ok', '${secret:env:B}'])).toBe(true);
    expect(containsSecretReference({ nested: { value: '${secret:env:C}' } })).toBe(true);
    expect(containsSecretReference({ name: 'plain', list: [1, 2] })).toBe(false);
    expect(containsSecretReference(null)).toBe(false);
  });
});
