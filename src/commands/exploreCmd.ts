import path from 'node:path';
import type { Command } from 'commander';

import { exploreProject } from '../core/explore.js';
import { emit, exitCodeForRunStatus, jsonMode, projectOf, type CliContext } from './context.js';
import { optionalEnum, optionalPositiveInt, optionalPositiveNumber } from './options.js';

const BROWSER_CHANNELS = ['auto', 'msedge', 'chrome', 'chromium'] as const;

function collect(value: string, previous: string[]): string[] {
  return [...previous, value];
}

export function registerExploreCommands(program: Command, context: CliContext): void {
  program
    .command('explore')
    .description('只读探索：读取菜单、浅逛一级菜单、按需深挖指定模块，生成知识条目与待确认清单')
    .option('--module <module>', '需要深挖的模块名称，可重复', collect, [])
    .option('--max-pages <n>', '本次最多探索的页面数')
    .option('--depth <n>', '菜单下钻深度，默认 1；指定 --module 时至少为 2')
    .option('--budget-seconds <n>', '单次探索的时间预算（秒）')
    .option('--no-screenshot', '不保存页面截图')
    .option('--headed', '显示浏览器窗口', false)
    .option('--timeout <seconds>', '页面操作超时（秒），默认 30')
    .option('--browser <channel>', '浏览器类型：auto/msedge/chrome/chromium')
    .option('--relogin', '忽略已保存登录态，强制重新登录', false)
    .action(async (options: Record<string, unknown>) => {
      const json = jsonMode(program);
      const project = projectOf(context, program);
      const browser = optionalEnum(options.browser, BROWSER_CHANNELS, '--browser');
      if (browser) {
        project.data.browser.channel = browser;
      }
      const timeoutSeconds = optionalPositiveNumber(options.timeout, '--timeout') ?? 30;
      const budgetSeconds = optionalPositiveNumber(options.budgetSeconds, '--budget-seconds');
      const depth = optionalPositiveInt(options.depth, '--depth');
      const maxPages = optionalPositiveInt(options.maxPages, '--max-pages');
      const modules = Array.isArray(options.module)
        ? (options.module as string[])
        : [];
      const outcome = await exploreProject(project, {
        modules,
        relogin: options.relogin === true,
        maxPages,
        depth,
        budgetMs: budgetSeconds !== undefined ? budgetSeconds * 1000 : undefined,
        screenshots: options.screenshot === false ? false : undefined,
        headed: options.headed === true,
        timeoutMs: timeoutSeconds * 1000,
        env: context.env,
      });
      const { result } = outcome;
      const reportFile = path.join(outcome.runDir, 'report.md');
      const lines: string[] = [
        `探索完成：${result.status}`,
        `页面：${result.summary.pages ?? 0}，新增知识：${result.summary.knowledge_created ?? 0}，更新知识：${result.summary.knowledge_updated ?? 0}，缺口：${result.summary.gaps ?? 0}`,
        `读取请求：${result.summary.requests_read ?? 0}，拦截写请求：${result.summary.requests_blocked ?? 0}，拦截页面动作：${result.summary.ui_blocked ?? 0}`,
        '',
      ];
      for (const page of result.explore?.pages ?? []) {
        lines.push(`- ${page.title}  ${page.url}  [${page.knowledge_id}]`);
      }
      if ((result.explore?.gaps.length ?? 0) > 0) {
        lines.push('', '待确认缺口：');
        for (const gap of result.explore?.gaps ?? []) {
          lines.push(`- ${gap.blocking ? '[阻塞] ' : ''}${gap.title}  [${gap.id}]`);
        }
      }
      if (result.blockers.length > 0) {
        lines.push('', '阻塞项：');
        for (const blocker of result.blockers) {
          lines.push(`- ${blocker.code}：${blocker.message}${blocker.hint ? `（${blocker.hint}）` : ''}`);
        }
      }
      lines.push('', `报告：${reportFile}`);
      emit(context, json, lines, {
        status: result.status,
        report: reportFile,
        run: result,
      });
      context.exitCode = exitCodeForRunStatus(result.status);
    });
}