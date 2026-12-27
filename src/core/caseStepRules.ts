import { isSecretRef } from './secrets.js';

export interface CaseStepRuleIssue {
  /** 相对步骤对象的字段路径（空字符串表示步骤级）。 */
  field: string;
  message: string;
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value : undefined;
}

function asNumberValue(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/**
 * 动作步骤的必填与类型校验：G4 静态校验与运行时解析共用同一规则集，
 * 确保缺失必填字段的用例在静态校验阶段即被拦截，而不是拖到执行前解析才失败。
 */
export function validateStepRequiredFields(
  step: Record<string, unknown>,
  action: string,
  stepId: string,
): CaseStepRuleIssue[] {
  const issues: CaseStepRuleIssue[] = [];
  const add = (message: string, field = ''): void => {
    issues.push({ field, message });
  };
  if (action === 'goto' && !asString(step.url) && !asString(step.path)) {
    add(`步骤 ${stepId} 需要 url 或 path`, 'path');
  }
  if (action === 'click_link' && !asString(step.text)) {
    add(`步骤 ${stepId} 需要 text`, 'text');
  }
  if (action === 'click' && !asString(step.selector)) {
    add(`步骤 ${stepId} 需要 selector`, 'selector');
  }
  if (action === 'select' || action === 'choose') {
    if (!asString(step.selector)) {
      add(`步骤 ${stepId} 需要 selector`, 'selector');
    }
    const values = step.values;
    if (values !== undefined) {
      if (!Array.isArray(values) || values.length === 0 || values.some((item) => !asString(item))) {
        add(`步骤 ${stepId} 的 values 必须是非空的字符串数组`, 'values');
      }
      if (asString(step.text) || asString(step.value)) {
        add(`步骤 ${stepId} 不能同时声明 values 与 text/value`, 'values');
      }
    } else if (!asString(step.text) && !asString(step.value)) {
      add(`步骤 ${stepId} 需要 text、value 或 values（下拉选项）`, 'text');
    }
  }
  if (action === 'fill') {
    const valueRef = asString(step.value_ref);
    if (!asString(step.selector)) {
      add(`步骤 ${stepId} 需要 selector`, 'selector');
    }
    if (valueRef !== undefined) {
      if (!isSecretRef(valueRef)) {
        add(
          `步骤 ${stepId} 的 value_ref 必须是凭据引用（env:变量名 或 file:路径#键），不能写明文`,
          'value_ref',
        );
      }
      if (typeof step.value === 'string') {
        add(`步骤 ${stepId} 不能同时声明 value 与 value_ref`, 'value_ref');
      }
    } else if (typeof step.value !== 'string') {
      add(`步骤 ${stepId} 需要字符串 value 或 value_ref`, 'value');
    }
  }
  if (action === 'hover' && !asString(step.selector)) {
    add(`步骤 ${stepId} 需要 selector`, 'selector');
  }
  if (action === 'press') {
    const key = asString(step.key);
    if (!key) {
      add(`步骤 ${stepId} 需要 key（Enter / Escape / Tab）`, 'key');
    } else if (!['Enter', 'Escape', 'Tab'].includes(key) && !/^[A-Za-z0-9]$/.test(key)) {
      add(`步骤 ${stepId} 的 key 只支持 Enter、Escape、Tab 或单个可打印字符，当前为 ${key}`, 'key');
    }
  }
  if (action === 'expect_value') {
    if (!asString(step.selector)) {
      add(`步骤 ${stepId} 需要 selector`, 'selector');
    }
    if (!asString(step.contains) && step.equals === undefined && !asString(step.regex)) {
      add(`步骤 ${stepId} 需要 contains、equals 或 regex 之一`, 'contains');
    }
  }
  if (action === 'auth_prompt') {
    for (const field of [
      'username_selector',
      'password_selector',
      'submit_selector',
      'username_ref',
      'password_ref',
    ]) {
      if (!asString(step[field])) {
        add(`步骤 ${stepId} 需要 ${field}`, field);
      }
    }
    for (const field of ['username_ref', 'password_ref']) {
      const ref = asString(step[field]);
      if (ref && !isSecretRef(ref)) {
        add(`步骤 ${stepId} 的 ${field} 必须是凭据引用（env:… 或 file:…），不能写明文`, field);
      }
    }
    const expectOutcome = asString(step.expect_outcome);
    if (expectOutcome && !['success', 'failure', 'either'].includes(expectOutcome)) {
      add(`步骤 ${stepId} 的 expect_outcome 只支持 success、failure、either`, 'expect_outcome');
    }
  }
  if (['expect_visible', 'expect_text', 'expect_count'].includes(action) && !asString(step.selector)) {
    add(`步骤 ${stepId} 需要 selector`, 'selector');
  }
  if (action === 'expect_text' && !asString(step.contains) && step.equals === undefined && !asString(step.regex)) {
    add(`步骤 ${stepId} 需要 contains、equals 或 regex 之一`, 'contains');
  }
  if (action === 'expect_count') {
    const equals = asNumberValue(step.equals);
    const min = asNumberValue(step.min);
    const max = asNumberValue(step.max);
    if (equals === undefined && min === undefined && max === undefined) {
      add(`步骤 ${stepId} 需要 equals、min 或 max 之一`, 'equals');
    }
  }
  if (action === 'expect_url' && !asString(step.contains) && !asString(step.equals)) {
    add(`步骤 ${stepId} 需要 contains 或 equals`, 'contains');
  }
  if (step.option_timeout_ms !== undefined) {
    const optionTimeout = asNumberValue(step.option_timeout_ms);
    if (optionTimeout === undefined || optionTimeout < 1) {
      add(`步骤 ${stepId} 的 option_timeout_ms 必须是不小于 1 的数字（毫秒）`, 'option_timeout_ms');
    }
  }
  if (step.timeout_ms !== undefined) {
    const timeout = asNumberValue(step.timeout_ms);
    if (timeout === undefined || timeout < 0) {
      add(`步骤 ${stepId} 的 timeout_ms 必须是不小于 0 的数字`, 'timeout_ms');
    }
  }
  if (step.poll_interval !== undefined) {
    const interval = asNumberValue(step.poll_interval);
    if (interval === undefined || interval < 1) {
      add(`步骤 ${stepId} 的 poll_interval 必须是不小于 1 的数字（毫秒）`, 'poll_interval');
    }
  }
  if (action === 'http_get' && !asString(step.url) && !asString(step.path)) {
    add(`步骤 ${stepId} 需要 url 或 path`, 'path');
  }
  if (action === 'download') {
    const hasTrigger = Boolean(asString(step.selector));
    const hasUrl = Boolean(asString(step.url) ?? asString(step.path));
    if (hasTrigger === hasUrl) {
      add(`步骤 ${stepId} 需要 selector（点击下载）或 url/path（直接拉取）二选一`, 'selector');
    }
    const maxBytes = asNumberValue(step.max_bytes);
    if (step.max_bytes !== undefined && (maxBytes === undefined || maxBytes < 1)) {
      add(`步骤 ${stepId} 的 max_bytes 必须是不小于 1 的数字`, 'max_bytes');
    }
  }
  if (action === 'expect_file' || action === 'expect_document') {
    if (!asString(step.file_from) && !asString(step.path)) {
      add(`步骤 ${stepId} 需要 file_from（下载步骤 id）或 path`, 'path');
    }
    const sha = asString(step.sha256);
    if (sha && !/^[a-f0-9]{64}$/i.test(sha)) {
      add(`步骤 ${stepId} 的 sha256 必须是 64 位十六进制`, 'sha256');
    }
  }
  if (action === 'expect_document') {
    const format = asString(step.format);
    if (format && !['auto', 'csv', 'json', 'text', 'txt', 'docx'].includes(format)) {
      add(`步骤 ${stepId} 的 format 只支持 auto、csv、json、text、docx`, 'format');
    }
    const hasCondition =
      (Array.isArray(step.contains) && step.contains.length > 0) ||
      (Array.isArray(step.not_contains) && step.not_contains.length > 0) ||
      Boolean(asString(step.json_path)) ||
      Boolean(asString(step.table_selector));
    if (!hasCondition) {
      add(
        `步骤 ${stepId} 需要 contains、not_contains、json_path 或 table_selector 之一`,
        'contains',
      );
    }
    if (step.has_header !== undefined && typeof step.has_header !== 'boolean') {
      add(`步骤 ${stepId} 的 has_header 必须是布尔值`, 'has_header');
    }
    for (const field of ['contains', 'not_contains']) {
      const value = step[field];
      if (value !== undefined) {
        if (!Array.isArray(value) || value.some((item) => !asString(item))) {
          add(`步骤 ${stepId} 的 ${field} 必须是字符串数组`, field);
        }
      }
    }
  }
  if (action === 'screenshot') {
    const mode = asString(step.mode);
    if (mode && !['viewport', 'full', 'element'].includes(mode)) {
      add(`步骤 ${stepId} 的 mode 只支持 viewport、full、element`, 'mode');
    }
    if (mode === 'element' && !asString(step.selector)) {
      add(`步骤 ${stepId} 使用 element 截图时必须声明 selector`, 'selector');
    }
  }
  if (action === 'assert_data_distinct') {
    if (!asString(step.selector)) {
      add(`步骤 ${stepId} 需要 selector`, 'selector');
    }
    const minDistinct = asNumberValue(step.min_distinct);
    if (minDistinct === undefined || minDistinct < 2) {
      add(`步骤 ${stepId} 的 min_distinct 必须是不小于 2 的整数`, 'min_distinct');
    }
    if (step.data_gate !== undefined) {
      const gate = asString(step.data_gate);
      if (
        !gate ||
        !['not_backfilled', 'not_distinct', 'missing_tier', 'missing_threshold'].includes(gate)
      ) {
        add(
          `步骤 ${stepId} 的 data_gate 只支持 not_backfilled、not_distinct、missing_tier、missing_threshold`,
          'data_gate',
        );
      }
    }
    if (step.tiers !== undefined) {
      const tiers = step.tiers;
      if (!Array.isArray(tiers) || tiers.length === 0 || tiers.some((item) => !asString(item))) {
        add(`步骤 ${stepId} 的 tiers 必须是非空字符串数组`, 'tiers');
      }
      if (step.data_gate !== 'missing_tier') {
        add(`步骤 ${stepId} 的 tiers 只能与 data_gate: missing_tier 同时使用`, 'tiers');
      }
    }
    if (step.data_gate === 'missing_tier' && step.tiers === undefined) {
      add(`步骤 ${stepId} 使用 data_gate: missing_tier 时必须声明 tiers`, 'tiers');
    }
  }
  if (action === 'wait_for_response' || action === 'expect_response') {
    const hasMatcher =
      asString(step.interface) ||
      asString(step.url_contains) ||
      asString(step.url_equals) ||
      asString(step.url_regex);
    if (!hasMatcher) {
      add(
        `步骤 ${stepId} 需要 interface、url_contains、url_equals 或 url_regex 之一`,
        'url_contains',
      );
    }
    if (asString(step.url_regex)) {
      try {
        new RegExp(String(step.url_regex));
      } catch (error) {
        add(`步骤 ${stepId} 的 url_regex 不合法：${(error as Error).message}`, 'url_regex');
      }
    }
    if (step.expect !== undefined && (typeof step.expect !== 'object' || step.expect === null || Array.isArray(step.expect))) {
      add(`步骤 ${stepId} 的 expect 必须是对象`, 'expect');
    }
  }
  return issues;
}
