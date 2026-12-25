import { validateWithSchema } from '../contracts/loader.js';
import type { QuestionV1, SystemModel } from '../contracts/types.js';

export type ModelErrorCode =
  | 'model_missing_required_section'
  | 'model_duplicate_id'
  | 'model_missing_source'
  | 'model_unknown_ref'
  | 'model_invalid';

export interface ModelValidationError {
  path: string;
  code: ModelErrorCode;
  message: string;
}

export interface SystemModelValidationOptions {
  recipeIds?: ReadonlySet<string>;
  knownMaterialIds?: ReadonlySet<string>;
}

export interface SystemModelValidationResult {
  valid: boolean;
  errors: ModelValidationError[];
}

export interface ModelGateOptions {
  recipeIds?: ReadonlySet<string>;
  knownMaterialIds?: ReadonlySet<string>;
  questions?: ReadonlyArray<Pick<QuestionV1, 'topic' | 'question' | 'blocking'>>;
}

export interface ModelGateResult {
  passed: boolean;
  errors: ModelValidationError[];
}

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((item): item is string => typeof item === 'string');
}

function pushError(
  errors: ModelValidationError[],
  path: string,
  code: ModelErrorCode,
  message: string,
): void {
  errors.push({ path, code, message });
}

function dedupeErrors(errors: ModelValidationError[]): ModelValidationError[] {
  const seen = new Set<string>();
  const result: ModelValidationError[] = [];
  for (const error of errors) {
    const key = `${error.path}|${error.code}|${error.message}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    result.push(error);
  }
  return result;
}

function schemaErrorsFor(model: unknown): ModelValidationError[] {
  const result = validateWithSchema('system-model', model);
  return result.errors.map((error) => ({
    path: error.path,
    code:
      error.code === 'required_missing'
        ? ('model_missing_required_section' as ModelErrorCode)
        : error.code === 'min_items' && /\.source_refs$/.test(error.path)
          ? ('model_missing_source' as ModelErrorCode)
          : ('model_invalid' as ModelErrorCode),
    message: error.message,
  }));
}

function uniqueRecords(
  raw: unknown,
  idKey: string,
  basePath: string,
  errors: ModelValidationError[],
): Map<string, JsonRecord> {
  const map = new Map<string, JsonRecord>();
  if (raw === undefined) {
    return map;
  }
  if (!Array.isArray(raw)) {
    pushError(errors, basePath, 'model_invalid', `${basePath} 应为数组`);
    return map;
  }
  raw.forEach((item, index) => {
    const path = `${basePath}[${index}]`;
    if (!isRecord(item)) {
      pushError(errors, path, 'model_invalid', '条目必须是对象');
      return;
    }
    const id = item[idKey];
    if (typeof id !== 'string' || id.length === 0) {
      pushError(errors, `${path}.${idKey}`, 'model_invalid', `缺少 ${idKey}`);
      return;
    }
    if (map.has(id)) {
      pushError(errors, `${path}.${idKey}`, 'model_duplicate_id', `ID 重复：${id}`);
      return;
    }
    map.set(id, item);
  });
  return map;
}

function checkRef(
  errors: ModelValidationError[],
  path: string,
  target: ReadonlyMap<string, JsonRecord>,
  value: unknown,
  label: string,
): void {
  if (typeof value !== 'string' || !target.has(value)) {
    pushError(errors, path, 'model_unknown_ref', `${label} 引用不存在：${String(value)}`);
  }
}

const SOURCE_ENTITY_SECTIONS = [
  ['roles', 'role_id'],
  ['entries', 'entry_id'],
  ['pages', 'page_id'],
  ['fields', 'field_id'],
  ['interfaces', 'interface_id'],
  ['permissions', 'permission_id'],
  ['states', 'state_id'],
  ['rules', 'rule_id'],
  ['risks', 'risk_id'],
] as const;

export function validateSystemModel(
  model: unknown,
  options: SystemModelValidationOptions = {},
): SystemModelValidationResult {
  const errors: ModelValidationError[] = [];
  if (!isRecord(model)) {
    return {
      valid: false,
      errors: [{ path: '$', code: 'model_invalid', message: 'SystemModel 必须是对象' }],
    };
  }
  errors.push(...schemaErrorsFor(model));

  const collections: Record<string, Map<string, JsonRecord>> = {};
  for (const [section, idKey] of SOURCE_ENTITY_SECTIONS) {
    collections[section] = uniqueRecords(model[section], idKey, `$.${section}`, errors);
  }
  const sources = uniqueRecords(model.sources, 'ref_id', '$.sources', errors);
  const conflicts = uniqueRecords(model.conflicts, 'conflict_id', '$.conflicts', errors);
  uniqueRecords(model.unknowns, 'unknown_id', '$.unknowns', errors);
  uniqueRecords(model.gaps, 'gap_id', '$.gaps', errors);
  const navGraph = isRecord(model.nav_graph) ? model.nav_graph : undefined;
  const navNodes = uniqueRecords(navGraph?.nodes, 'node_id', '$.nav_graph.nodes', errors);
  const navEdges = uniqueRecords(navGraph?.edges, 'edge_id', '$.nav_graph.edges', errors);

  const sourceIds = new Set(sources.keys());
  for (const [section, idKey] of SOURCE_ENTITY_SECTIONS) {
    for (const [id, item] of collections[section] ?? []) {
      const refs = item.source_refs;
      const basePath = `$.${section}[${idKey}=${id}].source_refs`;
      if (!Array.isArray(refs) || refs.length === 0) {
        pushError(errors, basePath, 'model_missing_source', `${section}.${id} 缺少来源`);
        continue;
      }
      for (const ref of refs) {
        if (typeof ref !== 'string' || !sourceIds.has(ref)) {
          pushError(errors, basePath, 'model_unknown_ref', `来源引用不存在：${String(ref)}`);
        }
      }
    }
  }

  const pages = collections.pages ?? new Map<string, JsonRecord>();
  const fields = collections.fields ?? new Map<string, JsonRecord>();
  const interfaces = collections.interfaces ?? new Map<string, JsonRecord>();
  const rules = collections.rules ?? new Map<string, JsonRecord>();
  const states = collections.states ?? new Map<string, JsonRecord>();
  const permissions = collections.permissions ?? new Map<string, JsonRecord>();
  const roles = collections.roles ?? new Map<string, JsonRecord>();
  const entries = collections.entries ?? new Map<string, JsonRecord>();

  const referencedByPage = new Map<string, Set<string>>();
  const markRef = (pageId: unknown, value: string): void => {
    if (typeof pageId !== 'string') {
      return;
    }
    const set = referencedByPage.get(pageId) ?? new Set<string>();
    set.add(value);
    referencedByPage.set(pageId, set);
  };

  for (const [id, page] of pages) {
    const base = `$.pages[${id}]`;
    for (const ref of asStringArray(page.field_ids)) {
      checkRef(errors, `${base}.field_ids`, fields, ref, '字段');
      const field = fields.get(ref);
      if (field !== undefined && field.page_id !== id) {
        pushError(errors, `${base}.field_ids`, 'model_invalid', `字段 ${ref} 归属页面不一致`);
      }
    }
    for (const ref of asStringArray(page.interface_ids)) {
      checkRef(errors, `${base}.interface_ids`, interfaces, ref, '接口');
      markRef(id, `if:${ref}`);
    }
    for (const ref of asStringArray(page.rule_ids)) {
      checkRef(errors, `${base}.rule_ids`, rules, ref, '规则');
      markRef(id, `rule:${ref}`);
    }
    for (const ref of asStringArray(page.nav_node_ids)) {
      checkRef(errors, `${base}.nav_node_ids`, navNodes, ref, '导航节点');
      const node = navNodes.get(ref);
      if (node !== undefined && node.page_id !== id) {
        pushError(errors, `${base}.nav_node_ids`, 'model_invalid', `导航节点 ${ref} 归属页面不一致`);
      }
    }
    if (page.state_id !== undefined) {
      checkRef(errors, `${base}.state_id`, states, page.state_id, '状态');
    }
    const card = page.identity_card;
    if (!isRecord(card)) {
      pushError(errors, `${base}.identity_card`, 'model_missing_required_section', '缺少页面身份证');
    } else if (card.page_id !== id) {
      pushError(errors, `${base}.identity_card.page_id`, 'model_unknown_ref', `页面身份证 page_id 不一致：${String(card.page_id)}`);
    }
  }

  for (const [id, field] of fields) {
    checkRef(errors, `$.fields[${id}].page_id`, pages, field.page_id, '页面');
    if (typeof field.page_id === 'string') {
      const page = pages.get(field.page_id);
      if (page !== undefined && !asStringArray(page.field_ids).includes(id)) {
        pushError(errors, `$.fields[${id}]`, 'model_invalid', `字段 ${id} 未登记到页面 ${field.page_id}.field_ids`);
      }
    }
  }
  for (const [id, iface] of interfaces) {
    const calledFrom = asStringArray(iface.called_from_page_ids);
    for (const ref of calledFrom) {
      checkRef(errors, `$.interfaces[${id}].called_from_page_ids`, pages, ref, '页面');
      const page = pages.get(ref);
      if (page !== undefined && !asStringArray(page.interface_ids).includes(id)) {
        pushError(errors, `$.interfaces[${id}]`, 'model_invalid', `接口 ${id} 未登记到页面 ${ref}.interface_ids`);
      }
    }
    for (const pageId of referencedByPage.keys()) {
      if (asStringArray(pages.get(pageId)?.interface_ids).includes(id) && !calledFrom.includes(pageId)) {
        pushError(errors, `$.interfaces[${id}].called_from_page_ids`, 'model_invalid', `页面 ${pageId} 引用了接口 ${id} 但未登记调用页`);
      }
    }
  }
  for (const [id, rule] of rules) {
    const scope = isRecord(rule.scope) ? rule.scope : {};
    if (scope.page_id !== undefined) {
      checkRef(errors, `$.rules[${id}].scope.page_id`, pages, scope.page_id, '页面');
      const page = pages.get(String(scope.page_id));
      if (page !== undefined && !asStringArray(page.rule_ids).includes(id)) {
        pushError(errors, `$.rules[${id}]`, 'model_invalid', `规则 ${id} 未登记到页面 ${String(scope.page_id)}.rule_ids`);
      }
    }
    if (scope.field_id !== undefined) {
      checkRef(errors, `$.rules[${id}].scope.field_id`, fields, scope.field_id, '字段');
    }
    if (scope.interface_id !== undefined) {
      checkRef(errors, `$.rules[${id}].scope.interface_id`, interfaces, scope.interface_id, '接口');
    }
  }
  for (const [id, permission] of permissions) {
    if (permission.role_id !== undefined) {
      checkRef(errors, `$.permissions[${id}].role_id`, roles, permission.role_id, '角色');
    }
  }
  for (const [id, state] of states) {
    for (const ref of asStringArray(state.page_ids)) {
      checkRef(errors, `$.states[${id}].page_ids`, pages, ref, '页面');
    }
    if (Array.isArray(state.transitions)) {
      state.transitions.forEach((transition, index) => {
        if (isRecord(transition) && transition.permission_id !== undefined) {
          checkRef(
            errors,
            `$.states[${id}].transitions[${index}].permission_id`,
            permissions,
            transition.permission_id,
            '权限',
          );
        }
      });
    }
  }
  for (const [id, role] of roles) {
    for (const ref of asStringArray(role.permission_ids)) {
      checkRef(errors, `$.roles[${id}].permission_ids`, permissions, ref, '权限');
    }
    for (const ref of asStringArray(role.entry_ids)) {
      checkRef(errors, `$.roles[${id}].entry_ids`, entries, ref, '入口');
    }
  }
  for (const [id, entry] of entries) {
    if (entry.role_id !== undefined) {
      checkRef(errors, `$.entries[${id}].role_id`, roles, entry.role_id, '角色');
    }
  }
  for (const [id, node] of navNodes) {
    checkRef(errors, `$.nav_graph.nodes[${id}].page_id`, pages, node.page_id, '页面');
    if (typeof node.page_id === 'string') {
      const page = pages.get(node.page_id);
      if (page !== undefined && !asStringArray(page.nav_node_ids).includes(id)) {
        pushError(errors, `$.nav_graph.nodes[${id}]`, 'model_invalid', `导航节点 ${id} 未登记到页面 ${node.page_id}.nav_node_ids`);
      }
    }
    if (node.parent_node_id !== undefined) {
      checkRef(errors, `$.nav_graph.nodes[${id}].parent_node_id`, navNodes, node.parent_node_id, '导航节点');
    }
    const reachable = isRecord(node.reachable_by) ? node.reachable_by : {};
    if (
      reachable.kind === 'recipe' &&
      typeof reachable.recipe_id === 'string' &&
      options.recipeIds !== undefined &&
      !options.recipeIds.has(reachable.recipe_id)
    ) {
      pushError(errors, `$.nav_graph.nodes[${id}].reachable_by.recipe_id`, 'model_unknown_ref', `配方不存在：${reachable.recipe_id}`);
    }
  }
  const recipeIds = options.recipeIds;
  for (const [id, edge] of navEdges) {
    checkRef(errors, `$.nav_graph.edges[${id}].from_node_id`, navNodes, edge.from_node_id, '导航节点');
    checkRef(errors, `$.nav_graph.edges[${id}].to_node_id`, navNodes, edge.to_node_id, '导航节点');
    if (
      typeof edge.recipe_id === 'string' &&
      recipeIds !== undefined &&
      !recipeIds.has(edge.recipe_id)
    ) {
      pushError(errors, `$.nav_graph.edges[${id}].recipe_id`, 'model_unknown_ref', `配方不存在：${edge.recipe_id}`);
    }
  }
  if (navGraph !== undefined && Array.isArray(navGraph.recipe_ids) && recipeIds !== undefined) {
    navGraph.recipe_ids.forEach((recipeId, index) => {
      if (typeof recipeId !== 'string' || !recipeIds.has(recipeId)) {
        pushError(errors, `$.nav_graph.recipe_ids[${index}]`, 'model_unknown_ref', `配方不存在：${String(recipeId)}`);
      }
    });
  }

  for (const [id, conflict] of conflicts) {
    const base = `$.conflicts[${id}]`;
    const claims = Array.isArray(conflict.claims) ? conflict.claims : [];
    const distinct = new Set<string>();
    if (claims.length < 2) {
      pushError(errors, `${base}.claims`, 'model_missing_source', '冲突需不少于两条独立来源');
    }
    claims.forEach((claim, index) => {
      if (!isRecord(claim) || typeof claim.source_ref !== 'string') {
        pushError(errors, `${base}.claims[${index}].source_ref`, 'model_missing_source', '冲突声明缺少来源');
        return;
      }
      distinct.add(claim.source_ref);
      if (!sourceIds.has(claim.source_ref)) {
        pushError(errors, `${base}.claims[${index}].source_ref`, 'model_unknown_ref', `来源引用不存在：${claim.source_ref}`);
      }
    });
    if (claims.length >= 2 && distinct.size < 2) {
      pushError(errors, `${base}.claims`, 'model_missing_source', '冲突需不少于两条不同来源');
    }
  }

  for (const [id, risk] of collections.risks ?? new Map<string, JsonRecord>()) {
    const likelihood = risk.likelihood;
    const impact = risk.impact;
    const score = risk.score;
    if (
      typeof likelihood === 'number' &&
      typeof impact === 'number' &&
      typeof score === 'number' &&
      score !== likelihood * impact
    ) {
      pushError(errors, `$.risks[${id}].score`, 'model_invalid', '风险分应等于 likelihood × impact');
    }
  }

  const coverage = isRecord(model.coverage) ? model.coverage : undefined;
  if (coverage !== undefined && options.knownMaterialIds !== undefined) {
    const used = asStringArray(coverage.material_ids_used);
    const unmodeled = asStringArray(coverage.material_ids_unmodeled);
    const all = [...used, ...unmodeled];
    const seen = new Set<string>();
    for (const materialId of all) {
      if (!options.knownMaterialIds.has(materialId)) {
        pushError(errors, '$.coverage', 'model_unknown_ref', `覆盖记录引用了不存在的材料：${materialId}`);
      }
      if (seen.has(materialId)) {
        pushError(errors, '$.coverage', 'model_duplicate_id', `材料 ${materialId} 在覆盖记录中重复`);
      }
      seen.add(materialId);
    }
    for (const materialId of options.knownMaterialIds) {
      if (!seen.has(materialId)) {
        pushError(errors, '$.coverage', 'model_invalid', `材料 ${materialId} 未记录在覆盖情况中`);
      }
    }
  }

  const unique = dedupeErrors(errors);
  return { valid: unique.length === 0, errors: unique };
}

export function validateModelGate(
  model: unknown,
  options: ModelGateOptions = {},
): ModelGateResult {
  const validation = validateSystemModel(model, options);
  const errors: ModelValidationError[] = [...validation.errors];
  if (!isRecord(model)) {
    return { passed: false, errors };
  }
  const requiredSections: Array<[string, unknown]> = [
    ['roles', model.roles],
    ['entries', model.entries],
    ['pages', model.pages],
    ['fields', model.fields],
    ['rules', model.rules],
  ];
  for (const [section, value] of requiredSections) {
    if (!Array.isArray(value) || value.length === 0) {
      pushError(errors, `$.${section}`, 'model_missing_required_section', `G2 门禁：必需段 ${section} 为空`);
    }
  }
  const navGraph = isRecord(model.nav_graph) ? model.nav_graph : undefined;
  const navNodes = Array.isArray(navGraph?.nodes) ? navGraph.nodes : [];
  if (navNodes.length === 0) {
    pushError(errors, '$.nav_graph.nodes', 'model_missing_required_section', 'G2 门禁：导航图为空');
  }
  const coverage = isRecord(model.coverage) ? model.coverage : undefined;
  if (
    coverage === undefined ||
    !Array.isArray(coverage.material_ids_used) ||
    !Array.isArray(coverage.material_ids_unmodeled)
  ) {
    pushError(errors, '$.coverage', 'model_missing_required_section', 'G2 门禁：缺少材料使用情况');
  }
  const unknowns = Array.isArray(model.unknowns) ? model.unknowns : [];
  const questions = options.questions ?? [];
  for (const item of unknowns) {
    if (!isRecord(item) || item.blocking !== true) {
      continue;
    }
    const topic = typeof item.topic === 'string' ? item.topic.trim() : '';
    const question = typeof item.question === 'string' ? item.question.trim() : '';
    const covered =
      topic.length > 0 &&
      question.length > 0 &&
      questions.some((candidate) => {
        if (candidate.blocking !== true) {
          return false;
        }
        const candidateTopic = typeof candidate.topic === 'string' ? candidate.topic.trim() : '';
        const candidateQuestion = typeof candidate.question === 'string' ? candidate.question.trim() : '';
        return (
          (candidateTopic.length > 0 && candidateTopic === topic) ||
          (candidateQuestion.length > 0 &&
            (candidateQuestion.includes(topic) || candidateQuestion === question))
        );
      });
    if (!covered) {
      pushError(
        errors,
        `$.unknowns[${String(item.unknown_id ?? '')}]`,
        'model_invalid',
        `G2 门禁：阻塞未知项未提出待确认问题：${topic || String(item.unknown_id ?? '')}`,
      );
    }
  }
  const unique = dedupeErrors(errors);
  return { passed: unique.length === 0, errors: unique };
}

export function semanticReasonCodeOf(errors: readonly ModelValidationError[]): string {
  const priority: ModelErrorCode[] = [
    'model_missing_required_section',
    'model_duplicate_id',
    'model_missing_source',
    'model_unknown_ref',
    'model_invalid',
  ];
  for (const code of priority) {
    if (errors.some((error) => error.code === code)) {
      return code;
    }
  }
  return 'model_invalid';
}

export function assertSystemModelValid(
  model: unknown,
  options: SystemModelValidationOptions = {},
): SystemModel {
  const result = validateSystemModel(model, options);
  if (!result.valid) {
    throw new Error(`SystemModel 校验失败：${result.errors[0]?.message ?? '未知错误'}`);
  }
  return model as SystemModel;
}
