import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { runCli } from '../../../src/commands/index.js';
import { validateWithSchema } from '../../../src/contracts/loader.js';
import type { BrainRequest } from '../../../src/contracts/types.js';
import { buildMockBrainResponse } from '../../../src/brain/backends/mock.js';

const BRIDGE_SCRIPT = path.join(process.cwd(), 'tests', 'fixtures', 'brain', 'fake-bridge.mjs');
const dirs: string[] = [];
const servers: http.Server[] = [];

interface Harness {
  work: string;
  run: (args: string[], env?: NodeJS.ProcessEnv) => Promise<{ code: number; out: string; err: string }>;
}

function harness(): Harness {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aitest-brain-cli-'));
  dirs.push(root);
  const work = path.join(root, 'work');
  const home = path.join(root, 'home');
  fs.mkdirSync(work, { recursive: true });
  let outLines: string[] = [];
  let errLines: string[] = [];
  return {
    work,
    run: async (args, env = {}) => {
      outLines = [];
      errLines = [];
      const code = await runCli(args, {
        cwd: work,
        home,
        env: { ...process.env, ...env },
        out: (line) => outLines.push(line ?? ''),
        err: (line) => errLines.push(line ?? ''),
      });
      return { code, out: outLines.join('\n'), err: errLines.join('\n') };
    },
  };
}

function writeYaml(h: Harness, content: string): void {
  fs.writeFileSync(path.join(h.work, 'aitest.yaml'), content, 'utf8');
}

function parseJson<T = Record<string, unknown>>(text: string): T {
  return JSON.parse(text) as T;
}

function assertCliEnvelope(text: string): Record<string, unknown> {
  const parsed = parseJson(text);
  const result = validateWithSchema('cli-response', parsed);
  expect(result.errors).toEqual([]);
  return parsed;
}

async function startServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse, body: string) => void,
): Promise<{ url: string; requests: Array<{ body: string; headers: http.IncomingHttpHeaders }> }> {
  const requests: Array<{ body: string; headers: http.IncomingHttpHeaders }> = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      requests.push({ body, headers: req.headers });
      handler(req, res, body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  servers.push(server);
  const address = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${address.port}`, requests };
}

afterEach(async () => {
  while (servers.length > 0) {
    const server = servers.pop();
    await new Promise<void>((resolve) => {
      server?.closeAllConnections?.();
      server?.close(() => resolve());
    });
  }
  while (dirs.length > 0) {
    fs.rmSync(dirs.pop() as string, { recursive: true, force: true });
  }
});

describe('aitest brain check', () => {
  it('默认配置（无 aitest.yaml）输出 mock 配置校验结果', async () => {
    const h = harness();
    const result = await h.run(['brain', 'check', '--json']);
    expect(result.code).toBe(0);
    const envelope = assertCliEnvelope(result.out);
    expect(envelope.status).toBe('ok');
    expect(envelope.command).toBe('brain.check');
    expect(envelope.data).toEqual({
      backend: 'mock',
      model: 'mock',
      agent_id: null,
      prompt_version: 'brain.v1',
      contract_version: 'contract-v1',
      reachable: null,
    });
    const human = await h.run(['brain', 'check']);
    expect(human.code).toBe(0);
    expect(human.out).toContain('Brain 配置校验通过');
    expect(human.out).toContain('reachable=未探测');
  });

  it('mock 下 --smoke 通过并返回 schema_check/instructions_generic/latency', async () => {
    const h = harness();
    const result = await h.run(['brain', 'check', '--smoke', '--json']);
    expect(result.code).toBe(0);
    const envelope = assertCliEnvelope(result.out);
    const data = envelope.data as Record<string, unknown>;
    expect(data.backend).toBe('mock');
    expect(data.reachable).toBe(true);
    expect(data.instructions_generic).toBe(true);
    expect(data.schema_check).toEqual({ passed: true, errors: [] });
    expect(typeof data.latency_ms).toBe('number');
    expect(data.contract_version).toBe('contract-v1');
    const human = await h.run(['brain', 'check', '--smoke']);
    expect(human.code).toBe(0);
    expect(human.out).toContain('Brain 冒烟通过');
  });

  it('multica-agent 缺 agent_id 返回 CONFIG_MISSING_INPUT/brain_config_missing，退出码 3', async () => {
    const h = harness();
    writeYaml(h, 'schema: aitest/config@1\nbrain:\n  backend: multica-agent\n  agent_id: null\n');
    const result = await h.run(['brain', 'check', '--json']);
    expect(result.code).toBe(3);
    const envelope = assertCliEnvelope(result.out);
    expect(envelope.status).toBe('error');
    expect(envelope.error).toMatchObject({
      code: 'CONFIG_MISSING_INPUT',
      reason_code: 'brain_config_missing',
      retryable: false,
    });
    const human = await h.run(['brain', 'check']);
    expect(human.code).toBe(3);
    expect(human.err).toContain('CONFIG_MISSING_INPUT');
  });

  it('http 凭据缺失、明文与配置格式错误按契约码返回', async () => {
    const h = harness();
    writeYaml(
      h,
      'schema: aitest/config@1\nbrain:\n  backend: http\n  base_url: http://127.0.0.1:8080\n  token_ref: env:MISSING_BRAIN_TOKEN\n',
    );
    const missingEnv = await h.run(['brain', 'check', '--json'], { MISSING_BRAIN_TOKEN: '' });
    expect(missingEnv.code).toBe(3);
    expect(assertCliEnvelope(missingEnv.out).error).toMatchObject({
      code: 'CONFIG_MISSING_INPUT',
      reason_code: 'credentials_missing',
    });

    writeYaml(
      h,
      'schema: aitest/config@1\nbrain:\n  backend: http\n  base_url: http://127.0.0.1:8080\n  token_ref: plain-token\n',
    );
    const plain = await h.run(['brain', 'check', '--json']);
    expect(plain.code).toBe(1);
    expect(assertCliEnvelope(plain.out).error).toMatchObject({
      code: 'CONFIG',
      reason_code: 'validation_failed',
    });

    writeYaml(h, 'schema: aitest/config@1\nbrain:\n  backend: nope\n');
    const badBackend = await h.run(['brain', 'check', '--json']);
    expect(badBackend.code).toBe(1);
    expect(assertCliEnvelope(badBackend.out).error).toMatchObject({
      code: 'CONFIG',
      reason_code: 'schema_invalid',
    });
  });

  it('未知配置字段在人类可读输出给出警告，不阻断校验', async () => {
    const h = harness();
    writeYaml(h, 'schema: aitest/config@1\nbrain:\n  backend: mock\n  unknown_field: 1\n');
    const human = await h.run(['brain', 'check']);
    expect(human.code).toBe(0);
    expect(human.out).toContain('未知字段已忽略：brain.unknown_field');
  });

  it('显式 --project 不存在返回 NOT_FOUND，缺省目录仍按默认配置工作', async () => {
    const h = harness();
    const result = await h.run(['brain', 'check', '--project', 'does-not-exist', '--json']);
    expect(result.code).toBe(1);
    expect(assertCliEnvelope(result.out).error).toMatchObject({ code: 'NOT_FOUND' });
    fs.writeFileSync(path.join(h.work, 'project.yaml'), '- a\n- b', 'utf8');
    const broken = await h.run(['brain', 'check', '--json']);
    expect(broken.code).toBe(0);
    expect(assertCliEnvelope(broken.out).data).toMatchObject({ backend: 'mock', reachable: null });
  });

  it('multica-agent 冒烟经桥接命令完成并记录 agent_id', async () => {
    const h = harness();
    writeYaml(
      h,
      'schema: aitest/config@1\nbrain:\n  backend: multica-agent\n  agent_id: agent-cli-1\n',
    );
    const result = await h.run(['brain', 'check', '--smoke', '--json'], {
      AITEST_BRAIN_BRIDGE_CMD: BRIDGE_SCRIPT,
    });
    expect(result.code).toBe(0);
    const envelope = assertCliEnvelope(result.out);
    const data = envelope.data as Record<string, unknown>;
    expect(data.backend).toBe('multica-agent');
    expect(data.agent_id).toBe('agent-cli-1');
    expect(data.model).toBe('agent-cli-1');
    expect(data.reachable).toBe(true);
    expect(data.schema_check).toEqual({ passed: true, errors: [] });
  });

  it('http 冒烟发往本地 stub 并返回 reachable', async () => {
    const h = harness();
    const server = await startServer((_req, res, body) => {
      const request = JSON.parse(body) as BrainRequest;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(buildMockBrainResponse(request, { model: 'stub-model' })));
    });
    writeYaml(
      h,
      `schema: aitest/config@1\nbrain:\n  backend: http\n  base_url: ${server.url}\n  token_ref: env:BRAIN_TOKEN\n`,
    );
    const result = await h.run(['brain', 'check', '--smoke', '--json'], { BRAIN_TOKEN: 'token-1' });
    expect(result.code).toBe(0);
    const envelope = assertCliEnvelope(result.out);
    const data = envelope.data as Record<string, unknown>;
    expect(data.backend).toBe('http');
    expect(data.reachable).toBe(true);
    expect(data.model).toBe('stub-model');
    expect(server.requests[0].headers.authorization).toBe('Bearer token-1');
  });

  it('http 冒烟返回非法输出时以错误封装退出', async () => {
    const h = harness();
    const server = await startServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ schema: 'aitest/brain-response@1', request_id: 'x' }));
    });
    writeYaml(
      h,
      `schema: aitest/config@1\nbrain:\n  backend: http\n  base_url: ${server.url}\n  token_ref: env:BRAIN_TOKEN\n  max_attempts: 1\n`,
    );
    const result = await h.run(['brain', 'check', '--smoke', '--json'], { BRAIN_TOKEN: 'token-1' });
    expect(result.code).toBe(1);
    const envelope = assertCliEnvelope(result.out);
    expect(envelope.error).toMatchObject({ code: 'BRAIN_SCHEMA_INVALID', reason_code: 'schema_violation' });
  });
});
