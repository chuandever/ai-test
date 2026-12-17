import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { AuditLog, createRunDirectory, readProjectAudit } from '../../src/core/audit.js';
import { cleanup, createTestProject } from '../helpers.js';

const dirs: string[] = [];
function setup() {
  const project = createTestProject();
  dirs.push(path.dirname(path.dirname(project.dir)));
  return project;
}

afterEach(() => {
  while (dirs.length > 0) {
    cleanup(dirs.pop() as string);
  }
});

describe('audit', () => {
  it('同时写入全局与本次运行的审计文件', () => {
    const project = setup();
    const { runDir } = createRunDirectory(project, '2026-01', 'run-1');
    const audit = new AuditLog(project, 'run-1', runDir);
    audit.record({
      kind: 'explore',
      action: 'http',
      effect: 'read',
      decision: 'allow',
      method: 'GET',
      url: 'http://demo.test',
    });
    audit.record({
      kind: 'case',
      action: 'http',
      effect: 'write',
      decision: 'deny',
      method: 'DELETE',
      url: 'http://demo.test/api/1',
      reason: '未声明只读',
    });

    expect(audit.count('read', 'allow')).toBe(1);
    expect(audit.count('write', 'deny')).toBe(1);
    expect(audit.denied()).toHaveLength(1);
    expect(audit.events).toHaveLength(2);

    const runFile = path.join(runDir, 'audit.jsonl');
    expect(fs.readFileSync(runFile, 'utf8').trim().split('\n')).toHaveLength(2);
    expect(readProjectAudit(project)).toHaveLength(2);
    expect(readProjectAudit(project)[0]?.run_id).toBe('run-1');
  });

  it('没有运行目录时只写全局审计', () => {
    const project = setup();
    const audit = new AuditLog(project, 'run-1');
    audit.record({ kind: 'login', action: 'start', effect: 'session', decision: 'allow' });
    expect(audit.runFile).toBe(audit.globalFile);
    expect(readProjectAudit(project)).toHaveLength(1);
  });
});