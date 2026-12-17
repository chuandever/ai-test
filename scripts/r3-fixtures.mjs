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
  { case: 'tc-01-aging-sort.yaml', name: 'default' },
  { case: 'tc-03-confidence-sort.yaml', name: 'default' },
  { case: 'tc-04-confidence-icons.yaml', name: 'all-tiers' },
  { case: 'tc-04-confidence-icons.yaml', name: 'missing-tier', variant: 'tiers=2' },
  { case: 'tc-05-aging-vs-asset-model.yaml', name: 'capability-missing' },
  { case: 'tc-06-manufacturer-filter.yaml', name: 'positive' },
  { case: 'tc-06-manufacturer-filter.yaml', name: 'single-vendor', variant: 'vendors=single' },
  { case: 'tc-07-manufacturer-model-filter.yaml', name: 'positive' },
  { case: 'tc-07-manufacturer-model-filter.yaml', name: 'single-model', variant: 'models=single' },
  { case: 'tc-08-asset-manufacturer-filter.yaml', name: 'positive' },
  { case: 'tc-08-asset-manufacturer-filter.yaml', name: 'single-vendor', variant: 'vendors=single' },
  { case: 'tc-09-manufacturer-crud.yaml', name: 'out-of-phase-write' },
  { case: 'tc-10-filter-reset.yaml', name: 'reset-blocked' },
  { case: 'tc-10-filter-reset.yaml', name: 'reset-allowed', allowReset: true },
  { case: 'tc-11-correction-button.yaml', name: 'default' },
  { case: 'tc-12-theme-color.yaml', name: 'out-of-phase-write' },
  { case: 'tc-14-correction-plus10.yaml', name: 'out-of-phase-write' },
  { case: 'tc-15-correction-minus10.yaml', name: 'out-of-phase-write' },
  { case: 'tc-16-cancel-correction.yaml', name: 'capability-missing' },
  { case: 'tc-17-correction-input.yaml', name: 'default', env: { AITEST_USER: 'demo', AITEST_PASS: 'demo123' } },
  { case: 'tc-18-over-limit.yaml', name: 'out-of-phase-write' },
  { case: 'tc-19-health-report.yaml', name: 'out-of-phase-write' },
];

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