import YAML from 'yaml';

import { V1Error } from '../../contracts/errors.js';
import type {
  AdapterOutcome,
  InputAdapter,
  IntakeAdapterContext,
  IntakeAuthSpec,
  IntakeMaterialInput,
  IntakeResetSpec,
} from '../types.js';
import { makeGap } from '../gaps.js';
import { assertSafeEndpointValue, unsafeUrlReason, validateCredentialRefs } from '../credentials.js';
import { readTextSource, truncateText } from './source.js';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseKeyValueLines(text: string): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith('#')) {
      continue;
    }
    const match = /^([A-Za-z0-9_.-]+)\s*[:=]\s*(.*)$/.exec(line);
    if (!match?.[1]) {
      continue;
    }
    const key = match[1].trim();
    const rawValue = (match[2] ?? '').trim().replace(/^['"]|['"]$/g, '');
    let value: unknown = rawValue;
    if (/^-?\d+$/.test(rawValue)) {
      value = Number(rawValue);
    } else if (rawValue === 'true' || rawValue === 'false') {
      value = rawValue === 'true';
    }
    const parts = key.split('.').filter((part) => part.length > 0);
    let cursor: Record<string, unknown> = result;
    for (let index = 0; index < parts.length - 1; index += 1) {
      const part = parts[index] as string;
      const next = cursor[part];
      if (!isRecord(next)) {
        cursor[part] = {};
      }
      cursor = cursor[part] as Record<string, unknown>;
    }
    const leaf = parts[parts.length - 1];
    if (leaf !== undefined) {
      cursor[leaf] = value;
    }
  }
  return result;
}

function parseEnvContent(content: string): Record<string, unknown> {
  const trimmed = content.trim();
  if (trimmed.startsWith('{')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (isRecord(parsed)) {
        return parsed;
      }
    } catch {
      // 落回逐行解析
    }
  }
  if (/^[A-Za-z0-9_.-]+\s*[:=]/m.test(trimmed) || trimmed.startsWith('environment:')) {
    try {
      const parsed: unknown = YAML.parse(trimmed);
      if (isRecord(parsed)) {
        return parsed;
      }
    } catch {
      // 落回逐行解析
    }
  }
  return parseKeyValueLines(content);
}

function toHostList(value: unknown): string[] | undefined {
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0).map((item) => item.trim());
  }
  if (typeof value === 'string') {
    const parts = value.split(/[,\s]+/).map((item) => item.trim()).filter((item) => item.length > 0);
    return parts;
  }
  return undefined;
}

function normalizeEntryPoints(value: unknown): Array<{ role?: string; url: string }> {
  if (!Array.isArray(value)) {
    return [];
  }
  const points: Array<{ role?: string; url: string }> = [];
  for (const item of value) {
    if (typeof item === 'string' && item.trim().length > 0) {
      points.push({ url: item.trim() });
    } else if (isRecord(item) && typeof item.url === 'string' && item.url.trim().length > 0) {
      points.push(
        typeof item.role === 'string' && item.role.trim().length > 0
          ? { role: item.role.trim(), url: item.url.trim() }
          : { url: item.url.trim() },
      );
    }
  }
  return points;
}

function normalizeAuth(
  rawEnv: Record<string, unknown>,
  fieldPrefix: string,
  gaps: AdapterOutcome['gaps'],
): IntakeAuthSpec | undefined {
  const nested = isRecord(rawEnv.auth) ? rawEnv.auth : {};
  const enabledRaw = nested.enabled ?? rawEnv.auth_enabled;
  const loginPath = nested.login_path ?? rawEnv.login_path;
  const successContains = nested.success_url_contains ?? rawEnv.success_url_contains;
  const refsRaw =
    nested.credential_refs ??
    (rawEnv.username_ref !== undefined || rawEnv.password_ref !== undefined
      ? { username: rawEnv.username_ref, password: rawEnv.password_ref }
      : undefined);
  if (refsRaw !== undefined) {
    if (!isRecord(refsRaw)) {
      gaps.push(
        makeGap(
          'env_note_invalid',
          'degrading',
          'environment',
          `${fieldPrefix}.auth.credential_refs 必须是对象`,
          '认证凭据引用被忽略',
        ),
      );
    } else {
      validateCredentialRefs(
        { username: refsRaw.username, password: refsRaw.password },
        `${fieldPrefix}.auth.credential_refs`,
      );
    }
  }
  const credentialRefs = isRecord(refsRaw)
    ? {
        ...(refsRaw.username !== undefined && refsRaw.username !== null ? { username: String(refsRaw.username) } : {}),
        ...(refsRaw.password !== undefined && refsRaw.password !== null ? { password: String(refsRaw.password) } : {}),
      }
    : undefined;
  const hasAny =
    enabledRaw !== undefined ||
    loginPath !== undefined ||
    successContains !== undefined ||
    (credentialRefs !== undefined && Object.keys(credentialRefs).length > 0);
  if (!hasAny) {
    return undefined;
  }
  const auth: IntakeAuthSpec = {};
  if (typeof enabledRaw === 'boolean') {
    auth.enabled = enabledRaw;
  } else {
    auth.enabled = loginPath !== undefined || (credentialRefs !== undefined && Object.keys(credentialRefs).length > 0);
  }
  if (typeof loginPath === 'string' && loginPath.trim().length > 0) {
    auth.login_path = loginPath.trim();
  }
  if (typeof successContains === 'string' && successContains.trim().length > 0) {
    auth.success_url_contains = successContains.trim();
  }
  if (credentialRefs !== undefined && Object.keys(credentialRefs).length > 0) {
    auth.credential_refs = credentialRefs;
  }
  return auth;
}

function normalizeReset(rawEnv: Record<string, unknown>, gaps: AdapterOutcome['gaps']): IntakeResetSpec | undefined {
  const nested = isRecord(rawEnv.reset) ? rawEnv.reset : {};
  const modeRaw = nested.mode ?? rawEnv.reset_mode;
  const refRaw = nested.ref ?? rawEnv.reset_ref;
  if (modeRaw === undefined && refRaw === undefined) {
    return undefined;
  }
  const reset: IntakeResetSpec = {};
  if (modeRaw !== undefined) {
    if (modeRaw === 'script' || modeRaw === 'manual' || modeRaw === 'none') {
      reset.mode = modeRaw;
    } else {
      gaps.push(
        makeGap(
          'env_note_invalid',
          'degrading',
          'environment',
          `环境重置模式不合法：${String(modeRaw)}`,
          '重置配置被忽略',
        ),
      );
    }
  }
  if (typeof refRaw === 'string' && refRaw.trim().length > 0) {
    reset.ref = refRaw.trim();
  }
  return Object.keys(reset).length > 0 ? reset : undefined;
}

export class EnvNoteAdapter implements InputAdapter {
  readonly kind = 'env-note';

  accepts(input: IntakeMaterialInput): boolean {
    return input.kind === 'env_note';
  }

  normalize(input: IntakeMaterialInput, ctx: IntakeAdapterContext): AdapterOutcome {
    const read = readTextSource(input, ctx);
    if (!read.ok) {
      return {
        adapter: this.kind,
        title: input.title,
        extracted: { status: 'degraded', summary: read.message },
        gaps: [
          makeGap('material_unreadable', 'degrading', 'environment', read.message, '环境说明被跳过', {
            needed_from: input.source.locator,
          }),
        ],
        notes: input.notes,
      };
    }
    const parsed = parseEnvContent(read.text);
    const rawEnv = isRecord(parsed.environment) ? parsed.environment : parsed;
    const gaps: AdapterOutcome['gaps'] = [];
    const baseUrlRaw = rawEnv.base_url;
    const baseUrl = typeof baseUrlRaw === 'string' ? baseUrlRaw.trim() : '';
    let baseUrlValid = false;
    if (baseUrl.length > 0) {
      try {
        const parsedUrl = new URL(baseUrl);
        baseUrlValid = parsedUrl.protocol === 'http:' || parsedUrl.protocol === 'https:';
      } catch {
        baseUrlValid = false;
      }
    }
    if (baseUrlValid) {
      const reason = unsafeUrlReason(baseUrl);
      if (reason !== undefined) {
        throw new V1Error('INPUT_INVALID', `环境说明中的 base_url 不得包含凭据（${reason}）`, {
          reasonCode: 'validation_failed',
          details: { field: 'environment.base_url' },
        });
      }
    }
    if (baseUrl.length > 0 && !baseUrlValid) {
      gaps.push(
        makeGap(
          'env_note_invalid',
          'degrading',
          'environment',
          '环境说明中的 base_url 不合法（仅支持 http/https）',
          '该环境说明被忽略，环境需由任务方单独提供',
        ),
      );
    }
    if (baseUrl.length === 0 || !baseUrlValid) {
      if (baseUrl.length === 0) {
        gaps.push(
          makeGap(
            'env_note_incomplete',
            'degrading',
            'environment',
            '环境说明缺少 base_url',
            '无法从环境说明建立目标环境，需任务方补充入口地址',
            { needed_from: input.source.locator },
          ),
        );
      }
      return {
        adapter: this.kind,
        title: input.title,
        extracted: { status: 'degraded', summary: gaps[gaps.length - 1]?.message ?? '环境说明无效' },
        gaps,
        notes: input.notes,
      };
    }

    const idRaw = rawEnv.id ?? rawEnv.environment_id;
    const hostsInput = toHostList(rawEnv.allowed_hosts);
    const hosts = hostsInput !== undefined && hostsInput.length > 0 ? hostsInput : [new URL(baseUrl).hostname];
    const auth = normalizeAuth(rawEnv, 'environment', gaps);
    const reset = normalizeReset(rawEnv, gaps);
    if (auth?.login_path !== undefined) {
      assertSafeEndpointValue(auth.login_path, 'environment.auth.login_path');
    }
    if (auth?.success_url_contains !== undefined) {
      assertSafeEndpointValue(auth.success_url_contains, 'environment.auth.success_url_contains');
    }
    if (reset?.ref !== undefined) {
      assertSafeEndpointValue(reset.ref, 'environment.reset.ref');
    }
    const environment = {
      ...(typeof idRaw === 'string' && idRaw.trim().length > 0 ? { id: idRaw.trim() } : {}),
      base_url: baseUrl,
      allowed_hosts: hosts,
      ...(auth !== undefined ? { auth } : {}),
      ...(reset !== undefined ? { reset } : {}),
    };
    const entryPoints = normalizeEntryPoints(rawEnv.entry_points ?? parsed.entry_points);
    entryPoints.forEach((point, index) => {
      const reason = unsafeUrlReason(point.url, 'http://placeholder.local');
      if (reason !== undefined) {
        throw new V1Error('INPUT_INVALID', `环境说明中的入口 URL 不得包含凭据（${reason}）`, {
          reasonCode: 'validation_failed',
          details: { field: `environment.entry_points[${index}].url` },
        });
      }
    });
    const summary = `环境说明：base_url=${baseUrl}${entryPoints.length > 0 ? `，入口 ${entryPoints.length} 个` : ''}`;
    return {
      adapter: this.kind,
      title: input.title ?? '环境说明',
      extracted: { status: 'ok', text: read.text, summary: truncateText(summary, 200) },
      content: read.text,
      contentExtension: '.txt',
      gaps,
      environment,
      ...(entryPoints.length > 0 ? { entry_points: entryPoints } : {}),
      notes: input.notes,
    };
  }
}
