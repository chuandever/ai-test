import path from 'node:path';

import YAML from 'yaml';

import { AitestError, configError, needsInputError, usageError } from './errors.js';
import { exists, readTextFile } from './fsx.js';

const REF_PREFIXES = ['env:', 'file:', 'data:'];

/** 项目数据清单中账号角色的默认位置。 */
export const DEFAULT_ACCOUNT_MANIFEST = 'data/accounts.yaml';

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

export interface SecretResolveOptions {
  env: NodeJS.ProcessEnv;
  baseDir: string;
  /** 项目数据清单位置；默认 `<项目>/data/accounts.yaml`。 */
  accountManifest?: string;
}

function readAccountManifest(options: SecretResolveOptions): Record<string, unknown> {
  const manifest = path.resolve(options.baseDir, options.accountManifest ?? DEFAULT_ACCOUNT_MANIFEST);
  if (!exists(manifest)) {
    throw configError(
      `项目数据清单不存在：${manifest}`,
      '账号来源声明为数据清单时，需要先提供清单；清单未加载不能判断账号是否存在。',
    );
  }
  let parsed: unknown;
  try {
    parsed = YAML.parse(readTextFile(manifest));
  } catch (error) {
    throw configError(`项目数据清单解析失败：${manifest}`, (error as Error).message);
  }
  const accounts =
    parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>).accounts
      : undefined;
  if (!accounts || typeof accounts !== 'object' || Array.isArray(accounts)) {
    throw configError(
      `项目数据清单缺少 accounts 段：${manifest}`,
      '清单格式：accounts.<角色> = { username_ref, password_ref }。',
    );
  }
  return accounts as Record<string, unknown>;
}

/**
 * `data:<角色>[#username|#password]`：账号来源是项目数据清单。
 * 角色不存在时给出 data / data_missing_account，不能退化成环境类凭据缺失。
 */
function resolveDataAccount(ref: string, options: SecretResolveOptions): string {
  const reference = ref.slice(5);
  const [role, field] = reference.split('#');
  const roleName = role?.trim();
  if (!roleName) {
    throw usageError('账号来源缺少角色名', '示例：data:negative-user#username');
  }
  const accounts = readAccountManifest(options);
  const account = accounts[roleName];
  if (account === undefined) {
    throw new AitestError('DATA_MISSING_ACCOUNT', `项目数据清单中没有角色账号：${roleName}`, {
      hint: '在项目数据清单中补充该角色，或改用 env:变量名 引用已配置的账号。',
      details: { category: 'data', reason_code: 'data_missing_account', role: roleName },
    });
  }
  const requested = field?.trim();
  const fieldName =
    requested === 'username' ? 'username_ref' : requested === 'password' ? 'password_ref' : requested ?? 'username_ref';
  const nested =
    typeof account === 'string'
      ? fieldName === 'username_ref'
        ? account
        : undefined
      : (account as Record<string, unknown>)[fieldName];
  if (typeof nested !== 'string' || !nested.trim()) {
    throw configError(
      `项目数据清单中的角色缺少 ${fieldName}：${roleName}`,
      '角色记录需要提供 username_ref / password_ref（同样只放引用，不放明文）。',
    );
  }
  if (nested.startsWith('data:')) {
    throw configError(
      `项目数据清单中的 ${fieldName} 不能再次引用 data:`,
      '清单内请使用 env: 或 file: 引用，避免循环解析。',
    );
  }
  return resolveSecretRef(nested, options);
}

export function resolveSecretRef(ref: string, options: SecretResolveOptions): string {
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
  if (trimmed.startsWith('data:')) {
    return resolveDataAccount(trimmed, options);
  }
  throw usageError(
    '不支持的凭据引用格式',
    '只支持 env:变量名、file:文件路径#键名 或 data:角色#字段；明文凭据不会被读取',
  );
}