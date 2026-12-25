import path from 'node:path';
import type { Command } from 'commander';

import { ensureHome, resolveHome } from '../core/config.js';
import { resolveProject } from '../core/project.js';
import { redactDeep, redactUrlInText } from '../core/redact.js';
import type { LoadedProject } from '../types.js';
import type { OrchestratorDeps } from '../orchestrator/engine.js';

export interface CliContext {
  cwd: string;
  home: string;
  env: NodeJS.ProcessEnv;
  out: (line?: string) => void;
  err: (line?: string) => void;
  exitCode: number;
  /** 测试与集成入口：覆盖编排阶段处理器/驱动/Brain 适配器。 */
  orchestrator?: OrchestratorDeps;
}

export interface CliContextOverrides {
  cwd?: string;
  home?: string;
  env?: NodeJS.ProcessEnv;
  out?: (line?: string) => void;
  err?: (line?: string) => void;
  orchestrator?: OrchestratorDeps;
}

export function createContext(overrides: CliContextOverrides = {}): CliContext {
  const env = overrides.env ?? process.env;
  const home = path.resolve(overrides.home ?? resolveHome(env));
  ensureHome(home);
  return {
    cwd: path.resolve(overrides.cwd ?? process.cwd()),
    home,
    env,
    out: overrides.out ?? ((line?: string) => console.log(line ?? '')),
    err: overrides.err ?? ((line?: string) => console.error(line ?? '')),
    exitCode: 0,
    ...(overrides.orchestrator ? { orchestrator: overrides.orchestrator } : {}),
  };
}

export interface GlobalOptions {
  json: boolean;
  project?: string;
}

export function globalsOf(command: Command): GlobalOptions {
  const raw = command.optsWithGlobals() as Record<string, unknown>;
  return {
    json: raw.json === true,
    project: typeof raw.project === 'string' ? raw.project : undefined,
  };
}

export function jsonMode(command: Command): boolean {
  return globalsOf(command).json;
}

export function projectOf(context: CliContext, command: Command): LoadedProject {
  const globals = globalsOf(command);
  return resolveProject({
    cwd: context.cwd,
    home: context.home,
    projectOption: globals.project,
  });
}

export function emit(
  context: CliContext,
  json: boolean,
  humanLines: string[],
  jsonValue: unknown,
): void {
  if (json) {
    context.out(JSON.stringify(redactDeep(jsonValue), null, 2));
    return;
  }
  for (const line of humanLines) {
    context.out(redactUrlInText(line));
  }
}

export function relativeToProject(project: LoadedProject, file: string): string {
  const resolved = path.resolve(file);
  const relative = path.relative(project.dir, resolved);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    return file;
  }
  return relative.split(path.sep).join('/');
}

export function exitCodeForRunStatus(status: string): number {
  if (status === 'blocked') {
    return 3;
  }
  if (status === 'failed') {
    return 1;
  }
  return 0;
}