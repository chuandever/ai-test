import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { AuditLog, readProjectAudit } from '../../src/core/audit.js';
import {
  collectExportFiles,
  isLocalCredentialPath,
  listGitVisibleFiles,
} from '../../src/core/exportFiles.js';
import { KnowledgeStore, validateEntryId } from '../../src/core/kb.js';
import {
  isSensitiveJsonPath,
  previewSafe,
  redactDeep,
  redactUrl,
  redactUrlInText,
} from '../../src/core/redact.js';
import { writeRunArtifacts } from '../../src/core/report.js';
import { createZip, resolveZipDate } from '../../src/core/zip.js';
import type { RunResult } from '../../src/types.js';
import { cleanup, createTestProject, tempDir } from '../helpers.js';

const dirs: string[] = [];
function makeDir(): string {
  const dir = tempDir();
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  while (dirs.length > 0) {
    cleanup(dirs.pop() as string);
  }
});

describe('knowledge entry id validation', () => {
  it('接受常规 ID，拒绝路径穿越', () => {
    expect(() => validateEntryId('page-1a2b')).not.toThrow();
    expect(() => validateEntryId('page.custom_1')).not.toThrow();
    expect(() => validateEntryId('../escape')).toThrow(/不合法/);
    expect(() => validateEntryId('../../escape')).toThrow(/不合法/);
    expect(() => validateEntryId('a/b')).toThrow(/不合法/);
    expect(() => validateEntryId('a\\b')).toThrow(/不合法/);
    expect(() => validateEntryId('a..b')).toThrow(/不合法/);
    expect(() => validateEntryId('')).toThrow(/不合法/);
    expect(() => validateEntryId('.hidden')).toThrow(/不合法/);
  });

  it('upsert/get 不写出非法路径', () => {
    const project = createTestProject();
    dirs.push(path.dirname(path.dirname(project.dir)));
    const store = new KnowledgeStore(project);
    expect(() =>
      store.upsert({ id: '../../escape', type: 'page', title: '逃逸' }),
    ).toThrow(/不合法/);
    expect(() => store.get('../index')).toThrow(/不合法/);
    expect(fs.existsSync(path.join(project.dir, 'escape.json'))).toBe(false);
    expect(fs.existsSync(path.join(project.dir, 'knowledge', 'pages', '..json'))).toBe(false);
  });
});

describe('export file filtering', () => {
  it('排除本地凭据但保留示例模板', () => {
    const root = makeDir();
    fs.mkdirSync(path.join(root, 'src'));
    fs.mkdirSync(path.join(root, '.ssh'));
    fs.mkdirSync(path.join(root, 'config'));
    for (const file of [
      'src/a.ts',
      '.env',
      '.env.local',
      '.env.production',
      '.env.example',
      '.npmrc',
      '.pypirc',
      '.netrc',
      '.git-credentials',
      'notes.local',
      'config/.npmrc',
      '.ssh/id_rsa',
    ]) {
      fs.writeFileSync(path.join(root, file), 'x');
    }
    const files = collectExportFiles(root, { useGitIgnore: false }).map(
      (file) => file.relative,
    );
    expect(files).toEqual(['.env.example', 'src/a.ts']);
    expect(isLocalCredentialPath('.env')).toBe(true);
    expect(isLocalCredentialPath('.env.example')).toBe(false);
    expect(isLocalCredentialPath('a/.ssh/config')).toBe(true);
    expect(isLocalCredentialPath('a/notes.local')).toBe(true);
  });

  it('优先按 git 可见文件过滤', () => {
    const root = makeDir();
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: root });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: root });
    execFileSync('git', ['config', 'user.name', 'tester'], { cwd: root });
    fs.writeFileSync(path.join(root, '.gitignore'), '.env\nignored.txt\n');
    fs.writeFileSync(path.join(root, 'tracked.txt'), 't');
    fs.writeFileSync(path.join(root, 'untracked.txt'), 'u');
    fs.writeFileSync(path.join(root, '.env'), 'secret');
    fs.writeFileSync(path.join(root, 'ignored.txt'), 'ignored');
    execFileSync('git', ['add', '.gitignore', 'tracked.txt'], { cwd: root });
    execFileSync('git', ['commit', '-qm', 'init'], { cwd: root });

    const visible = listGitVisibleFiles(root);
    expect(visible?.has('tracked.txt')).toBe(true);
    expect(visible?.has('untracked.txt')).toBe(true);
    expect(visible?.has('.env')).toBe(false);

    const files = collectExportFiles(root).map((file) => file.relative);
    expect(files).toContain('tracked.txt');
    expect(files).toContain('untracked.txt');
    expect(files).not.toContain('.env');
    expect(files).not.toContain('ignored.txt');
  });

  it('支持排除文件名与前缀/自定义谓词', () => {
    const root = makeDir();
    fs.writeFileSync(path.join(root, 'a.ts'), 'a');
    fs.writeFileSync(path.join(root, 'b.ts'), 'b');
    fs.writeFileSync(path.join(root, 'skip.txt'), 's');
    fs.mkdirSync(path.join(root, 'state'));
    fs.writeFileSync(path.join(root, 'state', 'x.json'), 'x');
    const files = collectExportFiles(root, {
      useGitIgnore: false,
      excludedNames: new Set(['a.ts']),
      excludedPrefixes: ['state'],
      exclude: (relative) => relative === 'skip.txt',
    }).map((file) => file.relative);
    expect(files).toEqual(['b.ts']);
  });

  it('源码导出可按需保留图片并放宽文件大小上限', () => {
    const root = makeDir();
    fs.writeFileSync(path.join(root, 'shot.png'), 'x');
    fs.writeFileSync(path.join(root, 'big.txt'), 'y'.repeat(20));
    expect(collectExportFiles(root, { useGitIgnore: false }).map((file) => file.relative)).toEqual([
      'big.txt',
    ]);
    const files = collectExportFiles(root, {
      useGitIgnore: false,
      ignoreExtensions: [],
      maxFileSize: 10,
    }).map((file) => file.relative);
    expect(files).toEqual(['shot.png']);
  });

  it('不可用的 git 目录回退到内置规则', () => {
    expect(listGitVisibleFiles(path.join(makeDir(), 'missing'))).toBeUndefined();
  });
});

describe('reproducible zip', () => {
  it('相同内容生成相同字节', () => {
    const entries = [
      { name: 'a.txt', data: 'a' },
      { name: 'dir/中文.txt', data: '内容' },
    ];
    expect(createZip(entries).equals(createZip(entries))).toBe(true);
    expect(resolveZipDate({ SOURCE_DATE_EPOCH: '0' }).toISOString()).toBe(
      '1970-01-01T00:00:00.000Z',
    );
    expect(resolveZipDate({}).toISOString()).toBe('2020-01-01T00:00:00.000Z');
    expect(resolveZipDate({ SOURCE_DATE_EPOCH: 'bad' }).toISOString()).toBe(
      '2020-01-01T00:00:00.000Z',
    );
  });
});

describe('url redaction', () => {
  it('脱敏敏感查询参数、hash 与 userinfo', () => {
    const redacted = redactUrl(
      'https://user:pass@example.test/path?a=1&token=abc&access_token=def&session=ghi&password=p&key=k&ticket=t#access_token=hash',
    );
    expect(redacted).toContain('a=1');
    expect(redacted).not.toContain('abc');
    expect(redacted).not.toContain('def');
    expect(redacted).not.toContain('ghi');
    expect(redacted).not.toMatch(/password=p/);
    expect(redacted).not.toMatch(/key=k/);
    expect(redacted).not.toMatch(/ticket=t/);
    expect(redacted).not.toContain('pass@');
    expect(redacted).toContain('***');
  });

  it('片段中的令牌同样脱敏', () => {
    const onlyFragment = redactUrl('https://x.test/a#access_token=SECRET');
    expect(onlyFragment).not.toContain('SECRET');
    expect(onlyFragment).toContain('#access_token=***');

    expect(redactUrl('https://x.test/a?x=1#token=T1')).not.toContain('T1');
    expect(redactUrlInText('见 /a#token=T1')).not.toContain('T1');
  });

  it('处理相对地址与文本中的 URL', () => {
    expect(redactUrl('/path?token=abc&cookie=c&authorization=a&x=1')).toBe('/path?token=***&cookie=***&authorization=***&x=1');
    expect(redactUrlInText('见 https://x.test/a?token=abc 与 /b?session=s')).not.toContain(
      'abc',
    );
    expect(redactUrlInText('见 https://x.test/a?token=abc 与 /b?session=s')).not.toContain(
      'session=s',
    );
    expect(redactDeep({ url: 'https://x.test/?key=secret', nested: ['/a?ticket=t'] })).toEqual({
      url: 'https://x.test/?key=***',
      nested: ['/a?ticket=***'],
    });
  });

  it('截断或非法 JSON 预览按字段名脱敏', () => {
    const truncated =
      '{"data":{"accessToken":"SECRET-TOKEN","access_token":"UNDER-SECRET","filler":"' +
      'x'.repeat(400);
    const redacted = redactDeep(truncated);
    expect(redacted).not.toContain('SECRET-TOKEN');
    expect(redacted).not.toContain('UNDER-SECRET');
    expect(redacted).toContain('"accessToken":"***"');
    expect(redacted).toContain('"access_token":"***"');

    const preview = previewSafe(
      '{"accessToken":"SECRET-TOKEN","filler":"' + 'y'.repeat(400) + '"}',
    );
    expect(preview).not.toContain('SECRET-TOKEN');
    expect(preview).toContain('"accessToken":"***"');
    expect(preview.length).toBeLessThanOrEqual(301);
    expect(previewSafe(undefined)).toBe('');
  });

  it('凭据类 Key 后缀脱敏且不误伤普通键', () => {
    expect(
      redactDeep({
        secretAccessKey: 'a',
        accessKey: 'b',
        privateKey: 'c',
        authKey: 'd',
        idempotency_key: 'keep',
        status_code: 200,
        error_code: 'none',
      }),
    ).toEqual({
      secretAccessKey: '***',
      accessKey: '***',
      privateKey: '***',
      authKey: '***',
      idempotency_key: 'keep',
      status_code: 200,
      error_code: 'none',
    });
  });

  it('按键脱敏 JSON 文本与对象，code 保持原值', () => {
    expect(
      redactDeep({
        body_preview: JSON.stringify({
          token: 'secret-a',
          nested: { password: 'secret-p', cookie: 'secret-c', authorization: 'secret-z' },
          code: 'apply_manual',
          key: 'plain-key',
        }),
      }),
    ).toEqual({
      body_preview: JSON.stringify({
        token: '***',
        nested: { password: '***', cookie: '***', authorization: '***' },
        code: 'apply_manual',
        key: '***',
      }),
    });
    expect(
      redactDeep({
        accessToken: 'AT1',
        refreshToken: 'RT1',
        sessionToken: 'ST1',
        data: { accessToken: 'AT2' },
        'X-Auth-Token': 'AT3',
      }),
    ).toEqual({
      accessToken: '***',
      refreshToken: '***',
      sessionToken: '***',
      data: { accessToken: '***' },
      'X-Auth-Token': '***',
    });
    expect(redactUrl('/p?accessToken=AT1&refresh-token=RT1&x=1')).toBe(
      '/p?accessToken=***&refresh-token=***&x=1',
    );
    expect(isSensitiveJsonPath('data.accessToken')).toBe(true);
    expect(isSensitiveJsonPath('data.name')).toBe(false);
  });

  it('审计与知识条目落盘前脱敏', () => {
    const project = createTestProject();
    dirs.push(path.dirname(path.dirname(project.dir)));
    const audit = new AuditLog(project, 'run');
    audit.record({
      kind: 'case',
      action: 'http',
      effect: 'read',
      decision: 'allow',
      url: 'https://demo.test/api?token=secret-token&x=1',
    });
    expect(JSON.stringify(audit.events)).not.toContain('secret-token');
    expect(JSON.stringify(readProjectAudit(project))).not.toContain('secret-token');

    const store = new KnowledgeStore(project);
    const created = store.upsert({
      type: 'page',
      title: '页面',
      details: { requests: [{ url: 'https://demo.test/api?access_token=abc&x=1' }] },
      sources: [{ kind: 'runtime', locator: 'https://demo.test/?session=def' }],
    });
    const entry = store.require(created.entry.id);
    expect(JSON.stringify(entry.details)).not.toContain('abc');
    expect(JSON.stringify(entry.sources)).not.toContain('def');
    expect(JSON.stringify(entry.details)).toContain('***');
  });

  it('报告与结构化结果落盘前脱敏', () => {
    const project = createTestProject();
    dirs.push(path.dirname(path.dirname(project.dir)));
    const result: RunResult = {
      run_id: 'run',
      kind: 'case',
      project: 'demo',
      started_at: '2026-01-01T00:00:00.000Z',
      finished_at: '2026-01-01T00:00:01.000Z',
      status: 'passed',
      summary: { total: 1, passed: 1, failed: 0, blocked: 0 },
      steps: [
        {
          index: 1,
          id: 's',
          action: 'goto',
          status: 'passed',
          started_at: '2026-01-01T00:00:00.000Z',
          duration_ms: 1,
          target: 'https://demo.test/?token=abc',
          assertions: [],
          readback: { url: 'https://demo.test/?session=def' },
          evidence: [],
        },
      ],
      blockers: [],
      evidence_dir: '',
      audit_file: '',
    };
    const runDir = path.join(project.dir, 'iterations', '2026-01', 'runs', 'run');
    const files = writeRunArtifacts(project, runDir, result);
    const rawResult = fs.readFileSync(files.resultFile, 'utf8');
    const markdown = fs.readFileSync(files.reportFile, 'utf8');
    expect(rawResult).not.toContain('abc');
    expect(rawResult).not.toContain('def');
    expect(markdown).not.toContain('abc');
    expect(markdown).not.toContain('def');
    expect(markdown).toContain('***');
  });
});

describe('windows script encoding', () => {
  it('install.bat 使用 chcp 65001 与 CRLF，install.ps1 使用 UTF-8 BOM', () => {
    const bat = fs.readFileSync('scripts/install.bat');
    expect(bat.toString('utf8').split('\r\n')[0]).toBe('chcp 65001 >nul');
    expect(bat.includes(Buffer.from('\r\n'))).toBe(true);
    expect(bat.toString('utf8').replace(/\r\n/g, '')).not.toContain('\n');

    const ps1 = fs.readFileSync('scripts/install.ps1');
    expect([...ps1.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
  });
});