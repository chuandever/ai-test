import fs from 'node:fs';
import path from 'node:path';

import { loadCapabilities } from './capability.js';
import { loadNavigationRecipe, type NavigationRecipe } from './navigationRecipe.js';
import { KnowledgeStore } from './kb.js';
import type { RequirementEntry } from './requirements.js';
import { CASE_ACTIONS } from './caseRunner.js';
import { nowIso } from './fsx.js';
import type { KnowledgeEntry, LoadedProject } from '../types.js';

export const CASE_DRAFT_SCHEMA = 'aitest/case-draft-context@1';
export const DEFAULT_KNOWLEDGE_LIMIT = 20;

export interface CaseDraftKnowledge {
  total: number;
  entries: KnowledgeEntry[];
}

export interface CaseDraftCapability {
  id: string;
  title: string;
  effect: string;
  kind: string;
  operation: string;
  scope: string;
  reversible: string;
  irreversible: boolean;
  description?: string;
  preconditions: string[];
}

export interface CaseDraftContext {
  schema: 'aitest/case-draft-context@1';
  generated_at: string;
  project: {
    name: string;
    id: string;
    base_url: string | null;
    scope_modules: string[];
    out_of_scope: string[];
  };
  requirement: {
    id: string;
    title: string;
    version: number;
    source: string;
    tags: string[];
    content: string;
  };
  knowledge: CaseDraftKnowledge;
  capabilities: {
    items: CaseDraftCapability[];
    errors: Array<{ file: string; errors: string[] }>;
  };
  recipes: {
    files: Array<{ file: string; id?: string; title?: string }>;
    navigation?: NavigationRecipe;
    error?: string;
  };
  case_schema: {
    schema: string;
    actions: string[];
    required_fields: string[];
    linkage_fields: string[];
    readback_fields: string[];
    example: string;
  };
  constraints: string[];
  instructions: string;
}

export interface BuildDraftOptions {
  limit?: number;
}

function extractTerms(requirement: RequirementEntry): string[] {
  const source = `${requirement.title}\n${requirement.tags.join(' ')}\n${requirement.content.slice(0, 4000)}`;
  const terms = new Set<string>();
  const chunks = source.split(/[^A-Za-z0-9一-龥]+/).filter(Boolean);
  for (const chunk of chunks) {
    if (/^[A-Za-z0-9]+$/.test(chunk)) {
      if (chunk.length >= 2 && chunk.length <= 40) {
        terms.add(chunk.toLowerCase());
      }
      continue;
    }
    if (chunk.length >= 2 && chunk.length <= 40) {
      terms.add(chunk);
    }
    for (let index = 0; index + 2 <= chunk.length; index += 1) {
      const bigram = chunk.slice(index, index + 2);
      if (/[一-龥]{2}/.test(bigram)) {
        terms.add(bigram);
      }
    }
    if (terms.size >= 60) {
      break;
    }
  }
  return [...terms].slice(0, 60);
}

function selectKnowledge(project: LoadedProject, requirement: RequirementEntry, limit: number): KnowledgeEntry[] {
  const store = new KnowledgeStore(project);
  const scores = new Map<string, { entry: KnowledgeEntry; score: number }>();
  for (const term of extractTerms(requirement)) {
    for (const result of store.search(term, { limit: 5 })) {
      const existing = scores.get(result.entry.id);
      if (!existing || existing.score < result.score) {
        scores.set(result.entry.id, { entry: result.entry, score: result.score });
      }
    }
  }
  for (const entry of store.list({ limit: 10 })) {
    if (entry.status === 'confirmed' && !scores.has(entry.id)) {
      scores.set(entry.id, { entry, score: 0 });
    }
  }
  return [...scores.values()]
    .sort((a, b) => b.score - a.score || a.entry.id.localeCompare(b.entry.id))
    .slice(0, limit)
    .map((item) => item.entry);
}

function recipeFiles(project: LoadedProject): Array<{ file: string; id?: string; title?: string }> {
  const dir = path.join(project.dir, 'recipes');
  if (!fs.existsSync(dir)) {
    return [];
  }
  return fs
    .readdirSync(dir)
    .filter((name) => /\.ya?ml$/i.test(name))
    .sort()
    .map((name) => ({ file: `recipes/${name}` }));
}

const CASE_SCHEMA_EXAMPLE = `schema: aitest/case@1
id: <project>-<requirement>-<scenario>
title: <场景标题>
description: <场景说明>
read_only: true
requirement_ids:
  - <需求 ID>
knowledge_refs:
  - <知识条目 ID>
steps:
  - id: open
    action: goto
    path: /login
    knowledge_refs: [<知识条目 ID>]
  - id: login
    action: login
    readback:
      url_contains: /app
  - id: verify
    action: expect_visible
    selector: "#target"
    requirement_ids: [<需求 ID>]
`;

const CONSTRAINTS = [
  '用例只读：不得包含保存、提交、删除、发布、导出、启停等写动作；写能力不能用于 case。',
  '每条用例必须用 requirement_ids 关联本上下文中的需求 ID；步骤可单独覆盖，未声明时继承用例级关联。',
  '步骤引用知识条目时必须使用真实存在的 ID（knowledge_refs），不得编造。',
  '需求驱动用例至少包含一个断言或回读；通过与否必须由观测值判定，不能依赖页面提示或操作成功。',
  '未知选择器、未知接口和未验证的业务规则先写入知识 gap 或在报告中标注 blocked，不要假设。',
  '用例必须经人工确认（aitest case confirm）后才能运行；确认必须由用户本人执行，草稿目录中的文件不能直接运行，AI 不得代替用户确认或代填确认人。',
  '覆盖正常、边界（空数据/数量边界/分页）与异常（未登录、无权限、请求失败）场景。',
  '改动用例后需重新确认；确认与内容哈希绑定，旧确认自动失效。',
];

export function buildCaseDraftContext(
  project: LoadedProject,
  requirement: RequirementEntry,
  options: BuildDraftOptions = {},
): CaseDraftContext {
  const limit = Math.max(1, Math.floor(options.limit ?? DEFAULT_KNOWLEDGE_LIMIT));
  const capabilities = loadCapabilities(project);
  const knowledge = selectKnowledge(project, requirement, limit);
  let navigation: NavigationRecipe | undefined;
  let recipeError: string | undefined;
  try {
    navigation = loadNavigationRecipe(project);
  } catch (error) {
    recipeError = (error as Error).message;
  }
  return {
    schema: CASE_DRAFT_SCHEMA,
    generated_at: nowIso(),
    project: {
      name: project.data.identity.name,
      id: project.data.identity.id,
      base_url: project.data.environments[0]?.base_url ?? null,
      scope_modules: project.data.scope.modules,
      out_of_scope: project.data.scope.out_of_scope,
    },
    requirement: {
      id: requirement.id,
      title: requirement.title,
      version: requirement.version,
      source: requirement.source.locator,
      tags: requirement.tags,
      content: requirement.content,
    },
    knowledge: {
      total: new KnowledgeStore(project).loadIndex().entries.length,
      entries: knowledge,
    },
    capabilities: {
      items: [...capabilities.capabilities.values()].map((capability) => ({
        id: capability.id,
        title: capability.title,
        effect: capability.effect,
        kind: capability.kind,
        operation: capability.operation,
        scope: capability.scope,
        reversible: capability.reversible,
        irreversible: capability.irreversible,
        description: capability.description,
        preconditions: capability.preconditions,
      })),
      errors: capabilities.errors,
    },
    recipes: {
      files: recipeFiles(project),
      ...(navigation ? { navigation } : {}),
      ...(recipeError ? { error: recipeError } : {}),
    },
    case_schema: {
      schema: 'aitest/case@1',
      actions: [...CASE_ACTIONS],
      required_fields: ['id', 'title', 'steps'],
      linkage_fields: ['requirement_ids', 'knowledge_refs'],
      readback_fields: [
        'url_contains',
        'url_equals',
        'visible',
        'text_contains.selector/contains',
        'count.selector/equals|min|max',
      ],
      example: CASE_SCHEMA_EXAMPLE,
    },
    constraints: CONSTRAINTS,
    instructions:
      '在 cases/draft/<需求 ID>-<场景>.yaml 生成用例草稿：覆盖正常、边界与异常；关联本上下文中的需求与知识 ID；' +
      '至少一个断言或回读。生成后执行 aitest case validate <file> 并修正到通过；随后停止，把草稿与校验结果交给用户，' +
      '由用户本人执行 aitest case confirm <file> --by <真实姓名>。不要代替用户确认，也不要猜测或代填确认人。',
  };
}
