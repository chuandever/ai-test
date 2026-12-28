import fs from 'node:fs';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { judgeCase } from '../../../src/judge/verdictEngine.js';
import { readTaskWithPaths, runTaskStart, type OrchestratorDeps } from '../../../src/orchestrator/index.js';
import type { Verdict } from '../../../src/contracts/types.js';
import type { RunResult } from '../../../src/types.js';
import { cleanup, createTestProject, FakeCaseDriver } from '../../helpers.js';
import {
  NOW,
  bundle,
  caseDef,
  quickAdapter,
  stageHandlers,
  writeBundleFile,
} from './helpers.js';

const roots: string[] = [];

afterEach(() => {
  while (roots.length > 0) {
    cleanup(roots.pop() as string);
  }
});

const SCREENSHOT_RELATIVE_PATH = 'iterations/run/screenshots/shot.png';

function screenshotCase() {
  return caseDef('tc-shot', {
    expected_items: [
      {
        id: 'ei-1',
        description: '页面可见且截图证据存在',
        criterion: 'machine',
        source: { kind: 'requirement', ref: 'AC-1' },
        evidence_type: ['dom', 'screenshot'],
        step_ids: ['s-check'],
        acceptance_criterion_ids: ['AC-1'],
      },
    ],
    evidence_plan: {
      items: [
        {
          evidence_id: 'ev-dom',
          type: 'dom',
          step_id: 's-check',
          expected_item_ids: ['ei-1'],
          purpose: '页面可见',
          required: true,
        },
        {
          evidence_id: 'ev-shot',
          type: 'screenshot',
          step_id: 's-shot',
          expected_item_ids: ['ei-1'],
          purpose: '失败截图证据',
          required: true,
        },
      ],
      min_completeness: 0.95,
    },
    steps: [
      {
        id: 's-shot',
        action: 'screenshot',
        name: 'shot',
        covers: ['ei-1'],
        evidence: { types: ['screenshot'], on: 'always' },
      },
      {
        id: 's-check',
        action: 'expect_visible',
        selector: '#ok',
        covers: ['ei-1'],
        timeout_ms: 0,
        evidence: { types: ['dom'], on: 'always' },
      },
    ],
  });
}

describe('orchestrator/engine judge 证据路径按项目目录解析', () => {
  it('cwd≠项目目录时 judge 阶段可解析相对 screenshot 证据，与 direct judge 一致', async () => {
    const project = createTestProject({ baseUrl: 'http://127.0.0.1:4173' });
    roots.push(path.dirname(path.dirname(project.dir)));
    expect(path.resolve(process.cwd())).not.toBe(path.resolve(project.dir));
    const screenshotFile = path.join(project.dir, SCREENSHOT_RELATIVE_PATH);
    fs.mkdirSync(path.dirname(screenshotFile), { recursive: true });
    fs.writeFileSync(screenshotFile, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));

    const definition = screenshotCase();
    const bundleFile = writeBundleFile(
      project.dir,
      bundle({}, { task_id: 'task-judge-project-dir', autonomy_level: 'L2' }),
      'judge-project-dir.yaml',
    );
    const deps: OrchestratorDeps = {
      stages: stageHandlers({ cases: [definition] }),
      driver: new FakeCaseDriver({ queries: { '#ok': { visible: true, text: 'ok', count: 1 } } }),
      adapter: quickAdapter(),
      now: () => NOW,
    };

    const outcome = await runTaskStart({ project, bundlePath: bundleFile }, deps);
    expect(outcome.state).toBe('COMPLETED');
    const { paths } = readTaskWithPaths(project.dir, 'task-judge-project-dir');
    const verdict = JSON.parse(
      fs.readFileSync(path.join(paths.verdicts, 'tc-shot.json'), 'utf8'),
    ) as Verdict;
    expect(verdict.status).toBe('pass');
    expect(verdict.evidence_gate).toMatchObject({
      passed: true,
      required: 2,
      present: 2,
      gaps: [],
    });

    const runDirs = fs.readdirSync(paths.runs).filter((name) => {
      const candidate = path.join(paths.runs, name, 'result.json');
      return fs.existsSync(candidate);
    });
    expect(runDirs.length).toBeGreaterThan(0);
    const run = JSON.parse(
      fs.readFileSync(path.join(paths.runs, runDirs[0]!, 'result.json'), 'utf8'),
    ) as RunResult;
    const direct = judgeCase({
      taskId: 'task-judge-project-dir',
      caseDefinition: definition as unknown as Parameters<typeof judgeCase>[0]['caseDefinition'],
      run,
      projectDir: project.dir,
    });
    expect(direct.status).toBe(verdict.status);
    expect(direct.evidence_gate).toMatchObject({
      passed: verdict.evidence_gate.passed,
      required: verdict.evidence_gate.required,
      present: verdict.evidence_gate.present,
    });

    const withoutProjectDir = judgeCase({
      taskId: 'task-judge-project-dir',
      caseDefinition: definition as unknown as Parameters<typeof judgeCase>[0]['caseDefinition'],
      run,
    });
    expect(withoutProjectDir.status).not.toBe('pass');
    expect(withoutProjectDir.evidence_gate.gaps).toContain('missing:ev-shot:screenshot');
  });
});
