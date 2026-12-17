import { describe, expect, it } from 'vitest';

import { evaluateStateRule } from '../../src/core/stateRule.js';

describe('state rule', () => {
  it('无规则时为 unknown，不臆造', () => {
    expect(evaluateStateRule(undefined, { url: 'http://x' })).toEqual({
      value: 'unknown',
      source: 'unknown',
    });
    expect(evaluateStateRule({}, { url: 'http://x' })).toEqual({
      value: 'unknown',
      source: 'unknown',
    });
  });

  it('按 URL 正则命中 edit/view', () => {
    expect(
      evaluateStateRule({ url_regex: '/edit/', value: 'edit' }, { url: 'http://x/edit/1' }),
    ).toEqual({
      value: 'edit',
      source: 'project_rule',
      evidence: 'url_regex /edit/',
    });
    expect(
      evaluateStateRule({ url_regex: '/run/', value: 'view' }, { url: 'http://x/edit' }),
    ).toEqual({ value: 'unknown', source: 'unknown' });
  });

  it('按选择器取值映射命中，非法正则回退 unknown', () => {
    expect(
      evaluateStateRule(
        { selector: '.mode', map: { 编辑态: 'edit', 运行态: 'view' } },
        { url: 'http://x', text: ' 运行态 ' },
      ),
    ).toEqual({
      value: 'view',
      source: 'project_rule',
      evidence: 'selector .mode => 运行态',
    });
    expect(
      evaluateStateRule(
        { selector: '.mode', map: { 编辑态: 'edit' } },
        { url: 'http://x', text: '未知' },
      ),
    ).toEqual({ value: 'unknown', source: 'unknown' });
    expect(
      evaluateStateRule({ url_regex: '[', value: 'edit' }, { url: 'http://x' }),
    ).toEqual({ value: 'unknown', source: 'unknown' });
  });
});
