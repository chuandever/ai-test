import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
  addRequirement,
  getRequirement,
  inferRequirementTitle,
  listRequirements,
  loadRequirements,
  makeRequirementId,
  requireRequirement,
  requirementSummary,
} from '../../src/core/requirements.js';
import { cleanup, createTestProject } from '../helpers.js';

const dirs: string[] = [];

function project() {
  const created = createTestProject();
  dirs.push(created.dir);
  return created;
}

afterEach(() => {
  while (dirs.length > 0) {
    cleanup(dirs.pop() as string);
  }
});

describe('requirements', () => {
  it('从 Markdown 标题与正文生成需求条目', () => {
    const loaded = project();
    const file = path.join(loaded.dir, 'requirements', 'sample.md');
    fs.writeFileSync(file, '# 报告导出\n\n表格表头需要跨页重复。\n', 'utf8');
    const result = addRequirement({ project: loaded, file, tags: ['report'] });
    expect(result.created).toBe(true);
    expect(result.entry.id).toMatch(/^req-/);
    expect(result.entry.title).toBe('报告导出');
    expect(result.entry.version).toBe(1);
    expect(result.entry.source.kind).toBe('file');
    expect(result.entry.source.sha256).toHaveLength(64);
    expect(requirementSummary(result.entry).tags).toEqual(['report']);
    expect(loadRequirements(loaded).entries).toHaveLength(1);
  });

  it('同内容重复导入幂等，内容变化时版本递增并保留历史', () => {
    const loaded = project();
    const first = addRequirement({
      project: loaded,
      content: '# 需求 A\n\n第一版\n',
      id: 'REQ-1',
    });
    expect(first.created).toBe(true);
    const same = addRequirement({
      project: loaded,
      content: '# 需求 A\n\n第一版\n',
      id: 'REQ-1',
    });
    expect(same.created).toBe(false);
    expect(same.entry.version).toBe(1);
    const changed = addRequirement({
      project: loaded,
      content: '# 需求 A\n\n第二版\n',
      id: 'REQ-1',
    });
    expect(changed.created).toBe(false);
    expect(changed.previous_version).toBe(1);
    expect(changed.entry.version).toBe(2);
    expect(changed.entry.history).toHaveLength(1);
    expect(changed.entry.history[0]?.version).toBe(1);
    expect(changed.entry.content).toContain('第二版');
  });

  it('支持内联正文、显式 ID 与前缀查询', () => {
    const loaded = project();
    addRequirement({ project: loaded, content: '正文', id: 'REQ-1', title: '需求一' });
    addRequirement({ project: loaded, content: '正文二', id: 'REQ-2', title: '需求二' });
    expect(getRequirement(loaded, 'REQ-1')?.title).toBe('需求一');
    expect(getRequirement(loaded, 'REQ-2')?.id).toBe('REQ-2');
    expect(() => getRequirement(loaded, 'REQ')).toThrow(/前缀匹配到多个/);
    expect(requireRequirement(loaded, 'REQ-2').title).toBe('需求二');
    expect(() => requireRequirement(loaded, 'missing')).toThrow(/未找到需求条目/);
  });

  it('拒绝不支持的文件、缺失文件与非法 ID', () => {
    const loaded = project();
    const unsupported = path.join(loaded.dir, 'requirements', 'a.docx');
    fs.writeFileSync(unsupported, 'x');
    expect(() => addRequirement({ project: loaded, file: unsupported })).toThrow(/不支持的需求文件类型/);
    expect(() =>
      addRequirement({ project: loaded, file: path.join(loaded.dir, 'missing.md') }),
    ).toThrow(/需求文件不存在/);
    expect(() => addRequirement({ project: loaded, content: 'x', id: '../escape' })).toThrow(
      /需求 ID 不合法/,
    );
    expect(() => addRequirement({ project: loaded, content: '   ' })).toThrow(/需求内容为空/);
  });

  it('标题推断覆盖标题、首行、文件名与兜底', () => {
    expect(inferRequirementTitle('## 二级标题\n正文')).toBe('二级标题');
    expect(inferRequirementTitle('- 首行需求\n正文')).toBe('首行需求');
    expect(inferRequirementTitle('\n\n', '/tmp/spec-name.md')).toBe('spec-name');
    expect(inferRequirementTitle('')).toBe('未命名需求');
    expect(makeRequirementId('Report Export')).toBe('req-report-export');
    expect(makeRequirementId('健康报告')).toMatch(/^req-/);
  });

  it('唯一前缀查询返回条目，非对象与坏历史记录被安全处理', () => {
    const loaded = project();
    addRequirement({ project: loaded, content: '正文', id: 'REQ-ABC', title: '唯一' });
    expect(getRequirement(loaded, 'REQ-A')?.id).toBe('REQ-ABC');
    const dir = path.join(loaded.dir, 'requirements');
    fs.writeFileSync(path.join(dir, 'list.yaml'), '- not-an-object\n', 'utf8');
    fs.writeFileSync(
      path.join(dir, 'history.yaml'),
      [
        'schema: aitest/requirement@1',
        'id: REQ-H',
        'title: 历史',
        'content: 正文',
        'version: 2',
        'history:',
        '  - bad',
        '  - version: nope',
        '  - version: 1',
        '    sha256: abc',
        '    source_locator: x',
        '    imported_at: 2026-01-01T00:00:00.000Z',
      ].join('\n'),
      'utf8',
    );
    const result = loadRequirements(loaded);
    expect(result.errors).toHaveLength(1);
    const history = result.entries.find((entry) => entry.id === 'REQ-H');
    expect(history?.history).toHaveLength(1);
    expect(history?.history[0]?.version).toBe(1);
  });

  it('损坏或 schema 不正确的需求文件进入错误列表', () => {
    const loaded = project();
    const dir = path.join(loaded.dir, 'requirements');
    fs.writeFileSync(path.join(dir, 'bad.yaml'), 'schema: other\n', 'utf8');
    fs.writeFileSync(path.join(dir, 'broken.yaml'), 'schema: [', 'utf8');
    fs.writeFileSync(path.join(dir, 'note.txt'), 'not a requirement', 'utf8');
    const result = loadRequirements(loaded);
    expect(result.entries).toHaveLength(0);
    expect(result.errors).toHaveLength(2);
    expect(listRequirements(loaded)).toHaveLength(0);
  });

  it('需求条目缺少 content/title 时拒绝', () => {
    const loaded = project();
    const dir = path.join(loaded.dir, 'requirements');
    fs.writeFileSync(
      path.join(dir, 'no-content.yaml'),
      'schema: aitest/requirement@1\nid: R-1\ntitle: 标题\n',
      'utf8',
    );
    fs.writeFileSync(
      path.join(dir, 'no-title.yaml'),
      'schema: aitest/requirement@1\nid: R-2\ncontent: 正文\n',
      'utf8',
    );
    const result = loadRequirements(loaded);
    expect(result.errors).toHaveLength(2);
  });
});