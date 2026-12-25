import { V1Error } from '../contracts/errors.js';
import { loadSchema, validateWithSchema } from '../contracts/loader.js';
import { SCHEMA_IDS } from '../contracts/constants.js';
import type {
  BrainAdapter,
  BrainRequest,
  BrainResponse,
  Gap,
  InputBundle,
  Material,
  QuestionV1,
  SystemModel,
  UntrustedMaterial,
} from '../contracts/types.js';
import {
  buildBrainRequest,
  DEFAULT_MATERIAL_LIMITS,
  nextAttemptRequest,
  prepareUntrustedMaterials,
  type MaterialInput,
  type MaterialLimits,
} from '../brain/contextBuilder.js';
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
  type ModelValidationError,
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
  maxModelAttempts?: number;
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
  };
  return {
    schema_id: `${SCHEMA_IDS.brainResponse}#understand`,
    json_schema: {
      type: 'object',
      required: ['system_model', 'gaps', 'questions', 'navigation_recipes'],
      properties: {
        system_model: { type: 'object', required, properties },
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
    source_ref:
      material.source.locator.indexOf(':') > 0
        ? material.source.locator
        : `${material.kind}:${material.source.locator}`,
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

  const maxAttempts = Math.max(1, options.maxModelAttempts ?? 2);
  const knownMaterialIds = new Set(bundle.materials.map((material) => material.material_id));
  const knowledgeRecipeSet = new Set(knowledgeRecipeIds);
  let response: BrainResponse | null = null;
  let buildResult: ModelBuildResult | null = null;
  let lastErrors: ModelValidationError[] = [];
  let attempts = 0;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    attempts = attempt;
    buildResult = null;
    response = await input.adapter.invoke(request);
    if (!isRecord(response.output)) {
      lastErrors = [
        {
          path: '$.output',
          code: 'model_invalid',
          message: `Brain 未返回可用的系统模型（status=${response.status}）`,
        },
      ];
    } else {
      const brainOutput = response.output;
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
        validation_errors: lastErrors.map((error) => ({
          path: error.path,
          code: error.code,
          message: error.message,
        })),
      });
    }
  }

  if (buildResult === null || response === null) {
    throw new V1Error('BLOCKED', `系统模型不变量校验失败（重试后）：${lastErrors[0]?.message ?? '未知错误'}`, {
      reasonCode: 'model_invalid',
      hint: '检查 Brain 输出或补充输入证据后重试',
      details: {
        validation_errors: lastErrors,
        attempts,
        warnings: response?.warnings ?? [],
      },
    });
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
