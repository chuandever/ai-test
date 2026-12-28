import fs from 'node:fs';
import path from 'node:path';

import { V1Error, toV1Error } from '../contracts/errors.js';
import { canonicalJson, sha256Hex, shortHash8, validateWithSchema } from '../contracts/loader.js';
import type {
  CapabilityHash,
  InputBundle,
  PlanApproval,
  TestCaseV1,
  TestPlan,
  WriteApproval,
} from '../contracts/types.js';
import { loadCapabilities } from '../core/capability.js';
import { resolveEnvironmentId as resolveProjectEnvironmentId } from '../core/project.js';
import {
  caseDefinitionHash,
  confirmCase,
  confirmationPath as projectConfirmationPath,
  loadConfirmation,
  resolveCase,
} from '../core/caseWorkflow.js';
import {
  ensureDir,
  exists,
  nowIso,
  readJsonFileOptional,
  sha256File,
  writeJsonFile,
} from '../core/fsx.js';
import type { CaseConfirmation, LoadedProject, WritePolicySpec } from '../types.js';
import {
  portableTaskPath,
  resolveTaskStoredPath,
  taskPaths,
  type ApprovalRecord,
} from './taskStore.js';

export interface AutoCaseConfirmation extends CaseConfirmation {
  auto?: boolean;
}

export function planHashOf(plan: TestPlan | Record<string, unknown>): string {
  return sha256Hex(canonicalJson(plan));
}

export function writePolicyHashOf(policy: WritePolicySpec | Record<string, unknown>): string {
  return sha256Hex(canonicalJson(policy));
}

export function planApprovalFileName(planHash: string): string {
  return `plan-${planHash.slice(0, 8)}.json`;
}

export function isAutoPlanApprovalRef(ref: string): boolean {
  return ref.startsWith('auto:plan:');
}

export function writeApprovalFileName(approval: Omit<WriteApproval, 'approved_at' | 'note'>): string {
  const semantic = {
    task_id: approval.task_id,
    capability_ids: [...approval.capability_ids].sort(),
    scopes: [...approval.scopes].sort(),
    environment: approval.environment,
    approval_ref: approval.approval_ref,
    approved_by: approval.approved_by,
    irreversible: approval.irreversible,
    write_policy_hash: approval.write_policy_hash,
    ...(approval.capability_hashes !== undefined
      ? {
          capability_hashes: normalizeCapabilityHashes(approval.capability_hashes),
        }
      : {}),
  };
  return `write-${shortHash8(canonicalJson(semantic))}.json`;
}

/** 按 capability_id 排序去重；同一能力出现不同 sha256 时按审批哈希冲突拒绝。 */
export function normalizeCapabilityHashes(
  hashes: readonly CapabilityHash[],
  context?: { taskId?: string },
): CapabilityHash[] {
  const byId = new Map<string, string>();
  for (const item of hashes) {
    const existing = byId.get(item.capability_id);
    if (existing !== undefined && existing !== item.sha256) {
      throw hashMismatch('写审批能力哈希冲突：同一 capability_id 存在不同 sha256', {
        ...(context?.taskId ? { task_id: context.taskId } : {}),
        capability_id: item.capability_id,
        recorded_hashes: [existing, item.sha256],
      });
    }
    byId.set(item.capability_id, item.sha256);
  }
  return [...byId.entries()]
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([capability_id, sha256]) => ({ capability_id, sha256 }));
}

function defaultTaskDir(projectDir: string, taskId: string): string {
  return taskPaths(projectDir, taskId).dir;
}

/** 任务确认记录：复用项目 cases/confirmations 目录，以 `<task_id>__<case_id>` 命名空间隔离。 */
export function taskConfirmationPath(
  project: LoadedProject | string,
  taskId: string,
  caseId: string,
  _taskDir?: string,
): string {
  const projectLike = typeof project === 'string' ? ({ dir: path.resolve(project) } as LoadedProject) : project;
  return projectConfirmationPath(projectLike, caseId, taskId);
}

export function taskConfirmedCasePath(
  project: LoadedProject | string,
  taskId: string,
  caseId: string,
  _taskDir?: string,
): string {
  const projectDir = typeof project === 'string' ? project : project.dir;
  return path.join(path.resolve(projectDir), 'cases', 'confirmed', `${taskId}__${caseId}.yaml`);
}

export interface CreatePlanApprovalParams {
  projectDir: string;
  taskId: string;
  taskDir?: string;
  plan: TestPlan;
  planId?: string;
  approvedBy: string;
  note?: string;
  now?: Date;
}

export interface ApprovalWriteResult<T> {
  approval: T;
  file: string;
  relative: string;
  already: boolean;
}

export function createPlanApproval(
  params: CreatePlanApprovalParams,
): ApprovalWriteResult<PlanApproval> {
  const approvedBy = params.approvedBy.trim();
  if (approvedBy.length === 0) {
    throw new V1Error('USAGE', '计划审批必须提供 --by', {
      reasonCode: 'invalid_argument',
      hint: '确认必须由用户本人执行，用 --by 填写真实姓名',
    });
  }
  const planHash = planHashOf(params.plan);
  const approval: PlanApproval = {
    schema: 'aitest/plan-approval@1',
    task_id: params.taskId,
    plan_id: params.planId ?? params.plan.plan_id,
    plan_hash: planHash,
    approved_by: approvedBy,
    approved_at: nowIso(params.now ?? new Date()),
    scope: 'plan',
    ...(params.note ? { note: params.note } : {}),
  };
  const schema = validateWithSchema('plan-approval', approval);
  if (!schema.valid) {
    throw new V1Error('CONFIG', '计划审批记录不符合 Schema', {
      reasonCode: 'schema_invalid',
      details: { errors: schema.errors },
    });
  }
  const taskDir = params.taskDir
    ? path.resolve(params.taskDir)
    : defaultTaskDir(path.resolve(params.projectDir), params.taskId);
  const file = path.join(taskDir, 'approvals', planApprovalFileName(planHash));
  const relative = portableTaskPath(path.resolve(params.projectDir), taskDir, file);
  if (exists(file)) {
    const existing = readJsonFileOptional<PlanApproval>(file);
    if (existing) {
      return { approval: existing, file, relative, already: true };
    }
  }
  ensureDir(path.dirname(file));
  writeJsonFile(file, approval);
  return { approval, file, relative, already: false };
}

export interface VerifyPlanApprovalParams {
  projectDir: string;
  taskId: string;
  taskDir?: string;
  plan: TestPlan;
  approvals: readonly ApprovalRecord[];
  /** 需要人工审批时忽略自动审批记录，仅认可带人工确认记录的审批。 */
  requireHuman?: boolean;
}

export interface VerifyApprovalResult<T> {
  ok: boolean;
  reason?: 'missing';
  approval?: T;
}

function hashMismatch(message: string, details: Record<string, unknown>): V1Error {
  return new V1Error('CONFIG', message, {
    reasonCode: 'confirmation_hash_mismatch',
    hint: '产物变化后旧审批自动失效；重新执行 aitest task confirm 生成与当前产物哈希绑定的审批记录',
    details,
  });
}

export function verifyPlanApproval(
  params: VerifyPlanApprovalParams,
): VerifyApprovalResult<PlanApproval> {
  const projectDir = path.resolve(params.projectDir);
  const taskDir = params.taskDir
    ? path.resolve(params.taskDir)
    : defaultTaskDir(projectDir, params.taskId);
  const planHash = planHashOf(params.plan);
  const records = params.approvals.filter((item) => item.approval_type === 'plan');
  if (records.length === 0) {
    return { ok: false, reason: 'missing' };
  }
  const matching = records.filter((item) => item.artifact_hash === planHash);
  if (matching.length === 0) {
    throw hashMismatch('计划产物哈希与审批记录不一致', {
      expected_hash: planHash,
      recorded_hashes: records.map((item) => item.artifact_hash),
      task_id: params.taskId,
    });
  }
  const humanRecords = matching.filter((item) => !isAutoPlanApprovalRef(item.approval_ref));
  if (params.requireHuman === true && humanRecords.length === 0) {
    return { ok: false, reason: 'missing' };
  }
  const selected = humanRecords.length > 0 ? humanRecords[humanRecords.length - 1]! : matching[matching.length - 1]!;
  if (isAutoPlanApprovalRef(selected.approval_ref)) {
    const approval: PlanApproval = {
      schema: 'aitest/plan-approval@1',
      task_id: params.taskId,
      plan_id: params.plan.plan_id,
      plan_hash: planHash,
      approved_by: selected.approved_by,
      approved_at: selected.approved_at,
      scope: 'plan',
    };
    return { ok: true, approval };
  }
  const file = resolveTaskStoredPath(projectDir, taskDir, selected.approval_ref);
  const approval = readJsonFileOptional<PlanApproval>(file);
  if (!approval) {
    throw new V1Error('CONFIG', '计划审批记录文件缺失', {
      reasonCode: 'schema_invalid',
      details: { approval_ref: selected.approval_ref, task_id: params.taskId },
    });
  }
  const schema = validateWithSchema('plan-approval', approval);
  if (!schema.valid || approval.schema !== 'aitest/plan-approval@1') {
    throw new V1Error('CONFIG', '计划审批记录不符合 Schema', {
      reasonCode: 'schema_invalid',
      details: { errors: schema.errors },
    });
  }
  if (
    approval.task_id !== params.taskId ||
    approval.plan_hash !== planHash ||
    approval.plan_id !== params.plan.plan_id
  ) {
    throw hashMismatch('计划审批记录与当前任务或计划不一致', {
      task_id: params.taskId,
      expected_hash: planHash,
      recorded_hash: approval.plan_hash,
      expected_plan_id: params.plan.plan_id,
      recorded_plan_id: approval.plan_id,
    });
  }
  return { ok: true, approval };
}

export function planApprovalRecord(result: ApprovalWriteResult<PlanApproval>): ApprovalRecord {
  return {
    approval_type: 'plan',
    approval_ref: result.relative,
    approved_by: result.approval.approved_by,
    approved_at: result.approval.approved_at,
    scope: 'plan',
    artifact_hash: result.approval.plan_hash,
  };
}

export function caseApprovalRecord(
  projectDir: string,
  taskId: string,
  taskDir: string | undefined,
  confirmation: CaseConfirmation,
): ApprovalRecord {
  const resolvedProject = path.resolve(projectDir);
  const confirmationFile = taskConfirmationPath(resolvedProject, taskId, confirmation.case_id);
  return {
    approval_type: 'cases',
    approval_ref: portableTaskPath(
      resolvedProject,
      taskDir ? path.resolve(taskDir) : defaultTaskDir(resolvedProject, taskId),
      confirmationFile,
    ),
    approved_by: confirmation.confirmed_by,
    approved_at: confirmation.confirmed_at,
    scope: 'cases',
    artifact_hash: confirmation.case_hash ?? confirmation.case_sha256,
  };
}

export function upsertApprovalRecord(doc: { approvals: ApprovalRecord[] }, record: ApprovalRecord): void {
  const index = doc.approvals.findIndex(
    (item) =>
      item.approval_type === record.approval_type &&
      item.approval_ref === record.approval_ref &&
      item.artifact_hash === record.artifact_hash,
  );
  if (index >= 0) {
    doc.approvals[index] = record;
  } else {
    doc.approvals.push(record);
  }
}

function copyFile(source: string, target: string): void {
  ensureDir(path.dirname(target));
  if (path.resolve(source) === path.resolve(target)) {
    return;
  }
  fs.copyFileSync(source, target);
}

function resolveCaseForTask(project: LoadedProject, caseFile: string) {
  try {
    return resolveCase(project, caseFile);
  } catch (error) {
    throw toV1Error(error);
  }
}

export interface CreateTaskCaseConfirmationParams {
  project: LoadedProject;
  taskId: string;
  taskDir?: string;
  caseFile: string;
  by: string;
  acceptMigration?: boolean;
  note?: string;
  now?: Date;
}

/**
 * 任务级人工确认：复用既有 confirmCase 校验与迁移接受门禁，确认记录与副本写入项目
 * cases/confirmations 与 cases/confirmed，并使用 `<task_id>__<case_id>` 命名空间隔离任务。
 */
export function createTaskCaseConfirmation(
  params: CreateTaskCaseConfirmationParams,
): { confirmation: CaseConfirmation; file: string; relative: string; confirmation_ref: string } {
  const by = params.by.trim();
  if (by.length === 0) {
    throw new V1Error('USAGE', '确认必须提供 --by', {
      reasonCode: 'invalid_argument',
      hint: '确认必须由用户本人执行，用 --by 填写真实姓名；程序不提供默认值',
    });
  }
  const projectDir = path.resolve(params.project.dir);
  const resolved = resolveCaseForTask(params.project, params.caseFile);
  const previous = loadConfirmation(params.project, resolved.definition.id, params.taskId) as
    | AutoCaseConfirmation
    | undefined;
  if (previous?.auto === true) {
    fs.rmSync(projectConfirmationPath(params.project, resolved.definition.id, params.taskId), {
      force: true,
    });
  }
  const taskDir = params.taskDir ? path.resolve(params.taskDir) : defaultTaskDir(projectDir, params.taskId);
  let confirmed: ReturnType<typeof confirmCase>;
  try {
    confirmed = confirmCase({
      project: params.project,
      reference: params.caseFile,
      by,
      now: () => nowIso(params.now ?? new Date()),
      ...(params.acceptMigration !== undefined ? { acceptMigration: params.acceptMigration } : {}),
      namespace: params.taskId,
      sourceRelativeBase: taskDir,
    });
  } catch (error) {
    throw toV1Error(error);
  }
  const confirmationFile = taskConfirmationPath(params.project, params.taskId, confirmed.confirmation.case_id);
  return {
    confirmation: confirmed.confirmation,
    file: confirmed.file,
    relative: portableTaskPath(projectDir, taskDir, confirmed.file),
    confirmation_ref: portableTaskPath(projectDir, taskDir, confirmationFile),
  };
}

export interface AutoCaseConfirmationParams {
  project: LoadedProject;
  taskId: string;
  taskDir?: string;
  caseFile: string;
  level: 'L1' | 'L2' | 'L3';
  now?: Date;
}

/**
 * 自主级别 L2/L3 下自动确认低风险只读用例：写任务级确认记录与副本，
 * 额外标记 auto=true 便于审计区分；不影响其他任务的同名用例。
 */
export function writeAutoCaseConfirmation(
  params: AutoCaseConfirmationParams,
): { confirmation: AutoCaseConfirmation; file: string; relative: string; confirmation_ref: string } {
  const projectDir = path.resolve(params.project.dir);
  const taskDir = params.taskDir ? path.resolve(params.taskDir) : defaultTaskDir(projectDir, params.taskId);
  const resolved = resolveCaseForTask(params.project, params.caseFile);
  if (resolved.definition.migration) {
    throw new V1Error('CONFIG', `迁移草稿需要人工显式接受：${resolved.definition.id}`, {
      reasonCode: 'validation_failed',
      hint: '执行 aitest task confirm --scope cases --case <id> --by <name> --accept-migration 显式接受迁移草稿',
    });
  }
  const confirmedFile = taskConfirmedCasePath(params.project, params.taskId, resolved.definition.id, params.taskDir);
  copyFile(resolved.file, confirmedFile);
  const confirmation: AutoCaseConfirmation = {
    schema: 'aitest/case-confirmation@1',
    case_id: resolved.definition.id,
    case_file: portableTaskPath(projectDir, taskDir, confirmedFile),
    case_sha256: sha256File(confirmedFile),
    case_hash: caseDefinitionHash(resolved.definition),
    requirement_ids: resolved.definition.requirement_ids ?? [],
    knowledge_refs: resolved.definition.knowledge_refs ?? [],
    confirmed_by: `autonomy:${params.level}`,
    confirmed_at: nowIso(params.now ?? new Date()),
    auto: true,
  };
  const confirmationFile = taskConfirmationPath(projectDir, params.taskId, resolved.definition.id, params.taskDir);
  ensureDir(path.dirname(confirmationFile));
  writeJsonFile(confirmationFile, confirmation);
  return {
    confirmation,
    file: confirmedFile,
    relative: portableTaskPath(projectDir, taskDir, confirmedFile),
    confirmation_ref: portableTaskPath(projectDir, taskDir, confirmationFile),
  };
}

export interface VerifyCaseConfirmationParams {
  project: LoadedProject;
  taskId: string;
  taskDir?: string;
  caseFile: string;
  caseId: string;
  requireHuman: boolean;
}

export interface VerifiedCaseConfirmation {
  ok: boolean;
  reason?: 'missing';
  confirmation?: AutoCaseConfirmation;
}

/** 校验任务级确认记录与当前用例内容/解析语义的哈希绑定，以及确认方式是否符合自主级别要求。 */
export function verifyCaseConfirmation(
  params: VerifyCaseConfirmationParams,
): VerifiedCaseConfirmation {
  const projectDir = path.resolve(params.project.dir);
  const taskDir = params.taskDir ? path.resolve(params.taskDir) : defaultTaskDir(projectDir, params.taskId);
  const confirmation = loadConfirmation(params.project, params.caseId, params.taskId) as
    | AutoCaseConfirmation
    | undefined;
  if (!confirmation) {
    return { ok: false, reason: 'missing' };
  }
  if (confirmation.case_id !== params.caseId) {
    throw hashMismatch('确认记录与用例不匹配', {
      case_id: params.caseId,
      recorded_case_id: confirmation.case_id,
    });
  }
  if (params.requireHuman && confirmation.auto === true) {
    return { ok: false, reason: 'missing' };
  }
  const resolved = resolveCaseForTask(params.project, params.caseFile);
  const currentHash = sha256File(params.caseFile);
  if (confirmation.case_sha256 !== currentHash) {
    throw hashMismatch('用例文件在确认后被修改', {
      case_id: params.caseId,
      expected_sha256: confirmation.case_sha256,
      actual_sha256: currentHash,
    });
  }
  const parsedHash = caseDefinitionHash(resolved.definition);
  if (confirmation.case_hash !== undefined && confirmation.case_hash !== parsedHash) {
    throw hashMismatch('用例解析内容与确认记录不一致', {
      case_id: params.caseId,
      expected_hash: confirmation.case_hash,
      actual_hash: parsedHash,
    });
  }
  const confirmedFile = taskConfirmedCasePath(params.project, params.taskId, params.caseId, params.taskDir);
  if (!exists(confirmedFile) || sha256File(confirmedFile) !== confirmation.case_sha256) {
    throw hashMismatch('确认后的用例副本缺失或已变更', {
      case_id: params.caseId,
      confirmed_file: portableTaskPath(projectDir, taskDir, confirmedFile),
    });
  }
  return { ok: true, confirmation };
}

export interface CreateWriteApprovalParams {
  project: LoadedProject;
  projectDir: string;
  taskId: string;
  taskDir?: string;
  bundle: InputBundle;
  plan: TestPlan;
  cases: readonly TestCaseV1[];
  selectedCaseIds?: readonly string[];
  all?: boolean;
  approvalRef?: string;
  approvedBy: string;
  note?: string;
  now?: Date;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isWriteCase(candidate: TestCaseV1): boolean {
  return candidate.write === true || candidate.phase === 2 || candidate.read_only === false;
}

function caseCapabilities(candidate: TestCaseV1): string[] {
  const ids = new Set<string>(candidate.requires ?? []);
  for (const claim of candidate.capability_claims ?? []) {
    if (typeof claim.capability === 'string') {
      ids.add(claim.capability);
    }
  }
  return [...ids];
}

function resolveBundleEnvironmentId(project: LoadedProject, bundle: InputBundle): string {
  const target = isRecord(bundle.target) ? bundle.target : {};
  const environments = Array.isArray(target.environments) ? target.environments : [];
  const first = environments.find((item) => isRecord(item));
  if (!first || typeof first.id !== 'string' || first.id.trim() === '') {
    throw new V1Error('CONFIG_MISSING_INPUT', '写审批需要当前任务目标环境 id', {
      reasonCode: 'input_missing_target',
      hint: '在 InputBundle.target.environments[].id 补齐环境标识',
    });
  }
  return resolveProjectEnvironmentId(project, bundle);
}

function resolveApprovalRef(
  bundle: InputBundle,
  explicit: string | undefined,
  policy: WritePolicySpec,
): string {
  const fromFlag = explicit?.trim() ?? '';
  let fromBundle = '';
  const execution = isRecord(bundle.execution) ? bundle.execution : {};
  const writePolicy = isRecord(execution.write_policy) ? execution.write_policy : {};
  if (typeof writePolicy.approval_ref === 'string') {
    fromBundle = writePolicy.approval_ref.trim();
  }
  const approvalRef = fromFlag || fromBundle;
  if (approvalRef.length === 0) {
    throw new V1Error('CONFIG_MISSING_INPUT', '写审批缺少审批引用（approval_ref）', {
      reasonCode: 'input_missing_approval_ref',
      hint: '用 --approval-ref 显式传入，或在 InputBundle.execution.write_policy.approval_ref 中补齐',
    });
  }
  if (policy.approval_ref && policy.approval_ref.trim() !== '' && approvalRef !== policy.approval_ref.trim()) {
    throw new V1Error('BLOCKED', '写审批引用与项目写策略的 approval_ref 不一致', {
      reasonCode: 'no_write_auth',
      hint: '写审批引用必须与 project.yaml 中 write_policy.approval_ref 完全一致',
      details: { requested: approvalRef, policy: policy.approval_ref },
    });
  }
  return approvalRef;
}

function selectedCapabilityIds(
  params: CreateWriteApprovalParams,
  capabilityIdsFromCases: (candidate: TestCaseV1) => string[],
): string[] {
  const selected = [...(params.selectedCaseIds ?? [])];
  if (selected.length > 0) {
    const ids = new Set<string>();
    for (const caseId of selected) {
      const candidate = params.cases.find((item) => item.id === caseId);
      if (!candidate) {
        throw new V1Error('USAGE', `未找到所选用例：${caseId}`, {
          reasonCode: 'invalid_argument',
        });
      }
      if (!isWriteCase(candidate)) {
        throw new V1Error('USAGE', `所选用例不是写用例：${caseId}`, {
          reasonCode: 'invalid_argument',
          hint: '写审批只能绑定写用例（write=true / phase=2）',
        });
      }
      for (const capability of capabilityIdsFromCases(candidate)) {
        ids.add(capability);
      }
    }
    return [...ids];
  }
  if (params.all === true) {
    const phase = (params.plan.strategy?.phases ?? []).find(
      (item) => item.phase === 'write_sandbox',
    );
    const needsWritePoints = (params.plan.test_points ?? []).some(
      (point) => point.needs_write === true,
    );
    if (!phase && !needsWritePoints) {
      return [];
    }
    const pointIds = new Set(phase?.test_point_ids ?? []);
    const ids = new Set<string>();
    for (const point of params.plan.test_points ?? []) {
      if (!pointIds.has(point.test_point_id)) {
        continue;
      }
      for (const capability of point.capability_requirements ?? []) {
        ids.add(capability);
      }
    }
    for (const candidate of params.cases) {
      if (!isWriteCase(candidate)) {
        continue;
      }
      for (const capability of capabilityIdsFromCases(candidate)) {
        ids.add(capability);
      }
    }
    return [...ids];
  }
  return [];
}

/**
 * 生成写范围审批记录：能力、范围、环境、审批引用、不可逆标记与写策略哈希全部按契约口径推导。
 */
export function createWriteApproval(
  params: CreateWriteApprovalParams,
): ApprovalWriteResult<WriteApproval> {
  const approvedBy = params.approvedBy.trim();
  if (approvedBy.length === 0) {
    throw new V1Error('USAGE', '写审批必须提供 --by', {
      reasonCode: 'invalid_argument',
      hint: '确认必须由用户本人执行，用 --by 填写真实姓名',
    });
  }
  const policy = params.project.data.write_policy;
  if (policy.status !== 'approved') {
    throw new V1Error('BLOCKED', `写策略未授权：write_policy.status=${policy.status}`, {
      reasonCode: 'no_write_auth',
      hint: '写策略只能由 aitest write policy set 单独授权；task confirm 不能修改 write_policy',
    });
  }
  const capabilityIds = selectedCapabilityIds(params, caseCapabilities);
  if (capabilityIds.length === 0) {
    throw new V1Error('USAGE', '所选写用例/写测试点未声明任何写能力', {
      reasonCode: 'invalid_argument',
      hint: '用 --case 指定写用例，或用 --all 覆盖 write_sandbox 阶段的写测试点',
    });
  }
  const loaded = loadCapabilities(params.project);
  const missing = capabilityIds.filter((id) => !loaded.capabilities.has(id));
  if (missing.length > 0) {
    throw new V1Error('CONFIG', `找不到写能力定义：${missing.join('、')}`, {
      reasonCode: 'validation_failed',
      hint: '在项目 capabilities/ 目录补齐能力定义，或在用例中引用已登记能力',
      details: { missing_capabilities: missing },
    });
  }
  const specs = capabilityIds.map((id) => loaded.capabilities.get(id)!);
  const scopes = [...new Set(specs.map((spec) => spec.scope).filter((scope) => scope.trim() !== ''))];
  if (scopes.length === 0) {
    throw new V1Error('USAGE', '所选写能力缺少 scope 定义', {
      reasonCode: 'invalid_argument',
    });
  }
  const environment = resolveBundleEnvironmentId(params.project, params.bundle);
  const approvalRef = resolveApprovalRef(params.bundle, params.approvalRef, policy);
  const irreversible = specs.some((spec) => spec.irreversible);
  const normalizedCapabilityIds = [...new Set(capabilityIds)].sort();
  const capabilityHashes: CapabilityHash[] = normalizeCapabilityHashes(
    normalizedCapabilityIds
      .filter((id) => loaded.capabilities.get(id)?.file !== undefined)
      .map((id) => ({
        capability_id: id,
        sha256: sha256File(loaded.capabilities.get(id)!.file!),
      })),
    { taskId: params.taskId },
  );
  const approval: WriteApproval = {
    schema: 'aitest/write-approval@1',
    task_id: params.taskId,
    capability_ids: normalizedCapabilityIds,
    scopes: scopes.sort(),
    environment,
    approval_ref: approvalRef,
    approved_by: approvedBy,
    approved_at: nowIso(params.now ?? new Date()),
    irreversible,
    write_policy_hash: writePolicyHashOf(policy),
    capability_hashes: capabilityHashes,
    ...(params.note ? { note: params.note } : {}),
  };
  const schema = validateWithSchema('write-approval', approval);
  if (!schema.valid) {
    throw new V1Error('CONFIG', '写审批记录不符合 Schema', {
      reasonCode: 'schema_invalid',
      details: { errors: schema.errors },
    });
  }
  const projectDir = path.resolve(params.projectDir);
  const taskDir = params.taskDir ? path.resolve(params.taskDir) : defaultTaskDir(projectDir, params.taskId);
  const file = path.join(taskDir, 'approvals', writeApprovalFileName(approval));
  const relative = portableTaskPath(projectDir, taskDir, file);
  if (exists(file)) {
    const existing = readJsonFileOptional<WriteApproval>(file);
    if (existing) {
      return { approval: existing, file, relative, already: true };
    }
  }
  ensureDir(path.dirname(file));
  writeJsonFile(file, approval);
  return { approval, file, relative, already: false };
}

export function writeApprovalRecord(result: ApprovalWriteResult<WriteApproval>): ApprovalRecord {
  return {
    approval_type: 'write',
    approval_ref: result.relative,
    approved_by: result.approval.approved_by,
    approved_at: result.approval.approved_at,
    scope: 'write',
    artifact_hash: result.approval.write_policy_hash,
  };
}

export interface VerifyWriteApprovalParams {
  project: LoadedProject;
  projectDir: string;
  taskId: string;
  taskDir?: string;
  approvals: readonly ApprovalRecord[];
  /** 当前任务的 InputBundle；存在时按项目环境规则解析生效环境并校验 v2 审批。 */
  bundle?: InputBundle;
  /** 已解析的生效环境 id；优先于 bundle 解析结果。 */
  environmentId?: string;
}

export function verifyWriteApproval(
  params: VerifyWriteApprovalParams,
): VerifyApprovalResult<WriteApproval> {
  const records = params.approvals.filter((item) => item.approval_type === 'write');
  if (records.length === 0) {
    return { ok: false, reason: 'missing' };
  }
  const policy = params.project.data.write_policy;
  const policyHash = writePolicyHashOf(policy);
  const matching = [...records].reverse().find((item) => item.artifact_hash === policyHash);
  if (!matching) {
    throw hashMismatch('写策略变更后旧写审批失效', {
      task_id: params.taskId,
      expected_hash: policyHash,
      recorded_hashes: records.map((item) => item.artifact_hash),
    });
  }
  const projectDir = path.resolve(params.projectDir);
  const taskDir = params.taskDir ? path.resolve(params.taskDir) : defaultTaskDir(projectDir, params.taskId);
  const file = resolveTaskStoredPath(projectDir, taskDir, matching.approval_ref);
  const approval = readJsonFileOptional<WriteApproval>(file);
  if (!approval) {
    throw new V1Error('CONFIG', '写审批记录文件缺失', {
      reasonCode: 'schema_invalid',
      details: { approval_ref: matching.approval_ref, task_id: params.taskId },
    });
  }
  const schema = validateWithSchema('write-approval', approval);
  if (!schema.valid || approval.schema !== 'aitest/write-approval@1') {
    throw new V1Error('CONFIG', '写审批记录不符合 Schema', {
      reasonCode: 'schema_invalid',
      details: { errors: schema.errors },
    });
  }
  if (approval.task_id !== params.taskId || approval.write_policy_hash !== policyHash) {
    throw hashMismatch('写审批记录与当前任务或写策略不一致', {
      task_id: params.taskId,
      expected_hash: policyHash,
      recorded_hash: approval.write_policy_hash,
    });
  }
  if (approval.irreversible && policy.allow_irreversible !== true) {
    throw new V1Error('IRREVERSIBLE_DENIED', '不可逆写操作未在写策略中放行', {
      reasonCode: 'irreversible_not_allowed',
      hint: '不可逆操作需要 allow_irreversible=true 且任务级人工审批',
      details: { approval_ref: approval.approval_ref },
    });
  }
  // 旧审批（无 capability_hashes）按 legacy 兼容：跳过环境相等与能力哈希校验。
  if (approval.capability_hashes !== undefined) {
    const declared = normalizeCapabilityHashes(approval.capability_hashes, {
      taskId: params.taskId,
    });
    const expectedEnvironment =
      params.environmentId !== undefined
        ? params.environmentId
        : params.bundle !== undefined
          ? resolveProjectEnvironmentId(params.project, params.bundle)
          : (() => {
              const environments = params.project.data.environments ?? [];
              if (environments.some((env) => env.id === approval.environment)) {
                return approval.environment;
              }
              if (environments.length === 1) {
                return environments[0]!.id;
              }
              throw new V1Error('CONFIG', '项目存在多个环境且无法确定审批环境', {
                reasonCode: 'validation_failed',
                details: { environment_ids: environments.map((env) => env.id) },
              });
            })();
    if (approval.environment !== expectedEnvironment) {
      throw new V1Error('BLOCKED', '写审批环境与当前执行环境不一致', {
        reasonCode: 'write_scope',
        hint: '重新执行 aitest task confirm --scope write 生成与当前环境绑定的审批',
        details: {
          task_id: params.taskId,
          expected_environment: expectedEnvironment,
          recorded_environment: approval.environment,
        },
      });
    }
    const loaded = loadCapabilities(params.project);
    const declaredById = new Map(declared.map((item) => [item.capability_id, item.sha256]));
    const missingHashes = approval.capability_ids.filter((id) => !declaredById.has(id));
    if (missingHashes.length > 0) {
      throw hashMismatch('写审批缺少能力哈希记录', {
        task_id: params.taskId,
        missing_capabilities: missingHashes,
      });
    }
    for (const capabilityId of approval.capability_ids) {
      const capability = loaded.capabilities.get(capabilityId);
      if (!capability?.file) {
        throw hashMismatch('写审批引用的项目能力定义缺失，无法校验能力哈希', {
          task_id: params.taskId,
          capability_id: capabilityId,
        });
      }
      const actual = sha256File(capability.file);
      const recorded = declaredById.get(capabilityId);
      if (actual !== recorded) {
        throw hashMismatch('能力文件在写审批后发生变化', {
          task_id: params.taskId,
          capability_id: capabilityId,
          expected_sha256: recorded,
          actual_sha256: actual,
        });
      }
    }
  }
  return { ok: true, approval };
}
