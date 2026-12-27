import fs from 'node:fs';
import path from 'node:path';
import type { Command } from 'commander';
import YAML from 'yaml';

import { AuditLog, createRunDirectory } from '../core/audit.js';
import { openSession } from '../core/browser.js';
import { PlaywrightCaseDriver } from '../core/caseDriver.js';
import { buildCaseDraftContext } from '../core/caseDraft.js';
import { effectiveCaseCapture, loadCaseFile, runCase } from '../core/caseRunner.js';
import {
  buildTraceability,
  caseRequirementIds,
  checkCase,
  confirmCase,
  DEFERRED_RUN_GATE_CODES,
  listCases,
  migrateCaseDefinition,
  resolveCase,
  verifyRunGate,
} from '../core/caseWorkflow.js';
import { configError } from '../core/errors.js';
import { ensureDir, exists, isoMonth, nowIso, relativePosix, sha256File, timestampId } from '../core/fsx.js';
import { requireEnvironment } from '../core/project.js';
import { requireRequirement } from '../core/requirements.js';
import { writeRunArtifacts } from '../core/report.js';
import type { LoadedProject } from '../types.js';
import {
  captureStorageStateBaseline,
  restoreStorageStateBaseline,
} from '../orchestrator/storageIsolation.js';
import { emit, exitCodeForRunStatus, jsonMode, projectOf, type CliContext } from './context.js';
import { optionalEnum, optionalPositiveNumber } from './options.js';

const BROWSER_CHANNELS = ['auto', 'msedge', 'chrome', 'chromium'] as const;

function optionalProject(context: CliContext, program: Command): LoadedProject | undefined {
  try {
    return projectOf(context, program);
  } catch {
    return undefined;
  }
}

export function registerCaseCommands(program: Command, context: CliContext): void {
  const caseCommand = program.command('case').description('用例：草稿上下文、校验、人工确认与执行');

  caseCommand
    .command('draft')
    .description('输出需求驱动的结构化生成上下文，供宿主 AI 编写用例草稿')
    .requiredOption('--req <id>', '需求条目 ID')
    .option('--out <file>', '把上下文包写入文件（JSON）')
    .option('--limit <n>', '相关知识条目上限，默认 20')
    .action((options: Record<string, unknown>) => {
      const json = jsonMode(program);
      const project = projectOf(context, program);
      const requirement = requireRequirement(project, String(options.req));
      const limit = optionalPositiveNumber(options.limit, '--limit') ?? undefined;
      const draft = buildCaseDraftContext(project, requirement, { limit });
      const out = typeof options.out === 'string' && options.out.trim() ? options.out : undefined;
      if (out) {
        const target = path.resolve(context.cwd, out);
        ensureDir(path.dirname(target));
        fs.writeFileSync(target, `${JSON.stringify(draft, null, 2)}\n`, 'utf8');
      }
      if (json && !out) {
        context.out(JSON.stringify(draft, null, 2));
        return;
      }
      emit(
        context,
        false,
        [
          `生成上下文：${draft.requirement.id} — ${draft.requirement.title}（v${draft.requirement.version}）`,
          `环境：${draft.project.base_url ?? '未配置'}`,
          `相关知识：${draft.knowledge.entries.length} / ${draft.knowledge.total} 条`,
          ...draft.knowledge.entries.map(
            (entry) => `  - ${entry.id}  ${entry.type}/${entry.status}  ${entry.title}`,
          ),
          `可用能力：${draft.capabilities.items.length} 个，配方文件：${draft.recipes.files.length} 个`,
          ...draft.capabilities.items.map(
            (item) => `  - ${item.id}  ${item.effect}  ${item.operation}`,
          ),
          '',
          '约束：',
          ...draft.constraints.map((item) => `  - ${item}`),
          '',
          out
            ? `上下文包已写入：${out}`
            : '完整上下文包请加 --json 输出，或用 --out <file> 写入文件。',
        ],
        { status: 'ok', context: draft, out: out ?? null },
      );
    });

  caseCommand
    .command('validate')
    .description('校验用例 YAML 的结构、需求/知识引用、预期覆盖、断言与回读')
    .argument('<file>', '用例文件路径或用例 id')
    .option('--lenient', '迁移模式：证据缺口降为警告，不阻止历史用例', false)
    .action((file: string, options: Record<string, unknown>) => {
      const json = jsonMode(program);
      const strict = options.lenient !== true;
      const project = optionalProject(context, program);
      if (!project) {
        const definition = loadCaseFile(path.resolve(context.cwd, file));
        const requirements = caseRequirementIds(definition);
        if (requirements.length > 0) {
          throw configError(
            `无可用项目，无法校验需求引用：${definition.id}`,
            `用例关联了需求 ${requirements.join(', ')}；请在项目目录内运行，或先用 aitest init 创建项目后重试`,
          );
        }
        const warning = {
          level: 'warning' as const,
          code: 'PROJECT_MISSING',
          message:
            '未找到可用项目：仅结构校验，未校验知识引用与断言目标；请先执行 aitest init 或在项目目录内运行',
        };
        emit(
          context,
          json,
          [
            `结构校验通过（仅结构校验，未校验知识引用/断言目标）：${definition.id} — ${definition.title}`,
            `步骤数：${definition.steps.length}（只读：${definition.read_only ? '是' : '否'}）`,
            `警告：${warning.message}`,
          ],
          { status: 'ok', case: definition, errors: [], warnings: [warning] },
        );
        return;
      }
      const resolved = resolveCase(project, file);
      const check = checkCase(project, resolved.definition, {
        requireAssertion: true,
        strict,
      });
      if (check.errors.length > 0) {
        throw configError(
          `用例校验失败：${resolved.relative}`,
          check.errors.map((item) => item.message).join('；'),
        );
      }
      const definition = resolved.definition;
      emit(
        context,
        json,
        [
          `用例校验通过：${definition.id} — ${definition.title}${strict ? '' : '（迁移模式：证据门禁已放宽）'}`,
          `步骤数：${definition.steps.length}（只读：${definition.read_only ? '是' : '否'}）`,
          `预期项：${(definition.expected_items ?? []).length} 条；数据前提：${(definition.data_preconditions ?? []).length} 条`,
          `需求关联：${caseRequirementIds(definition).join(', ') || '无（独立用例）'}`,
          `知识关联：${(definition.knowledge_refs ?? []).length} 条`,
          ...definition.steps.map(
            (step, index) => `  ${index + 1}. ${step.action}${step.id ? ` [${step.id}]` : ''}`,
          ),
          ...check.warnings.map((item) => `警告：${item.message}`),
        ],
        {
          status: 'ok',
          case: definition,
          file: resolved.relative,
          location: resolved.location,
          errors: [],
          warnings: check.warnings,
        },
      );
    });

  caseCommand
    .command('confirm')
    .description('人工确认用例：校验通过后转为可执行，并记录确认人与时间')
    .argument('<file>', '用例文件路径或用例 id')
    .requiredOption('--by <name>', '确认人真实姓名；必须由用户本人执行确认，程序不提供默认值')
    .option('--lenient', '迁移模式：证据缺口降为警告（仅用于历史用例过渡）', false)
    .option('--accept-migration', '显式接受 case migrate 生成的迁移草稿', false)
    .action((file: string, options: Record<string, unknown>) => {
      const json = jsonMode(program);
      const project = projectOf(context, program);
      const result = confirmCase({
        project,
        reference: file,
        by: String(options.by),
        strict: options.lenient !== true,
        acceptMigration: options.acceptMigration === true,
      });
      const record = result.confirmation;
      emit(
        context,
        json,
        [
          result.already ? '用例已确认，内容未变化' : '用例已确认',
          `用例：${record.case_id}`,
          `文件：${result.relative}`,
          `确认人：${record.confirmed_by}`,
          `确认时间：${record.confirmed_at}`,
          `内容哈希：${record.case_sha256}`,
          `需求：${record.requirement_ids.join(', ')}`,
          '',
          `下一步：aitest case run ${result.relative}`,
        ],
        {
          status: 'ok',
          already: result.already,
          file: result.relative,
          confirmation: record,
        },
      );
    });

  caseCommand
    .command('migrate')
    .description('把历史用例迁移为严格判定草稿：按已有断言/回读生成 expected_items')
    .argument('<file>', '用例文件路径或用例 id')
    .option('--out <file>', '输出文件；默认与源文件同目录的 <id>.migrated.yaml')
    .action((file: string, options: Record<string, unknown>) => {
      const json = jsonMode(program);
      const project = optionalProject(context, program);
      const source = project ? resolveCase(project, file) : undefined;
      const sourceFile = source?.file ?? path.resolve(context.cwd, file);
      const definition = source?.definition ?? loadCaseFile(sourceFile);
      const migrated = migrateCaseDefinition(definition, {
        source_file: source?.relative ?? path.relative(project?.dir ?? context.cwd, sourceFile),
        source_sha256: sha256File(sourceFile),
        generated_at: nowIso(),
      });
      const outOption = typeof options.out === 'string' && options.out.trim()
        ? options.out.trim()
        : path.join(path.dirname(sourceFile), `${definition.id}.migrated.yaml`);
      const target = path.resolve(context.cwd, outOption);
      if (fs.existsSync(target)) {
        throw configError(
          `迁移输出文件已存在：${target}`,
          '换一个 --out 路径，或先人工确认并删除旧草稿。',
        );
      }
      ensureDir(path.dirname(target));
      const header =
        '# 严格判定迁移草稿：expected_items 由已有断言/回读机械生成，需人工确认语义后使用。\n';
      fs.writeFileSync(target, `${header}${YAML.stringify(migrated.definition, { lineWidth: 0 })}`, 'utf8');
      emit(
        context,
        json,
        [
          `迁移草稿：${target}`,
          `生成预期项：${migrated.mapped} 条（每个有断言/回读的步骤一条，仅映射已有断言，不保证覆盖需求全部子项）`,
          ...(migrated.stepsWithoutEvidence.length > 0
            ? [
                `仍需补证据的步骤：${migrated.stepsWithoutEvidence.join(', ')}`,
                '严格模式下这些步骤会让用例以 blocked 结束。',
              ]
            : []),
          '下一步：人工确认预期项语义并补齐遗漏子项，放入 cases/draft/ 后执行 case validate；确认时需显式 --accept-migration。',
        ],
        {
          status: 'ok',
          out: target,
          expected_items: migrated.definition.expected_items ?? [],
          steps_without_evidence: migrated.stepsWithoutEvidence,
        },
      );
    });

  caseCommand
    .command('list')
    .description('列出草稿与已确认用例')
    .action(() => {
      const json = jsonMode(program);
      const project = projectOf(context, program);
      const entries = listCases(project);
      emit(
        context,
        json,
        entries.length === 0
          ? ['还没有用例。执行 aitest case draft --req <id> 获取生成上下文。']
          : entries.map(
              (entry) =>
                `${entry.location === 'confirmed' ? '[已确认]' : '[草稿]'} ${entry.id}  ${entry.title}  ${entry.file}`,
            ),
        { cases: entries },
      );
    });

  caseCommand
    .command('run')
    .description('执行只读用例（需求驱动用例必须已确认）：按步骤、断言与回读执行并留证')
    .argument('<file>', '用例文件路径或用例 id')
    .option('--headed', '显示浏览器窗口', false)
    .option('--timeout <seconds>', '页面操作超时（秒），默认 30')
    .option('--browser <channel>', '浏览器类型：auto/msedge/chrome/chromium')
    .option('--lenient', '迁移模式：证据缺口降为警告（生产默认关闭）', false)
    .option(
      '--continue-on-failure',
      '失败后继续执行后续只读步骤并取证（整体仍判 failed）',
      false,
    )
    .action(async (file: string, options: Record<string, unknown>) => {
      const json = jsonMode(program);
      const project = projectOf(context, program);
      const resolved = resolveCase(project, file);
      const definition = resolved.definition;
      const verification = verifyRunGate(project, resolved);
      const strict = options.lenient !== true;
      // 结构/引用错误直接拒绝；预期覆盖与步骤证据缺口留给运行结果门禁处理，
      // 让工具如实给出 blocked，而不是用配置错误掩盖判定。
      const check = checkCase(project, definition, { requireAssertion: true, strict });
      const blockingErrors = strict
        ? check.errors.filter((item) => !DEFERRED_RUN_GATE_CODES.has(item.code))
        : check.errors;
      if (blockingErrors.length > 0) {
        throw configError(
          `用例校验失败：${resolved.relative}`,
          blockingErrors.map((item) => item.message).join('；'),
        );
      }
      const environment = requireEnvironment(project);
      const browser = optionalEnum(options.browser, BROWSER_CHANNELS, '--browser');
      if (browser) {
        project.data.browser.channel = browser;
      }
      const timeoutSeconds = optionalPositiveNumber(options.timeout, '--timeout') ?? 30;
      const runId = timestampId('case');
      const startedAt = new Date().toISOString();
      const capture = effectiveCaseCapture(project, definition);
      const { runDir, evidenceDir } = createRunDirectory(project, isoMonth(new Date(startedAt)), runId);
      const audit = new AuditLog(project, runId, runDir);
      const storageBaseline = captureStorageStateBaseline(project, environment.base_url);
      const session = await openSession(project, {
        headed: options.headed === true,
        runId,
        audit,
        evidenceDir,
        env: context.env,
        timeoutMs: timeoutSeconds * 1000,
        capture,
        runDir,
      });
      try {
        const driver = new PlaywrightCaseDriver(
          session,
          project,
          environment.base_url,
          audit,
          context.env,
        );
        const result = await runCase({
          project,
          definition,
          caseFile: resolved.relative,
          driver,
          runId,
          startedAt,
          strict,
          continueOnFailure: options.continueOnFailure === true,
          env: context.env,
        });
        result.evidence_dir = relativePosix(project.dir, evidenceDir);
        result.audit_file = relativePosix(project.dir, path.join(runDir, 'audit.jsonl'));
        result.summary.requests_read = audit.count('read', 'allow');
        result.summary.requests_blocked = audit.count('write', 'deny');
        result.summary.requests_background = audit.events.filter(
          (event) => event.effect === 'session' && event.background === true,
        ).length;
        result.summary.ui_blocked = result.steps.filter(
          (step) => step.error?.code === 'READ_ONLY_GUARD',
        ).length;
        result.capture = {
          mode: capture.response,
          captured: session.network?.captured ?? 0,
          interfaces: capture.interfaces.map((item) => item.id),
        };
        const networkFile = path.join(runDir, 'network.jsonl');
        const consoleFile = path.join(runDir, 'console.jsonl');
        if (exists(networkFile)) {
          result.network_file = relativePosix(project.dir, networkFile);
        }
        if (exists(consoleFile)) {
          result.console_file = relativePosix(project.dir, consoleFile);
        }
        result.traceability = buildTraceability(
          project,
          definition,
          resolved.relative,
          result,
          verification.confirmation,
        );
        writeRunArtifacts(project, runDir, result);
        const reportFile = path.join(runDir, 'report.md');
        const lines: string[] = [
          `用例：${definition.id} — ${definition.title}`,
          `结果：${result.status}（步骤 ${result.summary.passed}/${result.summary.total} 通过）`,
        ];
        for (const step of result.steps) {
          lines.push(
            `- [${step.status}] ${step.id} ${step.action}${step.error ? `：${step.error.message}` : ''}`,
          );
        }
        const requirementIds = result.traceability.requirements.map((item) => item.id);
        const caseTrace = result.traceability.case;
        if (requirementIds.length > 0 || caseTrace.confirmed_by) {
          lines.push('');
          // 两类追溯行都带两项哈希，便于直接与确认记录、外部工具复算对账；
          // 缺哪项就省略哪项，不输出空标签。
          const hashLabels = [
            ...(caseTrace.file_sha256 ? [`file_sha256=${caseTrace.file_sha256}`] : []),
            ...(caseTrace.case_hash ? [`case_hash=${caseTrace.case_hash}`] : []),
          ];
          const hashSuffix = hashLabels.length > 0 ? `；${hashLabels.join('；')}` : '';
          if (requirementIds.length > 0) {
            lines.push(
              `追溯：需求 ${requirementIds.join(', ')} → 用例 ${definition.id} → ${result.steps.length} 个步骤 → ${result.steps.reduce((count, step) => count + step.evidence.length, 0)} 份证据${hashSuffix}`,
            );
          } else {
            lines.push(
              `追溯：外部用例 ${definition.id} → ${result.steps.length} 个步骤${hashSuffix}`,
            );
          }
          if (caseTrace.confirmed_by) {
            lines.push(
              `确认：${caseTrace.confirmed_by} @ ${caseTrace.confirmed_at}；内容哈希校验${caseTrace.hash_verified ? '通过' : '未通过'}`,
            );
          }
        }
        for (const warning of check.warnings) {
          if (warning.code !== 'REQUIREMENT_LINK_ABSENT') {
            lines.push(`警告：${warning.message}`);
          }
        }
        for (const error of check.errors) {
          if (DEFERRED_RUN_GATE_CODES.has(error.code)) {
            lines.push(`警告：${error.message}`);
          }
        }
        if (result.verification) {
          const gate = result.verification;
          lines.push(
            '',
            `判定模式：${gate.mode}；预期项证据 ${gate.expected_coverage.covered}/${gate.expected_coverage.total}`,
          );
          if (gate.expected_coverage.uncovered.length > 0) {
            lines.push(`未覆盖预期：${gate.expected_coverage.uncovered.join(', ')}`);
          }
          if (gate.evidence_gaps.length > 0) {
            lines.push(`缺断言/回读步骤：${gate.evidence_gaps.join(', ')}`);
          }
          for (const item of gate.warnings) {
            lines.push(`警告：${item}`);
          }
        }
        if (result.blockers.length > 0) {
          lines.push('', '阻塞项：');
          for (const blocker of result.blockers) {
            lines.push(`- ${blocker.code}：${blocker.message}`);
          }
        }
        lines.push('', `报告：${reportFile}`);
        emit(context, json, lines, {
          status: result.status,
          report: reportFile,
          run: result,
        });
        context.exitCode = exitCodeForRunStatus(result.status);
      } finally {
        await session.close();
        restoreStorageStateBaseline(storageBaseline);
      }
    });
}