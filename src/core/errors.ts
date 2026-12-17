export type ErrorCode =
  | 'USAGE'
  | 'NOT_FOUND'
  | 'CONFIG'
  | 'CONFIG_MISSING_INPUT'
  | 'BLOCKED'
  | 'IRREVERSIBLE_DENIED'
  | 'DATA_MISSING_ACCOUNT'
  | 'OUT_OF_PHASE_WRITE'
  | 'FAILED'
  | 'ENV';

export interface AitestErrorOptions {
  hint?: string;
  details?: Record<string, unknown>;
}

export class AitestError extends Error {
  readonly code: ErrorCode;
  readonly hint?: string;
  readonly details?: Record<string, unknown>;

  constructor(code: ErrorCode, message: string, options: AitestErrorOptions = {}) {
    super(message);
    this.name = 'AitestError';
    this.code = code;
    this.hint = options.hint;
    this.details = options.details;
  }
}

export function usageError(message: string, hint?: string): AitestError {
  return new AitestError('USAGE', message, { hint });
}

export function notFoundError(message: string, hint?: string): AitestError {
  return new AitestError('NOT_FOUND', message, { hint });
}

export function configError(message: string, hint?: string): AitestError {
  return new AitestError('CONFIG', message, { hint });
}

/**
 * 缺少继续执行所必需的用户输入（如环境变量、账号引用）。
 * 与“配置写错”区分开，便于宿主 AI 用稳定退出码判断应追问用户。
 */
export function needsInputError(message: string, hint?: string): AitestError {
  return new AitestError('CONFIG_MISSING_INPUT', message, { hint });
}

export function blockedError(message: string, hint?: string): AitestError {
  return new AitestError('BLOCKED', message, { hint });
}

/** 工具类阻塞：工具能力或其安全边界阻止动作时使用，带稳定的来源分类与原因码。 */
export function blockedToolError(
  reasonCode: string,
  message: string,
  hint?: string,
): AitestError {
  return new AitestError('BLOCKED', message, {
    hint,
    details: { category: 'tool', reason_code: reasonCode },
  });
}

/** 环境类阻塞：页面/接口/凭据不可用时使用，带稳定的来源分类与原因码。 */
export function blockedEnvironmentError(
  reasonCode: string,
  message: string,
  hint?: string,
): AitestError {
  return new AitestError('BLOCKED', message, {
    hint,
    details: { category: 'environment', reason_code: reasonCode },
  });
}

export function failedError(message: string, hint?: string): AitestError {
  return new AitestError('FAILED', message, { hint });
}

export function envError(message: string, hint?: string): AitestError {
  return new AitestError('ENV', message, { hint });
}

export function exitCodeFor(error: unknown): number {
  if (error instanceof AitestError) {
    if (error.code === 'USAGE') {
      return 2;
    }
    if (
      error.code === 'BLOCKED' ||
      error.code === 'IRREVERSIBLE_DENIED' ||
      error.code === 'CONFIG_MISSING_INPUT'
    ) {
      return 3;
    }
    return 1;
  }
  return 1;
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}