import { configError } from './errors.js';
import { resolveSecretRef } from './secrets.js';

export type TemplateScope = Record<string, unknown>;

const EXACT_PATTERN = /^\$\{([A-Za-z0-9_.-]+)\}$/;
const EMBEDDED_PATTERN = /\$\{(secret:(?:env:[A-Za-z_][A-Za-z0-9_]*|file:[^}]+)|[A-Za-z0-9_.-]+)\}/g;
const SECRET_PATTERN = /^\$\{(secret:(?:env:[A-Za-z_][A-Za-z0-9_]*|file:[^}]+))\}$/;

function readPath(scope: TemplateScope, path: string): unknown {
  const segments = path.split('.');
  let current: unknown = scope;
  for (const segment of segments) {
    if (current === null || typeof current !== 'object') {
      return undefined;
    }
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

/** `${secret:env:VAR}` / `${secret:file:路径#键}`：只解析凭据引用，明文不进入计划与证据。 */
function secretValue(scope: TemplateScope, ref: string): string {
  const resolver = scope.$secret;
  if (typeof resolver === 'function') {
    return (resolver as (reference: string) => string)(ref);
  }
  return resolveSecretRef(ref, { env: process.env, baseDir: process.cwd() });
}

export function templateValue(scope: TemplateScope, path: string): unknown {
  if (path.startsWith('secret:')) {
    return secretValue(scope, path.slice('secret:'.length));
  }
  const value = readPath(scope, path);
  if (value === undefined) {
    throw configError(
      `模板变量不存在：\${${path}}`,
      '检查能力文件与计划中的 input/handle 名称，模板变量大小写敏感。',
    );
  }
  return value;
}

function stringify(value: unknown): string {
  if (value === null) {
    return '';
  }
  if (typeof value === 'string') {
    return value;
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  return JSON.stringify(value);
}

/**
 * 递归渲染模板。整串只有一个变量时保留原始类型（数字、布尔、对象），
 * 避免把表单里的数值变成字符串；混合文本则按字符串拼接。
 */
export function renderTemplate(value: unknown, scope: TemplateScope): unknown {
  if (typeof value === 'string') {
    const secretExact = SECRET_PATTERN.exec(value);
    if (secretExact?.[1]) {
      return templateValue(scope, secretExact[1]);
    }
    const exact = EXACT_PATTERN.exec(value);
    if (exact?.[1]) {
      return templateValue(scope, exact[1]);
    }
    return value.replace(EMBEDDED_PATTERN, (_match, path: string) =>
      stringify(templateValue(scope, path)),
    );
  }
  if (Array.isArray(value)) {
    return value.map((item) => renderTemplate(item, scope));
  }
  if (value && typeof value === 'object') {
    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      result[key] = renderTemplate(item, scope);
    }
    return result;
  }
  return value;
}

export function addTemplateScope(scope: TemplateScope, key: string, value: unknown): TemplateScope {
  return { ...scope, [key]: value };
}

/** 判断模板值中是否包含 `${secret:...}` 凭据引用（递归遍历字符串/数组/对象）。 */
export function containsSecretReference(value: unknown): boolean {
  if (typeof value === 'string') {
    return value.includes('${secret:');
  }
  if (Array.isArray(value)) {
    return value.some((item) => containsSecretReference(item));
  }
  if (value && typeof value === 'object') {
    return Object.values(value as Record<string, unknown>).some((item) =>
      containsSecretReference(item),
    );
  }
  return false;
}