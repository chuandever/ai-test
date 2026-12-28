import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { computeResourceHash, environmentMeta, versionMeta } from '../../src/core/runMeta.js';
import { cleanup, createTestProject } from '../helpers.js';
import { TOOL_VERSION } from '../../src/core/version.js';

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length > 0) {
    cleanup(dirs.pop() as string);
  }
});

describe('run metadata', () => {
  it('读取环境并在缺失时返回 null', () => {
    const project = createTestProject({ baseUrl: 'http://demo.test' });
    dirs.push(path.dirname(path.dirname(project.dir)));
    expect(environmentMeta(project)).toEqual({
      id: 'demo-test',
      base_url: 'http://demo.test',
    });
    project.data.environments = [];
    expect(environmentMeta(project)).toBeNull();
  });

  it('对规范化快照计算稳定 sha256', () => {
    const first = computeResourceHash({ pages: [{ url: 'http://a', title: 'A' }] });
    const second = computeResourceHash({ pages: [{ title: 'A', url: 'http://a' }] });
    expect(first).toEqual(second);
    expect(first.algorithm).toBe('sha256');
    expect(first.scope).toBe('snapshot+requests');
    expect(first.value).toMatch(/^[0-9a-f]{64}$/);
  });

  it('汇总工具、源码与环境版本', () => {
    const project = createTestProject({ baseUrl: 'http://demo.test' });
    dirs.push(path.dirname(path.dirname(project.dir)));
    const version = versionMeta(project);
    expect(version.tool).toBe(TOOL_VERSION);
    expect(version.sources).toEqual([]);
    expect(version.environment).toBe('http://demo.test');
    expect(version.tool_build?.git_commit).toMatch(/^[0-9a-f]{7,40}$|^unknown$/);
    expect(version.tool_build?.artifact_sha256).toMatch(/^[0-9a-f]{64}$|^unknown$/);
    expect(version.tool_build?.source).toMatch(/^(env|build-info|git|artifact|none)$/);
  });
});
