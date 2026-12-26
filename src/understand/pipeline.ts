import { V1Error } from '../contracts/errors.js';
import { loadSchema, validateWithSchema } from '../contracts/loader.js';
import { SCHEMA_IDS } from '../contracts/constants.js';
import type {
  BrainAdapter,
  BrainInvokeOptions,
  BrainRequest,
  BrainResponse,
  BrainWarning,
  Gap,
  InputBundle,
  Material,
  QuestionV1,
  SystemModel,
  UntrustedMaterial,
} from '../contracts/types.js';
import { DEFAULT_MAX_ATTEMPTS } from '../brain/adapter.js';
import {
  buildBrainRequest,
  DEFAULT_MATERIAL_LIMITS,
  nextAttemptRequest,
  prepareUntrustedMaterials,
  type MaterialInput,
  type MaterialLimits,
} from '../brain/contextBuilder.js';
import {
  computeRetryDelayMs,
  isRetryableBrainError,
  retryAfterMsOf,
} from '../brain/retry.js';
import { sanitizeLocator } from '../intake/credentials.js';
import type { GapLike } from '../intake/types.js';
import {
  buildKnowledgeHits,
  recipeIdsFromKnowledgeHits,
  type KnowledgeBootstrapInput,
  type KnowledgeHits,
} from './knowledgeBootstrap.js';
import { buildSystemModel, normalizeRecipes, type ModelBuildResult } from './modelBuilder.js';
import {
  validateModelGate,
  validateSystemModel,
  type ModelGateResult,
} from './modelValidator.js';
import {
  buildRuntimeContext,
  collectRuntimeEvidence,
  type RuntimeEvidenceResult,
  type RuntimeEvidenceSource,
} from './runtimeEvidence.js';
import {
  collectSourceEvidence,
  sourceSummaryToContext,
  type SourceEvidenceResult,
  type SourceEvidenceSource,
} from './sourceEvidence.js';

export interface UnderstandOutputSpec {
  schema_id: string;
  json_schema: Record<string, unknown>;
}

export interface UnderstandOptions {
  now?: Date;
  /** 总尝试次数（含首次）；缺省取契约 brain.max_attempts 默认值 3。 */
  maxAttempts?: number;
  /** 兼容旧参数名；与 maxAttempts 同时存在时以 maxAttempts 为准。 */
  maxModelAttempts?: number;
  sleep?: (ms: number) => Promise<void>;
  retryBaseDelayMs?: number;
  maxPages?: number;
  maxFieldsPerPage?: number;
  maxRequestsPerPage?: number;
  maxRuntimeContextPages?: number;
  maxRuntimeContextFields?: number;
  maxRuntimeContextRequests?: number;
  maxSourceRecordsPerKind?: number;
  materialLimits?: Partial<MaterialLimits>;
  language?: string;
  promptVersion?: string;
  existingModel?: SystemModel | null;
  knowledgeHits?: KnowledgeBootstrapInput;
}

export interface UnderstandInput {
  bundle: InputBundle;
  adapter: BrainAdapter;
  runtime?: RuntimeEvidenceSource;
  sourceEvidence?: SourceEvidenceSource;
  options?: UnderstandOptions;
}

export interface UnderstandResult {
  model: SystemModel;
  response: BrainResponse;
  request: BrainRequest;
  gaps: Gap[];
  questions: QuestionV1[];
  navigationRecipes: Array<Record<string, unknown>>;
  runtime: RuntimeEvidenceResult;
  sourceEvidence: SourceEvidenceResult;
  gate: ModelGateResult;
  attempts: number;
  warnings: string[];
}

const MATERIAL_UNTRUSTED_KIND: Record<Material['kind'], UntrustedMaterial['kind']> = {
  requirement: 'requirement',
  doc: 'doc',
  ui_design: 'ui_design',
  pdf: 'doc',
  image: 'ui_design',
  code_ref: 'code',
  env_note: 'runtime',
  legacy_case: 'legacy_case',
  legacy_defect: 'note',
  history_note: 'note',
};

export function untrustedKindForMaterial(kind: Material['kind']): UntrustedMaterial['kind'] {
  return MATERIAL_UNTRUSTED_KIND[kind];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

interface RetryValidationError {
  path: string;
  code: string;
  message: string;
}

function invokeSingleAttempt(
  adapter: BrainAdapter,
  request: BrainRequest,
  options?: BrainInvokeOptions,
): Promise<BrainResponse> {
  if (typeof adapter.invokeSingleAttempt === 'function') {
    return adapter.invokeSingleAttempt(request, options);
  }
  return adapter.invoke(request, options);
}

const MATERIAL_SOURCE_REF_PREFIX: Record<Material['kind'], string> = {
  requirement: 'req',
  doc: 'doc',
  ui_design: 'ui',
  pdf: 'doc',
  image: 'ui',
  code_ref: 'code',
  env_note: 'runtime',
  legacy_case: 'legacy_case',
  legacy_defect: 'note',
  history_note: 'note',
};

/** 送入 Brain 的材料引用不携带本地绝对/相对路径，改用稳定的短引用。 */
export function materialSourceRef(material: Material): string {
  const locator = material.source.locator;
  if (/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(locator)) {
    return sanitizeLocator(locator);
  }
  if (
    /^(?:req|requirement|doc|ui|ui_design|code|runtime|legacy_case|legacy_defect|history_note|page|material|api):/.test(
      locator,
    )
  ) {
    return sanitizeLocator(locator);
  }
  return `${MATERIAL_SOURCE_REF_PREFIX[material.kind]}:${material.material_id}`;
}

function validationErrorsFromError(error: V1Error): RetryValidationError[] {
  const raw = error.details?.validation_errors;
  const errors: RetryValidationError[] = [];
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (
        isRecord(item) &&
        typeof item.path === 'string' &&
        typeof item.code === 'string' &&
        typeof item.message === 'string'
      ) {
        errors.push({ path: item.path, code: item.code, message: item.message });
      }
    }
  }
  if (errors.length === 0) {
    errors.push({ path: '$', code: error.code, message: error.message });
  }
  return errors;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 构造 understand 任务要求的 Brain 输出 Schema：顶层组合系统模型与缺口/问题/配方。 */
export function buildUnderstandOutputSchema(): UnderstandOutputSpec {
  const modelSchema = loadSchema('system-model');
  const properties = isRecord(modelSchema.properties) ? modelSchema.properties : {};
  const required = Array.isArray(modelSchema.required) ? modelSchema.required : [];
  const defs = isRecord(modelSchema.$defs) ? modelSchema.$defs : {};
  const questionSchema = {
    type: 'object',
    required: ['question_id', 'topic', 'question', 'options', 'blocking', 'ask_at'],
    properties: {
      question_id: { type: 'string' },
      topic: { type: 'string' },
      question: { type: 'string' },
      why: { type: 'string' },
      options: { type: 'array', items: { type: 'string' } },
      default: { type: 'string' },
      impact: { type: 'string' },
      blocking: { type: 'boolean' },
      ask_at: { enum: ['onboarding', 'task', 'resume'] },
      answer: { type: 'string' },
      answered_at: { type: 'string' },
      confirmed_by: { type: 'string' },
    },
    description:
      'blocking=true 的问题会阻塞任务推进；每个 blocking=true 的 unknown 必须在 questions 中有同 topic 且 blocking=true 的条目，否则把该 unknown 的 blocking 设为 false。',
  };
  const modelProperties: Record<string, unknown> = { ...properties };
  if (isRecord(modelProperties.unknowns)) {
    modelProperties.unknowns = {
      ...modelProperties.unknowns,
      description:
        'blocking=true 的 unknown 必须在顶层 questions 中有同 topic 且 blocking=true 的待确认问题；无法提问的环境/凭据/可从运行时确认的细节用 blocking=false。',
    };
  }
  return {
    schema_id: `${SCHEMA_IDS.brainResponse}#understand`,
    json_schema: {
      type: 'object',
      required: ['system_model', 'gaps', 'questions', 'navigation_recipes'],
      properties: {
        system_model: { type: 'object', required, properties: modelProperties },
        gaps: { type: 'array', items: { $ref: '#/$defs/gap' } },
        questions: { type: 'array', items: questionSchema },
        navigation_recipes: {
          type: 'array',
          items: {
            type: 'object',
            required: ['recipe_id'],
            properties: { recipe_id: { type: 'string' } },
          },
        },
      },
      $defs: defs,
    },
  };
}

function bundleBaseUrl(bundle: InputBundle): string | undefined {
  const target = bundle.target as { environments?: Array<{ base_url?: string }> };
  return target.environments?.[0]?.base_url;
}

function materialToInput(material: Material): MaterialInput {
  const content = material.extracted.text ?? material.extracted.summary ?? '';
  return {
    material_id: material.material_id,
    kind: untrustedKindForMaterial(material.kind),
    source_ref: materialSourceRef(material),
    content,
  };
}

function buildContext(
  bundle: InputBundle,
  baseUrl: string | undefined,
  runtimeContext: ReturnType<typeof buildRuntimeContext>['context'],
  sourceContext: Record<string, unknown>,
  knowledgeHits: KnowledgeHits,
  existingModel: SystemModel | null,
): Record<string, unknown> {
  return {
    objective: '理解被测系统并产出可测试系统模型',
    task_goal: bundle.task.goal,
    scope: bundle.task.scope,
    acceptance_criteria: bundle.task.acceptance_criteria,
    target: { base_url: baseUrl ?? null },
    input_bundle_ref: bundle.bundle_id,
    input_summary: {
      materials: bundle.materials.map((material) => ({
        material_id: material.material_id,
        kind: material.kind,
        ...(material.title !== undefined ? { title: material.title } : {}),
      })),
    },
    runtime_observation: runtimeContext,
    source_index_summary: sourceContext,
    existing_model: existingModel,
    knowledge_hits: knowledgeHits,
    output_guidance: {
      unknowns_rule:
        'blocking=true 的 unknowns 必须在 questions 中给出同 topic 且 blocking=true 的待确认问题；无法提出待确认问题时把该未知项标为 blocking=false，不得只标阻塞而不提问。凭据/账号口令由运行环境通过 env:/file: 引用注入，不属于阻塞未知项，不要标 blocking=true。',
    },
    ...(bundle.project.name !== undefined ? { system_name: bundle.project.name } : {}),
    ...(bundle.task.task_id !== undefined ? { task_id: bundle.task.task_id } : {}),
  };
}

export async function runUnderstand(input: UnderstandInput): Promise<UnderstandResult> {
  const options = input.options ?? {};
  const now = options.now ?? new Date();
  const bundle = input.bundle;
  const bundleCheck = validateWithSchema('input-bundle', bundle);
  if (!bundleCheck.valid) {
    throw new V1Error('INPUT_INVALID', 'InputBundle 不符合契约 Schema', {
      reasonCode: 'validation_failed',
      details: { errors: bundleCheck.errors },
    });
  }
  const baseUrl = bundleBaseUrl(bundle);
  const runtime = collectRuntimeEvidence(input.runtime, {
    baseUrl,
    limits: {
      maxPages: options.maxPages,
      maxFieldsPerPage: options.maxFieldsPerPage,
      maxRequestsPerPage: options.maxRequestsPerPage,
    },
    now,
  });
  const sourceEvidence = collectSourceEvidence(input.sourceEvidence, {
    maxRecordsPerKind: options.maxSourceRecordsPerKind,
    now,
  });
  const runtimeContext = buildRuntimeContext(runtime.observation, {
    maxPages: options.maxRuntimeContextPages,
    maxFields: options.maxRuntimeContextFields,
    maxRequests: options.maxRuntimeContextRequests,
  });
  const knowledgeHits = buildKnowledgeHits(options.knowledgeHits);
  const knowledgeRecipeIds = recipeIdsFromKnowledgeHits(knowledgeHits);

  const materialInputs = bundle.materials.map(materialToInput);
  const prepared = prepareUntrustedMaterials(materialInputs, options.materialLimits);
  const extraGaps: GapLike[] = [...prepared.gaps, ...runtimeContext.gaps];
  const language = options.language ?? bundle.task.delivery.language ?? bundle.project.language ?? 'zh-CN';
  const context = buildContext(
    bundle,
    baseUrl,
    runtimeContext.context,
    sourceSummaryToContext(sourceEvidence.summary),
    knowledgeHits,
    options.existingModel ?? null,
  );
  const outputSpec = buildUnderstandOutputSchema();
  let request = buildBrainRequest({
    task: 'understand',
    context,
    untrusted_materials: prepared.materials,
    output: outputSpec,
    prompt_version: options.promptVersion ?? 'brain.v1',
    language,
    metadata: { correlation_id: bundle.task.task_id ?? bundle.bundle_id },
    now,
    seed: `${bundle.bundle_id}:understand`,
  });

  const maxAttempts = Math.max(
    1,
    options.maxAttempts ?? options.maxModelAttempts ?? DEFAULT_MAX_ATTEMPTS,
  );
  const sleep = options.sleep ?? defaultSleep;
  const baseDelayMs = options.retryBaseDelayMs ?? 500;
  const knownMaterialIds = new Set(bundle.materials.map((material) => material.material_id));
  const knowledgeRecipeSet = new Set(knowledgeRecipeIds);
  let response: BrainResponse | null = null;
  let buildResult: ModelBuildResult | null = null;
  let lastErrors: RetryValidationError[] = [];
  let lastWarnings: BrainWarning[] = [];
  let attempts = 0;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    attempts = attempt;
    buildResult = null;
    try {
      response = await invokeSingleAttempt(input.adapter, request);
    } catch (error) {
      if (!(error instanceof V1Error) || !isRetryableBrainError(error)) {
        throw error;
      }
      const isValidationError =
        error.code === 'BRAIN_SCHEMA_INVALID' || error.code === 'BRAIN_SEMANTIC_INVALID';
      if (!isValidationError) {
        lastErrors = [{ path: '$', code: error.code, message: error.message }];
        if (attempt < maxAttempts) {
          const delay = computeRetryDelayMs(attempt, retryAfterMsOf(error), baseDelayMs);
          if (delay > 0) {
            await sleep(delay);
          }
          request = nextAttemptRequest(request, {
            attempt: attempt + 1,
            now,
          });
          continue;
        }
        throw error;
      }
      lastErrors = validationErrorsFromError(error);
      if (attempt < maxAttempts) {
        request = nextAttemptRequest(request, {
          attempt: attempt + 1,
          now,
          validation_errors: lastErrors,
        });
        continue;
      }
      throw new V1Error(
        'BLOCKED',
        `Brain 输出在 ${attempts} 次尝试后仍未通过校验：${lastErrors[0]?.message ?? error.message}`,
        {
          reasonCode: 'brain_invalid_after_retries',
          hint: '检查 Brain 输出或补充输入证据后重试',
          details: {
            validation_errors: lastErrors,
            attempts,
            warnings: lastWarnings,
            last_error_code: error.code,
          },
        },
      );
    }
    const currentResponse = response;
    lastWarnings = currentResponse.warnings ?? [];
    if (!isRecord(currentResponse.output)) {
      lastErrors = [
        {
          path: '$.output',
          code: 'model_invalid',
          message: `Brain 未返回可用的系统模型（status=${currentResponse.status}）`,
        },
      ];
    } else {
      const brainOutput = currentResponse.output;
      const recipes = normalizeRecipes(brainOutput.navigation_recipes);
      const candidateRecipeIds = new Set<string>([
        ...knowledgeRecipeSet,
        ...recipes
          .map((recipe) => (typeof recipe.recipe_id === 'string' ? recipe.recipe_id : ''))
          .filter((id) => id.length > 0),
      ]);
      const rawValidation = validateSystemModel(brainOutput.system_model, {
        recipeIds: candidateRecipeIds,
      });
      if (rawValidation.valid) {
        const built = buildSystemModel({
          bundle,
          brainOutput,
          runtime,
          sourceEvidence,
          now,
          language,
          recipeIds: knowledgeRecipeSet,
          extraGaps,
        });
        if (built.errors.length === 0) {
          buildResult = built;
          lastErrors = [];
          break;
        }
        lastErrors = built.errors;
      } else {
        lastErrors = rawValidation.errors;
      }
    }
    if (attempt < maxAttempts) {
      request = nextAttemptRequest(request, {
        attempt: attempt + 1,
        now,
        validation_errors: lastErrors,
      });
    }
  }

  if (buildResult === null || response === null) {
    throw new V1Error(
      'BLOCKED',
      `系统模型在 ${attempts} 次尝试后仍未通过校验：${lastErrors[0]?.message ?? '未知错误'}`,
      {
        reasonCode: 'brain_invalid_after_retries',
        hint: '检查 Brain 输出或补充输入证据后重试',
        details: {
          validation_errors: lastErrors,
          attempts,
          warnings: lastWarnings,
        },
      },
    );
  }

  const model = buildResult.model;
  const gate = validateModelGate(model, {
    recipeIds: new Set([
      ...knowledgeRecipeSet,
      ...buildResult.navigationRecipes
        .map((recipe) => (typeof recipe.recipe_id === 'string' ? recipe.recipe_id : ''))
        .filter((id) => id.length > 0),
    ]),
    knownMaterialIds,
    questions: buildResult.questions,
  });
  return {
    model,
    response,
    request,
    gaps: buildResult.gaps,
    questions: buildResult.questions,
    navigationRecipes: buildResult.navigationRecipes,
    runtime,
    sourceEvidence,
    gate,
    attempts,
    warnings: [...buildResult.warnings, ...(response.warnings ?? []).map((warning) => warning.message)],
  };
}

export { DEFAULT_MATERIAL_LIMITS };
