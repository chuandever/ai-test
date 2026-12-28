import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { resolveToolBuildInfo, toolBuildInfo } from '../../src/core/buildInfo.js';
import { cleanup, tempDir } from '../helpers.js';

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length > 0) {
    cleanup(dirs.pop() as string);
  }
});

function makeRoot(): string {
  const root = tempDir('aitest-build-info-');
  dirs.push(root);
  return root;
}

const COMMIT = '0123456789abcdef0123456789abcdef01234567';
const ARTIFACT = 'a'.repeat(64);

describe('core/buildInfo 工具构建来源', () => {
  it('无 git、无构建清单与产物时如实返回 unknown 与 none', () => {
    const root = makeRoot();
    expect(resolveToolBuildInfo({ root, env: {} })).toEqual({
      git_commit: 'unknown',
      artifact_sha256: 'unknown',
      source: 'none',
    });
  });

  it('环境变量优先且校验格式', () => {
    const root = makeRoot();
    expect(
      resolveToolBuildInfo({
        root,
        env: { AITEST_BUILD_COMMIT: COMMIT, AITEST_BUILD_ARTIFACT_SHA256: ARTIFACT },
      }),
    ).toEqual({ git_commit: COMMIT, artifact_sha256: ARTIFACT, source: 'env' });
    expect(
      resolveToolBuildInfo({
        root,
        env: { AITEST_BUILD_COMMIT: 'not-a-commit', AITEST_BUILD_ARTIFACT_SHA256: 'short' },
      }).source,
    ).toBe('none');
  });

  it('读取项目根与 dist 下的 build-info.json，损坏文件按不存在处理', () => {
    const root = makeRoot();
    fs.writeFileSync(path.join(root, 'build-info.json'), '{broken', 'utf8');
    expect(resolveToolBuildInfo({ root, env: {} }).source).toBe('none');

    fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
    fs.writeFileSync(
      path.join(root, 'dist', 'build-info.json'),
      JSON.stringify({ git_commit: COMMIT, artifact_sha256: ARTIFACT }),
      'utf8',
    );
    expect(resolveToolBuildInfo({ root, env: {} })).toEqual({
      git_commit: COMMIT,
      artifact_sha256: ARTIFACT,
      source: 'build-info',
    });
  });

  it('从 detached HEAD、松散引用与 packed-refs 读取 git commit', () => {
    const detached = makeRoot();
    fs.mkdirSync(path.join(detached, '.git'), { recursive: true });
    fs.writeFileSync(path.join(detached, '.git', 'HEAD'), `${COMMIT}\n`, 'utf8');
    expect(resolveToolBuildInfo({ root: detached, env: {} }).git_commit).toBe(COMMIT);

    const loose = makeRoot();
    fs.mkdirSync(path.join(loose, '.git', 'refs', 'heads'), { recursive: true });
    fs.writeFileSync(path.join(loose, '.git', 'HEAD'), 'ref: refs/heads/main\n', 'utf8');
    fs.writeFileSync(path.join(loose, '.git', 'refs', 'heads', 'main'), `${COMMIT}\n`, 'utf8');
    expect(resolveToolBuildInfo({ root: loose, env: {} })).toMatchObject({
      git_commit: COMMIT,
      source: 'git',
    });

    const packed = makeRoot();
    fs.mkdirSync(path.join(packed, '.git'), { recursive: true });
    fs.writeFileSync(path.join(packed, '.git', 'HEAD'), 'ref: refs/heads/main\n', 'utf8');
    fs.writeFileSync(
      path.join(packed, '.git', 'packed-refs'),
      `# pack-refs with: peeled\n${COMMIT} refs/heads/main\n^${'b'.repeat(40)}\n`,
      'utf8',
    );
    expect(resolveToolBuildInfo({ root: packed, env: {} }).git_commit).toBe(COMMIT);
  });

  it('解析 git worktree 的 .git 文件指针，异常指针回退 unknown', () => {
    const root = makeRoot();
    const realGit = path.join(root, 'real-git');
    fs.mkdirSync(realGit, { recursive: true });
    fs.writeFileSync(path.join(realGit, 'HEAD'), `${COMMIT}\n`, 'utf8');
    const worktree = path.join(root, 'worktree');
    fs.mkdirSync(worktree, { recursive: true });
    fs.writeFileSync(path.join(worktree, '.git'), `gitdir: ${path.relative(worktree, realGit)}\n`, 'utf8');
    expect(resolveToolBuildInfo({ root: worktree, env: {} }).git_commit).toBe(COMMIT);

    const invalid = makeRoot();
    fs.writeFileSync(path.join(invalid, '.git'), 'not-a-gitdir', 'utf8');
    expect(resolveToolBuildInfo({ root: invalid, env: {} }).source).toBe('none');
  });

  it('无 git 时回退到 dist/cli.js 的 sha256', () => {
    const root = makeRoot();
    fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
    const content = 'console.log("cli");\n';
    fs.writeFileSync(path.join(root, 'dist', 'cli.js'), content, 'utf8');
    const expected = crypto.createHash('sha256').update(content).digest('hex');
    expect(resolveToolBuildInfo({ root, env: {} })).toEqual({
      git_commit: 'unknown',
      artifact_sha256: expected,
      source: 'artifact',
    });
  });

  it('toolBuildInfo 使用默认仓库根并返回可追溯字段', () => {
    const info = toolBuildInfo();
    expect(info.git_commit).toMatch(/^[0-9a-f]{7,40}$|^unknown$/);
    expect(info.artifact_sha256).toMatch(/^[0-9a-f]{64}$|^unknown$/);
    expect(['env', 'build-info', 'git', 'artifact', 'none']).toContain(info.source);
  });
});
