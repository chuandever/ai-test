import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { validateProjectPackage } from '../../src/core/projectValidate.js';
import { addRequirement } from '../../src/core/requirements.js';
import { confirmCase } from '../../src/core/caseWorkflow.js';
import { cleanup, createTestProject } from '../helpers.js';

const dirs: string[] = [];

function project(options: Parameters<typeof createTestProject>[0] = {}) {
  const created = createTestProject(options);
  dirs.push(created.dir);
  return created;
}

afterEach(() => {
  while (dirs.length > 0) {
    cleanup(dirs.pop() as string);
  }
});

const linkedCase = `id: REQ-1-list
title: 列表可见
requirement_ids: [REQ-1]
expected_items:
  - id: e-list
    description: 列表可见
steps:
  - id: visible
    action: expect_visible
    selector: '#list'
    covers: [e-list]
`;

describe('项目包校验', () => {
  it('结构完整的项目通过校验', () => {
    const loaded = project();
    const validation = validateProjectPackage(loaded);
    expect(validation.ok).toBe(true);
    expect(validation.errors).toEqual([]);
    expect(validation.project.name).toBe('demo');
    expect(validation.project.environments).toBe(1);
  });

  it('缺少必需目录、环境或出现明文凭据时报错', () => {
    const loaded = project();
    fs.rmSync(path.join(loaded.dir, 'requirements'), { recursive: true, force: true });
    loaded.data.auth.enabled = true;
    loaded.data.auth.username_ref = 'admin';
    loaded.data.auth.password_ref = 'env:SECRET';
    loaded.data.environments = [];
    const validation = validateProjectPackage(loaded);
    expect(validation.ok).toBe(false);
    expect(validation.errors.map((item) => item.code)).toEqual(
      expect.arrayContaining(['DIR_MISSING', 'AUTH_REF_PLAINTEXT']),
    );
    expect(validation.warnings.map((item) => item.code)).toContain('NO_ENVIRONMENT');
    expect(validation.checks.find((item) => item.id === 'environment')?.ok).toBe(false);
  });

  it('需求、能力、用例损坏时逐项报错', () => {
    const loaded = project();
    fs.writeFileSync(path.join(loaded.dir, 'requirements', 'bad.yaml'), 'schema: other\n', 'utf8');
    fs.writeFileSync(path.join(loaded.dir, 'capabilities', 'bad.yaml'), 'id: bad\n', 'utf8');
    fs.mkdirSync(path.join(loaded.dir, 'cases', 'draft'), { recursive: true });
    fs.writeFileSync(
      path.join(loaded.dir, 'cases', 'draft', 'bad.yaml'),
      'id: bad-case\ntitle: 坏用例\nsteps:\n  - id: x\n    action: unknown\n',
      'utf8',
    );
    const validation = validateProjectPackage(loaded);
    expect(validation.ok).toBe(false);
    expect(validation.errors.map((item) => item.code)).toEqual(
      expect.arrayContaining(['REQUIREMENT_INVALID', 'CAPABILITY_INVALID', 'CASE_INVALID']),
    );
  });

  it('草稿允许未确认；已确认目录中的需求用例必须带有效确认记录', () => {
    const loaded = project();
    addRequirement({ project: loaded, content: '正文', id: 'REQ-1', title: '需求' });
    fs.mkdirSync(path.join(loaded.dir, 'cases', 'draft'), { recursive: true });
    const draftFile = path.join(loaded.dir, 'cases', 'draft', 'REQ-1-list.yaml');
    fs.writeFileSync(draftFile, linkedCase, 'utf8');
    expect(validateProjectPackage(loaded).ok).toBe(true);

    const confirmedFile = path.join(loaded.dir, 'cases', 'confirmed', 'REQ-1-list.yaml');
    fs.mkdirSync(path.dirname(confirmedFile), { recursive: true });
    fs.writeFileSync(confirmedFile, linkedCase, 'utf8');
    const missing = validateProjectPackage(loaded);
    expect(missing.ok).toBe(false);
    expect(missing.errors.some((item) => item.code === 'CASE_UNCONFIRMED')).toBe(true);

    const result = confirmCase({ project: loaded, reference: confirmedFile, by: 'tester' });
    expect(validateProjectPackage(loaded).ok).toBe(true);
    fs.appendFileSync(result.file, '\n# changed\n', 'utf8');
    const stale = validateProjectPackage(loaded);
    expect(stale.errors.some((item) => item.code === 'CASE_CONFIRMATION_STALE')).toBe(true);
  });

  it('确认记录损坏时汇总为错误并继续其余检查', () => {
    const loaded = project();
    addRequirement({ project: loaded, content: '正文', id: 'REQ-1', title: '需求' });
    const confirmedFile = path.join(loaded.dir, 'cases', 'confirmed', 'REQ-1-list.yaml');
    fs.mkdirSync(path.dirname(confirmedFile), { recursive: true });
    fs.writeFileSync(confirmedFile, linkedCase, 'utf8');
    confirmCase({ project: loaded, reference: confirmedFile, by: 'tester' });
    const recordFile = path.join(loaded.dir, 'cases', 'confirmations', 'REQ-1-list.json');
    fs.writeFileSync(
      recordFile,
      JSON.stringify({ schema: 'other', case_id: 'REQ-1-list' }),
      'utf8',
    );
    fs.writeFileSync(path.join(loaded.dir, 'requirements', 'bad.yaml'), 'schema: other\n', 'utf8');

    const validation = validateProjectPackage(loaded);
    const codes = validation.errors.map((item) => item.code);
    expect(validation.ok).toBe(false);
    expect(codes).toContain('CASE_CONFIRMATION_INVALID');
    expect(codes).toContain('REQUIREMENT_INVALID');
    expect(codes).not.toContain('CASE_CONFIRMATION_MISSING');
  });

  it('仅步骤级需求关联的已确认用例缺确认记录时同样报错', () => {
    const loaded = project();
    addRequirement({ project: loaded, content: '正文', id: 'REQ-1', title: '需求' });
    const stepOnly = `id: step-only
title: 仅步骤级
steps:
  - id: visible
    action: expect_visible
    selector: '#list'
    requirement_ids: [REQ-1]
`;
    fs.mkdirSync(path.join(loaded.dir, 'cases', 'confirmed'), { recursive: true });
    fs.writeFileSync(
      path.join(loaded.dir, 'cases', 'confirmed', 'step-only.yaml'),
      stepOnly,
      'utf8',
    );
    const validation = validateProjectPackage(loaded);
    expect(validation.errors.some((item) => item.code === 'CASE_UNCONFIRMED')).toBe(true);
  });

  it('登录引用缺失、知识索引损坏与嵌套用例目录被识别', () => {
    const loaded = project();
    loaded.data.auth.enabled = true;
    loaded.data.auth.username_ref = undefined;
    loaded.data.auth.password_ref = undefined;
    fs.writeFileSync(path.join(loaded.dir, 'knowledge', 'index.json'), '{broken', 'utf8');
    fs.mkdirSync(path.join(loaded.dir, 'cases', 'draft', 'nested'), { recursive: true });
    fs.writeFileSync(
      path.join(loaded.dir, 'cases', 'draft', 'nested', 'ok.yaml'),
      'id: nested-ok\ntitle: 嵌套\nsteps:\n  - id: v\n    action: expect_visible\n    selector: "#a"\n',
      'utf8',
    );
    const validation = validateProjectPackage(loaded);
    expect(validation.warnings.map((item) => item.code)).toContain('AUTH_REF_MISSING');
    expect(validation.errors.map((item) => item.code)).toContain('KNOWLEDGE_INVALID');
    expect(validation.project.cases).toBe(1);
  });

  it('写策略授权不完整时给出警告', () => {
    const loaded = project();
    loaded.data.write_policy.status = 'approved';
    const validation = validateProjectPackage(loaded);
    expect(validation.warnings.map((item) => item.code)).toEqual(
      expect.arrayContaining(['WRITE_POLICY_INCOMPLETE', 'WRITE_APPROVAL_REF_MISSING']),
    );
  });
});