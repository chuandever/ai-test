import { CLI_RESPONSE_SCHEMA } from '../contracts/constants.js';
import { exitCodeForErrorCode } from '../contracts/errorRegistry.js';
import { toV1Error } from '../contracts/errors.js';
import type { CliResponse } from '../contracts/types.js';
import { redactDeep, redactUrlInText } from '../core/redact.js';
import type { CliContext } from './context.js';

export function emitV1Ok<T>(
  context: CliContext,
  json: boolean,
  command: string,
  data: T,
  humanLines: string[],
): void {
  if (json) {
    const payload: CliResponse<T> = {
      schema: CLI_RESPONSE_SCHEMA,
      status: 'ok',
      command,
      data,
    };
    context.out(JSON.stringify(redactDeep(payload), null, 2));
    return;
  }
  for (const line of humanLines) {
    context.out(redactUrlInText(line));
  }
}

export function emitV1Error(
  context: CliContext,
  json: boolean,
  command: string,
  error: unknown,
): void {
  const v1 = toV1Error(error);
  context.exitCode = exitCodeForErrorCode(v1.code);
  if (json) {
    const payload: CliResponse = {
      schema: CLI_RESPONSE_SCHEMA,
      status: 'error',
      command,
      error: {
        code: v1.code,
        reason_code: v1.reasonCode,
        message: v1.message,
        hint: v1.hint ?? null,
        details: (v1.details as Record<string, unknown> | undefined) ?? null,
        retryable: v1.retryable,
      },
    };
    context.out(JSON.stringify(redactDeep(payload), null, 2));
    return;
  }
  context.err(`错误[${v1.code}${v1.reasonCode ? `/${v1.reasonCode}` : ''}]：${v1.message}`);
  if (v1.hint) {
    context.err(`提示：${v1.hint}`);
  }
}
