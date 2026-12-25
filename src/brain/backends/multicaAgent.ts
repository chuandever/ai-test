import { spawn } from 'node:child_process';

import { previewSafe } from '../../core/redact.js';
import { V1Error } from '../../contracts/errors.js';
import {
  defaultReasonCodeForErrorCode,
  isErrorCode,
  type ErrorCodeV1,
  type ReasonCode,
} from '../../contracts/errorRegistry.js';
import { BrainTransportError, RETRYABLE_BRAIN_CODES } from '../retry.js';
import { createEngine, type BrainEngineOptions, type BrainTransport } from '../adapter.js';
import type {
  BrainAdapter,
  BrainBackendInfo,
  BrainInvokeOptions,
  BrainRequest,
  BrainResponse,
} from '../../contracts/types.js';

const MAX_OUTPUT_BYTES = 32 * 1024 * 1024;

export interface MulticaAgentBridgeAdapterOptions extends BrainEngineOptions {
  agentId: string;
  command?: string | string[];
  args?: string[];
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  model?: string | null;
  promptVersion?: string;
}

interface ResolvedBridgeCommand {
  command: string;
  args: string[];
}

export function resolveBridgeCommand(
  command: string | string[] | undefined,
  args: string[] | undefined,
): ResolvedBridgeCommand {
  const extra = args ?? [];
  if (Array.isArray(command)) {
    if (command.length === 0 || command[0].trim() === '') {
      throw new V1Error('CONFIG_MISSING_INPUT', 'multica-agent 桥接命令未配置', {
        reasonCode: 'brain_config_missing',
      });
    }
    return { command: command[0], args: [...command.slice(1), ...extra] };
  }
  const resolved = command ?? process.env.AITEST_BRAIN_BRIDGE_CMD ?? 'multica';
  if (resolved.trim() === '') {
    throw new V1Error('CONFIG_MISSING_INPUT', 'multica-agent 桥接命令未配置', {
      reasonCode: 'brain_config_missing',
    });
  }
  return { command: resolved, args: extra };
}

interface BridgeErrorPayload {
  code?: unknown;
  message?: unknown;
  retryable?: unknown;
}

function parseBridgeError(stderr: string): BridgeErrorPayload | null {
  const trimmed = stderr.trim();
  if (trimmed === '') {
    return null;
  }
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      !Array.isArray(parsed) &&
      typeof (parsed as Record<string, unknown>).error === 'object' &&
      (parsed as Record<string, unknown>).error !== null
    ) {
      return (parsed as Record<string, unknown>).error as BridgeErrorPayload;
    }
  } catch {
    return null;
  }
  return null;
}

const BRIDGE_REASON_BY_CODE: Partial<Record<ErrorCodeV1, ReasonCode>> = {
  BRAIN_AUTH_FAILED: 'token_rejected',
  BRAIN_SCHEMA_INVALID: 'schema_violation',
  BRAIN_SEMANTIC_INVALID: 'missing_source',
  BRAIN_BUDGET_EXCEEDED: 'brain_calls_exceeded',
};

function bridgeFailure(exitCode: number | null, signal: NodeJS.Signals | null, stderr: string): BrainTransportError {
  const payload = parseBridgeError(stderr);
  if (payload && isErrorCode(payload.code)) {
    const code: ErrorCodeV1 = payload.code;
    const reasonCode =
      BRIDGE_REASON_BY_CODE[code] ?? defaultReasonCodeForErrorCode(code) ?? 'backend_unreachable';
    const retryable =
      typeof payload.retryable === 'boolean' ? payload.retryable : RETRYABLE_BRAIN_CODES.has(code);
    const detail =
      typeof payload.message === 'string' && payload.message.trim() !== ''
        ? previewSafe(payload.message, 240)
        : `桥接命令退出码 ${String(exitCode)}`;
    return new BrainTransportError(code, detail, { reasonCode, retryable });
  }
  const suffix = signal ? `（信号 ${signal}）` : exitCode !== null ? `（退出码 ${exitCode}）` : '';
  return new BrainTransportError('BRAIN_UNAVAILABLE', `Brain 桥接命令失败${suffix}`, {
    reasonCode: 'backend_unreachable',
    retryable: true,
  });
}

function runBridge(
  spec: ResolvedBridgeCommand,
  options: { cwd?: string; env: NodeJS.ProcessEnv; maxOutputBytes: number },
  request: BrainRequest,
  context: { timeoutMs: number; signal: AbortSignal },
): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    let settled = false;
    let stdout = '';
    let stderr = '';
    let stdoutBytes = 0;
    let stderrBytes = 0;
    const timers: { kill?: NodeJS.Timeout } = {};

    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(spec.command, spec.args, {
        cwd: options.cwd,
        env: options.env,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
    } catch (error) {
      reject(
        new BrainTransportError('BRAIN_UNAVAILABLE', `无法启动 Brain 桥接命令：${(error as Error).message}`, {
          reasonCode: 'backend_unreachable',
          retryable: true,
        }),
      );
      return;
    }

    const cleanup = (): void => {
      if (timers.kill) {
        clearTimeout(timers.kill);
      }
      context.signal.removeEventListener('abort', onAbort);
    };
    const fail = (error: BrainTransportError): void => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      reject(error);
    };
    const terminate = (): void => {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGTERM');
        timers.kill = setTimeout(() => {
          if (child.exitCode === null && child.signalCode === null) {
            child.kill('SIGKILL');
          }
        }, 200);
        timers.kill.unref?.();
      }
    };
    const onAbort = (): void => {
      terminate();
      fail(
        new BrainTransportError('BRAIN_TIMEOUT', 'Brain 桥接调用已取消', {
          reasonCode: 'request_timeout',
          retryable: false,
        }),
      );
    };
    context.signal.addEventListener('abort', onAbort, { once: true });

    child.stdout?.on('data', (chunk: Buffer) => {
      stdoutBytes += chunk.length;
      if (stdoutBytes > options.maxOutputBytes) {
        terminate();
        fail(
          new BrainTransportError('BRAIN_SCHEMA_INVALID', 'Brain 桥接输出超过大小上限', {
            reasonCode: 'schema_violation',
            retryable: false,
          }),
        );
        return;
      }
      stdout += chunk.toString('utf8');
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      stderrBytes += chunk.length;
      if (stderrBytes <= 1024 * 1024) {
        stderr += chunk.toString('utf8');
      }
    });
    child.on('error', (error: Error) => {
      fail(
        new BrainTransportError('BRAIN_UNAVAILABLE', `Brain 桥接命令不可用：${error.message}`, {
          reasonCode: 'backend_unreachable',
          retryable: true,
        }),
      );
    });
    child.on('close', (code, signal) => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      if (code === 0) {
        resolve(stdout);
        return;
      }
      reject(bridgeFailure(code, signal, stderr));
    });
    child.stdin?.on('error', () => {
      // 子进程提前退出时 stdin 可能 EPIPE，最终结果由 close 事件给出。
    });
    try {
      child.stdin?.end(JSON.stringify(request));
    } catch (error) {
      fail(
        new BrainTransportError('BRAIN_UNAVAILABLE', `写入 Brain 桥接输入失败：${(error as Error).message}`, {
          reasonCode: 'backend_unreachable',
          retryable: true,
        }),
      );
    }
  });
}

export class MulticaAgentBridgeAdapter implements BrainAdapter {
  readonly backend = 'multica-agent' as const;
  private readonly info: BrainBackendInfo;
  private readonly engine;

  constructor(options: MulticaAgentBridgeAdapterOptions) {
    if (typeof options.agentId !== 'string' || options.agentId.trim() === '') {
      throw new V1Error('CONFIG_MISSING_INPUT', 'backend=multica-agent 时必须在 aitest.yaml 配置 brain.agent_id', {
        reasonCode: 'brain_config_missing',
      });
    }
    const spec = resolveBridgeCommand(options.command, options.args);
    const promptVersion = options.promptVersion ?? 'brain.v1';
    const model = options.model ?? null;
    this.info = {
      backend: 'multica-agent',
      model,
      agent_id: options.agentId,
      prompt_version: promptVersion,
      contract_version: 'contract-v1',
    };
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      ...(options.env ?? {}),
      AITEST_BRAIN_AGENT_ID: options.agentId,
    };
    const transport: BrainTransport = async (request, context) => {
      const rawText = await runBridge(
        spec,
        { cwd: options.cwd, env, maxOutputBytes: MAX_OUTPUT_BYTES },
        request,
        { timeoutMs: context.timeoutMs, signal: context.signal },
      );
      return { rawText };
    };
    this.engine = createEngine({
      ...options,
      backend: 'multica-agent',
      info: this.info,
      transport,
      promptVersion,
      model,
      agentId: options.agentId,
    });
  }

  describe(): BrainBackendInfo {
    return { ...this.info };
  }

  invoke(request: BrainRequest, options?: BrainInvokeOptions): Promise<BrainResponse> {
    return this.engine.invoke(request, options);
  }

  invokeSingleAttempt(request: BrainRequest, options?: BrainInvokeOptions): Promise<BrainResponse> {
    return this.engine.invokeOnce(request, options);
  }
}
