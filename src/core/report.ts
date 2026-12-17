import fs from 'node:fs';
import path from 'node:path';

import { categoryCountsMatch, splitBlockers } from './blocked.js';
import { configError, notFoundError } from './errors.js';
import { ensureDir, exists, readJsonFile, writeJsonFile, writeTextFile } from './fsx.js';
import { redactDeep, redactUrlInText } from './redact.js';
import type { LoadedProject, RunResult, RunStatus, StepStatus } from '../types.js';

export interface RunListEntry {
  run_id: string;
  kind: RunResult['kind'];
  status: RunStatus;
  started_at: string;
  summary: RunResult['summary'];
  dir: string;
}

export function runDirFor(project: LoadedProject, startedAt: string, runId: string): string {
  const month = startedAt.slice(0, 7);
  return path.join(project.dir, 'iterations', month, 'runs', runId);
}

export function writeRunArtifacts(
  project: LoadedProject,
  runDir: string,
  result: RunResult,
): { resultFile: string; reportFile: string } {
  ensureDir(runDir);
  const safeResult = redactDeep(result);
  const resultFile = path.join(runDir, 'result.json');
  writeJsonFile(resultFile, safeResult);
  const reportFile = path.join(runDir, 'report.md');
  writeTextFile(reportFile, renderReportMarkdown(safeResult));
  return { resultFile, reportFile };
}

function statusLabel(status: RunStatus | StepStatus): string {
  if (status === 'passed') {
    return '通过';
  }
  if (status === 'failed') {
    return '失败';
  }
  if (status === 'skipped') {
    return '跳过';
  }
  return '阻塞';
}

function formatState(result: RunResult): string {
  const state = result.state;
  if (!state) {
    return result.status;
  }
  if (typeof state === 'string') {
    return state;
  }
  const evidence = state.evidence ? `；${state.evidence}` : '';
  return `${state.value}（${state.source}${evidence}）`;
}

function formatVersion(result: RunResult): string {
  if (!result.version) {
    return result.tool_version ?? '未知';
  }
  const sources =
    result.version.sources.length > 0
      ? result.version.sources.map((source) => `${source.name}@${source.commit ?? 'unknown'}`).join(', ')
      : '无源码';
  return `tool ${result.version.tool}；sources ${sources}；environment ${result.version.environment ?? '未知'}`;
}

function formatResourceHash(result: RunResult): string {
  const hash = result.resource_hash;
  if (!hash) {
    return '未知';
  }
  if (typeof hash === 'string') {
    return hash;
  }
  return `${hash.value ?? '未知'}（${hash.algorithm}/${hash.scope}）`;
}

function durationMs(result: RunResult): number {
  return new Date(result.finished_at).getTime() - new Date(result.started_at).getTime();
}

/**
 * 分类计数必须与 blocked 步骤数自洽；不自洽说明阻断归属有缺陷，
 * 此时拒绝出报告，避免用凑出来的分类统计下结论。
 */
export function assertReportConsistent(result: RunResult): void {
  if (result.kind !== 'case' || !result.summary.blocked_by_category) {
    return;
  }
  if (!categoryCountsMatch(result.summary.blocked_by_category, result.summary.blocked)) {
    throw configError(
      `报告自洽校验失败：阻塞分类合计与 blocked 不一致（${JSON.stringify(
        result.summary.blocked_by_category,
      )} vs ${result.summary.blocked}）`,
      '这是统计数据缺陷，不能人工补数；先修正阻断归属再出报告。',
    );
  }
}

export function renderReportMarkdown(result: RunResult): string {
  assertReportConsistent(result);
  const lines: string[] = [];
  lines.push(`# 运行报告：${result.run_id}`, '');
  lines.push(`- 项目：${result.project}`);
  lines.push(
    `- 类型：${result.kind === 'case' ? '只读用例' : result.kind === 'explore' ? '只读探索' : '写计划执行'}`,
  );
  lines.push(`- 状态：${statusLabel(result.status)}（${result.status}）`);
  lines.push(`- 判态：${formatState(result)}`);
  lines.push(
    `- 环境：${result.environment ? `${result.environment.id}（${result.environment.base_url}）` : '未知'}`,
  );
  lines.push(`- 版本：${formatVersion(result)}`);
  lines.push(`- 资源 hash：${formatResourceHash(result)}`);
  lines.push(`- 开始：${result.started_at}`);
  lines.push(`- 结束：${result.finished_at}`);
  lines.push(`- 耗时：${durationMs(result)} ms`);
  if (result.case) {
    lines.push(`- 用例：${result.case.id} — ${result.case.title}`);
    lines.push(`- 用例文件：\`${result.case.file}\``);
  }
  if (result.apply) {
    lines.push(`- 写计划：${result.apply.plan.id} — ${result.apply.plan.title}`);
    lines.push(`- 计划文件：\`${result.apply.plan.file}\``);
  }
  if (result.traceability) {
    const trace = result.traceability;
    lines.push('', '## 追溯', '');
    for (const requirement of trace.requirements) {
      lines.push(
        requirement.found
          ? `- 需求：${requirement.id} v${requirement.version} — ${requirement.title}（${requirement.source}）`
          : `- 需求：${requirement.id}（未找到对应需求条目）`,
      );
    }
    if (trace.requirements.length === 0) {
      lines.push('- 需求：未关联（独立用例）');
    }
    lines.push(
      `- 用例：${trace.case.id}（${trace.case.file}）`,
      ...(trace.case.file_sha256 ? [`- 用例文件 sha256：${trace.case.file_sha256}`] : []),
      ...(trace.case.case_hash ? [`- 用例解析哈希：${trace.case.case_hash}`] : []),
      trace.case.confirmed_by
        ? `- 确认：${trace.case.confirmed_by} @ ${trace.case.confirmed_at}；内容哈希校验${trace.case.hash_verified ? '通过' : '未通过'}`
        : '- 确认：无（独立用例）',
    );
    for (const item of trace.knowledge) {
      lines.push(
        item.found
          ? `- 知识：${item.id}（${item.type}/${item.status}）— ${item.title}`
          : `- 知识：${item.id}（未找到对应知识条目）`,
      );
    }
    if (trace.steps.length > 0) {
      lines.push('', '| 步骤 | 状态 | 需求 | 知识 | 证据 |', '| --- | --- | --- | --- | --- |');
      for (const step of trace.steps) {
        lines.push(
          `| ${step.step_id} | ${statusLabel(step.status)} | ${step.requirement_ids.join(', ') || '-'} | ${step.knowledge_refs.join(', ') || '-'} | ${step.evidence.length > 0 ? step.evidence.join('<br>') : '-'} |`,
        );
      }
    }
    const requirementIds = trace.requirements.map((item) => item.id).join(', ') || '无需求';
    lines.push(
      '',
      `链路：${requirementIds} → 用例 ${trace.case.id} → ${trace.steps.length} 个步骤 → ${trace.steps.reduce((count, step) => count + step.evidence.length, 0)} 份证据`,
      '',
    );
  }

  lines.push('', '## 摘要', '');
  lines.push('| 指标 | 数值 |', '| --- | --- |');
  const summaryEntries: Array<[string, number | undefined]> = [
    ['步骤总数', result.summary.total],
    ['通过', result.summary.passed],
    ['失败', result.summary.failed],
    ['阻塞', result.summary.blocked],
    ['未判定', result.summary.unverified],
    ['跳过', result.summary.skipped],
    ['读取请求', result.summary.requests_read],
    ['拦截写请求', result.summary.requests_blocked],
    ['背景会话请求', result.summary.requests_background],
    ['拦截页面动作', result.summary.ui_blocked],
  ];
  if (result.summary.blocked_by_category) {
    const counts = result.summary.blocked_by_category;
    summaryEntries.push(
      ['阻塞-工具能力', counts.tool ?? 0],
      ['阻塞-环境', counts.environment ?? 0],
      ['阻塞-数据', counts.data ?? 0],
      ['阻塞-不可逆', counts.irreversible ?? 0],
    );
  }
  if (result.kind === 'explore') {
    if ((result.explore?.modules.length ?? 0) > 0) {
      summaryEntries.push(['模块页面', result.summary.module_pages ?? 0]);
    }
    summaryEntries.push(
      ['探索页面', result.summary.pages],
      ['新增知识', result.summary.knowledge_created],
      ['更新知识', result.summary.knowledge_updated],
      ['待确认缺口', result.summary.gaps],
      ['点击超时步骤', result.summary.timeouts_click ?? 0],
      ['就绪超时步骤', result.summary.timeouts_ready ?? 0],
      ['超时步骤合计', result.summary.timeouts ?? 0],
      ['跳过写按钮', result.explore?.skipped_write_buttons?.length],
    );
  }
  if (result.write) {
    summaryEntries.push(
      ['写操作', result.write.writes],
      ['清理动作', result.write.cleanup.attempted],
      ['残留', result.write.cleanup.residue.length],
    );
  }
  for (const [label, value] of summaryEntries) {
    if (value !== undefined) {
      lines.push(`| ${label} | ${value} |`);
    }
  }
  lines.push('');
  lines.push('## 本次生效的策略声明', '');
  if (result.policy) {
    const declarationText = (patterns: string[]): string =>
      patterns.length > 0 ? patterns.map((pattern) => `\`${pattern}\``).join('、') : '无';
    lines.push(`- session_patterns（会话/背景请求）：${declarationText(result.policy.session_patterns)}`);
    lines.push(`- auth_post_patterns（认证接口）：${declarationText(result.policy.auth_post_patterns)}`);
    lines.push(`- read_post_patterns（只读 POST）：${declarationText(result.policy.read_post_patterns)}`);
  } else {
    lines.push('- 本次运行未写入策略声明快照（旧结果或非用例运行）；重跑用例后可见。');
  }
  lines.push('');
  if (result.verification) {
    const gate = result.verification;
    lines.push('## 判定门禁', '');
    lines.push(`- 模式：${gate.mode === 'strict' ? '严格（默认）' : '迁移（--lenient）'}`);
    lines.push(
      `- 预期项证据：${gate.expected_coverage.covered}/${gate.expected_coverage.total}`,
    );
    if (gate.expected_coverage.uncovered.length > 0) {
      lines.push(`- 未覆盖预期：${gate.expected_coverage.uncovered.join(', ')}`);
    }
    if ((gate.unverified ?? []).length > 0) {
      lines.push(`- 未判定预期（执行期已失败）：${(gate.unverified ?? []).join(', ')}`);
    }
    if (gate.evidence_gaps.length > 0) {
      lines.push(`- 缺断言/回读步骤：${gate.evidence_gaps.join(', ')}`);
    }
    if (gate.expected_items.length > 0) {
      lines.push(
        '',
        '### 预期项证据',
        '',
        '| 预期项 | 判据 | 绑定步骤 | 断言（期望 → 实际） | 结果 |',
        '| --- | --- | --- | --- | --- |',
      );
      for (const item of gate.expected_items) {
        const assertionText =
          item.assertions.length > 0
            ? item.assertions
                .map(
                  (assertion) =>
                    `${assertion.kind}: ${assertion.expected} → ${assertion.actual}${assertion.passed ? '' : '（未通过）'}`,
                )
                .join('<br>')
            : item.manual_evidence
              ? `人工确认：${item.manual_evidence.confirmed_by} @ ${item.manual_evidence.confirmed_at}`
              : '-';
        lines.push(
          `| ${item.id} | ${item.criterion} | ${item.step_ids.join(', ') || '-'} | ${assertionText.replace(/\|/g, '\\|')} | ${item.covered ? '有证据' : '缺证据'} |`,
        );
      }
      lines.push('');
    }
    if (gate.forced_status) {
      lines.push('- 结果：因证据门禁由通过改为阻塞，未把观察当作通过。');
    }
    for (const warning of gate.warnings) {
      lines.push(`- 警告：${warning}`);
    }
    lines.push('');
  }
  if (result.capture) {
    lines.push('## 网络捕获', '');
    lines.push(`- 范围：${result.capture.mode}`);
    lines.push(`- 已捕获响应：${result.capture.captured}`);
    lines.push(
      `- 声明接口：${result.capture.interfaces.length > 0 ? result.capture.interfaces.join(', ') : '无'}`,
    );
    lines.push(
      `- 证据文件：${result.network_file ? `\`${result.network_file}\`` : '无（未捕获响应）'}`,
    );
    lines.push('');
  }
  if (result.console_errors && result.console_errors.length > 0) {
    lines.push('## 控制台错误', '');
    lines.push(`- 采集文件：${result.console_file ? `\`${result.console_file}\`` : '无'}`);
    for (const entry of result.console_errors.slice(0, 20)) {
      lines.push(`- [${entry.level}] ${entry.text}`);
    }
    lines.push('');
  } else if (result.console_file) {
    lines.push('## 控制台错误', '', `- 未采集到错误；文件：\`${result.console_file}\``, '');
  }
  lines.push('## 步骤', '');
  lines.push('| # | 步骤 | 动作 | 状态 | 耗时(ms) | 目标 |', '| --- | --- | --- | --- | --- | --- |');
  for (const step of result.steps) {
    lines.push(
      `| ${step.index} | ${step.id} | ${step.action} | ${statusLabel(step.status)} | ${step.duration_ms} | ${(step.target ?? '').replace(/\|/g, '\\|')} |`,
    );
  }
  lines.push('');

  const assertions = result.steps.flatMap((step) =>
    step.assertions.map((assertion) => ({ step, assertion })),
  );
  if (assertions.length > 0) {
    lines.push('## 断言与回读', '');
    for (const { step, assertion } of assertions) {
      lines.push(
        `- ${assertion.passed ? 'PASS' : 'FAIL'} \`${step.id}\` ${assertion.kind}：期望 ${assertion.expected}；实际 ${assertion.actual}`,
      );
    }
    lines.push('');
  }

  const failures = result.steps.filter((step) => step.status !== 'passed');
  if (failures.length > 0) {
    lines.push('## 失败与阻塞', '');
    for (const step of failures) {
      lines.push(`### ${step.id}（${step.status}）`, '');
      lines.push(`- 动作：${step.action}`);
      if (step.target) {
        lines.push(`- 目标：${step.target}`);
      }
      lines.push(`- 原因：${step.error?.message ?? '未记录'}`);
      if (step.error?.hint) {
        lines.push(`- 建议：${step.error.hint}`);
      }
      lines.push('');
    }
  }

  if (result.blockers.length > 0) {
    lines.push('## 阻塞项', '');
    const fallback = splitBlockers(result.blockers);
    const primary = result.primary_blocker ?? fallback.primary;
    const secondary = result.primary_blocker
      ? (result.secondary_blockers ?? fallback.secondary)
      : fallback.secondary;
    const describe = (blocker: (typeof result.blockers)[number]): string => {
      const label = blocker.category
        ? `${blocker.category}${blocker.reason_code ? `/${blocker.reason_code}` : ''}`
        : '未分类';
      return `[${label}] ${blocker.code}${blocker.step_id ? `（步骤 ${blocker.step_id}）` : ''}：${blocker.message}${blocker.hint ? `；建议：${blocker.hint}` : ''}`;
    };
    if (primary) {
      lines.push(`- 主因：${describe(primary)}`);
    }
    if (secondary.length > 0) {
      lines.push(`- 次要阻断（${secondary.length} 项，不改变主因分类）：`);
      for (const blocker of secondary) {
        lines.push(`  - ${describe(blocker)}`);
      }
    }
    lines.push('');
  }

  if (result.downloads && result.downloads.length > 0) {
    lines.push('## 下载文件', '');
    lines.push('| 步骤 | 文件 | 类型 | 大小 | sha256 |', '| --- | --- | --- | --- | --- |');
    for (const item of result.downloads) {
      lines.push(
        `| ${item.step_id} | ${item.filename.replace(/\|/g, '\\|')} | ${item.content_type ?? '-'} | ${item.size} | ${item.sha256} |`,
      );
    }
    lines.push('');
  }

  const evidence = result.steps.flatMap((step) => step.evidence);
  if (evidence.length > 0) {
    lines.push('## 证据', '');
    for (const item of evidence) {
      lines.push(`- [${item.kind}] \`${item.path}\`（${item.captured_at}）`);
    }
    lines.push('');
  }

  if (result.write) {
    lines.push('## 写操作与清理', '');
    lines.push(`- 授权状态：${result.write.authorized ? '已授权' : '未授权'}`);
    lines.push(`- 授权引用：${result.write.auth_ref ?? '无'}`);
    lines.push(`- 环境：${result.write.environment ?? '未知'}`);
    lines.push(`- 作用域：${result.write.scope ?? '未知'}`);
    lines.push(
      `- 写入次数：${result.write.writes} / 上限 ${result.write.max_writes_per_run}`,
    );
    lines.push(
      `- 回滚方式：${result.write.rollback_mode}（auto：结束时自动清理/恢复；manual：同样自动执行，结果需人工复核）`,
    );
    lines.push('');
    if (result.write.actions.length > 0) {
      lines.push(
        '| 步骤 | 阶段 | 能力 | 操作 | 方法 | 状态码 | 生效方式 | 回读 |',
        '| --- | --- | --- | --- | --- | --- | --- | --- |',
      );
      for (const action of result.write.actions) {
        lines.push(
          `| ${action.step_id} | ${action.phase ?? 'write'} | ${action.capability} | ${action.operation} | ${action.method} | ${action.status ?? '未知'} | ${action.apply_mode} | ${action.readback.passed ? '通过' : '失败'} |`,
        );
      }
      lines.push('');
    }
    if (result.write.cleanup.records.length > 0) {
      lines.push('### 清理与恢复', '');
      lines.push('| 句柄 | 方式 | 方法 | 状态 | 结果 | 说明 |', '| --- | --- | --- | --- | --- | --- |');
      for (const record of result.write.cleanup.records) {
        lines.push(
          `| ${record.handle} | ${record.kind} | ${record.method ?? '-'} | ${record.status ?? '-'} | ${record.ok ? '通过' : '失败'} | ${(record.message ?? '').replace(/\|/g, '\\|')} |`,
        );
      }
      lines.push('');
    }
    if (result.write.cleanup.residue.length > 0) {
      lines.push('### 残留（需人工处理）', '');
      for (const record of result.write.cleanup.residue) {
        lines.push(`- ${record.residue ?? record.handle}：${record.message ?? '清理未完成'}`);
      }
      lines.push('');
    }
    lines.push('');
  }

  lines.push(result.kind === 'apply' ? '## 审计' : '## 只读审计', '');
  lines.push(`- 审计日志：\`${result.audit_file}\``);
  lines.push(`- 读取请求：${result.summary.requests_read ?? 0}`);
  lines.push(`- 拦截写请求：${result.summary.requests_blocked ?? 0}`);
  lines.push(`- 背景会话请求（不计入写拦截）：${result.summary.requests_background ?? 0}`);
  lines.push(`- 拦截页面动作：${result.summary.ui_blocked ?? 0}`);
  lines.push('');

  if (result.explore) {
    lines.push('## 探索页面', '');
    lines.push('| 页面 | 地址 | 知识条目 | 深度 |', '| --- | --- | --- | --- |');
    for (const page of result.explore.pages) {
      lines.push(
        `| ${page.title.replace(/\|/g, '\\|')} | ${page.url} | ${page.knowledge_id} | ${page.depth} |`,
      );
    }
    lines.push('');
    if ((result.explore.skipped_write_buttons ?? []).length > 0) {
      lines.push('', '## 因写词表跳过的按钮', '');
      for (const text of result.explore.skipped_write_buttons ?? []) {
        lines.push(`- ${text}`);
      }
    }
    if (result.explore.gaps.length > 0) {
      lines.push('## 待确认缺口', '');
      for (const gap of result.explore.gaps) {
        lines.push(`- ${gap.blocking ? '[阻塞] ' : ''}${gap.title}（${gap.id}）`);
      }
      lines.push('');
    }
  }

  return redactUrlInText(lines.join('\n'));
}

export function listRuns(project: LoadedProject): RunListEntry[] {
  const root = path.join(project.dir, 'iterations');
  if (!exists(root)) {
    return [];
  }
  const entries: RunListEntry[] = [];
  for (const month of fs.readdirSync(root, { withFileTypes: true })) {
    if (!month.isDirectory()) {
      continue;
    }
    const runsDir = path.join(root, month.name, 'runs');
    if (!exists(runsDir)) {
      continue;
    }
    for (const run of fs.readdirSync(runsDir, { withFileTypes: true })) {
      if (!run.isDirectory()) {
        continue;
      }
      const resultFile = path.join(runsDir, run.name, 'result.json');
      if (!exists(resultFile)) {
        continue;
      }
      const result = readJsonFile<RunResult>(resultFile);
      entries.push({
        run_id: result.run_id,
        kind: result.kind,
        status: result.status,
        started_at: result.started_at,
        summary: result.summary,
        dir: path.join(runsDir, run.name),
      });
    }
  }
  return entries.sort((a, b) => b.started_at.localeCompare(a.started_at));
}

export interface LoadedRun {
  result: RunResult;
  dir: string;
  resultFile: string;
  reportFile: string;
}

export function loadRun(project: LoadedProject, reference?: string): LoadedRun {
  const runs = listRuns(project);
  if (runs.length === 0) {
    throw notFoundError('还没有任何运行记录', '先执行 aitest explore 或 aitest case run');
  }
  const selected = reference
    ? runs.find((run) => run.run_id === reference) ??
      runs.find((run) => run.run_id.startsWith(reference))
    : runs[0];
  if (!selected) {
    throw notFoundError(`未找到运行记录：${reference}`, '执行 aitest report list 查看可用运行');
  }
  const resultFile = path.join(selected.dir, 'result.json');
  return {
    result: readJsonFile<RunResult>(resultFile),
    dir: selected.dir,
    resultFile,
    reportFile: path.join(selected.dir, 'report.md'),
  };
}