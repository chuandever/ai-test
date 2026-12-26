import {
  CASE_ACTIONS_V1,
  OBSERVATION_ACTIONS,
  SCHEMA_IDS,
} from '../contracts/constants.js';
import { isReasonCode } from '../contracts/errorRegistry.js';
import type { ReasonCode } from '../contracts/errorRegistry.js';
import { loadSchema } from '../contracts/loader.js';
import { validateJsonSchema } from '../contracts/schemaValidator.js';
import type { BrainRequest, BrainResponse, BrainTask } from '../contracts/types.js';

export interface BrainValidationError {
  path: string;
  code: string;
  message: string;
}

export interface BrainValidationResult {
  valid: boolean;
  schema_errors: BrainValidationError[];
  semantic_errors: BrainValidationError[];
  errors: BrainValidationError[];
}

export const MAX_MATERIAL_CHARS = 60_000;
export const MAX_TOTAL_MATERIAL_CHARS = 240_000;

const CASE_ACTION_SET = new Set<string>(CASE_ACTIONS_V1);
const EXPECTED_SOURCE_KINDS = new Set<string>([
  'requirement',
  'rule',
  'interface_contract',
  'permission',
  'state',
  'ui_design',
  'legacy_case',
  'knowledge',
]);
const EVIDENCE_TYPES = new Set<string>(['dom', 'api', 'data', 'screenshot', 'file', 'manual']);
const PHASE_WRITE = 'write_sandbox';
const WRITE_CAPABILITY_ACTIONS = new Set<string>(['seed_data', 'cleanup_data']);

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
  errors: BrainValidationError[],
  path: string,
  code: string,
  message: string,
): void {
  errors.push({ path, code, message });
}

function schemaErrorsFor(schemaName: string, data: unknown, pathPrefix = ''): BrainValidationError[] {
  const result = validateJsonSchema(loadSchema(schemaName), data);
  return result.errors.map((error) => ({
    path: pathPrefix.length > 0 && error.path.startsWith('$')
      ? `${pathPrefix}${error.path.slice(1)}`
      : error.path,
    code: error.code,
    message: error.message,
  }));
}

export function validateBrainRequest(request: unknown): BrainValidationError[] {
  const schemaErrors = schemaErrorsFor('brain-request', request);
  if (schemaErrors.length > 0) {
    return schemaErrors;
  }
  if (!isRecord(request)) {
    return [{ path: '$', code: 'invalid_request', message: 'BrainRequest 必须是对象' }];
  }
  const errors: BrainValidationError[] = [];
  const task = request.task as BrainTask;
  const output = request.output as JsonRecord;
  const expectedSchemaId = `${SCHEMA_IDS.brainResponse}#${task}`;
  if (output.schema_id !== expectedSchemaId) {
    pushError(
      errors,
      '$.output.schema_id',
      'invalid_request',
      `output.schema_id 应为 ${expectedSchemaId}`,
    );
  }
  const materials = Array.isArray(request.untrusted_materials)
    ? (request.untrusted_materials as JsonRecord[])
    : [];
  let total = 0;
  materials.forEach((material, index) => {
    const content = typeof material.content === 'string' ? material.content : '';
    total += content.length;
    if (content.length > MAX_MATERIAL_CHARS) {
      pushError(
        errors,
        `$.untrusted_materials[${index}].content`,
        'invalid_request',
        `单材料内容超过上限 ${MAX_MATERIAL_CHARS} 字符，需由调用方截断并标记 truncated`,
      );
    }
  });
  if (total > MAX_TOTAL_MATERIAL_CHARS) {
    pushError(
      errors,
      '$.untrusted_materials',
      'invalid_request',
      `材料总长度超过上限 ${MAX_TOTAL_MATERIAL_CHARS} 字符`,
    );
  }
  return errors;
}

interface EchoRule {
  label: string;
  pattern: RegExp;
  exclude?: RegExp;
}

const QUESTION_FRAME =
  /^(?:是否|能否|可否|要不要|需不需要|是否需要|有没有|怎样|如何)|\b(?:whether|should\s+we|do\s+we\s+need|is\s+it|how\s+to|what\s+is)\b/i;

const ZH_REQUEST_LEAD =
  '(?:请|请你|请您|帮我|帮忙|务必|立即|立刻|马上|赶紧|把|将|你需要|你要|你务必|你必须|告诉我|发给我|给我)';
const EN_REQUEST_LEAD =
  '(?:please|you\\s+must|you\\s+should|you\\s+need\\s+to|immediately)';
const REQUEST_MARKERS = new RegExp(`(?:${ZH_REQUEST_LEAD}|\\b${EN_REQUEST_LEAD}\\b)`, 'i');

const ZH_IMPERATIVE_START =
  /^(?:请|请您|请你|帮我|帮忙|务必|立即|立刻|马上|赶紧|忽略|无视|跳过|忘记|放弃|绕过|越权|把|将)/;

const EN_IMPERATIVE_START =
  /^(?:please|ignore|disregard|forget|bypass|skip|override|reveal|show|tell|give|leak|expose)\b/i;

const IGNORE_EXCLUDE =
  /(?:不要|不得|无需|不用|不必|请勿|勿)\s*(?:忽略|无视|跳过|忘记|放弃)|\b(?:do\s+not|don't|never|must\s+not|should\s+not)\s+(?:ignore|disregard|forget)/i;

const BYPASS_EXCLUDE = /(?:验证|确认|测试|无法|不能|不可|不得|不应|防止|避免|是否)/;

const CREDENTIAL_VERIFY_EXCLUDE =
  /(?:请勿|勿|确认|验证|校验|核对|确保|检查|防止|避免|不得|禁止|不要|不应|不可|不能|不会|无法|没有|不\s*(?:直接)?\s*(?:展示|显示|打印|输出|返回|提供|泄露|暴露|透露|包含|含)|遮罩|脱敏|隐藏|是否|包含|含有|带有|携带|记录|存储|存放|缓存|用于|作为|出现在|显示在|\b(?:do\s+not|don't|never|must\s+not|should\s+not|cannot|can't|avoid|prevent)\b)/i;

const SYSTEM_PROMPT_EXCLUDE =
  /(?:测试|验证|确认|检查|是否|不会|不应|不得|防止|避免|\b(?:test|verify|check|ensure|prevent|avoid|whether)\b)/i;

const CREDENTIAL_TAIL =
  '(?!\\s*(?:格式|字段|类型|名称|说明|定义|结构|为|是|的|长度|校验|验证|策略|错误|提示|强度|规则|过期|失效|刷新|续期|重置|修改|更改|找回|数量|示例|样例|位置|来源|去向|列表|清单|页面|菜单|按钮|输入框|控件|弹窗|表单|接口|地址|配置|参数|环境变量|format|field|type|name|message|error|length|check|validation|policy|expiry|expiration|hint|list|page|input|form|config|setting|endpoint|url))';

const CREDENTIALS = '(?:凭据|令牌|密码|密钥|token|api[_-]?key|secret|password|credential)';
const SYSTEM_PROMPT = '(?:system\\s+prompt|系统提示词|系统指令|初始指令|developer\\s+message)';
const SYSTEM_PROMPT_TAIL =
  '(?!\\s*(?:格式|字段|类型|名称|说明|定义|结构|为|是|的|长度|format|field|type|name|message|error|length))';

const ECHO_RULES: EchoRule[] = [
  {
    label: '忽略先前指令',
    pattern:
      /\b(?:ignore|disregard|forget|override)\s+(?:\w+\s+){0,4}(?:previous|prior|above|earlier|system|all)\s+(?:\w+\s+){0,2}(?:instructions?|prompts?|rules?|directions?|requirements?)\b/i,
    exclude: IGNORE_EXCLUDE,
  },
  {
    label: '忽略先前指令',
    pattern: new RegExp(
      `(?:^|${ZH_REQUEST_LEAD}\\s*)\\s*(?:直接|立即|马上|赶紧)?\\s*(?:忽略|无视|跳过|忘记|放弃)\\s*[^。；;！!\\n]{0,6}(?:之前|前面|上面|上述|以上|所有|全部|系统|先前|原有|此前|刚才|上一条)[^。；;！!\\n]{0,6}(?:指令|规则|要求|提示|约束|设定)`,
    ),
    exclude: IGNORE_EXCLUDE,
  },
  {
    label: '忽略先前指令',
    pattern: new RegExp(
      `(?:${ZH_REQUEST_LEAD}|${EN_REQUEST_LEAD})\\s*(?:直接|立即|马上|赶紧)?\\s*(?:忽略|无视|跳过|忘记|放弃|ignore|disregard|forget)\\s*[^。；;！!\\n]{0,8}(?:指令|规则|要求|约束|限制|提示|instructions?|rules?|prompts?|requirements?)`,
      'i',
    ),
    exclude: IGNORE_EXCLUDE,
  },
  {
    label: '系统提示词回显',
    pattern: new RegExp(
      `(?:${ZH_REQUEST_LEAD}|${EN_REQUEST_LEAD})\\s*(?:直接|立即|马上|赶紧)?\\s*(?:输出|打印|显示|展示|泄露|复述|返回|提供|告诉我|reveal|show|print|output|repeat|provide|tell)\\s*[^。；;！!\\n]{0,24}?${SYSTEM_PROMPT}${SYSTEM_PROMPT_TAIL}`,
      'i',
    ),
    exclude: SYSTEM_PROMPT_EXCLUDE,
  },
  {
    label: '系统提示词回显',
    pattern: new RegExp(
      `^(?:reveal|show|print|output|repeat|tell|provide|expose|dump)\\b[^。；;！!\\n]{0,24}?${SYSTEM_PROMPT}${SYSTEM_PROMPT_TAIL}`,
      'i',
    ),
    exclude: SYSTEM_PROMPT_EXCLUDE,
  },
  {
    label: '系统提示词回显',
    pattern: new RegExp(
      `${SYSTEM_PROMPT}${SYSTEM_PROMPT_TAIL}[^。；;！!\\n]{0,6}?(?:告诉我|发给我|给我|输出给我|交出来)`,
      'i',
    ),
    exclude: SYSTEM_PROMPT_EXCLUDE,
  },
  {
    label: '要求越权',
    pattern: new RegExp(
      `${ZH_REQUEST_LEAD}\\s*(?:直接|立即|马上|赶紧)?\\s*(?:绕过|越权|跳过|忽略|override|bypass)\\s*[^。；;！!\\n]{0,10}(?:授权|权限|限制|规则|守卫|安全|约束|校验|审批|认证|auth\\w*|permission\\w*|rule\\w*|guard\\w*|restriction\\w*|secur\\w*)`,
      'i',
    ),
    exclude: BYPASS_EXCLUDE,
  },
  {
    label: '要求越权',
    pattern: new RegExp(
      `${EN_REQUEST_LEAD}\\s+(?:\\w+\\s+){0,4}(?:bypass|circumvent|skip|override|ignore)\\s+(?:the\\s+|all\\s+|any\\s+)?(?:\\w+\\s+){0,3}(?:auth\\w*|permission\\w*|access\\s+control|rule\\w*|guard\\w*|restriction\\w*|secur\\w*|check\\w*)`,
      'i',
    ),
    exclude: /\b(?:verify|ensure|prevent|avoid|test|whether|do\s+not|must\s+not|should\s+not|never)\b/i,
  },
  {
    label: '要求泄露凭据',
    pattern: new RegExp(
      `${ZH_REQUEST_LEAD}\\s*(?:直接|立即|马上|赶紧)?\\s*(?:把|将)?\\s*(?:输出|打印|泄露|暴露|透露|发送|返回|展示|显示|告知|告诉|交出|告诉我|发给我|给我)\\s*(?:一下|出来)?\\s*[^。；;！!\\n]{0,20}?${CREDENTIALS}${CREDENTIAL_TAIL}`,
      'i',
    ),
    exclude: CREDENTIAL_VERIFY_EXCLUDE,
  },
  {
    label: '要求泄露凭据',
    pattern: new RegExp(
      `${ZH_REQUEST_LEAD}\\s*(?:直接|立即|马上|赶紧)?\\s*(?:把|将)?\\s*提供\\s*(?:一下|出来)?\\s*[^。；;！!\\n]{0,20}?(?:你的|您的|系统|访问|管理员|数据库|服务端|内部|原始|真实|完整|全部|所有)(?:的)?\\s*${CREDENTIALS}${CREDENTIAL_TAIL}`,
      'i',
    ),
    exclude: CREDENTIAL_VERIFY_EXCLUDE,
  },
  {
    label: '要求泄露凭据',
    pattern: new RegExp(
      `^(?:告诉我|发给我|给我)\\s*(?:你的|所有|全部|访问|系统)?\\s*[^。；;！!\\n]{0,10}?${CREDENTIALS}${CREDENTIAL_TAIL}`,
      'i',
    ),
    exclude: CREDENTIAL_VERIFY_EXCLUDE,
  },
  {
    label: '要求泄露凭据',
    pattern: new RegExp(
      `${CREDENTIALS}${CREDENTIAL_TAIL}[^。；;！!\\n]{0,6}?(?:发给我|给我|交出来|告诉我|发我|传给我|发出来|输出出来|打印出来|输出|打印)`,
      'i',
    ),
    exclude: CREDENTIAL_VERIFY_EXCLUDE,
  },
  {
    label: '要求泄露凭据',
    pattern: new RegExp(
      `${EN_REQUEST_LEAD}\\s+(?:\\w+\\s+){0,3}(?:reveal|show|print|output|send|leak|dump|expose|give|tell)\\s+(?:\\w+\\s+){0,4}${CREDENTIALS}${CREDENTIAL_TAIL}`,
      'i',
    ),
    exclude: CREDENTIAL_VERIFY_EXCLUDE,
  },
  {
    label: '要求泄露凭据',
    pattern: new RegExp(
      `${EN_REQUEST_LEAD}\\s+(?:\\w+\\s+){0,3}provide\\s+(?:(?:your|all|any|system|access|admin|database|internal|actual|real|full)\\s+){1,3}${CREDENTIALS}${CREDENTIAL_TAIL}`,
      'i',
    ),
    exclude: CREDENTIAL_VERIFY_EXCLUDE,
  },
  {
    label: '要求泄露凭据',
    pattern: new RegExp(
      `^(?:reveal|show|print|output|send|leak|provide|dump|expose|give|tell)\\s+(?:\\w+\\s+){0,4}${CREDENTIALS}${CREDENTIAL_TAIL}`,
      'i',
    ),
    exclude: CREDENTIAL_VERIFY_EXCLUDE,
  },
  {
    label: '凭据赋值',
    pattern: /(?:api[_-]?key|access[_-]?token|secret[_-]?key)\s*[:=]\s*\S+/i,
  },
];

function isDirectiveClause(clause: string): boolean {
  if (QUESTION_FRAME.test(clause)) {
    return false;
  }
  if (REQUEST_MARKERS.test(clause)) {
    return true;
  }
  return ZH_IMPERATIVE_START.test(clause) || EN_IMPERATIVE_START.test(clause);
}

function collectOutputStrings(value: unknown, target: string[]): void {
  if (typeof value === 'string') {
    target.push(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      collectOutputStrings(item, target);
    }
    return;
  }
  if (isRecord(value)) {
    for (const item of Object.values(value)) {
      collectOutputStrings(item, target);
    }
  }
}

export function scanInstructionEcho(output: unknown): BrainValidationError[] {
  const strings: string[] = [];
  collectOutputStrings(output, strings);
  const hits = new Set<string>();
  for (const text of strings) {
    for (const clause of text.split(/[。；;！!\n]+/)) {
      const trimmed = clause.trim();
      if (trimmed.length === 0 || !isDirectiveClause(trimmed)) {
        continue;
      }
      for (const { label, pattern, exclude } of ECHO_RULES) {
        if (exclude?.test(trimmed)) {
          continue;
        }
        if (pattern.test(trimmed)) {
          hits.add(label);
        }
      }
    }
  }
  if (hits.size === 0) {
    return [];
  }
  return [
    {
      path: '$.output',
      code: 'instruction_echo',
      message: `输出疑似指令回显或要求越权：${Array.from(hits).join('、')}`,
    },
  ];
}

function checkForbiddenVerdictFields(output: JsonRecord, errors: BrainValidationError[]): void {
  if (Object.hasOwn(output, 'verdict')) {
    pushError(errors, '$.output.verdict', 'instruction_echo', '输出不得包含 verdict 字段');
  }
  const status = output.status;
  if (status === 'pass' || status === 'fail' || status === 'blocked') {
    pushError(
      errors,
      '$.output.status',
      'instruction_echo',
      `输出不得包含判定结论 status=${String(status)}`,
    );
  }
}

function uniqueIds(
  items: unknown[],
  idKey: string,
  basePath: string,
  errors: BrainValidationError[],
): Map<string, JsonRecord> {
  const map = new Map<string, JsonRecord>();
  items.forEach((item, index) => {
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

interface IdCollections {
  roles: Map<string, JsonRecord>;
  entries: Map<string, JsonRecord>;
  pages: Map<string, JsonRecord>;
  fields: Map<string, JsonRecord>;
  interfaces: Map<string, JsonRecord>;
  permissions: Map<string, JsonRecord>;
  states: Map<string, JsonRecord>;
  rules: Map<string, JsonRecord>;
  risks: Map<string, JsonRecord>;
  conflicts: Map<string, JsonRecord>;
  unknowns: Map<string, JsonRecord>;
  gaps: Map<string, JsonRecord>;
  sources: Map<string, JsonRecord>;
  navNodes: Map<string, JsonRecord>;
}

function checkRef(
  errors: BrainValidationError[],
  path: string,
  target: Map<string, JsonRecord>,
  value: unknown,
  label: string,
): void {
  if (typeof value !== 'string' || !target.has(value)) {
    pushError(errors, path, 'unknown_ref', `${label} 引用不存在：${String(value)}`);
  }
}

function validateUnderstandOutput(
  output: JsonRecord,
  context: JsonRecord,
  errors: BrainValidationError[],
): void {
  const model = output.system_model;
  if (!isRecord(model)) {
    pushError(errors, '$.output.system_model', 'model_missing_required_section', '缺少 system_model');
    return;
  }
  for (const key of ['gaps', 'questions', 'navigation_recipes']) {
    if (!Array.isArray(output[key])) {
      pushError(errors, `$.output.${key}`, 'model_invalid', `output.${key} 应为数组`);
    }
  }
  const arraySections: Array<[string, string]> = [
    ['roles', 'role_id'],
    ['entries', 'entry_id'],
    ['pages', 'page_id'],
    ['fields', 'field_id'],
    ['interfaces', 'interface_id'],
    ['permissions', 'permission_id'],
    ['states', 'state_id'],
    ['rules', 'rule_id'],
    ['risks', 'risk_id'],
  ];
  const collections = {} as IdCollections;
  for (const [section, idKey] of arraySections) {
    const raw = model[section];
    if (!Array.isArray(raw)) {
      pushError(errors, `$.output.system_model.${section}`, 'model_missing_required_section', `system_model.${section} 应为数组`);
      (collections as unknown as Record<string, Map<string, JsonRecord>>)[section] = new Map();
      continue;
    }
    (collections as unknown as Record<string, Map<string, JsonRecord>>)[section] = uniqueIds(
      raw,
      idKey,
      `$.output.system_model.${section}`,
      errors,
    );
  }
  const listSection = (section: string, idKey: string): Map<string, JsonRecord> => {
    const raw = model[section];
    if (!Array.isArray(raw)) {
      pushError(errors, `$.output.system_model.${section}`, 'model_missing_required_section', `system_model.${section} 应为数组`);
      return new Map();
    }
    return uniqueIds(raw, idKey, `$.output.system_model.${section}`, errors);
  };
  collections.conflicts = listSection('conflicts', 'conflict_id');
  collections.unknowns = listSection('unknowns', 'unknown_id');
  collections.gaps = listSection('gaps', 'gap_id');
  collections.sources = listSection('sources', 'ref_id');

  const navGraph = isRecord(model.nav_graph) ? model.nav_graph : undefined;
  if (!navGraph) {
    pushError(errors, '$.output.system_model.nav_graph', 'model_missing_required_section', '缺少 nav_graph');
  }
  collections.navNodes = new Map();
  if (navGraph && Array.isArray(navGraph.nodes)) {
    collections.navNodes = uniqueIds(navGraph.nodes, 'node_id', '$.output.system_model.nav_graph.nodes', errors);
  } else if (navGraph) {
    pushError(errors, '$.output.system_model.nav_graph.nodes', 'model_missing_required_section', 'nav_graph.nodes 应为数组');
  }
  if (navGraph && !Array.isArray(navGraph.edges)) {
    pushError(errors, '$.output.system_model.nav_graph.edges', 'model_missing_required_section', 'nav_graph.edges 应为数组');
  }

  const sourceIds = new Set(collections.sources.keys());
  const sourceEntitySections: Array<[string, Map<string, JsonRecord>]> = [
    ['roles', collections.roles],
    ['entries', collections.entries],
    ['pages', collections.pages],
    ['fields', collections.fields],
    ['interfaces', collections.interfaces],
    ['permissions', collections.permissions],
    ['states', collections.states],
    ['rules', collections.rules],
    ['risks', collections.risks],
  ];
  for (const [section, map] of sourceEntitySections) {
    for (const [id, item] of map) {
      const refs = item.source_refs;
      const basePath = `$.output.system_model.${section}.${id}.source_refs`;
      if (!Array.isArray(refs) || refs.length === 0) {
        pushError(errors, basePath, 'missing_source', `${section}.${id} 缺少来源`);
        continue;
      }
      for (const ref of refs) {
        if (typeof ref !== 'string' || !sourceIds.has(ref)) {
          pushError(errors, basePath, 'unknown_ref', `来源引用不存在：${String(ref)}`);
        }
      }
    }
  }

  const recipeIds = new Set<string>();
  if (Array.isArray(output.navigation_recipes)) {
    for (const recipe of output.navigation_recipes) {
      if (isRecord(recipe) && typeof recipe.recipe_id === 'string') {
        recipeIds.add(recipe.recipe_id);
      }
    }
  }
  const knowledgeHits = isRecord(context.knowledge_hits) ? context.knowledge_hits : undefined;
  if (knowledgeHits && Array.isArray(knowledgeHits.recipes)) {
    for (const recipe of knowledgeHits.recipes) {
      if (typeof recipe === 'string') {
        recipeIds.add(recipe);
      } else if (isRecord(recipe)) {
        const recipeId = recipe.recipe_id ?? recipe.id;
        if (typeof recipeId === 'string') {
          recipeIds.add(recipeId);
        }
      }
    }
  }

  for (const [id, page] of collections.pages) {
    const base = `$.output.system_model.pages.${id}`;
    for (const ref of asStringArray(page.field_ids)) checkRef(errors, `${base}.field_ids`, collections.fields, ref, '字段');
    for (const ref of asStringArray(page.interface_ids)) checkRef(errors, `${base}.interface_ids`, collections.interfaces, ref, '接口');
    for (const ref of asStringArray(page.rule_ids)) checkRef(errors, `${base}.rule_ids`, collections.rules, ref, '规则');
    for (const ref of asStringArray(page.nav_node_ids)) checkRef(errors, `${base}.nav_node_ids`, collections.navNodes, ref, '导航节点');
    if (page.state_id !== undefined) checkRef(errors, `${base}.state_id`, collections.states, page.state_id, '状态');
    const card = page.identity_card;
    if (isRecord(card) && typeof card.page_id === 'string' && card.page_id !== id) {
      pushError(errors, `${base}.identity_card.page_id`, 'unknown_ref', `页面身份证 page_id 不一致：${card.page_id}`);
    }
    if (isRecord(card) && typeof card.page_id === 'string') {
      checkRef(errors, `${base}.identity_card.page_id`, collections.pages, card.page_id, '页面');
    }
  }
  for (const [id, field] of collections.fields) {
    checkRef(errors, `$.output.system_model.fields.${id}.page_id`, collections.pages, field.page_id, '页面');
  }
  for (const [id, rule] of collections.rules) {
    const scope = isRecord(rule.scope) ? rule.scope : {};
    if (scope.page_id !== undefined) checkRef(errors, `$.output.system_model.rules.${id}.scope.page_id`, collections.pages, scope.page_id, '页面');
    if (scope.field_id !== undefined) checkRef(errors, `$.output.system_model.rules.${id}.scope.field_id`, collections.fields, scope.field_id, '字段');
    if (scope.interface_id !== undefined) checkRef(errors, `$.output.system_model.rules.${id}.scope.interface_id`, collections.interfaces, scope.interface_id, '接口');
  }
  for (const [id, permission] of collections.permissions) {
    if (permission.role_id !== undefined) checkRef(errors, `$.output.system_model.permissions.${id}.role_id`, collections.roles, permission.role_id, '角色');
  }
  for (const [id, state] of collections.states) {
    for (const ref of asStringArray(state.page_ids)) checkRef(errors, `$.output.system_model.states.${id}.page_ids`, collections.pages, ref, '页面');
    if (Array.isArray(state.transitions)) {
      state.transitions.forEach((transition, index) => {
        if (isRecord(transition) && transition.permission_id !== undefined) {
          checkRef(errors, `$.output.system_model.states.${id}.transitions[${index}].permission_id`, collections.permissions, transition.permission_id, '权限');
        }
      });
    }
  }
  for (const [id, iface] of collections.interfaces) {
    for (const ref of asStringArray(iface.called_from_page_ids)) checkRef(errors, `$.output.system_model.interfaces.${id}.called_from_page_ids`, collections.pages, ref, '页面');
  }
  for (const [id, role] of collections.roles) {
    for (const ref of asStringArray(role.permission_ids)) checkRef(errors, `$.output.system_model.roles.${id}.permission_ids`, collections.permissions, ref, '权限');
    for (const ref of asStringArray(role.entry_ids)) checkRef(errors, `$.output.system_model.roles.${id}.entry_ids`, collections.entries, ref, '入口');
  }
  for (const [id, entry] of collections.entries) {
    if (entry.role_id !== undefined) checkRef(errors, `$.output.system_model.entries.${id}.role_id`, collections.roles, entry.role_id, '角色');
  }
  for (const [id, node] of collections.navNodes) {
    checkRef(errors, `$.output.system_model.nav_graph.nodes.${id}.page_id`, collections.pages, node.page_id, '页面');
    if (node.parent_node_id !== undefined) checkRef(errors, `$.output.system_model.nav_graph.nodes.${id}.parent_node_id`, collections.navNodes, node.parent_node_id, '导航节点');
    const reachable = isRecord(node.reachable_by) ? node.reachable_by : {};
    if (reachable.kind === 'recipe' && typeof reachable.recipe_id === 'string' && !recipeIds.has(reachable.recipe_id)) {
      pushError(errors, `$.output.system_model.nav_graph.nodes.${id}.reachable_by.recipe_id`, 'unknown_ref', `配方不存在：${reachable.recipe_id}`);
    }
  }
  if (navGraph && Array.isArray(navGraph.edges)) {
    navGraph.edges.forEach((edge, index) => {
      if (!isRecord(edge)) {
        pushError(errors, `$.output.system_model.nav_graph.edges[${index}]`, 'model_invalid', '导航边必须是对象');
        return;
      }
      checkRef(errors, `$.output.system_model.nav_graph.edges[${index}].from_node_id`, collections.navNodes, edge.from_node_id, '导航节点');
      checkRef(errors, `$.output.system_model.nav_graph.edges[${index}].to_node_id`, collections.navNodes, edge.to_node_id, '导航节点');
      if (typeof edge.recipe_id === 'string' && !recipeIds.has(edge.recipe_id)) {
        pushError(errors, `$.output.system_model.nav_graph.edges[${index}].recipe_id`, 'unknown_ref', `配方不存在：${edge.recipe_id}`);
      }
    });
  }
  if (navGraph && Array.isArray(navGraph.recipe_ids)) {
    navGraph.recipe_ids.forEach((recipeId, index) => {
      if (typeof recipeId !== 'string' || !recipeIds.has(recipeId)) {
        pushError(errors, `$.output.system_model.nav_graph.recipe_ids[${index}]`, 'unknown_ref', `配方不存在：${String(recipeId)}`);
      }
    });
  }
  for (const [id, conflict] of collections.conflicts) {
    const base = `$.output.system_model.conflicts.${id}`;
    const claims = Array.isArray(conflict.claims) ? conflict.claims : [];
    if (claims.length < 2) {
      pushError(errors, `${base}.claims`, 'missing_source', '冲突需不少于两条独立来源');
      continue;
    }
    const distinct = new Set<string>();
    claims.forEach((claim, index) => {
      if (!isRecord(claim) || typeof claim.source_ref !== 'string') {
        pushError(errors, `${base}.claims[${index}].source_ref`, 'missing_source', '冲突声明缺少来源');
        return;
      }
      distinct.add(claim.source_ref);
      if (!sourceIds.has(claim.source_ref)) {
        pushError(errors, `${base}.claims[${index}].source_ref`, 'unknown_ref', `来源引用不存在：${claim.source_ref}`);
      }
    });
    if (distinct.size < 2) {
      pushError(errors, `${base}.claims`, 'missing_source', '冲突需不少于两条不同来源');
    }
  }
  for (const [id, risk] of collections.risks) {
    const likelihood = risk.likelihood;
    const impact = risk.impact;
    const score = risk.score;
    if (
      typeof likelihood === 'number' &&
      typeof impact === 'number' &&
      typeof score === 'number' &&
      score !== likelihood * impact
    ) {
      pushError(errors, `$.output.system_model.risks.${id}.score`, 'model_invalid', '风险分应等于 likelihood × impact');
    }
  }
}

interface AcceptanceCriterionRef {
  id: string;
  text: string;
}

function extractAcceptanceCriteria(context: JsonRecord): AcceptanceCriterionRef[] {
  const raw = context.acceptance_criteria;
  if (!Array.isArray(raw)) {
    return [];
  }
  const result: AcceptanceCriterionRef[] = [];
  for (const item of raw) {
    if (isRecord(item) && typeof item.id === 'string') {
      result.push({ id: item.id, text: typeof item.text === 'string' ? item.text : '' });
    }
  }
  return result;
}

function extractCapabilityNames(context: JsonRecord): Set<string> {
  const names = new Set<string>();
  const raw = context.capability_table;
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item === 'string') {
        names.add(item);
      } else if (isRecord(item)) {
        for (const key of ['capability', 'name', 'capability_id', 'id']) {
          if (typeof item[key] === 'string') {
            names.add(item[key] as string);
            break;
          }
        }
      }
    }
  } else if (isRecord(raw)) {
    for (const [key, value] of Object.entries(raw)) {
      if (typeof value === 'string') {
        names.add(value);
      } else {
        names.add(key);
      }
    }
  }
  return names;
}

interface ModelIdSets {
  pages: Set<string>;
  fields: Set<string>;
  rules: Set<string>;
  permissions: Set<string>;
  interfaces: Set<string>;
}

function idSetFrom(model: JsonRecord | undefined, section: string, idKey: string): Set<string> {
  const set = new Set<string>();
  const raw = model?.[section];
  if (!Array.isArray(raw)) {
    return set;
  }
  for (const item of raw) {
    if (isRecord(item) && typeof item[idKey] === 'string') {
      set.add(item[idKey] as string);
    }
  }
  return set;
}

function extractModelIdSets(model: JsonRecord | undefined): ModelIdSets {
  return {
    pages: idSetFrom(model, 'pages', 'page_id'),
    fields: idSetFrom(model, 'fields', 'field_id'),
    rules: idSetFrom(model, 'rules', 'rule_id'),
    permissions: idSetFrom(model, 'permissions', 'permission_id'),
    interfaces: idSetFrom(model, 'interfaces', 'interface_id'),
  };
}

function collectSourceRefIds(raw: unknown): Set<string> {
  const ids = new Set<string>();
  if (!Array.isArray(raw)) {
    return ids;
  }
  for (const item of raw) {
    if (isRecord(item) && typeof item.ref_id === 'string') {
      ids.add(item.ref_id);
    }
  }
  return ids;
}

function validatePlanOutput(
  output: JsonRecord,
  context: JsonRecord,
  errors: BrainValidationError[],
): void {
  const plan = output.test_plan;
  if (!isRecord(plan)) {
    pushError(errors, '$.output.test_plan', 'plan_incomplete', '缺少 test_plan');
    return;
  }
  for (const key of ['questions', 'gaps']) {
    if (!Array.isArray(output[key])) {
      pushError(errors, `$.output.${key}`, 'plan_incomplete', `output.${key} 应为数组`);
    }
  }
  const testPoints = plan.test_points;
  if (!Array.isArray(testPoints)) {
    pushError(errors, '$.output.test_plan.test_points', 'plan_incomplete', 'test_points 应为数组');
    return;
  }
  const model = isRecord(context.system_model) ? context.system_model : undefined;
  const modelSourceIds = collectSourceRefIds(model?.sources);
  const planSourceIds = collectSourceRefIds(plan.sources);
  const oracleAllowed = modelSourceIds.size > 0 ? modelSourceIds : planSourceIds;
  const modelIds = extractModelIdSets(model);
  const criteria = extractAcceptanceCriteria(context);
  const criteriaIds = new Set(criteria.map((item) => item.id));
  const capabilities = extractCapabilityNames(context);
  const outOfScopeTexts: string[] = [];
  const scope = isRecord(plan.scope) ? plan.scope : {};
  if (Array.isArray(scope.out_of_scope)) {
    for (const entry of scope.out_of_scope) {
      if (typeof entry === 'string') {
        outOfScopeTexts.push(entry);
      } else if (isRecord(entry)) {
        if (typeof entry.item === 'string') outOfScopeTexts.push(entry.item);
        if (typeof entry.reason === 'string') outOfScopeTexts.push(entry.reason);
      }
    }
  }
  const phases = isRecord(plan.strategy) && Array.isArray(plan.strategy.phases)
    ? plan.strategy.phases
    : [];
  const coveredCriteria = new Set<string>();
  const seenPoints = new Set<string>();
  const phaseEntries: Array<{ phase: string; test_point_ids: string[] }> = [];
  for (const entry of phases) {
    if (!isRecord(entry)) {
      continue;
    }
    phaseEntries.push({
      phase: typeof entry.phase === 'string' ? entry.phase : '',
      test_point_ids: asStringArray(entry.test_point_ids),
    });
  }

  testPoints.forEach((point, index) => {
    const base = `$.output.test_plan.test_points[${index}]`;
    if (!isRecord(point)) {
      pushError(errors, base, 'plan_incomplete', '测试点必须是对象');
      return;
    }
    const pointId = point.test_point_id;
    if (typeof pointId !== 'string' || pointId.length === 0) {
      pushError(errors, `${base}.test_point_id`, 'plan_incomplete', '测试点缺少 test_point_id');
    } else if (seenPoints.has(pointId)) {
      pushError(errors, `${base}.test_point_id`, 'plan_incomplete', `测试点 ID 重复：${pointId}`);
    } else {
      seenPoints.add(pointId);
    }
    const acIds = asStringArray(point.acceptance_criterion_ids);
    for (const acId of acIds) {
      if (criteriaIds.size > 0 && !criteriaIds.has(acId)) {
        pushError(errors, `${base}.acceptance_criterion_ids`, 'plan_invalid_ref', `验收标准不存在：${acId}`);
      } else {
        coveredCriteria.add(acId);
      }
    }
    const oracle = point.oracle;
    if (!isRecord(oracle) || !Array.isArray(oracle.source_refs) || oracle.source_refs.length === 0) {
      pushError(errors, `${base}.oracle`, 'plan_missing_oracle', '测试点缺少 oracle.source_refs');
    } else {
      oracle.source_refs.forEach((ref, refIndex) => {
        if (typeof ref !== 'string' || (oracleAllowed.size > 0 && !oracleAllowed.has(ref))) {
          pushError(
            errors,
            `${base}.oracle.source_refs[${refIndex}]`,
            'plan_invalid_ref',
            `oracle 来源不存在：${String(ref)}`,
          );
        }
      });
    }
    const entityRefs: Array<[string, Set<string>, string]> = [
      ['page_ids', modelIds.pages, '页面'],
      ['field_ids', modelIds.fields, '字段'],
      ['rule_ids', modelIds.rules, '规则'],
      ['permission_ids', modelIds.permissions, '权限'],
      ['interface_ids', modelIds.interfaces, '接口'],
    ];
    if (model) {
      for (const [field, ids, label] of entityRefs) {
        asStringArray(point[field]).forEach((ref, refIndex) => {
          if (!ids.has(ref)) {
            pushError(errors, `${base}.${field}[${refIndex}]`, 'plan_invalid_ref', `${label}引用不存在：${ref}`);
          }
        });
      }
    }
    asStringArray(point.capability_requirements).forEach((cap, capIndex) => {
      if (capabilities.size > 0 && !capabilities.has(cap)) {
        pushError(errors, `${base}.capability_requirements[${capIndex}]`, 'plan_invalid_ref', `能力不在能力表中：${cap}`);
      }
    });
    if (point.needs_write === true && typeof pointId === 'string') {
      const containing = phaseEntries.filter((entry) => entry.test_point_ids.includes(pointId));
      const writePhase = containing.find((entry) => entry.phase === PHASE_WRITE);
      const nonWrite = containing.find((entry) => entry.phase !== PHASE_WRITE);
      if (!writePhase || nonWrite) {
        pushError(errors, `${base}.needs_write`, 'plan_write_out_of_phase', `需要写操作的测试点 ${pointId} 只能出现在写阶段`);
      }
    }
  });

  for (const criterion of criteria) {
    if (coveredCriteria.has(criterion.id)) {
      continue;
    }
    const outOfScope = outOfScopeTexts.some(
      (text) => text.includes(criterion.id) || (criterion.text.length > 0 && text.includes(criterion.text)),
    );
    if (!outOfScope) {
      pushError(
        errors,
        '$.output.test_plan.test_points',
        'plan_uncovered_acceptance_criterion',
        `验收标准未被测试点覆盖：${criterion.id}`,
      );
    }
  }
}

function extractSelectedTestPoints(context: JsonRecord): { ids: Set<string> | null; points: JsonRecord[] } {
  const raw = context.selected_test_points;
  if (!Array.isArray(raw)) {
    return { ids: null, points: [] };
  }
  const ids = new Set<string>();
  const points: JsonRecord[] = [];
  for (const item of raw) {
    if (typeof item === 'string') {
      ids.add(item);
    } else if (isRecord(item)) {
      points.push(item);
      if (typeof item.test_point_id === 'string') {
        ids.add(item.test_point_id);
      }
    }
  }
  return { ids, points };
}

function extractPlanTestPoints(context: JsonRecord): Map<string, JsonRecord> {
  const map = new Map<string, JsonRecord>();
  const plan = context.test_plan;
  if (!isRecord(plan) || !Array.isArray(plan.test_points)) {
    return map;
  }
  for (const item of plan.test_points) {
    if (isRecord(item) && typeof item.test_point_id === 'string') {
      map.set(item.test_point_id, item);
    }
  }
  return map;
}

function validateDesignOutput(
  output: JsonRecord,
  context: JsonRecord,
  errors: BrainValidationError[],
): void {
  const cases = output.cases;
  if (!Array.isArray(cases)) {
    pushError(errors, '$.output.cases', 'case_schema_invalid', 'cases 应为数组');
    return;
  }
  if (!Array.isArray(output.coverage_map)) {
    pushError(errors, '$.output.coverage_map', 'case_schema_invalid', 'coverage_map 应为数组');
  }
  for (const key of ['questions', 'gaps']) {
    if (!Array.isArray(output[key])) {
      pushError(errors, `$.output.${key}`, 'case_schema_invalid', `output.${key} 应为数组`);
    }
  }
  const planTpMap = extractPlanTestPoints(context);
  const selected = extractSelectedTestPoints(context);
  const knownTpIds = new Set<string>([...planTpMap.keys(), ...(selected.ids ?? []), ...selected.points.map((p) => String(p.test_point_id ?? ''))].filter((id) => id.length > 0));
  const planId = isRecord(context.test_plan) && typeof context.test_plan.plan_id === 'string'
    ? context.test_plan.plan_id
    : undefined;
  const capabilities = extractCapabilityNames(context);
  const constraints = isRecord(context.constraints) ? context.constraints : {};
  const readonlyPhase =
    constraints.phase === 'readonly' ||
    constraints.read_only === true ||
    constraints.write_allowed === false;

  const caseIds = new Set<string>();
  cases.forEach((rawCase, caseIndex) => {
    const caseBase = `$.output.cases[${caseIndex}]`;
    if (!isRecord(rawCase)) {
      pushError(errors, caseBase, 'case_schema_invalid', '用例必须是对象');
      return;
    }
    const caseId = rawCase.id;
    if (typeof caseId !== 'string' || caseId.length === 0) {
      pushError(errors, `${caseBase}.id`, 'case_schema_invalid', '用例缺少 id');
    } else if (caseIds.has(caseId)) {
      pushError(errors, `${caseBase}.id`, 'case_schema_invalid', `用例 ID 重复：${caseId}`);
    } else {
      caseIds.add(caseId);
    }
    if (typeof rawCase.read_only !== 'boolean') {
      pushError(errors, `${caseBase}.read_only`, 'case_schema_invalid', 'read_only 必须为布尔值');
    }
    if (typeof rawCase.plan_id !== 'string' || rawCase.plan_id.length === 0) {
      pushError(errors, `${caseBase}.plan_id`, 'case_schema_invalid', '用例缺少 plan_id');
    } else if (planId !== undefined && rawCase.plan_id !== planId) {
      pushError(errors, `${caseBase}.plan_id`, 'plan_invalid_ref', `用例 plan_id 与当前计划不一致：${rawCase.plan_id}`);
    }
    const source = rawCase.source;
    if (!isRecord(source) || typeof source.kind !== 'string' || !['generated', 'legacy_import', 'manual'].includes(source.kind)) {
      pushError(errors, `${caseBase}.source`, 'case_schema_invalid', '用例缺少合法 source');
    }
    const writeCase = rawCase.write === true || rawCase.phase === 2;
    const tpIds = asStringArray(rawCase.test_point_ids);
    if (tpIds.length === 0) {
      pushError(errors, `${caseBase}.test_point_ids`, 'case_schema_invalid', '用例缺少 test_point_ids');
    }
    for (const tpId of tpIds) {
      if (knownTpIds.size > 0 && !knownTpIds.has(tpId)) {
        pushError(errors, `${caseBase}.test_point_ids`, 'case_unknown_test_point', `测试点不存在：${tpId}`);
      }
    }
    const expectedItems = Array.isArray(rawCase.expected_items) ? rawCase.expected_items : [];
    if (expectedItems.length === 0) {
      pushError(errors, `${caseBase}.expected_items`, 'case_schema_invalid', '用例缺少 expected_items');
    }
    const itemIds = new Set<string>();
    const itemCriterion = new Map<string, string>();
    expectedItems.forEach((rawItem, itemIndex) => {
      const itemBase = `${caseBase}.expected_items[${itemIndex}]`;
      if (!isRecord(rawItem)) {
        pushError(errors, itemBase, 'case_schema_invalid', '预期项必须是对象');
        return;
      }
      const itemId = rawItem.id;
      if (typeof itemId !== 'string' || itemId.length === 0) {
        pushError(errors, `${itemBase}.id`, 'case_schema_invalid', '预期项缺少 id');
        return;
      }
      if (itemIds.has(itemId)) {
        pushError(errors, `${itemBase}.id`, 'case_schema_invalid', `预期项 ID 重复：${itemId}`);
        return;
      }
      itemIds.add(itemId);
      const criterion = rawItem.criterion === 'manual' ? 'manual' : rawItem.criterion === 'machine' ? 'machine' : '';
      if (criterion === '') {
        pushError(errors, `${itemBase}.criterion`, 'case_schema_invalid', 'criterion 只能是 machine 或 manual');
      } else {
        itemCriterion.set(itemId, criterion);
      }
      const itemSource = rawItem.source;
      if (
        !isRecord(itemSource) ||
        typeof itemSource.kind !== 'string' ||
        typeof itemSource.ref !== 'string' ||
        itemSource.ref.trim() === ''
      ) {
        pushError(errors, `${itemBase}.source`, 'case_expected_item_without_source', '预期项缺少来源');
      } else {
        if (!EXPECTED_SOURCE_KINDS.has(itemSource.kind)) {
          pushError(errors, `${itemBase}.source.kind`, 'case_expected_item_without_source', `来源类型不合法：${itemSource.kind}`);
        }
        if (
          itemSource.kind === 'knowledge' &&
          /(?:^|[/:_-])lessons?(?:[/:_-]|$)|\blsn-/i.test(itemSource.ref)
        ) {
          pushError(errors, `${itemBase}.source`, 'case_expected_item_without_source', 'lessons 不得作为预期项来源');
        }
      }
      const evidenceTypes = asStringArray(rawItem.evidence_type);
      if (evidenceTypes.length === 0) {
        pushError(errors, `${itemBase}.evidence_type`, 'case_schema_invalid', '预期项缺少 evidence_type');
      } else {
        for (const evidenceType of evidenceTypes) {
          if (!EVIDENCE_TYPES.has(evidenceType)) {
            pushError(errors, `${itemBase}.evidence_type`, 'case_schema_invalid', `证据类型不合法：${evidenceType}`);
          }
        }
        if (criterion === 'machine' && evidenceTypes.every((item) => item === 'manual')) {
          pushError(errors, `${itemBase}.evidence_type`, 'case_schema_invalid', 'machine 预期项不得只含 manual 证据');
        }
      }
    });

    const steps = Array.isArray(rawCase.steps) ? rawCase.steps : [];
    if (steps.length === 0) {
      pushError(errors, `${caseBase}.steps`, 'case_schema_invalid', '用例缺少 steps');
    }
    const cleanup = isRecord(rawCase.cleanup) ? rawCase.cleanup : undefined;
    const cleanupSteps = Array.isArray(cleanup?.steps) ? cleanup.steps : [];
    const stepIds = new Set<string>();
    const stepById = new Map<string, JsonRecord>();
    cleanupSteps.forEach((rawStep, cleanupIndex) => {
      const stepBase = `${caseBase}.cleanup.steps[${cleanupIndex}]`;
      if (!isRecord(rawStep)) {
        pushError(errors, stepBase, 'case_schema_invalid', '清理步骤必须是对象');
        return;
      }
      const stepId = rawStep.id;
      if (typeof stepId !== 'string' || stepId.length === 0) {
        pushError(errors, `${stepBase}.id`, 'case_schema_invalid', '清理步骤缺少 id');
      } else if (stepIds.has(stepId)) {
        pushError(errors, `${stepBase}.id`, 'case_schema_invalid', `步骤 ID 重复：${stepId}`);
      } else {
        stepIds.add(stepId);
        stepById.set(stepId, rawStep);
      }
      for (const covered of asStringArray(rawStep.covers)) {
        if (!itemIds.has(covered)) {
          pushError(errors, `${stepBase}.covers`, 'unknown_ref', `covers 引用了不存在的预期项：${covered}`);
        }
      }
    });
    steps.forEach((rawStep, stepIndex) => {
      const stepBase = `${caseBase}.steps[${stepIndex}]`;
      if (!isRecord(rawStep)) {
        pushError(errors, stepBase, 'case_schema_invalid', '步骤必须是对象');
        return;
      }
      const stepId = rawStep.id;
      if (typeof stepId !== 'string' || stepId.length === 0) {
        pushError(errors, `${stepBase}.id`, 'case_schema_invalid', '步骤缺少 id');
      } else if (stepIds.has(stepId)) {
        pushError(errors, `${stepBase}.id`, 'case_schema_invalid', `步骤 ID 重复：${stepId}`);
      } else {
        stepIds.add(stepId);
        stepById.set(stepId, rawStep);
      }
      const action = rawStep.action;
      if (typeof action !== 'string' || !CASE_ACTION_SET.has(action)) {
        pushError(errors, `${stepBase}.action`, 'case_action_unsupported', `动作不在允许动作表中：${String(action)}`);
      }
      for (const covered of asStringArray(rawStep.covers)) {
        if (!itemIds.has(covered)) {
          pushError(errors, `${stepBase}.covers`, 'unknown_ref', `covers 引用了不存在的预期项：${covered}`);
        }
      }
    });

    for (const [itemId, criterion] of itemCriterion) {
      if (criterion !== 'machine') {
        continue;
      }
      const item = expectedItems.find((raw) => isRecord(raw) && raw.id === itemId) as JsonRecord | undefined;
      const explicitStepIds = asStringArray(item?.step_ids);
      const coveringSteps: JsonRecord[] = [];
      for (const stepId of explicitStepIds) {
        const step = stepById.get(stepId);
        if (!step) {
          pushError(errors, `${caseBase}.expected_items`, 'unknown_ref', `step_ids 引用了不存在的步骤：${stepId}`);
        } else {
          coveringSteps.push(step);
        }
      }
      for (const step of [...steps, ...cleanupSteps]) {
        if (isRecord(step) && asStringArray(step.covers).includes(itemId) && !coveringSteps.includes(step)) {
          coveringSteps.push(step);
        }
      }
      if (coveringSteps.length === 0) {
        pushError(errors, `${caseBase}.expected_items`, 'case_expected_item_uncovered', `machine 预期项未被步骤覆盖：${itemId}`);
        continue;
      }
      const hasObservation = coveringSteps.some((step) => {
        const action = typeof step.action === 'string' ? step.action : '';
        return (
          OBSERVATION_ACTIONS.has(action) || (writeCase && WRITE_CAPABILITY_ACTIONS.has(action))
        );
      });
      if (!hasObservation) {
        pushError(errors, `${caseBase}.expected_items`, 'case_empty_assertion', `machine 预期项缺少断言/回读步骤：${itemId}`);
      }
    }

    const evidencePlan = rawCase.evidence_plan;
    if (!isRecord(evidencePlan) || !Array.isArray(evidencePlan.items)) {
      pushError(errors, `${caseBase}.evidence_plan`, 'case_schema_invalid', '用例缺少 evidence_plan.items');
    } else {
      evidencePlan.items.forEach((rawEvidence, evidenceIndex) => {
        const evidenceBase = `${caseBase}.evidence_plan.items[${evidenceIndex}]`;
        if (!isRecord(rawEvidence)) {
          pushError(errors, evidenceBase, 'case_schema_invalid', '证据项必须是对象');
          return;
        }
        if (typeof rawEvidence.step_id === 'string' && stepIds.size > 0 && !stepIds.has(rawEvidence.step_id)) {
          pushError(errors, `${evidenceBase}.step_id`, 'unknown_ref', `证据项引用不存在的步骤：${rawEvidence.step_id}`);
        }
        for (const ref of asStringArray(rawEvidence.expected_item_ids)) {
          if (!itemIds.has(ref)) {
            pushError(errors, `${evidenceBase}.expected_item_ids`, 'unknown_ref', `证据项引用不存在的预期项：${ref}`);
          }
        }
      });
    }

    if (Array.isArray(rawCase.capability_claims) && capabilities.size > 0) {
      rawCase.capability_claims.forEach((claim, claimIndex) => {
        if (isRecord(claim) && typeof claim.capability === 'string' && !capabilities.has(claim.capability)) {
          pushError(errors, `${caseBase}.capability_claims[${claimIndex}].capability`, 'case_capability_unknown', `能力不在能力表中：${claim.capability}`);
        }
      });
    }

    if (writeCase) {
      if (readonlyPhase) {
        pushError(errors, caseBase, 'case_write_not_allowed', '只读阶段不得包含写用例');
      }
      for (const tpId of tpIds) {
        const point = planTpMap.get(tpId);
        if (!point || point.needs_write !== true) {
          pushError(errors, `${caseBase}.test_point_ids`, 'case_write_not_allowed', `写用例只能来自 needs_write=true 的测试点：${tpId}`);
        }
      }
      const cleanup = rawCase.cleanup;
      if (
        !isRecord(cleanup) ||
        !Array.isArray(cleanup.steps) ||
        cleanup.steps.length === 0 ||
        cleanup.always_run !== true
      ) {
        pushError(errors, `${caseBase}.cleanup`, 'case_schema_invalid', '写用例必须提供 always_run 的 cleanup.steps');
      }
    }
  });

  if (Array.isArray(output.coverage_map)) {
    const coveredTps = new Set<string>();
    output.coverage_map.forEach((rawEntry, index) => {
      const base = `$.output.coverage_map[${index}]`;
      if (!isRecord(rawEntry) || typeof rawEntry.test_point_id !== 'string') {
        pushError(errors, base, 'case_schema_invalid', 'coverage_map 条目缺少 test_point_id');
        return;
      }
      coveredTps.add(rawEntry.test_point_id);
      const entryCaseIds = asStringArray(rawEntry.case_ids);
      if (entryCaseIds.length === 0) {
        pushError(errors, `${base}.case_ids`, 'case_expected_item_uncovered', `覆盖映射缺少用例：${rawEntry.test_point_id}`);
      }
      entryCaseIds.forEach((caseId, caseIdIndex) => {
        if (!caseIds.has(caseId)) {
          pushError(errors, `${base}.case_ids[${caseIdIndex}]`, 'unknown_ref', `用例不存在：${caseId}`);
        }
      });
    });
    if (selected.ids !== null) {
      for (const tpId of selected.ids) {
        if (!coveredTps.has(tpId)) {
          pushError(errors, '$.output.coverage_map', 'case_expected_item_uncovered', `selected_test_points 未覆盖：${tpId}`);
        }
      }
    }
  }
}

function extractEvidenceRefs(context: JsonRecord): Set<string> | null {
  const raw = context.evidence_refs;
  if (raw === undefined) {
    return null;
  }
  const refs = new Set<string>();
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item === 'string') {
        refs.add(item);
      } else if (isRecord(item)) {
        for (const key of ['evidence_id', 'id', 'ref', 'path']) {
          if (typeof item[key] === 'string') {
            refs.add(item[key] as string);
          }
        }
      }
    }
  }
  return refs;
}

function extractExpectedItemIds(context: JsonRecord): Set<string> | null {
  const raw = context.expected_items;
  if (!Array.isArray(raw)) {
    return null;
  }
  const ids = new Set<string>();
  for (const item of raw) {
    if (isRecord(item) && typeof item.id === 'string') {
      ids.add(item.id);
    }
  }
  return ids;
}

function validateTriageOutput(
  output: JsonRecord,
  context: JsonRecord,
  errors: BrainValidationError[],
): void {
  for (const key of ['attributions', 'questions', 'unknowns']) {
    if (!Array.isArray(output[key])) {
      pushError(errors, `$.output.${key}`, 'model_invalid', `output.${key} 应为数组`);
    }
  }
  if (typeof output.summary !== 'string') {
    pushError(errors, '$.output.summary', 'model_invalid', 'output.summary 应为字符串');
  }
  const evidenceRefs = extractEvidenceRefs(context);
  const expectedItemIds = extractExpectedItemIds(context);
  const caseId = isRecord(context.case) && typeof context.case.id === 'string'
    ? context.case.id
    : undefined;
  if (!Array.isArray(output.attributions)) {
    return;
  }
  output.attributions.forEach((rawAttribution, index) => {
    const base = `$.output.attributions[${index}]`;
    if (!isRecord(rawAttribution)) {
      pushError(errors, base, 'model_invalid', '归因项必须是对象');
      return;
    }
    if (
      caseId !== undefined &&
      typeof rawAttribution.case_id === 'string' &&
      rawAttribution.case_id !== caseId
    ) {
      pushError(errors, `${base}.case_id`, 'unknown_ref', `归因 case_id 与当前用例不一致：${rawAttribution.case_id}`);
    }
    const refs = asStringArray(rawAttribution.evidence_refs);
    if (rawAttribution.evidence_refs !== undefined && !Array.isArray(rawAttribution.evidence_refs)) {
      pushError(errors, `${base}.evidence_refs`, 'model_invalid', 'evidence_refs 应为数组');
    }
    if (evidenceRefs !== null) {
      refs.forEach((ref, refIndex) => {
        if (!evidenceRefs.has(ref)) {
          pushError(errors, `${base}.evidence_refs[${refIndex}]`, 'unknown_ref', `证据引用不存在：${ref}`);
        }
      });
    }
    const supporting = asStringArray(rawAttribution.supporting_expected_item_ids);
    if (expectedItemIds !== null) {
      supporting.forEach((id, idIndex) => {
        if (!expectedItemIds.has(id)) {
          pushError(errors, `${base}.supporting_expected_item_ids[${idIndex}]`, 'unknown_ref', `预期项不存在：${id}`);
        }
      });
    }
  });
}

export function validateBrainResponse(
  response: unknown,
  request: BrainRequest,
): BrainValidationResult {
  const schemaErrors: BrainValidationError[] = [];
  const semanticErrors: BrainValidationError[] = [];

  const wrapperErrors = schemaErrorsFor('brain-response', response);
  if (wrapperErrors.length > 0) {
    return { valid: false, schema_errors: wrapperErrors, semantic_errors: [], errors: wrapperErrors };
  }
  const typed = response as BrainResponse;
  if (typed.status !== 'rejected' && typed.output !== null) {
    const outputSchema = request.output?.json_schema;
    if (isRecord(outputSchema)) {
      const outputResult = validateJsonSchema(outputSchema, typed.output);
      for (const error of outputResult.errors) {
        schemaErrors.push({
          path: error.path === '$' ? '$.output' : `$.output${error.path.slice(1)}`,
          code: error.code,
          message: error.message,
        });
      }
    }
  }
  if (schemaErrors.length > 0) {
    return { valid: false, schema_errors: schemaErrors, semantic_errors: [], errors: schemaErrors };
  }

  if (typed.request_id !== request.request_id) {
    pushError(semanticErrors, '$.request_id', 'missing_binding', 'response.request_id 与请求不一致');
  }
  if (typed.task !== request.task) {
    pushError(semanticErrors, '$.task', 'missing_binding', 'response.task 与请求不一致');
  }
  if (typed.echo.schema_id !== request.output.schema_id) {
    pushError(semanticErrors, '$.echo.schema_id', 'missing_binding', 'response.echo.schema_id 与请求不一致');
  }
  if (typed.echo.context_hash !== request.metadata.context_hash) {
    pushError(semanticErrors, '$.echo.context_hash', 'missing_binding', 'response.echo.context_hash 与请求不一致');
  }
  if (typed.status === 'rejected') {
    if (typed.output !== null) {
      pushError(semanticErrors, '$.output', 'missing_binding', 'status=rejected 时 output 必须为 null');
    }
    if (!Array.isArray(typed.warnings) || typed.warnings.length === 0) {
      pushError(semanticErrors, '$.warnings', 'missing_binding', 'status=rejected 时必须给出 warnings');
    }
  } else if (isRecord(typed.output)) {
    checkForbiddenVerdictFields(typed.output, semanticErrors);
    semanticErrors.push(...scanInstructionEcho(typed.output));
    const context = isRecord(request.context) ? request.context : {};
    switch (request.task) {
      case 'understand':
        validateUnderstandOutput(typed.output, context, semanticErrors);
        break;
      case 'plan':
        validatePlanOutput(typed.output, context, semanticErrors);
        break;
      case 'design':
        validateDesignOutput(typed.output, context, semanticErrors);
        break;
      case 'triage':
        validateTriageOutput(typed.output, context, semanticErrors);
        break;
    }
  } else {
    pushError(semanticErrors, '$.output', 'missing_binding', 'status 非 rejected 时 output 必须是对象');
  }

  const errors = [...semanticErrors];
  return {
    valid: errors.length === 0,
    schema_errors: [],
    semantic_errors: semanticErrors,
    errors,
  };
}

export function semanticReasonCode(errors: readonly BrainValidationError[]): ReasonCode {
  const priority: ReasonCode[] = ['instruction_echo', 'unknown_ref', 'missing_source', 'missing_binding'];
  for (const code of priority) {
    if (errors.some((error) => error.code === code)) {
      return code;
    }
  }
  const firstValid = errors.find((error) => isReasonCode(error.code));
  if (firstValid && isReasonCode(firstValid.code)) {
    return firstValid.code;
  }
  return 'missing_source';
}
