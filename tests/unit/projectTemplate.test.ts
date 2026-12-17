import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { initProject } from '../../src/core/scaffold.js';
import { loadProject, saveProject } from '../../src/core/project.js';
import {
  listProjectTemplates,
  resolveProjectTemplate,
} from '../../src/core/projectTemplate.js';
import { cleanup, tempDir } from '../helpers.js';

const dirs: string[] = [];

function workspace(): { root: string; cwd: string; home: string } {
  const root = tempDir('aitest-template-');
  dirs.push(root);
  const cwd = path.join(root, 'work');
  const home = path.join(root, 'home');
  fs.mkdirSync(cwd, { recursive: true });
  return { root, cwd, home };
}

afterEach(() => {
  while (dirs.length > 0) {
    cleanup(dirs.pop() as string);
  }
});

function writeTemplate(dir: string, options: { schema?: string; project?: string } = {}): void {
  fs.mkdirSync(path.join(dir, 'docs'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'template.yaml'),
    [
      options.schema ?? 'schema: aitest/project-template@1',
      'name: custom',
      'description: 自定义模板',
    ].join('\n'),
    'utf8',
  );
  fs.writeFileSync(
    path.join(dir, 'project.template.yaml'),
    options.project ??
      [
        'schema: aitest/project@1',
        'identity:',
        '  name: ${name}',
        '  description: ${description}',
        '  created_at: ${created_at}',
        '  id: ${project_id}',
        'status: needs_input',
        'environments:',
        '  - id: primary',
        '    base_url: ${base_url}',
        '    tls: default',
      ].join('\n'),
    'utf8',
  );
  fs.writeFileSync(path.join(dir, 'docs', 'guide.md'), '# ${name} 接入说明\n', 'utf8');
}

describe('内置项目包模板', () => {
  it('列出并解析内置 web-readonly 模板', () => {
    const names = listProjectTemplates().map((item) => item.name);
    expect(names).toContain('web-readonly');
    const ws = workspace();
    const resolved = resolveProjectTemplate('web-readonly', ws.cwd);
    expect(resolved.builtin).toBe(true);
    expect(resolved.manifest.name).toBe('web-readonly');
  });

  it('解析自定义模板目录并校验清单', () => {
    const ws = workspace();
    const dir = path.join(ws.root, 'custom-template');
    writeTemplate(dir);
    const resolved = resolveProjectTemplate(dir, ws.cwd);
    expect(resolved.builtin).toBe(false);
    expect(resolved.manifest.name).toBe('custom');
    expect(() => resolveProjectTemplate('missing-template', ws.cwd)).toThrow(/找不到内置项目模板/);
    expect(() => resolveProjectTemplate('./nope', ws.cwd)).toThrow(/模板目录不存在/);
    expect(() => resolveProjectTemplate('  ', ws.cwd)).toThrow(/不能为空/);
    const bad = path.join(ws.root, 'bad-template');
    fs.mkdirSync(bad, { recursive: true });
    fs.writeFileSync(path.join(bad, 'template.yaml'), 'name: x\n', 'utf8');
    expect(() => resolveProjectTemplate(bad, ws.cwd)).toThrow(/schema/);
  });
});

describe('模板清单与档案异常', () => {
  it('缺少清单、清单损坏、非对象、缺少 name 均拒绝', () => {
    const ws = workspace();
    const dirsToTest = ['no-manifest', 'broken', 'list', 'no-name'].map((name) =>
      path.join(ws.root, name),
    );
    for (const dir of dirsToTest) {
      fs.mkdirSync(dir, { recursive: true });
    }
    expect(() => resolveProjectTemplate(dirsToTest[0] as string, ws.cwd)).toThrow(/不存在|缺少/);
    fs.writeFileSync(path.join(dirsToTest[1] as string, 'template.yaml'), 'schema: [', 'utf8');
    expect(() => resolveProjectTemplate(dirsToTest[1] as string, ws.cwd)).toThrow(/无法解析/);
    fs.writeFileSync(path.join(dirsToTest[2] as string, 'template.yaml'), '- a\n', 'utf8');
    expect(() => resolveProjectTemplate(dirsToTest[2] as string, ws.cwd)).toThrow(/必须是 YAML 对象/);
    fs.writeFileSync(
      path.join(dirsToTest[3] as string, 'template.yaml'),
      'schema: aitest/project-template@1\n',
      'utf8',
    );
    expect(() => resolveProjectTemplate(dirsToTest[3] as string, ws.cwd)).toThrow(/缺少 name/);
  });

  it('没有 project.template.yaml 时只复制文件', () => {
    const ws = workspace();
    const dir = path.join(ws.root, 'files-only');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'template.yaml'),
      'schema: aitest/project-template@1\nname: files-only\n',
      'utf8',
    );
    fs.writeFileSync(path.join(dir, 'notes.md'), '# 说明\n', 'utf8');
    const result = initProject({ name: 'p', cwd: ws.cwd, home: ws.home, template: dir });
    expect(result.createdFiles).toContain('notes.md');
    expect(result.project.data.identity.name).toBe('p');
  });

  it('模板档案不是对象或 YAML 损坏时拒绝', () => {
    const ws = workspace();
    const listDir = path.join(ws.root, 'list-project');
    writeTemplate(listDir, { project: '- a\n- b\n' });
    expect(() =>
      initProject({ name: 'x1', cwd: ws.cwd, home: ws.home, template: listDir }),
    ).toThrow(/必须是 YAML 对象/);
    const brokenDir = path.join(ws.root, 'broken-project');
    writeTemplate(brokenDir, { project: 'schema: [' });
    expect(() =>
      initProject({ name: 'x2', cwd: ws.cwd, home: ws.home, template: brokenDir }),
    ).toThrow(/无法解析/);
  });
});

function writeDefaultsTemplate(dir: string): void {
  writeTemplate(dir, {
    project: [
      'schema: aitest/project@1',
      'identity:',
      '  name: ${name}',
      '  description: 模板默认描述',
      '  created_at: ${created_at}',
      '  id: ${project_id}',
      'status: needs_input',
      'environments:',
      '  - id: primary',
      '    base_url: ${base_url}',
      '    tls: default',
      'policy:',
      '  read_post_patterns:',
      '    - /api/template-default',
    ].join('\n'),
  });
}

describe('按模板初始化项目', () => {
  it('无显式参数时沿用模板默认值', () => {
    const ws = workspace();
    const dir = path.join(ws.root, 'defaults-template');
    writeDefaultsTemplate(dir);
    const result = initProject({ name: 'defaults', cwd: ws.cwd, home: ws.home, template: dir });
    const loaded = loadProject(result.project.dir);
    expect(loaded.data.policy.read_post_patterns).toEqual(['/api/template-default']);
    expect(loaded.data.identity.description).toBe('模板默认描述');
    expect(loaded.data.status).toBe('needs_input');
  });

  it('显式参数覆盖模板默认值', () => {
    const ws = workspace();
    const dir = path.join(ws.root, 'defaults-template');
    writeDefaultsTemplate(dir);
    const result = initProject({
      name: 'explicit',
      cwd: ws.cwd,
      home: ws.home,
      baseUrl: 'http://127.0.0.1:4399',
      description: '显式描述',
      readPostPatterns: ['/api/items/query'],
      template: dir,
    });
    const loaded = loadProject(result.project.dir);
    expect(loaded.data.policy.read_post_patterns).toEqual(['/api/items/query']);
    expect(loaded.data.identity.description).toBe('显式描述');
    expect(loaded.data.environments[0]?.base_url).toBe('http://127.0.0.1:4399');
    expect(loaded.data.status).toBe('ready_readonly');
  });
  it('应用档案骨架、渲染变量并复制模板文件', () => {
    const ws = workspace();
    const dir = path.join(ws.root, 'custom-template');
    writeTemplate(dir);
    const result = initProject({
      name: 'project-b',
      cwd: ws.cwd,
      home: ws.home,
      baseUrl: 'http://127.0.0.1:8080',
      description: '第二个项目',
      template: dir,
    });
    expect(result.template?.builtin).toBe(false);
    expect(result.project.data.identity.name).toBe('project-b');
    expect(result.project.data.identity.description).toBe('第二个项目');
    expect(result.project.data.environments[0]?.base_url).toBe('http://127.0.0.1:8080');
    expect(result.project.data.status).toBe('ready_readonly');
    const guide = path.join(dir, 'docs', 'guide.md');
    const targetGuide = path.join(ws.cwd, 'project-b', 'docs', 'guide.md');
    expect(fs.readFileSync(guide, 'utf8')).toContain('${name}');
    expect(fs.readFileSync(targetGuide, 'utf8')).toContain('project-b');
    expect(result.createdFiles).toContain('docs/guide.md');
  });

  it('内置模板在未配置地址时进入 needs_input 并写入案例目录', () => {
    const ws = workspace();
    const result = initProject({
      name: 'project-c',
      cwd: ws.cwd,
      home: ws.home,
      template: 'web-readonly',
    });
    expect(result.project.data.status).toBe('needs_input');
    expect(fs.existsSync(path.join(result.project.dir, 'cases', 'draft'))).toBe(true);
    expect(fs.readFileSync(path.join(result.project.dir, 'README.md'), 'utf8')).toContain(
      '接入步骤',
    );
  });

  it('模板项目档案 schema 不正确时拒绝', () => {
    const ws = workspace();
    const dir = path.join(ws.root, 'bad-project');
    writeTemplate(dir, { project: 'schema: other\nidentity:\n  name: x\n' });
    expect(() =>
      initProject({ name: 'bad', cwd: ws.cwd, home: ws.home, template: dir }),
    ).toThrow(/schema/);
  });

  it('目标目录已有项目档案时只补文件，不覆盖档案', () => {
    const ws = workspace();
    const dir = path.join(ws.root, 'custom-template');
    writeTemplate(dir);
    const target = path.join(ws.cwd, 'existing');
    fs.mkdirSync(target, { recursive: true });
    fs.writeFileSync(
      path.join(target, 'project.yaml'),
      'schema: aitest/project@1\nidentity:\n  name: existing\n',
      'utf8',
    );
    const result = initProject({
      name: 'existing',
      cwd: ws.cwd,
      home: ws.home,
      dir: target,
      template: dir,
      force: true,
    });
    expect(result.project.data.identity.name).toBe('existing');
    expect(result.reusedProject).toBe(true);
    expect(fs.readFileSync(path.join(target, 'docs', 'guide.md'), 'utf8')).toContain('existing');
    const onDisk = fs.readFileSync(path.join(target, 'project.yaml'), 'utf8');
    expect(onDisk).toContain('name: existing');
    expect(loadProject(target).data.identity.name).toBe('existing');
    expect(loadProject(target).data.identity.id).toMatch(/^project-/);
  });

  it('已有档案时 --force --template 保留登录、环境与写授权', () => {
    const ws = workspace();
    const dir = path.join(ws.root, 'custom-template');
    writeTemplate(dir);
    const created = initProject({
      name: 'existing',
      cwd: ws.cwd,
      home: ws.home,
      baseUrl: 'http://127.0.0.1:4399',
      readPostPatterns: ['/api/items/query'],
    });
    const target = created.project.dir;
    const saved = loadProject(target);
    saved.data.auth.enabled = true;
    saved.data.write_policy.status = 'approved';
    saveProject(saved);
    fs.rmSync(path.join(target, 'docs'), { recursive: true, force: true });

    const result = initProject({
      name: 'existing',
      cwd: ws.cwd,
      home: ws.home,
      dir: target,
      template: dir,
      force: true,
    });
    expect(result.reusedProject).toBe(true);
    expect(result.createdFiles).toContain('docs/guide.md');
    const after = loadProject(target);
    expect(after.data.identity.id).toBe(created.project.data.identity.id);
    expect(after.data.environments[0]?.base_url).toBe('http://127.0.0.1:4399');
    expect(after.data.policy.read_post_patterns).toEqual(['/api/items/query']);
    expect(after.data.auth.enabled).toBe(true);
    expect(after.data.write_policy.status).toBe('approved');
  });
});