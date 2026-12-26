import {
  createWritePlanExecutionFactory,
  type WritePlanRuntimeOptions,
} from '../execute/writePlanRuntime.js';
import { createWriteCleanupHandler } from '../execute/writeCleanup.js';
import type { OrchestratorDeps } from '../orchestrator/engine.js';
import type { LoadedProject } from '../types.js';

export interface WriteExecutionDepsOptions {
  project: LoadedProject;
  base?: OrchestratorDeps;
  taskId?: string;
  env?: NodeJS.ProcessEnv;
  now?: () => Date;
  sessionFactory?: WritePlanRuntimeOptions['sessionFactory'];
}

export interface WriteExecutionDeps {
  deps: OrchestratorDeps;
  dispose: () => Promise<void>;
}

/**
 * 组装任务与评估共享的写执行依赖：`writePlanFor` 生产工厂与 `cleanupPendingWrite` 清理执行器。
 * 已注入的依赖保持原样，只补齐缺失项。
 */
export function buildWriteExecutionDeps(options: WriteExecutionDepsOptions): WriteExecutionDeps {
  const base = options.base ?? {};
  const disposers: Array<() => Promise<void>> = [];
  const deps: OrchestratorDeps = { ...base };
  if (!deps.cleanupPendingWrite) {
    const cleanup = createWriteCleanupHandler({
      project: options.project,
      ...(options.taskId ? { taskId: options.taskId } : {}),
      env: options.env,
    });
    deps.cleanupPendingWrite = cleanup.handler;
    disposers.push(() => cleanup.close());
  }
  if (!deps.writePlanFor) {
    deps.writePlanFor = createWritePlanExecutionFactory({
      project: options.project,
      ...(options.taskId ? { taskId: options.taskId } : {}),
      env: options.env,
      ...(options.now ? { now: options.now } : {}),
      ...(options.sessionFactory ? { sessionFactory: options.sessionFactory } : {}),
    });
  }
  return {
    deps,
    dispose: async () => {
      for (const dispose of disposers) {
        try {
          await dispose();
        } catch {
          // 释放失败不覆盖命令结果，残余资源由进程回收。
        }
      }
    },
  };
}
