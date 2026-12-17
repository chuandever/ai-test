import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { initProject, validateProjectName } from '../../src/core/scaffold.js';
import { RegistryStore } from '../../src/core/registry.js';
import { loadProject, saveProject } from '../../src/core/project.js';
import { cleanup, tempDir } from '../helpers.js';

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

describe('scaffold', () => {
  it('创建完整项目结构并登记', () => {
    const cwd = makeDir();
    const home = path.join(cwd, 'home');
    const result = initProject({
      name: 'demo',
      cwd,
      home,
      baseUrl: 'http://127.0.0.1:4173',
      description: '示例',
      readPostPatterns: ['/api/query'],
    });
    const dir = path.join(cwd, 'demo');
    expect(result.project.dir).toBe(dir);
    for (const relative of [
      'project.yaml',
      '.gitignore',
      'README.md',
      'requirements/README.md',
      'docs/README.md',
      'knowledge/pages',
      'knowledge/evidence',
      'runs',
      'runs/README.md',
      'sources/index',
      'iterations',
      'recipes/README.md',
    ]) {
      expect(fs.existsSync(path.join(dir, relative))).toBe(true);
    }
    const loaded = loadProject(dir);
    expect(loaded.data.identity.id).toMatch(/^project-[0-9a-f]{12}$/);
    expect(loaded.data.identity.description).toBe('示例');
    expect(loaded.data.policy.read_post_patterns).toEqual(['/api/query']);
    expect(loaded.data.environments[0]?.base_url).toBe('http://127.0.0.1:4173');
    expect(loaded.data.questions.open.length).toBe(1);
    expect(new RegistryStore(home).findByName('demo')?.path).toBe(dir);
    expect(fs.readFileSync(path.join(dir, '.gitignore'), 'utf8')).toMatch(/knowledge\/state/);
  });

  it('带模板初始化时显式参数不被模板默认值覆盖', () => {
    const cwd = makeDir();
    const home = path.join(cwd, 'home');
    const result = initProject({
      name: 'templated',
      cwd,
      home,
      baseUrl: 'http://127.0.0.1:4399',
      description: '带模板示例',
      readPostPatterns: ['/api/items/query'],
      template: 'web-readonly',
    });
    const loaded = loadProject(result.project.dir);
    expect(loaded.data.policy.read_post_patterns).toEqual(['/api/items/query']);
    expect(loaded.data.environments[0]?.base_url).toBe('http://127.0.0.1:4399');
    expect(loaded.data.identity.description).toBe('带模板示例');
    expect(loaded.data.status).toBe('ready_readonly');
  });

  it('校验项目名', () => {
    expect(() => validateProjectName('demo-1')).not.toThrow();
    expect(() => validateProjectName('-bad')).toThrow(/不合法/);
    expect(() => validateProjectName('a/b')).toThrow(/不合法/);
    expect(() => validateProjectName('项目')).toThrow(/不合法/);
  });

  it('拒绝非空目录，--force 时补齐缺失文件', () => {
    const cwd = makeDir();
    const home = path.join(cwd, 'home');
    const target = path.join(cwd, 'existing');
    fs.mkdirSync(target);
    fs.writeFileSync(path.join(target, 'keep.txt'), 'keep');
    expect(() =>
      initProject({ name: 'existing', cwd, home, dir: target }),
    ).toThrow(/非空/);
    const result = initProject({ name: 'existing', cwd, home, dir: target, force: true });
    expect(result.project.dir).toBe(target);
    expect(fs.readFileSync(path.join(target, 'keep.txt'), 'utf8')).toBe('keep');
    expect(fs.existsSync(path.join(target, 'project.yaml'))).toBe(true);
  });

  it('已有档案时 --force 以磁盘档案为基准，只补齐缺失文件', () => {
    const cwd = makeDir();
    const home = path.join(cwd, 'home');
    const first = initProject({
      name: 'demo',
      cwd,
      home,
      baseUrl: 'http://127.0.0.1:4399',
      description: '原说明',
      readPostPatterns: ['/api/items/query'],
    });
    const dir = first.project.dir;

    const saved = loadProject(dir);
    saved.data.auth.enabled = true;
    saved.data.auth.selectors.username = '#user';
    saved.data.write_policy.status = 'approved';
    saved.data.write_policy.allowed_ops = ['data.update'];
    saved.data.questions.answered.push({
      id: 'q-1',
      topic: 'auth',
      question: '账号？',
      options: [],
      blocking: false,
      ask_at: 'onboarding',
      answer: '已提供',
      source: 'user',
      answered_at: '2026-01-01T00:00:00.000Z',
      confirmed_by: 'tester',
      created_at: '2026-01-01T00:00:00.000Z',
    });
    saveProject(saved);
    const idBefore = saved.data.identity.id;
    const before = fs.readFileSync(path.join(dir, 'project.yaml'), 'utf8');
    fs.rmSync(path.join(dir, 'README.md'));

    const result = initProject({ name: 'demo', cwd, home, dir, force: true });
    expect(result.reusedProject).toBe(true);
    expect(result.matchedFields).toEqual([]);
    expect(result.createdFiles).toContain('README.md');

    const after = loadProject(dir);
    expect(after.data.identity.id).toBe(idBefore);
    expect(after.data.identity.description).toBe('原说明');
    expect(after.data.auth.enabled).toBe(true);
    expect(after.data.auth.selectors.username).toBe('#user');
    expect(after.data.policy.read_post_patterns).toEqual(['/api/items/query']);
    expect(after.data.environments[0]?.base_url).toBe('http://127.0.0.1:4399');
    expect(after.data.write_policy.status).toBe('approved');
    expect(after.data.write_policy.allowed_ops).toEqual(['data.update']);
    expect(after.data.questions.answered).toHaveLength(1);
    expect(fs.readFileSync(path.join(dir, 'project.yaml'), 'utf8')).toBe(before);
  });

  it('已有档案时显式参数与既有值一致则不写回档案', () => {
    const cwd = makeDir();
    const home = path.join(cwd, 'home');
    const first = initProject({
      name: 'demo',
      cwd,
      home,
      baseUrl: 'http://127.0.0.1:4399',
      description: '原说明',
      readPostPatterns: ['/api/items/query'],
    });
    const dir = first.project.dir;
    const saved = loadProject(dir);
    saved.data.auth.enabled = true;
    saveProject(saved);
    const before = fs.readFileSync(path.join(dir, 'project.yaml'), 'utf8');

    const result = initProject({
      name: 'demo',
      cwd,
      home,
      dir,
      force: true,
      baseUrl: 'http://127.0.0.1:4399',
      description: '原说明',
      readPostPatterns: ['/api/items/query'],
    });
    expect(result.reusedProject).toBe(true);
    expect(result.matchedFields).toEqual([
      'environments',
      'identity.description',
      'policy.read_post_patterns',
    ]);
    const after = loadProject(dir);
    expect(after.data.auth.enabled).toBe(true);
    expect(after.data.environments[0]?.base_url).toBe('http://127.0.0.1:4399');
    expect(fs.readFileSync(path.join(dir, 'project.yaml'), 'utf8')).toBe(before);
  });

  it('已有档案时显式参数与既有值冲突则报错且不改档案', () => {
    const cwd = makeDir();
    const home = path.join(cwd, 'home');
    const first = initProject({
      name: 'demo',
      cwd,
      home,
      baseUrl: 'http://127.0.0.1:4399',
      description: '原说明',
      readPostPatterns: ['/api/items/query'],
    });
    const dir = first.project.dir;
    const saved = loadProject(dir);
    saved.data.auth.enabled = true;
    saveProject(saved);
    const before = fs.readFileSync(path.join(dir, 'project.yaml'), 'utf8');

    for (const conflict of [
      { baseUrl: 'http://127.0.0.1:8888' },
      { description: '改后的说明' },
      { readPostPatterns: ['/api/other'] },
      { readPostPatterns: ['/api/items/query', '/api/extra'] },
    ]) {
      expect(() => initProject({ name: 'demo', cwd, home, dir, force: true, ...conflict })).toThrow(
        /显式参数与既有档案不一致/,
      );
      expect(fs.readFileSync(path.join(dir, 'project.yaml'), 'utf8')).toBe(before);
    }

    const after = loadProject(dir);
    expect(after.data.environments[0]?.base_url).toBe('http://127.0.0.1:4399');
    expect(after.data.identity.description).toBe('原说明');
    expect(after.data.policy.read_post_patterns).toEqual(['/api/items/query']);
    expect(after.data.auth.enabled).toBe(true);
  });

  it('拒绝同名不同路径的项目', () => {
    const cwd = makeDir();
    const home = path.join(cwd, 'home');
    initProject({ name: 'demo', cwd, home });
    expect(() =>
      initProject({ name: 'demo', cwd, home, dir: path.join(cwd, 'other') }),
    ).toThrow(/已被/);
  });

  it('目标路径是文件时报错', () => {
    const cwd = makeDir();
    const target = path.join(cwd, 'file.txt');
    fs.writeFileSync(target, 'x');
    expect(() =>
      initProject({ name: 'file', cwd, home: path.join(cwd, 'home'), dir: target }),
    ).toThrow(/不是目录/);
  });
});