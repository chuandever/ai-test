export interface SchemaValidationError {
  path: string;
  code: string;
  message: string;
}

export interface SchemaValidationResult {
  valid: boolean;
  errors: SchemaValidationError[];
}

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isSchemaObject(value: unknown): value is JsonRecord {
  return isRecord(value);
}

function jsonTypeOf(value: unknown): string {
  if (value === null) {
    return 'null';
  }
  if (Array.isArray(value)) {
    return 'array';
  }
  if (typeof value === 'number') {
    return Number.isInteger(value) ? 'integer' : 'number';
  }
  return typeof value;
}

function matchesType(value: unknown, expected: string): boolean {
  if (expected === 'number') {
    return typeof value === 'number' && Number.isFinite(value);
  }
  if (expected === 'integer') {
    return typeof value === 'number' && Number.isInteger(value);
  }
  if (expected === 'object') {
    return isRecord(value);
  }
  if (expected === 'array') {
    return Array.isArray(value);
  }
  if (expected === 'null') {
    return value === null;
  }
  return typeof value === expected;
}

export function deepEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) {
    return true;
  }
  if (Array.isArray(left) && Array.isArray(right)) {
    return left.length === right.length && left.every((item, index) => deepEqual(item, right[index]));
  }
  if (isRecord(left) && isRecord(right)) {
    const leftKeys = Object.keys(left);
    const rightKeys = Object.keys(right);
    if (leftKeys.length !== rightKeys.length) {
      return false;
    }
    return leftKeys.every((key) => Object.hasOwn(right, key) && deepEqual(left[key], right[key]));
  }
  return false;
}

export function childPath(base: string, key: string | number): string {
  if (typeof key === 'number') {
    return `${base}[${key}]`;
  }
  if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
    return base === '$' ? `$.${key}` : `${base}.${key}`;
  }
  return `${base}[${JSON.stringify(key)}]`;
}

function decodePointerSegment(segment: string): string {
  return segment.replace(/~1/g, '/').replace(/~0/g, '~');
}

function resolveRef(ref: string, root: unknown): unknown {
  if (!ref.startsWith('#')) {
    return undefined;
  }
  const pointer = ref.slice(1);
  if (pointer === '') {
    return root;
  }
  if (!pointer.startsWith('/')) {
    return undefined;
  }
  let current: unknown = root;
  for (const raw of pointer.slice(1).split('/')) {
    const key = decodePointerSegment(raw);
    if (Array.isArray(current)) {
      const index = Number(key);
      if (!Number.isInteger(index) || index < 0 || index >= current.length) {
        return undefined;
      }
      current = current[index];
      continue;
    }
    if (!isRecord(current) || !Object.hasOwn(current, key)) {
      return undefined;
    }
    current = current[key];
  }
  return current;
}

function codePointLength(text: string): number {
  return Array.from(text).length;
}

const DATE_TIME_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

function isValidFormat(format: string, value: string): boolean {
  if (format === 'date-time') {
    return DATE_TIME_PATTERN.test(value) && !Number.isNaN(Date.parse(value));
  }
  if (format === 'uri') {
    if (!/^[A-Za-z][A-Za-z0-9+.-]*:/.test(value)) {
      return false;
    }
    try {
      new URL(value);
      return true;
    } catch {
      return false;
    }
  }
  return true;
}

interface ValidateContext {
  root: unknown;
  errors: SchemaValidationError[];
  depth: number;
  refStack: string[];
}

const MAX_VALIDATION_DEPTH = 64;

function addError(
  context: ValidateContext,
  path: string,
  code: string,
  message: string,
): void {
  context.errors.push({ path, code, message });
}

function validateCombinators(
  schema: JsonRecord,
  value: unknown,
  path: string,
  context: ValidateContext,
): void {
  if (Array.isArray(schema.allOf)) {
    for (const sub of schema.allOf) {
      validateNode(sub, value, path, context);
    }
  }
  if (Array.isArray(schema.anyOf)) {
    let matched = false;
    for (const sub of schema.anyOf) {
      const trial: SchemaValidationError[] = [];
      validateNode(sub, value, path, {
        root: context.root,
        errors: trial,
        depth: context.depth,
        refStack: context.refStack.slice(),
      });
      if (trial.length === 0) {
        matched = true;
        break;
      }
    }
    if (!matched) {
      addError(context, path, 'any_of_mismatch', '值不满足 anyOf 任一分支');
    }
  }
  if (Array.isArray(schema.oneOf)) {
    let matched = 0;
    for (const sub of schema.oneOf) {
      const trial: SchemaValidationError[] = [];
      validateNode(sub, value, path, {
        root: context.root,
        errors: trial,
        depth: context.depth,
        refStack: context.refStack.slice(),
      });
      if (trial.length === 0) {
        matched += 1;
      }
    }
    if (matched !== 1) {
      addError(context, path, 'one_of_mismatch', `值应恰好满足 oneOf 一个分支，实际 ${matched} 个`);
    }
  }
  if (schema.not !== undefined) {
    const trial: SchemaValidationError[] = [];
    validateNode(schema.not, value, path, {
      root: context.root,
      errors: trial,
      depth: context.depth,
      refStack: context.refStack.slice(),
    });
    if (trial.length === 0) {
      addError(context, path, 'not_mismatch', '值命中了禁止的 schema');
    }
  }
  if (schema.if !== undefined) {
    const trial: SchemaValidationError[] = [];
    validateNode(schema.if, value, path, {
      root: context.root,
      errors: trial,
      depth: context.depth,
      refStack: context.refStack.slice(),
    });
    if (trial.length === 0) {
      if (schema.then !== undefined) {
        validateNode(schema.then, value, path, context);
      }
    } else if (schema.else !== undefined) {
      validateNode(schema.else, value, path, context);
    }
  }
}

function validateObject(
  schema: JsonRecord,
  value: JsonRecord,
  path: string,
  context: ValidateContext,
): void {
  const properties = isRecord(schema.properties) ? schema.properties : {};
  if (Array.isArray(schema.required)) {
    for (const key of schema.required) {
      if (typeof key === 'string' && !Object.hasOwn(value, key)) {
        addError(context, childPath(path, key), 'required_missing', `缺少必填字段 ${key}`);
      }
    }
  }
  const keys = Object.keys(value);
  if (typeof schema.minProperties === 'number' && keys.length < schema.minProperties) {
    addError(context, path, 'min_properties', `字段数应不少于 ${schema.minProperties}`);
  }
  if (typeof schema.maxProperties === 'number' && keys.length > schema.maxProperties) {
    addError(context, path, 'max_properties', `字段数应不多于 ${schema.maxProperties}`);
  }
  for (const key of keys) {
    if (Object.hasOwn(properties, key)) {
      validateNode(properties[key], value[key], childPath(path, key), context);
      continue;
    }
    if (schema.additionalProperties === false) {
      addError(context, childPath(path, key), 'additional_property', `不允许的额外字段 ${key}`);
    } else if (isSchemaObject(schema.additionalProperties)) {
      validateNode(schema.additionalProperties, value[key], childPath(path, key), context);
    }
  }
}

function validateArray(
  schema: JsonRecord,
  value: unknown[],
  path: string,
  context: ValidateContext,
): void {
  if (typeof schema.minItems === 'number' && value.length < schema.minItems) {
    addError(context, path, 'min_items', `数组长度应不少于 ${schema.minItems}`);
  }
  if (typeof schema.maxItems === 'number' && value.length > schema.maxItems) {
    addError(context, path, 'max_items', `数组长度应不多于 ${schema.maxItems}`);
  }
  if (schema.uniqueItems === true) {
    for (let index = 0; index < value.length; index += 1) {
      for (let other = index + 1; other < value.length; other += 1) {
        if (deepEqual(value[index], value[other])) {
          addError(context, childPath(path, other), 'unique_items', '数组元素应唯一');
          break;
        }
      }
    }
  }
  if (Array.isArray(schema.items)) {
    schema.items.forEach((sub, index) => {
      if (index < value.length) {
        validateNode(sub, value[index], childPath(path, index), context);
      }
    });
  } else if (isSchemaObject(schema.items)) {
    value.forEach((item, index) => {
      validateNode(schema.items, item, childPath(path, index), context);
    });
  }
}

function validateString(
  schema: JsonRecord,
  value: string,
  path: string,
  context: ValidateContext,
): void {
  const length = codePointLength(value);
  if (typeof schema.minLength === 'number' && length < schema.minLength) {
    addError(context, path, 'min_length', `字符串长度应不少于 ${schema.minLength}`);
  }
  if (typeof schema.maxLength === 'number' && length > schema.maxLength) {
    addError(context, path, 'max_length', `字符串长度应不多于 ${schema.maxLength}`);
  }
  if (typeof schema.pattern === 'string') {
    try {
      if (!new RegExp(schema.pattern).test(value)) {
        addError(context, path, 'pattern_mismatch', `字符串不匹配模式 ${schema.pattern}`);
      }
    } catch {
      // 模式本身非法时跳过，避免把 schema 缺陷误报成数据错误。
    }
  }
  if (typeof schema.format === 'string' && !isValidFormat(schema.format, value)) {
    addError(context, path, 'format_invalid', `字符串不满足格式 ${schema.format}`);
  }
}

function validateNumber(
  schema: JsonRecord,
  value: number,
  path: string,
  context: ValidateContext,
): void {
  if (typeof schema.minimum === 'number' && value < schema.minimum) {
    addError(context, path, 'minimum', `数值应不小于 ${schema.minimum}`);
  }
  if (typeof schema.maximum === 'number' && value > schema.maximum) {
    addError(context, path, 'maximum', `数值应不大于 ${schema.maximum}`);
  }
  const exclusiveMin =
    typeof schema.exclusiveMinimum === 'number'
      ? schema.exclusiveMinimum
      : schema.exclusiveMinimum === true && typeof schema.minimum === 'number'
        ? schema.minimum
        : undefined;
  if (exclusiveMin !== undefined && value <= exclusiveMin) {
    addError(context, path, 'exclusive_minimum', `数值应大于 ${exclusiveMin}`);
  }
  const exclusiveMax =
    typeof schema.exclusiveMaximum === 'number'
      ? schema.exclusiveMaximum
      : schema.exclusiveMaximum === true && typeof schema.maximum === 'number'
        ? schema.maximum
        : undefined;
  if (exclusiveMax !== undefined && value >= exclusiveMax) {
    addError(context, path, 'exclusive_maximum', `数值应小于 ${exclusiveMax}`);
  }
}

function validateNode(
  rawSchema: unknown,
  value: unknown,
  path: string,
  context: ValidateContext,
): void {
  if (rawSchema === true || rawSchema === undefined) {
    return;
  }
  if (rawSchema === false) {
    addError(context, path, 'false_schema', '值不满足禁止的 schema');
    return;
  }
  if (!isSchemaObject(rawSchema)) {
    return;
  }
  if (context.depth >= MAX_VALIDATION_DEPTH) {
    addError(context, path, 'schema_depth_exceeded', `Schema 校验嵌套超过上限 ${MAX_VALIDATION_DEPTH}`);
    return;
  }
  context.depth += 1;
  try {
    validateSchemaNode(rawSchema, value, path, context);
  } finally {
    context.depth -= 1;
  }
}

function validateSchemaNode(
  schema: JsonRecord,
  value: unknown,
  path: string,
  context: ValidateContext,
): void {
  if (typeof schema.$ref === 'string') {
    const refKey = `${schema.$ref}\u0000${path}`;
    if (context.refStack.includes(refKey)) {
      addError(context, path, 'ref_cycle', `检测到 Schema 引用循环 ${schema.$ref}`);
    } else {
      const target = resolveRef(schema.$ref, context.root);
      if (target === undefined) {
        addError(context, path, 'ref_unresolved', `无法解析引用 ${schema.$ref}`);
        return;
      }
      if (target !== schema) {
        context.refStack.push(refKey);
        try {
          validateNode(target, value, path, context);
        } finally {
          context.refStack.pop();
        }
      }
    }
    // draft 2020-12: $ref 同级关键字仍生效。
  }
  if (Array.isArray(schema.type)) {
    if (!schema.type.some((item) => typeof item === 'string' && matchesType(value, item))) {
      addError(context, path, 'type_mismatch', `类型应为 ${schema.type.join(' | ')}`);
      return;
    }
  } else if (typeof schema.type === 'string') {
    if (!matchesType(value, schema.type)) {
      addError(context, path, 'type_mismatch', `类型应为 ${schema.type}，实际 ${jsonTypeOf(value)}`);
      return;
    }
  }
  if (Object.hasOwn(schema, 'const') && !deepEqual(value, schema.const)) {
    addError(context, path, 'const_mismatch', `值应等于 ${JSON.stringify(schema.const)}`);
  }
  if (Array.isArray(schema.enum) && !schema.enum.some((item) => deepEqual(item, value))) {
    addError(context, path, 'enum_mismatch', '值不在允许的枚举内');
  }
  validateCombinators(schema, value, path, context);

  if (typeof value === 'string') {
    validateString(schema, value, path, context);
    return;
  }
  if (typeof value === 'number') {
    validateNumber(schema, value, path, context);
    return;
  }
  if (Array.isArray(value)) {
    validateArray(schema, value, path, context);
    return;
  }
  if (isRecord(value)) {
    validateObject(schema, value, path, context);
  }
}

function dedupeErrors(errors: readonly SchemaValidationError[]): SchemaValidationError[] {
  const seen = new Set<string>();
  const result: SchemaValidationError[] = [];
  for (const error of errors) {
    const key = `${error.path}\u0000${error.code}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    result.push(error);
  }
  return result;
}

export function validateJsonSchema(schema: unknown, data: unknown): SchemaValidationResult {
  const errors: SchemaValidationError[] = [];
  validateNode(schema, data, '$', { root: schema, errors, depth: 0, refStack: [] });
  const deduped = dedupeErrors(errors);
  return { valid: deduped.length === 0, errors: deduped };
}

export function formatValidationErrors(errors: readonly SchemaValidationError[]): string {
  return errors
    .map((error) => `${error.path}: ${error.message} (${error.code})`)
    .join('; ');
}
