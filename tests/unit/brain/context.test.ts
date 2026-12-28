import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { sha256Hex } from '../../../src/contracts/loader.js';
import {
  buildBrainRequest,
  computeContextHash,
  DEFAULT_MATERIAL_LIMITS,
  formatRequestDate,
  generateBrainRequestId,
  nextAttemptRequest,
  prepareUntrustedMaterials,
  sanitizeMaterialContent,
} from '../../../src/brain/contextBuilder.js';
import {
  genericBindingHits,
  isInstructionsGeneric,
  loadBrainPrompt,
  promptPathCandidates,
  resolvePromptPath,
} from '../../../src/brain/prompt.js';
import {
  BrainBudget,
  budgetLimitsFromConfig,
  createBudgetFromConfig,
} from '../../../src/brain/budget.js';
import {
  BrainTransportError,
  computeRetryDelayMs,
  isRetryableBrainError,
  parseRetryAfter,
  retryAfterMsOf,
} from '../../../src/brain/retry.js';
import { BrainError, V1Error } from '../../../src/contracts/errors.js';
import { MemoryBrainCallRecorder, FileBrainCallRecorder } from '../../../src/brain/recorder.js';

const dirs: string[] = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aitest-brain-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  while (dirs.length > 0) {
    fs.rmSync(dirs.pop() as string, { recursive: true, force: true });
  }
});

const understandOutput = {
  schema_id: 'aitest/brain-response@1#understand',
  json_schema: { type: 'object', required: ['system_model', 'gaps', 'questions', 'navigation_recipes'] },
};

describe('contextBuilder', () => {
  it('sanitizeMaterialContent 脱敏凭据、Cookie、URL、邮箱与内网地址', () => {
    const rawCreds = 'password=secret123\ncookie: sid=abc; theme=dark\ntoken=xyz\nhttp://host/a?token=t1';
    const sanitizedCreds = sanitizeMaterialContent(rawCreds);
    expect(sanitizedCreds).not.toContain('secret123');
    expect(sanitizedCreds).not.toContain('xyz');
    expect(sanitizedCreds).not.toContain('token=t1');
    const sanitizedPii = sanitizeMaterialContent('联系 alice@example.com 或访问 10.1.2.3');
    expect(sanitizedPii).not.toContain('alice@example.com');
    expect(sanitizedPii).not.toContain('10.1.2.3');
    expect(sanitizedPii).toContain('[redacted-email]');
    expect(sanitizedPii).toContain('[redacted-ip]');
    expect(sanitizeMaterialContent('普通内容 192.168.1.1')).toContain('[redacted-ip]');
    expect(sanitizeMaterialContent('正常文本')).toBe('正常文本');
  });

  it('prepareUntrustedMaterials 截断单个材料与总预算并产生 material_truncated 缺口', () => {
    const raw = 'x'.repeat(100);
    const { materials, gaps } = prepareUntrustedMaterials(
      [
        { material_id: 'mat-001', kind: 'requirement', source_ref: 'req:1', content: raw },
        { material_id: 'mat-002', kind: 'code', source_ref: 'code:1', content: 'abcdefghij' },
        { material_id: 'mat-003', kind: 'runtime', source_ref: 'page:1', content: 'already', truncated: true, original_length: 500 },
      ],
      { maxMaterialChars: 30, maxTotalChars: 40 },
    );
    expect(materials).toHaveLength(3);
    expect(materials[0].content).toBe('x'.repeat(30));
    expect(materials[0].truncated).toBe(true);
    expect(materials[0].original_length).toBe(100);
    expect(materials[0].sha256).toBe(sha256Hex(raw));
    expect(materials[1].content).toBe('abcdefghij');
    expect(materials[1].truncated).toBe(false);
    expect(materials[2].truncated).toBe(true);
    expect(materials[2].original_length).toBe(500);
    expect(gaps).toHaveLength(2);
    expect(gaps[0].code).toBe('material_truncated');
    expect(gaps[0].severity).toBe('degrading');
    expect(gaps[0].gap_id).toMatch(/^gap-[0-9a-f]{8}$/);
    expect(gaps[0].area).toBe('requirement');
    expect(gaps[1].area).toBe('environment');
    // 总预算已用尽时后续材料裁剪为空。
    const exhausted = prepareUntrustedMaterials(
      [
        { material_id: 'm1', kind: 'requirement', source_ref: 'r1', content: '12345' },
        { material_id: 'm2', kind: 'ui_design', source_ref: 'u1', content: '67890' },
      ],
      { maxMaterialChars: 10, maxTotalChars: 5 },
    );
    expect(exhausted.materials[0].content).toBe('12345');
    expect(exhausted.materials[1].content).toBe('');
    expect(exhausted.materials[1].truncated).toBe(true);
    expect(exhausted.gaps).toHaveLength(1);
    expect(exhausted.gaps[0].area).toBe('design');
    expect(DEFAULT_MATERIAL_LIMITS.maxMaterialChars).toBe(60000);
  });

  it('各材料类型映射到缺口区域', () => {
    const kinds = ['requirement', 'doc', 'ui_design', 'code', 'runtime', 'legacy_case', 'note', 'api_response'] as const;
    for (const kind of kinds) {
      const { gaps } = prepareUntrustedMaterials(
        [{ material_id: 'm', kind, source_ref: 's', content: 'abcdef' }],
        { maxMaterialChars: 2, maxTotalChars: 2 },
      );
      expect(gaps[0].area, kind).toBeTruthy();
    }
  });

  it('contextHash 对键序稳定，buildBrainRequest 填充默认值与元数据', () => {
    const materials = prepareUntrustedMaterials([
      { material_id: 'm1', kind: 'requirement', source_ref: 'req:1', content: 'hello' },
    ]).materials;
    const hashA = computeContextHash({ a: 1, b: 2 }, materials);
    const hashB = computeContextHash({ b: 2, a: 1 }, materials);
    expect(hashA).toBe(hashB);
    expect(hashA).toMatch(/^sha256:[0-9a-f]{64}$/);

    const now = new Date('2026-12-25T05:45:25.123Z');
    expect(formatRequestDate(now)).toBe('20261225');
    const built = buildBrainRequest({
      task: 'understand',
      context: { a: 1, b: 2 },
      untrusted_materials: materials,
      output: understandOutput,
      now,
      seed: 'seed-1',
    });
    expect(built.request_id).toMatch(/^br-20261225-[0-9a-f]{8}$/);
    expect(built.request_id).toBe(generateBrainRequestId({ now, seed: 'seed-1' }));
    expect(built.prompt_version).toBe('brain.v1');
    expect(built.constraints).toEqual({
      language: 'zh-CN',
      max_items: 200,
      max_output_tokens: 16000,
      timeout_ms: 120000,
      output_only_json: true,
      no_external_knowledge: true,
    });
    expect(built.metadata.tool_version).toBeTruthy();
    expect(built.metadata.created_at).toBe(now.toISOString());
    expect(built.metadata.context_hash).toBe(hashA);
    expect(built.untrusted_materials).toEqual(materials);

    const custom = buildBrainRequest({
      task: 'plan',
      context: {},
      output: { schema_id: 'aitest/brain-response@1#plan', json_schema: { type: 'object' } },
      constraints: { language: 'en-US', max_items: 5, timeout_ms: 1000 },
      language: 'zh-CN',
      prompt_version: 'brain.v1',
      tool_version: '9.9.9',
      request_id: 'br-20261225-11111111',
      metadata: { correlation_id: 'task-1' },
      now,
    });
    expect(custom.constraints.language).toBe('en-US');
    expect(custom.constraints.max_items).toBe(5);
    expect(custom.metadata.tool_version).toBe('9.9.9');
    expect(custom.metadata.correlation_id).toBe('task-1');
    expect(custom.request_id).toBe('br-20261225-11111111');
    expect(custom.untrusted_materials).toEqual([]);
    expect(generateBrainRequestId()).toMatch(/^br-\d{8}-[0-9a-f]{8}$/);
  });

  it('nextAttemptRequest 生成新 request_id 并记录 retry_of 与校验错误', () => {
    const now = new Date('2026-12-25T05:45:25.123Z');
    const first = buildBrainRequest({
      task: 'understand',
      context: {},
      output: understandOutput,
      now,
      seed: 'a',
    });
    const second = nextAttemptRequest(first, {
      attempt: 2,
      now: new Date('2026-12-25T05:45:26.000Z'),
      validation_errors: [{ path: '$.output', code: 'schema_violation', message: 'bad' }],
      budget_remaining: { brain_calls: 10, tokens: 1000 },
    });
    expect(second.request_id).not.toBe(first.request_id);
    expect(second.request_id).toMatch(/^br-20261225-[0-9a-f]{8}$/);
    expect(second.metadata.retry_of).toBe(first.request_id);
    expect(second.metadata.validation_errors).toEqual([
      { path: '$.output', code: 'schema_violation', message: 'bad' },
    ]);
    expect(second.metadata.budget_remaining).toEqual({ brain_calls: 10, tokens: 1000 });
    expect(second.metadata.created_at).toBe('2026-12-25T05:45:26.000Z');
    expect(second.request_id).not.toBe(first.request_id);
    const third = nextAttemptRequest(second, { attempt: 3, now });
    expect(third.metadata.retry_of).toBe(second.request_id);
    expect(third.metadata.validation_errors).toBeUndefined();
  });
});

describe('prompt', () => {
  it('加载 brain.v1 通用指令并校验无项目绑定', () => {
    const prompt = loadBrainPrompt();
    expect(prompt.version).toBe('brain.v1');
    expect(prompt.sha256).toHaveLength(64);
    expect(prompt.content).toContain('通用测试大脑');
    expect(isInstructionsGeneric(prompt.content)).toBe(true);
    expect(genericBindingHits(prompt.content)).toEqual([]);
    expect(resolvePromptPath('brain.v1')).toBe(prompt.path);
    expect(promptPathCandidates('brain.v1').length).toBeGreaterThanOrEqual(1);
  });

  it('拒绝非法 prompt 版本与缺失文件', () => {
    expect(() => loadBrainPrompt('../evil')).toThrow(V1Error);
    try {
      loadBrainPrompt('brain.v999');
    } catch (error) {
      expect(error).toBeInstanceOf(V1Error);
      expect((error as V1Error).code).toBe('CONFIG');
      expect((error as V1Error).reasonCode).toBe('brain_config_missing');
    }
  });

  it('通用性检测识别 URL、邮箱、内网地址、凭据、任务编号与路径', () => {
    expect(isInstructionsGeneric('')).toBe(false);
    expect(isInstructionsGeneric('   ')).toBe(false);
    expect(isInstructionsGeneric('访问 http://example.com 获取数据')).toBe(false);
    expect(isInstructionsGeneric('联系 alice@example.com')).toBe(false);
    expect(isInstructionsGeneric('内网 192.168.1.10')).toBe(false);
    expect(isInstructionsGeneric('token=abc123')).toBe(false);
    expect(isInstructionsGeneric('参考 AB-1234 任务')).toBe(false);
    expect(isInstructionsGeneric('路径 /home/user/project')).toBe(false);
    expect(isInstructionsGeneric('通用规则：只输出 JSON')).toBe(true);
    expect(genericBindingHits('token=abc alice@example.com')).toEqual(
      expect.arrayContaining(['邮箱', '凭据赋值']),
    );
  });
});

describe('retry', () => {
  it('指数退避与 Retry-After 上限计算', () => {
    expect(computeRetryDelayMs(1)).toBe(500);
    expect(computeRetryDelayMs(2)).toBe(1000);
    expect(computeRetryDelayMs(3)).toBe(2000);
    expect(computeRetryDelayMs(1, 3000)).toBe(3000);
    expect(computeRetryDelayMs(1, 100)).toBe(500);
    expect(computeRetryDelayMs(1, 60_000)).toBe(30_000);
    expect(computeRetryDelayMs(10)).toBe(30_000);
    expect(computeRetryDelayMs(1, undefined, 0)).toBe(0);
    expect(computeRetryDelayMs(1, Number.NaN)).toBe(500);
    expect(computeRetryDelayMs(2, 4000, 500)).toBe(4000);
  });

  it('parseRetryAfter 支持秒数与 HTTP 日期', () => {
    const now = Date.parse('2026-12-25T05:00:00.000Z');
    expect(parseRetryAfter('2')).toBe(2000);
    expect(parseRetryAfter('0')).toBe(0);
    expect(parseRetryAfter('1.5')).toBe(1500);
    expect(parseRetryAfter('Fri, 25 Dec 2026 05:00:05 GMT', now)).toBe(5000);
    expect(parseRetryAfter('Fri, 25 Dec 2026 04:00:00 GMT', now)).toBe(0);
    expect(parseRetryAfter('bad')).toBeUndefined();
    expect(parseRetryAfter('')).toBeUndefined();
    expect(parseRetryAfter(undefined)).toBeUndefined();
    expect(parseRetryAfter(null)).toBeUndefined();
  });

  it('传输错误携带 httpStatus 与 retryAfterMs', () => {
    const error = new BrainTransportError('BRAIN_RATE_LIMITED', 'limited', {
      reasonCode: 'too_many_requests',
      retryable: true,
      retryAfterMs: 2000,
      httpStatus: 429,
    });
    expect(error.retryAfterMs).toBe(2000);
    expect(error.httpStatus).toBe(429);
    expect(error.details?.http_status).toBe(429);
    expect(retryAfterMsOf(error)).toBe(2000);
    expect(retryAfterMsOf(new Error('x'))).toBeUndefined();
    expect(isRetryableBrainError(error)).toBe(true);
    expect(
      isRetryableBrainError(new BrainError('BRAIN_AUTH_FAILED', 'auth', { retryable: true })),
    ).toBe(false);
    expect(
      isRetryableBrainError(new BrainError('BRAIN_TIMEOUT', 'timeout', { retryable: false })),
    ).toBe(false);
    expect(isRetryableBrainError(new Error('x'))).toBe(false);
  });
});

describe('budget', () => {
  it('调用次数、Token 与成本预算检查', () => {
    const budget = new BrainBudget({ maxCalls: 2, maxTokens: 100, maxCostUsd: 1, costPer1kTokensUsd: 10 });
    expect(budget.remaining()).toEqual({ brain_calls: 2, tokens: 100 });
    budget.beginCall();
    expect(budget.snapshot().calls).toBe(1);
    budget.recordTokens(60);
    expect(budget.snapshot()).toMatchObject({ tokens: 60, cost_usd: 0.6, estimated: false });
    expect(budget.remaining()).toEqual({ brain_calls: 1, tokens: 40 });
    budget.beginCall();
    try {
      budget.beginCall();
      throw new Error('expected');
    } catch (error) {
      expect(error).toBeInstanceOf(BrainError);
      expect((error as BrainError).code).toBe('BRAIN_BUDGET_EXCEEDED');
      expect((error as BrainError).reasonCode).toBe('brain_calls_exceeded');
    }
    const tokenBudget = new BrainBudget({ maxCalls: 5, maxTokens: 100 });
    tokenBudget.recordTokens(150, true);
    expect(tokenBudget.snapshot().estimated).toBe(true);
    try {
      tokenBudget.beginCall();
      throw new Error('expected');
    } catch (error) {
      expect((error as BrainError).reasonCode).toBe('token_budget_exceeded');
    }
    const costBudget = new BrainBudget({ maxCalls: 5, maxTokens: 100000, maxCostUsd: 1, costPer1kTokensUsd: 10 });
    costBudget.recordTokens(200);
    try {
      costBudget.beginCall();
      throw new Error('expected');
    } catch (error) {
      expect((error as BrainError).reasonCode).toBe('cost_budget_exceeded');
    }
    const noPrice = new BrainBudget({ maxCalls: 5, maxTokens: 1000, maxCostUsd: 0, costPer1kTokensUsd: null });
    noPrice.recordTokens(100);
    expect(noPrice.snapshot().cost_usd).toBe(0);
    noPrice.beginCall();
    noPrice.recordTokens(Number.NaN);
    noPrice.recordTokens(-1);
    expect(noPrice.snapshot().tokens).toBe(100);
  });

  it('从配置构造预算', () => {
    const limits = budgetLimitsFromConfig({
      max_calls_per_task: 3,
      max_tokens_per_task: 1000,
      max_cost_usd_per_task: 2,
      cost_per_1k_tokens_usd: 0.5,
    });
    expect(limits).toEqual({ maxCalls: 3, maxTokens: 1000, maxCostUsd: 2, costPer1kTokensUsd: 0.5 });
    const budget = createBudgetFromConfig({
      max_calls_per_task: 3,
      max_tokens_per_task: 1000,
      max_cost_usd_per_task: 2,
      cost_per_1k_tokens_usd: null,
    });
    expect(budget.limits.maxCalls).toBe(3);
    expect(new BrainBudget().limits).toEqual({
      maxCalls: 12,
      maxTokens: 200000,
      maxCostUsd: 5,
      costPer1kTokensUsd: null,
    });
  });
});

describe('recorder', () => {
  it('文件记录器写入脱敏的 request/response/meta 三件套', () => {
    const taskDir = tempDir();
    const recorder = new FileBrainCallRecorder({ taskDir });
    const request = buildBrainRequest({
      task: 'understand',
      context: { password: 'plain-secret', nested: { token: 'abc' } },
      untrusted_materials: [
        {
          material_id: 'm1',
          kind: 'requirement',
          source_ref: 'req:1',
          content: 'contact alice@example.com token=hidden',
          sha256: '0'.repeat(64),
          truncated: false,
        },
      ],
      output: understandOutput,
      now: new Date('2026-12-25T05:00:00Z'),
      seed: 'record',
    });
    recorder.record({
      request,
      response: {
        schema: 'aitest/brain-response@1',
        request_id: request.request_id,
        task: 'understand',
        status: 'ok',
        output: { note: 'password=leak' },
        warnings: [{ code: 'x', message: 'token=abc' }],
        echo: { schema_id: understandOutput.schema_id, context_hash: request.metadata.context_hash },
      },
      raw_text: null,
      meta: {
        request_id: request.request_id,
        task: 'understand',
        backend: 'mock',
        model: 'mock',
        agent_id: null,
        prompt_version: 'brain.v1',
        prompt_sha256: 'f'.repeat(64),
        attempt: 1,
        latency_ms: 5,
        tokens: 10,
        tokens_estimated: false,
        usage: null,
        validation: { passed: true, errors: [] },
        status: 'ok',
        error: null,
        http_status: null,
        correlation_id: null,
        idempotency_key: request.request_id,
        recorded_at: '2026-12-25T05:00:00.000Z',
      },
    });
    const dir = path.join(taskDir, 'brain', 'calls');
    const files = fs.readdirSync(dir).sort();
    expect(files).toEqual([
      `${request.request_id}.meta.json`,
      `${request.request_id}.request.json`,
      `${request.request_id}.response.json`,
    ]);
    const requestText = fs.readFileSync(path.join(dir, `${request.request_id}.request.json`), 'utf8');
    expect(requestText).not.toContain('plain-secret');
    expect(requestText).not.toContain('alice@example.com');
    expect(requestText).not.toContain('hidden');
    const responseText = fs.readFileSync(path.join(dir, `${request.request_id}.response.json`), 'utf8');
    expect(responseText).not.toContain('leak');
    const meta = JSON.parse(fs.readFileSync(path.join(dir, `${request.request_id}.meta.json`), 'utf8')) as Record<string, unknown>;
    expect(meta.request_id).toBe(request.request_id);
    expect(meta.backend).toBe('mock');
    expect(meta.prompt_version).toBe('brain.v1');
    expect((meta.validation as Record<string, unknown>).passed).toBe(true);
  });

  it('错误响应与不安全 request_id 的记录仍安全落盘', () => {
    const taskDir = tempDir();
    const recorder = new FileBrainCallRecorder({ taskDir });
    const request = buildBrainRequest({
      task: 'plan',
      context: {},
      output: { schema_id: 'aitest/brain-response@1#plan', json_schema: { type: 'object' } },
      now: new Date('2026-12-25T05:00:00Z'),
      seed: 'err',
    });
    const badRequest = { ...request, request_id: '../escape' };
    recorder.record({
      request: badRequest,
      response: null,
      raw_text: 'not json token=abc',
      meta: {
        request_id: badRequest.request_id,
        task: 'plan',
        backend: 'http',
        model: null,
        agent_id: null,
        prompt_version: 'brain.v1',
        prompt_sha256: 'f'.repeat(64),
        attempt: 1,
        latency_ms: 1,
        tokens: null,
        tokens_estimated: false,
        usage: null,
        validation: { passed: false, errors: [{ path: '$', code: 'json_parse_failed', message: 'bad' }] },
        status: null,
        error: { code: 'BRAIN_SCHEMA_INVALID', reason_code: 'json_parse_failed', message: 'bad token=abc', retryable: true },
        http_status: 200,
        correlation_id: null,
        idempotency_key: null,
        recorded_at: '',
      },
    });
    const dir = path.join(taskDir, 'brain', 'calls');
    const files = fs.readdirSync(dir);
    expect(files).toHaveLength(3);
    for (const file of files) {
      expect(file).not.toContain('..');
      const text = fs.readFileSync(path.join(dir, file), 'utf8');
      expect(text).not.toContain('token=abc');
    }
    const memory = new MemoryBrainCallRecorder();
    memory.record({
      request,
      response: null,
      raw_text: null,
      meta: {
        request_id: request.request_id,
        task: 'plan',
        backend: 'mock',
        model: 'mock',
        agent_id: null,
        prompt_version: 'brain.v1',
        prompt_sha256: 'f',
        attempt: 1,
        latency_ms: 0,
        tokens: null,
        tokens_estimated: false,
        usage: null,
        validation: { passed: false, errors: [] },
        status: null,
        error: null,
        http_status: null,
        correlation_id: null,
        idempotency_key: null,
        recorded_at: '',
      },
    });
    expect(memory.records).toHaveLength(1);
  });
});
