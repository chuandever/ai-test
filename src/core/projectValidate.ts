import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';

import { loadCapabilities } from './capability.js';
import {
  caseDirs,
  caseRequirementIds,
  checkCase,
  loadConfirmation,
} from './caseWorkflow.js';
import { parseCaseDefinition } from './caseRunner.js';
import { KnowledgeStore } from './kb.js';
import { loadRequirements } from './requirements.js';
import { isSecretRef } from './secrets.js';
import { isDirectory, readTextFile, sha256File } from './fsx.js';
import type { LoadedProject } from '../types.js';

export interface PackageIssue {
  level: 'error' | 'warning';
  code: string;
  message: string;
  file?: string;
}

export interface ProjectValidation {
  ok: boolean;
  project: {
    name: string;
    dir: string;
    status: string;
    environments: number;
    requirements: number;
    capabilities: number;
    cases: number;
  };
  checks: Array<{ id: string; ok: boolean; message: string }>;
  errors: PackageIssue[];
  warnings: PackageIssue[];
}

const REQUIRED_DIRS = [
  'requirements',
  'knowledge',
  'capabilities',
  'recipes',
  'sources',
  'iterations',
];

function caseFiles(project: LoadedProject): string[] {
  const dirs = caseDirs(project);
  const files: string[] = [];
  const visit = (dir: string): void => {
    if (!isDirectory(dir)) {
      return;
    }
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const absolute = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        visit(absolute);
        continue;
      }
      if (/\.ya?ml$/i.test(entry.name)) {
        files.push(absolute);
      }
    }
  };
  visit(dirs.root);
  return files.sort();
}

export function validateProjectPackage(project: LoadedProject): ProjectValidation {
  const errors: PackageIssue[] = [];
  const warnings: PackageIssue[] = [];
  const checks: Array<{ id: string; ok: boolean; message: string }> = [];
  const record = (id: string, ok: boolean, message: string): void => {
    checks.push({ id, ok, message });
  };

  record('project.schema', true, `project.yaml schema 有效：${project.data.schema}`);

  if (project.data.environments.length === 0) {
    warnings.push({
      level: 'warning',
      code: 'NO_ENVIRONMENT',
      message: '尚未配置被测环境；只读探索与用例执行前需要填写 environments[0].base_url',
    });
    record('environment', false, '未配置环境');
  } else {
    record('environment', true, `环境：${project.data.environments[0]?.base_url}`);
  }

  const auth = project.data.auth;
  if (auth.enabled && (!auth.username_ref || !auth.password_ref)) {
    warnings.push({
      level: 'warning',
      code: 'AUTH_REF_MISSING',
      message: '已启用登录，但 username_ref / password_ref 不完整；登录时会要求补充',
    });
  }
  for (const [label, ref] of [
    ['username_ref', auth.username_ref],
    ['password_ref', auth.password_ref],
  ] as const) {
    if (ref && !isSecretRef(ref)) {
      errors.push({
        level: 'error',
        code: 'AUTH_REF_PLAINTEXT',
        message: `${label} 必须是 env: 或 file: 凭据引用，不能写明文`,
      });
    }
  }

  for (const dir of REQUIRED_DIRS) {
    const absolute = path.join(project.dir, dir);
    if (!isDirectory(absolute)) {
      errors.push({
        level: 'error',
        code: 'DIR_MISSING',
        message: `缺少项目目录：${dir}`,
        file: dir,
      });
    }
  }
  const dirs = caseDirs(project);
  for (const [label, dir] of [
    ['cases/draft', dirs.draft],
    ['cases/confirmed', dirs.confirmed],
    ['cases/confirmations', dirs.confirmations],
  ] as const) {
    if (!isDirectory(dir)) {
      warnings.push({
        level: 'warning',
        code: 'CASE_DIR_MISSING',
        message: `缺少用例目录：${label}（首次确认时会自动创建）`,
      });
    }
  }
  record('layout', !errors.some((item) => item.code === 'DIR_MISSING'), '项目目录结构');

  const requirementResult = loadRequirements(project);
  for (const item of requirementResult.errors) {
    errors.push({
      level: 'error',
      code: 'REQUIREMENT_INVALID',
      message: item.message,
      file: item.file,
    });
  }
  record(
    'requirements',
    requirementResult.errors.length === 0,
    `需求条目：${requirementResult.entries.length} 条`,
  );

  try {
    new KnowledgeStore(project).loadIndex();
    record('knowledge', true, '知识索引可读取');
  } catch (error) {
    errors.push({
      level: 'error',
      code: 'KNOWLEDGE_INVALID',
      message: `知识索引无法读取：${(error as Error).message}`,
    });
    record('knowledge', false, '知识索引异常');
  }

  const capabilities = loadCapabilities(project);
  for (const item of capabilities.errors) {
    errors.push({
      level: 'error',
      code: 'CAPABILITY_INVALID',
      message: item.errors.join('；'),
      file: item.file,
    });
  }
  record(
    'capabilities',
    capabilities.errors.length === 0,
    `能力：${capabilities.capabilities.size} 个`,
  );

  let cases = 0;
  for (const file of caseFiles(project)) {
    let definition;
    try {
      const parsed = parseCaseDefinition(YAML.parse(readTextFile(file)));
      if (!parsed.definition) {
        throw new Error(parsed.errors.join('；'));
      }
      definition = parsed.definition;
    } catch (error) {
      errors.push({
        level: 'error',
        code: 'CASE_INVALID',
        message: `用例无法解析：${(error as Error).message}`,
        file,
      });
      continue;
    }
    cases += 1;
    const check = checkCase(project, definition);
    for (const item of check.errors) {
      errors.push({
        level: 'error',
        code: `CASE_${item.code}`,
        message: item.message,
        file,
      });
    }
    for (const item of check.warnings) {
      warnings.push({
        level: 'warning',
        code: `CASE_${item.code}`,
        message: item.message,
        file,
      });
    }
    const relative = path.relative(project.dir, file).split(path.sep).join('/');
    const isDraft = relative.startsWith('cases/draft/');
    if (!isDraft && caseRequirementIds(definition).length > 0) {
      let confirmation;
      let confirmationReadable = true;
      try {
        confirmation = loadConfirmation(project, definition.id);
      } catch (error) {
        confirmationReadable = false;
        errors.push({
          level: 'error',
          code: 'CASE_CONFIRMATION_INVALID',
          message: `确认记录无法读取：${definition.id}（${(error as Error).message}）`,
          file,
        });
      }
      if (!confirmation && confirmationReadable) {
        errors.push({
          level: 'error',
          code: 'CASE_UNCONFIRMED',
          message: `需求驱动用例未确认：${definition.id}`,
          file,
        });
      } else if (confirmation && confirmation.case_sha256 !== sha256File(file)) {
        errors.push({
          level: 'error',
          code: 'CASE_CONFIRMATION_STALE',
          message: `用例确认后内容已变化：${definition.id}`,
          file,
        });
      }
    }
  }
  record('cases', !errors.some((item) => item.code.startsWith('CASE_')), `用例：${cases} 条`);

  if (project.data.write_policy.status === 'approved') {
    const policy = project.data.write_policy;
    for (const [field, value] of [
      ['allowed_ops', policy.allowed_ops],
      ['allowed_environments', policy.allowed_environments],
      ['allowed_scopes', policy.allowed_scopes],
    ] as const) {
      if (value.length === 0) {
        warnings.push({
          level: 'warning',
          code: 'WRITE_POLICY_INCOMPLETE',
          message: `write_policy 已授权但 ${field} 为空，写计划会被拒绝`,
        });
      }
    }
    if (!policy.approval_ref) {
      warnings.push({
        level: 'warning',
        code: 'WRITE_APPROVAL_REF_MISSING',
        message: 'write_policy 已授权但缺少 approval_ref，无法追溯授权来源',
      });
    }
  }

  return {
    ok: errors.length === 0,
    project: {
      name: project.data.identity.name,
      dir: project.dir,
      status: project.data.status,
      environments: project.data.environments.length,
      requirements: requirementResult.entries.length,
      capabilities: capabilities.capabilities.size,
      cases,
    },
    checks,
    errors,
    warnings,
  };
}

