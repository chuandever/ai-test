import fs from 'node:fs';
import path from 'node:path';

import { storageStatePath } from '../core/browser.js';
import { exists } from '../core/fsx.js';
import type { LoadedProject } from '../types.js';

export interface StorageStateBaseline {
  path: string;
  content: Buffer | null;
}

/**
 * 记录任务执行前的登录态快照：任务内每个用例结束后恢复到该基线，
 * 避免单个用例的登录动作污染后续用例或其他任务；不改变显式 `aitest login`
 * 的会话复用语义（基线文件存在时每个用例仍会加载它）。
 */
export function captureStorageStateBaseline(
  project: LoadedProject,
  baseUrl: string,
): StorageStateBaseline {
  const host = new URL(baseUrl).hostname;
  const file = storageStatePath(project, host);
  return {
    path: file,
    content: exists(file) ? fs.readFileSync(file) : null,
  };
}

/** 将登录态文件恢复为基线：基线不存在时删除任务运行期间新写入的状态。 */
export function restoreStorageStateBaseline(baseline: StorageStateBaseline): void {
  try {
    if (baseline.content === null) {
      if (exists(baseline.path)) {
        fs.rmSync(baseline.path, { force: true });
      }
      return;
    }
    fs.mkdirSync(path.dirname(baseline.path), { recursive: true });
    fs.writeFileSync(baseline.path, baseline.content, { mode: 0o600 });
  } catch {
    // 状态恢复失败不阻断用例执行；后续用例仍按磁盘实际状态加载。
  }
}
