#!/usr/bin/env node
/* global process, Buffer, setTimeout */
// 测试用 Brain 桥接替身：stdin 读一个 BrainRequest JSON，按模式在 stdout 输出一个 BrainResponse JSON。
import fs from 'node:fs';

const args = process.argv.slice(2);
function argValue(name, fallback) {
  const index = args.indexOf(name);
  if (index >= 0 && index + 1 < args.length) {
    return args[index + 1];
  }
  return fallback;
}

const mode = argValue('--mode', 'ok');
const logFile = argValue('--log', '');
const stateFile = argValue('--state', '');
const delayMs = Number(argValue('--delay', '0'));

const chunks = [];
for await (const chunk of process.stdin) {
  chunks.push(chunk);
}
const rawInput = Buffer.concat(chunks).toString('utf8');
let request;
try {
  request = JSON.parse(rawInput);
} catch {
  process.stderr.write(JSON.stringify({ error: { code: 'BRAIN_REQUEST_INVALID', message: 'invalid stdin json', retryable: false } }));
  process.exit(4);
}
if (logFile) {
  fs.appendFileSync(logFile, `${JSON.stringify(request)}\n`, 'utf8');
}

function fail(code, message, retryable, exitCode = 2) {
  process.stderr.write(JSON.stringify({ error: { code, message, retryable } }));
  process.exit(exitCode);
}

if (mode === 'error') {
  fail('BRAIN_RATE_LIMITED', 'slow down token=secret-abc', true, 2);
}
if (mode === 'error-auth') {
  fail('BRAIN_AUTH_FAILED', 'token rejected token=secret-abc', false, 2);
}
if (mode === 'error-unknown-code') {
  fail('SOMETHING_ELSE', 'unknown failure', true, 2);
}
if (mode === 'error-plain') {
  process.stderr.write('plain failure token=secret-abc');
  process.exit(3);
}
if (mode === 'error-empty') {
  process.exit(3);
}
if (mode === 'error-no-error-key') {
  process.stderr.write(JSON.stringify({ message: 'missing error wrapper' }));
  process.exit(2);
}
if (mode === 'invalid-json') {
  process.stdout.write('not-json');
  process.exit(0);
}
if (mode === 'flaky' && stateFile) {
  if (!fs.existsSync(stateFile)) {
    fs.writeFileSync(stateFile, 'failed-once', 'utf8');
    fail('BRAIN_UNAVAILABLE', 'temporary failure', true, 2);
  }
}

function response() {
  return {
    schema: 'aitest/brain-response@1',
    request_id: request.request_id,
    task: request.task,
    status: 'ok',
    output: {
      system_model: {
        schema: 'aitest/system-model@1',
        model_id: 'model-bridge',
        built_at: '2026-12-25T05:00:00.000Z',
        language: request.constraints?.language ?? 'zh-CN',
        system_name: '桥接替身系统',
        roles: [],
        entries: [],
        pages: [],
        nav_graph: { nodes: [], edges: [], recipe_ids: [] },
        fields: [],
        interfaces: [],
        permissions: [],
        states: [],
        rules: [],
        risks: [],
        conflicts: [],
        unknowns: [],
        gaps: [],
        sources: [],
        coverage: { material_ids_used: [], material_ids_unmodeled: [] },
      },
      gaps: [],
      questions: [],
      navigation_recipes: [],
    },
    warnings: [],
    usage: {
      input_tokens: 5,
      output_tokens: 5,
      total_tokens: 10,
      latency_ms: 1,
      model: process.env.AITEST_BRAIN_AGENT_ID ?? 'missing-agent',
      backend: 'multica-agent',
    },
    echo: {
      schema_id: request.output.schema_id,
      context_hash: request.metadata.context_hash,
    },
  };
}

const timer = delayMs > 0 ? setTimeout : (fn) => fn();
timer(() => {
  process.stdout.write(JSON.stringify(response()));
  process.exit(0);
}, delayMs);
