import path from 'node:path';

import { exists, safeSegment } from './fsx.js';
import { KnowledgeStore } from './kb.js';
import { listRuns } from './report.js';
import { listSourceRecords } from './sources.js';
import type { LoadedProject, RunStatus } from '../types.js';

export interface ProjectStatusView {
  name: string;
  description: string;
  path: string;
  state: string;
  base_url?: string;
  environments: Array<{ id: string; base_url: string; allowed_hosts: string[] }>;
  auth: {
    enabled: boolean;
    login_path: string;
    has_credentials: boolean;
    state_file?: string;
    state_exists: boolean;
  };
  sources: Array<{
    name: string;
    kind: string;
    locator: string;
    commit?: string;
    indexed_at?: string;
    stack: string[];
  }>;
  knowledge: {
    total: number;
    by_type: Record<string, number>;
    by_status: Record<string, number>;
  };
  questions: {
    open: Array<{ id: string; topic: string; question: string; blocking: boolean }>;
    answered: number;
  };
  write_policy: {
    status: string;
    allowed_ops: string[];
  };
  last_run?: {
    run_id: string;
    kind: string;
    status: RunStatus;
    started_at: string;
  };
}

export function buildProjectStatus(project: LoadedProject): ProjectStatusView {
  const store = new KnowledgeStore(project);
  const counts = store.counts();
  const statusCounts = store.statusCounts();
  const total = Object.values(counts).reduce((sum, value) => sum + value, 0);
  const environments = project.data.environments.map((environment) => ({
    id: environment.id,
    base_url: environment.base_url,
    allowed_hosts: environment.allowed_hosts,
  }));

  let stateFile: string | undefined;
  let stateExists = false;
  const environment = project.data.environments[0];
  if (environment?.base_url) {
    try {
      const host = new URL(environment.base_url).hostname;
      stateFile = path.resolve(
        project.dir,
        project.data.auth.storage_state_dir || 'knowledge/state',
        `${safeSegment(host)}.json`,
      );
      stateExists = exists(stateFile);
    } catch {
      stateFile = undefined;
    }
  }

  const runs = listRuns(project);
  const latest = runs[0];
  return {
    name: project.data.identity.name,
    description: project.data.identity.description,
    path: project.dir,
    state: project.data.status,
    base_url: environment?.base_url,
    environments,
    auth: {
      enabled: project.data.auth.enabled,
      login_path: project.data.auth.login_path,
      has_credentials: Boolean(project.data.auth.username_ref && project.data.auth.password_ref),
      state_file: stateFile ? path.relative(project.dir, stateFile).split(path.sep).join('/') : undefined,
      state_exists: stateExists,
    },
    sources: listSourceRecords(project).map((source) => ({
      name: source.name,
      kind: source.kind,
      locator: source.locator,
      commit: source.commit,
      indexed_at: source.last_indexed_at,
      stack: source.stack,
    })),
    knowledge: {
      total,
      by_type: counts,
      by_status: statusCounts,
    },
    questions: {
      open: project.data.questions.open.map((question) => ({
        id: question.id,
        topic: question.topic,
        question: question.question,
        blocking: question.blocking,
      })),
      answered: project.data.questions.answered.length,
    },
    write_policy: {
      status: project.data.write_policy.status,
      allowed_ops: project.data.write_policy.allowed_ops,
    },
    last_run: latest
      ? {
          run_id: latest.run_id,
          kind: latest.kind,
          status: latest.status,
          started_at: latest.started_at,
        }
      : undefined,
  };
}