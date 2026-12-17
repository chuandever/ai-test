import path from 'node:path';

import { appendJsonLine, ensureDir, nowIso, readJsonLines } from './fsx.js';
import { redactDeep, redactUrl } from './redact.js';
import type { AuditEvent, LoadedProject } from '../types.js';

export type AuditInput = Omit<AuditEvent, 'ts' | 'run_id'>;

export class AuditLog {
  readonly runId: string;
  readonly globalFile: string;
  readonly runFile: string;
  readonly events: AuditEvent[] = [];

  constructor(project: LoadedProject, runId: string, runDir?: string) {
    this.runId = runId;
    this.globalFile = path.join(project.dir, 'knowledge', 'audit', 'events.jsonl');
    this.runFile = runDir ? path.join(runDir, 'audit.jsonl') : this.globalFile;
  }

  record(input: AuditInput): AuditEvent {
    const safe = redactDeep(input);
    const event: AuditEvent = {
      ...safe,
      url: safe.url ? redactUrl(safe.url) : undefined,
      ts: nowIso(),
      run_id: this.runId,
    };
    this.events.push(event);
    appendJsonLine(this.globalFile, event);
    if (this.runFile !== this.globalFile) {
      appendJsonLine(this.runFile, event);
    }
    return event;
  }

  count(effect: AuditEvent['effect'], decision: AuditEvent['decision']): number {
    return this.events.filter((event) => event.effect === effect && event.decision === decision).length;
  }

  denied(): AuditEvent[] {
    return this.events.filter((event) => event.decision === 'deny');
  }
}

export function createRunDirectory(
  project: LoadedProject,
  month: string,
  runId: string,
): { runDir: string; evidenceDir: string } {
  const runDir = path.join(project.dir, 'iterations', month, 'runs', runId);
  const evidenceDir = path.join(runDir, 'screenshots');
  ensureDir(runDir);
  ensureDir(evidenceDir);
  return { runDir, evidenceDir };
}

export function readProjectAudit(project: LoadedProject): AuditEvent[] {
  return readJsonLines<AuditEvent>(path.join(project.dir, 'knowledge', 'audit', 'events.jsonl'));
}