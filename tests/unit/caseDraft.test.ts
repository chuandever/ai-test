import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { buildCaseDraftContext, CASE_DRAFT_SCHEMA } from '../../src/core/caseDraft.js';
import { KnowledgeStore } from '../../src/core/kb.js';
import { addRequirement } from '../../src/core/requirements.js';
import { cleanup, createTestProject } from '../helpers.js';

const dirs: string[] = [];

afterEach(() => {
  while (dirs.length > 0) {
    cleanup(dirs.pop() as string);
  }
});

function setup() {
  const project = createTestProject({ baseUrl: 'http://demo.test' });
  dirs.push(project.dir);
  const requirement = addRequirement({
    project,
    content: '# 报告列表\n\n用户可以查看报告列表并下载 Word 报告。表格表头需要跨页重复。',
    id: 'REQ-1',
    title: '报告列表',
    tags: ['report'],
  }).entry;
  const store = new KnowledgeStore(project);
  store.upsert({
    id: 'page-report-list',
    type: 'page',
    title: '报告列表页',
    summary: '报告列表与下载入口',
    status: 'confirmed',
    tags: ['report'],
  });
  store.upsert({
    id: 'rule-table-header',
    type: 'rule',
    title: '表头跨页重复',
    summary: '报告表格表头每页重复',
    status: 'confirmed',
  });
  store.upsert({
    id: 'page-unrelated',
    type: 'page',
    title: '用户设置',
    summary: '账号与偏好',
    status: 'inferred',
  });
  fs.writeFileSync(
    path.join(project.dir, 'capabilities', 'reports.get.yaml'),
    [
      'id: reports.get',
      'title: 读取报告',
      'effect: read',
      'kind: data',
      'operation: data.query',
      'scope: data',
      'request:',
      '  method: GET',
      '  path: /api/reports',
      'readback:',
      '  json_path: id',
      '  exists: true',
      'apply:',
      '  mode: direct',
    ].join('\n'),
    'utf8',
  );
  fs.writeFileSync(
    path.join(project.dir, 'recipes', 'navigation.yaml'),
    'version: 1\nsteps:\n  - action: click\n    text: 报告\n',
    'utf8',
  );
  return { project, requirement };
}

describe('case draft 生成上下文包', () => {
  it('包含需求正文、相关知识、能力、配方与约束', () => {
    const { project, requirement } = setup();
    const draft = buildCaseDraftContext(project, requirement);
    expect(draft.schema).toBe(CASE_DRAFT_SCHEMA);
    expect(draft.requirement.id).toBe('REQ-1');
    expect(draft.requirement.content).toContain('表头需要跨页重复');
    expect(draft.project.base_url).toBe('http://demo.test');
    expect(draft.knowledge.total).toBe(3);
    const ids = draft.knowledge.entries.map((entry) => entry.id);
    expect(ids).toContain('page-report-list');
    expect(ids).toContain('rule-table-header');
    expect(draft.capabilities.items.map((item) => item.id)).toContain('reports.get');
    expect(draft.recipes.navigation?.steps).toHaveLength(1);
    expect(draft.recipes.files.map((item) => item.file)).toContain('recipes/navigation.yaml');
    expect(draft.case_schema.actions).toContain('expect_visible');
    expect(draft.constraints.join(' ')).toContain('人工确认');
    expect(draft.constraints.join(' ')).toMatch(/AI 不得代替用户确认/);
    expect(draft.instructions).toContain('cases/draft');
    expect(draft.instructions).toMatch(/用户本人/);
    expect(draft.instructions).toMatch(/不要代替用户确认/);
  });

  it('按 limit 截断相关知识并稳定排序', () => {
    const { project, requirement } = setup();
    const draft = buildCaseDraftContext(project, requirement, { limit: 1 });
    expect(draft.knowledge.entries).toHaveLength(1);
    const zero = buildCaseDraftContext(project, requirement, { limit: 0 });
    expect(zero.knowledge.entries).toHaveLength(1);
  });

  it('配方损坏时记录错误而不中断上下文生成', () => {
    const { project, requirement } = setup();
    fs.writeFileSync(path.join(project.dir, 'recipes', 'navigation.yaml'), 'steps: []\n', 'utf8');
    const draft = buildCaseDraftContext(project, requirement);
    expect(draft.recipes.error).toMatch(/navigation.yaml|非空数组/);
    expect(draft.requirement.id).toBe('REQ-1');
  });

  it('已确认但与需求无关的知识仍进入上下文，配方目录缺失时返回空列表', () => {
    const { project, requirement } = setup();
    const store = new KnowledgeStore(project);
    store.upsert({ id: 'rule-common', type: 'rule', title: '通用只读约定', status: 'confirmed' });
    fs.rmSync(path.join(project.dir, 'recipes'), { recursive: true, force: true });
    const draft = buildCaseDraftContext(project, requirement);
    expect(draft.knowledge.entries.map((entry) => entry.id)).toContain('rule-common');
    expect(draft.recipes.files).toEqual([]);
    expect(draft.recipes.navigation).toBeUndefined();
    expect(draft.recipes.error).toBeUndefined();
  });

  it('大量术语时截断到上限', () => {
    const { project } = setup();
    const words = Array.from({ length: 90 }, (_, index) => `term${index}`);
    const requirement = addRequirement({
      project,
      content: `# 多术语\n\n${words.join(' ')}`,
      id: 'REQ-TERMS',
      title: '多术语',
    }).entry;
    const draft = buildCaseDraftContext(project, requirement);
    expect(draft.requirement.id).toBe('REQ-TERMS');
    expect(draft.knowledge.entries.length).toBeGreaterThan(0);
  });

  it('没有知识条目时给出空集合而不是失败', () => {
    const project = createTestProject();
    dirs.push(project.dir);
    const requirement = addRequirement({ project, content: '正文', id: 'REQ-2', title: '需求二' }).entry;
    const draft = buildCaseDraftContext(project, requirement);
    expect(draft.knowledge.total).toBe(0);
    expect(draft.knowledge.entries).toEqual([]);
    expect(draft.capabilities.items).toEqual([]);
  });
});