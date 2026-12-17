import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { runCli } from '../../src/commands/index.js';
import { accountToken } from '../../src/core/redact.js';
import { cleanup, tempDir } from '../helpers.js';

let server: http.Server | undefined;
let port = 0;
let root = '';
let home = '';
let work = '';
const outLines: string[] = [];
const errLines: string[] = [];

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      if (!address || typeof address === 'string') {
        probe.close();
        reject(new Error('无法分配端口'));
        return;
      }
      const selected = address.port;
      probe.close(() => resolve(selected));
    });
  });
}

function baseUrl(): string {
  return `http://127.0.0.1:${port}`;
}

async function cli(args: string[], cwd = work): Promise<number> {
  outLines.length = 0;
  errLines.length = 0;
  return runCli(args, {
    cwd,
    home,
    env: { ...process.env },
    out: (line) => outLines.push(line ?? ''),
    err: (line) => errLines.push(line ?? ''),
  });
}

beforeAll(async () => {
  port = await freePort();
  server = http.createServer((request, response) => {
    const url = new URL(request.url ?? '/', baseUrl());
    if (url.pathname === '/api/big') {
      const body = {
        data: {
          accessToken: 'SECRET-TOKEN',
          access_token: 'UNDER-SECRET',
          filler: 'x'.repeat(500),
        },
      };
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify(body));
      return;
    }
    if (url.pathname === '/api/account') {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(
        JSON.stringify({
          username: 'alice',
          user: { name: 'alice', id: 7 },
          pageIndex: 2,
          query: Object.fromEntries(url.searchParams.entries()),
        }),
      );
      return;
    }
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    response.end('<!doctype html><html><body><h1>redaction</h1></body></html>');
  });
  await new Promise<void>((resolve) => {
    server?.listen(port, '127.0.0.1', () => resolve());
  });

  root = tempDir('aitest-case-redaction-');
  home = path.join(root, 'home');
  work = path.join(root, 'work');
  fs.mkdirSync(work, { recursive: true });
});

afterAll(async () => {
  await new Promise<void>((resolve) => {
    server?.close(() => resolve());
  });
  if (root) {
    cleanup(root);
  }
});

describe('case run 截断预览脱敏', () => {
  it('超过 300 字符的响应预览不落盘令牌原文', async () => {
    expect(await cli(['init', 'redact-demo', '--base-url', baseUrl(), '--json'])).toBe(0);
    const projectDir = path.join(work, 'redact-demo');
    const caseFile = path.join(work, 'redaction.yaml');
    fs.writeFileSync(
      caseFile,
      [
        'id: truncated-preview',
        'title: 截断预览脱敏',
        'read_only: true',
        'steps:',
        '  - { id: open, action: goto, path: / }',
        '  - { id: api, action: http_get, path: /api/big, expect: { status: 200 } }',
        '',
      ].join('\n'),
    );

    expect(await cli(['case', 'run', caseFile, '--json'], projectDir)).toBe(0);
    const run = JSON.parse(outLines.join('\n')) as { status: string };
    expect(run.status).toBe('passed');

    const iterations = path.join(projectDir, 'iterations');
    const month = fs
      .readdirSync(iterations)
      .find((name) => fs.statSync(path.join(iterations, name)).isDirectory()) as string;
    const runsDir = path.join(iterations, month, 'runs');
    const runId = fs.readdirSync(runsDir).find((name) => name.startsWith('case-')) as string;
    const runDir = path.join(runsDir, runId);
    const result = fs.readFileSync(path.join(runDir, 'result.json'), 'utf8');
    const report = fs.readFileSync(path.join(runDir, 'report.md'), 'utf8');
    const audit = fs.readFileSync(path.join(runDir, 'audit.jsonl'), 'utf8');

    for (const text of [result, report, audit]) {
      expect(text).not.toContain('SECRET-TOKEN');
      expect(text).not.toContain('UNDER-SECRET');
    }
    const parsed = JSON.parse(result) as {
      steps: Array<{ id: string; readback?: { body_preview?: string } }>;
    };
    const preview = parsed.steps.find((step) => step.id === 'api')?.readback?.body_preview;
    expect(typeof preview).toBe('string');
    expect(preview).not.toContain('SECRET-TOKEN');
    expect(preview).toContain('"accessToken":"***"');
    expect(preview).toContain('filler');
  }, 120_000);

  it('用例回显账号与五类 SAML 参数时，四类落盘文件均不落原文', async () => {
    expect(await cli(['init', 'account-demo', '--base-url', baseUrl(), '--json'])).toBe(0);
    const projectDir = path.join(work, 'account-demo');
    const caseFile = path.join(work, 'account.yaml');
    fs.writeFileSync(
      caseFile,
      [
        'id: account-preview',
        'title: 账号回显脱敏',
        'read_only: true',
        'steps:',
        '  - { id: open, action: goto, path: / }',
        '  - { id: api, action: http_get, path: "/api/account?username=alice&par=TICKET-77&SAMLRequest=REQ-77&SAMLResponse=RESP-77&SigAlg=ALG-77&Signature=SIG-77&pageIndex=2", expect: { status: 200, json_path: pageIndex } }',
        '',
      ].join('\n'),
    );

    expect(await cli(['case', 'run', caseFile, '--json'], projectDir)).toBe(0);
    const iterations = path.join(projectDir, 'iterations');
    const month = fs
      .readdirSync(iterations)
      .find((name) => fs.statSync(path.join(iterations, name)).isDirectory()) as string;
    const runsDir = path.join(iterations, month, 'runs');
    const runId = fs.readdirSync(runsDir).find((name) => name.startsWith('case-')) as string;
    const runDir = path.join(runsDir, runId);
    const result = fs.readFileSync(path.join(runDir, 'result.json'), 'utf8');
    const report = fs.readFileSync(path.join(runDir, 'report.md'), 'utf8');
    const audit = fs.readFileSync(path.join(runDir, 'audit.jsonl'), 'utf8');
    const knowledgeAudit = fs.readFileSync(
      path.join(projectDir, 'knowledge', 'audit', 'events.jsonl'),
      'utf8',
    );

    const plaintexts = ['alice', 'TICKET-77', 'REQ-77', 'RESP-77', 'ALG-77', 'SIG-77'];
    for (const text of [result, report, audit, knowledgeAudit]) {
      for (const plaintext of plaintexts) {
        expect(text).not.toContain(plaintext);
      }
    }
    const parsed = JSON.parse(result) as {
      steps: Array<{ id: string; readback?: { body_preview?: string } }>;
    };
    const preview = parsed.steps.find((step) => step.id === 'api')?.readback?.body_preview;
    expect(preview).toBe(
      `{"username":"${accountToken('alice')}","user":"***","pageIndex":2,"query":{"username":"${accountToken('alice')}","par":"***","SAMLRequest":"***","SAMLResponse":"***","SigAlg":"***","Signature":"***","pageIndex":"2"}}`,
    );
  }, 120_000);
});