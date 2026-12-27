import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';

import { configError, notFoundError } from './errors.js';
import { V1Error } from '../contracts/errors.js';
import type { InputBundle } from '../contracts/types.js';
import { ensureDir, exists, nowIso, readTextFile, shortHash, writeTextFile } from './fsx.js';
import { validatePostDeclarations } from './policy.js';
import { DEFAULT_READINESS } from './readiness.js';
import { RegistryStore } from './registry.js';
import type {
  AuthSpec,
  StateRule,
  BrowserSpec,
  EnvironmentSpec,
  ExploreSpec,
  LoadedProject,
  PolicySpec,
  ProjectData,
  ProjectNetworkSpec,
  ProjectState,
  Question,
  ReadinessSpec,
} from '../types.js';

export const PROJECT_SCHEMA = 'aitest/project@1';
export const PROJECT_FILE = 'project.yaml';

export const DEFAULT_BLOCKED_ACTION_TEXTS = [
  'save',
  'submit',
  'delete',
  'remove',
  'create',
  'publish',
  'deploy',
  'apply',
  'reset',
  'import',
  'upload',
  'save changes',
  '保存',
  '提交',
  '删除',
  '新建',
  '创建',
  '发布',
  '部署',
  '应用',
  '重置',
  '导入',
  '上传',
  '清空',
  '启用',
  '停用',
  '激活',
  '备份',
  '还原',
  '配置',
];

export const DEFAULT_MENU_SELECTORS = [
  'nav a[href]',
  'nav button',
  'nav [role="menuitem"]',
  'nav [role="tab"]',
  'aside a[href]',
  'aside button',
  '[role="menu"] a[href]',
  '[role="menu"] button',
  '[role="menuitem"]',
  '[role="tab"]',
  '[role="navigation"] a[href]',
  '[role="navigation"] button',
];

export const DEFAULT_EXCLUDE_LINK_TEXTS = [
  'logout',
  'log out',
  'sign out',
  'signout',
  '退出登录',
  '注销',
];

export const DEFAULT_PROJECT_DIRS = [
  'runs',
  'requirements',
  'cases',
  'cases/draft',
  'cases/confirmed',
  'cases/confirmations',
  'cases/context',
  'docs',
  'knowledge',
  'knowledge/pages',
  'knowledge/actions',
  'knowledge/entities',
  'knowledge/states',
  'knowledge/rules',
  'knowledge/permissions',
  'knowledge/gaps',
  'knowledge/evidence',
  'knowledge/state',
  'knowledge/audit',
  'sources',
  'sources/index',
  'iterations',
  'recipes',
  'capabilities',
];

export function defaultAuth(): AuthSpec {
  return {
    enabled: false,
    login_path: '/login',
    selectors: {
      username: '#username',
      password: '#password',
      submit: '#submit',
    },
    storage_state_dir: 'knowledge/state',
  };
}

export function defaultPolicy(): PolicySpec {
  return {
    read_post_patterns: [],
    auth_post_patterns: [],
    session_patterns: [],
    blocked_action_texts: [...DEFAULT_BLOCKED_ACTION_TEXTS],
    exclude_link_texts: [...DEFAULT_EXCLUDE_LINK_TEXTS],
  };
}

export function defaultExplore(): ExploreSpec {
  return {
    menu_selector: DEFAULT_MENU_SELECTORS.join(', '),
    menu_selectors: [...DEFAULT_MENU_SELECTORS],
    hover_parent_selector: '',
    hover_probe_limit: 8,
    readiness: { ...DEFAULT_READINESS },
    max_pages: 20,
    depth: 1,
    budget_ms: 10 * 60 * 1000,
    screenshots: true,
    allow_content_buttons: false,
  };
}

export function defaultBrowser(): BrowserSpec {
  return { channel: 'auto' };
}

export const DEFAULT_CAPTURE_MAX_BODY_BYTES = 256 * 1024;

export function defaultNetwork(): ProjectNetworkSpec {
  return {
    capture: { response: 'declared', max_body_bytes: DEFAULT_CAPTURE_MAX_BODY_BYTES },
  };
}

function asCaptureMode(value: unknown): 'declared' | 'all' | 'none' | undefined {
  return value === 'declared' || value === 'all' || value === 'none' ? value : undefined;
}

export function normalizeNetwork(raw: unknown): ProjectNetworkSpec {
  const record = asRecord(raw);
  const defaults = defaultNetwork();
  const tunnelRaw = asRecord(record.tunnel);
  const pathPattern =
    typeof tunnelRaw.path_pattern === 'string' ? tunnelRaw.path_pattern.trim() : '';
  const bodyPath =
    typeof tunnelRaw.body_json_path === 'string' ? tunnelRaw.body_json_path.trim() : '';
  const tunnel =
    pathPattern && bodyPath
      ? {
          path_pattern: pathPattern,
          body_json_path: bodyPath,
          method_json_path:
            typeof tunnelRaw.method_json_path === 'string' && tunnelRaw.method_json_path.trim()
              ? tunnelRaw.method_json_path.trim()
              : undefined,
          params_json_path:
            typeof tunnelRaw.params_json_path === 'string' && tunnelRaw.params_json_path.trim()
              ? tunnelRaw.params_json_path.trim()
              : undefined,
        }
      : undefined;
  const captureRaw = asRecord(record.capture);
  const mode = asCaptureMode(captureRaw.response) ?? defaults.capture?.response ?? 'declared';
  const maxBody = asNumber(
    captureRaw.max_body_bytes,
    defaults.capture?.max_body_bytes ?? DEFAULT_CAPTURE_MAX_BODY_BYTES,
  );
  return {
    capture: {
      response: mode,
      max_body_bytes:
        Number.isSafeInteger(maxBody) && maxBody > 0
          ? maxBody
          : DEFAULT_CAPTURE_MAX_BODY_BYTES,
    },
    ...(tunnel ? { tunnel } : {}),
  };
}

export function makeProjectId(name: string, createdAt: string): string {
  return `project-${shortHash(`${name}|${createdAt}`, 12)}`;
}

export function createDefaultProject(name: string, baseUrl?: string, description = ''): ProjectData {
  const created = nowIso();
  const environments: EnvironmentSpec[] = [];
  if (baseUrl) {
    environments.push(buildEnvironment(baseUrl));
  }
  return {
    schema: PROJECT_SCHEMA,
    identity: {
      id: makeProjectId(name, created),
      name,
      description,
      created_at: created,
    },
    status: environments.length > 0 ? 'ready_readonly' : 'needs_input',
    environments,
    auth: defaultAuth(),
    policy: defaultPolicy(),
    explore: defaultExplore(),
    browser: defaultBrowser(),
    scope: { modules: [], out_of_scope: [] },
    sources: [],
    network: defaultNetwork(),
    write_policy: {
      status: 'denied',
      allowed_ops: [],
      allowed_environments: [],
      allowed_scopes: [],
      rollback: 'auto',
      forbidden_ops: [],
      max_writes_per_run: 10,
      allow_irreversible: false,
      note: '默认拒绝写操作；需要项目负责人显式授权。',
    },
    knowledge: {},
    questions: { open: [], answered: [] },
    created_at: created,
    updated_at: created,
  };
}

export function buildEnvironment(baseUrl: string, id?: string): EnvironmentSpec {
  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    throw configError(`环境地址不是合法的 URL：${baseUrl}`, '示例：http://127.0.0.1:4173');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw configError(`只支持 http/https 环境地址：${baseUrl}`);
  }
  const isLocalHost =
    parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1' || parsed.hostname === '::1';
  return {
    id: id ?? (isLocalHost ? 'local' : parsed.hostname.replace(/\./g, '-')),
    base_url: baseUrl.replace(/\/+$/, ''),
    allowed_hosts: [parsed.hostname],
    tls: 'default',
  };
}

export function findProjectRoot(start: string): string | undefined {
  let current = path.resolve(start);
  for (;;) {
    const candidate = path.join(current, PROJECT_FILE);
    if (exists(candidate)) {
      try {
        const parsed = YAML.parse(readTextFile(candidate)) as Record<string, unknown> | null;
        if (parsed && parsed.schema === PROJECT_SCHEMA) {
          return current;
        }
      } catch {
        // 无法解析的 project.yaml 不认定为项目根目录，继续向上查找。
      }
    }
    const parent = path.dirname(current);
    if (parent === current) {
      return undefined;
    }
    current = parent;
  }
}

function asStringArray(value: unknown, fallback: string[] = []): string[] {
  if (!Array.isArray(value)) {
    return fallback;
  }
  return value.filter((item): item is string => typeof item === 'string');
}

function asNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function asBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function asReadiness(value: unknown, fallback: ReadinessSpec): ReadinessSpec {
  const record = asRecord(value);
  const mode =
    record.mode === 'auto' ||
    record.mode === 'selector' ||
    record.mode === 'network' ||
    record.mode === 'url'
      ? record.mode
      : fallback.mode;
  const selector = typeof record.selector === 'string' && record.selector.trim()
    ? record.selector.trim()
    : undefined;
  return {
    mode,
    selector: selector ?? fallback.selector,
    timeout_ms: Math.max(0, asNumber(record.timeout_ms, fallback.timeout_ms)),
    settle_ms: Math.max(0, asNumber(record.settle_ms, fallback.settle_ms)),
  };
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function normalizeQuestion(raw: unknown): Question | undefined {
  const record = asRecord(raw);
  if (typeof record.id !== 'string' || typeof record.question !== 'string') {
    return undefined;
  }
  return {
    id: record.id,
    topic: typeof record.topic === 'string' ? record.topic : 'general',
    question: record.question,
    why: typeof record.why === 'string' ? record.why : undefined,
    options: asStringArray(record.options),
    default: typeof record.default === 'string' ? record.default : undefined,
    impact: typeof record.impact === 'string' ? record.impact : undefined,
    blocking: asBoolean(record.blocking, false),
    ask_at:
      record.ask_at === 'onboarding' || record.ask_at === 'task' || record.ask_at === 'resume'
        ? record.ask_at
        : 'task',
    answer: typeof record.answer === 'string' ? record.answer : undefined,
    source: typeof record.source === 'string' ? record.source : undefined,
    answered_at: typeof record.answered_at === 'string' ? record.answered_at : undefined,
    confirmed_by: typeof record.confirmed_by === 'string' ? record.confirmed_by : undefined,
    assumption: typeof record.assumption === 'string' ? record.assumption : undefined,
    created_at: typeof record.created_at === 'string' ? record.created_at : nowIso(),
  };
}

export function normalizeProject(raw: Record<string, unknown>): ProjectData {
  if (raw.schema !== PROJECT_SCHEMA) {
    throw configError(`project.yaml 的 schema 不是 ${PROJECT_SCHEMA}`, '请用 aitest init 创建项目，或手工修正 schema 字段');
  }
  const identity = asRecord(raw.identity);
  const name = typeof identity.name === 'string' ? identity.name : '';
  const createdAt =
    typeof identity.created_at === 'string' ? identity.created_at : nowIso();
  if (!name) {
    throw configError('project.yaml 缺少 identity.name');
  }
  const environments = Array.isArray(raw.environments)
    ? raw.environments.map((item) => {
        const env = asRecord(item);
        const baseUrl = typeof env.base_url === 'string' ? env.base_url : '';
        const built = baseUrl ? buildEnvironment(baseUrl, typeof env.id === 'string' ? env.id : undefined) : undefined;
        return {
          id: typeof env.id === 'string' ? env.id : 'default',
          base_url: baseUrl.replace(/\/+$/, ''),
          allowed_hosts: asStringArray(env.allowed_hosts, built?.allowed_hosts ?? []),
          tls: env.tls === 'ignore' ? ('ignore' as const) : ('default' as const),
        };
      })
    : [];

  const authRaw = asRecord(raw.auth);
  const selectorsRaw = asRecord(authRaw.selectors);
  const authDefaults = defaultAuth();
  const auth: AuthSpec = {
    enabled: asBoolean(authRaw.enabled, false),
    login_path: typeof authRaw.login_path === 'string' ? authRaw.login_path : authDefaults.login_path,
    selectors: {
      username:
        typeof selectorsRaw.username === 'string' ? selectorsRaw.username : authDefaults.selectors.username,
      password:
        typeof selectorsRaw.password === 'string' ? selectorsRaw.password : authDefaults.selectors.password,
      submit: typeof selectorsRaw.submit === 'string' ? selectorsRaw.submit : authDefaults.selectors.submit,
    },
    success_url_contains:
      typeof authRaw.success_url_contains === 'string' ? authRaw.success_url_contains : undefined,
    username_ref: typeof authRaw.username_ref === 'string' ? authRaw.username_ref : undefined,
    password_ref: typeof authRaw.password_ref === 'string' ? authRaw.password_ref : undefined,
    storage_state_dir:
      typeof authRaw.storage_state_dir === 'string'
        ? authRaw.storage_state_dir
        : authDefaults.storage_state_dir,
  };

  const policyRaw = asRecord(raw.policy);
  const policyDefaults = defaultPolicy();
  const policy: PolicySpec = {
    read_post_patterns: asStringArray(policyRaw.read_post_patterns, policyDefaults.read_post_patterns),
    auth_post_patterns: asStringArray(policyRaw.auth_post_patterns, policyDefaults.auth_post_patterns),
    session_patterns: asStringArray(policyRaw.session_patterns, policyDefaults.session_patterns ?? []),
    blocked_action_texts: asStringArray(
      policyRaw.blocked_action_texts,
      policyDefaults.blocked_action_texts,
    ),
    exclude_link_texts: asStringArray(policyRaw.exclude_link_texts, policyDefaults.exclude_link_texts),
  };
  // 加载期拒绝会把所有 POST 都放行的声明，避免只读承诺被一行配置静默取消。
  validatePostDeclarations(policy);

  const exploreRaw = asRecord(raw.explore);
  const exploreDefaults = defaultExplore();
  const rawMenuSelectors = asStringArray(exploreRaw.menu_selectors);
  const menuSelectors =
    rawMenuSelectors.length > 0
      ? rawMenuSelectors
      : typeof exploreRaw.menu_selector === 'string'
        ? [exploreRaw.menu_selector]
        : exploreDefaults.menu_selectors;
  const stateRuleRaw = asRecord(exploreRaw.state_rule);
  const stateRuleValue =
    stateRuleRaw.value === 'edit' || stateRuleRaw.value === 'view'
      ? stateRuleRaw.value
      : undefined;
  const stateRuleMapRaw = asRecord(stateRuleRaw.map);
  const stateRuleMap: Record<string, 'edit' | 'view'> = {};
  for (const [key, value] of Object.entries(stateRuleMapRaw)) {
    if (value === 'edit' || value === 'view') {
      stateRuleMap[key] = value;
    }
  }
  const stateRule: StateRule | undefined =
    Object.keys(stateRuleRaw).length > 0
      ? {
          url_regex:
            typeof stateRuleRaw.url_regex === 'string' ? stateRuleRaw.url_regex : undefined,
          value: stateRuleValue,
          selector:
            typeof stateRuleRaw.selector === 'string' ? stateRuleRaw.selector : undefined,
          map: Object.keys(stateRuleMap).length > 0 ? stateRuleMap : undefined,
        }
      : undefined;
  const explore: ExploreSpec = {
    menu_selector: menuSelectors.join(', '),
    menu_selectors: menuSelectors,
    hover_parent_selector:
      typeof exploreRaw.hover_parent_selector === 'string'
        ? exploreRaw.hover_parent_selector.trim()
        : exploreDefaults.hover_parent_selector,
    hover_probe_limit: Math.max(
      1,
      Math.floor(asNumber(exploreRaw.hover_probe_limit, exploreDefaults.hover_probe_limit ?? 8)),
    ),
    state_rule: stateRule,
    readiness: asReadiness(exploreRaw.readiness, exploreDefaults.readiness),
    max_pages: asNumber(exploreRaw.max_pages, exploreDefaults.max_pages),
    depth: asNumber(exploreRaw.depth, exploreDefaults.depth),
    budget_ms: asNumber(exploreRaw.budget_ms, exploreDefaults.budget_ms),
    screenshots: asBoolean(exploreRaw.screenshots, exploreDefaults.screenshots),
    allow_content_buttons: asBoolean(
      exploreRaw.allow_content_buttons,
      exploreDefaults.allow_content_buttons,
    ),
  };

  const browserRaw = asRecord(raw.browser);
  const browserChannel =
    browserRaw.channel === 'msedge' ||
    browserRaw.channel === 'chrome' ||
    browserRaw.channel === 'chromium' ||
    browserRaw.channel === 'auto'
      ? browserRaw.channel
      : 'auto';

  const scopeRaw = asRecord(raw.scope);
  const writeRaw = asRecord(raw.write_policy);
  const knowledgeRaw = asRecord(raw.knowledge);
  const questionsRaw = asRecord(raw.questions);
  const openQuestions = Array.isArray(questionsRaw.open)
    ? questionsRaw.open.map(normalizeQuestion).filter((item): item is Question => Boolean(item))
    : [];
  const answeredQuestions = Array.isArray(questionsRaw.answered)
    ? questionsRaw.answered.map(normalizeQuestion).filter((item): item is Question => Boolean(item))
    : [];

  const statusValue = raw.status;
  const allowedStates: ProjectState[] = ['new', 'needs_input', 'ready_readonly', 'ready_write', 'stale'];
  const status = allowedStates.includes(statusValue as ProjectState)
    ? (statusValue as ProjectState)
    : environments.length > 0
      ? 'ready_readonly'
      : 'needs_input';

  const writeStatus =
    writeRaw.status === 'approved' || writeRaw.status === 'pending_authorization'
      ? writeRaw.status
      : 'denied';
  const writeWindowRaw = asRecord(writeRaw.window);
  const windowFrom = typeof writeWindowRaw.from === 'string' ? writeWindowRaw.from : undefined;
  const windowTo = typeof writeWindowRaw.to === 'string' ? writeWindowRaw.to : undefined;
  const writeWindow =
    windowFrom || windowTo ? { from: windowFrom, to: windowTo } : undefined;
  const maxWrites = asNumber(writeRaw.max_writes_per_run, 10);

  const entryCounts: Record<string, number> = {};
  const rawCounts = asRecord(knowledgeRaw.entry_counts);
  for (const [key, value] of Object.entries(rawCounts)) {
    if (typeof value === 'number') {
      entryCounts[key] = value;
    }
  }

  return {
    schema: PROJECT_SCHEMA,
    identity: {
      id:
        typeof identity.id === 'string' && identity.id.trim().length > 0
          ? identity.id
          : makeProjectId(name, createdAt),
      name,
      description: typeof identity.description === 'string' ? identity.description : '',
      created_at: createdAt,
    },
    status,
    environments,
    auth,
    policy,
    explore,
    browser: { channel: browserChannel },
    scope: {
      modules: asStringArray(scopeRaw.modules),
      out_of_scope: asStringArray(scopeRaw.out_of_scope),
    },
    sources: asStringArray(raw.sources),
    network: normalizeNetwork(raw.network),
    write_policy: {
      status: writeStatus,
      allowed_ops: asStringArray(writeRaw.allowed_ops),
      allowed_environments: asStringArray(writeRaw.allowed_environments),
      allowed_scopes: asStringArray(writeRaw.allowed_scopes),
      window: writeWindow,
      approval_ref:
        typeof writeRaw.approval_ref === 'string' && writeRaw.approval_ref.trim().length > 0
          ? writeRaw.approval_ref
          : undefined,
      rollback:
        writeRaw.rollback === 'manual' || writeRaw.rollback === 'none'
          ? writeRaw.rollback
          : 'auto',
      forbidden_ops: asStringArray(writeRaw.forbidden_ops),
      max_writes_per_run:
        Number.isSafeInteger(maxWrites) && maxWrites >= 0 ? maxWrites : 10,
      allow_irreversible: asBoolean(writeRaw.allow_irreversible, false),
      note: typeof writeRaw.note === 'string' ? writeRaw.note : undefined,
    },
    knowledge: {
      last_sync: typeof knowledgeRaw.last_sync === 'string' ? knowledgeRaw.last_sync : undefined,
      entry_counts: entryCounts,
    },
    questions: { open: openQuestions, answered: answeredQuestions },
    created_at: typeof raw.created_at === 'string' ? raw.created_at : nowIso(),
    updated_at: typeof raw.updated_at === 'string' ? raw.updated_at : nowIso(),
  };
}

export function loadProject(dir: string): LoadedProject {
  const file = path.join(path.resolve(dir), PROJECT_FILE);
  if (!fs.existsSync(file)) {
    throw notFoundError(`目录中没有 project.yaml：${path.resolve(dir)}`, '请先执行 aitest init <name> 创建项目');
  }
  let parsed: unknown;
  try {
    parsed = YAML.parse(readTextFile(file));
  } catch (error) {
    throw configError(`project.yaml 无法解析：${file}`, (error as Error).message);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw configError(`project.yaml 内容为空或格式不正确：${file}`);
  }
  const raw = parsed as Record<string, unknown>;
  const rawIdentity = asRecord(raw.identity);
  const hadId =
    typeof rawIdentity.id === 'string' && rawIdentity.id.trim().length > 0;
  const project: LoadedProject = {
    dir: path.resolve(dir),
    file,
    data: normalizeProject(raw),
  };
  if (!hadId) {
    writeTextFile(project.file, YAML.stringify(project.data, { lineWidth: 0 }));
  }
  return project;
}

export function saveProject(project: LoadedProject): void {
  project.data.updated_at = nowIso();
  ensureDir(project.dir);
  writeTextFile(project.file, YAML.stringify(project.data, { lineWidth: 0 }));
}

export interface ResolveProjectInput {
  cwd: string;
  home: string;
  projectOption?: string;
}

export function resolveProject(input: ResolveProjectInput): LoadedProject {
  const { cwd, home, projectOption } = input;
  if (projectOption) {
    const asPath = path.resolve(cwd, projectOption);
    if (exists(path.join(asPath, PROJECT_FILE))) {
      return loadProject(asPath);
    }
    const entry = new RegistryStore(home).findByName(projectOption);
    if (!entry) {
      throw notFoundError(
        `找不到项目：${projectOption}`,
        '传入项目目录路径，或执行 aitest project list 查看已登记项目',
      );
    }
    return loadProject(entry.path);
  }
  const root = findProjectRoot(cwd);
  if (root) {
    return loadProject(root);
  }
  const current = new RegistryStore(home).getCurrent();
  if (current && exists(path.join(current.path, PROJECT_FILE))) {
    return loadProject(current.path);
  }
  throw notFoundError(
    '当前目录不在 aitest 项目内，也没有已选项目',
    '执行 aitest init <name> 创建项目，或执行 aitest project use <name> 选择项目',
  );
}

export function primaryEnvironment(project: LoadedProject): EnvironmentSpec | undefined {
  return project.data.environments[0];
}

export function requireEnvironment(project: LoadedProject): EnvironmentSpec {
  const environment = primaryEnvironment(project);
  if (!environment || !environment.base_url) {
    throw configError(
      '项目尚未配置被测系统地址',
      '执行 aitest ask 查看待确认问题，或编辑 project.yaml 的 environments[0].base_url',
    );
  }
  let parsed: URL;
  try {
    parsed = new URL(environment.base_url);
  } catch {
    throw configError(
      `项目环境地址不是合法的 URL：${environment.base_url}`,
      '修正 project.yaml 的 environments[0].base_url（必须是 http/https 完整地址）。',
    );
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw configError(
      `项目环境地址只支持 http/https：${environment.base_url}`,
      '修正 project.yaml 的 environments[0].base_url。',
    );
  }
  return environment;
}


function validateEnvironmentSpec(environment: EnvironmentSpec): EnvironmentSpec {
  if (!environment.base_url) {
    throw configError(
      '项目尚未配置被测系统地址',
      '执行 aitest ask 查看待确认问题，或编辑 project.yaml 的 environments[].base_url',
    );
  }
  let parsed: URL;
  try {
    parsed = new URL(environment.base_url);
  } catch {
    throw configError(
      `项目环境地址不是合法的 URL：${environment.base_url}`,
      '修正 project.yaml 的 environments[].base_url（必须是 http/https 完整地址）。',
    );
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw configError(
      `项目环境地址只支持 http/https：${environment.base_url}`,
      '修正 project.yaml 的 environments[].base_url。',
    );
  }
  return environment;
}

function firstBundleEnvironment(bundle: InputBundle | undefined): Record<string, unknown> | undefined {
  if (!bundle) {
    return undefined;
  }
  const target = (bundle as { target?: unknown }).target;
  if (!target || typeof target !== 'object' || Array.isArray(target)) {
    return undefined;
  }
  const environments = (target as { environments?: unknown }).environments;
  if (!Array.isArray(environments)) {
    return undefined;
  }
  const first = environments.find(
    (item) => item && typeof item === 'object' && !Array.isArray(item),
  );
  return first as Record<string, unknown> | undefined;
}

/**
 * 解析项目执行环境 id：优先按 InputBundle 首个目标的 id / base_url 在项目环境中唯一匹配；
 * 无匹配且项目仅一个环境时取该环境；仍无法唯一确定则报 CONFIG/validation_failed。
 */
export function resolveEnvironmentId(project: LoadedProject, bundle?: InputBundle): string {
  const environments = project.data.environments ?? [];
  const first = firstBundleEnvironment(bundle);
  if (first) {
    const id = typeof first.id === 'string' ? first.id.trim() : '';
    const baseUrl = typeof first.base_url === 'string' ? first.base_url.trim().replace(/\/+$/, '') : '';
    const matches = environments.filter(
      (env) =>
        (id !== '' && env.id === id) ||
        (baseUrl !== '' && env.base_url.trim().replace(/\/+$/, '') === baseUrl),
    );
    const ids = [...new Set(matches.map((env) => env.id))];
    if (ids.length === 1) {
      return ids[0]!;
    }
    if (ids.length > 1) {
      throw new V1Error('CONFIG', `项目环境无法唯一解析：匹配到 ${ids.join('、')}`, {
        reasonCode: 'validation_failed',
        hint: '在 InputBundle.target.environments[0] 显式给出项目环境 id 或 base_url',
        details: { matched_environment_ids: ids },
      });
    }
  }
  if (environments.length === 1) {
    return environments[0]!.id;
  }
  if (environments.length === 0) {
    if (first) {
      const id = typeof first.id === 'string' ? first.id.trim() : '';
      if (id !== '') {
        return id;
      }
    }
    throw new V1Error('CONFIG', '项目尚未配置执行环境', {
      reasonCode: 'validation_failed',
      hint: '在 project.yaml 的 environments[] 配置项目执行环境',
    });
  }
  throw new V1Error('CONFIG', '项目存在多个环境且无法从 InputBundle 唯一匹配执行环境', {
    reasonCode: 'validation_failed',
    hint: '在 InputBundle.target.environments[0] 给出与项目环境一致的 id 或 base_url',
    details: { environment_ids: environments.map((env) => env.id) },
  });
}

/** 按 resolveEnvironmentId 的结果返回对应的项目执行环境定义。 */
export function resolveEnvironmentSpec(project: LoadedProject, bundle?: InputBundle): EnvironmentSpec {
  const environments = project.data.environments ?? [];
  if (!bundle) {
    const environment = environments[0];
    if (!environment) {
      throw configError(
        '项目尚未配置被测系统地址',
        '执行 aitest ask 查看待确认问题，或编辑 project.yaml 的 environments[0].base_url',
      );
    }
    return validateEnvironmentSpec(environment);
  }
  const id = resolveEnvironmentId(project, bundle);
  const matched = environments.find((env) => env.id === id);
  if (!matched) {
    throw configError(`项目未配置执行环境：${id}`, '修正 project.yaml 的 environments[]');
  }
  return validateEnvironmentSpec(matched);
}

export function allowedHosts(project: LoadedProject): string[] {
  const hosts = new Set<string>();
  for (const environment of project.data.environments) {
    for (const host of environment.allowed_hosts) {
      hosts.add(host);
    }
    if (environment.base_url) {
      try {
        hosts.add(new URL(environment.base_url).hostname);
      } catch {
        // 非法地址在 normalizeProject 时已处理，这里忽略。
      }
    }
  }
  return [...hosts];
}

export function projectQuestionSummary(project: LoadedProject): {
  open: Question[];
  answered: number;
} {
  return {
    open: project.data.questions.open,
    answered: project.data.questions.answered.length,
  };
}