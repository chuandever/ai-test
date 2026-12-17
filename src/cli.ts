#!/usr/bin/env node
/* v8 ignore start -- 进程入口只转发参数与退出码，命令逻辑由 tests 中的 runCli 覆盖 */
import { runCli } from './commands/index.js';

const exitCode = await runCli(process.argv.slice(2));
if (exitCode !== 0) {
  process.exitCode = exitCode;
}
/* v8 ignore stop */