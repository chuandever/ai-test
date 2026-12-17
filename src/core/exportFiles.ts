import { execFileSync } from 'node:child_process';
import path from 'node:path';

import { walkFiles, type WalkedFile } from './fsx.js';

const CREDENTIAL_SEGMENTS = new Set(['.ssh', '.aws', '.gnupg']);
const CREDENTIAL_NAMES = new Set([
  '.env',
  '.npmrc',
  '.pypirc',
  '.netrc',
  '.git-credentials',
  '.htpasswd',
  '.pgpass',
]);

export function isLocalCredentialPath(relative: string): boolean {
  const segments = relative.replace(/\\/g, '/').split('/').filter(Boolean);
  const base = segments[segments.length - 1] ?? '';
  if (segments.some((segment) => CREDENTIAL_SEGMENTS.has(segment))) {
    return true;
  }
  if (CREDENTIAL_NAMES.has(base)) {
    return true;
  }
  if (/^\.env\.(example|sample|template)$/i.test(base)) {
    return false;
  }
  return base.startsWith('.env.') || base.endsWith('.local');
}

export function listGitVisibleFiles(root: string): Set<string> | undefined {
  try {
    const output = execFileSync(
      'git',
      ['ls-files', '--cached', '--others', '--exclude-standard', '-z'],
      {
        cwd: root,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 30_000,
      },
    );
    return new Set(
      output
        .split('\0')
        .filter(Boolean)
        .map((item) => item.split(path.sep).join('/')),
    );
  } catch {
    return undefined;
  }
}

export interface CollectExportOptions {
  excludedDirs?: Set<string>;
  excludedPrefixes?: string[];
  excludedNames?: Set<string>;
  exclude?: (relative: string) => boolean;
  useGitIgnore?: boolean;
  /** 覆盖默认的忽略扩展名；传空数组表示不按扩展名过滤（源码包需要随附已提交的证据截图）。 */
  ignoreExtensions?: string[];
  maxFileSize?: number;
}

export function collectExportFiles(
  root: string,
  options: CollectExportOptions = {},
): WalkedFile[] {
  const gitVisible =
    options.useGitIgnore === false ? undefined : listGitVisibleFiles(root);
  return walkFiles(root, {
    ...(options.excludedDirs ? { ignoreDirs: [...options.excludedDirs] } : {}),
    ...(options.ignoreExtensions ? { ignoreExtensions: options.ignoreExtensions } : {}),
    ...(options.maxFileSize !== undefined ? { maxFileSize: options.maxFileSize } : {}),
  }).filter((file) => {
    const relative = file.relative;
    if (isLocalCredentialPath(relative)) {
      return false;
    }
    if (options.excludedNames?.has(path.basename(relative))) {
      return false;
    }
    if (
      options.excludedPrefixes?.some(
        (prefix) => relative === prefix || relative.startsWith(`${prefix}/`),
      )
    ) {
      return false;
    }
    if (options.exclude?.(relative)) {
      return false;
    }
    if (gitVisible && !gitVisible.has(relative)) {
      return false;
    }
    return true;
  });
}
