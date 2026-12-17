import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
  KnowledgeStore,
  isKnowledgeTypeName,
  knowledgeTypeList,
  makeEntryId,
} from '../../src/core/kb.js';
import { cleanup, createTestProject } from '../helpers.js';

const dirs: string[] = [];
function project(): ReturnType<typeof createTestProject> {
  const created = createTestProject();
  dirs.push(path.dirname(path.dirname(created.dir)));
  return created;
}

afterEach(() => {
  while (dirs.length > 0) {
    cleanup(dirs.pop() as string);
  }
});

describe('knowledge base', () => {
  it('新增与更新条目，合并来源和证据', () => {
    const loaded = project();
    const store = new KnowledgeStore(loaded);
    const first = store.upsert({
      type: 'page',
      title: '示例列表',
      summary: '列表页',
      details: { route: '/items' },
      tags: ['items'],
      sources: [{ kind: 'runtime', locator: 'http://demo.test/items' }],
    });
    expect(first.created).toBe(true);
    expect(first.entry.id).toMatch(/^page-/);
    expect(first.entry.status).toBe('inferred');

    const second = store.upsert({
      id: first.entry.id,
      type: 'page',
      title: '示例列表',
      summary: '列表页（更新）',
      confidence: 'high',
      tags: ['items', 'list'],
      sources: [
        { kind: 'runtime', locator: 'http://demo.test/items' },
        { kind: 'code', locator: 'src@abc:src/items.ts:3' },
      ],
      evidence: [{ kind: 'screenshot', path: 'a.png', captured_at: 'now' }],
    });
    expect(second.created).toBe(false);
    expect(second.entry.summary).toBe('列表页（更新）');
    expect(second.entry.confidence).toBe('high');
    expect(second.entry.tags).toEqual(['items', 'list']);
    expect(second.entry.sources).toHaveLength(2);

    const third = store.upsert({
      id: first.entry.id,
      type: 'page',
      title: '示例列表',
      evidence: [{ kind: 'screenshot', path: 'a.png', captured_at: 'later' }],
      relations: ['entity-1'],
    });
    expect(third.entry.evidence).toHaveLength(1);
    expect(third.entry.relations).toEqual(['entity-1']);

    expect(store.get(first.entry.id)?.title).toBe('示例列表');
    expect(store.get(first.entry.id.slice(0, 8))?.id).toBe(first.entry.id);
    expect(store.get('missing')).toBeUndefined();
    expect(() => store.require('missing')).toThrow(/未找到知识条目/);
    expect(() => store.upsert({ type: 'page', title: '  ' })).toThrow(/不能为空/);
  });

  it('列表筛选、检索与计数', () => {
    const loaded = project();
    const store = new KnowledgeStore(loaded);
    store.upsert({ type: 'page', title: '用户列表', summary: '展示用户', tags: ['user'] });
    store.upsert({ type: 'rule', title: '邮箱必填', summary: '用户邮箱 required' });
    store.upsert({ type: 'gap', title: '缺少报表入口', summary: '未发现报表' });

    expect(store.list()).toHaveLength(3);
    expect(store.list({ type: 'rule' })).toHaveLength(1);
    expect(store.list({ tag: 'user' })).toHaveLength(1);
    expect(store.list({ limit: 1 })).toHaveLength(1);
    expect(store.list({ status: 'confirmed' })).toHaveLength(0);

    expect(store.search('用户')).toHaveLength(2);
    expect(store.search('用户', { type: 'page' })).toHaveLength(1);
    expect(store.search('user')).toHaveLength(1);
    expect(store.search('不存在的词')).toHaveLength(0);
    expect(store.search('')).toHaveLength(3);
    expect(store.search('用户', { limit: 1 })).toHaveLength(1);

    expect(store.counts()).toEqual({ page: 1, rule: 1, gap: 1 });
    expect(store.statusCounts().inferred).toBe(3);

    const rule = store.list({ type: 'rule' })[0];
    if (!rule) {
      throw new Error('missing rule');
    }
    expect(store.confirm(rule.id, '评审通过').status).toBe('confirmed');
    expect(store.statusCounts().confirmed).toBe(1);
  });

  it('按源码变更标记过期', () => {
    const loaded = project();
    const store = new KnowledgeStore(loaded);
    store.upsert({
      type: 'rule',
      title: '接口规则',
      sources: [{ kind: 'code', locator: 'src@abc:src/a.ts:10' }],
    });
    store.upsert({
      type: 'rule',
      title: '另一份源码',
      sources: [{ kind: 'code', locator: 'other@abc:src/b.ts:1' }],
    });
    store.upsert({
      type: 'page',
      title: '无源码',
      sources: [{ kind: 'runtime', locator: 'http://demo.test' }],
    });

    expect(store.markStaleBySource('src', ['src/other.ts'])).toHaveLength(0);
    const changed = store.markStaleBySource('src', ['src/a.ts']);
    expect(changed).toHaveLength(1);
    expect(changed[0]?.status).toBe('stale');
    expect(store.markStaleBySource('other').length).toBe(1);
    expect(store.markStaleBySource('missing').length).toBe(0);
  });

  it('导出 Markdown 与 JSON，并重建索引', () => {
    const loaded = project();
    const store = new KnowledgeStore(loaded);
    const created = store.upsert({
      type: 'page',
      title: '导出页',
      summary: '摘要',
      details: { a: 1 },
      tags: ['x'],
      version_ref: 'v1',
      sources: [{ kind: 'doc', locator: 'docs/a.md' }],
      evidence: [{ kind: 'screenshot', path: 's.png', captured_at: 'now' }],
    });
    const markdown = store.exportMarkdown();
    expect(markdown).toContain('# 知识库导出');
    expect(markdown).toContain('导出页');
    expect(markdown).toContain('```json');
    expect(store.exportJson()).toHaveLength(1);

    store.refreshProjectCounts();
    expect(loaded.data.knowledge.entry_counts?.page).toBe(1);

    fs.rmSync(path.join(loaded.dir, 'knowledge', 'index.json'));
    const rebuilt = new KnowledgeStore(loaded).loadIndex();
    expect(rebuilt.entries.map((entry) => entry.id)).toContain(created.entry.id);
  });

  it('生成稳定 ID 并暴露类型列表', () => {
    expect(makeEntryId('demo', 'page', '标题')).toBe(makeEntryId('demo', 'page', '标题'));
    expect(makeEntryId('demo', 'page', '标题', 'seed')).not.toBe(
      makeEntryId('demo', 'page', '标题'),
    );
    expect(isKnowledgeTypeName('page')).toBe(true);
    expect(isKnowledgeTypeName('unknown')).toBe(false);
    expect(knowledgeTypeList()).toContain('gap');
  });
});