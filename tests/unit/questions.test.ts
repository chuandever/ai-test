import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { createDefaultProject } from '../../src/core/project.js';
import {
  answerQuestion,
  askQuestion,
  blockingQuestions,
  hasAnswered,
  listOpenQuestions,
  questionId,
  refreshProjectState,
  seedOnboardingQuestions,
} from '../../src/core/questions.js';
import type { LoadedProject } from '../../src/types.js';
import { cleanup, createTestProject, tempDir } from '../helpers.js';

const dirs: string[] = [];
function makeProject(): LoadedProject {
  const dir = tempDir();
  dirs.push(dir);
  return {
    dir,
    file: path.join(dir, 'project.yaml'),
    data: createDefaultProject('demo'),
  };
}

afterEach(() => {
  while (dirs.length > 0) {
    cleanup(dirs.pop() as string);
  }
});

describe('questions', () => {
  it('同一问题只登记一次，回答后不再提问', () => {
    const project = makeProject();
    expect(questionId('topic', '问 题')).toBe(questionId('topic', '  问   题 '));
    const first = askQuestion(project, { topic: 't', question: '需要什么？', blocking: true });
    expect(first.state).toBe('created');
    expect(listOpenQuestions(project)).toHaveLength(1);
    expect(blockingQuestions(project)).toHaveLength(1);

    const second = askQuestion(project, { topic: 't', question: '需要什么？' });
    expect(second.state).toBe('open');
    expect(listOpenQuestions(project)).toHaveLength(1);

    const answered = answerQuestion(project, first.question.id, '需要账号');
    expect(answered.answer).toBe('需要账号');
    expect(answered.answered_at).toBeTruthy();
    expect(hasAnswered(project, 't', '需要什么？')).toBe(true);

    const third = askQuestion(project, { topic: 't', question: '需要什么？' });
    expect(third.state).toBe('answered');
    expect(third.question.answer).toBe('需要账号');
    expect(() => askQuestion(project, { topic: 't', question: '   ' })).toThrow(/不能为空/);
  });

  it('支持按 ID 前缀与问题文字回答', () => {
    const project = makeProject();
    const first = askQuestion(project, { topic: 'a', question: '环境地址是什么？' });
    expect(answerQuestion(project, first.question.id.slice(0, 5), 'http://x').answer).toBe('http://x');

    askQuestion(project, { topic: 'b', question: '用哪个账号？' });
    expect(answerQuestion(project, '账号', 'demo').answer).toBe('demo');
    expect(() => answerQuestion(project, '不存在的引用', 'x')).toThrow(/未找到/);
    expect(() => answerQuestion(project, first.question.id, '  ')).toThrow(/不能为空/);
  });

  it('根据环境与阻塞问题刷新项目状态', () => {
    const project = makeProject();
    refreshProjectState(project);
    expect(project.data.status).toBe('needs_input');

    project.data.environments.push({
      id: 'e',
      base_url: 'http://demo.test',
      allowed_hosts: ['demo.test'],
      tls: 'default',
    });
    askQuestion(project, { topic: 't', question: '阻塞问题？', blocking: true });
    refreshProjectState(project);
    expect(project.data.status).toBe('needs_input');

    const question = project.data.questions.open[0];
    if (!question) {
      throw new Error('missing question');
    }
    answerQuestion(project, question.id, '答');
    refreshProjectState(project);
    expect(project.data.status).toBe('ready_readonly');

    project.data.status = 'stale';
    refreshProjectState(project);
    expect(project.data.status).toBe('ready_readonly');
  });

  it('首次接入生成待确认问题', () => {
    const project = makeProject();
    const created = seedOnboardingQuestions(project);
    expect(created).toHaveLength(2);
    expect(project.data.questions.open.some((item) => item.blocking)).toBe(true);
    expect(project.data.status).toBe('needs_input');

    const withEnv = createTestProject();
    const before = withEnv.data.questions.open.length;
    const extra = seedOnboardingQuestions(withEnv);
    expect(extra).toHaveLength(1);
    expect(withEnv.data.questions.open.length).toBe(before);
  });
});