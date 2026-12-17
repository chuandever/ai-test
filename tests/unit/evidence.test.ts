import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { runCli } from '../../src/commands/index.js';
import {
  packEvidence,
  sanitizeEntryName,
  scanEvidence,
  scanLine,
} from '../../src/core/evidence.js';
import { extractZipFile, readZipEntries } from '../../src/core/zip.js';
import { cleanup, tempDir } from '../helpers.js';

const dirs: string[] = [];

function temp(prefix: string): string {
  const dir = tempDir(prefix);
  dirs.push(dir);
  return dir;
}

function write(file: string, content: string | Buffer): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

function makeRun(root: string, name = 'run-1'): string {
  const dir = path.join(root, name);
  write(
    path.join(dir, 'result.json'),
    `${JSON.stringify({
      run_id: name,
      kind: 'case',
      status: 'passed',
      case: { id: 'case-1' },
      detail: { password: 'secret-value' },
    })}\n`,
  );
  write(
    path.join(dir, 'audit.jsonl'),
    `${JSON.stringify({ action: 'goto', token: 'abc-token' })}\n`,
  );
  write(path.join(dir, 'network.jsonl'), `${JSON.stringify({ url: '/api/items', status: 200 })}\n`);
  write(path.join(dir, 'console.jsonl'), '');
  write(path.join(dir, 'screenshots', 'list.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  return dir;
}

afterEach(() => {
  while (dirs.length > 0) {
    cleanup(dirs.pop() as string);
  }
});

describe('凭据模式扫描', () => {
  it('识别键值、cookie 与 bearer，跳过已脱敏值', () => {
    expect(scanLine('password: "hunter2"')).toHaveLength(1);
    expect(scanLine('"access_token": "abc123"')).toHaveLength(1);
    expect(scanLine('Authorization: Bearer abcdefghijklmnop').length).toBeGreaterThan(0);
    expect(scanLine('Cookie: sid=abcdef; theme=dark')).toHaveLength(1);
    expect(scanLine('Cookie: sid=***; theme=***')).toHaveLength(0);
    expect(scanLine('password: "***"')).toHaveLength(0);
    expect(scanLine('token: process.env.TOKEN')).toHaveLength(0);
    expect(scanLine('token: 3')).toHaveLength(0);
    expect(scanLine('tokenCount: 12')).toHaveLength(0);
    expect(scanLine('普通文本 pageIndex: 2')).toHaveLength(0);
    expect(scanLine('secret: ${SECRET}')).toHaveLength(0);
    expect(scanLine('apikey: u_1234abcd')).toHaveLength(0);
  });

  it('扫描目录并给出行号', () => {
    const root = temp('aitest-scan-');
    write(path.join(root, 'a.txt'), 'ok\npassword: "abc123"\n');
    write(path.join(root, 'b.json'), '{"token":"abc"}');
    write(path.join(root, 'c.png'), Buffer.from([0, 1, 2]));
    const result = scanEvidence(root);
    expect(result.files_scanned).toBe(3);
    expect(result.hits).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ file: 'a.txt', line: 2, kind: 'key-value' }),
        expect.objectContaining({ file: 'b.json', kind: 'key-value' }),
      ]),
    );
    expect(() => scanEvidence(path.join(root, 'missing'))).toThrow(/证据目录不存在/);
  });
});

describe('证据包脱敏与清单', () => {
  it('文件名中的账号替换为稳定 token，键值片段打码', () => {
    expect(sanitizeEntryName('sample.user@example.com.png')).toMatch(/^u_[0-9a-f]{8}\.png$/);
    expect(sanitizeEntryName('password=abc123.log')).toBe('password=***.log');
    expect(sanitizeEntryName('normal-file.png')).toBe('normal-file.png');
  });

  it('打包工具产物与独立探针目录，生成清单与 index', () => {
    const root = temp('aitest-pack-');
    const run = makeRun(root);
    const probe = path.join(root, 'probe');
    write(
      path.join(probe, 'probe.mjs'),
      'const token = process.env.TOKEN;\nconst user = "sample.user@example.com";\n',
    );
    write(path.join(probe, 'sample.user@example.com.txt'), 'probe notes');
    const out = path.join(root, 'out', 'evidence.zip');
    const result = packEvidence({
      runs: [run],
      probeDir: probe,
      out,
      generatedAt: '2026-01-01T00:00:00Z',
    });
    expect(result.files).toBeGreaterThan(0);
    expect(result.warnings).toEqual([]);
    const names = readZipEntries(out).map((entry) => entry.name);
    expect(names).toContain('MANIFEST.sha256');
    expect(names).toContain('index.md');
    expect(names).toContain('tool/run-1/result.json');
    expect(names).toContain('probe/probe.mjs');
    expect(names.some((name) => name.includes('@'))).toBe(false);

    const extracted = temp('aitest-unzip-');
    extractZipFile(out, extracted);
    const manifest = fs.readFileSync(path.join(extracted, 'MANIFEST.sha256'), 'utf8').trim();
    const lines = manifest.split('\n');
    expect(lines.length).toBe(result.files);
    for (const line of lines) {
      const [hash, name] = line.split('  ');
      const actual = createHash('sha256')
        .update(fs.readFileSync(path.join(extracted, name as string)))
        .digest('hex');
      expect(actual).toBe(hash);
    }
    const index = fs.readFileSync(path.join(extracted, 'index.md'), 'utf8');
    expect(index).toContain('外部探针产物（非工具产物）');
    expect(index).toContain('响应体证据：network.jsonl 已在包内');
    expect(index).toContain('控制台采集：console.jsonl 已在包内');
    const resultJson = fs.readFileSync(path.join(extracted, 'tool/run-1/result.json'), 'utf8');
    expect(resultJson).not.toContain('secret-value');
    expect(resultJson).toContain('***');
    const auditJsonl = fs.readFileSync(path.join(extracted, 'tool/run-1/audit.jsonl'), 'utf8');
    expect(auditJsonl).not.toContain('abc-token');
  });

  it('同输入重复打包内容稳定（时间戳除外）', () => {
    const root = temp('aitest-pack-stable-');
    const run = makeRun(root);
    const outA = path.join(root, 'a.zip');
    const outB = path.join(root, 'b.zip');
    packEvidence({ runs: [run], out: outA, generatedAt: '2026-01-01T00:00:00Z' });
    packEvidence({ runs: [run], out: outB, generatedAt: '2026-01-01T00:00:00Z' });
    expect(createHash('sha256').update(fs.readFileSync(outA)).digest('hex')).toBe(
      createHash('sha256').update(fs.readFileSync(outB)).digest('hex'),
    );
    const outC = path.join(root, 'c.zip');
    packEvidence({ runs: [run], out: outC, generatedAt: '2026-01-02T00:00:00Z' });
    const dirA = temp('aitest-zip-a-');
    const dirC = temp('aitest-zip-c-');
    extractZipFile(outA, dirA);
    extractZipFile(outC, dirC);
    const payloadLines = (dir: string): string[] =>
      fs
        .readFileSync(path.join(dir, 'MANIFEST.sha256'), 'utf8')
        .split('\n')
        .filter((line) => line.trim().length > 0 && !line.endsWith('  index.md'));
    expect(payloadLines(dirA)).toEqual(payloadLines(dirC));
  });

  it('缺少 audit 或混用工具产物时拒绝打包', () => {
    const root = temp('aitest-pack-bad-');
    const run = makeRun(root);
    fs.rmSync(path.join(run, 'audit.jsonl'));
    expect(() => packEvidence({ runs: [run], out: path.join(root, 'x.zip') })).toThrow(
      /缺少 audit.jsonl/,
    );

    const run2 = makeRun(root, 'run-2');
    const mixed = path.join(root, 'mixed');
    write(path.join(mixed, 'result.json'), '{}');
    expect(() =>
      packEvidence({ runs: [run2], probeDir: mixed, out: path.join(root, 'y.zip') }),
    ).toThrow(/混入工具产物/);
  });

  it('扫描命中时拒绝打包并给出行号', () => {
    const root = temp('aitest-pack-hit-');
    const run = makeRun(root);
    const probe = path.join(root, 'probe');
    write(path.join(probe, 'leak.ps1'), "$password = 'abc12345'\n");
    expect(() =>
      packEvidence({ runs: [run], probeDir: probe, out: path.join(root, 'z.zip') }),
    ).toThrow(/证据包脱敏扫描未通过/);
  });

  it('同名运行目录生成唯一条目，空目录给出警告', () => {
    const rootA = temp('aitest-pack-a-');
    const rootB = temp('aitest-pack-b-');
    const runA = makeRun(rootA, 'same');
    const runB = makeRun(rootB, 'same');
    const emptyProbe = temp('aitest-probe-empty-');
    const out = path.join(rootA, 'dup.zip');
    const result = packEvidence({
      runs: [runA, runB],
      probeDir: emptyProbe,
      out,
      generatedAt: '2026-01-01T00:00:00Z',
    });
    expect(result.warnings.join(' ')).toContain('目录为空');
    const names = readZipEntries(out).map((entry) => entry.name);
    expect(names).toContain('tool/same/result.json');
    expect(names).toContain('tool/same-2/result.json');
  });

  it('缺少运行目录或未提供运行时拒绝', () => {
    const root = temp('aitest-pack-usage-');
    expect(() => packEvidence({ runs: [], out: path.join(root, 'a.zip') })).toThrow(
      /至少需要一个工具运行目录/,
    );
    expect(() =>
      packEvidence({ runs: [path.join(root, 'missing')], out: path.join(root, 'b.zip') }),
    ).toThrow(/运行目录不存在/);
  });
});

describe('evidence CLI', () => {
  function harness() {
    const root = tempDir('aitest-evidence-cli-');
    dirs.push(root);
    const work = path.join(root, 'work');
    const home = path.join(root, 'home');
    fs.mkdirSync(work, { recursive: true });
    let outLines: string[] = [];
    return {
      root,
      work,
      out: () => outLines.join('\n'),
      run: async (args: string[]) => {
        outLines = [];
        return runCli(args, {
          cwd: work,
          home,
          out: (line) => outLines.push(line ?? ''),
          err: () => undefined,
        });
      },
    };
  }

  it('scan 零命中返回 0，命中返回 3', async () => {
    const h = harness();
    const clean = path.join(h.root, 'clean');
    write(path.join(clean, 'ok.txt'), 'nothing secret');
    expect(await h.run(['evidence', 'scan', clean, '--json'])).toBe(0);
    expect(h.out()).toContain('"status": "ok"');

    write(path.join(clean, 'bad.txt'), 'password: "abc123"');
    expect(await h.run(['evidence', 'scan', clean, '--json'])).toBe(3);
    expect(h.out()).toContain('"status": "failed"');
  });

  it('pack 生成证据包', async () => {
    const h = harness();
    const run = makeRun(h.root);
    const out = path.join(h.root, 'cli.zip');
    expect(await h.run(['evidence', 'pack', run, '--out', out, '--json'])).toBe(0);
    expect(fs.existsSync(out)).toBe(true);
    expect(h.out()).toContain('"status": "ok"');
  });
});