import fs from 'node:fs';
import path from 'node:path';

import { blockedError, configError, notFoundError, usageError } from './errors.js';
import {
  ensureDir,
  exists,
  isDirectory,
  nowIso,
  readJsonFileOptional,
  readTextFile,
  relativePosix,
  sha256File,
  sha256Text,
  writeJsonFile,
} from './fsx.js';
import { KnowledgeStore } from './kb.js';
import { getRequirement } from './requirements.js';
import {
  effectiveCaseCapture,
  loadCaseFile,
  parseCaseDefinition,
  stepHasExpectation as hasExpectation,
  stepWithoutEvidence,
} from './caseRunner.js';
import YAML from 'yaml';
import type {
  CaptureInterfaceSpec,
  CaseConfirmation,
  CaseDefinition,
  CaseStep,
  LoadedProject,
  RunResult,
  TraceabilityInfo,
  TraceabilityKnowledge,
  TraceabilityRequirement,
  TraceabilityStep,
} from '../types.js';

export const CASE_DIR = 'cases';
export const CASE_DRAFT_DIR = 'cases/draft';
export const CASE_CONFIRMED_DIR = 'cases/confirmed';
export const CASE_CONFIRMATION_DIR = 'cases/confirmations';
export const CASE_CONFIRMATION_SCHEMA = 'aitest/case-confirmation@1';

const CASE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export type CaseLocation = 'draft' | 'confirmed' | 'standalone';

export interface ResolvedCase {
  file: string;
  relative: string;
  definition: CaseDefinition;
  location: CaseLocation;
}

export interface CaseCheckIssue {
  level: 'error' | 'warning';
  code: string;
  message: string;
  step_id?: string;
}

export interface CaseCheckResult {
  errors: CaseCheckIssue[];
  warnings: CaseCheckIssue[];
}

/**
 * 这些校验不在确认阶段拦截：问题在结构上可执行，但判定依据不足，
 * 执行阶段由结果门禁产出结构化 blocked，避免用配置错误掩盖真实判决。
 */
export const DEFERRED_RUN_GATE_CODES = new Set([
  'STEP_WITHOUT_EXPECTATION',
  'EXPECTED_ITEM_UNCOVERED',
  'EXPECTED_ITEM_WITHOUT_EVIDENCE',
  'MANUAL_EVIDENCE_MISSING',
  'EXPECTED_ITEMS_MISSING',
]);

export interface CaseCheckOptions {
  /** 要求用例至少关联一条需求；确认门禁必须开启。 */
  requireRequirementLink?: boolean;
  /** 强制要求至少一个断言或回读；否则仅在用例已关联需求时要求。 */
  requireAssertion?: boolean;
  /** 严格判定（默认开启）：证据缺口与预期未覆盖是错误；--lenient 时降为警告。 */
  strict?: boolean;
}

export interface ConfirmCaseInput {
  project: LoadedProject;
  reference: string;
  by: string;
  now?: () => string;
  /** 严格判定（默认开启）；迁移历史用例时才显式关闭。 */
  strict?: boolean;
  /** 显式接受迁移草稿；未提供时拒绝确认带迁移标记的用例。 */
  acceptMigration?: boolean;
  /** 任务级命名空间：确认记录与确认副本使用 `<namespace>__<case_id>` 文件名，与既有用例确认隔离。 */
  namespace?: string;
  /** 确认记录 source_file 的相对基准目录（任务级确认传任务目录）；缺省按项目目录。 */
  sourceRelativeBase?: string;
}

export interface ConfirmCaseResult {
  confirmation: CaseConfirmation;
  file: string;
  relative: string;
  already: boolean;
}

export interface VerificationResult {
  required: boolean;
  confirmation?: CaseConfirmation;
}

export function caseDirs(project: LoadedProject): {
  root: string;
  draft: string;
  confirmed: string;
  confirmations: string;
} {
  return {
    root: path.join(project.dir, CASE_DIR),
    draft: path.join(project.dir, CASE_DRAFT_DIR),
    confirmed: path.join(project.dir, CASE_CONFIRMED_DIR),
    confirmations: path.join(project.dir, CASE_CONFIRMATION_DIR),
  };
}

export function validateCaseId(id: string): void {
  if (!id || id.length > 160 || id.includes('..') || !CASE_ID_PATTERN.test(id)) {
    throw usageError(
      `用例 id 不合法：${String(id)}`,
      '用例 id 只能包含字母、数字、点、下划线和短横线，且以字母或数字开头',
    );
  }
}

export function caseRelative(project: LoadedProject, file: string): string {
  return relativePosix(project.dir, path.resolve(file));
}

function relativeWithin(baseDir: string, file: string): string | undefined {
  const relative = relativePosix(path.resolve(baseDir), path.resolve(file));
  if (
    relative === '' ||
    relative === '..' ||
    relative.startsWith('../') ||
    path.isAbsolute(relative)
  ) {
    return undefined;
  }
  return relative;
}

function hasParentTraversal(value: string): boolean {
  return (
    value === '..' ||
    value.startsWith('../') ||
    value.includes('/../') ||
    value.endsWith('/..') ||
    path.isAbsolute(value)
  );
}

function sourceFileRelativeTo(
  project: LoadedProject,
  file: string,
  baseDir?: string,
): string {
  if (baseDir === undefined) {
    return caseRelative(project, file);
  }
  const fromBase = relativeWithin(baseDir, file);
  if (fromBase !== undefined) {
    return fromBase;
  }
  const fromProject = relativeWithin(project.dir, file);
  if (fromProject !== undefined) {
    return fromProject;
  }
  return path.basename(file);
}

function locationOf(project: LoadedProject, file: string): CaseLocation {
  const relative = caseRelative(project, file);
  if (relative === CASE_DRAFT_DIR || relative.startsWith(`${CASE_DRAFT_DIR}/`)) {
    return 'draft';
  }
  if (relative === CASE_CONFIRMED_DIR || relative.startsWith(`${CASE_CONFIRMED_DIR}/`)) {
    return 'confirmed';
  }
  return 'standalone';
}

function findCaseById(dir: string, id: string): string | undefined {
  if (!isDirectory(dir)) {
    return undefined;
  }
  const candidate = path.join(dir, `${id}.yaml`);
  if (exists(candidate)) {
    return candidate;
  }
  return undefined;
}

export function resolveCase(project: LoadedProject, reference: string): ResolvedCase {
  const asPath = path.resolve(project.dir, reference);
  const direct = path.resolve(reference);
  const candidates = [asPath, direct].filter((file) => exists(file) && fs.statSync(file).isFile());
  const file = candidates[0];
  if (file) {
    const definition = loadCaseFile(file);
    return {
      file,
      relative: caseRelative(project, file),
      definition,
      location: locationOf(project, file),
    };
  }
  const dirs = caseDirs(project);
  const located =
    findCaseById(dirs.confirmed, reference) ??
    findCaseById(dirs.draft, reference) ??
    findCaseById(dirs.root, reference);
  if (!located) {
    throw notFoundError(
      `未找到用例：${reference}`,
      '传入用例文件路径或用例 id；草稿放在 cases/draft/，确认后的用例在 cases/confirmed/',
    );
  }
  const definition = loadCaseFile(located);
  return {
    file: located,
    relative: caseRelative(project, located),
    definition,
    location: locationOf(project, located),
  };
}

const CONFIRMATION_NAMESPACE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

function confirmationKey(caseId: string, namespace?: string): string {
  validateCaseId(caseId);
  if (namespace === undefined || namespace === '') {
    return caseId;
  }
  if (!CONFIRMATION_NAMESPACE_PATTERN.test(namespace)) {
    throw usageError(
      `确认命名空间不合法：${namespace}`,
      '命名空间只能包含字母、数字、点、下划线和短横线，且以字母或数字开头',
    );
  }
  return `${namespace}__${caseId}`;
}

export function confirmationPath(
  project: LoadedProject,
  caseId: string,
  namespace?: string,
): string {
  return path.join(caseDirs(project).confirmations, `${confirmationKey(caseId, namespace)}.json`);
}

export function loadConfirmation(
  project: LoadedProject,
  caseId: string,
  namespace?: string,
): CaseConfirmation | undefined {
  const file = confirmationPath(project, caseId, namespace);
  const record = readJsonFileOptional<CaseConfirmation>(file);
  if (!record) {
    return undefined;
  }
  if (record.schema !== CASE_CONFIRMATION_SCHEMA) {
    throw configError(`确认记录 schema 不正确：${file}`);
  }
  return record;
}


function minDistinctOf(step: CaseStep): number | undefined {
  if (typeof step.min_distinct === 'number' && Number.isFinite(step.min_distinct)) {
    return step.min_distinct;
  }
  return step.data_probe?.min_distinct;
}

/** 内联地址是否被已声明接口覆盖；只接受“等于或更窄”的匹配，避免放宽捕获范围。 */
function matchesCaptureStep(item: CaptureInterfaceSpec, step: CaseStep): boolean {
  const stepMethod = typeof step.method === 'string' ? step.method.toUpperCase() : undefined;
  if (item.method && stepMethod && item.method !== stepMethod) {
    return false;
  }
  const stepContains = typeof step.url_contains === 'string' ? step.url_contains : undefined;
  const stepEquals = typeof step.url_equals === 'string' ? step.url_equals : undefined;
  const stepRegex = typeof step.url_regex === 'string' ? step.url_regex : undefined;
  if (item.url_equals) {
    return stepEquals === item.url_equals;
  }
  if (item.url_contains) {
    if (stepEquals) {
      return stepEquals.includes(item.url_contains);
    }
    if (stepContains) {
      return stepContains.includes(item.url_contains);
    }
    return false;
  }
  if (item.url_regex) {
    if (stepRegex) {
      return stepRegex === item.url_regex;
    }
    if (stepContains) {
      try {
        return new RegExp(item.url_regex).test(stepContains);
      } catch {
        return false;
      }
    }
  }
  return false;
}

/**
 * 用例级与步骤级需求引用的并集。
 * 确认门禁、校验与列表展示统一以并集判定，避免只写在步骤上的需求绕过确认。
 */
export function caseRequirementIds(definition: CaseDefinition): string[] {
  const ids = new Set<string>(definition.requirement_ids ?? []);
  for (const step of definition.steps) {
    for (const id of step.requirement_ids ?? []) {
      ids.add(id);
    }
  }
  return [...ids];
}

export interface MigrateCaseOptions {
  source_file: string;
  source_sha256: string;
  generated_at?: string;
  generated_by?: string;
}

export interface MigratedCase {
  definition: CaseDefinition;
  mapped: number;
  stepsWithoutEvidence: string[];
}

/**
 * 把历史用例迁移到严格判定：为每个已有断言/回读的步骤生成一条预期项草稿。
 * 草稿只做机械映射，语义仍需人工确认；没有证据的步骤保持原样并列出来。
 */
export function migrateCaseDefinition(
  definition: CaseDefinition,
  options?: MigrateCaseOptions,
): MigratedCase {
  if ((definition.expected_items ?? []).length > 0) {
    throw configError(
      `用例已包含 expected_items，无需迁移：${definition.id}`,
      '如需重做迁移，先人工移除 expected_items，再执行 case migrate。',
    );
  }
  const items: CaseDefinition['expected_items'] = [];
  const steps: CaseStep[] = [];
  let mapped = 0;
  for (const step of definition.steps) {
    if (!hasExpectation(step)) {
      steps.push(step);
      continue;
    }
    mapped += 1;
    const itemId = `e${mapped}`;
    const description = `迁移草稿：${step.action}：${describeStepForMigration(step)}`;
    items.push({ id: itemId, description, criterion: 'machine' });
    steps.push({ ...step, covers: [...(step.covers ?? []), itemId] });
  }
  return {
    definition: {
      ...definition,
      ...(items.length > 0 ? { expected_items: items } : {}),
      ...(options
        ? {
            migration: {
              schema: 'aitest/case-migration@1' as const,
              status: 'draft' as const,
              generated_at: options.generated_at ?? nowIso(),
              generated_by: options.generated_by ?? 'aitest case migrate',
              source_file: options.source_file,
              source_sha256: options.source_sha256,
            },
          }
        : {}),
      steps,
    },
    mapped,
    stepsWithoutEvidence: definition.steps
      .filter((step) => stepWithoutEvidence(definition.steps, definition.steps.indexOf(step)))
      .map((step) => step.id ?? step.action),
  };
}

function describeStepForMigration(step: CaseStep): string {
  const target =
    (typeof step.selector === 'string' && step.selector) ||
    (typeof step.text === 'string' && step.text) ||
    (typeof step.url === 'string' && step.url) ||
    (typeof step.path === 'string' && step.path) ||
    step.id ||
    '';
  return target ? `${step.action} ${target}` : step.action;
}

export function checkCase(
  project: LoadedProject,
  definition: CaseDefinition,
  options: CaseCheckOptions = {},
): CaseCheckResult {
  const errors: CaseCheckIssue[] = [];
  const warnings: CaseCheckIssue[] = [];
  const strict = options.strict !== false;
  const gateIssue = (code: string, message: string, stepId?: string): void => {
    const issue: CaseCheckIssue = {
      level: strict ? 'error' : 'warning',
      code,
      message,
      ...(stepId ? { step_id: stepId } : {}),
    };
    if (strict) {
      errors.push(issue);
    } else {
      warnings.push(issue);
    }
  };
  const allRequirements = caseRequirementIds(definition);
  const requiresLink = options.requireRequirementLink === true || allRequirements.length > 0;
  const caseRequirements = definition.requirement_ids ?? [];
  const caseKnowledge = definition.knowledge_refs ?? [];

  if (allRequirements.length === 0 && options.requireRequirementLink) {
    errors.push({
      level: 'error',
      code: 'REQUIREMENT_LINK_MISSING',
      message: '需求驱动用例必须用 requirement_ids 关联至少一条需求',
    });
  }

  // 生成用例的 requirement_ids 可引用输入来源引用（如 req:<material>#<anchor>），由设计期追溯索引校验；
  // 这类引用不是项目需求条目，确认阶段只给警告，不阻断。
  const sourceRefId = /^(?:req|doc|ui|ui_design|code|runtime|legacy_case|note|requirement):[^\s]+$/;
  const generatedCase = definition.source?.kind === 'generated';
  const reportMissingRequirement = (id: string, stepId?: string): void => {
    if (generatedCase && sourceRefId.test(id)) {
      warnings.push({
        level: 'warning',
        code: 'REQUIREMENT_SOURCE_REF',
        message: `生成用例引用输入来源引用（非项目需求条目）：${id}`,
        ...(stepId ? { step_id: stepId } : {}),
      });
      return;
    }
    errors.push({
      level: 'error',
      code: 'REQUIREMENT_NOT_FOUND',
      message: stepId ? `步骤存在未知需求：${id}` : `用例引用的需求不存在：${id}`,
      ...(stepId ? { step_id: stepId } : {}),
    });
  };
  for (const id of caseRequirements) {
    let found = false;
    try {
      found = Boolean(getRequirement(project, id));
    } catch {
      found = false;
    }
    if (!found) {
      reportMissingRequirement(id);
    }
  }
  const seenKnowledge = new Set<string>();
  const checkKnowledge = (id: string, stepId?: string): void => {
    if (seenKnowledge.has(id)) {
      return;
    }
    seenKnowledge.add(id);
    if (!new KnowledgeStore(project).get(id)) {
      errors.push({
        level: 'error',
        code: 'KNOWLEDGE_NOT_FOUND',
        message: `知识条目不存在：${id}`,
        ...(stepId ? { step_id: stepId } : {}),
      });
    }
  };
  for (const id of caseKnowledge) {
    checkKnowledge(id);
  }
  definition.steps.forEach((step, index) => {
    for (const id of step.requirement_ids ?? []) {
      let found = false;
      try {
        found = Boolean(getRequirement(project, id));
      } catch {
        found = false;
      }
      if (!found) {
        reportMissingRequirement(id, step.id);
      }
    }
    for (const id of step.knowledge_refs ?? []) {
      checkKnowledge(id, step.id);
    }
    if (stepWithoutEvidence(definition.steps, index)) {
      gateIssue(
        'STEP_WITHOUT_EXPECTATION',
        `步骤 ${step.id} 没有断言或回读，其后也没有任何观测步骤，严格模式下不能据此判通过`,
        step.id,
      );
    }
  });

  const expectedItems = definition.expected_items ?? [];
  for (const item of expectedItems) {
    if (item.criterion === 'manual') {
      if (!item.manual_evidence) {
        gateIssue(
          'MANUAL_EVIDENCE_MISSING',
          `人工判定的预期项 ${item.id} 缺少 manual_evidence，不能判通过`,
        );
      }
      continue;
    }
    const covering = definition.steps.filter(
      (step) =>
        (step.covers ?? []).includes(item.id) ||
        (item.step_ids ?? []).includes(step.id ?? ''),
    );
    if (covering.length === 0) {
      gateIssue(
        'EXPECTED_ITEM_UNCOVERED',
        `预期项 ${item.id}「${item.description}」没有对应步骤`,
      );
      continue;
    }
    if (!covering.some(hasExpectation)) {
      gateIssue(
        'EXPECTED_ITEM_WITHOUT_EVIDENCE',
        `预期项 ${item.id}「${item.description}」绑定的步骤（${covering
          .map((step) => step.id)
          .join(', ')}）没有断言或回读`,
      );
    }
  }

  if (allRequirements.length > 0 && expectedItems.length === 0) {
    gateIssue(
      'EXPECTED_ITEMS_MISSING',
      '需求驱动用例必须声明 expected_items；没有预期模型时不能判通过',
    );
  }
  if (allRequirements.length === 0 && expectedItems.length === 0) {
    warnings.push({
      level: 'warning',
      code: 'EXPECTED_ITEMS_ABSENT',
      message: '用例未声明 expected_items：严格模式仍可执行，但无法核对需求预期是否完整',
    });
  }

  const dataPreconditions = definition.data_preconditions ?? [];
  for (const precondition of dataPreconditions) {
    const probing = definition.steps.filter(
      (step) => step.data_precondition === precondition.id,
    );
    if (probing.length === 0) {
      gateIssue(
        'DATA_PRECONDITION_UNPROBED',
        `数据前提 ${precondition.id}「${precondition.description}」没有数据探测步骤（assert_data_distinct 或带 data_probe 的筛选步骤）`,
      );
      continue;
    }
    if (
      precondition.min_distinct !== undefined &&
      probing.every((step) => (minDistinctOf(step) ?? 0) < (precondition.min_distinct as number))
    ) {
      gateIssue(
        'DATA_PRECONDITION_MISMATCH',
        `数据前提 ${precondition.id} 要求至少 ${precondition.min_distinct} 个不同值，但探测步骤的 min_distinct 更小`,
      );
    }
  }

  const capture = effectiveCaseCapture(project, definition);
  const responseSteps = definition.steps.filter((step) =>
    ['wait_for_response', 'expect_response'].includes(step.action),
  );
  for (const step of responseSteps) {
    if (capture.response === 'none') {
      gateIssue(
        'CAPTURE_DISABLED',
        `步骤 ${step.id} 需要响应捕获，但用例/项目的 capture.response=none`,
        step.id,
      );
      continue;
    }
    const interfaceId = typeof step.interface === 'string' ? step.interface : undefined;
    if (interfaceId && !capture.interfaces.some((item) => item.id === interfaceId)) {
      gateIssue(
        'CAPTURE_INTERFACE_UNDECLARED',
        `步骤 ${step.id} 引用了未声明的捕获接口：${interfaceId}`,
        step.id,
      );
      continue;
    }
    if (capture.response === 'all') {
      continue;
    }
    if (!interfaceId) {
      const matched = capture.interfaces.some((item) =>
        matchesCaptureStep(item, step),
      );
      if (!matched) {
        gateIssue(
          'CAPTURE_INTERFACE_UNDECLARED',
          `步骤 ${step.id} 的内联地址未在 capture.interfaces 声明；默认只捕获声明接口`,
          step.id,
        );
      }
    }
  }

  const assertionRequired = options.requireAssertion === true || requiresLink;
  if (assertionRequired && !definition.steps.some(hasExpectation)) {
    errors.push({
      level: 'error',
      code: 'ASSERTION_MISSING',
      message: '用例必须包含至少一个断言或回读，否则无法判定通过',
    });
  }
  if (allRequirements.length === 0 && !options.requireRequirementLink) {
    warnings.push({
      level: 'warning',
      code: 'REQUIREMENT_LINK_ABSENT',
      message: '用例未关联需求，按独立用例执行（不经过需求→用例确认门禁）',
    });
  }
  return { errors, warnings };
}

function copyCaseFile(source: string, target: string): void {
  ensureDir(path.dirname(target));
  fs.copyFileSync(source, target);
}

function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => stableValue(item));
  }
  if (value && typeof value === 'object') {
    const result: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      result[key] = stableValue((value as Record<string, unknown>)[key]);
    }
    return result;
  }
  return value;
}

/**
 * 解析后用例的稳定哈希：键序不影响结果，便于与确认记录对账；
 * 它描述语义内容，不替代文件字节的 sha256。
 */
export function caseDefinitionHash(definition: CaseDefinition): string {
  return sha256Text(JSON.stringify(stableValue(definition)));
}

function moveCaseFile(source: string, target: string): void {
  ensureDir(path.dirname(target));
  try {
    fs.renameSync(source, target);
  } catch {
    copyCaseFile(source, target);
    fs.rmSync(source, { force: true });
  }
}

export function confirmCase(input: ConfirmCaseInput): ConfirmCaseResult {
  const { project } = input;
  const operator = input.by.trim();
  if (!operator) {
    throw usageError('确认人不能为空', '确认必须由用户本人执行，用 --by 填写真实姓名；程序不提供默认值');
  }
  const resolved = resolveCase(project, input.reference);
  validateCaseId(resolved.definition.id);
  if (resolved.definition.migration && input.acceptMigration !== true) {
    throw configError(
      `迁移草稿尚未人工确认：${resolved.relative}`,
      '人工核对 expected_items 语义后，使用 case confirm --accept-migration 显式接受；确认记录会保留迁移来源与确认人。',
    );
  }
  // 外部用例（无需求关联）同样可以确认：来源由用例文件路径承担，
  // 不要求为每条外部用例虚构 requirement_ids。
  const check = checkCase(project, resolved.definition, {
    requireRequirementLink: false,
    requireAssertion: true,
    strict: input.strict !== false,
  });
  const fatal = check.errors.filter((item) => !DEFERRED_RUN_GATE_CODES.has(item.code));
  if (fatal.length > 0) {
    throw configError(
      `用例不符合确认条件：${resolved.relative}`,
      fatal.map((item) => item.message).join('；'),
    );
  }

  const dirs = caseDirs(project);
  const confirmedFile = path.join(
    dirs.confirmed,
    `${confirmationKey(resolved.definition.id, input.namespace)}.yaml`,
  );
  const sourceFile = sourceFileRelativeTo(project, resolved.file, input.sourceRelativeBase);
  const existing = loadConfirmation(project, resolved.definition.id, input.namespace);
  const currentHash = sha256File(resolved.file);
  if (
    existing &&
    existing.case_sha256 === currentHash &&
    existing.case_id === resolved.definition.id &&
    exists(confirmedFile)
  ) {
    if (
      input.sourceRelativeBase !== undefined &&
      existing.source_file !== undefined &&
      hasParentTraversal(existing.source_file)
    ) {
      const normalized: CaseConfirmation = { ...existing, source_file: sourceFile };
      writeJsonFile(confirmationPath(project, resolved.definition.id, input.namespace), normalized);
      return {
        confirmation: normalized,
        file: confirmedFile,
        relative: caseRelative(project, confirmedFile),
        already: true,
      };
    }
    return {
      confirmation: existing,
      file: confirmedFile,
      relative: caseRelative(project, confirmedFile),
      already: true,
    };
  }

  if (path.resolve(resolved.file) !== path.resolve(confirmedFile)) {
    if (resolved.location === 'draft') {
      moveCaseFile(resolved.file, confirmedFile);
    } else {
      copyCaseFile(resolved.file, confirmedFile);
    }
  }
  const confirmedHash = sha256File(confirmedFile);
  const timestamp = input.now ? input.now() : nowIso();
  const confirmation: CaseConfirmation = {
    schema: CASE_CONFIRMATION_SCHEMA,
    case_id: resolved.definition.id,
    case_file: caseRelative(project, confirmedFile),
    case_sha256: confirmedHash,
    case_hash: caseDefinitionHash(resolved.definition),
    requirement_ids: caseRequirementIds(resolved.definition),
    knowledge_refs: resolved.definition.knowledge_refs ?? [],
    confirmed_by: operator,
    confirmed_at: timestamp,
    ...(resolved.definition.migration
      ? {
          migration: {
            ...resolved.definition.migration,
            accepted_by: operator,
            accepted_at: timestamp,
          },
        }
      : {}),
    ...(path.resolve(resolved.file) !== path.resolve(confirmedFile)
      ? { source_file: sourceFile }
      : {}),
  };
  writeJsonFile(confirmationPath(project, resolved.definition.id, input.namespace), confirmation);
  return {
    confirmation,
    file: confirmedFile,
    relative: caseRelative(project, confirmedFile),
    already: false,
  };
}

export function verifyRunGate(project: LoadedProject, resolved: ResolvedCase): VerificationResult {
  if (resolved.location === 'draft') {
    throw blockedError(
      `用例仍是草稿，未通过人工确认：${resolved.relative}`,
      '先执行 aitest case confirm <用例 id 或文件>，确认后从 cases/confirmed/ 执行',
    );
  }
  const requirementIds = caseRequirementIds(resolved.definition);
  const confirmation = loadConfirmation(project, resolved.definition.id);
  if (!confirmation) {
    // 外部用例（无需求关联）不强制确认，执行侧自行决定是否先确认；
    // 需求驱动用例必须有确认记录才能执行。
    if (requirementIds.length === 0) {
      return { required: false };
    }
    throw blockedError(
      `需求驱动用例尚未确认：${resolved.definition.id}`,
      '执行 aitest case confirm <用例 id 或文件> 完成人工确认后再执行',
    );
  }
  if (confirmation.case_id !== resolved.definition.id) {
    throw blockedError(
      `确认记录与用例不匹配：${confirmation.case_id} ≠ ${resolved.definition.id}`,
      '重新执行 aitest case confirm 生成新的确认记录',
    );
  }
  const hash = sha256File(resolved.file);
  if (confirmation.case_sha256 !== hash) {
    throw blockedError(
      `用例在确认后被修改：${resolved.definition.id}`,
      '确认只对确认时的内容有效；重新执行 aitest case confirm 后再运行',
    );
  }
  if (
    confirmation.case_hash &&
    confirmation.case_hash !== caseDefinitionHash(resolved.definition)
  ) {
    throw blockedError(
      `用例解析内容与确认记录不一致：${resolved.definition.id}`,
      '重新执行 aitest case confirm 生成新的确认记录后再运行',
    );
  }
  return { required: true, confirmation };
}

export function buildTraceability(
  project: LoadedProject,
  definition: CaseDefinition,
  caseFile: string,
  result: RunResult,
  confirmation?: CaseConfirmation,
): TraceabilityInfo {
  const store = new KnowledgeStore(project);
  const requirementIds = new Set<string>(definition.requirement_ids ?? []);
  for (const step of definition.steps) {
    for (const id of step.requirement_ids ?? []) {
      requirementIds.add(id);
    }
  }
  const requirements: TraceabilityRequirement[] = [];
  for (const id of requirementIds) {
    try {
      const entry = getRequirement(project, id);
      if (entry) {
        requirements.push({
          id: entry.id,
          title: entry.title,
          version: entry.version,
          source: entry.source.locator,
          found: true,
        });
        continue;
      }
    } catch {
      // 前缀歧义或缺失统一按未找到处理，报告需要继续生成。
    }
    requirements.push({ id, title: '', version: 0, source: '', found: false });
  }

  const knowledgeIds = new Set<string>([...(definition.knowledge_refs ?? [])]);
  for (const step of definition.steps) {
    for (const id of step.knowledge_refs ?? []) {
      knowledgeIds.add(id);
    }
  }
  const knowledge: TraceabilityKnowledge[] = [];
  for (const id of knowledgeIds) {
    const entry = store.get(id);
    knowledge.push(
      entry
        ? {
            id: entry.id,
            title: entry.title,
            type: entry.type,
            status: entry.status,
            found: true,
          }
        : { id, title: '', type: '', status: '', found: false },
    );
  }

  const steps: TraceabilityStep[] = result.steps.map((step) => {
    const source = definition.steps.find((item) => item.id === step.id);
    return {
      step_id: step.id,
      status: step.status,
      requirement_ids: source?.requirement_ids ?? definition.requirement_ids ?? [],
      knowledge_refs: source?.knowledge_refs ?? definition.knowledge_refs ?? [],
      evidence: step.evidence.map((item) => item.path),
    };
  });

  const absoluteCaseFile = path.isAbsolute(caseFile)
    ? caseFile
    : path.resolve(project.dir, caseFile);
  const fileSha = exists(absoluteCaseFile) ? sha256File(absoluteCaseFile) : undefined;
  const hashVerified = Boolean(
    confirmation && fileSha && confirmation.case_sha256 === fileSha,
  );

  return {
    requirements,
    knowledge,
    case: {
      id: definition.id,
      file: caseFile,
      ...(fileSha ? { file_sha256: fileSha } : {}),
      case_hash: caseDefinitionHash(definition),
      ...(confirmation
        ? {
            confirmed_by: confirmation.confirmed_by,
            confirmed_at: confirmation.confirmed_at,
            confirmation_file: relativePosix(
              project.dir,
              confirmationPath(project, confirmation.case_id),
            ),
          }
        : {}),
      hash_verified: hashVerified,
    },
    steps,
  };
}

export interface CaseListEntry {
  id: string;
  title: string;
  location: CaseLocation;
  file: string;
  requirement_ids: string[];
  confirmed: boolean;
  confirmed_by?: string;
  confirmed_at?: string;
}

function listCaseFiles(dir: string): string[] {
  if (!isDirectory(dir)) {
    return [];
  }
  return fs
    .readdirSync(dir)
    .filter((name) => /\.ya?ml$/i.test(name))
    .sort()
    .map((name) => path.join(dir, name));
}

const TASK_LOCATION_DIR = '.locations';

function registeredTaskIds(project: LoadedProject): string[] {
  const tasksDir = path.join(project.dir, 'tasks');
  if (!isDirectory(tasksDir)) {
    return [];
  }
  const ids = new Set<string>();
  for (const entry of fs.readdirSync(tasksDir, { withFileTypes: true })) {
    if (entry.isDirectory() && entry.name !== TASK_LOCATION_DIR) {
      ids.add(entry.name);
    }
  }
  const locationDir = path.join(tasksDir, TASK_LOCATION_DIR);
  if (isDirectory(locationDir)) {
    for (const name of fs.readdirSync(locationDir)) {
      if (name.endsWith('.json')) {
        ids.add(name.slice(0, -'.json'.length));
      }
    }
  }
  return [...ids];
}

function isTaskNamespaceCopy(
  project: LoadedProject,
  file: string,
  taskIds: readonly string[],
): boolean {
  const stem = path.basename(file).replace(/\.ya?ml$/i, '');
  if (!stem.includes('__')) {
    return false;
  }
  const relative = caseRelative(project, file);
  const record = readJsonFileOptional<CaseConfirmation>(
    path.join(caseDirs(project).confirmations, `${stem}.json`),
  );
  if (record && record.case_file === relative) {
    return record.case_id !== stem;
  }
  return taskIds.some((taskId) => stem.startsWith(`${taskId}__`));
}

export function listCases(project: LoadedProject): CaseListEntry[] {
  const dirs = caseDirs(project);
  const entries: CaseListEntry[] = [];
  const taskIds = registeredTaskIds(project);
  for (const [dir, location] of [
    [dirs.draft, 'draft'],
    [dirs.confirmed, 'confirmed'],
  ] as Array<[string, CaseLocation]>) {
    for (const file of listCaseFiles(dir)) {
      if (location === 'confirmed' && isTaskNamespaceCopy(project, file, taskIds)) {
        continue;
      }
      let definition: CaseDefinition;
      try {
        const parsed = parseCaseDefinition(YAML.parse(readTextFile(file)));
        if (!parsed.definition) {
          continue;
        }
        definition = parsed.definition;
      } catch {
        continue;
      }
      const confirmation =
        location === 'confirmed' ? loadConfirmation(project, definition.id) : undefined;
      entries.push({
        id: definition.id,
        title: definition.title,
        location,
        file: caseRelative(project, file),
        requirement_ids: caseRequirementIds(definition),
        confirmed: Boolean(
          confirmation && confirmation.case_sha256 === sha256File(file),
        ),
        ...(confirmation
          ? { confirmed_by: confirmation.confirmed_by, confirmed_at: confirmation.confirmed_at }
          : {}),
      });
    }
  }
  return entries;
}
