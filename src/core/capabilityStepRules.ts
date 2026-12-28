import { parseCheckSpec } from './checkSpec.js';
import { containsSecretReference } from './template.js';
import type { CapabilityCheckSpec } from '../types.js';

export const CAPABILITY_EXPECT_ALLOWED_KEYS = [
  'status',
  'path',
  'request',
  'json_path',
  'equals',
  'exists',
  'contains',
  'ui',
  'same_as',
] as const;

const EXPECT_ALLOWED_KEY_SET = new Set<string>(CAPABILITY_EXPECT_ALLOWED_KEYS);

const ALLOWED_SCOPE_FIELDS: Record<string, ReadonlySet<string>> = {
  run: new Set(['id', 'short']),
  env: new Set(['id', 'base_url']),
  project: new Set(['id', 'name']),
};

const TEMPLATE_PATTERN = /\$\{([^}]+)\}/g;

export interface CapabilityStepRuleInputSpec {
  type?: string;
  required?: boolean;
  default?: unknown;
  description?: string;
}

export interface CapabilityStepRuleIssue {
  path: string;
  code: string;
  message: string;
}

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function capabilityStepTemplateRoots(value: unknown): Set<string> {
  const roots = new Set<string>();
  for (const expression of templateExpressions(value)) {
    const root = (expression.split('.')[0] ?? '').trim();
    if (root.length > 0) {
      roots.add(root);
    }
  }
  return roots;
}

function templateExpressions(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') {
    for (const match of value.matchAll(TEMPLATE_PATTERN)) {
      if (match[1]) {
        out.push(match[1].trim());
      }
    }
    return out;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      templateExpressions(item, out);
    }
    return out;
  }
  if (isRecord(value)) {
    for (const item of Object.values(value)) {
      templateExpressions(item, out);
    }
  }
  return out;
}

/** 校验能力步骤 input 的键白名单与必填输入（null/空字符串视为缺失）。 */
export function validateCapabilityStepInput(
  inputs: Readonly<Record<string, CapabilityStepRuleInputSpec>>,
  capabilityId: string,
  rawInput: unknown,
  path: string,
): CapabilityStepRuleIssue[] {
  const issues: CapabilityStepRuleIssue[] = [];
  if (rawInput !== undefined && !isRecord(rawInput)) {
    issues.push({ path, code: 'case_static_invalid', message: '能力步骤 input 必须是对象' });
    return issues;
  }
  const input = isRecord(rawInput) ? rawInput : {};
  for (const name of Object.keys(input)) {
    if (!Object.hasOwn(inputs, name)) {
      issues.push({
        path: `${path}.${name}`,
        code: 'case_static_invalid',
        message: `能力 ${capabilityId} 未声明输入：${name}`,
      });
    }
  }
  for (const [name, spec] of Object.entries(inputs)) {
    const value = input[name];
    if (
      (value === undefined || value === null || value === '') &&
      spec.required === true &&
      spec.default === undefined
    ) {
      issues.push({
        path: `${path}.${name}`,
        code: 'case_static_invalid',
        message: `能力 ${capabilityId} 缺少必填输入：${name}`,
      });
    }
  }
  return issues;
}

/**
 * 校验能力步骤模板引用：仅允许已声明句柄的 `${<handle>.result.<JSON 字段路径>}`
 * 写法与允许变量，禁止 `${secret:...}` 凭据引用。
 */
export function validateCapabilityStepTemplates(
  value: unknown,
  path: string,
  allowedHandles: ReadonlySet<string>,
): CapabilityStepRuleIssue[] {
  if (value === undefined) {
    return [];
  }
  if (containsSecretReference(value)) {
    return [
      {
        path,
        code: 'case_static_invalid',
        message: '步骤 input/expect/idempotency_key 不得包含 ${secret:...} 凭据引用',
      },
    ];
  }
  const issues: CapabilityStepRuleIssue[] = [];
  for (const expression of templateExpressions(value)) {
    const segments = expression.split('.').map((segment) => segment.trim());
    const root = segments[0] ?? '';
    const rest = segments.slice(1);
    if (Object.hasOwn(ALLOWED_SCOPE_FIELDS, root)) {
      if (!ALLOWED_SCOPE_FIELDS[root]?.has(rest.join('.'))) {
        issues.push({
          path,
          code: 'case_static_invalid',
          message: `模板变量不在允许字段内：\${${expression}}`,
        });
      }
      continue;
    }
    if (allowedHandles.has(root)) {
      if (rest.length === 0 || rest.every((segment) => segment.length === 0)) {
        issues.push({
          path,
          code: 'case_static_invalid',
          message: `句柄模板必须包含字段路径且符合 \${<handle>.result.<JSON 字段路径>}：\${${expression}}`,
        });
      } else if (rest[0] !== 'result' || rest.length < 2 || rest[1]?.length === 0) {
        issues.push({
          path,
          code: 'case_static_invalid',
          message: `句柄模板唯一写法为 \${<handle>.result.<JSON 字段路径>}，不支持 \${${expression}}`,
        });
      }
      continue;
    }
    issues.push({
      path,
      code: 'case_static_invalid',
      message: `模板变量引用了未声明句柄或未知作用域：\${${expression}}`,
    });
  }
  return issues;
}

/**
 * 校验只读能力步骤 expect：必须是单个断言对象，键仅允许状态码/字段路径/断言值集合，
 * 显式拒绝 `json`/`assertions`/未知键而非静默忽略。
 */
export function validateCapabilityStepExpect(
  rawExpect: unknown,
  path: string,
): { check?: CapabilityCheckSpec; issues: CapabilityStepRuleIssue[] } {
  const issues: CapabilityStepRuleIssue[] = [];
  if (rawExpect === undefined) {
    return { issues };
  }
  if (!isRecord(rawExpect)) {
    issues.push({ path, code: 'case_static_invalid', message: 'expect 必须是对象' });
    return { issues };
  }
  for (const key of Object.keys(rawExpect)) {
    if (!EXPECT_ALLOWED_KEY_SET.has(key)) {
      const detail =
        key === 'json' || key === 'assertions'
          ? '不支持 json 数组或 assertions 数组'
          : '不在允许键集合内';
      issues.push({
        path: `${path}.${key}`,
        code: 'case_static_invalid',
        message: `expect 含不允许的键 ${key}（${detail}）；允许键：${CAPABILITY_EXPECT_ALLOWED_KEYS.join('/')}`,
      });
    }
  }
  if (issues.length > 0) {
    return { issues };
  }
  const parseErrors: string[] = [];
  const parsed = parseCheckSpec(rawExpect, parseErrors, 'expect');
  for (const message of parseErrors) {
    issues.push({ path, code: 'case_static_invalid', message });
  }
  return { check: parsed, issues };
}

/** 能力步骤契约与相位规则的通用说明文本（注入 plan/design 上下文）。 */
export function capabilityStepContractText(): string {
  return `能力步骤契约：只读能力步骤 expect 仅允许单个断言对象，允许键 ${CAPABILITY_EXPECT_ALLOWED_KEYS.join('/')}（不支持 json 数组或 assertions 数组，未知键一律 case_static_invalid 不得静默忽略）；写能力步骤不得声明 expect；input 键必须属于该能力 inputs 且必填输入（required=true 且无 default）齐全且非空；句柄字段模板唯一写法 \${<handle>.result.<JSON 字段路径>}（不支持 \${<handle>.<字段>} 简写或无字段路径）；其余模板变量仅允许 \${run.id}、\${run.short}、\${env.id}、\${env.base_url}、\${project.id}、\${project.name}，input/expect/idempotency_key 禁止 \${secret:...}；cleanup_data 只能引用已声明句柄（含 expect_rejection 条件句柄），同一句柄只允许清理一次，恢复类（restore）先于删除类（cleanup）声明；expect_rejection 仅写能力步骤可用，status 为 400–499 非空整数数组、body_contains 为非空字符串。能力步骤契约仅适用于写批次（write_sandbox）；只读批次（readonly/api_data/visual_a11y）表达项目读能力一律使用只读动作（如 http_get/http_request 必须声明 path 或 url 并配 expect，路径取自 system_model/接口契约/需求材料，不得硬编码项目名/接口路径），不得生成 seed_data/cleanup_data 能力步骤，也不得给只读动作附加 capability/input/handle/expect_rejection/idempotency_key（这五个字段仅允许写用例能力步骤，G4 检出即 case_static_invalid）。`;
}
