import { asNumber, asRecord, asString, parseRequest } from './specParse.js';
import type { CapabilityCheckSpec } from '../types.js';

/**
 * 解析回读/后置条件。写能力的 readback 是独立的读取请求；
 * 只读能力的 readback 可以直接检查同一次响应（不填 request/path 时）。
 */
export function parseCheckSpec(
  value: unknown,
  errors: string[],
  context: string,
): CapabilityCheckSpec | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    errors.push(`${context} 必须是对象`);
    return undefined;
  }
  const record = asRecord(value);
  const request = parseRequest(record.request, errors, `${context}.request`, {
    defaultMethod: 'GET',
    readOnly: true,
  });
  const sameAs = record.same_as === 'before' ? ('before' as const) : undefined;
  if (record.same_as !== undefined && sameAs === undefined) {
    errors.push(`${context}.same_as 目前只支持 before`);
  }
  const rawPath = asString(record.path);
  const uiRecord = asRecord(record.ui);
  const uiSelector = asString(uiRecord.selector);
  const ui = uiSelector
    ? {
        selector: uiSelector,
        text_contains: asString(uiRecord.text_contains),
        visible: typeof uiRecord.visible === 'boolean' ? uiRecord.visible : undefined,
        count: asNumber(uiRecord.count),
      }
    : undefined;
  if (record.ui !== undefined && !ui) {
    errors.push(`${context}.ui 需要 selector`);
  }
  const hasValueCheck =
    record.json_path !== undefined ||
    record.equals !== undefined ||
    typeof record.exists === 'boolean' ||
    typeof record.contains === 'string';
  if (!request && !rawPath && !ui && !sameAs && record.status === undefined && !hasValueCheck) {
    errors.push(
      `${context} 需要 request、path、ui、same_as 或 json_path/equals/exists/contains 之一`,
    );
    return undefined;
  }
  return {
    request,
    path: rawPath,
    same_as: sameAs,
    json_path: asString(record.json_path),
    equals: record.equals,
    exists: typeof record.exists === 'boolean' ? record.exists : undefined,
    contains: typeof record.contains === 'string' ? record.contains : undefined,
    status: asNumber(record.status),
    ui,
  };
}