import fs from 'node:fs';
import { describe, expect, it } from 'vitest';

import { TOOL_VERSION } from '../../src/core/version.js';

describe('tool version', () => {
  it('与 package.json 保持一致', () => {
    const manifest = JSON.parse(fs.readFileSync('package.json', 'utf8')) as { version: string };
    expect(TOOL_VERSION).toBe(manifest.version);
  });
});
