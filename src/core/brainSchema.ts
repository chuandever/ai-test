/**
 * 最小 JSON Schema 校验器：覆盖大脑输出协议常用的断言关键字，
 * 不引入额外依赖，也不做远程 `$ref` 解析。
 * 未列出的关键字会被忽略，调用方应只使用本文件支持的子集。
 */

export interface SchemaValidationError {
  /** 出错位置，例如 `$.pages[0].name`。 */
  path: string;
  /** 触发的 schema 关键字。 */
  keyword: string;
  message: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

function childPath(base: string, key: string): string {
  return IDENTIFIER.test(key) ? `${base}.${key}` : `${base}[${JSON.stringify(key)}]`;
}

function describeValue(value: unknown): string {
  if (value === null) {
    return 'null';
  }
  if (Array.isArray(value)) {
    return 'array';
  }
  return typeof value;
}

const KNOWN_TYPES = new Set([
  'object',
  'array',
  'string',
  'number',
  'integer',
  'boolean',
  'null',
]);

function matchesType(value: unknown, expected: string): boolean {
  switch (expected) {
    case 'object':
      return isRecord(value);
    case 'array':
      return Array.isArray(value);
    case 'string':
      return typeof value === 'string';
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'integer':
      return typeof value === 'number' && Number.isInteger(value);
    case 'boolean':
      return typeof value === 'boolean';
    case 'null':
      return value === null;
    default:
      return false;
  }
}

function deepEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) {
    return true;
  }
  if (Array.isArray(left) && Array.isArray(right)) {
    return (
      left.length === right.length &&
      left.every((item, index) => deepEqual(item, right[index]))
    );
  }
  if (isRecord(left) && isRecord(right)) {
    const leftKeys = Object.keys(left);
    const rightKeys = Object.keys(right);
    if (leftKeys.length !== rightKeys.length) {
      return false;
    }
    return leftKeys.every(
      (key) => Object.prototype.hasOwnProperty.call(right, key) && deepEqual(left[key], right[key]),
    );
  }
  return false;
}

function validateType(
  schema: Record<string, unknown>,
  value: unknown,
  path: string,
  errors: SchemaValidationError[],
): boolean {
  if (!('type' in schema)) {
    return true;
  }
  const raw = schema.type;
  let expected: string[];
  if (typeof raw === 'string') {
    expected = [raw];
  } else if (Array.isArray(raw) && raw.every((item): item is string => typeof item === 'string')) {
    expected = raw;
  } else {
    expected = [];
  }
  if (expected.length === 0 || expected.some((item) => !KNOWN_TYPES.has(item))) {
    errors.push({ path, keyword: 'type', message: 'schema 的 type 定义无效' });
    return false;
  }
  if (expected.some((item) => matchesType(value, item))) {
    return true;
  }
  errors.push({
    path,
    keyword: 'type',
    message: `类型应为 ${expected.join(' | ')}，实际为 ${describeValue(value)}`,
  });
  return false;
}

interface ValidationContext {
  root: unknown;
  refDepth: number;
}

const MAX_REF_DEPTH = 64;

function resolveLocalRef(root: unknown, ref: string): unknown {
  if (ref === '#') {
    return root;
  }
  if (!ref.startsWith('#/')) {
    return undefined;
  }
  const segments = ref
    .slice(2)
    .split('/')
    .map((part) => part.replace(/~1/g, '/').replace(/~0/g, '~'));
  let current: unknown = root;
  for (const segment of segments) {
    if (Array.isArray(current)) {
      const index = Number(segment);
      if (!Number.isInteger(index) || index < 0 || index >= current.length) {
        return undefined;
      }
      current = current[index];
    } else if (isRecord(current) && Object.prototype.hasOwnProperty.call(current, segment)) {
      current = current[segment];
    } else {
      return undefined;
    }
  }
  return current;
}

function validateCombinator(
  keyword: 'allOf' | 'anyOf' | 'oneOf',
  rawBranches: unknown,
  value: unknown,
  path: string,
  errors: SchemaValidationError[],
  ctx: ValidationContext,
): void {
  if (!Array.isArray(rawBranches) || rawBranches.length === 0) {
    errors.push({ path, keyword, message: `${keyword} 必须是非空数组` });
    return;
  }
  const results = rawBranches.map((branch) => {
    const collected: SchemaValidationError[] = [];
    validateNode(branch, value, path, collected, ctx);
    return collected;
  });
  if (keyword === 'allOf') {
    for (const collected of results) {
      errors.push(...collected);
    }
    return;
  }
  const passed = results.filter((collected) => collected.length === 0).length;
  if (keyword === 'anyOf' && passed === 0) {
    errors.push({ path, keyword, message: '不满足 anyOf 中任一分支' });
  }
  if (keyword === 'oneOf' && passed !== 1) {
    errors.push({
      path,
      keyword,
      message: `oneOf 需要恰好命中 1 个分支，实际命中 ${passed} 个`,
    });
  }
}

function validateString(
  schema: Record<string, unknown>,
  value: string,
  path: string,
  errors: SchemaValidationError[],
): void {
  if (typeof schema.minLength === 'number' && value.length < schema.minLength) {
    errors.push({
      path,
      keyword: 'minLength',
      message: `字符串长度应不少于 ${schema.minLength}，实际为 ${value.length}`,
    });
  }
  if (typeof schema.maxLength === 'number' && value.length > schema.maxLength) {
    errors.push({
      path,
      keyword: 'maxLength',
      message: `字符串长度应不超过 ${schema.maxLength}，实际为 ${value.length}`,
    });
  }
  if (typeof schema.pattern === 'string') {
    let pattern: RegExp;
    try {
      pattern = new RegExp(schema.pattern);
    } catch {
      errors.push({ path, keyword: 'pattern', message: 'schema 的 pattern 不是合法正则' });
      return;
    }
    if (!pattern.test(value)) {
      errors.push({ path, keyword: 'pattern', message: `字符串不匹配 ${schema.pattern}` });
    }
  }
}

function validateNumber(
  schema: Record<string, unknown>,
  value: number,
  path: string,
  errors: SchemaValidationError[],
): void {
  if (typeof schema.minimum === 'number' && value < schema.minimum) {
    errors.push({ path, keyword: 'minimum', message: `值应不小于 ${schema.minimum}，实际为 ${value}` });
  }
  if (typeof schema.maximum === 'number' && value > schema.maximum) {
    errors.push({ path, keyword: 'maximum', message: `值应不大于 ${schema.maximum}，实际为 ${value}` });
  }
  if (typeof schema.exclusiveMinimum === 'number' && value <= schema.exclusiveMinimum) {
    errors.push({
      path,
      keyword: 'exclusiveMinimum',
      message: `值应大于 ${schema.exclusiveMinimum}，实际为 ${value}`,
    });
  }
  if (typeof schema.exclusiveMaximum === 'number' && value >= schema.exclusiveMaximum) {
    errors.push({
      path,
      keyword: 'exclusiveMaximum',
      message: `值应小于 ${schema.exclusiveMaximum}，实际为 ${value}`,
    });
  }
}

function validateArray(
  schema: Record<string, unknown>,
  value: unknown[],
  path: string,
  errors: SchemaValidationError[],
  ctx: ValidationContext,
): void {
  if (typeof schema.minItems === 'number' && value.length < schema.minItems) {
    errors.push({
      path,
      keyword: 'minItems',
      message: `数组元素应不少于 ${schema.minItems}，实际为 ${value.length}`,
    });
  }
  if (typeof schema.maxItems === 'number' && value.length > schema.maxItems) {
    errors.push({
      path,
      keyword: 'maxItems',
      message: `数组元素应不超过 ${schema.maxItems}，实际为 ${value.length}`,
    });
  }
  if ('items' in schema) {
    if (Array.isArray(schema.items)) {
      schema.items.forEach((itemSchema, index) => {
        if (index < value.length) {
          validateNode(itemSchema, value[index], `${path}[${index}]`, errors, ctx);
        }
      });
    } else {
      value.forEach((item, index) => {
        validateNode(schema.items, item, `${path}[${index}]`, errors, ctx);
      });
    }
  }
}

function validateObject(
  schema: Record<string, unknown>,
  value: Record<string, unknown>,
  path: string,
  errors: SchemaValidationError[],
  ctx: ValidationContext,
): void {
  if ('required' in schema) {
    if (!Array.isArray(schema.required)) {
      errors.push({ path, keyword: 'required', message: 'required 必须是字符串数组' });
    } else {
      for (const key of schema.required) {
        if (typeof key !== 'string') {
          errors.push({ path, keyword: 'required', message: 'required 只能包含字符串' });
          continue;
        }
        if (!Object.prototype.hasOwnProperty.call(value, key)) {
          errors.push({ path: childPath(path, key), keyword: 'required', message: '缺少必填字段' });
        }
      }
    }
  }

  const properties = isRecord(schema.properties) ? schema.properties : undefined;
  if ('properties' in schema && !properties) {
    errors.push({ path, keyword: 'properties', message: 'properties 必须是对象' });
  }
  if (properties) {
    for (const [key, propertySchema] of Object.entries(properties)) {
      if (Object.prototype.hasOwnProperty.call(value, key)) {
        validateNode(propertySchema, value[key], childPath(path, key), errors, ctx);
      }
    }
  }

  if ('additionalProperties' in schema) {
    const additional = schema.additionalProperties;
    const extraKeys = Object.keys(value).filter(
      (key) => !properties || !Object.prototype.hasOwnProperty.call(properties, key),
    );
    if (additional === false) {
      for (const key of extraKeys) {
        errors.push({
          path: childPath(path, key),
          keyword: 'additionalProperties',
          message: '不允许额外字段',
        });
      }
    } else if (additional !== true) {
      if (isRecord(additional) || typeof additional === 'boolean') {
        for (const key of extraKeys) {
          validateNode(additional, value[key], childPath(path, key), errors, ctx);
        }
      } else {
        errors.push({
          path,
          keyword: 'additionalProperties',
          message: 'additionalProperties 必须是布尔值或 schema 对象',
        });
      }
    }
  }
}

function validateNode(
  schema: unknown,
  value: unknown,
  path: string,
  errors: SchemaValidationError[],
  ctx: ValidationContext,
): void {
  if (schema === true) {
    return;
  }
  if (schema === false) {
    errors.push({ path, keyword: 'false', message: '该位置不允许出现值' });
    return;
  }
  if (!isRecord(schema)) {
    errors.push({ path, keyword: 'schema', message: 'schema 节点必须是对象或布尔值' });
    return;
  }

  if ('$ref' in schema) {
    if (typeof schema.$ref !== 'string') {
      errors.push({ path, keyword: '$ref', message: '$ref 必须是字符串' });
    } else if (ctx.refDepth >= MAX_REF_DEPTH) {
      errors.push({ path, keyword: '$ref', message: `$ref 嵌套超过 ${MAX_REF_DEPTH} 层` });
    } else {
      const target = resolveLocalRef(ctx.root, schema.$ref);
      if (target === undefined) {
        errors.push({ path, keyword: '$ref', message: `无法解析 $ref：${schema.$ref}` });
      } else {
        validateNode(target, value, path, errors, { root: ctx.root, refDepth: ctx.refDepth + 1 });
      }
    }
  }

  if ('if' in schema) {
    const conditionErrors: SchemaValidationError[] = [];
    validateNode(schema.if, value, path, conditionErrors, ctx);
    if (conditionErrors.length === 0) {
      if ('then' in schema) {
        validateNode(schema.then, value, path, errors, ctx);
      }
    } else if ('else' in schema) {
      validateNode(schema.else, value, path, errors, ctx);
    }
  }

  for (const keyword of ['allOf', 'anyOf', 'oneOf'] as const) {
    if (keyword in schema) {
      validateCombinator(keyword, schema[keyword], value, path, errors, ctx);
    }
  }
  if ('not' in schema) {
    const branchErrors: SchemaValidationError[] = [];
    validateNode(schema.not, value, path, branchErrors, ctx);
    if (branchErrors.length === 0) {
      errors.push({ path, keyword: 'not', message: '命中了 not 禁止的 schema' });
    }
  }

  if ('const' in schema && !deepEqual(value, schema.const)) {
    errors.push({
      path,
      keyword: 'const',
      message: `值应等于 ${JSON.stringify(schema.const)}`,
    });
  }
  if ('enum' in schema) {
    if (!Array.isArray(schema.enum)) {
      errors.push({ path, keyword: 'enum', message: 'enum 必须是数组' });
    } else if (!schema.enum.some((item) => deepEqual(item, value))) {
      errors.push({
        path,
        keyword: 'enum',
        message: `值应为 ${JSON.stringify(schema.enum)} 之一`,
      });
    }
  }

  if (!validateType(schema, value, path, errors)) {
    return;
  }

  if (typeof value === 'string') {
    validateString(schema, value, path, errors);
  }
  if (typeof value === 'number') {
    validateNumber(schema, value, path, errors);
  }
  if (Array.isArray(value)) {
    validateArray(schema, value, path, errors, ctx);
  }
  if (isRecord(value)) {
    validateObject(schema, value, path, errors, ctx);
  }
}

export function validateJsonSchema(schema: unknown, value: unknown): SchemaValidationError[] {
  const errors: SchemaValidationError[] = [];
  validateNode(schema, value, '$', errors, { root: schema, refDepth: 0 });
  return errors;
}
