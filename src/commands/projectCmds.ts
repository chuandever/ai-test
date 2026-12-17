import fs from 'node:fs';
import path from 'node:path';
import type { Command } from 'commander';

import { collectExportFiles } from '../core/exportFiles.js';
import { exists } from '../core/fsx.js';
import { buildProjectStatus } from '../core/status.js';
import { initProject } from '../core/scaffold.js';
import { loadProject, projectQuestionSummary } from '../core/project.js';
import { listProjectTemplates } from '../core/projectTemplate.js';
import { validateProjectPackage } from '../core/projectValidate.js';
import { RegistryStore } from '../core/registry.js';
import { createZip } from '../core/zip.js';
import { emit, jsonMode, projectOf, type CliContext } from './context.js';

function splitPatterns(value: string | undefined): string[] {
  if (!value) {
    return [];
  }
  return value
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

export function registerProjectCommands(program: Command, context: CliContext): void {
  program
    .command('init')
    .description('创建一个新的测试项目目录并登记到全局项目表')
    .argument('<name>', '项目名，例如 demo')
    .option('--dir <dir>', '项目目录（默认在当前目录下创建 <name>）')
    .option('--base-url <url>', '被测系统地址，例如 http://127.0.0.1:4173')
    .option('--description <text>', '项目说明')
    .option('--read-post <patterns>', '声明只读 POST 接口，多个用逗号分隔')
    .option('--template <name-or-path>', '项目包模板：内置模板名或模板目录')
    .option('--force', '目标目录非空时仍补齐缺失文件', false)
    .action((name: string, options: Record<string, unknown>) => {
      const json = jsonMode(program);
      const result = initProject({
        name,
        cwd: context.cwd,
        home: context.home,
        dir: typeof options.dir === 'string' ? options.dir : undefined,
        baseUrl: typeof options.baseUrl === 'string' ? options.baseUrl : undefined,
        description: typeof options.description === 'string' ? options.description : undefined,
        readPostPatterns: splitPatterns(
          typeof options.readPost === 'string' ? options.readPost : undefined,
        ),
        template: typeof options.template === 'string' ? options.template : undefined,
        force: options.force === true,
      });
      const status = buildProjectStatus(result.project);
      const questions = projectQuestionSummary(result.project);
      emit(
        context,
        json,
        [
          result.reusedProject
            ? `项目已存在，保留原档案：${result.project.data.identity.name}`
            : `已创建项目：${result.project.data.identity.name}`,
          `目录：${result.project.dir}`,
          result.project.data.environments[0]
            ? `环境：${result.project.data.environments[0].base_url}`
            : '环境：未配置（执行 aitest ask 查看待确认问题）',
          `状态：${result.project.data.status}`,
          ...(result.template
            ? [`模板：${result.template.name}${result.template.builtin ? '（内置）' : `（${result.template.dir}）`}`]
            : []),
          ...(result.reusedProject
            ? [
                '档案处理：未写回 project.yaml，仅补齐缺失文件；身份、登录、写授权、问答状态保持不变',
                ...(result.matchedFields.length > 0
                  ? [`显式参数与既有值一致，按无操作处理：${result.matchedFields.join(', ')}`]
                  : []),
              ]
            : []),
          '',
          '下一步：',
          '  1. aitest project status       查看项目状态',
          '  2. aitest source add --path .  接入源码（可选）',
          '  3. aitest req add <file>       导入需求原文',
          '  4. aitest explore              只读探索系统',
        ],
        {
          status: 'ok',
          project: {
            name: result.project.data.identity.name,
            path: result.project.dir,
            state: status.state,
            base_url: status.base_url,
            open_questions: questions.open.length,
          },
          template: result.template ?? null,
          created_files: result.createdFiles,
          reused_project: result.reusedProject,
          matched_fields: result.matchedFields,
        },
      );
    });

  const project = program.command('project').description('项目管理：列出、切换、查看状态、导出');

  project
    .command('list')
    .description('列出已登记的项目')
    .action(() => {
      const json = jsonMode(program);
      const store = new RegistryStore(context.home);
      const registry = store.load();
      const entries = registry.projects.map((entry) => ({
        ...entry,
        current: entry.name === registry.current,
        exists: exists(path.join(entry.path, 'project.yaml')),
      }));
      emit(
        context,
        json,
        entries.length === 0
          ? ['还没有登记任何项目。执行 aitest init <name> 创建。']
          : [
              ...entries.map(
                (entry) =>
                  `${entry.current ? '*' : ' '} ${entry.name}  ${entry.path}${entry.exists ? '' : '（目录缺失）'}`,
              ),
            ],
        { current: registry.current ?? null, projects: entries },
      );
    });

  project
    .command('use')
    .description('切换当前默认项目')
    .argument('<name>', '已登记的项目名')
    .action((name: string) => {
      const json = jsonMode(program);
      const store = new RegistryStore(context.home);
      const entry = store.setCurrent(name);
      loadProject(entry.path);
      emit(
        context,
        json,
        [`当前项目：${entry.name}`, `目录：${entry.path}`],
        { status: 'ok', current: entry },
      );
    });

  project
    .command('status')
    .description('查看项目档案、知识库、源码与最近运行状态')
    .action(() => {
      const json = jsonMode(program);
      const loaded = projectOf(context, program);
      const status = buildProjectStatus(loaded);
      const lines: string[] = [
        `项目：${status.name}（${status.path}）`,
        `状态：${status.state}`,
        `环境：${status.base_url ?? '未配置'}`,
        `登录：${status.auth.enabled ? '已启用' : '未启用'}${
          status.auth.enabled
            ? `（登录态${status.auth.state_exists ? '已保存' : '未保存'}，凭据引用${
                status.auth.has_credentials ? '已配置' : '缺失'
              }）`
            : ''
        }`,
        `源码：${status.sources.length} 个${
          status.sources.length > 0
            ? `（${status.sources.map((source) => `${source.name}:${source.stack.join('+') || '未知'}`).join(', ')}）`
            : ''
        }`,
        `知识：${status.knowledge.total} 条${
          status.knowledge.total > 0
            ? `（${Object.entries(status.knowledge.by_type)
                .map(([type, count]) => `${type}=${count}`)
                .join(', ')}）`
            : ''
        }`,
        `写策略：${status.write_policy.status}`,
        `待确认问题：${status.questions.open.length} 个（已回答 ${status.questions.answered}）`,
        status.last_run
          ? `最近运行：${status.last_run.run_id}（${status.last_run.kind}/${status.last_run.status}）`
          : '最近运行：无',
      ];
      for (const question of status.questions.open) {
        lines.push(`  - [${question.blocking ? '阻塞' : '待确认'}] ${question.question}（${question.id}）`);
      }
      emit(context, json, lines, status);
    });

  project
    .command('validate')
    .description('校验项目包：档案、目录、需求、知识、能力、用例与确认记录')
    .option('--dir <dir>', '项目目录；省略时使用当前项目')
    .action((options: Record<string, unknown>) => {
      const json = jsonMode(program);
      const loaded =
        typeof options.dir === 'string' && options.dir.trim()
          ? loadProject(path.resolve(context.cwd, options.dir))
          : projectOf(context, program);
      const validation = validateProjectPackage(loaded);
      const lines: string[] = [
        `项目：${validation.project.name}（${validation.project.dir}）`,
        `结论：${validation.ok ? '通过' : '未通过'}（错误 ${validation.errors.length}，警告 ${validation.warnings.length}）`,
        `需求 ${validation.project.requirements} 条；能力 ${validation.project.capabilities} 个；用例 ${validation.project.cases} 条`,
        '',
      ];
      for (const check of validation.checks) {
        lines.push(`${check.ok ? '[通过]' : '[注意]'} ${check.id}：${check.message}`);
      }
      for (const issue of validation.errors) {
        lines.push(`错误 ${issue.code}：${issue.message}${issue.file ? `（${issue.file}）` : ''}`);
      }
      for (const issue of validation.warnings) {
        lines.push(`警告 ${issue.code}：${issue.message}${issue.file ? `（${issue.file}）` : ''}`);
      }
      emit(context, json, lines, {
        status: validation.ok ? 'ok' : 'error',
        validation,
      });
      if (!validation.ok) {
        context.exitCode = 1;
      }
    });

  const template = project.command('template').description('项目包模板：列出内置模板');

  template
    .command('list')
    .description('列出内置项目包模板')
    .action(() => {
      const json = jsonMode(program);
      const templates = listProjectTemplates();
      emit(
        context,
        json,
        templates.length === 0
          ? ['没有可用的内置模板；可用 --template <模板目录> 指定自定义模板。']
          : templates.map((item) => `${item.name}  ${item.description}`),
        { templates },
      );
    });

  project
    .command('export')
    .description('把项目目录导出为 zip（不含登录态、审计与截图）')
    .option('--out <file>', '输出 zip 路径')
    .action((options: Record<string, unknown>) => {
      const json = jsonMode(program);
      const loaded = projectOf(context, program);
      const name = loaded.data.identity.name;
      const files = collectExportFiles(loaded.dir, {
        excludedPrefixes: ['knowledge/state', 'knowledge/audit', 'knowledge/evidence'],
        exclude: (relative) =>
          relative.includes('/screenshots/') || relative.endsWith('audit.jsonl'),
      }).map((file) => file.relative);
      const entries = files.map((relative) => ({
        name: `${name}/${relative}`,
        data: fs.readFileSync(path.join(loaded.dir, relative)),
      }));
      const out = path.resolve(
        context.cwd,
        typeof options.out === 'string'
          ? options.out
          : `${name}-export-${new Date().toISOString().slice(0, 10)}.zip`,
      );
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.writeFileSync(out, createZip(entries));
      const size = fs.statSync(out).size;
      emit(
        context,
        json,
        [`已导出项目：${out}`, `文件数：${files.length}，大小：${size} 字节`],
        { status: 'ok', path: out, files: files.length, size },
      );
    });
}

