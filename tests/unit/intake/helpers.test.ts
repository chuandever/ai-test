import fs from 'node:fs';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { V1Error } from '../../../src/contracts/errors.js';
import {
  areaForMaterialKind,
  assignGapIds,
  baseName,
  createDefaultAdapterRegistry,
  dedupeGaps,
  extractTextDocument,
  getDefaultAdapterRegistry,
  InputAdapterRegistry,
  isBundleSecretRef,
  makeGap,
  readBinarySource,
  readTextSource,
  resolveLocalPath,
  sanitizeLocator,
  assertSafeEndpointValue,
  sanitizeText,
  unsafeUrlReason,
  stripExtension,
  truncateText,
  validateCredentialRefs,
  assertCredentialRef,
} from '../../../src/intake/index.js';
import { cleanup, tempDir } from '../../helpers.js';

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length > 0) {
    cleanup(dirs.pop() as string);
  }
});

describe('intake gaps 与 credentials', () => {
  it('缺口去重、ID 稳定分配与区域映射', () => {
    const first = makeGap('a', 'degrading', 'requirement', 'm', 'i');
    const dup = makeGap('a', 'degrading', 'requirement', 'm', 'i');
    const second = makeGap('b', 'info', 'code', 'm2', 'i2', { needed_from: 'x', question_id: 'q' });
    const deduped = dedupeGaps([first, dup, second]);
    expect(deduped).toHaveLength(2);
    expect(deduped[1]?.needed_from).toBe('x');
    const assigned = assignGapIds([
      { ...first, gap_id: 'gap-001' },
      { ...second, gap_id: 'gap-001' },
      { ...first, code: 'c' },
    ]);
    expect(assigned.map((gap) => gap.gap_id)).toEqual(['gap-001', 'gap-002', 'gap-003']);
    expect(assignGapIds([])).toEqual([]);
    expect(areaForMaterialKind('requirement')).toBe('requirement');
    expect(areaForMaterialKind('legacy_case')).toBe('requirement');
    expect(areaForMaterialKind('ui_design')).toBe('design');
    expect(areaForMaterialKind('image')).toBe('design');
    expect(areaForMaterialKind('code_ref')).toBe('code');
    expect(areaForMaterialKind('env_note')).toBe('environment');
    expect(areaForMaterialKind('doc')).toBe('requirement');
  });

  it('凭据引用只接受 env:/file: 形式', () => {
    expect(isBundleSecretRef('env:AITEST_PASSWORD')).toBe(true);
    expect(isBundleSecretRef('file:secrets.txt#pwd')).toBe(true);
    expect(isBundleSecretRef('plain')).toBe(false);
    expect(assertCredentialRef('env:U', 'field')).toBe('env:U');
    expect(() => assertCredentialRef('plain', 'field')).toThrowError(V1Error);
    expect(() => validateCredentialRefs(undefined, 'field')).not.toThrow();
    expect(() => validateCredentialRefs({ username: 'env:U' }, 'field')).not.toThrow();
    expect(() => validateCredentialRefs({ username: '明文' }, 'field')).toThrowError(V1Error);
    expect(() => validateCredentialRefs('bad' as unknown as Record<string, unknown>, 'field')).toThrowError('凭据引用块');
    expect(() => validateCredentialRefs({ password: null } as unknown as Record<string, unknown>, 'field')).not.toThrow();
    expect(sanitizeLocator('https://user:pass@example.test/a?token=secret')).not.toContain('secret');
    expect(sanitizeLocator(' req.md ')).toBe('req.md');
    expect(sanitizeLocator('https://user:pass@example.test/a?token=secret')).not.toContain('user');
    expect(sanitizeLocator('https://user:pass@example.test/a?token=secret')).not.toContain('pass');
    expect(unsafeUrlReason('not a url')).toBeUndefined();
    expect(unsafeUrlReason('http://user:pass@x.test')).toBe('userinfo');
    expect(unsafeUrlReason('http://x.test/?token=1')).toBe('query');
    expect(unsafeUrlReason('/login?token=1', 'http://placeholder.local')).toBe('query');
    expect(sanitizeText('访问 https://user:pass@x.test/a?token=secret 与 https://x.test/?token=t2')).not.toContain(
      'secret',
    );
    expect(sanitizeText('访问 https://user:pass@x.test/a?token=secret')).not.toContain('pass');
    expect(() => assertSafeEndpointValue(123, 'field')).not.toThrow();
    expect(() => assertSafeEndpointValue('/login?token=x', 'field')).toThrow('不得包含凭据');
    expect(() => assertSafeEndpointValue('token=x', 'field')).toThrow('不得包含凭据');
    expect(() => assertSafeEndpointValue('/login', 'field')).not.toThrow();
  });
});

describe('adapter registry', () => {
  it('默认注册表、显式适配器与未知回退', () => {
    const registry = createDefaultAdapterRegistry();
    expect(registry).toBeInstanceOf(InputAdapterRegistry);
    expect(getDefaultAdapterRegistry()).toBe(getDefaultAdapterRegistry());
    expect(registry.list().length).toBe(7);
    expect(registry.get('text-structured')?.kind).toBe('text-structured');
    expect(registry.get('missing')).toBeUndefined();
    expect(registry.resolve({ kind: 'doc', source: { kind: 'text', locator: 'x' } }).adapter.kind).toBe(
      'text-structured',
    );
    expect(
      registry.resolve({
        kind: 'requirement',
        adapter: 'requirement-markdown',
        source: { kind: 'text', locator: 'x' },
      }).adapter.kind,
    ).toBe('requirement-markdown');
    const fallback = registry.resolve({
      kind: 'doc',
      adapter: 'not-exist',
      source: { kind: 'text', locator: 'x' },
    });
    expect(fallback.adapter.kind).toBe('text-structured');
    expect(fallback.gap?.code).toBe('adapter_unknown');
    expect(() =>
      registry.resolve({ kind: 'unknown' as 'doc', source: { kind: 'text', locator: 'x' } }),
    ).toThrowError(V1Error);
  });
});

describe('source 工具函数', () => {
  it('路径、截断与文本/二进制读取', () => {
    const dir = tempDir('aitest-source-');
    dirs.push(dir);
    expect(resolveLocalPath('file:sub/a.md', dir)).toBe(path.join(dir, 'sub/a.md'));
    expect(resolveLocalPath('/abs/a.md', dir)).toBe('/abs/a.md');
    expect(baseName('https://x.test/a/b.md?token=1#top')).toBe('b.md');
    expect(stripExtension('a.md')).toBe('a');
    expect(stripExtension('noext')).toBe('noext');
    expect(truncateText('  ' + 'x'.repeat(20) + '  ', 5)).toBe('xxxxx…');
    expect(truncateText('abc', 10)).toBe('abc');

    const ctx = { now: new Date('2026-12-25T05:00:00.000Z'), baseDir: dir };
    const inline = readBinarySource({ kind: 'image', source: { kind: 'text', locator: 'x' }, content: 'abc' }, ctx);
    expect(inline.ok).toBe(true);
    const wrongKind = readBinarySource({ kind: 'image', source: { kind: 'url', locator: 'https://x.test/a.png' } }, ctx);
    expect(wrongKind.ok).toBe(false);
    fs.writeFileSync(path.join(dir, 'data.bin'), Buffer.from([1, 2, 3]));
    const fileBinary = readBinarySource({ kind: 'image', source: { kind: 'file', locator: 'data.bin' } }, ctx);
    expect(fileBinary.ok).toBe(true);
    if (fileBinary.ok) {
      expect(fileBinary.sourcePath).toContain('data.bin');
    }
    const missingBinary = readBinarySource({ kind: 'image', source: { kind: 'file', locator: 'no.bin' } }, ctx);
    expect(missingBinary.ok).toBe(false);

    const missingText = readTextSource({ kind: 'doc', source: { kind: 'file', locator: 'no.md' } }, ctx);
    expect(missingText.ok).toBe(false);
    const textFile = readTextSource(
      { kind: 'doc', source: { kind: 'file', locator: 'x.md' }, content: 'inline' },
      ctx,
    );
    expect(textFile.ok).toBe(true);
  });

  it('extractTextDocument 处理非对象 JSON/YAML 与无扩展名标题', () => {
    const strJson = extractTextDocument('"just string"', 'x.json', '标题');
    expect(strJson.format).toBe('text');
    expect(strJson.title).toBe('标题');
    const numYaml = extractTextDocument('42', 'x.yaml', 'Y');
    expect(numYaml.format).toBe('text');
    const html = extractTextDocument('<html><body><h2>H2</h2><p>a&nbsp;b</p></body></html>', 'x.html');
    expect(html.title).toBe('H2');
    expect(html.text).toContain('a b');
    const mdNoExt = extractTextDocument('# 标题\n正文', 'inline');
    expect(mdNoExt.format).toBe('markdown');
  });
});
