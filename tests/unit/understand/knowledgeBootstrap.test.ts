import { describe, expect, it } from 'vitest';

import {
  buildKnowledgeHits,
  recipeIdsFromKnowledgeHits,
} from '../../../src/understand/index.js';

describe('knowledgeBootstrap', () => {
  it('缺省时返回空命中结构', () => {
    expect(buildKnowledgeHits()).toEqual({
      profile: null,
      map_summary: null,
      recipes: [],
      lessons: [],
    });
    expect(recipeIdsFromKnowledgeHits(buildKnowledgeHits())).toEqual([]);
  });

  it('归一 profile、地图摘要、配方与经验并脱敏', () => {
    const hits = buildKnowledgeHits({
      profile: { profile_id: 'profile-1', name: '示例', token: 'secret-value' },
      map: {
        pages: [{ page_id: 'pg-1' }, { page_id: '' }, { page_id: 'pg-2' }],
        nav_graph: { nodes: [{}, {}], edges: [{}], recipe_ids: ['rcp-1'] },
        stale: { is_stale: true },
      },
      recipes: [
        'rcp-1',
        { recipe_id: 'rcp-2', title: '导航配方', kind: 'navigation' },
        { recipe_id: '' },
        { title: '缺 ID' },
        '   ',
      ],
      lessons: [
        { lesson_id: 'lsn-1', title: '经验', lesson: '内容', status: 'active', password: 'p@ss' },
        { notLesson: true },
      ],
    });
    expect(hits.profile?.profile_id).toBe('profile-1');
    expect(JSON.stringify(hits.profile)).not.toContain('secret-value');
    expect(hits.map_summary).toEqual({
      page_ids: ['pg-1', 'pg-2'],
      nav_node_count: 2,
      nav_edge_count: 1,
      recipe_ids: ['rcp-1'],
      stale: true,
    });
    expect(hits.recipes).toEqual(['rcp-1', { recipe_id: 'rcp-2', title: '导航配方', kind: 'navigation' }]);
    expect(hits.lessons).toHaveLength(2);
    expect(hits.lessons[0]).toMatchObject({ lesson_id: 'lsn-1', title: '经验', lesson: '内容' });
    expect(recipeIdsFromKnowledgeHits(hits)).toEqual(['rcp-1', 'rcp-2']);
  });

  it('空地图与超量条目被安全截断', () => {
    expect(buildKnowledgeHits({ map: null, profile: null }).map_summary).toBeNull();
    expect(buildKnowledgeHits({ map: { pages: 'nope' } }).map_summary).toEqual({
      page_ids: [],
      nav_node_count: 0,
      nav_edge_count: 0,
      recipe_ids: [],
      stale: false,
    });
    const recipes = Array.from({ length: 60 }, (_, index) => `rcp-${index}`);
    const lessons = Array.from({ length: 60 }, (_, index) => ({ lesson_id: `l-${index}` }));
    const hits = buildKnowledgeHits({ recipes, lessons });
    expect(hits.recipes).toHaveLength(50);
    expect(hits.lessons).toHaveLength(50);
  });
});
