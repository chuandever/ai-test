import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { afterEach, describe, expect, it } from 'vitest';

import {
  PROJECT_FILE,
  PROJECT_SCHEMA,
  allowedHosts,
  buildEnvironment,
  createDefaultProject,
  findProjectRoot,
  loadProject,
  normalizeProject,
  projectQuestionSummary,
  requireEnvironment,
  resolveProject,
  saveProject,
} from '../../src/core/project.js';
import { RegistryStore } from '../../src/core/registry.js';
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

describe('project', () => {
  it('构造环境地址并校验协议', () => {
    expect(buildEnvironment('http://127.0.0.1:4173/')).toEqual({
      id: 'local',
      base_url: 'http://127.0.0.1:4173',
      allowed_hosts: ['127.0.0.1'],
      tls: 'default',
    });
    expect(buildEnvironment('https://demo.test/app').id).toBe('demo-test');
    expect(() => buildEnvironment('ftp://demo.test')).toThrow(/只支持/);
    expect(() => buildEnvironment('not-a-url')).toThrow(/不是合法/);
  });

  it('生成默认项目档案', () => {
    const withoutEnv = createDefaultProject('demo');
    expect(withoutEnv.status).toBe('needs_input');
    expect(withoutEnv.environments).toEqual([]);
    expect(withoutEnv.write_policy.status).toBe('denied');

    const withEnv = createDefaultProject('demo', 'http://demo.test', '说明');
    expect(withEnv.status).toBe('ready_readonly');
    expect(withEnv.environments[0]?.base_url).toBe('http://demo.test');
    expect(withEnv.identity.description).toBe('说明');
  });

  it('规范化最小 YAML 并填充默认值', () => {
    const normalized = normalizeProject({
      schema: PROJECT_SCHEMA,
      identity: { name: 'demo' },
    });
    expect(normalized.identity.name).toBe('demo');
    expect(normalized.auth.enabled).toBe(false);
    expect(normalized.policy.blocked_action_texts.length).toBeGreaterThan(0);
    expect(normalized.explore.max_pages).toBe(20);
    expect(normalized.explore.readiness).toEqual({
      mode: 'auto',
      selector: undefined,
      timeout_ms: 10_000,
      settle_ms: 300,
    });
    expect(normalized.explore.menu_selectors).toEqual(
      expect.arrayContaining(['nav button', '[role="menuitem"]', '[role="tab"]']),
    );
    expect(normalized.explore.menu_selectors).not.toContain('button');
    expect(normalized.explore.allow_content_buttons).toBe(false);
    expect(normalized.browser.channel).toBe('auto');
    expect(normalized.questions.open).toEqual([]);
    expect(normalized.status).toBe('needs_input');
  });

  it('规范化完整字段与未知选项', () => {
    const normalized = normalizeProject({
      schema: PROJECT_SCHEMA,
      identity: { name: 'demo', description: 'd', created_at: '2026-01-01T00:00:00.000Z' },
      status: 'ready_readonly',
      environments: [
        { id: 'e1', base_url: 'https://demo.test', allowed_hosts: ['demo.test', 'other.test'], tls: 'ignore' },
        { id: 'e2', base_url: '' },
      ],
      auth: {
        enabled: true,
        login_path: '/signin',
        selectors: { username: '#u', password: '#p', submit: '#s' },
        success_url_contains: '/home',
        username_ref: 'env:U',
        password_ref: 'env:P',
        storage_state_dir: 'state',
      },
      policy: {
        read_post_patterns: ['/query'],
        auth_post_patterns: ['/token'],
        blocked_action_texts: ['x'],
        exclude_link_texts: [],
      },
      explore: {
        menu_selectors: ['nav button', '[role="tab"]'],
        hover_parent_selector: '  .custom-parent  ',
        hover_probe_limit: 3,
        max_pages: 5,
        depth: 2,
        budget_ms: 1000,
        screenshots: false,
        readiness: { mode: 'selector', selector: 'nav button', timeout_ms: 8000, settle_ms: 50 },
        state_rule: {
          url_regex: '/edit/',
          value: 'edit',
          selector: '.mode',
          map: { 编辑态: 'edit', 坏值: 'bad' },
        },
      },
      browser: { channel: 'msedge' },
      scope: { modules: ['m'], out_of_scope: ['n'] },
      sources: ['s1'],
      write_policy: { status: 'pending_authorization', allowed_ops: ['x'], note: 'n' },
      knowledge: { entry_counts: { page: 2, bad: 'x' } },
      questions: {
        open: [{ id: 'q1', question: 'q?', topic: 't', blocking: true, ask_at: 'onboarding', created_at: 'x' }],
        answered: [{ id: 'q2', question: 'a?', topic: 't' }],
        unknown: true,
      },
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-02T00:00:00.000Z',
    });
    expect(normalized.environments).toHaveLength(2);
    expect(normalized.environments[0]?.tls).toBe('ignore');
    expect(normalized.auth.success_url_contains).toBe('/home');
    expect(normalized.explore.screenshots).toBe(false);
    expect(normalized.explore.menu_selectors).toEqual(['nav button', '[role="tab"]']);
    expect(normalized.explore.menu_selector).toBe('nav button, [role="tab"]');
    expect(normalized.explore.hover_parent_selector).toBe('.custom-parent');
    expect(normalized.explore.hover_probe_limit).toBe(3);
    expect(normalized.explore.readiness).toEqual({
      mode: 'selector',
      selector: 'nav button',
      timeout_ms: 8000,
      settle_ms: 50,
    });
    expect(normalized.explore.state_rule).toEqual({
      url_regex: '/edit/',
      value: 'edit',
      selector: '.mode',
      map: { 编辑态: 'edit' },
    });
    expect(normalized.browser.channel).toBe('msedge');
    expect(normalized.scope.modules).toEqual(['m']);
    expect(normalized.sources).toEqual(['s1']);
    expect(normalized.write_policy.status).toBe('pending_authorization');
    expect(normalized.knowledge.entry_counts).toEqual({ page: 2 });
    expect(normalized.questions.open[0]?.blocking).toBe(true);
    expect(normalized.questions.answered[0]?.id).toBe('q2');
    expect(normalized.status).toBe('ready_readonly');
  });

  it('拒绝错误的 schema 与缺少名称', () => {
    expect(() => normalizeProject({ schema: 'wrong' })).toThrow(/schema/);
    expect(() => normalizeProject({ schema: PROJECT_SCHEMA })).toThrow(/identity.name/);
    expect(() =>
      normalizeProject({
        schema: PROJECT_SCHEMA,
        identity: { name: 'x' },
        environments: [{ base_url: 'not-a-url' }],
      }),
    ).toThrow(/不是合法/);
  });

  it('加载、保存与查找项目根目录', () => {
    const project = createTestProject();
    const nested = path.join(project.dir, 'requirements', 'deep');
    fs.mkdirSync(nested, { recursive: true });
    expect(findProjectRoot(nested)).toBe(project.dir);
    expect(findProjectRoot(path.dirname(project.dir))).not.toBe(project.dir);

    project.data.identity.description = 'updated';
    saveProject(project);
    const reloaded = loadProject(project.dir);
    expect(reloaded.data.identity.description).toBe('updated');

    const raw = YAML.parse(fs.readFileSync(path.join(project.dir, PROJECT_FILE), 'utf8')) as Record<string, unknown>;
    expect(raw.schema).toBe(PROJECT_SCHEMA);

    expect(() => loadProject(path.join(project.dir, 'missing'))).toThrow(/project.yaml/);

    const brokenDir = makeDir();
    fs.writeFileSync(path.join(brokenDir, PROJECT_FILE), 'schema: [');
    expect(() => loadProject(brokenDir)).toThrow(/无法解析/);

    const emptyDir = makeDir();
    fs.writeFileSync(path.join(emptyDir, PROJECT_FILE), '');
    expect(() => loadProject(emptyDir)).toThrow(/为空或格式/);
  });

  it('既有项目缺少 id 时生成一次并落盘', () => {
    const dir = makeDir();
    const file = path.join(dir, PROJECT_FILE);
    const raw = {
      schema: PROJECT_SCHEMA,
      identity: { name: 'legacy' },
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-01T00:00:00.000Z',
    };
    fs.writeFileSync(file, YAML.stringify(raw));
    const first = loadProject(dir);
    expect(first.data.identity.id).toMatch(/^project-[0-9a-f]{12}$/);
    const persisted = YAML.parse(fs.readFileSync(file, 'utf8')) as {
      identity: { id: string };
      updated_at: string;
    };
    expect(persisted.identity.id).toBe(first.data.identity.id);
    expect(persisted.updated_at).toBe('2026-01-01T00:00:00.000Z');
    expect(loadProject(dir).data.identity.id).toBe(first.data.identity.id);
  });

  it('按目录、注册表与显式参数解析项目', () => {
    const project = createTestProject();
    const home = path.join(path.dirname(path.dirname(project.dir)), 'home');
    expect(resolveProject({ cwd: project.dir, home }).dir).toBe(project.dir);
    expect(resolveProject({ cwd: path.join(project.dir, 'docs'), home }).dir).toBe(project.dir);

    const elsewhere = makeDir();
    expect(resolveProject({ cwd: elsewhere, home }).dir).toBe(project.dir);

    const store = new RegistryStore(home);
    const entry = store.list()[0];
    expect(entry?.name).toBe('demo');
    expect(resolveProject({ cwd: elsewhere, home, projectOption: 'demo' }).dir).toBe(project.dir);
    expect(resolveProject({ cwd: elsewhere, home, projectOption: project.dir }).dir).toBe(project.dir);
    expect(() => resolveProject({ cwd: elsewhere, home, projectOption: 'missing' })).toThrow(/找不到项目/);
  });

  it('无项目时报错', () => {
    const home = makeDir();
    expect(() => resolveProject({ cwd: makeDir(), home })).toThrow(/不在 aitest 项目内/);
  });

  it('读取环境与域名，处理缺失环境', () => {
    const project = createTestProject({ baseUrl: 'http://demo.test' });
    project.data.environments.push({
      id: 'second',
      base_url: 'https://other.test/x',
      allowed_hosts: ['other.test'],
      tls: 'default',
    });
    expect(allowedHosts(project).sort()).toEqual(['demo.test', 'other.test']);
    expect(requireEnvironment(project).base_url).toBe('http://demo.test');
    expect(projectQuestionSummary(project).open.length).toBe(1);

    project.data.environments = [];
    expect(() => requireEnvironment(project)).toThrow(/尚未配置/);
    expect(allowedHosts(project)).toEqual([]);

    project.data.environments = [
      { id: 'bad', base_url: 'not a url', allowed_hosts: [], tls: 'default' },
    ];
    expect(() => requireEnvironment(project)).toThrow(/不是合法的 URL/);
    project.data.environments = [
      { id: 'bad', base_url: 'ftp://demo.test', allowed_hosts: [], tls: 'default' },
    ];
    expect(() => requireEnvironment(project)).toThrow(/只支持 http\/https/);
  });
});