import path from 'node:path';

import { redactDeep } from '../core/redact.js';
import { ensureDir, nowIso, safeSegment, writeJsonFile } from '../core/fsx.js';
import type { BrainValidationError } from './validator.js';
import type { BrainBackend, BrainRequest, BrainTask } from '../contracts/types.js';

export interface BrainCallErrorMeta {
  code: string;
  reason_code: string | null;
  message: string;
  retryable: boolean;
}

export interface BrainCallMeta {
  request_id: string;
  task: BrainTask;
  backend: BrainBackend;
  model: string | null;
  agent_id: string | null;
  prompt_version: string;
  prompt_sha256: string;
  attempt: number;
  latency_ms: number;
  tokens: number | null;
  tokens_estimated: boolean;
  usage: Record<string, unknown> | null;
  validation: { passed: boolean; errors: BrainValidationError[] };
  status: string | null;
  error: BrainCallErrorMeta | null;
  http_status: number | null;
  correlation_id: string | null;
  idempotency_key: string | null;
  recorded_at: string;
}

export interface BrainCallRecord {
  request: BrainRequest;
  response: unknown;
  raw_text: string | null;
  meta: BrainCallMeta;
}

export interface BrainCallRecorder {
  record(entry: BrainCallRecord): void;
}

export class MemoryBrainCallRecorder implements BrainCallRecorder {
  readonly records: BrainCallRecord[] = [];

  record(entry: BrainCallRecord): void {
    this.records.push(entry);
  }
}

const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

const EMAIL_PATTERN = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const PRIVATE_IP_PATTERN =
  /\b(?:10\.\d{1,3}|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}\b/g;

function scrubText(value: string): string {
  return value.replace(EMAIL_PATTERN, '[redacted-email]').replace(PRIVATE_IP_PATTERN, '[redacted-ip]');
}

function scrubValue(value: unknown): unknown {
  const redacted = redactDeep(value);
  if (typeof redacted === 'string') {
    return scrubText(redacted);
  }
  if (Array.isArray(redacted)) {
    return redacted.map((item) => scrubValue(item));
  }
  if (typeof redacted === 'object' && redacted !== null) {
    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(redacted as Record<string, unknown>)) {
      result[key] = scrubValue(item);
    }
    return result;
  }
  return redacted;
}

/** 将每次 Brain 调用的请求、响应与元数据脱敏后落盘到任务目录。 */
export class FileBrainCallRecorder implements BrainCallRecorder {
  readonly callsDir: string;

  constructor(options: { taskDir: string }) {
    this.callsDir = path.join(options.taskDir, 'brain', 'calls');
  }

  record(entry: BrainCallRecord): void {
    ensureDir(this.callsDir);
    const rawId = entry.meta.request_id;
    const base = SAFE_ID.test(rawId)
      ? rawId
      : safeSegment(rawId).replace(/\.+/g, '_');
    const requestPayload = scrubValue({
      ...entry.request,
      schema: entry.request.schema,
    });
    const responsePayload =
      entry.response !== null && entry.response !== undefined
        ? scrubValue(entry.response)
        : scrubValue({
            error: entry.meta.error,
            raw_text: entry.raw_text,
          });
    const metaPayload = scrubValue({
      ...entry.meta,
      recorded_at: entry.meta.recorded_at || nowIso(),
    });
    writeJsonFile(path.join(this.callsDir, `${base}.request.json`), requestPayload);
    writeJsonFile(path.join(this.callsDir, `${base}.response.json`), responsePayload);
    writeJsonFile(path.join(this.callsDir, `${base}.meta.json`), metaPayload);
  }
}
