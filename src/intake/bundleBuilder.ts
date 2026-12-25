import path from 'node:path';

import YAML from 'yaml';

import { errorMessage } from '../core/errors.js';
import { copyFileEnsured, ensureDir, writeTextFile } from '../core/fsx.js';
import { TOOL_VERSION } from '../core/version.js';
import { V1Error } from '../contracts/errors.js';
import { canonicalJson, sha256Hex, shortHash8, validateWithSchema } from '../contracts/loader.js';
import type { Assumption, InputBundle, Material, TaskSpec } from '../contracts/types.js';
import { areaForMaterialKind, assignGapIds, dedupeGaps, makeGap } from './gaps.js';
import {
  assertSafeEndpointValue,
  sanitizeLocator,
  sanitizeText,
  unsafeUrlReason,
  validateCredentialRefs,
} from './credentials.js';
import { getDefaultAdapterRegistry } from './registry.js';
import type {
  AdapterOutcome,
  GapLike,
  IntakeAdapterContext,
  IntakeEnvironmentInput,
  IntakeMaterialInput,
  IntakeOptions,
  IntakeRequest,
  IntakeResult,
  IntakeTaskInput,
  NormalizedEnvironment,
} from './types.js';

const BUNDLE_ID_PATTERN = /^bundle-[0-9a-f]{8}$/;
const MATERIAL_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const CONTENT_EXTENSION_PATTERN = /^\.[A-Za-z0-9_-]{1,16}$/;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const AUTONOMY_LEVELS = new Set(['L1', 'L2', 'L3']);
const EXECUTION_MODES = new Set(['readonly', 'readonly_then_write', 'full']);
const WRITE_STATUSES = new Set(['denied', 'pending_authorization', 'approved']);
const RESET_MODES = new Set(['script', 'manual', 'none']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isPlainObject(value: unknown): boolean {
  return isRecord(value);
}

function inputInvalid(message: string, field: string, extra: Record<string, unknown> = {}): V1Error {
  return new V1Error('INPUT_INVALID', message, {
    reasonCode: 'validation_failed',
    details: { field, ...extra },
  });
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((item): item is string => typeof item === 'string');
}

function sanitizeGap(gap: GapLike): GapLike {
  const result: Record<string, unknown> = { ...(gap as unknown as Record<string, unknown>) };
  for (const key of ['message', 'impact', 'needed_from'] as const) {
    if (typeof result[key] === 'string') {
      result[key] = sanitizeText(result[key] as string);
    }
  }
  return result as unknown as GapLike;
}

function sanitizeAssumption(assumption: Assumption): Assumption {
  const result: Record<string, unknown> = { ...(assumption as unknown as Record<string, unknown>) };
  if (typeof result.statement === 'string') {
    result.statement = sanitizeText(result.statement);
  }
  if (Array.isArray(result.source_refs)) {
    result.source_refs = result.source_refs.map((ref) =>
      typeof ref === 'string' ? sanitizeText(ref) : ref,
    );
  }
  return result as unknown as Assumption;
}

function sanitizeOutcome(outcome: AdapterOutcome): AdapterOutcome {
  const raw = outcome as unknown as Record<string, unknown>;
  const extractedRaw: Record<string, unknown> = isPlainObject(raw.extracted)
    ? (raw.extracted as Record<string, unknown>)
    : {};
  const extractedStatus = extractedRaw.status;
  const extracted: AdapterOutcome['extracted'] = {
    ...(extractedRaw as AdapterOutcome['extracted']),
    status:
      extractedStatus === 'ok' || extractedStatus === 'degraded' || extractedStatus === 'unsupported'
        ? extractedStatus
        : 'degraded',
    ...(typeof extractedRaw.text === 'string' ? { text: sanitizeText(extractedRaw.text) } : {}),
    ...(typeof extractedRaw.summary === 'string' ? { summary: sanitizeText(extractedRaw.summary) } : {}),
    ...(typeof extractedRaw.structured_ref === 'string'
      ? { structured_ref: sanitizeText(extractedRaw.structured_ref) }
      : {}),
  };
  const rawGaps = Array.isArray(raw.gaps) ? raw.gaps : [];
  const gaps = rawGaps
    .filter((gap): gap is GapLike => isPlainObject(gap))
    .map((gap) => sanitizeGap(gap));
  if (raw.gaps !== undefined && !Array.isArray(raw.gaps)) {
    gaps.push(
      makeGap(
        'adapter_outcome_invalid',
        'degrading',
        'requirement',
        '材料适配器未返回 gaps 数组',
        '适配器输出未按契约返回数组，缺口信息被忽略',
      ),
    );
  }
  const assumptions = Array.isArray(raw.assumptions)
    ? raw.assumptions
        .filter((item): item is Assumption => isPlainObject(item))
        .map((item) => sanitizeAssumption(item))
    : undefined;
  const environment = isPlainObject(raw.environment) ? (raw.environment as NormalizedEnvironment) : undefined;
  const entryPoints = Array.isArray(raw.entry_points)
    ? (raw.entry_points as Array<{ role?: string; url: string }>)
    : undefined;
  return {
    adapter: typeof raw.adapter === 'string' && raw.adapter.length > 0 ? raw.adapter : 'unknown',
    ...(typeof raw.title === 'string' ? { title: sanitizeText(raw.title) } : {}),
    extracted,
    ...(typeof raw.content === 'string' ? { content: sanitizeText(raw.content) } : {}),
    ...(typeof raw.contentExtension === 'string' ? { contentExtension: raw.contentExtension } : {}),
    ...(typeof raw.sourceFile === 'string' ? { sourceFile: raw.sourceFile } : {}),
    ...(typeof raw.sha256 === 'string' ? { sha256: raw.sha256 } : {}),
    gaps,
    ...(assumptions !== undefined ? { assumptions } : {}),
    ...(environment !== undefined ? { environment } : {}),
    ...(entryPoints !== undefined ? { entry_points: entryPoints } : {}),
    ...(typeof raw.notes === 'string' ? { notes: sanitizeText(raw.notes) } : {}),
  };
}

function sanitizeEntryPoint(
  point: { role?: string; url: string },
  field: string,
): { role?: string; url: string } {
  const url = point.url.trim();
  const reason = unsafeUrlReason(url, 'http://placeholder.local');
  if (reason !== undefined) {
    throw inputInvalid(`入口 URL 不得包含凭据（${reason}）`, field);
  }
  return {
    url: sanitizeText(url),
    ...(point.role !== undefined && point.role.trim().length > 0
      ? { role: sanitizeText(point.role.trim()) }
      : {}),
  };
}

function assignMaterialIds(inputs: readonly IntakeMaterialInput[]): IntakeMaterialInput[] {
  const used = new Set<string>();
  return inputs.map((input, index) => {
    const explicit = typeof input.material_id === 'string' ? input.material_id.trim() : '';
    let id = explicit;
    if (id.length > 0) {
      if (!MATERIAL_ID_PATTERN.test(id)) {
        throw inputInvalid(`材料 ID 不合法：${id}`, `materials[${index}].material_id`);
      }
      if (used.has(id)) {
        throw inputInvalid(`材料 ID 重复：${id}`, `materials[${index}].material_id`);
      }
    } else {
      let counter = index + 1;
      do {
        id = `mat-${String(counter).padStart(3, '0')}`;
        counter += 1;
      } while (used.has(id));
    }
    used.add(id);
    return { ...input, material_id: id };
  });
}

function mergeEnvironment(
  environments: IntakeEnvironmentInput[],
  incoming: NormalizedEnvironment,
  gaps: GapLike[],
): void {
  const index = environments.findIndex(
    (item) =>
      (incoming.id !== undefined && item.id === incoming.id) ||
      (incoming.base_url !== undefined && item.base_url === incoming.base_url),
  );
  if (index === -1) {
    environments.push({ ...incoming });
    return;
  }
  const target = environments[index];
  if (target === undefined) {
    return;
  }
  if (incoming.base_url !== undefined && target.base_url !== undefined && incoming.base_url !== target.base_url) {
    gaps.push(
      makeGap(
        'environment_conflict',
        'degrading',
        'environment',
        `环境 ${target.id ?? target.base_url} 的 base_url 存在多个来源：${target.base_url} / ${incoming.base_url}`,
        '以任务输入中的环境地址为准，环境说明中的地址被忽略',
      ),
    );
    return;
  }
  target.id = target.id ?? incoming.id;
  target.base_url = target.base_url ?? incoming.base_url;
  if ((target.allowed_hosts === undefined || target.allowed_hosts.length === 0) && incoming.allowed_hosts !== undefined) {
    target.allowed_hosts = [...incoming.allowed_hosts];
  }
  target.auth = target.auth ?? incoming.auth;
  target.reset = target.reset ?? incoming.reset;
}

interface NormalizedEnv {
  id: string;
  base_url: string;
  allowed_hosts: string[];
  auth?: {
    enabled: boolean;
    login_path?: string;
    success_url_contains?: string;
    credential_refs?: { username?: string; password?: string };
  };
  reset?: { mode: 'script' | 'manual' | 'none'; ref?: string };
}

function normalizeEnvironments(
  raw: readonly IntakeEnvironmentInput[],
  rawGaps: GapLike[],
  assumptions: Assumption[],
  assumptionIds: { next: () => string },
): NormalizedEnv[] {
  const result: NormalizedEnv[] = [];
  raw.forEach((env, index) => {
    const field = `target.environments[${index}]`;
    if (!isPlainObject(env)) {
      throw inputInvalid(`环境配置必须是对象（${field}）`, field);
    }
    const baseUrl = typeof env.base_url === 'string' ? env.base_url.trim() : '';
    if (baseUrl.length === 0) {
      rawGaps.push(
        makeGap(
          'input_missing_target',
          'blocking',
          'environment',
          `目标环境 ${env.id ?? index} 缺少 base_url`,
          '无法定位被测系统入口，任务无法开始理解与执行',
          { needed_from: '任务方' },
        ),
      );
      return;
    }
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(baseUrl);
    } catch {
      throw inputInvalid('base_url 不是合法 URL', `${field}.base_url`);
    }
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      throw inputInvalid('base_url 仅支持 http/https', `${field}.base_url`);
    }
    const baseUrlReason = unsafeUrlReason(baseUrl);
    if (baseUrlReason !== undefined) {
      throw inputInvalid(`base_url 不得包含凭据（${baseUrlReason}）`, `${field}.base_url`);
    }
    let id = typeof env.id === 'string' ? env.id.trim() : '';
    if (id.length === 0) {
      id = `env-${index + 1}`;
      assumptions.push({
        assumption_id: assumptionIds.next(),
        statement: `环境 ${index + 1} 未提供 id，按 ${id} 命名`,
        source_refs: [`target:${baseUrl}`],
        confidence: 'medium',
        status: 'accepted',
      });
    }
    let allowedHosts = asStringArray(env.allowed_hosts).map((item) => item.trim()).filter((item) => item.length > 0);
    if (allowedHosts.length === 0) {
      allowedHosts = [parsedUrl.hostname];
      assumptions.push({
        assumption_id: assumptionIds.next(),
        statement: `环境 ${id} 未提供 allowed_hosts，按 base_url 主机名 ${parsedUrl.hostname} 推导`,
        source_refs: [`target:${baseUrl}`],
        confidence: 'high',
        status: 'accepted',
      });
    }
    if (typeof env.auth?.login_path === 'string') {
      assertSafeEndpointValue(env.auth.login_path, `${field}.auth.login_path`);
    }
    if (typeof env.auth?.success_url_contains === 'string') {
      assertSafeEndpointValue(env.auth.success_url_contains, `${field}.auth.success_url_contains`);
    }
    if (typeof env.reset?.ref === 'string') {
      assertSafeEndpointValue(env.reset.ref, `${field}.reset.ref`);
    }
    validateCredentialRefs(env.auth?.credential_refs, `${field}.auth.credential_refs`);
    let auth: NormalizedEnv['auth'];
    if (env.auth !== undefined) {
      if (!isPlainObject(env.auth)) {
        throw inputInvalid(`auth 必须是对象（${field}.auth）`, `${field}.auth`);
      }
      const refs = env.auth.credential_refs;
      auth = {
        enabled: typeof env.auth.enabled === 'boolean' ? env.auth.enabled : refs !== undefined,
        ...(typeof env.auth.login_path === 'string' && env.auth.login_path.trim().length > 0
          ? { login_path: env.auth.login_path.trim() }
          : {}),
        ...(typeof env.auth.success_url_contains === 'string' && env.auth.success_url_contains.trim().length > 0
          ? { success_url_contains: env.auth.success_url_contains.trim() }
          : {}),
        ...(refs !== undefined
          ? {
              credential_refs: {
                ...(typeof refs.username === 'string' ? { username: refs.username } : {}),
                ...(typeof refs.password === 'string' ? { password: refs.password } : {}),
              },
            }
          : {}),
      };
    }
    let reset: NormalizedEnv['reset'];
    if (env.reset !== undefined) {
      if (!isPlainObject(env.reset)) {
        throw inputInvalid(`reset 必须是对象（${field}.reset）`, `${field}.reset`);
      }
      const mode = env.reset.mode ?? 'none';
      if (!RESET_MODES.has(String(mode))) {
        throw inputInvalid(`reset.mode 不合法：${String(mode)}`, `${field}.reset.mode`);
      }
      reset = {
        mode: mode as 'script' | 'manual' | 'none',
        ...(typeof env.reset.ref === 'string' && env.reset.ref.trim().length > 0 ? { ref: env.reset.ref.trim() } : {}),
      };
    }
    const normalized: NormalizedEnv = {
      id,
      base_url: baseUrl,
      allowed_hosts: allowedHosts,
      ...(auth !== undefined ? { auth } : {}),
      ...(reset !== undefined ? { reset } : {}),
    };
    result.push(normalized);
    if (auth !== undefined && auth.enabled) {
      const refs = auth.credential_refs;
      if (refs?.username === undefined || refs.password === undefined) {
        rawGaps.push(
          makeGap(
            'missing_credentials',
            'degrading',
            'access',
            `环境 ${id} 启用了认证但缺少完整的凭据引用（username/password）`,
            '登录后的页面与权限场景无法自动探索，需任务方补充 env:/file: 引用',
            { needed_from: '任务方' },
          ),
        );
      }
    } else if (auth === undefined) {
      rawGaps.push(
        makeGap(
          'auth_not_configured',
          'info',
          'access',
          `环境 ${id} 未配置认证信息，按匿名访问处理`,
          '需要登录的页面与权限场景可能无法覆盖',
        ),
      );
    }
    if (reset === undefined || reset.mode === 'none') {
      rawGaps.push(
        makeGap('no_reset_plan', 'info', 'data', `环境 ${id} 未提供数据重置方式`, '重复运行与写操作清理需人工确认'),
      );
    }
  });
  if (raw.length === 0) {
    rawGaps.push(
      makeGap(
        'input_missing_target',
        'blocking',
        'environment',
        '缺少目标环境入口（target.environments 为空）',
        '无法定位被测系统入口，任务无法开始理解与执行',
        { needed_from: '任务方' },
      ),
    );
  }
  return result;
}

function normalizeTask(
  raw: IntakeTaskInput | undefined,
  projectLanguage: string | undefined,
  rawGaps: GapLike[],
  assumptions: Assumption[],
  assumptionIds: { next: () => string },
): TaskSpec {
  const goal = typeof raw?.goal === 'string' ? sanitizeText(raw.goal.trim()) : '';
  if (goal.length === 0) {
    rawGaps.push(
      makeGap('input_missing_goal', 'blocking', 'requirement', '缺少测试目标（task.goal）', '无法生成测试计划与验收覆盖', {
        needed_from: '任务方',
      }),
    );
  }
  const inScope = asStringArray(raw?.scope?.in_scope)
    .map((item) => sanitizeText(item.trim()))
    .filter((item) => item.length > 0);
  const outOfScope = asStringArray(raw?.scope?.out_of_scope)
    .map((item) => sanitizeText(item.trim()))
    .filter((item) => item.length > 0);
  if (inScope.length === 0) {
    rawGaps.push(
      makeGap('missing_scope', 'degrading', 'requirement', '未声明测试范围（in_scope 为空）', '计划阶段可能覆盖不足或范围漂移'),
    );
  }
  const criteria: TaskSpec['acceptance_criteria'] = [];
  for (const item of raw?.acceptance_criteria ?? []) {
    if (isRecord(item) && typeof item.id === 'string' && typeof item.text === 'string') {
      criteria.push({
        id: sanitizeText(item.id),
        text: sanitizeText(item.text),
        ...(typeof item.source_ref === 'string' ? { source_ref: sanitizeText(item.source_ref) } : {}),
      });
    }
  }
  if (criteria.length === 0) {
    rawGaps.push(
      makeGap('missing_acceptance_criteria', 'degrading', 'requirement', '未提供验收标准（acceptance_criteria 为空）', '验收覆盖与判定依据不足'),
    );
  }
  const autonomy = raw?.autonomy_level ?? 'L1';
  if (!AUTONOMY_LEVELS.has(String(autonomy))) {
    throw inputInvalid(`autonomy_level 不合法：${String(autonomy)}`, 'task.autonomy_level');
  }
  const executionMode = raw?.execution_mode ?? 'readonly';
  if (!EXECUTION_MODES.has(String(executionMode))) {
    throw inputInvalid(`execution_mode 不合法：${String(executionMode)}`, 'task.execution_mode');
  }
  if (raw?.execution_mode === undefined) {
    assumptions.push({
      assumption_id: assumptionIds.next(),
      statement: '未声明 execution_mode，按默认只读（readonly）处理',
      source_refs: [],
      confidence: 'high',
      status: 'accepted',
    });
  }
  const deliveryRaw = raw?.delivery ?? {};
  const formats = asStringArray(deliveryRaw.formats).filter((item) => item.length > 0);
  const delivery: TaskSpec['delivery'] = {
    formats: formats.length > 0 ? formats : ['json', 'markdown'],
    language:
      typeof deliveryRaw.language === 'string' && deliveryRaw.language.trim().length > 0
        ? deliveryRaw.language.trim()
        : (projectLanguage ?? 'zh-CN'),
    include_evidence: typeof deliveryRaw.include_evidence === 'boolean' ? deliveryRaw.include_evidence : true,
  };
  return {
    ...(typeof raw?.task_id === 'string' && raw.task_id.trim().length > 0 ? { task_id: raw.task_id.trim() } : {}),
    goal,
    scope: { in_scope: inScope, out_of_scope: outOfScope },
    acceptance_criteria: criteria,
    autonomy_level: autonomy,
    delivery,
    execution_mode: executionMode,
  };
}

function normalizeExecution(
  raw: IntakeRequest['execution'] | undefined,
  environmentIds: string[],
): InputBundle['execution'] {
  const defaults = {
    status: 'denied',
    allowed_ops: [] as string[],
    allowed_environments: environmentIds,
    allowed_scopes: [] as string[],
    approval_ref: null as string | null,
    max_writes_per_run: 0,
    rollback: 'auto',
    forbidden_ops: ['*'],
    allow_irreversible: false,
  };
  let writePolicy: Record<string, unknown> = defaults;
  if (raw?.write_policy !== undefined) {
    if (!isRecord(raw.write_policy)) {
      throw inputInvalid('execution.write_policy 必须是对象', 'execution.write_policy');
    }
    const status = raw.write_policy.status ?? defaults.status;
    if (!WRITE_STATUSES.has(String(status))) {
      throw inputInvalid(`write_policy.status 不合法：${String(status)}`, 'execution.write_policy.status');
    }
    writePolicy = { ...defaults, ...raw.write_policy, status };
  }
  const capabilities = asStringArray(raw?.capabilities_available);
  return {
    write_policy: writePolicy,
    capabilities_available: capabilities,
    ...(isRecord(raw?.budget) ? { budget: raw.budget } : {}),
    ...(raw?.existing_case_refs !== undefined ? { existing_case_refs: asStringArray(raw.existing_case_refs) } : {}),
  };
}

function normalizeContentExtension(outcome: AdapterOutcome): string {
  const raw = outcome.contentExtension;
  if (raw !== undefined && CONTENT_EXTENSION_PATTERN.test(raw)) {
    return raw;
  }
  if (outcome.sourceFile !== undefined) {
    return '.bin';
  }
  return outcome.content !== undefined ? '.md' : '.json';
}

function placeholderContent(
  materialId: string,
  outcome: AdapterOutcome,
  input: IntakeMaterialInput,
  locator: string,
): string {
  return JSON.stringify(
    {
      material_id: materialId,
      status: outcome.extracted.status,
      summary: outcome.extracted.summary ?? null,
      ...(outcome.extracted.structured_ref !== undefined
        ? { structured_ref: outcome.extracted.structured_ref }
        : {}),
      source: { kind: input.source.kind, locator },
    },
    null,
    2,
  );
}

function buildMaterial(
  outcome: AdapterOutcome,
  input: IntakeMaterialInput,
  bundleId: string,
  capturedAt: string,
): { material: Material; content?: string; sourceFile?: string } {
  const materialId = input.material_id ?? 'mat-001';
  const contentExtension = normalizeContentExtension(outcome);
  const contentRef = `inputs/${bundleId}/materials/${materialId}${contentExtension}`;
  const locator = sanitizeLocator(input.source.locator);
  const hash =
    input.source.sha256 ??
    outcome.sha256 ??
    (outcome.content !== undefined ? sha256Hex(outcome.content) : undefined);
  const notes = [input.notes, outcome.notes === input.notes ? undefined : outcome.notes]
    .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    .map((item) => sanitizeText(item))
    .join('；');
  const material: Material = {
    material_id: materialId,
    kind: input.kind,
    adapter: outcome.adapter,
    source: {
      ...input.source,
      locator,
      ...(hash !== undefined ? { sha256: hash } : {}),
    },
    ...(input.title ?? outcome.title
      ? { title: sanitizeText((input.title ?? outcome.title) as string) }
      : {}),
    content_ref: contentRef,
    extracted: outcome.extracted,
    trust: input.trust ?? 'untrusted',
    captured_at: input.captured_at ?? capturedAt,
    ...(notes.length > 0 ? { notes } : {}),
  };
  const content =
    outcome.content ??
    (outcome.sourceFile === undefined
      ? placeholderContent(materialId, outcome, input, locator)
      : undefined);
  return {
    material,
    ...(content !== undefined ? { content } : {}),
    ...(outcome.sourceFile !== undefined ? { sourceFile: outcome.sourceFile } : {}),
  };
}

function createIdSequence(prefix: string, used: Set<string>): { next: () => string } {
  let counter = 1;
  return {
    next: () => {
      for (;;) {
        const candidate = `${prefix}-${String(counter).padStart(3, '0')}`;
        counter += 1;
        if (!used.has(candidate)) {
          used.add(candidate);
          return candidate;
        }
      }
    },
  };
}

function computeBundleId(request: IntakeRequest, createdAt: string): string {
  if (request.bundle_id !== undefined) {
    if (!BUNDLE_ID_PATTERN.test(request.bundle_id)) {
      throw inputInvalid(`bundle_id 格式不合法：${request.bundle_id}`, 'bundle_id');
    }
    return request.bundle_id;
  }
  const seeds = (request.materials ?? []).map((material) => ({
    ...material,
    content: material.content !== undefined ? sha256Hex(material.content) : undefined,
  }));
  const seed = canonicalJson({
    project: request.project ?? null,
    task: request.task ?? null,
    target: request.target ?? null,
    materials: seeds,
    execution: request.execution ?? null,
    created_at: createdAt,
  });
  return `bundle-${shortHash8(seed)}`;
}

export async function normalizeIntake(
  request: IntakeRequest,
  options: IntakeOptions = {},
): Promise<IntakeResult> {
  if (!isPlainObject(request)) {
    throw inputInvalid('接入请求必须是对象', '$');
  }
  const now = options.now ?? new Date();
  const createdAt = request.created_at ?? now.toISOString();
  if (Number.isNaN(Date.parse(createdAt))) {
    throw inputInvalid(`created_at 不是合法时间：${createdAt}`, 'created_at');
  }
  const bundleId = computeBundleId(request, createdAt);
  const registry = options.adapterRegistry ?? getDefaultAdapterRegistry();
  const inputs = assignMaterialIds(request.materials ?? []).map((material) => ({
    ...material,
    source: { ...material.source, locator: sanitizeLocator(material.source.locator) },
  }));
  const adapterCtx: IntakeAdapterContext = {
    baseDir: options.baseDir,
    now,
    env: options.env ?? process.env,
    project: options.project,
    sourceIndexes: options.sourceIndexes,
    projectDir: options.projectDir,
  };

  const rawGaps: GapLike[] = [];
  for (const incomingGap of request.gaps ?? []) {
    if (isPlainObject(incomingGap)) {
      rawGaps.push(sanitizeGap(incomingGap));
    }
  }
  const assumptions: Assumption[] = (request.assumptions ?? [])
    .filter((item): item is Assumption => isPlainObject(item))
    .map((item) => sanitizeAssumption({ ...item }));
  const usedAssumptionIds = new Set(assumptions.map((item) => item.assumption_id).filter((id) => typeof id === 'string'));
  const assumptionIds = createIdSequence('as', usedAssumptionIds);

  const environments: IntakeEnvironmentInput[] = (request.target?.environments ?? []).map((env) => {
    if (!isPlainObject(env)) {
      return env;
    }
    return {
      ...env,
      ...(isPlainObject(env.auth) ? { auth: { ...env.auth } } : {}),
      ...(isPlainObject(env.reset) ? { reset: { ...env.reset } } : {}),
    };
  });
  const entryPoints: Array<{ role?: string; url: string }> = [];
  (request.target?.entry_points ?? []).forEach((point, index) => {
    if (isPlainObject(point) && typeof point.url === 'string' && point.url.trim().length > 0) {
      entryPoints.push(sanitizeEntryPoint(point, `target.entry_points[${index}].url`));
    }
  });

  const materials: Material[] = [];
  const pendingWrites: Array<{ ref: string; content?: string; sourceFile?: string }> = [];

  for (const input of inputs) {
    const resolved = registry.resolve(input);
    if (resolved.gap !== undefined) {
      rawGaps.push(resolved.gap);
    }
    let outcome: AdapterOutcome;
    try {
      outcome = await resolved.adapter.normalize(input, adapterCtx);
    } catch (error) {
      if (error instanceof V1Error) {
        throw error;
      }
      const message = sanitizeText(`材料 ${input.material_id ?? input.source.locator} 处理失败：${errorMessage(error)}`);
      outcome = {
        adapter: resolved.adapter.kind,
        title: input.title,
        extracted: { status: 'degraded', summary: message },
        gaps: [
          makeGap('material_unreadable', 'degrading', areaForMaterialKind(input.kind), message, '该材料在本轮被跳过', {
            needed_from: input.source.locator,
          }),
        ],
      };
    }
    const safeOutcome = sanitizeOutcome(outcome);
    rawGaps.push(...safeOutcome.gaps);
    if (safeOutcome.assumptions !== undefined) {
      for (const item of safeOutcome.assumptions) {
        assumptions.push({ ...item, assumption_id: item.assumption_id || assumptionIds.next() });
      }
    }
    if (safeOutcome.environment !== undefined) {
      mergeEnvironment(environments, safeOutcome.environment, rawGaps);
    }
    if (safeOutcome.entry_points !== undefined) {
      safeOutcome.entry_points.forEach((point, index) => {
        const safePoint = sanitizeEntryPoint(point, `materials[${input.material_id ?? '?'}].entry_points[${index}].url`);
        if (!entryPoints.some((existing) => existing.url === safePoint.url)) {
          entryPoints.push(safePoint);
        }
      });
    }
    const built = buildMaterial(safeOutcome, input, bundleId, createdAt);
    materials.push(built.material);
    pendingWrites.push({
      ref: built.material.content_ref,
      ...(built.content !== undefined ? { content: built.content } : {}),
      ...(built.sourceFile !== undefined ? { sourceFile: built.sourceFile } : {}),
    });
  }

  const task = normalizeTask(
    request.task,
    typeof request.project?.language === 'string' ? request.project.language : undefined,
    rawGaps,
    assumptions,
    assumptionIds,
  );
  const normalizedEnvs = normalizeEnvironments(environments, rawGaps, assumptions, assumptionIds);

  const blockingGaps = rawGaps.filter((gap) => gap.severity === 'blocking');
  if (blockingGaps.length > 0) {
    const reasonCode = blockingGaps.some((gap) => gap.code === 'input_missing_target')
      ? 'input_missing_target'
      : 'input_missing_goal';
    const primary =
      blockingGaps.find((gap) => gap.code === reasonCode) ?? blockingGaps[0];
    throw new V1Error('CONFIG_MISSING_INPUT', primary?.message ?? '缺少必需输入', {
      reasonCode,
      hint: '补齐阻塞缺口后重试',
      details: { gaps: assignGapIds(blockingGaps.map(sanitizeGap)) },
    });
  }

  const hasKind = (kinds: readonly Material['kind'][]): boolean =>
    materials.some((material) => kinds.includes(material.kind));
  if (!hasKind(['requirement', 'doc'])) {
    rawGaps.push(
      makeGap('missing_requirement', 'degrading', 'requirement', '未提供需求或文档材料', '需求理解只能依赖任务目标与运行时观察'),
    );
  }
  if (!hasKind(['ui_design', 'image'])) {
    rawGaps.push(
      makeGap('missing_ui_design', 'degrading', 'design', '未提供 UI 设计稿', '页面结构以运行时观察为准，视觉回归无法覆盖'),
    );
  }
  if (!hasKind(['code_ref'])) {
    rawGaps.push(
      makeGap('missing_code_reference', 'degrading', 'code', '未提供代码引用', '接口与校验规则只能从需求/运行时推断'),
    );
  }

  const language = task.delivery.language;
  const project: InputBundle['project'] = {
    ...(typeof request.project?.id === 'string' && request.project.id.trim().length > 0
      ? { id: sanitizeText(request.project.id.trim()) }
      : {}),
    ...(typeof request.project?.name === 'string' && request.project.name.trim().length > 0
      ? { name: sanitizeText(request.project.name.trim()) }
      : {}),
    ...(typeof request.project?.description === 'string' && request.project.description.trim().length > 0
      ? { description: sanitizeText(request.project.description.trim()) }
      : {}),
    language,
    ...(typeof request.project?.version_ref === 'string' && request.project.version_ref.trim().length > 0
      ? { version_ref: sanitizeText(request.project.version_ref.trim()) }
      : {}),
  };

  const sourceHashes: Array<{ ref: string; sha256: string }> = [];
  for (const material of materials) {
    const hash = material.source.sha256;
    if (typeof hash === 'string' && SHA256_PATTERN.test(hash)) {
      if (!sourceHashes.some((item) => item.ref === material.source.locator)) {
        sourceHashes.push({ ref: material.source.locator, sha256: hash });
      }
    }
  }
  const provenance: InputBundle['provenance'] = {
    built_by: request.provenance?.built_by === 'user' ? 'user' : 'aitest',
    tool_version: options.toolVersion ?? TOOL_VERSION,
    source_hashes: sourceHashes,
  };

  const target: InputBundle['target'] = {
    environments: normalizedEnvs,
    ...(entryPoints.length > 0 ? { entry_points: entryPoints } : {}),
  };
  if (entryPoints.length === 0) {
    target.entry_points = [];
  }

  const finalGaps = assignGapIds(dedupeGaps(rawGaps.map(sanitizeGap)));
  const finalAssumptions = assumptions.map(sanitizeAssumption);
  const bundle: InputBundle = {
    schema: 'aitest/input-bundle@1',
    bundle_id: bundleId,
    created_at: createdAt,
    project,
    task,
    target,
    materials,
    execution: normalizeExecution(request.execution, normalizedEnvs.map((env) => env.id)),
    gaps: finalGaps,
    assumptions: finalAssumptions,
    provenance,
  };

  const validation = validateWithSchema('input-bundle', bundle);
  if (!validation.valid) {
    throw new V1Error('INPUT_INVALID', 'InputBundle 不符合契约 Schema', {
      reasonCode: 'validation_failed',
      details: { errors: validation.errors },
    });
  }

  const artifacts: string[] = [];
  if (options.projectDir !== undefined) {
    const bundleDir = path.resolve(options.projectDir, 'inputs', bundleId);
    const materialsDir = path.resolve(bundleDir, 'materials');
    const bundleFile = path.join(bundleDir, 'bundle.yaml');
    ensureDir(materialsDir);
    for (const write of pendingWrites) {
      const targetFile = path.resolve(options.projectDir, write.ref);
      if (!targetFile.startsWith(materialsDir + path.sep)) {
        throw inputInvalid(`材料落盘路径越界：${write.ref}`, 'materials.content_ref');
      }
      ensureDir(path.dirname(targetFile));
      if (write.sourceFile !== undefined) {
        copyFileEnsured(write.sourceFile, targetFile);
      } else if (write.content !== undefined) {
        writeTextFile(targetFile, write.content);
      }
      artifacts.push(write.ref);
    }
    writeTextFile(bundleFile, YAML.stringify(bundle, { lineWidth: 0 }));
    artifacts.unshift(`inputs/${bundleId}/bundle.yaml`);
  }

  return {
    bundle,
    gaps: finalGaps,
    assumptions: finalAssumptions,
    blocking: false,
    artifacts,
  };
}

export { BUNDLE_ID_PATTERN };
