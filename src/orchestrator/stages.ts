import { errorMessage } from '../core/errors.js';
import { V1Error } from '../contracts/errors.js';
import type {
  BrainAdapter,
  ConfigV1,
  Gap,
  InputBundle,
  QuestionV1,
  SystemModel,
  TestCaseV1,
  TestPlan,
  Verdict,
} from '../contracts/types.js';
import type { ExecutedCaseRecord } from '../execute/taskExecutor.js';
import type { LoadedProject } from '../types.js';
import type { CapabilityTableView } from '../plan/capability.js';
import { runUnderstand } from '../understand/pipeline.js';

export type OptionalModuleLoader = (specifier: string) => Promise<Record<string, unknown>>;

export const defaultOptionalModuleLoader: OptionalModuleLoader = async (specifier) => {
  const loaded = (await import(/* @vite-ignore */ specifier)) as unknown;
  if (typeof loaded !== 'object' || loaded === null) {
    return {};
  }
  return loaded as Record<string, unknown>;
};

export interface UnderstandStageContext {
  bundle: InputBundle;
  adapter: BrainAdapter;
  config: ConfigV1;
  taskId: string;
  taskDir: string;
  now: Date;
}

export interface UnderstandStageOutcome {
  model: SystemModel;
  questions?: QuestionV1[];
  gaps?: Gap[];
  warnings?: string[];
}

export interface PlanStageContext {
  bundle: InputBundle;
  model: SystemModel;
  adapter: BrainAdapter;
  config: ConfigV1;
  taskId: string;
  taskDir: string;
  now: Date;
  capabilityTable?: CapabilityTableView;
}

export interface PlanStageOutcome {
  plan: TestPlan;
  questions?: QuestionV1[];
  gaps?: Gap[];
}

export interface DesignStageContext {
  bundle: InputBundle;
  model: SystemModel;
  plan: TestPlan;
  adapter: BrainAdapter;
  config: ConfigV1;
  taskId: string;
  taskDir: string;
  now: Date;
  attempt: number;
  capabilityTable?: CapabilityTableView;
}

export interface DesignStageOutcome {
  cases: TestCaseV1[];
  coverage_map?: Array<{ test_point_id: string; case_ids: string[] }>;
  questions?: QuestionV1[];
  gaps?: Gap[];
}

export interface DeliverStageContext {
  project: LoadedProject;
  projectDir: string;
  taskId: string;
  taskDir: string;
  deliveryDir: string;
  bundle: InputBundle;
  plan: TestPlan;
  cases: readonly TestCaseV1[];
  caseFiles: Readonly<Record<string, string>>;
  records: readonly ExecutedCaseRecord[];
  verdicts: readonly Verdict[];
  config: ConfigV1;
  now: Date;
  language: string;
}

export interface DeliverStageOutcome {
  delivery_dir?: string;
  files?: string[];
  valid?: boolean;
  errors?: string[];
}

export interface OrchestratorStageHandlers {
  understand?: (context: UnderstandStageContext) => Promise<UnderstandStageOutcome>;
  plan?: (context: PlanStageContext) => Promise<PlanStageOutcome>;
  design?: (context: DesignStageContext) => Promise<DesignStageOutcome>;
  deliver?: (context: DeliverStageContext) => Promise<DeliverStageOutcome>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asRecordOutcome(value: unknown, stage: string): Record<string, unknown> {
  if (!isRecord(value)) {
    throw new V1Error('FAILED', `${stage} 阶段返回了非对象结果`, {
      reasonCode: 'internal_error',
      details: { stage },
    });
  }
  return value;
}

function optionalArray<T>(value: unknown): T[] | undefined {
  return Array.isArray(value) ? (value as T[]) : undefined;
}

export async function requireOptionalExport(
  loader: OptionalModuleLoader,
  specifier: string,
  exportName: string,
): Promise<(...args: unknown[]) => unknown> {
  let loaded: Record<string, unknown>;
  try {
    loaded = await loader(specifier);
  } catch (error) {
    throw new V1Error('FAILED', `阶段模块 ${specifier} 尚未接入或加载失败`, {
      reasonCode: 'internal_error',
      hint: '确认对应阶段模块已随仓库构建并导出约定的入口函数',
      details: { module: specifier, export: exportName, cause: errorMessage(error) },
    });
  }
  const exported = loaded[exportName];
  if (typeof exported !== 'function') {
    throw new V1Error('FAILED', `阶段模块 ${specifier} 缺少导出 ${exportName}`, {
      reasonCode: 'internal_error',
      details: { module: specifier, export: exportName },
    });
  }
  return exported as (...args: unknown[]) => unknown;
}

export async function defaultUnderstandStage(
  context: UnderstandStageContext,
): Promise<UnderstandStageOutcome> {
  const result = await runUnderstand({
    bundle: context.bundle,
    adapter: context.adapter,
    options: {
      now: context.now,
      language: context.bundle.task.delivery.language,
      promptVersion: context.config.brain.prompt_version,
      maxAttempts: context.config.brain.max_attempts,
      maxPages: context.config.orchestrator.budgets.max_pages,
    },
  });
  return {
    model: result.model,
    questions: result.questions,
    gaps: result.gaps,
    warnings: result.warnings,
  };
}

export async function defaultPlanStage(
  context: PlanStageContext,
  loader: OptionalModuleLoader,
): Promise<PlanStageOutcome> {
  const runPlan = await requireOptionalExport(loader, '../plan/index.js', 'runPlan');
  const raw = asRecordOutcome(
    await runPlan({
      bundle: context.bundle,
      model: context.model,
      adapter: context.adapter,
      config: context.config,
      taskId: context.taskId,
      taskDir: context.taskDir,
      now: context.now,
      ...(context.capabilityTable ? { options: { capabilityTable: context.capabilityTable } } : {}),
    }),
    'plan',
  );
  if (!isRecord(raw.plan)) {
    throw new V1Error('FAILED', 'plan 阶段未返回 test_plan 对象', {
      reasonCode: 'internal_error',
      details: { stage: 'plan' },
    });
  }
  return {
    plan: raw.plan as unknown as TestPlan,
    questions: optionalArray<QuestionV1>(raw.questions),
    gaps: optionalArray<Gap>(raw.gaps),
  };
}

export async function defaultDesignStage(
  context: DesignStageContext,
  loader: OptionalModuleLoader,
): Promise<DesignStageOutcome> {
  const runDesign = await requireOptionalExport(loader, '../design/index.js', 'runDesign');
  const raw = asRecordOutcome(
    await runDesign({
      bundle: context.bundle,
      model: context.model,
      plan: context.plan,
      adapter: context.adapter,
      config: context.config,
      taskId: context.taskId,
      taskDir: context.taskDir,
      now: context.now,
      attempt: context.attempt,
      ...(context.capabilityTable ? { options: { capabilityTable: context.capabilityTable } } : {}),
    }),
    'design',
  );
  if (!Array.isArray(raw.cases)) {
    throw new V1Error('FAILED', 'design 阶段未返回用例数组', {
      reasonCode: 'internal_error',
      details: { stage: 'design' },
    });
  }
  return {
    cases: raw.cases as TestCaseV1[],
    coverage_map: optionalArray<{ test_point_id: string; case_ids: string[] }>(raw.coverage_map),
    questions: optionalArray<QuestionV1>(raw.questions),
    gaps: optionalArray<Gap>(raw.gaps),
  };
}

function buildDeliveryInput(context: DeliverStageContext): Record<string, unknown> {
  const verdictsByCase = new Map(context.verdicts.map((verdict) => [verdict.case_id, verdict]));
  const runs = context.records.flatMap((record) => {
    const verdict = verdictsByCase.get(record.case_id);
    if (!verdict) {
      return [];
    }
    return [
      {
        case_id: record.case_id,
        run_id: record.run_id,
        run: record.run,
        verdict,
        run_dir: record.run_dir_relative,
      },
    ];
  });
  const openQuestions = (context.plan.questions ?? [])
    .filter((item) => typeof item.question === 'string')
    .map((item) => ({
      question: item.question,
      source: item.topic,
      blocking: item.blocking === true,
      kind: 'plan',
    }));
  return {
    task_id: context.taskId,
    task_dir: context.taskDir,
    delivery_dir: context.deliveryDir,
    generated_at: context.now.toISOString(),
    language: context.language,
    plan: context.plan as unknown as Record<string, unknown>,
    plan_summary: context.plan.objective,
    cases: context.cases.map((candidate) => ({
      case_id: candidate.id,
      title: candidate.title,
      case_file: context.caseFiles[candidate.id],
      confirmed: true,
      test_point_ids: candidate.test_point_ids ?? [],
      expected_items: candidate.expected_items as unknown as Array<Record<string, unknown>>,
      steps: candidate.steps as unknown as Array<Record<string, unknown>>,
      source: candidate.source as unknown as Record<string, unknown>,
      read_only: candidate.read_only,
      write: candidate.write === true,
      raw: candidate as unknown as Record<string, unknown>,
    })),
    runs,
    evidence: {
      runs: context.records
        .filter((record) => verdictsByCase.has(record.case_id))
        .map((record) => record.run_dir),
    },
    open_questions: openQuestions,
    material_gaps: context.bundle.gaps,
  };
}

export async function defaultDeliverStage(
  context: DeliverStageContext,
  loader: OptionalModuleLoader,
): Promise<DeliverStageOutcome> {
  const writeDelivery = await requireOptionalExport(loader, '../deliver/index.js', 'writeDelivery');
  const raw = asRecordOutcome(
    await writeDelivery(buildDeliveryInput(context)),
    'deliver',
  );
  const validation = isRecord(raw.validation) ? raw.validation : undefined;
  return {
    delivery_dir:
      typeof raw.delivery_dir === 'string' && raw.delivery_dir.trim() !== ''
        ? raw.delivery_dir
        : context.deliveryDir,
    files: optionalArray<string>(raw.files) ?? [],
    valid: typeof validation?.valid === 'boolean' ? validation.valid : undefined,
    errors: optionalArray<string>(validation?.errors),
  };
}
