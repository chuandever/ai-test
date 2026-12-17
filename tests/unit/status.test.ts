import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { KnowledgeStore } from '../../src/core/kb.js';
import { writeRunArtifacts } from '../../src/core/report.js';
import { addSource } from '../../src/core/sources.js';
import { buildProjectStatus } from '../../src/core/status.js';
import type { RunResult } from '../../src/types.js';
import { cleanup, createTestProject, tempDir } from '../helpers.js';

const dirs: string[] = [];
function setup() {
  const project = createTestProject({ baseUrl: 'http://demo.test' });
  dirs.push(path.dirname(path.dirname(project.dir)));
  return project;
}

afterEach(() => {
  while (dirs.length > 0) {
    cleanup(dirs.pop() as string);
  }
});

describe('project status', () => {
  it('汇总环境、登录、知识、问题与最近运行', () => {
    const project = setup();
    project.data.auth.enabled = true;
    project.data.auth.username_ref = 'env:U';
    project.data.auth.password_ref = 'env:P';
    const stateDir = path.join(project.dir, 'knowledge', 'state');
    fs.mkdirSync(stateDir, { recursive: true });
    fs.writeFileSync(path.join(stateDir, 'demo.test.json'), '{}');

    const store = new KnowledgeStore(project);
    store.upsert({ type: 'page', title: '页面' });
    store.upsert({ type: 'rule', title: '规则' });
    store.confirm(store.list({ type: 'rule' })[0]?.id as string);

    const src = tempDir();
    dirs.push(src);
    fs.writeFileSync(path.join(src, 'package.json'), '{}');
    const home = path.join(path.dirname(path.dirname(project.dir)), 'home');
    addSource(project, { kind: 'local', locator: src, name: 'app' }, { home, cwd: src });

    const run: RunResult = {
      run_id: 'run-1',
      kind: 'case',
      project: 'demo',
      started_at: '2026-01-01T00:00:00.000Z',
      finished_at: '2026-01-01T00:00:01.000Z',
      status: 'passed',
      summary: { total: 1, passed: 1, failed: 0, blocked: 0 },
      steps: [],
      blockers: [],
      evidence_dir: '',
      audit_file: '',
    };
    writeRunArtifacts(
      project,
      path.join(project.dir, 'iterations', '2026-01', 'runs', 'run-1'),
      run,
    );

    const status = buildProjectStatus(project);
    expect(status.name).toBe('demo');
    expect(status.base_url).toBe('http://demo.test');
    expect(status.auth.enabled).toBe(true);
    expect(status.auth.has_credentials).toBe(true);
    expect(status.auth.state_exists).toBe(true);
    expect(status.auth.state_file).toBe('knowledge/state/demo.test.json');
    expect(status.sources[0]?.name).toBe('app');
    expect(status.knowledge.total).toBe(2);
    expect(status.knowledge.by_status.confirmed).toBe(1);
    expect(status.questions.answered).toBe(0);
    expect(status.last_run?.run_id).toBe('run-1');

    project.data.environments = [];
    const empty = buildProjectStatus(project);
    expect(empty.base_url).toBeUndefined();
    expect(empty.auth.state_file).toBeUndefined();
    expect(empty.questions.open.length).toBeGreaterThan(0);
  });
});