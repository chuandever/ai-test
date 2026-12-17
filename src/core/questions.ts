import { notFoundError, usageError } from './errors.js';
import { nowIso, shortHash } from './fsx.js';
import type { LoadedProject, Question } from '../types.js';

export interface AskInput {
  topic: string;
  question: string;
  why?: string;
  options?: string[];
  default?: string;
  impact?: string;
  blocking?: boolean;
  askAt?: Question['ask_at'];
  assumption?: string;
}

export interface AskOutcome {
  state: 'created' | 'open' | 'answered';
  question: Question;
}

function normalizeKey(topic: string, question: string): string {
  return `${topic.trim().toLowerCase()}|${question.trim().toLowerCase().replace(/\s+/g, ' ')}`;
}

export function questionId(topic: string, question: string): string {
  return `q-${shortHash(normalizeKey(topic, question))}`;
}

export function askQuestion(project: LoadedProject, input: AskInput): AskOutcome {
  if (!input.question.trim()) {
    throw usageError('问题内容不能为空');
  }
  const id = questionId(input.topic || 'general', input.question);
  const answered = project.data.questions.answered.find((item) => item.id === id);
  if (answered) {
    return { state: 'answered', question: answered };
  }
  const open = project.data.questions.open.find((item) => item.id === id);
  if (open) {
    return { state: 'open', question: open };
  }
  const question: Question = {
    id,
    topic: input.topic || 'general',
    question: input.question.trim(),
    why: input.why,
    options: input.options ?? [],
    default: input.default,
    impact: input.impact,
    blocking: input.blocking ?? false,
    ask_at: input.askAt ?? 'task',
    assumption: input.assumption,
    created_at: nowIso(),
  };
  project.data.questions.open.push(question);
  refreshProjectState(project);
  return { state: 'created', question };
}

export function answerQuestion(
  project: LoadedProject,
  reference: string,
  answer: string,
  confirmedBy = 'user',
): Question {
  if (!answer.trim()) {
    throw usageError('回答内容不能为空', '执行 aitest answer <问题ID> --text "你的回答"');
  }
  const open = project.data.questions.open;
  let index = open.findIndex((item) => item.id === reference);
  if (index < 0) {
    const prefixMatches = open.filter((item) => item.id.startsWith(reference));
    if (prefixMatches.length === 1) {
      index = open.findIndex((item) => item.id === prefixMatches[0]?.id);
    }
  }
  if (index < 0) {
    const textMatches = open.filter((item) =>
      item.question.toLowerCase().includes(reference.trim().toLowerCase()),
    );
    if (textMatches.length === 1) {
      index = open.findIndex((item) => item.id === textMatches[0]?.id);
    }
  }
  if (index < 0) {
    throw notFoundError(
      `未找到待回答问题：${reference}`,
      '执行 aitest ask 查看待回答问题列表',
    );
  }
  const [question] = open.splice(index, 1);
  if (!question) {
    throw notFoundError(`未找到待回答问题：${reference}`);
  }
  question.answer = answer.trim();
  question.answered_at = nowIso();
  question.confirmed_by = confirmedBy;
  project.data.questions.answered.push(question);
  refreshProjectState(project);
  return question;
}

export function listOpenQuestions(project: LoadedProject): Question[] {
  return project.data.questions.open;
}

export function blockingQuestions(project: LoadedProject): Question[] {
  return project.data.questions.open.filter((item) => item.blocking);
}

export function hasAnswered(project: LoadedProject, topic: string, question: string): boolean {
  const id = questionId(topic, question);
  return project.data.questions.answered.some((item) => item.id === id);
}

export function refreshProjectState(project: LoadedProject): void {
  const hasEnvironment = project.data.environments.some((item) => Boolean(item.base_url));
  const hasBlocking = project.data.questions.open.some((item) => item.blocking);
  if (!hasEnvironment) {
    project.data.status = 'needs_input';
    return;
  }
  if (hasBlocking) {
    project.data.status = 'needs_input';
    return;
  }
  if (project.data.status === 'new' || project.data.status === 'needs_input' || project.data.status === 'stale') {
    project.data.status = 'ready_readonly';
  }
}

export function seedOnboardingQuestions(project: LoadedProject): Question[] {
  const created: Question[] = [];
  const hasEnvironment = project.data.environments.some((item) => Boolean(item.base_url));
  if (!hasEnvironment) {
    const outcome = askQuestion(project, {
      topic: 'environment',
      question: '被测系统的访问地址是什么？',
      why: '没有地址就无法连接环境、探索页面或执行用例。',
      impact: '提供地址后才能进行只读探索与用例执行。',
      blocking: true,
      askAt: 'onboarding',
      default: 'http://127.0.0.1:4173（本地示例站点）',
    });
    created.push(outcome.question);
  }
  if (!project.data.auth.enabled) {
    const outcome = askQuestion(project, {
      topic: 'auth',
      question: '登录需要哪些信息？请提供登录方式与账号凭据的引用（不要提供明文密码）。',
      why: '多数系统需要登录后才能看到业务页面。',
      impact: '没有登录信息只能探索无需登录的页面。',
      blocking: false,
      askAt: 'onboarding',
      default: '暂不登录，仅探索匿名可访问页面',
    });
    created.push(outcome.question);
  }
  refreshProjectState(project);
  return created;
}