import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import type { Command } from 'commander';

import {
  CAPABILITY_DIR,
  capabilityExecutability,
  loadCapabilities,
  parseCapability,
  requireCapability,
} from '../core/capability.js';
import { configError } from '../core/errors.js';
import { emit, jsonMode, projectOf, relativeToProject, type CliContext } from './context.js';

export function registerCapabilityCommands(program: Command, context: CliContext): void {
  const capability = program.command('capability').description('能力库：列出、校验与查看原子能力');

  capability
    .command('list')
    .description('列出项目能力及其可执行状态')
    .action(() => {
      const json = jsonMode(program);
      const project = projectOf(context, program);
      const loaded = loadCapabilities(project);
      const entries = [...loaded.capabilities.values()].map((item) => {
        const verdict = capabilityExecutability(item, project.data.write_policy);
        return {
          id: item.id,
          title: item.title,
          effect: item.effect,
          kind: item.kind,
          operation: item.operation,
          scope: item.scope,
          reversible: item.reversible,
          irreversible: item.irreversible,
          apply_mode: item.apply.mode,
          executable: verdict.executable,
          label: verdict.label,
          problems: verdict.problems,
          file: item.file ? relativeToProject(project, item.file) : '',
        };
      });
      emit(
        context,
        json,
        [
          entries.length === 0
            ? `没有找到能力文件。把 *.yaml 放到 ${CAPABILITY_DIR}/ 目录。`
            : `共 ${entries.length} 个能力：`,
          ...entries.map(
            (entry) =>
              `- ${entry.id} [${entry.effect}/${entry.kind}] ${entry.title} — ${entry.label}`,
          ),
          ...(loaded.errors.length > 0
            ? ['', '加载失败的文件：', ...loaded.errors.map((item) => `- ${item.file}: ${item.errors.join('；')}`)]
            : []),
        ],
        { capabilities: entries, errors: loaded.errors },
      );
      if (loaded.errors.length > 0) {
        context.exitCode = 1;
      }
    });

  capability
    .command('validate')
    .description('校验能力文件（省略文件时校验整个能力库）')
    .argument('[file]', '单个能力文件路径')
    .action((file: string | undefined) => {
      const json = jsonMode(program);
      const project = projectOf(context, program);
      if (file) {
        const resolved = path.resolve(context.cwd, file);
        if (!fs.existsSync(resolved)) {
          throw configError(`能力文件不存在：${resolved}`);
        }
        let raw: unknown;
        try {
          raw = YAML.parse(fs.readFileSync(resolved, 'utf8'));
        } catch (error) {
          throw configError(`能力文件 YAML 解析失败：${resolved}`, (error as Error).message);
        }
        const parsed = parseCapability(raw, resolved);
        const verdict = parsed.capability
          ? capabilityExecutability(parsed.capability, project.data.write_policy)
          : { executable: false, label: '', problems: [] as string[] };
        const problems = verdict.problems;
        const errors = [...parsed.errors, ...problems];
        emit(
          context,
          json,
          errors.length === 0
            ? [`能力校验通过：${parsed.capability?.id}`]
            : [`能力校验失败：${relativeToProject(project, resolved)}`, ...errors.map((item) => `- ${item}`)],
          {
            status: errors.length === 0 ? 'ok' : 'error',
            file: relativeToProject(project, resolved),
            capability: parsed.capability?.id ?? null,
            errors: parsed.errors,
            problems,
          },
        );
        context.exitCode = errors.length === 0 ? 0 : 1;
        return;
      }
      const loaded = loadCapabilities(project);
      const entries = [...loaded.capabilities.values()].map((item) => {
        const verdict = capabilityExecutability(item, project.data.write_policy);
        return { id: item.id, problems: verdict.problems };
      });
      const invalid = entries.filter((entry) => entry.problems.length > 0);
      const lines: string[] = [];
      if (loaded.errors.length === 0 && invalid.length === 0) {
        lines.push(`能力库校验通过：${entries.length} 个能力`);
      } else {
        lines.push(
          `能力库校验未通过：${loaded.errors.length} 个文件错误，${invalid.length} 个不可执行能力`,
        );
        for (const item of loaded.errors) {
          lines.push(`- ${relativeToProject(project, item.file)}：${item.errors.join('；')}`);
        }
        for (const item of invalid) {
          lines.push(`- ${item.id}：${item.problems.join('；')}`);
        }
      }
      emit(context, json, lines, {
        status: loaded.errors.length === 0 && invalid.length === 0 ? 'ok' : 'error',
        capabilities: entries,
        errors: loaded.errors,
      });
      context.exitCode = loaded.errors.length === 0 && invalid.length === 0 ? 0 : 1;
    });

  capability
    .command('show')
    .description('查看单个能力定义与可执行状态')
    .argument('<id>', '能力 id')
    .action((id: string) => {
      const json = jsonMode(program);
      const project = projectOf(context, program);
      const loaded = loadCapabilities(project);
      const item = requireCapability(loaded, id);
      const verdict = capabilityExecutability(item, project.data.write_policy);
      const problems = verdict.problems;
      const lines = [
        `${item.id} — ${item.title}`,
        `effect: ${item.effect} / kind: ${item.kind}`,
        `operation: ${item.operation} / scope: ${item.scope}`,
        `reversible: ${item.reversible} / irreversible: ${item.irreversible ? '是' : '否'}`,
        `apply: ${item.apply.mode}`,
        `readback: ${item.readback ? '已声明' : '未声明'}`,
        `文件: ${item.file ? relativeToProject(project, item.file) : '未记录'}`,
        `状态: ${verdict.label}`,
      ];
      emit(context, json, lines, {
        capability: item,
        problems,
        label: verdict.label,
        executable: verdict.executable,
      });
    });
}