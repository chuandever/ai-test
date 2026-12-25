#!/usr/bin/env node
// 生成 R3 重建用例的夹具运行结果：本地桩页面 + 真实浏览器驱动，不访问内网。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { AuditLog } from '../dist/core/audit.js';
import { openSession } from '../dist/core/browser.js';
import { PlaywrightCaseDriver } from '../dist/core/caseDriver.js';
import { effectiveCaseCapture, loadCaseFile, runCase } from '../dist/core/caseRunner.js';
import { ensureDir } from '../dist/core/fsx.js';
import { loadProject } from '../dist/core/project.js';
import { writeRunArtifacts } from '../dist/core/report.js';
import { initProject } from '../dist/core/scaffold.js';
import { createStubServer } from '../examples/r3-cases/server.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const caseDir = path.join(root, 'examples', 'r3-cases', 'cases', 'confirmed');
const outputDir = path.join(root, 'examples', 'r3-cases', 'expected');

const scenarios = [
  { case: 'tc-01-aging-sort.yaml', name: 'default', expect: { status: 'passed' } },
  { case: 'tc-03-confidence-sort.yaml', name: 'default', expect: { status: 'passed' } },
  {
    case: 'tc-03-confidence-sort.yaml',
    name: 'unknown-zero',
    variant: 'unknown_label=0',
    expect: { status: 'passed', unknownCount: 2 },
  },
  {
    case: 'tc-03-confidence-sort.yaml',
    name: 'unknown-blank',
    variant: 'unknown_label=',
    expect: { status: 'passed', unknownCount: 2 },
  },
  {
    case: 'tc-04-confidence-icons.yaml',
    name: 'all-tiers',
    expect: { status: 'passed', iconKnownRowsMin: 3, iconUnknownRows: 2 },
  },
  {
    case: 'tc-04-confidence-icons.yaml',
    name: 'missing-tier',
    variant: 'tiers=2',
    expect: { status: 'blocked', reason: 'data_missing_tier', primaryCategory: 'data' },
  },
  {
    case: 'tc-05-aging-vs-asset-model.yaml',
    name: 'capability-missing',
    expect: { status: 'blocked', reason: 'capability_missing:cross_source_compare' },
  },
  { case: 'tc-06-manufacturer-filter.yaml', name: 'positive', expect: { status: 'passed' } },
  {
    case: 'tc-06-manufacturer-filter.yaml',
    name: 'single-vendor',
    variant: 'vendors=single',
    expect: { status: 'blocked', reason: 'data_not_distinct', primaryCategory: 'data' },
  },
  {
    case: 'tc-06-manufacturer-filter.yaml',
    name: 'multi-select-bug',
    variant: 'multi_bug=1',
    expect: { status: 'failed', failedAssertionKind: 'rowsInSetCoverage' },
  },
  { case: 'tc-07-manufacturer-model-filter.yaml', name: 'positive', expect: { status: 'passed' } },
  {
    case: 'tc-07-manufacturer-model-filter.yaml',
    name: 'single-model',
    variant: 'models=single',
    expect: { status: 'blocked', reason: 'data_not_distinct', primaryCategory: 'data' },
  },
  {
    case: 'tc-07-manufacturer-model-filter.yaml',
    name: 'model-filter-ignored',
    variant: 'ignore_model=1',
    expect: { status: 'failed', failedAssertionKind: 'rowsInSet' },
  },
  { case: 'tc-08-asset-manufacturer-filter.yaml', name: 'positive', expect: { status: 'passed' } },
  {
    case: 'tc-08-asset-manufacturer-filter.yaml',
    name: 'single-vendor',
    variant: 'vendors=single',
    expect: { status: 'blocked', reason: 'data_not_distinct', primaryCategory: 'data' },
  },
  {
    case: 'tc-08-asset-manufacturer-filter.yaml',
    name: 'cascade-not-applied',
    variant: 'cascade_bug=1',
    expect: { status: 'failed', failedAssertionKind: 'rowsInSet' },
  },
  { case: 'tc-09-manufacturer-crud.yaml', name: 'out-of-phase-write', expect: { status: 'blocked', reason: 'out_of_phase_write' } },
  { case: 'tc-10-filter-reset.yaml', name: 'reset-blocked', expect: { status: 'blocked' } },
  {
    case: 'tc-10-filter-reset.yaml',
    name: 'reset-allowed',
    allowReset: true,
    expect: {
      status: 'passed',
      rowSetChecks: [
        { step: 'rows-baseline', rowCount: 12, pages: 2, rowsPerPage: [10, 2], totalObserved: 12 },
        { step: 'rows-filtered', rowCount: 6, pages: 1, rowsPerPage: [6], totalObserved: 6 },
        { step: 'rows-restored', rowCount: 12, pages: 2, rowsPerPage: [10, 2], totalObserved: 12 },
      ],
    },
  },
  { case: 'tc-11-correction-button.yaml', name: 'default', expect: { status: 'passed' } },
  { case: 'tc-12-theme-color.yaml', name: 'out-of-phase-write', expect: { status: 'blocked', reason: 'out_of_phase_write' } },
  { case: 'tc-14-correction-plus10.yaml', name: 'out-of-phase-write', expect: { status: 'blocked', reason: 'out_of_phase_write' } },
  { case: 'tc-15-correction-minus10.yaml', name: 'out-of-phase-write', expect: { status: 'blocked', reason: 'out_of_phase_write' } },
  { case: 'tc-16-cancel-correction.yaml', name: 'capability-missing', expect: { status: 'blocked', reason: 'capability_missing:temporal_compare' } },
  { case: 'tc-17-correction-input.yaml', name: 'default', env: { AITEST_USER: 'demo', AITEST_PASS: 'demo123' }, expect: { status: 'passed' } },
  { case: 'tc-18-over-limit.yaml', name: 'out-of-phase-write', expect: { status: 'blocked', reason: 'out_of_phase_write' } },
  { case: 'tc-19-health-report.yaml', name: 'out-of-phase-write', expect: { status: 'blocked', reason: 'out_of_phase_write' } },
];

/** 校验夹具结果语义，避免“判决字段对了但断言实际是空转”的假通过混入。 */
function validateScenario(result, scenario) {
  const issues = [];
  const expect = scenario.expect ?? {};
  if (expect.status && result.status !== expect.status) {
    issues.push(`status 应为 ${expect.status}，实际 ${result.status}`);
  }
  const reason = result.blockers[0]?.reason_code ?? result.primary_blocker?.reason_code;
  if (expect.reason && reason !== expect.reason) {
    issues.push(`reason_code 应为 ${expect.reason}，实际 ${reason ?? '-'}`);
  }
  if (expect.primaryCategory) {
    const primary = result.primary_blocker;
    if (!primary || primary.category !== expect.primaryCategory) {
      issues.push(`primary_blocker.category 应为 ${expect.primaryCategory}，实际 ${primary?.category ?? '-'}`);
    }
    if (result.summary?.blocked_by_category?.data !== 1) {
      issues.push(`blocked_by_category.data 应为 1，实际 ${JSON.stringify(result.summary?.blocked_by_category)}`);
    }
  }
  if (expect.unknownCount !== undefined) {
    for (const id of ['s1-asc', 's2-desc', 's3-asc']) {
      const step = result.steps.find((item) => item.id === id);
      const unknowns = step?.readback?.unknowns;
      if (!unknowns || unknowns.count !== expect.unknownCount) {
        issues.push(`${id} 未知档条数应为 ${expect.unknownCount}，实际 ${unknowns?.count ?? '-'}`);
      }
      if (!step?.readback?.aria_sort) {
        issues.push(`${id} 未记录 aria_sort`);
      }
      if (!step?.readback?.url_sort_params?.sortField) {
        issues.push(`${id} 未记录 URL 排序参数`);
      }
    }
  }
  if (scenario.case.startsWith('tc-01')) {
    const step = result.steps.find((item) => item.id === 's1-default');
    if (!step?.readback?.aria_sort || !step?.readback?.url_sort_params?.sortField) {
      issues.push('tc-01 S1 未记录排序证据（aria-sort / URL 排序参数）');
    }
  }
  if (expect.iconKnownRowsMin !== undefined || expect.iconUnknownRows !== undefined) {
    const step = result.steps.find((item) => item.id === 'icon-segments');
    const readback = step?.readback;
    if (!readback) {
      issues.push('icon-segments 步骤缺少 readback');
    } else {
      if ((readback.known_rows ?? 0) < (expect.iconKnownRowsMin ?? 0)) {
        issues.push(`icon-segments 已知档行数应 ≥ ${expect.iconKnownRowsMin}，实际 ${readback.known_rows}`);
      }
      if (expect.iconUnknownRows !== undefined && (readback.unknown_rows?.length ?? 0) !== expect.iconUnknownRows) {
        issues.push(`icon-segments 未知档行数应为 ${expect.iconUnknownRows}，实际 ${readback.unknown_rows?.length ?? 0}`);
      }
      if ((readback.missing_tiers ?? []).length > 0) {
        issues.push(`icon-segments 缺少档位：${readback.missing_tiers.join('/')}`);
      }
      const emptyLabels = (readback.rows ?? []).filter((row) => !row.label).length;
      if (emptyLabels > 0) {
        issues.push(`icon-segments 仍有 ${emptyLabels} 行档位文案为空`);
      }
    }
  }
  for (const check of expect.rowSetChecks ?? []) {
    const step = result.steps.find((item) => item.id === check.step);
    const readback = step?.readback;
    if (!readback) {
      issues.push(`${check.step} 步骤缺少 readback`);
      continue;
    }
    if (readback.row_count !== check.rowCount) {
      issues.push(`${check.step} row_count 应为 ${check.rowCount}，实际 ${readback.row_count}`);
    }
    if (readback.pages !== check.pages) {
      issues.push(`${check.step} pages 应为 ${check.pages}，实际 ${readback.pages}`);
    }
    if (JSON.stringify(readback.rows_per_page) !== JSON.stringify(check.rowsPerPage)) {
      issues.push(`${check.step} rows_per_page 应为 ${JSON.stringify(check.rowsPerPage)}，实际 ${JSON.stringify(readback.rows_per_page)}`);
    }
    if (readback.total_observed !== check.totalObserved) {
      issues.push(`${check.step} total_observed 应为 ${check.totalObserved}，实际 ${readback.total_observed}`);
    }
  }
  if (expect.failedAssertionKind) {
    const failed = result.steps
      .flatMap((step) => step.assertions ?? [])
      .filter((assertion) => !assertion.passed);
    if (!failed.some((assertion) => assertion.kind === expect.failedAssertionKind)) {
      issues.push(`未找到失败的断言 ${expect.failedAssertionKind}（实际：${failed.map((a) => a.kind).join(', ') || '无'}）`);
    }
  }
  return issues;
}

function patchPolicy(projectDir, allowReset) {
  if (!allowReset) {
    return;
  }
  const file = path.join(projectDir, 'project.yaml');
  const text = fs.readFileSync(file, 'utf8');
  fs.writeFileSync(
    file,
    text.replace(/^ {4}- 重置\n/m, '').replace(/^ {4}- 清空\n/m, ''),
    'utf8',
  );
}

async function runOne(stub, baseUrl, scenario) {
  const workRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'r3-fixture-'));
  const cwd = path.join(workRoot, 'work');
  const home = path.join(workRoot, 'home');
  fs.mkdirSync(cwd, { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  const created = initProject({ name: 'r3cases', cwd, home, baseUrl });
  patchPolicy(created.project.dir, scenario.allowReset === true);

  stub.setVariant(scenario.variant ?? '');
  const project = loadProject(created.project.dir);
  const caseFile = path.join(caseDir, scenario.case);
  const definition = loadCaseFile(caseFile);
  const runId = `r3-fixture-${scenario.case.replace(/\.yaml$/, '').replace(/[^a-z0-9]+/gi, '-')}-${scenario.name}`;
  const runDir = path.join(project.dir, 'iterations', '2026-12', 'runs', runId);
  const evidenceDir = path.join(runDir, 'evidence');
  ensureDir(evidenceDir);
  const audit = new AuditLog(project, runId);
  const session = await openSession(project, {
    runId,
    audit,
    timeoutMs: 20_000,
    evidenceDir,
    runDir,
    capture: effectiveCaseCapture(project, definition),
    env: scenario.env ?? {},
  });
  try {
    const driver = new PlaywrightCaseDriver(
      session,
      project,
      baseUrl,
      audit,
      scenario.env ?? {},
    );
    const result = await runCase({
      project,
      definition,
      caseFile: `cases/confirmed/${scenario.case}`,
      driver,
      runId,
      env: scenario.env ?? {},
    });
    const artifacts = writeRunArtifacts(project, runDir, result);
    const targetDir = path.join(outputDir, definition.id);
    ensureDir(targetDir);
    const target = path.join(targetDir, `${scenario.name}.result.json`);
    fs.copyFileSync(artifacts.resultFile, target);
    const summary = result.summary;
    const reason = result.blockers[0]?.reason_code ?? '-';
    console.log(
      `${definition.id.padEnd(32)} ${scenario.name.padEnd(20)} ${result.status.padEnd(8)} ${reason} (${summary.passed}/${summary.total})`,
    );
    const issues = validateScenario(result, scenario);
    if (issues.length > 0) {
      throw new Error(`${definition.id}/${scenario.name} 语义校验失败：${issues.join('；')}`);
    }
    return { id: definition.id, name: scenario.name, status: result.status, reason };
  } finally {
    await session.close();
    fs.rmSync(workRoot, { recursive: true, force: true });
  }
}

async function main() {
  const stub = createStubServer(0);
  const port = await stub.listen();
  const baseUrl = `http://127.0.0.1:${port}`;
  const manifest = [];
  try {
    for (const scenario of scenarios) {
      manifest.push(await runOne(stub, baseUrl, scenario));
    }
  } finally {
    await stub.close();
  }
  fs.writeFileSync(
    path.join(outputDir, 'MANIFEST.json'),
    `${JSON.stringify({ generated_at: new Date().toISOString(), base_url: baseUrl, runs: manifest }, null, 2)}\n`,
    'utf8',
  );
  console.log(`\n夹具结果已写入 ${path.relative(root, outputDir)}`);
}

main().catch((error) => {
  console.error(`夹具生成失败：${error.stack ?? error.message}`);
  process.exit(1);
});