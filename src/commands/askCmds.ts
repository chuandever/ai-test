import type { Command } from 'commander';

import { usageError } from '../core/errors.js';
import { answerQuestion, askQuestion, listOpenQuestions } from '../core/questions.js';
import { saveProject } from '../core/project.js';
import { emit, jsonMode, projectOf, type CliContext } from './context.js';

function asOptionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value : undefined;
}

export function registerAskCommands(program: Command, context: CliContext): void {
  program
    .command('ask')
    .description('查看待确认问题；或登记一个新问题（同一问题只问一次，答过不再问）')
    .option('--topic <topic>', '问题主题，例如 environment/auth/scope/business')
    .option('--question <question>', '要问用户的问题')
    .option('--why <why>', '为什么需要这个信息')
    .option('--impact <impact>', '不提供会影响什么')
    .option('--default <value>', '默认值')
    .option('--blocking', '该问题是否阻塞当前任务', false)
    .action((options: Record<string, unknown>) => {
      const json = jsonMode(program);
      const project = projectOf(context, program);
      const question = asOptionalString(options.question);
      if (!question) {
        const open = listOpenQuestions(project);
        emit(
          context,
          json,
          open.length === 0
            ? ['没有待确认问题。']
            : [
                '待确认问题：',
                ...open.map(
                  (item) =>
                    `- ${item.id} [${item.topic}]${item.blocking ? '[阻塞]' : ''} ${item.question}${
                      item.default ? `（默认：${item.default}）` : ''
                    }`,
                ),
              ],
          { questions: open },
        );
        return;
      }
      const outcome = askQuestion(project, {
        topic: asOptionalString(options.topic) ?? 'general',
        question,
        why: asOptionalString(options.why),
        impact: asOptionalString(options.impact),
        default: asOptionalString(options.default),
        blocking: options.blocking === true,
      });
      if (outcome.state === 'created') {
        saveProject(project);
      }
      const stateText =
        outcome.state === 'answered'
          ? `该问题已答过，不再重复提问。回答：${outcome.question.answer ?? ''}`
          : outcome.state === 'open'
            ? '该问题已在待确认列表中。'
            : '已登记待确认问题。';
      emit(
        context,
        json,
        [`${stateText}`, `ID：${outcome.question.id}`, `问题：${outcome.question.question}`],
        { state: outcome.state, question: outcome.question },
      );
    });

  program
    .command('answer')
    .description('回答一个待确认问题，答案写入项目档案')
    .argument('<id>', '问题 ID，可传前缀或问题中的一段文字')
    .option('--text <answer>', '回答内容')
    .option('--by <name>', '确认人', 'user')
    .action((id: string, options: Record<string, unknown>) => {
      const json = jsonMode(program);
      const project = projectOf(context, program);
      const text = asOptionalString(options.text);
      if (!text) {
        throw usageError(
          '缺少回答内容',
          '示例：aitest answer q-1a2b3c4d --text "测试环境地址是 http://127.0.0.1:4173"',
        );
      }
      const question = answerQuestion(
        project,
        id,
        text,
        asOptionalString(options.by) ?? 'user',
      );
      saveProject(project);
      emit(
        context,
        json,
        [
          `已回答：${question.question}`,
          `答案：${question.answer}`,
          `确认人：${question.confirmed_by}`,
          `确认时间：${question.answered_at}`,
        ],
        { status: 'ok', question },
      );
    });
}