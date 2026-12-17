import path from 'node:path';

import { AitestError, configError, needsInputError, usageError } from './errors.js';
import { exists, readTextFile } from './fsx.js';

const REF_PREFIXES = ['env:', 'file:'];

export function isSecretRef(value: string): boolean {
  return REF_PREFIXES.some((prefix) => value.startsWith(prefix));
}

export function assertSecretRef(value: string, label: string): void {
  if (!isSecretRef(value)) {
    throw usageError(
      `${label} 必须是凭据引用，而不是明文`,
      '支持 env:变量名 或 file:文件路径（可选 #JSON键名）；不要把口令写进项目文件',
    );
  }
}

export function resolveSecretRef(ref: string, options: { env: NodeJS.ProcessEnv; baseDir: string }): string {
  const trimmed = ref.trim();
  if (trimmed.startsWith('env:')) {
    const name = trimmed.slice(4).trim();
    if (!name) {
      throw usageError('凭据引用缺少环境变量名', '示例：env:AITEST_TEST_USER');
    }
    const value = options.env[name];
    if (!value) {
      throw needsInputError(
        `环境变量 ${name} 未设置`,
        `在当前终端设置该变量后重试（不要把真实口令写进项目文件）`,
      );
    }
    return value;
  }
  if (trimmed.startsWith('file:')) {
    const reference = trimmed.slice(5);
    const [rawPath, key] = reference.split('#');
    const filePath = path.resolve(options.baseDir, rawPath ?? '');
    if (!rawPath || !exists(filePath)) {
      throw configError(`凭据文件不存在：${filePath}`, '检查 file: 后的路径，或改用 env:变量名');
    }
    const content = readTextFile(filePath).trim();
    if (!key) {
      if (!content) {
        throw configError(`凭据文件为空：${filePath}`);
      }
      return content;
    }
    try {
      const parsed = JSON.parse(content) as Record<string, unknown>;
      const value = parsed[key];
      if (typeof value !== 'string' || !value) {
        throw configError(`凭据文件中没有字符串字段 "${key}"：${filePath}`);
      }
      return value;
    } catch (error) {
      if (error instanceof AitestError) {
        throw error;
      }
      throw configError(`凭据文件不是合法 JSON：${filePath}`, (error as Error).message);
    }
  }
  throw usageError(
    '不支持的凭据引用格式',
    '只支持 env:变量名 或 file:文件路径#键名；明文凭据不会被读取',
  );
}