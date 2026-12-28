import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

const V2_ARCHIVE_DIR = path.join(process.cwd(), 'docs', 'contracts', 'contract-v2');
const V2_MANIFEST_FILE = path.join(V2_ARCHIVE_DIR, 'MANIFEST.json');
const V1_ARCHIVE_DIR = path.join(process.cwd(), 'docs', 'contracts', 'contract-v1');
const V1_MANIFEST_FILE = path.join(V1_ARCHIVE_DIR, 'MANIFEST.json');

const FROZEN_V2_DOC_SHAS: Record<string, string> = {
  'docs/contracts/contract-v2/api-contract.md':
    'f1836a54f9bdc1f3d1c6cb2d8699ea9364b4a5980bac417c265b26ad8936be9a',
  'docs/contracts/contract-v2/design.md':
    '91852fd42b86df6d6ddfc8f1e1035b650d5ba3cb64894e3e8d07d5cc9dae77fa',
  'docs/contracts/contract-v2/db-change.md':
    '6ccee22c1875f743f5ecc77a165ab68753668a450eb222869e81d408e187bf7e',
  'docs/contracts/contract-v2/README.md':
    '12bfeb422d72060f41d82b4354bf8d4a716a9c0f59e100a31c18a07d33255dcf',
};

const CONTRACT_EXAMPLE_PATTERN =
  /^(?:brain-|cancel-request|cleanup-ledger|config\.|evaluation-|input-bundle|knowledge-|plan-approval|system-model|task-state|test-case|test-plan|verdict|write-)/;

interface ManifestFile {
  path: string;
  sha256: string;
  bytes: number;
}

interface Manifest {
  contract: string;
  files: ManifestFile[];
}

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const absolute = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(absolute, out);
    } else if (entry.isFile()) {
      out.push(absolute);
    }
  }
  return out;
}

function relative(file: string): string {
  return path.relative(process.cwd(), file).split(path.sep).join('/');
}

describe('契约归档清单一致性', () => {
  const manifest = JSON.parse(fs.readFileSync(V2_MANIFEST_FILE, 'utf8')) as Manifest;

  it('files[] 逐项匹配 SHA-256 与字节数', () => {
    expect(manifest.contract).toBe('contract-v2');
    expect(manifest.files.length).toBeGreaterThan(0);
    for (const entry of manifest.files) {
      const absolute = path.join(process.cwd(), entry.path);
      expect(fs.existsSync(absolute), entry.path).toBe(true);
      const buffer = fs.readFileSync(absolute);
      expect(buffer.length, entry.path).toBe(entry.bytes);
      expect(crypto.createHash('sha256').update(buffer).digest('hex'), entry.path).toBe(
        entry.sha256,
      );
    }
  });

  it('归档文档、schemas/v1 与 examples 无未登记文件且无登记缺失', () => {
    const actual = [
      ...walk(V2_ARCHIVE_DIR).filter((file) => file !== V2_MANIFEST_FILE),
      ...walk(path.join(process.cwd(), 'schemas', 'v1')),
      ...walk(path.join(process.cwd(), 'examples')),
    ]
      .map(relative)
      .sort();
    const registered = manifest.files.map((entry) => entry.path).sort();
    expect(registered).toEqual(actual);
  });

  it('四篇冻结稿字节与 SHA-256 符合冻结值', () => {
    for (const [file, expectedSha] of Object.entries(FROZEN_V2_DOC_SHAS)) {
      const buffer = fs.readFileSync(path.join(process.cwd(), file));
      expect(crypto.createHash('sha256').update(buffer).digest('hex'), file).toBe(expectedSha);
      const entry = manifest.files.find((item) => item.path === file);
      expect(entry, file).toBeDefined();
      expect(entry?.sha256, file).toBe(expectedSha);
      expect(entry?.bytes, file).toBe(buffer.length);
    }
  });

  it('归档清单覆盖 24 个 Schema 与 23 个契约示例', () => {
    const schemas = manifest.files.filter(
      (entry) => entry.path.startsWith('schemas/v1/') && entry.path.endsWith('.schema.json'),
    );
    expect(schemas).toHaveLength(24);
    const examples = manifest.files.filter(
      (entry) =>
        entry.path.startsWith('examples/') &&
        entry.path.split('/').length === 2 &&
        CONTRACT_EXAMPLE_PATTERN.test(entry.path.slice('examples/'.length)),
    );
    expect(examples).toHaveLength(23);
  });

  it('contract-v1 归档保持只读留档：文档哈希与原始清单一致', () => {
    const v1Manifest = JSON.parse(fs.readFileSync(V1_MANIFEST_FILE, 'utf8')) as Manifest;
    expect(v1Manifest.contract).toBe('contract-v1');
    const archived = v1Manifest.files.filter((entry) =>
      entry.path.startsWith('docs/contracts/contract-v1/'),
    );
    expect(archived).toHaveLength(5);
    for (const entry of archived) {
      const buffer = fs.readFileSync(path.join(process.cwd(), entry.path));
      expect(buffer.length, entry.path).toBe(entry.bytes);
      expect(crypto.createHash('sha256').update(buffer).digest('hex'), entry.path).toBe(
        entry.sha256,
      );
    }
  });
});
