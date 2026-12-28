import { describe, expect, it } from 'vitest';

import { buildReproSteps } from '../../../src/deliver/index.js';

describe('buildReproSteps 复现步骤生成', () => {
  it('按动作生成可读步骤并套用基础地址', () => {
    const steps = [
      { id: 's1', action: 'goto', path: '/login' },
      { id: 's2', action: 'goto', url: 'http://example.test/login' },
      { id: 's3', action: 'fill', selector: '#username', value_ref: 'env:USER' },
      { id: 's4', action: 'fill', selector: '#password', value: 'plain-secret' },
      { id: 's5', action: 'click', selector: '#submit' },
      { id: 's6', action: 'click_link', text: '提交' },
      { id: 's7', action: 'hover', selector: '#menu' },
      { id: 's8', action: 'select', selector: '#role', text: '管理员' },
      { id: 's9', action: 'choose', selector: '#role2' },
      { id: 's10', action: 'press', selector: '#search', text: 'Enter' },
      { id: 's11', action: 'press', selector: '#search' },
      { id: 's12', action: 'wait', wait_selector: '#ready' },
      { id: 's13', action: 'wait_for_response', text: '等待响应' },
      { id: 's14', action: 'expect_visible', selector: '#home' },
      { id: 's15', action: 'expect_text', selector: '#msg', contains: '成功' },
      { id: 's16', action: 'expect_value', selector: '#title', equals: '标题' },
      { id: 's17', action: 'expect_value', selector: '#title' },
      { id: 's18', action: 'expect_count', selector: '#rows', equals: 0 },
      { id: 's19', action: 'expect_count', selector: '#rows' },
      { id: 's20', action: 'expect_url', contains: '/app' },
      { id: 's21', action: 'http_get', path: '/api/health' },
      { id: 's22', action: 'http_request', method: 'PUT', path: '/api/items/1' },
      { id: 's23', action: 'http_request', path: '/api/items' },
      { id: 's24', action: 'screenshot' },
      { id: 's25', action: 'expect_response', status: 200 },
      { id: 's26', action: 'expect_response', equals: 'ok' },
      { id: 's27', action: 'expect_file', name: 'report.csv' },
      { id: 's28', action: 'expect_document' },
      { id: 's29', action: 'login' },
      { id: 's30', action: 'login', role: '管理员' },
      { id: 's31', action: 'interact', selector: '#drag' },
      { id: 's32', action: 'custom_action' },
    ];
    const output = buildReproSteps('tc-1', { steps }, 'http://127.0.0.1:4173/');
    expect(output).toHaveLength(32);
    expect(output[0]).toBe('1. 访问 http://127.0.0.1:4173/login');
    expect(output[1]).toBe('2. 访问 http://example.test/login');
    expect(output[2]).toBe('3. 在 #username 填入 env:USER');
    expect(output[3]).toBe('4. 在 #password 填入 ***');
    expect(output[4]).toBe('5. 点击 #submit');
    expect(output[5]).toBe('6. 点击 提交');
    expect(output[6]).toBe('7. 悬停 #menu');
    expect(output[7]).toBe('8. 在 #role 选择 管理员');
    expect(output[8]).toBe('9. 在 #role2 选择 ***');
    expect(output[9]).toBe('10. 在 #search 按键 Enter');
    expect(output[10]).toBe('11. 在 #search 按键 ***');
    expect(output[11]).toBe('12. 等待 #ready');
    expect(output[12]).toBe('13. 等待 等待响应');
    expect(output[13]).toBe('14. 确认 #home 可见');
    expect(output[14]).toBe('15. 确认 #msg 文本包含 成功');
    expect(output[15]).toBe('16. 确认 #title 值为 标题');
    expect(output[16]).toBe('17. 确认 #title 值为 ***');
    expect(output[17]).toBe('18. 确认 #rows 数量为 0');
    expect(output[18]).toBe('19. 确认 #rows 数量为 ');
    expect(output[19]).toBe('20. 确认地址包含 /app');
    expect(output[20]).toBe('21. 请求 GET http://127.0.0.1:4173/api/health');
    expect(output[21]).toBe('22. 请求 PUT http://127.0.0.1:4173/api/items/1');
    expect(output[22]).toBe('23. 请求 POST http://127.0.0.1:4173/api/items');
    expect(output[23]).toBe('24. 截图取证');
    expect(output[24]).toBe('25. 确认响应 200');
    expect(output[25]).toBe('26. 确认响应 ok');
    expect(output[26]).toBe('27. 校验 report.csv 内容');
    expect(output[27]).toBe('28. 校验 文件 内容');
    expect(output[28]).toBe('29. 以 给定角色 登录');
    expect(output[29]).toBe('30. 以 管理员 登录');
    expect(output[30]).toBe('31. 执行 interact（#drag）');
    expect(output[31]).toBe('32. 执行 custom_action');
  });

  it('支持从 raw.steps 回退、过滤非法步骤并在无步骤时给出占位', () => {
    expect(
      buildReproSteps('tc-1', {
        raw: {
          steps: ['bad', { id: 's1', action: 'goto', path: '/a' }],
        },
      }),
    ).toEqual(['1. 访问 /a']);
    expect(buildReproSteps('tc-2', {})).toEqual(['执行用例 tc-2']);
    expect(buildReproSteps('tc-3', { steps: [] })).toEqual(['执行用例 tc-3']);
  });

  it('对文本中的敏感内容做脱敏', () => {
    const output = buildReproSteps('tc-1', {
      steps: [
        {
          id: 's1',
          action: 'expect_text',
          selector: '#debug',
          contains: '{"password":"secret"}',
        },
      ],
    });
    expect(output[0]).not.toContain('secret');
    expect(output[0]).toContain('***');
  });

  it('无选择器与文案时输出空目标', () => {
    expect(buildReproSteps('tc-1', { steps: [{ action: 'goto' }] })).toEqual(['1. 访问']);
    expect(buildReproSteps('tc-1', { steps: [{ action: 'click' }] })).toEqual(['1. 点击']);
    expect(buildReproSteps('tc-1', { steps: [{ action: 'wait' }] })).toEqual(['1. 等待']);
    expect(buildReproSteps('tc-1', { steps: [{ action: 'expect_url' }] })).toEqual([
      '1. 确认地址包含 ',
    ]);
    expect(buildReproSteps('tc-1', { steps: [{ action: 'expect_response' }] })).toEqual([
      '1. 确认响应',
    ]);
    expect(buildReproSteps('tc-1', { steps: [{ action: 'http_get' }] })).toEqual([
      '1. 请求 GET',
    ]);
  });
});
