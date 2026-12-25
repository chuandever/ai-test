import { redactEvidenceText } from '../core/redact.js';

export interface ReproCaseSource {
  steps?: Array<Record<string, unknown>>;
  raw?: Record<string, unknown>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function joinUrl(baseUrl: string | undefined, url: string | undefined): string | undefined {
  if (!url) {
    return undefined;
  }
  if (!baseUrl || !url.startsWith('/')) {
    return url;
  }
  return `${baseUrl.replace(/\/+$/, '')}${url}`;
}

function collectSteps(input: ReproCaseSource): Array<Record<string, unknown>> {
  if (Array.isArray(input.steps)) {
    return input.steps.filter(isRecord);
  }
  if (input.raw && Array.isArray(input.raw.steps)) {
    return input.raw.steps.filter(isRecord);
  }
  return [];
}

function describeStep(step: Record<string, unknown>, baseUrl: string | undefined): string {
  const action = asString(step.action) ?? 'unknown';
  const selector = asString(step.selector);
  const url = joinUrl(baseUrl, asString(step.url) ?? asString(step.path));
  const text = asString(step.text);
  const contains = asString(step.contains) ?? asString(step.expect_url_contains);
  const waitSelector = asString(step.wait_selector);
  const valueRef = asString(step.value_ref);
  const method = asString(step.method) ?? 'POST';
  const name = asString(step.name);
  switch (action) {
    case 'goto':
      return `访问 ${url ?? selector ?? ''}`.trim();
    case 'fill':
      return `在 ${selector ?? ''} 填入 ${valueRef ?? '***'}`;
    case 'click':
    case 'click_link':
      return `点击 ${selector ?? text ?? ''}`.trim();
    case 'hover':
      return `悬停 ${selector ?? text ?? ''}`.trim();
    case 'select':
    case 'choose':
      return `在 ${selector ?? ''} 选择 ${text ?? valueRef ?? '***'}`;
    case 'press':
      return `在 ${selector ?? ''} 按键 ${text ?? '***'}`;
    case 'wait':
    case 'wait_for_response':
      return `等待 ${waitSelector ?? text ?? selector ?? ''}`.trim();
    case 'expect_visible':
      return `确认 ${selector ?? ''} 可见`;
    case 'expect_text':
      return `确认 ${selector ?? ''} 文本包含 ${contains ?? ''}`;
    case 'expect_value':
      return `确认 ${selector ?? ''} 值为 ${asString(step.equals) ?? '***'}`;
    case 'expect_count':
      return `确认 ${selector ?? ''} 数量为 ${String(step.equals ?? step.count ?? '')}`;
    case 'expect_url':
      return `确认地址包含 ${contains ?? ''}`;
    case 'http_get':
      return `请求 GET ${url ?? selector ?? ''}`.trim();
    case 'http_request':
      return `请求 ${method} ${url ?? selector ?? ''}`.trim();
    case 'screenshot':
      return '截图取证';
    case 'expect_response':
      return `确认响应 ${
        step.status !== undefined ? String(step.status) : asString(step.equals) ?? ''
      }`.trim();
    case 'expect_file':
    case 'expect_document':
      return `校验 ${name ?? '文件'} 内容`;
    case 'login':
      return `以 ${asString(step.role) ?? '给定角色'} 登录`;
    default: {
      const target = selector ?? text ?? url ?? name;
      return `执行 ${action}${target ? `（${target}）` : ''}`;
    }
  }
}

/** 由用例步骤生成可读复现步骤；不输出明文输入值，并在末尾统一脱敏。 */
export function buildReproSteps(
  caseId: string,
  input: ReproCaseSource,
  baseUrl?: string,
): string[] {
  const steps = collectSteps(input);
  if (steps.length === 0) {
    return [`执行用例 ${caseId}`];
  }
  return steps.map((step, index) => {
    const line = describeStep(step, baseUrl);
    return `${index + 1}. ${redactEvidenceText(line)}`;
  });
}
