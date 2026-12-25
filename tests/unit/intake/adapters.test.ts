import fs from 'node:fs';
import path from 'node:path';
import { deflateSync } from 'node:zlib';

import YAML from 'yaml';

import { afterEach, describe, expect, it } from 'vitest';

import { V1Error } from '../../../src/contracts/errors.js';
import { buildSourceIndex } from '../../../src/indexer/indexer.js';
import { writeSourceRecord } from '../../../src/core/sources.js';
import { CodeRefAdapter } from '../../../src/intake/adapters/codeRef.js';
import { EnvNoteAdapter } from '../../../src/intake/adapters/envNote.js';
import { LegacyCaseAdapter } from '../../../src/intake/adapters/legacyCase.js';
import { PdfAdapter, extractPdfText } from '../../../src/intake/adapters/pdf.js';
import { RequirementAdapter } from '../../../src/intake/adapters/requirement.js';
import { TextAdapter } from '../../../src/intake/adapters/text.js';
import { UiDesignAdapter } from '../../../src/intake/adapters/uiDesign.js';
import type { IntakeAdapterContext, IntakeMaterialInput } from '../../../src/intake/types.js';
import { cleanup, createTestProject, tempDir } from '../../helpers.js';

const dirs: string[] = [];
const contexts: IntakeAdapterContext[] = [];

function workDir(): string {
  const dir = tempDir('aitest-intake-');
  dirs.push(dir);
  const ctx: IntakeAdapterContext = {
    baseDir: dir,
    now: new Date('2026-12-25T05:00:00.000Z'),
    env: { DOC_ENV: '环境说明正文', EMPTY_ENV: '' },
  };
  contexts.push(ctx);
  return dir;
}

afterEach(() => {
  while (dirs.length > 0) {
    cleanup(dirs.pop() as string);
  }
  contexts.length = 0;
});

function input(overrides: Partial<IntakeMaterialInput> = {}): IntakeMaterialInput {
  return {
    material_id: 'mat-001',
    kind: 'doc',
    source: { kind: 'text', locator: 'inline' },
    ...overrides,
  };
}

function ctxFor(dir: string, extra: Partial<IntakeAdapterContext> = {}): IntakeAdapterContext {
  return { baseDir: dir, now: new Date('2026-12-25T05:00:00.000Z'), env: { DOC_ENV: '环境说明正文' }, ...extra };
}

function makePdf(content: string, options: { compress?: boolean } = {}): Buffer {
  const body = content;
  const stream = options.compress ? deflateSync(Buffer.from(body, 'latin1')) : Buffer.from(body, 'latin1');
  const filter = options.compress ? '/Filter /FlateDecode ' : '';
  return Buffer.concat([
    Buffer.from('%PDF-1.4\n1 0 obj\n<< /Length ' + stream.length + ' ' + filter + '>>\nstream\n', 'latin1'),
    stream,
    Buffer.from('\nendstream\nendobj\n%%EOF\n', 'latin1'),
  ]);
}

describe('TextAdapter / RequirementAdapter', () => {
  it('抽取 Markdown、HTML、JSON 与普通文本', () => {
    const adapter = new TextAdapter();
    const md = adapter.normalize(input({ content: '# 需求标题\n\n第一段说明\n\n## 细节\n更多' }), ctxFor(workDir()));
    expect(md.extracted.status).toBe('ok');
    expect(md.title).toBe('需求标题');
    expect(md.contentExtension).toBe('.md');
    expect(md.extracted.summary).toContain('第一段说明');

    const html = adapter.normalize(
      input({
        kind: 'history_note',
        source: { kind: 'text', locator: 'page.html' },
        content: '<html><head><title>文档标题</title></head><body><h1>主标题</h1><p>Hello &amp; world</p><script>evil()</script></body></html>',
      }),
      ctxFor(workDir()),
    );
    expect(html.title).toBe('主标题');
    expect(html.extracted.text).toContain('Hello & world');
    expect(html.extracted.text).not.toContain('evil');
    expect(html.contentExtension).toBe('.html');

    const json = adapter.normalize(
      input({ kind: 'legacy_defect', source: { kind: 'text', locator: 'bug.json' }, content: JSON.stringify({ title: '缺陷记录', status: 'open' }) }),
      ctxFor(workDir()),
    );
    expect(json.title).toBe('缺陷记录');
    expect(json.extracted.summary).toContain('结构化文档');
    expect(json.contentExtension).toBe('.json');

    const yaml = adapter.normalize(
      input({ kind: 'doc', source: { kind: 'text', locator: 'note.yaml' }, content: 'name: 说明\nvalue: 1' }),
      ctxFor(workDir()),
    );
    expect(yaml.title).toBe('说明');
    expect(yaml.contentExtension).toBe('.yaml');

    const array = adapter.normalize(
      input({ source: { kind: 'text', locator: 'list.json' }, content: '[1,2,3]' }),
      ctxFor(workDir()),
    );
    expect(array.extracted.summary).toContain('数组 3 项');

    const fallback = adapter.normalize(
      input({ source: { kind: 'text', locator: 'broken.json' }, content: '{not json' }),
      ctxFor(workDir()),
    );
    expect(fallback.extracted.status).toBe('ok');
    expect(fallback.contentExtension).toBe('.txt');

    const plain = adapter.normalize(
      input({ source: { kind: 'text', locator: 'readme.txt' }, content: '纯文本内容' }),
      ctxFor(workDir()),
    );
    expect(plain.title).toBe('readme');
    expect(plain.extracted.summary).toBe('纯文本内容');
  });

  it('文件/环境变量来源、缺失内容与空内容均显式降级', () => {
    const dir = workDir();
    fs.writeFileSync(path.join(dir, 'req.md'), '# 文件需求\n内容', 'utf8');
    fs.mkdirSync(path.join(dir, 'folder'));
    const adapter = new RequirementAdapter();
    const fromFile = adapter.normalize(
      input({ kind: 'requirement', source: { kind: 'file', locator: 'req.md' } }),
      ctxFor(dir),
    );
    expect(fromFile.extracted.status).toBe('ok');
    expect(fromFile.extracted.summary).toContain('需求：');
    expect(fromFile.title).toBe('文件需求');

    const fromEnv = new TextAdapter().normalize(
      input({ source: { kind: 'env', locator: 'DOC_ENV' } }),
      ctxFor(dir),
    );
    expect(fromEnv.extracted.status).toBe('ok');
    expect(fromEnv.extracted.text).toBe('环境说明正文');

    const emptyEnv = new TextAdapter().normalize(
      input({ source: { kind: 'env', locator: 'EMPTY_ENV' } }),
      ctxFor(dir),
    );
    expect(emptyEnv.extracted.status).toBe('degraded');
    expect(emptyEnv.gaps[0]?.code).toBe('material_unreadable');

    const missingEnv = new TextAdapter().normalize(
      input({ source: { kind: 'env', locator: 'NOPE' } }),
      ctxFor(dir),
    );
    expect(missingEnv.gaps[0]?.code).toBe('material_unreadable');

    for (const bad of [
      input({ source: { kind: 'file', locator: 'missing.md' } }),
      input({ source: { kind: 'file', locator: 'folder' } }),
      input({ source: { kind: 'url', locator: 'https://example.test/req' } }),
      input({ source: { kind: 'repo', locator: 'demo' } }),
      input({ source: { kind: 'text', locator: 'inline' }, content: undefined }),
      input({ source: { kind: 'unknown' as 'text', locator: 'x' }, content: undefined }),
    ]) {
      const outcome = new TextAdapter().normalize(bad, ctxFor(dir));
      expect(outcome.extracted.status).toBe('degraded');
      expect(outcome.gaps.length).toBeGreaterThan(0);
    }

    const empty = new TextAdapter().normalize(input({ content: '   ' }), ctxFor(dir));
    expect(empty.extracted.status).toBe('degraded');
    expect(empty.gaps[0]?.code).toBe('material_empty');
  });
});

describe('UiDesignAdapter', () => {
  it('旁路描述、原图与缺失场景', () => {
    const dir = workDir();
    const adapter = new UiDesignAdapter();
    const inline = adapter.normalize(
      input({ kind: 'ui_design', source: { kind: 'text', locator: 'login.png' }, content: '登录页：账号与口令输入框' }),
      ctxFor(dir),
    );
    expect(inline.extracted.status).toBe('ok');
    expect(inline.extracted.summary).toContain('登录页');
    expect(inline.gaps).toEqual([]);

    fs.writeFileSync(path.join(dir, 'design.md'), '设计说明来自文件', 'utf8');
    const sidecarFile = adapter.normalize(
      input({ kind: 'ui_design', source: { kind: 'text', locator: 'x.png' }, sidecar: 'file:design.md' }),
      ctxFor(dir),
    );
    expect(sidecarFile.extracted.text).toBe('设计说明来自文件');

    const sidecarMissing = adapter.normalize(
      input({ kind: 'ui_design', source: { kind: 'text', locator: 'x.png' }, sidecar: 'file:missing.md', content: '备用说明' }),
      ctxFor(dir),
    );
    expect(sidecarMissing.gaps[0]?.code).toBe('material_unreadable');
    expect(sidecarMissing.extracted.text).toBe('备用说明');

    fs.writeFileSync(path.join(dir, 'screen.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    const noDesc = adapter.normalize(
      input({ kind: 'image', source: { kind: 'file', locator: 'screen.png' } }),
      ctxFor(dir),
    );
    expect(noDesc.extracted.status).toBe('degraded');
    expect(noDesc.gaps[0]?.code).toBe('ui_design_no_sidecar');
    expect(noDesc.sourceFile).toContain('screen.png');
    expect(noDesc.sha256).toMatch(/^[0-9a-f]{64}$/);

    const missingFile = adapter.normalize(
      input({ kind: 'ui_design', source: { kind: 'file', locator: 'none.png' } }),
      ctxFor(dir),
    );
    expect(missingFile.extracted.status).toBe('degraded');
    expect(missingFile.gaps[0]?.code).toBe('material_unreadable');

    const missingFileWithDesc = adapter.normalize(
      input({ kind: 'ui_design', source: { kind: 'file', locator: 'none.png' }, sidecar: '说明' }),
      ctxFor(dir),
    );
    expect(missingFileWithDesc.extracted.status).toBe('degraded');
    expect(missingFileWithDesc.extracted.text).toBe('说明');

    const url = adapter.normalize(
      input({ kind: 'ui_design', source: { kind: 'url', locator: 'https://example.test/a.png' } }),
      ctxFor(dir),
    );
    expect(url.gaps[0]?.code).toBe('material_url_not_fetched');

    const noSource = adapter.normalize(
      input({ kind: 'ui_design', source: { kind: 'text', locator: 'a.png' } }),
      ctxFor(dir),
    );
    expect(noSource.gaps[0]?.code).toBe('material_unreadable');
  });
});

describe('PdfAdapter', () => {
  it('接受 pdf 类型材料', () => {
    const adapter = new PdfAdapter();
    expect(adapter.accepts(input({ kind: 'pdf' }))).toBe(true);
    expect(adapter.accepts(input({ kind: 'image' }))).toBe(false);
  });

  it('抽取明文流、压缩流与 TJ 数组文本', () => {
    const direct = makePdf('BT (Hello PDF) Tj ET');
    expect(extractPdfText(direct)).toBe('Hello PDF');

    const compressed = makePdf('BT [(Line) -20 (One)] TJ (Second\\nLine) Tj ET', { compress: true });
    expect(extractPdfText(compressed)).toContain('Line One');
    expect(extractPdfText(compressed)).toContain('Second');

    const escaped = makePdf('BT (A\\(B\\)\\\\C\\101) Tj ET');
    expect(extractPdfText(escaped)).toBe('A(B)\\CA');
    expect(extractPdfText(Buffer.from('not a pdf'))).toBe('');
    const broken = Buffer.concat([
      Buffer.from('%PDF-1.4\n<< /Filter /FlateDecode >>\nstream\nnot-zlib\nendstream\n', 'latin1'),
    ]);
    expect(extractPdfText(broken)).toBe('');
    const unterminated = Buffer.from('%PDF-1.4\nstream\ndata', 'latin1');
    expect(extractPdfText(unterminated)).toBe('');
    const crlf = Buffer.from('%PDF-1.4\nstream\r\n(CRLF) Tj\r\nendstream', 'latin1');
    expect(extractPdfText(crlf)).toBe('CRLF');
    const crOnly = Buffer.from('%PDF-1.4\nstream\r(CR) Tj\rendstream', 'latin1');
    expect(extractPdfText(crOnly)).toBe('CR');
    const escapes = makePdf('BT (A\\rB\\tC\\bD\\fE\\\nF\\q\\101) Tj ET');
    expect(extractPdfText(escapes)).toBe('A\rB C\bD\fEFqA');
    const trailing = makePdf('BT (X\\');
    expect(extractPdfText(trailing)).toBe('');
  });

  it('适配器处理文本、无文本层、非法文件与读取失败', () => {
    const dir = workDir();
    fs.writeFileSync(path.join(dir, 'ok.pdf'), makePdf('BT (Requirement text) Tj ET'));
    fs.writeFileSync(path.join(dir, 'scan.pdf'), makePdf('BT ET'));
    fs.writeFileSync(path.join(dir, 'bad.pdf'), Buffer.from('plain file'));
    const adapter = new PdfAdapter();
    const ok = adapter.normalize(input({ kind: 'pdf', source: { kind: 'file', locator: 'ok.pdf' } }), ctxFor(dir));
    expect(ok.extracted.status).toBe('ok');
    expect(ok.extracted.text).toContain('Requirement text');
    expect(ok.contentExtension).toBe('.txt');

    const scan = adapter.normalize(input({ kind: 'pdf', source: { kind: 'file', locator: 'scan.pdf' } }), ctxFor(dir));
    expect(scan.extracted.status).toBe('degraded');
    expect(scan.gaps[0]?.code).toBe('pdf_no_text_layer');
    expect(scan.sourceFile).toContain('scan.pdf');

    const bad = adapter.normalize(input({ kind: 'pdf', source: { kind: 'file', locator: 'bad.pdf' } }), ctxFor(dir));
    expect(bad.gaps[0]?.code).toBe('material_unreadable');

    const missing = adapter.normalize(input({ kind: 'pdf', source: { kind: 'file', locator: 'missing.pdf' } }), ctxFor(dir));
    expect(missing.gaps[0]?.code).toBe('material_unreadable');
  });
});

describe('CodeRefAdapter', () => {
  it('接受 code_ref 类型材料', () => {
    const adapter = new CodeRefAdapter();
    expect(adapter.accepts(input({ kind: 'code_ref' }))).toBe(true);
    expect(adapter.accepts(input({ kind: 'doc' }))).toBe(false);
  });

  it('优先使用显式摘要，其次使用源码索引或项目索引', () => {
    const dir = workDir();
    const adapter = new CodeRefAdapter();
    const explicit = adapter.normalize(
      input({
        kind: 'code_ref',
        index_name: 'demo',
        index_summary: 'routes: /items\napis: GET /api/items',
        source: { kind: 'repo', locator: 'https://example.test/demo.git', ref: 'main' },
      }),
      ctxFor(dir),
    );
    expect(explicit.extracted.status).toBe('ok');
    expect(explicit.extracted.structured_ref).toBe('source-index:demo');
    expect(explicit.extracted.text).toContain('/api/items');

    const unpinned = adapter.normalize(
      input({ kind: 'code_ref', index_name: 'demo', index_summary: 'x', source: { kind: 'repo', locator: 'demo' } }),
      ctxFor(dir),
    );
    expect(unpinned.gaps[0]?.code).toBe('code_ref_unpinned');

    const sourceIndexes = [
      {
        source: 'demo',
        kind: 'local' as const,
        commit: 'local-1234',
        indexed_at: '2026-12-25T00:00:00.000Z',
        files_scanned: 1,
        summary: { route: 1 },
        records: [
          { kind: 'route' as const, file: 'app.ts', line: 1, value: '/items', detail: 'get', ref: 'demo@local-1234:app.ts:1' },
        ],
      },
    ];
    const fromIndex = adapter.normalize(
      input({ kind: 'code_ref', source: { kind: 'repo', locator: 'demo', commit: 'abc' } }),
      ctxFor(dir, { sourceIndexes }),
    );
    expect(fromIndex.extracted.status).toBe('ok');
    expect(fromIndex.extracted.text).toContain('/items');

    const missing = adapter.normalize(
      input({ kind: 'code_ref', index_name: 'other', source: { kind: 'repo', locator: 'other', commit: 'abc' } }),
      ctxFor(dir, { sourceIndexes }),
    );
    expect(missing.extracted.status).toBe('degraded');
    expect(missing.gaps[0]?.code).toBe('code_index_unavailable');
  });

  it('复用项目源码记录、预建索引与本地目录', () => {
    const dir = workDir();
    const project = createTestProject({ name: 'coderef' });
    dirs.push(project.dir);
    project.data.sources.push('local-src');
    const srcDir = path.join(dir, 'srcapp');
    fs.mkdirSync(srcDir, { recursive: true });
    fs.writeFileSync(
      path.join(srcDir, 'app.ts'),
      "router.get('/items', handler);\nfetch('/api/items');\nconst payload = { name: 'title' };",
      'utf8',
    );
    writeSourceRecord(project, {
      id: 'local-src',
      name: 'local-src',
      kind: 'local',
      locator: srcDir,
      added_at: '2026-12-25T00:00:00.000Z',
      stack: ['typescript'],
      status: 'ready',
    });
    const adapter = new CodeRefAdapter();
    const fromRecord = adapter.normalize(
      input({ kind: 'code_ref', index_name: 'local-src', source: { kind: 'repo', locator: 'local-src', commit: 'abc' } }),
      ctxFor(dir, { project }),
    );
    expect(fromRecord.extracted.status).toBe('ok');
    expect(fromRecord.extracted.text).toContain('/api/items');

    fs.mkdirSync(path.join(project.dir, 'sources', 'index'), { recursive: true });
    fs.writeFileSync(
      path.join(project.dir, 'sources', 'index', 'prebuilt.json'),
      JSON.stringify({
        source: 'prebuilt',
        kind: 'local',
        commit: 'c1',
        indexed_at: '2026-12-25T00:00:00.000Z',
        files_scanned: 1,
        summary: { api: 1 },
        records: [{ kind: 'api', file: 'a.ts', line: 2, value: '/api/prebuilt', ref: 'p:c' }],
      }),
      'utf8',
    );
    const fromPrebuilt = adapter.normalize(
      input({ kind: 'code_ref', source: { kind: 'repo', locator: 'prebuilt', commit: 'c1' } }),
      ctxFor(dir, { project }),
    );
    expect(fromPrebuilt.extracted.text).toContain('/api/prebuilt');

    const localDir = path.join(dir, 'newlocal');
    fs.mkdirSync(localDir, { recursive: true });
    fs.writeFileSync(path.join(localDir, 'index.ts'), "axios.get('/api/local');", 'utf8');
    const fromLocal = adapter.normalize(
      input({ kind: 'code_ref', index_name: 'newlocal', source: { kind: 'file', locator: localDir } }),
      ctxFor(dir, { project }),
    );
    expect(fromLocal.extracted.text).toContain('/api/local');

    const notDir = path.join(dir, 'newlocal', 'index.ts');
    const notDirOutcome = adapter.normalize(
      input({ kind: 'code_ref', index_name: 'file-source', source: { kind: 'file', locator: notDir } }),
      ctxFor(dir, { project }),
    );
    expect(notDirOutcome.gaps[0]?.code).toBe('code_index_unavailable');

    const missing = adapter.normalize(
      input({ kind: 'code_ref', index_name: 'nothing', source: { kind: 'url', locator: 'https://example.test/repo' } }),
      ctxFor(dir, { project }),
    );
    expect(missing.gaps[0]?.code).toBe('code_index_unavailable');
  });

  it('索引构建异常降级为缺口', () => {
    const dir = workDir();
    const project = createTestProject({ name: 'badcode' });
    dirs.push(project.dir);
    fs.mkdirSync(path.join(project.dir, 'sources'), { recursive: true });
    fs.writeFileSync(path.join(project.dir, 'sources', 'broken.yaml'), ': : bad', 'utf8');
    project.data.sources.push('broken');
    const outcome = new CodeRefAdapter().normalize(
      input({ kind: 'code_ref', index_name: 'broken', source: { kind: 'repo', locator: 'broken' } }),
      ctxFor(dir, { project }),
    );
    expect(outcome.gaps[0]?.code).toBe('code_index_unavailable');
    void buildSourceIndex;
  });
});

describe('TextAdapter accepts', () => {
  it('按材料类型选择', () => {
    const text = new TextAdapter();
    expect(text.accepts(input({ kind: 'doc' }))).toBe(true);
    expect(text.accepts(input({ kind: 'history_note' }))).toBe(true);
    expect(text.accepts(input({ kind: 'requirement' }))).toBe(false);
    const requirement = new RequirementAdapter();
    expect(requirement.accepts(input({ kind: 'requirement' }))).toBe(true);
    expect(requirement.accepts(input({ kind: 'doc' }))).toBe(false);
    const ui = new UiDesignAdapter();
    expect(ui.accepts(input({ kind: 'ui_design' }))).toBe(true);
    expect(ui.accepts(input({ kind: 'image' }))).toBe(true);
    expect(ui.accepts(input({ kind: 'doc' }))).toBe(false);
    const legacy = new LegacyCaseAdapter();
    expect(legacy.accepts(input({ kind: 'legacy_case' }))).toBe(true);
    expect(legacy.accepts(input({ kind: 'doc' }))).toBe(false);
  });
});

describe('EnvNoteAdapter', () => {
  it('归一结构化环境说明、认证引用与入口', () => {
    const dir = workDir();
    const adapter = new EnvNoteAdapter();
    const yaml = adapter.normalize(
      input({
        kind: 'env_note',
        source: { kind: 'text', locator: 'env.yaml' },
        content: [
          'environment:',
          '  id: local',
          '  base_url: http://127.0.0.1:4173',
          '  allowed_hosts: [127.0.0.1]',
          '  auth:',
          '    enabled: true',
          '    login_path: /login',
          '    success_url_contains: /app',
          '    credential_refs:',
          '      username: env:AITEST_USER',
          '      password: file:secrets.txt#pwd',
          '  reset:',
          '    mode: script',
          '    ref: scripts/reset.sh',
          'entry_points:',
          '  - /login',
          '  - role: user',
          '    url: /app',
        ].join('\n'),
      }),
      ctxFor(dir),
    );
    expect(yaml.extracted.status).toBe('ok');
    expect(yaml.environment).toMatchObject({
      id: 'local',
      base_url: 'http://127.0.0.1:4173',
      allowed_hosts: ['127.0.0.1'],
      auth: {
        enabled: true,
        login_path: '/login',
        success_url_contains: '/app',
        credential_refs: { username: 'env:AITEST_USER', password: 'file:secrets.txt#pwd' },
      },
      reset: { mode: 'script', ref: 'scripts/reset.sh' },
    });
    expect(yaml.entry_points).toEqual([{ url: '/login' }, { role: 'user', url: '/app' }]);

    const flat = adapter.normalize(
      input({
        kind: 'env_note',
        source: { kind: 'text', locator: 'env.txt' },
        content: 'base_url: https://demo.test\nallowed_hosts: demo.test, localhost\nlogin_path: /login\nusername_ref: env:U\npassword_ref: env:P\nreset_mode: manual\n',
      }),
      ctxFor(dir),
    );
    expect(flat.environment?.allowed_hosts).toEqual(['demo.test', 'localhost']);
    expect(flat.environment?.auth?.enabled).toBe(true);
    expect(flat.environment?.auth?.credential_refs?.username).toBe('env:U');
    expect(flat.environment?.reset?.mode).toBe('manual');

    const json = adapter.normalize(
      input({
        kind: 'env_note',
        source: { kind: 'text', locator: 'env.json' },
        content: JSON.stringify({ id: 'j', base_url: 'http://j.test', auth_enabled: false, reset_mode: 'none' }),
      }),
      ctxFor(dir),
    );
    expect(json.environment?.id).toBe('j');
    expect(json.environment?.allowed_hosts).toEqual(['j.test']);
    expect(json.environment?.auth?.enabled).toBe(false);
  });

  it('拒绝明文凭据并显式降级无效环境说明', () => {
    const dir = workDir();
    const adapter = new EnvNoteAdapter();
    expect(() =>
      adapter.normalize(
        input({
          kind: 'env_note',
          source: { kind: 'text', locator: 'env.yaml' },
          content: 'base_url: http://x.test\nauth:\n  credential_refs:\n    username: env:U\n    password: plain-secret\n',
        }),
        ctxFor(dir),
      ),
    ).toThrowError(V1Error);

    const incomplete = adapter.normalize(
      input({ kind: 'env_note', source: { kind: 'text', locator: 'e.txt' }, content: 'login_path: /login' }),
      ctxFor(dir),
    );
    expect(incomplete.extracted.status).toBe('degraded');
    expect(incomplete.gaps[0]?.code).toBe('env_note_incomplete');
    expect(incomplete.environment).toBeUndefined();

    const invalidUrl = adapter.normalize(
      input({ kind: 'env_note', source: { kind: 'text', locator: 'e.txt' }, content: 'base_url: ftp://x.test' }),
      ctxFor(dir),
    );
    expect(invalidUrl.gaps[0]?.code).toBe('env_note_invalid');

    const invalidReset = adapter.normalize(
      input({
        kind: 'env_note',
        source: { kind: 'text', locator: 'e.txt' },
        content: 'base_url: http://x.test\nreset_mode: bogus\nauth:\n  credential_refs: [1]\n  login_path: /login',
      }),
      ctxFor(dir),
    );
    expect(invalidReset.environment?.reset).toBeUndefined();
    expect(invalidReset.gaps.filter((gap) => gap.code === 'env_note_invalid').length).toBe(2);

    const missing = adapter.normalize(
      input({ kind: 'env_note', source: { kind: 'file', locator: 'none.txt' } }),
      ctxFor(dir),
    );
    expect(missing.gaps[0]?.code).toBe('material_unreadable');

    const lineStyle = adapter.normalize(
      input({
        kind: 'env_note',
        source: { kind: 'text', locator: 'env.ini' },
        content: [
          '# 环境说明',
          'base_url = http://line.test:4173',
          'allowed_hosts = line.test,localhost',
          'auth.enabled = true',
          'auth.login_path = /login',
          'auth.credential_refs.username = env:U',
          'auth.credential_refs.password = env:P',
          'reset_mode = manual',
          'reset_ref = reset.sh',
          'flag = false',
          'count = 3',
          'not a key value line',
        ].join('\n'),
      }),
      ctxFor(dir),
    );
    expect(lineStyle.extracted.status).toBe('ok');
    expect(lineStyle.environment?.base_url).toBe('http://line.test:4173');
    expect(lineStyle.environment?.allowed_hosts).toEqual(['line.test', 'localhost']);
    expect(lineStyle.environment?.auth?.enabled).toBe(true);
    expect(lineStyle.environment?.auth?.credential_refs).toEqual({ username: 'env:U', password: 'env:P' });
    expect(lineStyle.environment?.reset).toEqual({ mode: 'manual', ref: 'reset.sh' });

    const malformedUrl = adapter.normalize(
      input({ kind: 'env_note', source: { kind: 'text', locator: 'e.txt' }, content: 'base_url: http://[bad' }),
      ctxFor(dir),
    );
    expect(malformedUrl.gaps.some((gap) => gap.code === 'env_note_invalid')).toBe(true);
    expect(adapter.accepts(input({ kind: 'env_note' }))).toBe(true);
    expect(adapter.accepts(input({ kind: 'doc' }))).toBe(false);
  });
});

describe('LegacyCaseAdapter', () => {
  it('输出可解析的 case@1 YAML 并带 source.kind=legacy_import，拒绝非法结构与不支持的 schema', () => {
    const dir = workDir();
    const adapter = new LegacyCaseAdapter();
    const ok = adapter.normalize(
      input({
        kind: 'legacy_case',
        source: { kind: 'text', locator: 'old.yaml' },
        content: [
          'schema: aitest/case@1',
          'id: tc-old',
          'title: 旧用例',
          'read_only: true',
          'steps:',
          '  - id: s1',
          '    action: goto',
          '    path: /login',
          'expected_items:',
          '  - id: e1',
          '    description: 登录页可见',
          '    criterion: machine',
        ].join('\n'),
      }),
      ctxFor(dir),
    );
    expect(ok.extracted.status).toBe('ok');
    expect(ok.extracted.structured_ref).toBe('legacy_case:tc-old');
    expect(ok.extracted.summary).toContain('步骤 1');
    expect(ok.contentExtension).toBe('.yaml');
    const parsed = YAML.parse(ok.extracted.text ?? '') as Record<string, unknown>;
    expect(parsed.schema).toBe('aitest/case@1');
    expect(parsed.id).toBe('tc-old');
    expect(parsed.source).toMatchObject({
      kind: 'legacy_import',
      source_file: 'old.yaml',
    });
    expect(String((parsed.source as Record<string, unknown>).source_sha256)).toMatch(/^[0-9a-f]{64}$/);
    expect(YAML.parse(ok.content ?? '')).toEqual(parsed);
    expect(ok.notes).toContain('旧用例仅作参考');

    const unsupported = adapter.normalize(
      input({ kind: 'legacy_case', source: { kind: 'text', locator: 'old.yaml' }, content: 'schema: aitest/case@2\nid: tc2\nsteps: []' }),
      ctxFor(dir),
    );
    expect(unsupported.gaps[0]?.code).toBe('legacy_case_unsupported');

    const broken = adapter.normalize(
      input({ kind: 'legacy_case', source: { kind: 'text', locator: 'old.yaml' }, content: '[unclosed' }),
      ctxFor(dir),
    );
    expect(broken.gaps[0]?.code).toBe('legacy_case_invalid');

    const missingFields = adapter.normalize(
      input({ kind: 'legacy_case', source: { kind: 'text', locator: 'old.yaml' }, content: 'schema: aitest/case@1\ntitle: 缺字段' }),
      ctxFor(dir),
    );
    expect(missingFields.gaps[0]?.code).toBe('legacy_case_invalid');

    const invalidExpected = adapter.normalize(
      input({
        kind: 'legacy_case',
        source: { kind: 'text', locator: 'old.yaml' },
        content: 'schema: aitest/case@1\nid: tc-bad\ntitle: 非法预期项\nsteps:\n  - id: s1\n    action: goto\n    path: /login\nexpected_items:\n  - id: e1\n',
      }),
      ctxFor(dir),
    );
    expect(invalidExpected.gaps[0]?.code).toBe('legacy_case_invalid');
    expect(invalidExpected.gaps[0]?.message).toContain('description');

    const missing = adapter.normalize(
      input({ kind: 'legacy_case', source: { kind: 'file', locator: 'none.yaml' } }),
      ctxFor(dir),
    );
    expect(missing.gaps[0]?.code).toBe('material_unreadable');
  });
});

void contexts;
