import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

const ARCHIVE_DIR = path.join(process.cwd(), 'docs', 'contracts', 'contract-v1');
const MANIFEST_FILE = path.join(ARCHIVE_DIR, 'MANIFEST.json');

interface ManifestFile {
  path: string;
  sha256: string;
  bytes: number;
}

interface Manifest {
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
  const manifest = JSON.parse(fs.readFileSync(MANIFEST_FILE, 'utf8')) as Manifest;

  it('files[] 逐项匹配 SHA-256 与字节数', () => {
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
      ...walk(ARCHIVE_DIR).filter((file) => file !== MANIFEST_FILE),
      ...walk(path.join(process.cwd(), 'schemas', 'v1')),
      ...walk(path.join(process.cwd(), 'examples')),
    ]
      .map(relative)
      .sort();
    const registered = manifest.files.map((entry) => entry.path).sort();
    expect(registered).toEqual(actual);
  });
});
