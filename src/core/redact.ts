import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const SENSITIVE_KEYS = new Set([
  'token',
  'access_token',
  'id_token',
  'refresh_token',
  'session',
  'sessionid',
  'session_id',
  'password',
  'passwd',
  'pwd',
  'key',
  'apikey',
  'api_key',
  'ticket',
  'secret',
  'auth',
  'authorization',
  'cookie',
  'code',
  'username',
  'user',
  'par',
  'samlrequest',
  'samlresponse',
  'sigalg',
  'signature',
]);

/**
 * 响应体/审计对象按键脱敏时使用的集合：仅排除 `code`（多为业务/状态码）。
 * `key` 按 API Key 处理一并脱敏；URL 与 json_path 侧继续覆盖 `code`。
 * SAML 票据与签名参数同时覆盖对象键，避免接口把查询参数原样回显到响应体。
 */
const SENSITIVE_NORMALIZED_KEYS = new Set([...SENSITIVE_KEYS].map((item) => normalizeKeyName(item)));

/**
 * URL 查询参数在通用敏感键之外再覆盖 OAuth `state`：跳转地址里的一过性状态码可被重放。
 * 其余账号与 SAML 参数已属通用敏感键，相对地址、文本查询串与响应体写法一致。
 */
const SENSITIVE_URL_KEYS = new Set([...SENSITIVE_KEYS, 'state']);

const SENSITIVE_URL_NORMALIZED_KEYS = new Set(
  [...SENSITIVE_URL_KEYS].map((item) => normalizeKeyName(item)),
);

const SENSITIVE_VALUE_KEYS = new Set(
  [...SENSITIVE_NORMALIZED_KEYS].filter((item) => item !== 'code'),
);

const SENSITIVE_SUFFIX =
  /(token|secret|password|passwd|pwd|ticket|session|cookie|authorization|apikey|accesskey|secretkey|privatekey|authkey)$/;

/** 账号类键：脱敏后仍需区分不同账号，因此落为稳定 token 而不是统一掩码。 */
const ACCOUNT_NORMALIZED_KEYS = new Set(['username', 'user']);

const ACCOUNT_TOKEN_PATTERN = /^u_[0-9a-f]{8}$/;

let cachedSalt: string | undefined;

/**
 * 账号 token 的盐：优先取环境变量，其次读写用户级配置目录中的盐文件（权限 0600）。
 * 盐只存在于用户环境，不写入项目目录、运行产物或日志，避免产物自身可反推账号。
 */
export function redactionSalt(): string {
  if (cachedSalt !== undefined) {
    return cachedSalt;
  }
  const fromEnv = process.env.AITEST_REDACT_SALT?.trim();
  if (fromEnv) {
    cachedSalt = fromEnv;
    return cachedSalt;
  }
  const home = process.env.AITEST_HOME?.trim() || path.join(os.homedir(), '.aitest');
  const file = path.join(home, '.redact-salt');
  try {
    const existing = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim() : '';
    if (existing.length > 0) {
      cachedSalt = existing;
      return cachedSalt;
    }
    const created = randomBytes(16).toString('hex');
    fs.mkdirSync(home, { recursive: true });
    try {
      fs.writeFileSync(file, created, { mode: 0o600, flag: 'wx' });
    } catch {
      // 并发进程已创建：读取对方写入的盐，保持同一环境内 token 一致。
    }
    const stored = fs.readFileSync(file, 'utf8').trim();
    cachedSalt = stored.length > 0 ? stored : created;
    return cachedSalt;
  } catch {
    // 无写权限等情况下退化为进程内盐：不影响本次运行内的产物一致性。
    cachedSalt = randomBytes(16).toString('hex');
    return cachedSalt;
  }
}

/**
 * 账号值的稳定不可逆 token：加盐摘要，同一账号在任何落盘路径上得到相同结果，
 * 已生成的 token 原样保留；口令等其余敏感值仍统一为 `***`。
 */
export function accountToken(rawValue: string): string {
  if (ACCOUNT_TOKEN_PATTERN.test(rawValue)) {
    return rawValue;
  }
  const digest = createHash('sha256')
    .update(`${redactionSalt()}:${rawValue}`, 'utf8')
    .digest('hex');
  return `u_${digest.slice(0, 8)}`;
}

function maskByKey(rawKey: string, rawValue: string): string {
  if (!ACCOUNT_NORMALIZED_KEYS.has(normalizeKeyName(rawKey))) {
    return '***';
  }
  // 已脱敏的值（非标量账号字段落成的统一掩码）重复处理时保持不变。
  return rawValue === '***' ? '***' : accountToken(rawValue);
}

/** URL 与表单文本里的值可能被百分号编码，先解码再取 token，保证与对象键路径一致。 */
function decodeAccountValue(rawValue: string): string {
  try {
    return decodeURIComponent(rawValue);
  } catch {
    return rawValue;
  }
}

/** 键名归一化：URL 解码 + NFKC + 小写 + 去除非字母数字字符。 */
export function normalizeKeyName(rawKey: string): string {
  let key = rawKey;
  try {
    key = decodeURIComponent(rawKey);
  } catch {
    key = rawKey;
  }
  return key
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');
}

export function isSensitiveKey(rawKey: string): boolean {
  const normalized = normalizeKeyName(rawKey);
  return SENSITIVE_NORMALIZED_KEYS.has(normalized) || SENSITIVE_SUFFIX.test(normalized);
}

/** URL/查询串的敏感参数判定：在对象键规则之外再覆盖账号、SAML 票据与 OAuth state。 */
export function isSensitiveUrlKey(rawKey: string): boolean {
  const normalized = normalizeKeyName(rawKey);
  return SENSITIVE_URL_NORMALIZED_KEYS.has(normalized) || SENSITIVE_SUFFIX.test(normalized);
}

function isSensitiveValueKey(rawKey: string): boolean {
  const normalized = normalizeKeyName(rawKey);
  return SENSITIVE_VALUE_KEYS.has(normalized) || SENSITIVE_SUFFIX.test(normalized);
}

/** 取 JSON 路径最后一段的键名，用于判断回读值本身是否敏感。 */
export function isSensitiveJsonPath(jsonPath: string | undefined): boolean {
  if (!jsonPath) {
    return false;
  }
  const segments = jsonPath
    .split('.')
    .map((segment) => segment.replace(/\[[^\]]*\]/g, '').trim())
    .filter((segment) => segment.length > 0);
  const last = segments[segments.length - 1];
  return last !== undefined && isSensitiveKey(last);
}

/**
 * 查询串与表单文本共用的键值脱敏：键可出现在地址分隔符后，也可出现在文本开头或标点之后
 * （错误消息常用中文冒号直接衔接键名）。值得注意的引号键由 `redactJsonFields` 处理，此处跳过。
 */
function redactQueryText(text: string): string {
  return text.replace(
    /(^|[^A-Za-z0-9_])([^=&#\s"'?/:]+)=([^&#\s,;:"'<>()[\]{}。、]*)/g,
    (match, separator: string, key: string, value: string) =>
      isSensitiveUrlKey(key)
        ? `${separator}${key}=${maskByKey(key, decodeAccountValue(value))}`
        : match,
  );
}

export function redactUrl(raw: string): string {
  if (!raw) {
    return raw;
  }
  try {
    const url = new URL(raw);
    let changed = false;
    for (const key of [...url.searchParams.keys()]) {
      if (isSensitiveUrlKey(key)) {
        url.searchParams.set(key, maskByKey(key, url.searchParams.get(key) ?? ''));
        changed = true;
      }
    }
    if (url.password) {
      url.password = '***';
      changed = true;
    }
    if (url.hash) {
      const redactedHash = redactQueryText(url.hash);
      if (redactedHash !== url.hash) {
        url.hash = redactedHash;
        changed = true;
      }
    }
    return changed ? url.toString() : raw;
  } catch {
    return redactQueryText(raw);
  }
}

export function redactUrlInText(text: string): string {
  return redactQueryText(
    text.replace(/https?:\/\/[^\s)"'`<>|]+/g, (match) => redactUrl(match)),
  );
}

/** 非法或截断 JSON 的字段兜底：按“引号键 + 冒号”配对识别并脱敏敏感值。 */
const JSON_FIELD_TEXT = /("(?:[^"\\]|\\.)*")(\s*:\s*)("(?:[^"\\]|\\.)*"|[^,}\][{\s":]+)/g;

/** 取 JSON 字段的字面值：优先解析引号字符串，解析失败时退化为去引号文本。 */
function jsonFieldValue(rawValue: string): string {
  const trimmed = rawValue.trim();
  if (!trimmed.startsWith('"')) {
    return trimmed;
  }
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (typeof parsed === 'string') {
      return parsed;
    }
  } catch {
    // 截断或转义不完整时按去引号文本处理。
  }
  return trimmed.replace(/^"/, '').replace(/"$/, '');
}

function redactJsonFields(text: string): string {
  return text.replace(
    JSON_FIELD_TEXT,
    (match: string, quotedKey: string, separator: string, rawValue: string) => {
      let key = quotedKey.slice(1, -1);
      try {
        key = JSON.parse(quotedKey) as string;
      } catch {
        // 保持原始引号内文本。
      }
      if (!isSensitiveValueKey(key)) {
        return match;
      }
      return `${quotedKey}${separator}"${maskByKey(key, jsonFieldValue(rawValue))}"`;
    },
  );
}

/** Cookie 头按“值脱敏、保留键名”处理：Playwright 调用日志会把整个请求头带进错误消息。 */
const COOKIE_HEADER = /\b((?:set-)?cookie)\b([ \t]*:[ \t]*)([^\r\n]*)/gi;

export function redactCookieHeaderValues(text: string): string {
  return text.replace(
    COOKIE_HEADER,
    (match: string, name: string, separator: string, rawValue: string) => {
      if (!rawValue.includes('=')) {
        return match;
      }
      const masked = rawValue
        .split(';')
        .map((part) => {
          const equals = part.indexOf('=');
          if (equals < 0) {
            return part;
          }
          const key = part.slice(0, equals);
          return key.trim().length > 0 ? `${key}=***` : part;
        })
        .join(';');
      return `${name}${separator}${masked}`;
    },
  );
}

/** 证据包对普通文本文件的兜底脱敏：键值、JSON 片段、URL 与 Cookie 头统一处理。 */
export function redactEvidenceText(text: string): string {
  return redactCookieHeaderValues(redactUrlInText(redactJsonFields(text)));
}

function redactText(text: string): string {
  const trimmed = text.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      return JSON.stringify(redactDeep(JSON.parse(trimmed)));
    } catch {
      // 不是完整 JSON（例如被截断的预览）：按键名兜底，再处理 cookie 头与 URL。
      return redactCookieHeaderValues(redactUrlInText(redactJsonFields(text)));
    }
  }
  // 普通文本（例如错误消息）里可能夹带 JSON 片段、cookie 头或表单键值，一并按键兜底。
  return redactCookieHeaderValues(redactUrlInText(redactJsonFields(text)));
}

/** 先按键脱敏再截断，保留前 300 字符的诊断价值。 */
export function previewSafe(value: unknown, limit = 300): string {
  const redacted = redactDeep(value);
  const text = typeof redacted === 'string' ? redacted : JSON.stringify(redacted);
  if (text === undefined) {
    return '';
  }
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
}

/**
 * 按键脱敏：对象键命中敏感词时把值置为掩码（账号类为稳定 token，其余为 `***`）；
 * 字符串若是 JSON 文本则先解析再按键脱敏，解析失败按 URL/查询参数规则处理。
 * 用于审计、运行结果等落盘前的内容。
 */
export function redactDeep<T>(value: T): T {
  if (typeof value === 'string') {
    return redactText(value) as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactDeep(item)) as T;
  }
  if (value && typeof value === 'object') {
    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (isSensitiveValueKey(key)) {
        result[key] = maskObjectValue(key, item);
        continue;
      }
      result[key] = redactDeep(item);
    }
    return result as T;
  }
  return value;
}

/** 对象键的掩码：账号键按标量取 token，非标量无法稳定区分时退回统一掩码。 */
function maskObjectValue(rawKey: string, item: unknown): unknown {
  const isAccount = ACCOUNT_NORMALIZED_KEYS.has(normalizeKeyName(rawKey));
  if (!isAccount) {
    return '***';
  }
  if (typeof item === 'string') {
    return maskByKey(rawKey, item);
  }
  if (typeof item === 'number' || typeof item === 'bigint') {
    return accountToken(String(item));
  }
  return '***';
}