import fs from 'node:fs';
import path from 'node:path';

import { usageError } from './errors.js';
import { ensureDir, exists, isDirectory, nowIso, writeTextFile } from './fsx.js';
import {
  DEFAULT_PROJECT_DIRS,
  PROJECT_FILE,
  buildEnvironment,
  createDefaultProject,
  loadProject,
  makeProjectId,
  saveProject,
} from './project.js';
import { seedOnboardingQuestions } from './questions.js';
import { RegistryStore } from './registry.js';
import {
  applyProjectTemplate,
  resolveProjectTemplate,
  templateVariables,
} from './projectTemplate.js';
import type { LoadedProject } from '../types.js';

export interface InitOptions {
  name: string;
  cwd: string;
  home: string;
  dir?: string;
  baseUrl?: string;
  description?: string;
  readPostPatterns?: string[];
  force?: boolean;
  /** 内置模板名或模板目录；模板只提供项目包数据，不改变内核。 */
  template?: string;
}

export interface InitResult {
  project: LoadedProject;
  createdFiles: string[];
  template?: { name: string; dir: string; builtin: boolean };
  /** 目标目录已有 project.yaml：本次只补齐缺失文件，档案以既有内容为准。 */
  reusedProject: boolean;
  /** 已有档案时与既有值一致、按无操作处理的显式参数字段。 */
  matchedFields: string[];
}

const NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export function validateProjectName(name: string): void {
  if (!NAME_PATTERN.test(name)) {
    throw usageError(
      `项目名不合法：${name}`,
      '项目名只能包含字母、数字、点、下划线和短横线，且以字母或数字开头，例如 demo',
    );
  }
}

function sameStringSet(left: readonly string[], right: readonly string[]): boolean {
  const leftSet = new Set(left);
  const rightSet = new Set(right);
  if (leftSet.size !== rightSet.size) {
    return false;
  }
  for (const value of leftSet) {
    if (!rightSet.has(value)) {
      return false;
    }
  }
  return true;
}

function projectReadme(name: string, description: string): string {
  return `# ${name}

${description || '本目录是一个 aitest 项目工作区。'}

## 目录说明

- \`project.yaml\`：项目档案（环境、登录引用、范围、只读策略、待确认问题）
- \`requirements/\`：需求原文与摘要
- \`docs/\`：接口文档、设计说明、会议记录
- \`knowledge/\`：结构化知识与证据（探索结果写在这里）
- \`sources/\`：源码引用与索引，不存放仓库副本
- \`iterations/\`：每次运行的结果、报告与截图
- \`recipes/\`：关键链路配方
- \`capabilities/\`：可执行的原子能力（读/写），写能力受 \`write_policy\` 授权约束

## 常用命令

\`\`\`bash
aitest project status
aitest explore
aitest kb search "关键词"
aitest case run case.yaml
aitest report show
\`\`\`

项目目录可以直接纳入 Git；\`.gitignore\` 已排除登录态、审计日志、截图等本地证据。
`;
}

/**
 * 把命令行显式参数叠加到项目档案上。
 *
 * 模板只提供默认值：先按模板生成档案，再用本函数覆盖用户明确输入的字段，
 * 避免模板里的默认值（例如空的只读 POST 白名单）把显式参数悄悄冲掉。
 */
function applyExplicitInitOptions(project: LoadedProject, options: InitOptions): void {
  let changed = false;
  if (options.baseUrl) {
    const environmentId = project.data.environments[0]?.id ?? 'primary';
    project.data.environments = [buildEnvironment(options.baseUrl, environmentId)];
    if (project.data.status !== 'ready_write') {
      project.data.status = 'ready_readonly';
    }
    changed = true;
  }
  if (options.description !== undefined) {
    project.data.identity.description = options.description;
    changed = true;
  }
  if (options.readPostPatterns && options.readPostPatterns.length > 0) {
    project.data.policy.read_post_patterns = [...options.readPostPatterns];
    changed = true;
  }
  if (changed) {
    project.data.updated_at = nowIso();
  }
}

const IGNORE_CONTENT = `# 运行证据与本地凭据，不入库
knowledge/state/
knowledge/audit/
knowledge/evidence/
iterations/*/runs/*/
node_modules/
.env
.env.*
*.log
`;

export function initProject(options: InitOptions): InitResult {
  const { name, cwd, home } = options;
  validateProjectName(name);
  const targetDir = path.resolve(options.dir ?? path.join(cwd, name));
  const template = options.template ? resolveProjectTemplate(options.template, cwd) : undefined;

  if (exists(targetDir)) {
    if (!isDirectory(targetDir)) {
      throw usageError(`目标路径已存在且不是目录：${targetDir}`);
    }
    const entries = fs.readdirSync(targetDir);
    if (entries.length > 0 && !options.force) {
      throw usageError(
        `目标目录非空：${targetDir}`,
        '换一个项目名或目录，确需复用请加 --force（只会补齐缺失文件，不删除现有内容）',
      );
    }
  }

  const projectYamlExisted = exists(path.join(targetDir, PROJECT_FILE));
  ensureDir(targetDir);
  for (const dir of DEFAULT_PROJECT_DIRS) {
    ensureDir(path.join(targetDir, dir));
  }

  // 已有档案时以磁盘上的档案为权威：init 只补齐缺失文件，绝不写回 project.yaml。
  // 显式参数与既有值必须一致，否则直接报错，避免用命令行参数悄悄改写项目配置。
  let project: LoadedProject;
  const matchedFields: string[] = [];
  if (projectYamlExisted) {
    project = loadProject(targetDir);
    const conflicts: string[] = [];
    if (options.baseUrl) {
      const current = project.data.environments[0]?.base_url;
      if (current !== options.baseUrl) {
        conflicts.push(`--base-url ${options.baseUrl}（档案中为 ${current ?? '未配置'}）`);
      } else {
        matchedFields.push('environments');
      }
    }
    if (options.description !== undefined) {
      if (project.data.identity.description !== options.description) {
        conflicts.push(`--description（档案中为 ${project.data.identity.description || '空'}）`);
      } else {
        matchedFields.push('identity.description');
      }
    }
    if (options.readPostPatterns && options.readPostPatterns.length > 0) {
      if (!sameStringSet(project.data.policy.read_post_patterns, options.readPostPatterns)) {
        conflicts.push(
          `--read-post ${options.readPostPatterns.join(',')}（档案中为 ${project.data.policy.read_post_patterns.join(',') || '空'}）`,
        );
      } else {
        matchedFields.push('policy.read_post_patterns');
      }
    }
    if (conflicts.length > 0) {
      throw usageError(
        `显式参数与既有档案不一致：${conflicts.join('；')}`,
        `已有 project.yaml 是权威档案，init 不会用命令行参数覆盖；如需修改请直接编辑 ${path.join(targetDir, PROJECT_FILE)}`,
      );
    }
  } else {
    project = {
      dir: targetDir,
      file: path.join(targetDir, PROJECT_FILE),
      data: createDefaultProject(name, options.baseUrl, options.description),
    };
    project.data.identity.id = makeProjectId(name, project.data.identity.created_at);
  }

  let templateInfo: InitResult['template'];
  const copiedByTemplate: string[] = [];
  if (template) {
    templateInfo = { name: template.manifest.name, dir: template.dir, builtin: template.builtin };
    const applied = applyProjectTemplate({
      project,
      template,
      variables: templateVariables(
        name,
        options.baseUrl,
        options.description,
        project.data.identity.id,
        project.data.identity.created_at,
      ),
      keepExistingProject: projectYamlExisted,
    });
    copiedByTemplate.push(...applied.copied);
  }

  // 只有新建项目写档案；已有档案在任何情况下都不写回。
  if (!projectYamlExisted) {
    // 模板先落成默认值，显式参数最后覆盖；模板不得覆盖用户明确输入。
    applyExplicitInitOptions(project, options);
    seedOnboardingQuestions(project);
    saveProject(project);
  }

  const files: Record<string, string> = {
    '.gitignore': IGNORE_CONTENT,
    'README.md': projectReadme(name, options.description ?? ''),
    'requirements/README.md':
      '# 需求\n\n把需求原文（Markdown/Word 导出文本）放在这里，或执行 `aitest req add <file>` 导入。\n导入后生成带 ID、来源与版本的需求条目，供 `aitest case draft --req <id>` 生成用例上下文。\n',
    'cases/README.md':
      '# 用例\n\n- `cases/draft/`：宿主 AI 生成的用例草稿，不能直接执行；\n- `cases/confirmed/`：人工确认后可执行的用例；\n- `cases/confirmations/`：确认记录（确认人、时间、内容哈希）；\n- `cases/context/`：`aitest case draft --out` 生成的需求上下文包。\n\n流程：`aitest req add <file>` → `aitest case draft --req <id>` → 写草稿 → `aitest case validate` → `aitest case confirm` → `aitest case run`。\n',
    'docs/README.md': '# 文档\n\n接口文档、设计说明、测试环境说明放在这里。\n',
    'knowledge/README.md':
      '# 知识库\n\n由 `aitest explore` 或宿主 AI 写入的结构化知识条目，每条带来源、置信度与证据。\n不要手工存放凭据。\n',
    'sources/README.md':
      '# 源码引用\n\n`aitest source add` 只在这个目录记录仓库地址与提交号，不复制仓库内容。\n索引结果位于 `sources/index/`。\n',
    'recipes/README.md':
      '# 配方\n\n如需声明进入目标状态所需的按钮/悬停子菜单步骤，可创建 `navigation.yaml`（schema 见项目文档）。\n',
    'capabilities/README.md':
      '# 能力\n\n把可执行的原子能力写成 `*.yaml`。写能力必须声明 `readback`，并声明 `cleanup` 或 `restore`；不可逆能力默认拒绝执行。能力通过 `operation` 与 `scope` 受 `write_policy` 约束。\n',
    'runs/README.md':
      '# 运行记录\n\n顶层 runs/ 为预留入口；当前每次运行的证据写在 iterations/<月>/runs/<运行ID>/（result.json、report.md、audit.jsonl、截图）。\n',
    'iterations/.gitkeep': '',
  };
  const createdFiles: string[] = [...copiedByTemplate];
  for (const [relative, content] of Object.entries(files)) {
    const file = path.join(targetDir, relative);
    if (exists(file)) {
      continue;
    }
    writeTextFile(file, content);
    if (!createdFiles.includes(relative)) {
      createdFiles.push(relative);
    }
  }

  const registry = new RegistryStore(home);
  registry.register(project.data.identity.name || name, targetDir);

  return { project, createdFiles, template: templateInfo, reusedProject: projectYamlExisted, matchedFields };
}
