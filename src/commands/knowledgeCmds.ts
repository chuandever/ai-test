import type { Command } from 'commander';

import {
  defaultOptionalModuleLoader,
  requireOptionalExport,
  type OptionalModuleLoader,
} from '../orchestrator/stages.js';
import { jsonMode, projectOf, type CliContext } from './context.js';
import { optionalPositiveInt } from './options.js';
import { emitV1Error, emitV1Ok } from './v1Response.js';

type AnyOptions = Record<string, unknown>;

interface KnowledgeStoreLike {
  status(options: { limit?: number; cursor?: string; now?: Date }): unknown;
}

interface KnowledgeModule {
  KnowledgeStore: new (projectDir: string, options?: { now?: () => Date }) => KnowledgeStoreLike;
  verifyKnowledgeOnUse: (
    store: KnowledgeStoreLike,
    options: {
      ids?: string[];
      probe?: Record<string, unknown>;
      markStale?: boolean;
      now?: Date;
    },
  ) => Promise<unknown>;
  importLegacyKnowledge: (options: {
    projectDir: string;
    dryRun?: boolean;
    now?: Date;
  }) => unknown | Promise<unknown>;
}

function stringOption(options: AnyOptions, name: string): string | undefined {
  const value = options[name];
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}

function idsOption(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string' && item.trim() !== '')
    : [];
}

function buildHttpProbe(baseUrl?: string): Record<string, unknown> | undefined {
  if (!baseUrl) {
    return undefined;
  }
  const normalizedBase = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
  return {
    pageReachable: async (page: { url_pattern?: string }) => {
      if (typeof page?.url_pattern !== 'string' || page.url_pattern.trim() === '') {
        return true;
      }
      let target: URL;
      try {
        target = /^https?:/i.test(page.url_pattern)
          ? new URL(page.url_pattern)
          : new URL(page.url_pattern.replace(/:[A-Za-z0-9_]+/g, 'sample'), normalizedBase);
      } catch {
        return false;
      }
      try {
        const response = await fetch(target.toString(), { method: 'GET' });
        return response.ok === true;
      } catch {
        return false;
      }
    },
  };
}

async function loadKnowledgeModule(loader: OptionalModuleLoader): Promise<KnowledgeModule> {
  const storeExport = await requireOptionalExport(loader, '../knowledge/index.js', 'KnowledgeStore');
  const verifyExport = await requireOptionalExport(
    loader,
    '../knowledge/index.js',
    'verifyKnowledgeOnUse',
  );
  const importExport = await requireOptionalExport(
    loader,
    '../knowledge/index.js',
    'importLegacyKnowledge',
  );
  return {
    KnowledgeStore: storeExport as unknown as KnowledgeModule['KnowledgeStore'],
    verifyKnowledgeOnUse: verifyExport as unknown as KnowledgeModule['verifyKnowledgeOnUse'],
    importLegacyKnowledge: importExport as unknown as KnowledgeModule['importLegacyKnowledge'],
  };
}

export function registerKnowledgeCommands(program: Command, context: CliContext): void {
  const knowledge = program.command('knowledge').description('轻量知识 v1：状态、复用前核验与旧知识导入');

  knowledge
    .command('status')
    .description('展示 profile / map / recipes / lessons 状态与过期')
    .option('--limit <n>', '每次返回条目上限')
    .option('--cursor <opaque>', '分页游标')
    .action(async (options: AnyOptions) => {
      const json = jsonMode(program);
      try {
        const project = projectOf(context, program);
        const limit = optionalPositiveInt(options.limit, '--limit');
        const cursor = stringOption(options, 'cursor');
        const loader = context.orchestrator?.moduleLoader ?? defaultOptionalModuleLoader;
        const module = await loadKnowledgeModule(loader);
        const now = new Date();
        const store = new module.KnowledgeStore(project.dir, { now: () => now });
        const status = store.status({
          ...(limit !== undefined ? { limit } : {}),
          ...(cursor ? { cursor } : {}),
          now,
        });
        emitV1Ok(context, json, 'knowledge.status', status, [
          `知识目录：${project.dir}/knowledge/v1`,
          `条目总数：${JSON.stringify((status as { total_entries?: number }).total_entries ?? 0)}`,
        ]);
      } catch (error) {
        emitV1Error(context, json, 'knowledge.status', error);
      }
    });

  knowledge
    .command('verify')
    .description('复用前核验（版本/页面存在性）')
    .option('--id <id>', '指定 recipe_id / page_id / lesson_id（可重复）', (value: string, previous: string[]) => [...previous, value], [])
    .option('--base-url <url>', '运行时可达性探测使用的基地址')
    .action(async (options: AnyOptions) => {
      const json = jsonMode(program);
      try {
        const project = projectOf(context, program);
        const loader = context.orchestrator?.moduleLoader ?? defaultOptionalModuleLoader;
        const module = await loadKnowledgeModule(loader);
        const now = new Date();
        const store = new module.KnowledgeStore(project.dir, { now: () => now });
        const ids = idsOption(options.id);
        const probe = buildHttpProbe(stringOption(options, 'baseUrl'));
        const result = await module.verifyKnowledgeOnUse(store, {
          ...(ids.length > 0 ? { ids } : {}),
          ...(probe ? { probe } : {}),
          markStale: true,
          now,
        });
        emitV1Ok(context, json, 'knowledge.verify', result, [
          '知识核验完成',
          `结果：${JSON.stringify(result)}`,
        ]);
      } catch (error) {
        emitV1Error(context, json, 'knowledge.verify', error);
      }
    });

  knowledge
    .command('import-legacy')
    .description('从 v0.6.0 知识库幂等导入到 knowledge/v1')
    .option('--dry-run', '只输出导入计划，不落盘', false)
    .action(async (options: AnyOptions) => {
      const json = jsonMode(program);
      try {
        const project = projectOf(context, program);
        const loader = context.orchestrator?.moduleLoader ?? defaultOptionalModuleLoader;
        const module = await loadKnowledgeModule(loader);
        const result = await Promise.resolve(
          module.importLegacyKnowledge({
            projectDir: project.dir,
            dryRun: options.dryRun === true,
            now: new Date(),
          }),
        );
        emitV1Ok(context, json, 'knowledge.import-legacy', result, [
          `旧知识导入完成（dry_run=${options.dryRun === true}）`,
          `结果：${JSON.stringify(result)}`,
        ]);
      } catch (error) {
        emitV1Error(context, json, 'knowledge.import-legacy', error);
      }
    });
}
