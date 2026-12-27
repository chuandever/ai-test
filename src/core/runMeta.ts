import { sha256Text } from './fsx.js';
import { listSourceRecords } from './sources.js';
import { toolBuildInfo } from './buildInfo.js';
import { TOOL_VERSION } from './version.js';
import type { LoadedProject, ResourceHashInfo, RunVersionInfo } from '../types.js';

export interface EnvironmentMeta {
  id: string;
  base_url: string;
}

export function environmentMeta(project: LoadedProject): EnvironmentMeta | null {
  const environment = project.data.environments[0];
  if (!environment || !environment.base_url) {
    return null;
  }
  return { id: environment.id, base_url: environment.base_url };
}

function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => stableValue(item));
  }
  if (value && typeof value === 'object') {
    const result: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      result[key] = stableValue((value as Record<string, unknown>)[key]);
    }
    return result;
  }
  return value;
}

export function computeResourceHash(canonical: unknown): ResourceHashInfo {
  const value = sha256Text(JSON.stringify(stableValue(canonical)));
  return {
    algorithm: 'sha256',
    scope: 'snapshot+requests',
    value: value.length > 0 ? value : null,
  };
}

export function versionMeta(project: LoadedProject): RunVersionInfo {
  let sources: Array<{ name: string; commit: string | null }> = [];
  try {
    sources = listSourceRecords(project).map((source) => ({
      name: source.name,
      commit: source.commit ?? null,
    }));
  } catch {
    sources = [];
  }
  return {
    tool: TOOL_VERSION,
    sources,
    environment: project.data.environments[0]?.base_url ?? null,
    tool_build: toolBuildInfo(),
  };
}

