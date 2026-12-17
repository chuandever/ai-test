import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';

import { configError, notFoundError, usageError } from './errors.js';
import { ensureDir, exists, isDirectory, nowIso, readTextFile, writeTextFile } from './fsx.js';
import { buildEnvironment, normalizeProject } from './project.js';
import type { LoadedProject } from '../types.js';

export const PROJECT_TEMPLATE_SCHEMA = 'aitest/project-template@1';
export const PROJECT_TEMPLATE_FILE = 'template.yaml';
export const PROJECT_TEMPLATE_PROJECT_FILE = 'project.template.yaml';

const EXCLUDED_NAMES = new Set(['.git', 'node_modules', PROJECT_TEMPLATE_FILE, PROJECT_TEMPLATE_PROJECT_FILE]);

export interface ProjectTemplateManifest {
  schema: 'aitest/project-template@1';
  name: string;
  description: string;
  variables?: string[];
}

export interface ResolvedProjectTemplate {
  dir: string;
  manifest: ProjectTemplateManifest;
  builtin: boolean;
}

export interface ApplyTemplateInput {
  project: LoadedProject;
  template: ResolvedProjectTemplate;
  variables: Record<string, string>;
  /** 目标目录已有 project.yaml 时只补齐模板文件，不覆盖项目档案。 */
  keepExistingProject: boolean;
}

export interface ApplyTemplateResult {
  copied: string[];
  projectUpdated: boolean;
}

function templatesRoot(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(here, '../../templates');
}

function readManifest(dir: string): ProjectTemplateManifest {
  const file = path.join(dir, PROJECT_TEMPLATE_FILE);
  if (!exists(file)) {
    throw configError(`项目模板缺少 ${PROJECT_TEMPLATE_FILE}：${dir}`);
  }
  let raw: unknown;
  try {
    raw = YAML.parse(readTextFile(file));
  } catch (error) {
    throw configError(`项目模板清单无法解析：${file}`, (error as Error).message);
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw configError(`项目模板清单内容必须是 YAML 对象：${file}`);
  }
  const record = raw as Record<string, unknown>;
  if (record.schema !== PROJECT_TEMPLATE_SCHEMA) {
    throw configError(`项目模板 schema 不是 ${PROJECT_TEMPLATE_SCHEMA}：${file}`);
  }
  const name = typeof record.name === 'string' ? record.name.trim() : '';
  if (!name) {
    throw configError(`项目模板缺少 name：${file}`);
  }
  const variables = Array.isArray(record.variables)
    ? record.variables.filter((item): item is string => typeof item === 'string')
    : undefined;
  return {
    schema: PROJECT_TEMPLATE_SCHEMA,
    name,
    description: typeof record.description === 'string' ? record.description : '',
    variables,
  };
}

export function listProjectTemplates(): ProjectTemplateManifest[] {
  const root = templatesRoot();
  if (!isDirectory(root)) {
    return [];
  }
  const templates: ProjectTemplateManifest[] = [];
  for (const name of fs.readdirSync(root).sort()) {
    const dir = path.join(root, name);
    if (!isDirectory(dir) || !exists(path.join(dir, PROJECT_TEMPLATE_FILE))) {
      continue;
    }
    try {
      templates.push(readManifest(dir));
    } catch {
      // 单个模板损坏不影响列出其他可用模板；使用时会再次校验并报错。
    }
  }
  return templates;
}

export function resolveProjectTemplate(spec: string, cwd: string): ResolvedProjectTemplate {
  const trimmed = spec.trim();
  if (!trimmed) {
    throw usageError('--template 不能为空', '传入内置模板名或模板目录路径');
  }
  const asPath = path.resolve(cwd, trimmed);
  if (isDirectory(asPath) && exists(path.join(asPath, PROJECT_TEMPLATE_FILE))) {
    return { dir: asPath, manifest: readManifest(asPath), builtin: false };
  }
  if (trimmed.includes('/') || trimmed.includes('\\') || trimmed.startsWith('.')) {
    throw notFoundError(
      `项目模板目录不存在或缺少 ${PROJECT_TEMPLATE_FILE}：${asPath}`,
      '模板目录需要包含 template.yaml，可选包含 project.template.yaml 与项目文件',
    );
  }
  const builtinDir = path.join(templatesRoot(), trimmed);
  if (!isDirectory(builtinDir)) {
    const available = listProjectTemplates().map((item) => item.name);
    throw notFoundError(
      `找不到内置项目模板：${trimmed}`,
      available.length > 0 ? `可用模板：${available.join(', ')}` : '可改用 --template <模板目录路径>',
    );
  }
  return { dir: builtinDir, manifest: readManifest(builtinDir), builtin: true };
}

function renderText(content: string, variables: Record<string, string>): string {
  return content.replace(/\$\{([A-Za-z0-9_.-]+)\}/g, (match, name: string) => {
    const value = variables[name];
    return value === undefined ? match : value;
  });
}

function copyTemplateFiles(
  sourceDir: string,
  targetDir: string,
  variables: Record<string, string>,
): string[] {
  const copied: string[] = [];
  const visit = (current: string): void => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      if (EXCLUDED_NAMES.has(entry.name)) {
        continue;
      }
      const absolute = path.join(current, entry.name);
      const relative = path.relative(sourceDir, absolute).split(path.sep).join('/');
      if (entry.isDirectory()) {
        visit(absolute);
        continue;
      }
      if (!entry.isFile()) {
        continue;
      }
      const target = path.join(targetDir, relative);
      if (exists(target)) {
        continue;
      }
      ensureDir(path.dirname(target));
      const content = fs.readFileSync(absolute, 'utf8');
      writeTextFile(target, renderText(content, variables));
      copied.push(relative);
    }
  };
  visit(sourceDir);
  return copied;
}

function applyProjectTemplateData(
  project: LoadedProject,
  template: ResolvedProjectTemplate,
  variables: Record<string, string>,
): boolean {
  const file = path.join(template.dir, PROJECT_TEMPLATE_PROJECT_FILE);
  if (!exists(file)) {
    return false;
  }
  let parsed: unknown;
  try {
    parsed = YAML.parse(renderText(readTextFile(file), variables));
  } catch (error) {
    throw configError(`项目模板的 ${PROJECT_TEMPLATE_PROJECT_FILE} 无法解析`, (error as Error).message);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw configError(`项目模板的 ${PROJECT_TEMPLATE_PROJECT_FILE} 必须是 YAML 对象`);
  }
  const data = normalizeProject(parsed as Record<string, unknown>);
  data.identity = {
    id: project.data.identity.id,
    name: project.data.identity.name,
    description: data.identity.description || project.data.identity.description,
    created_at: project.data.identity.created_at,
  };
  data.created_at = project.data.created_at;
  data.updated_at = nowIso();
  const baseUrl = variables.base_url;
  if (baseUrl) {
    data.environments = [buildEnvironment(baseUrl)];
    data.status = data.status === 'ready_write' ? data.status : 'ready_readonly';
  } else if (data.environments.length === 0) {
    data.status = data.status === 'new' ? 'new' : 'needs_input';
  }
  project.data = data;
  return true;
}

export function applyProjectTemplate(input: ApplyTemplateInput): ApplyTemplateResult {
  const { project, template, variables, keepExistingProject } = input;
  const copied = copyTemplateFiles(template.dir, project.dir, variables);
  const projectUpdated = keepExistingProject
    ? false
    : applyProjectTemplateData(project, template, variables);
  return { copied, projectUpdated };
}

export function templateVariables(
  name: string,
  baseUrl: string | undefined,
  description: string | undefined,
  projectId: string,
  createdAt: string,
): Record<string, string> {
  return {
    name,
    base_url: baseUrl ?? '',
    description: description ?? '',
    project_id: projectId,
    created_at: createdAt,
  };
}