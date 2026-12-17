import os from 'node:os';
import path from 'node:path';

import { ensureDir } from './fsx.js';

export function resolveHome(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env.AITEST_HOME?.trim();
  if (configured) {
    return path.resolve(configured);
  }
  return path.join(os.homedir(), '.aitest');
}

export function ensureHome(home: string): void {
  ensureDir(home);
  ensureDir(path.join(home, 'cache'));
  ensureDir(path.join(home, 'tmp'));
}

export function registryFile(home: string): string {
  return path.join(home, 'registry.json');
}

export function cacheDirFor(home: string, projectName: string, sourceName: string): string {
  return path.join(home, 'cache', projectName, sourceName);
}

export function tempDirFor(home: string, label: string): string {
  return path.join(home, 'tmp', label);
}