import { afterEach, describe, expect, it } from 'vitest';

import {
  parseCaseDefinition,
  runCase,
} from '../../src/core/caseRunner.js';
import type { AuthPromptInput, AuthPromptOutcome } from '../../src/core/caseRunner.js';
import type { CaseDefinition } from '../../src/types.js';
import { FakeCaseDriver, cleanup, createTestProject } from '../helpers.js';
import type { FakeCaseOptions } from '../helpers.js';

const dirs: string[] = [];

function project() {
  const created = createTestProject();
  dirs.push(created.dir);
  return created;
}

function definition(raw: Record<string, unknown>): CaseDefinition {
  const validation = parseCaseDefinition(raw);
  if (!validation.definition) {
    throw new Error(validation.errors.join('; '));
  }
  return validation.definition;
}

class InteractionDriver extends FakeCaseDriver {
  readonly hovered: string[] = [];
  readonly pressed: Array<{ key: string; selector?: string }> = [];
  readonly authCalls: AuthPromptInput[] = [];
  readonly values: Record<string, string>;
  authOutcome: AuthPromptOutcome = { submitted: true, success: true, url: 'http://demo.test/app' };

  constructor(options: FakeCaseOptions & { values?: Record<string, string> } = {}) {
    super(options);
    this.values = options.values ?? {};
  }

  async hover(selector: string): Promise<void> {
    this.hovered.push(selector);
  }

  async value(selector: string): Promise<{
    value: string;
    tag: string;
    count: number;
    visible: boolean;
  }> {
    return {
      value: this.values[selector] ?? '',
      tag: 'input',
      count: 1,
      visible: true,
    };
  }

  async press(key: string, selector?: string): Promise<void> {
    this.pressed.push({ key, ...(selector ? { selector } : {}) });
  }

  async authPrompt(input: AuthPromptInput): Promise<AuthPromptOutcome> {
    this.authCalls.push(input);
    return this.authOutcome;
  }
}

afterEach(() => {
  while (dirs.length > 0) {
    cleanup(dirs.pop() as string);
  }
});

describe('OPT-03 只读交互补齐 / 动作校验', () => {
  it('hover、expect_value、press 必须声明必要参数', () => {
    expect(
      parseCaseDefinition({
        id: 'bad-hover',
        title: 'hover',
        steps: [{ action: 'hover' }],
      }).errors.join(' '),
    ).toContain('selector');

    expect(
      parseCaseDefinition({
        id: 'bad-press',
        title: 'press',
        steps: [{ action: 'press', key: 'F5' }],
      }).errors.join(' '),
    ).toContain('Enter');

    expect(
      parseCaseDefinition({
        id: 'bad-value',
        title: 'value',
        steps: [{ action: 'expect_value', selector: '#name' }],
      }).errors.join(' '),
    ).toContain('contains');
  });

  it('fill 的 value_ref 必须是引用，不能写明文', () => {
    const errors = parseCaseDefinition({
      id: 'plain',
      title: 'plain',
      steps: [{ action: 'fill', selector: '#pwd', value_ref: '真实口令' }],
    }).errors;
    expect(errors.join(' ')).toContain('凭据引用');
  });

  it('auth_prompt 只接受凭据引用', () => {
    const errors = parseCaseDefinition({
      id: 'auth-plain',
      title: 'auth',
      steps: [
        {
          action: 'auth_prompt',
          username_selector: '#u',
          password_selector: '#p',
          submit_selector: '#go',
          username_ref: 'admin',
          password_ref: 'env:DEMO_PASS',
        },
      ],
    }).errors;
    expect(errors.join(' ')).toContain('凭据引用');
  });
});

describe('OPT-03 悬停与输入回读', () => {
  it('悬停后可由后续 expect_text 承担证据，并保留浮层截图', async () => {
    const driver = new InteractionDriver({
      queries: { '#tip': { visible: true, text: '不可保存', count: 1 } },
    });
    const def = definition({
      id: 'hover-tip',
      title: '悬停提示',
      steps: [
        { id: 'hover', action: 'hover', selector: '#save', tooltip_selector: '#tip' },
        { id: 'tip', action: 'expect_text', selector: '#tip', contains: '不可保存' },
      ],
    });
    const result = await runCase({
      project: project(),
      definition: def,
      caseFile: 'hover.yaml',
      driver,
      runId: 'run',
    });
    expect(result.status).toBe('passed');
    expect(driver.hovered).toEqual(['#save']);
    expect(result.steps[0].readback).toMatchObject({
      hovered: '#save',
      tooltip_selector: '#tip',
    });
    expect(result.steps[0].evidence.some((item) => item.path.includes('hover-hover'))).toBe(true);
  });

  it('expect_value 支持相等、包含与正则', async () => {
    const driver = new InteractionDriver({ values: { '#name': '低压区域' } });
    const def = definition({
      id: 'value',
      title: '输入回读',
      steps: [
        { action: 'fill', selector: '#name', value: '低压区域' },
        { action: 'expect_value', selector: '#name', equals: '低压区域' },
        { action: 'expect_value', selector: '#name', contains: '区域' },
        { action: 'expect_value', selector: '#name', regex: '^低压' },
      ],
    });
    const result = await runCase({
      project: project(),
      definition: def,
      caseFile: 'value.yaml',
      driver,
      runId: 'run',
    });
    expect(result.status).toBe('passed');
    expect(result.steps[1].assertions[0]).toMatchObject({ passed: true, kind: 'valueEquals' });
    expect(result.steps[3].assertions[0]).toMatchObject({ passed: true, kind: 'regex' });
  });

  it('敏感输入只记录掩码，不把明文写入结果', async () => {
    const driver = new InteractionDriver({ values: { '#pwd': 'super-secret' } });
    const def = definition({
      id: 'secret-value',
      title: '敏感回读',
      steps: [
        { action: 'fill', selector: '#pwd', value: 'super-secret' },
        { action: 'expect_value', selector: '#pwd', equals: 'super-secret', sensitive: true },
      ],
    });
    const result = await runCase({
      project: project(),
      definition: def,
      caseFile: 'secret.yaml',
      driver,
      runId: 'run',
    });
    expect(result.status).toBe('passed');
    expect(result.steps[1].assertions[0].actual).toContain('***');
    expect(JSON.stringify(result)).not.toContain('super-secret');
  });

  it('value_ref 从环境变量解析，证据只保留引用与长度', async () => {
    const driver = new InteractionDriver({ values: { '#pwd': 'env-secret' } });
    const def = definition({
      id: 'value-ref',
      title: '引用的输入值',
      steps: [
        { action: 'fill', selector: '#pwd', value_ref: 'env:AITEST_TEST_PASSWORD' },
        { action: 'expect_value', selector: '#pwd', equals: 'env-secret', sensitive: true },
      ],
    });
    const result = await runCase({
      project: project(),
      definition: def,
      caseFile: 'ref.yaml',
      driver,
      runId: 'run',
      env: { AITEST_TEST_PASSWORD: 'env-secret' },
    });
    expect(result.status).toBe('passed');
    expect(result.steps[0].readback).toMatchObject({
      value_ref: 'env:AITEST_TEST_PASSWORD',
      value_length: 10,
      masked: true,
    });
    expect(JSON.stringify(result)).not.toContain('env-secret');
  });

  it('凭据引用缺失时判 blocked:environment，而不是 fail', async () => {
    const def = definition({
      id: 'missing-ref',
      title: '缺凭据',
      steps: [{ action: 'fill', selector: '#pwd', value_ref: 'env:NOT_SET_PASSWORD' }],
    });
    const result = await runCase({
      project: project(),
      definition: def,
      caseFile: 'missing.yaml',
      driver: new InteractionDriver(),
      runId: 'run',
      env: {},
    });
    expect(result.status).toBe('blocked');
    expect(result.blockers[0]).toMatchObject({
      code: 'blocked:environment',
      category: 'environment',
      reason_code: 'credentials_missing',
    });
  });

  it('press 支持 Enter/Escape/Tab 并可聚焦指定元素', async () => {
    const driver = new InteractionDriver({ queries: { '#search': { visible: true, text: '', count: 1 } } });
    const def = definition({
      id: 'press',
      title: '按键',
      steps: [
        { action: 'press', key: 'Enter', selector: '#search' },
        { action: 'expect_url', contains: '/search' },
      ],
    });
    driver.url = 'http://demo.test/search';
    const result = await runCase({
      project: project(),
      definition: def,
      caseFile: 'press.yaml',
      driver,
      runId: 'run',
    });
    expect(result.status).toBe('passed');
    expect(driver.pressed).toEqual([{ key: 'Enter', selector: '#search' }]);
  });
});

describe('OPT-03 页面内二次认证', () => {
  const authCase = (expectOutcome: string): CaseDefinition =>
    definition({
      id: 'auth-prompt',
      title: '二次认证',
      steps: [
        {
          action: 'auth_prompt',
          username_selector: '#u',
          password_selector: '#p',
          submit_selector: '#go',
          username_ref: 'env:AITEST_USER',
          password_ref: 'env:AITEST_PASS',
          success_selector: '#welcome',
          failure_selector: '#denied',
          expect_outcome: expectOutcome,
        },
      ],
    });

  it('正确凭据通过，结果不包含口令', async () => {
    const driver = new InteractionDriver();
    const result = await runCase({
      project: project(),
      definition: authCase('success'),
      caseFile: 'auth.yaml',
      driver,
      runId: 'run',
      env: { AITEST_USER: 'tester', AITEST_PASS: 'pass-secret' },
    });
    expect(result.status).toBe('passed');
    expect(driver.authCalls[0]).toMatchObject({ username: 'tester', password: 'pass-secret' });
    expect(result.steps[0].readback).toMatchObject({ username_ref: 'env:AITEST_USER' });
    expect(JSON.stringify(result)).not.toContain('pass-secret');
  });

  it('负向用例可显式期望被拒绝', async () => {
    const driver = new InteractionDriver();
    driver.authOutcome = {
      submitted: true,
      success: false,
      failure: true,
      message: '账号或口令错误',
      url: 'http://demo.test/app',
    };
    const result = await runCase({
      project: project(),
      definition: authCase('failure'),
      caseFile: 'auth-fail.yaml',
      driver,
      runId: 'run',
      env: { AITEST_USER: 'tester', AITEST_PASS: 'wrong' },
    });
    expect(result.status).toBe('passed');
    expect(result.steps[0].assertions[0]).toMatchObject({ kind: 'authOutcome', passed: true });
  });

  it('声明期望通过但实际被拒绝时判失败', async () => {
    const driver = new InteractionDriver();
    driver.authOutcome = {
      submitted: true,
      success: false,
      failure: true,
      message: '账号或口令错误',
      url: 'http://demo.test/app',
    };
    const result = await runCase({
      project: project(),
      definition: authCase('success'),
      caseFile: 'auth-wrong.yaml',
      driver,
      runId: 'run',
      env: { AITEST_USER: 'tester', AITEST_PASS: 'wrong' },
    });
    expect(result.status).toBe('failed');
  });

  it('凭据变量缺失时判 blocked:environment', async () => {
    const result = await runCase({
      project: project(),
      definition: authCase('success'),
      caseFile: 'auth-missing.yaml',
      driver: new InteractionDriver(),
      runId: 'run',
      env: {},
    });
    expect(result.status).toBe('blocked');
    expect(result.blockers[0]).toMatchObject({
      category: 'environment',
      reason_code: 'credentials_missing',
    });
  });
});

describe('OPT-11 失败后继续取证', () => {
  it('continue_readonly 下后续只读步骤仍执行并留证', async () => {
    const driver = new InteractionDriver({
      queries: { '#row': { visible: true, text: '实际值', count: 1 } },
    });
    const def = definition({
      id: 'continue',
      title: '失败继续',
      on_failure: 'continue_readonly',
      steps: [
        { id: 'first', action: 'expect_text', selector: '#row', contains: '期望值' },
        { id: 'second', action: 'expect_visible', selector: '#row' },
      ],
    });
    const result = await runCase({
      project: project(),
      definition: def,
      caseFile: 'continue.yaml',
      driver,
      runId: 'run',
    });
    expect(result.status).toBe('failed');
    expect(result.steps.map((step) => step.status)).toEqual(['failed', 'passed']);
    expect(result.continued_after_failure).toBe(true);
    expect(result.failure_policy).toBe('continue_readonly');
  });

  it('默认仍在首个失败处停止', async () => {
    const driver = new InteractionDriver({
      queries: { '#row': { visible: true, text: '实际值', count: 1 } },
    });
    const def = definition({
      id: 'stop',
      title: '默认停止',
      steps: [
        { id: 'first', action: 'expect_text', selector: '#row', contains: '期望值' },
        { id: 'second', action: 'expect_visible', selector: '#row' },
      ],
    });
    const result = await runCase({
      project: project(),
      definition: def,
      caseFile: 'stop.yaml',
      driver,
      runId: 'run',
    });
    expect(result.steps).toHaveLength(1);
    expect(result.failure_policy).toBe('stop');
  });

  it('认证失效类失败不继续执行', async () => {
    const driver = new InteractionDriver();
    const def = definition({
      id: 'login-stop',
      title: '登录失败',
      on_failure: 'continue_readonly',
      steps: [
        { id: 'login', action: 'login' },
        { id: 'after', action: 'expect_visible', selector: '#row' },
      ],
    });
    driver.login = async () => Promise.reject(new Error('auth expired'));
    const result = await runCase({
      project: project(),
      definition: def,
      caseFile: 'login.yaml',
      driver,
      runId: 'run',
    });
    expect(result.steps).toHaveLength(1);
    expect(result.continued_after_failure).toBeUndefined();
  });
});