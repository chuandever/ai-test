import type { DeliveryBundle } from './types.js';

function percent(ratio: number): string {
  return `${(ratio * 100).toFixed(1)}%`;
}

/** 生成交付报告的 Markdown 视图，只读取交付包内容，不修改任何产物。 */
export function renderDeliveryReportMarkdown(bundle: DeliveryBundle): string {
  const report = bundle.delivery_report;
  const lines: string[] = [
    `# 交付报告：${bundle.task_id}`,
    '',
    `- 生成时间：${bundle.generated_at}`,
    `- 语言：${bundle.language}`,
    `- 总体结论：${report.overall_status}`,
  ];
  if (report.target_commit) {
    lines.push(`- 目标版本：${report.target_commit}`);
  }
  lines.push('', '## 1. 测试计划', '');
  lines.push(`- 计划 ID：${report.plan.plan_id}`);
  lines.push(`- 目标：${report.plan.objective}`);
  lines.push(`- 测试点：${report.plan.test_point_ids.length > 0 ? report.plan.test_point_ids.join(', ') : '无'}`);
  lines.push('', bundle.test_plan.summary.trim(), '');

  const coverage = report.coverage;
  lines.push('## 2. 覆盖情况', '');
  lines.push(
    `- 测试点覆盖：${coverage.test_points_covered}/${coverage.test_points_total}（${percent(coverage.coverage_ratio)}）`,
  );
  lines.push(`- 用例数：${coverage.cases_total}`);
  lines.push(
    `- 预期项来源覆盖：${coverage.expected_items_with_source}/${coverage.expected_items_total}（${percent(coverage.expected_source_coverage)}）`,
  );
  lines.push(
    `- 判定分布：pass ${coverage.verdict_counts.pass} / fail ${coverage.verdict_counts.fail} / blocked ${coverage.verdict_counts.blocked} / unverified ${coverage.verdict_counts.unverified}`,
  );
  lines.push(
    `- 证据完整度：${coverage.evidence_completeness === null ? '无' : coverage.evidence_completeness.toFixed(4)}`,
  );

  lines.push('', '## 3. 用例结果', '', '| 用例 | 标题 | 判定 | 原因码 | 归因 |', '| --- | --- | --- | --- | --- |');
  if (report.case_results.length === 0) {
    lines.push('| - | - | - | - | - |');
  }
  for (const row of report.case_results) {
    lines.push(
      `| ${row.case_id} | ${row.title} | ${row.verdict_status} | ${row.reason_code} | ${row.attribution_category ?? '-'} |`,
    );
  }

  lines.push('', '## 4. 缺陷候选与复现步骤', '');
  if (report.defect_candidates.length === 0) {
    lines.push('无缺陷候选。', '');
  }
  for (const defect of report.defect_candidates) {
    lines.push(`### ${defect.defect_id}：${defect.title}`, '');
    lines.push(`- 用例：${defect.case_id}`);
    lines.push(`- 判定：${defect.verdict_status}（${defect.reason_code}）`);
    if (defect.attribution_category) {
      lines.push(
        `- 归因：${defect.attribution_category}${defect.hypothesis ? ` — ${defect.hypothesis}` : ''}`,
      );
    }
    if (defect.evidence_refs.length > 0) {
      lines.push(`- 证据：${defect.evidence_refs.join(', ')}`);
    }
    lines.push('', '复现步骤：', '');
    for (const step of defect.repro_steps) {
      lines.push(step);
    }
    lines.push('');
  }

  lines.push('## 5. 待确认问题', '');
  if (report.open_questions.length === 0) {
    lines.push('无待确认问题。', '');
  }
  for (const question of report.open_questions) {
    const tag = question.blocking ? '阻塞' : '待确认';
    lines.push(
      `- [${tag}][${question.kind}] ${question.question}${question.source ? `（来源：${question.source}）` : ''}`,
    );
  }

  lines.push('', '## 6. 警告', '');
  if (report.warnings.length === 0) {
    lines.push('无警告。', '');
  }
  for (const warning of report.warnings) {
    lines.push(`- ${warning}`);
  }

  lines.push('', '## 7. 证据包', '');
  lines.push(`- 文件：${report.evidence_pack.zip}`);
  if (report.evidence_pack.sha256) {
    lines.push(`- SHA-256：${report.evidence_pack.sha256}`);
  }
  lines.push(`- 文件数：${report.evidence_pack.files}`);
  for (const scan of report.evidence_pack.scans) {
    lines.push(`- 扫描 ${scan.dir}：${scan.files_scanned} 个文件，${scan.hits} 处命中`);
  }

  lines.push('', '## 8. 指标', '');
  lines.push(`- 缺陷候选：${report.summary.total_defect_candidates}`);
  lines.push(`- 待确认问题：${report.summary.total_open_questions}`);
  lines.push(`- 警告：${report.summary.total_warnings}`);
  lines.push('');
  return lines.join('\n');
}
