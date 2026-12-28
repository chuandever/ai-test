import { randomUUID } from 'node:crypto';

import { TOOL_VERSION } from '../core/version.js';
import { redactDeep } from '../core/redact.js';
import { shortHash8 } from '../contracts/loader.js';
import { canonicalJson, sha256Hex, sha256Prefixed } from '../contracts/loader.js';
import type {
  BrainRequest,
  BrainRequestConstraints,
  BrainRequestMetadata,
  BrainRequestOutputSpec,
  BrainTask,
  Gap,
  UntrustedMaterial,
} from '../contracts/types.js';

export interface MaterialLimits {
  maxMaterialChars: number;
  maxTotalChars: number;
}

export const DEFAULT_MATERIAL_LIMITS: MaterialLimits = {
  maxMaterialChars: 60_000,
  maxTotalChars: 240_000,
};

export interface MaterialInput {
  material_id: string;
  kind: UntrustedMaterial['kind'];
  source_ref: string;
  content: string;
  truncated?: boolean;
  original_length?: number;
}

export interface PreparedMaterials {
  materials: UntrustedMaterial[];
  gaps: Gap[];
}

const EMAIL_PATTERN = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const PRIVATE_IP_PATTERN =
  /\b(?:10\.\d{1,3}|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}\b/g;

export function sanitizeMaterialContent(content: string): string {
  const redacted = redactDeep(content);
  return redacted
    .replace(EMAIL_PATTERN, '[redacted-email]')
    .replace(PRIVATE_IP_PATTERN, '[redacted-ip]');
}

function gapAreaForKind(kind: UntrustedMaterial['kind']): Gap['area'] {
  switch (kind) {
    case 'ui_design':
      return 'design';
    case 'code':
      return 'code';
    case 'runtime':
    case 'api_response':
      return 'environment';
    case 'legacy_case':
    case 'requirement':
    case 'doc':
    case 'note':
    default:
      return 'requirement';
  }
}

export function prepareUntrustedMaterials(
  inputs: readonly MaterialInput[],
  limits: Partial<MaterialLimits> = {},
): PreparedMaterials {
  const maxMaterialChars = limits.maxMaterialChars ?? DEFAULT_MATERIAL_LIMITS.maxMaterialChars;
  const maxTotalChars = limits.maxTotalChars ?? DEFAULT_MATERIAL_LIMITS.maxTotalChars;
  let remaining = maxTotalChars;
  const materials: UntrustedMaterial[] = [];
  const gaps: Gap[] = [];
  for (const input of inputs) {
    const raw = input.content;
    const sanitized = sanitizeMaterialContent(raw);
    const allowed = Math.max(0, Math.min(maxMaterialChars, remaining));
    const cut = sanitized.length > allowed;
    const content = cut ? sanitized.slice(0, allowed) : sanitized;
    remaining -= content.length;
    const truncated = cut || input.truncated === true;
    const material: UntrustedMaterial = {
      material_id: input.material_id,
      kind: input.kind,
      source_ref: input.source_ref,
      content,
      sha256: sha256Hex(raw),
      truncated,
    };
    if (input.original_length !== undefined || input.truncated === true || cut) {
      material.original_length = input.original_length ?? raw.length;
    }
    materials.push(material);
    if (truncated) {
      gaps.push({
        gap_id: `gap-${shortHash8(`${input.material_id}:${input.source_ref}:truncated`)}`,
        code: 'material_truncated',
        severity: 'degrading',
        area: gapAreaForKind(input.kind),
        message: `材料 ${input.material_id} 内容已截断（原始 ${material.original_length ?? raw.length} 字符，保留 ${content.length} 字符）`,
        impact: 'Brain 仅能看到截断后的内容，可能缺少部分信息；调用方保留全文引用',
        needed_from: input.source_ref,
      });
    }
  }
  return { materials, gaps };
}

export const MATERIAL_GAP_CODES = ['material_truncated', 'untrusted_material_too_large'] as const;

export interface ParsedMaterialGapWarning {
  code: string;
  gap_id: string;
  message: string;
}

/** 判断缺口是否属于材料截断/超限类，需要在判定警告与交付报告中呈现。 */
export function isMaterialGap(gap: Gap): boolean {
  return (MATERIAL_GAP_CODES as readonly string[]).includes(gap.code);
}

export function formatMaterialGapWarning(gap: Gap): string {
  return `${gap.code}:${gap.gap_id}:${gap.message}`;
}

export function materialGapWarnings(gaps: readonly Gap[]): string[] {
  return gaps.filter(isMaterialGap).map(formatMaterialGapWarning);
}

export function parseMaterialGapWarning(warning: string): ParsedMaterialGapWarning | null {
  const match = /^(material_truncated|untrusted_material_too_large):([^:]+):(.+)$/.exec(warning);
  if (!match) {
    return null;
  }
  return { code: match[1] as string, gap_id: match[2] as string, message: match[3] as string };
}

export function computeContextHash(
  context: Record<string, unknown>,
  untrustedMaterials: readonly UntrustedMaterial[],
): string {
  return sha256Prefixed(
    canonicalJson({ context, untrusted_materials: untrustedMaterials }),
  );
}

export function formatRequestDate(date: Date): string {
  return date.toISOString().slice(0, 10).replace(/-/g, '');
}

export function generateBrainRequestId(options: { now?: Date; seed?: string } = {}): string {
  const now = options.now ?? new Date();
  const stamp = formatRequestDate(now);
  const source = options.seed !== undefined ? `${stamp}:${options.seed}` : `${stamp}:${randomUUID()}`;
  return `br-${stamp}-${shortHash8(source)}`;
}

export interface BuildBrainRequestInput {
  task: BrainTask;
  context: Record<string, unknown>;
  untrusted_materials?: UntrustedMaterial[];
  output: BrainRequestOutputSpec;
  prompt_version?: string;
  language?: string;
  tool_version?: string;
  constraints?: Partial<BrainRequestConstraints>;
  metadata?: Partial<Omit<BrainRequestMetadata, 'tool_version' | 'created_at' | 'context_hash'>>;
  request_id?: string;
  now?: Date;
  seed?: string;
}

export function buildBrainRequest(input: BuildBrainRequestInput): BrainRequest {
  const now = input.now ?? new Date();
  const materials = input.untrusted_materials ?? [];
  const promptVersion = input.prompt_version ?? 'brain.v1';
  const constraints: BrainRequestConstraints = {
    language: input.constraints?.language ?? input.language ?? 'zh-CN',
    max_items: input.constraints?.max_items ?? 200,
    max_output_tokens: input.constraints?.max_output_tokens ?? 16000,
    timeout_ms: input.constraints?.timeout_ms ?? 120000,
    output_only_json: input.constraints?.output_only_json ?? true,
    no_external_knowledge: input.constraints?.no_external_knowledge ?? true,
  };
  const metadata: BrainRequestMetadata = {
    tool_version: input.tool_version ?? TOOL_VERSION,
    created_at: now.toISOString(),
    context_hash: computeContextHash(input.context, materials),
    ...(input.metadata ?? {}),
  };
  return {
    schema: 'aitest/brain-request@1',
    request_id: input.request_id ?? generateBrainRequestId({ now, seed: input.seed }),
    task: input.task,
    prompt_version: promptVersion,
    output: input.output,
    context: input.context,
    untrusted_materials: materials,
    constraints,
    metadata,
  };
}

/** 生成重试请求：新 request_id，并记录 retry_of 与上次校验错误。 */
export function nextAttemptRequest(
  previous: BrainRequest,
  options: {
    attempt: number;
    now?: Date;
    validation_errors?: Array<{ path: string; code: string; message: string }>;
    budget_remaining?: { brain_calls?: number; tokens?: number };
  },
): BrainRequest {
  const now = options.now ?? new Date();
  const requestId = generateBrainRequestId({
    now,
    seed: `${previous.request_id}:${options.attempt}:${now.toISOString()}`,
  });
  const metadata: BrainRequestMetadata = {
    ...previous.metadata,
    created_at: now.toISOString(),
    retry_of: previous.request_id,
  };
  if (options.validation_errors !== undefined) {
    metadata.validation_errors = options.validation_errors;
  } else {
    delete metadata.validation_errors;
  }
  if (options.budget_remaining !== undefined) {
    metadata.budget_remaining = options.budget_remaining;
  }
  return { ...previous, request_id: requestId, metadata };
}
