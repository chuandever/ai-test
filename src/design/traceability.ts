import fs from 'node:fs';
import path from 'node:path';

import YAML from 'yaml';

import { loadProject } from '../core/project.js';
import type { InputBundle, SystemModel, TestCaseV1, TestPlan } from '../contracts/types.js';
import { KnowledgeStore } from '../knowledge/store.js';

type JsonRecord = Record<string, unknown>;

export interface TraceabilityIndex {
  acceptanceCriteria: Set<string>;
  requirementRefs: Set<string>;
  ruleRefs: Set<string>;
  permissionRefs: Set<string>;
  stateRefs: Set<string>;
  interfaceRefs: Set<string>;
  pageRefs: Set<string>;
  sourceRefs: Set<string>;
  legacyCaseRefs: Set<string>;
  knowledgeStore: KnowledgeStore | null;
  now: Date;
  currentVersionRef?: string;
}

export interface BuildTraceabilityOptions {
  bundle?: InputBundle;
  model?: SystemModel;
  plan?: TestPlan;
  knowledgeStore?: KnowledgeStore | null;
  now?: Date;
  currentVersionRef?: string;
}

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function addStrings(target: Set<string>, value: unknown): void {
  if (typeof value === 'string' && value.trim().length > 0) {
    target.add(value.trim());
    const base = value.split('#')[0]?.split('?')[0];
    if (base && base.length > 0) {
      target.add(base);
    }
  }
}

function collectIdSet(source: unknown, key: string): Set<string> {
  const result = new Set<string>();
  if (!Array.isArray(source)) {
    return result;
  }
  for (const item of source) {
    if (isRecord(item) && typeof item[key] === 'string') {
      result.add(item[key] as string);
    }
  }
  return result;
}

function addSourceRefs(
  target: Set<string>,
  sources: unknown,
  kindFilter?: string,
): void {
  if (!Array.isArray(sources)) {
    return;
  }
  for (const item of sources) {
    if (!isRecord(item)) {
      continue;
    }
    if (kindFilter !== undefined && item.kind !== kindFilter) {
      continue;
    }
    addStrings(target, item.ref_id);
    addStrings(target, item.locator);
  }
}

/**
 * 建立五级可追溯链的解析索引：验收标准/需求、模型实体、模型与计划来源、
 * 以及可选的已验证知识库。引用是否闭合由静态校验与计划校验分别判断。
 */
export function buildTraceabilityIndex(options: BuildTraceabilityOptions = {}): TraceabilityIndex {
  const { bundle, model, plan } = options;
  const sourceRefs = new Set<string>();
  addSourceRefs(sourceRefs, model?.sources);
  addSourceRefs(sourceRefs, plan?.sources);

  const requirementRefs = new Set<string>();
  const acceptanceCriteria = new Set<string>();
  const legacyCaseRefs = new Set<string>();
  if (bundle) {
    for (const criterion of bundle.task?.acceptance_criteria ?? []) {
      if (typeof criterion.id === 'string' && criterion.id.length > 0) {
        acceptanceCriteria.add(criterion.id);
        requirementRefs.add(criterion.id);
      }
      addStrings(requirementRefs, criterion.source_ref);
    }
    for (const material of bundle.materials ?? []) {
      if (material.kind === 'legacy_case') {
        addStrings(legacyCaseRefs, material.material_id);
        addStrings(legacyCaseRefs, material.extracted?.structured_ref);
        const text = material.extracted?.text;
        if (typeof text === 'string' && text.trim().length > 0) {
          try {
            const parsed = YAML.parse(text) as unknown;
            if (isRecord(parsed) && typeof parsed.id === 'string' && parsed.id.length > 0) {
              legacyCaseRefs.add(parsed.id);
              legacyCaseRefs.add(`legacy_case:${parsed.id}`);
            }
          } catch {
            // 旧用例材料无法解析时仅保留 material_id，由设计阶段记录缺口。
          }
        }
        continue;
      }
      if (material.kind !== 'requirement') {
        continue;
      }
      addStrings(requirementRefs, material.material_id);
      addStrings(requirementRefs, `req:${material.material_id}`);
      addStrings(requirementRefs, material.source?.locator);
      addStrings(requirementRefs, material.extracted?.structured_ref);
    }
  } else if (plan) {
    for (const point of plan.test_points ?? []) {
      for (const id of point.acceptance_criterion_ids ?? []) {
        acceptanceCriteria.add(id);
        requirementRefs.add(id);
      }
    }
    for (const target of plan.coverage_targets ?? []) {
      if (target.dimension === 'acceptance_criterion' && typeof target.target_ref === 'string') {
        acceptanceCriteria.add(target.target_ref);
        requirementRefs.add(target.target_ref);
      }
    }
  }
  addSourceRefs(requirementRefs, model?.sources, 'requirement');
  addSourceRefs(requirementRefs, plan?.sources, 'requirement');
  for (const ref of sourceRefs) {
    requirementRefs.add(ref);
  }

  const ruleRefs = new Set(collectIdSet(model?.rules, 'rule_id'));
  const permissionRefs = new Set(collectIdSet(model?.permissions, 'permission_id'));
  const stateRefs = new Set(collectIdSet(model?.states, 'state_id'));
  const interfaceRefs = new Set(collectIdSet(model?.interfaces, 'interface_id'));
  const pageRefs = new Set(collectIdSet(model?.pages, 'page_id'));
  for (const ref of sourceRefs) {
    ruleRefs.add(ref);
    permissionRefs.add(ref);
    stateRefs.add(ref);
    interfaceRefs.add(ref);
    pageRefs.add(ref);
  }
  addSourceRefs(pageRefs, model?.sources, 'ui_design');

  return {
    acceptanceCriteria,
    requirementRefs,
    ruleRefs,
    permissionRefs,
    stateRefs,
    interfaceRefs,
    pageRefs,
    sourceRefs,
    legacyCaseRefs,
    knowledgeStore: options.knowledgeStore ?? null,
    now: options.now ?? new Date(),
    currentVersionRef: options.currentVersionRef,
  };
}

export interface CaseStaticGateOptions {
  capabilityTable?: readonly string[];
  traceability?: TraceabilityIndex;
  knowledgeStore?: KnowledgeStore | null;
  now?: Date;
  currentVersionRef?: string;
  requiredTestPointIds?: readonly string[];
  /** 仅校验指定测试点覆盖（设计批次）；缺省校验全部计划测试点是否覆盖。 */
  enforceSelectedCoverage?: boolean;
  /** 项目档案 `network.capture.response`（用例未显式声明 capture 时的默认捕获范围；未配置按 declared）。 */
  projectCaptureResponse?: 'declared' | 'all' | 'none';
}

export interface StaticGateContextInput {
  plan: TestPlan;
  bundle?: InputBundle;
  model?: SystemModel;
  projectDir?: string;
  knowledgeStore?: KnowledgeStore | null;
  capabilityTable?: readonly string[];
  now?: Date;
  currentVersionRef?: string;
  requiredTestPointIds?: readonly string[];
  projectCaptureResponse?: 'declared' | 'all' | 'none';
}

function readProjectCaptureResponse(projectDir: string | undefined): 'declared' | 'all' | 'none' | undefined {
  if (!projectDir) {
    return undefined;
  }
  const root = path.resolve(projectDir);
  if (!fs.existsSync(path.join(root, 'project.yaml'))) {
    return undefined;
  }
  try {
    const loaded = loadProject(root);
    const response = loaded.data.network?.capture?.response;
    return response === 'all' || response === 'none' || response === 'declared' ? response : undefined;
  } catch {
    return undefined;
  }
}

/** 组装 G4 静态校验上下文：按需读取项目知识库并建立追溯索引。 */
export function buildCaseStaticGateOptions(
  input: StaticGateContextInput,
): CaseStaticGateOptions {
  const now = input.now ?? new Date();
  const store =
    input.knowledgeStore ??
    (input.projectDir ? new KnowledgeStore(input.projectDir, { now: () => now }) : null);
  const traceability = buildTraceabilityIndex({
    bundle: input.bundle,
    model: input.model,
    plan: input.plan,
    knowledgeStore: store,
    now,
    currentVersionRef: input.currentVersionRef,
  });
  return {
    capabilityTable: input.capabilityTable,
    traceability,
    knowledgeStore: store,
    now,
    currentVersionRef: input.currentVersionRef,
    requiredTestPointIds: input.requiredTestPointIds,
    projectCaptureResponse:
      input.projectCaptureResponse ?? readProjectCaptureResponse(input.projectDir) ?? 'declared',
  };
}

export type TraceableCase = Pick<
  TestCaseV1,
  'id' | 'source' | 'expected_items' | 'steps' | 'test_point_ids'
>;
