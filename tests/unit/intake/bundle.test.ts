import fs from 'node:fs';
import path from 'node:path';

import YAML from 'yaml';
import { afterEach, describe, expect, it } from 'vitest';

import { V1Error } from '../../../src/contracts/errors.js';
import { validateWithSchema } from '../../../src/contracts/loader.js';
import { normalizeIntake } from '../../../src/intake/bundleBuilder.js';
import type { IntakeEnvironmentInput, IntakeRequest } from '../../../src/intake/types.js';
import type { Assumption, Gap, InputBundle } from '../../../src/contracts/types.js';

function environmentsOf(bundle: InputBundle): Array<Record<string, unknown>> {
  return bundle.target.environments as Array<Record<string, unknown>>;
}
import { cleanup, tempDir } from '../../helpers.js';

const dirs: string[] = [];

function workDir(): string {
  const dir = tempDir('aitest-bundle-');
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  while (dirs.length > 0) {
    cleanup(dirs.pop() as string);
  }
});

function baseRequest(overrides: Partial<IntakeRequest> = {}): IntakeRequest {
  return {
    project: { name: 'demo', description: '示例', language: 'zh-CN', version_ref: 'commit:abc1234' },
    task: {
      goal: '验证登录与列表只读闭环',
      scope: { in_scope: ['登录', '列表'], out_of_scope: ['写操作'] },
      acceptance_criteria: [{ id: 'AC-1', text: '登录后可访问列表', source_ref: 'req:REQ-1#L1' }],
    },
    target: {
      environments: [
        {
          id: 'local',
          base_url: 'http://127.0.0.1:4173',
          allowed_hosts: ['127.0.0.1'],
        },
      ],
    },
    materials: [],
    ...overrides,
  };
}

async function expectV1(input: IntakeRequest, code: string, reasonCode?: string): Promise<V1Error> {
  try {
    await normalizeIntake(input, { now: new Date('2026-12-25T05:00:00.000Z'), baseDir: workDir() });
  } catch (error) {
    expect(error).toBeInstanceOf(V1Error);
    const v1 = error as V1Error;
    expect(v1.code).toBe(code);
    if (reasonCode !== undefined) {
      expect(v1.reasonCode).toBe(reasonCode);
    }
    return v1;
  }
  throw new Error('expected normalizeIntake to throw');
}

describe('normalizeIntake 主链路', () => {
  it('缺可选输入时降级不阻塞并产出符合 Schema 的 InputBundle', async () => {
    const result = await normalizeIntake(baseRequest(), {
      now: new Date('2026-12-25T05:00:00.000Z'),
      baseDir: workDir(),
    });
    expect(result.blocking).toBe(false);
    expect(validateWithSchema('input-bundle', result.bundle).errors).toEqual([]);
    expect(result.bundle.schema).toBe('aitest/input-bundle@1');
    expect(result.bundle.bundle_id).toMatch(/^bundle-[0-9a-f]{8}$/);
    expect(result.bundle.created_at).toBe('2026-12-25T05:00:00.000Z');
    expect(result.bundle.task.autonomy_level).toBe('L1');
    expect(result.bundle.task.execution_mode).toBe('readonly');
    expect(result.bundle.task.delivery).toEqual({
      formats: ['json', 'markdown'],
      language: 'zh-CN',
      include_evidence: true,
    });
    expect(result.bundle.target.entry_points).toEqual([]);
    expect(result.bundle.execution.write_policy).toMatchObject({
      status: 'denied',
      allowed_environments: ['local'],
      forbidden_ops: ['*'],
      allow_irreversible: false,
    });
    const codes = result.gaps.map((gap) => `${gap.code}:${gap.severity}`);
    expect(codes).toEqual(
      expect.arrayContaining([
        'missing_requirement:degrading',
        'missing_ui_design:degrading',
        'missing_code_reference:degrading',
        'auth_not_configured:info',
        'no_reset_plan:info',
      ]),
    );
    expect(result.gaps.every((gap) => /^gap-\d{3}$/.test(gap.gap_id))).toBe(true);
    expect(result.assumptions.some((item) => item.statement.includes('execution_mode'))).toBe(true);
    expect(result.bundle.provenance).toMatchObject({ built_by: 'aitest' });
  });

  it('材料齐全时覆盖需求、设计、代码、旧用例与环境说明并消除缺口', async () => {
    const dir = workDir();
    const result = await normalizeIntake(
      baseRequest({
        target: {
          environments: [
            {
              id: 'local',
              base_url: 'http://127.0.0.1:4173',
              allowed_hosts: ['127.0.0.1'],
              auth: {
                enabled: true,
                login_path: '/login',
                success_url_contains: '/app',
                credential_refs: { username: 'env:U', password: 'file:secret.txt#pwd' },
              },
              reset: { mode: 'script', ref: 'scripts/reset.sh' },
            },
          ],
          entry_points: [{ url: '/login' }],
        },
        materials: [
          {
            material_id: 'mat-req',
            kind: 'requirement',
            source: { kind: 'text', locator: 'req.md' },
            content: '# 需求\n登录后可访问列表\n',
          },
          {
            material_id: 'mat-design',
            kind: 'ui_design',
            source: { kind: 'text', locator: 'design.md' },
            sidecar: '登录页与列表页布局说明',
          },
          {
            material_id: 'mat-code',
            kind: 'code_ref',
            index_name: 'demo',
            index_summary: 'routes: /login\napis: GET /api/items',
            source: { kind: 'repo', locator: 'https://example.test/demo.git', commit: 'abc1234' },
          },
          {
            material_id: 'mat-case',
            kind: 'legacy_case',
            source: { kind: 'text', locator: 'old.yaml' },
            content: 'schema: aitest/case@1\nid: tc-1\ntitle: 旧用例\nsteps:\n  - id: s1\n    action: goto\n    path: /login\n',
          },
          {
            material_id: 'mat-env',
            kind: 'env_note',
            source: { kind: 'text', locator: 'env.yaml' },
            content: 'base_url: http://127.0.0.1:4173\nid: local\nallowed_hosts: [127.0.0.1]\nreset:\n  mode: manual\n',
          },
        ],
      }),
      { now: new Date('2026-12-25T05:00:00.000Z'), baseDir: dir },
    );
    const codes = result.gaps.map((gap) => gap.code);
    expect(codes).not.toContain('missing_requirement');
    expect(codes).not.toContain('missing_ui_design');
    expect(codes).not.toContain('missing_code_reference');
    expect(codes).not.toContain('missing_credentials');
    expect(codes).not.toContain('no_reset_plan');
    expect(result.bundle.materials.map((item) => item.material_id)).toEqual([
      'mat-req',
      'mat-design',
      'mat-code',
      'mat-case',
      'mat-env',
    ]);
    expect(result.bundle.materials.every((item) => validateWithSchema('input-bundle', { ...result.bundle, materials: [item] }).valid)).toBe(true);
    expect(result.bundle.materials[0]?.extracted.text).toContain('登录后可访问列表');
    expect(result.bundle.materials[0]?.source.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(result.bundle.materials[1]?.extracted.status).toBe('ok');
    expect(result.bundle.materials[2]?.extracted.structured_ref).toBe('source-index:demo');
    expect(result.bundle.materials[3]?.notes).toContain('旧用例');
    expect(result.bundle.provenance.source_hashes.length).toBeGreaterThanOrEqual(2);
    expect(result.bundle.target.entry_points).toEqual([{ url: '/login' }]);
    expect(validateWithSchema('input-bundle', result.bundle).errors).toEqual([]);
    // 环境说明与目标环境同 id/同地址，仅补充任务输入未声明的字段
    expect(environmentsOf(result.bundle)[0]?.reset).toEqual({ mode: 'script', ref: 'scripts/reset.sh' });
  });

  it('环境说明可单独提供目标环境；冲突时保留任务输入并记录缺口', async () => {
    const dir = workDir();
    const fromNote = await normalizeIntake(
      baseRequest({
        target: undefined,
        materials: [
          {
            kind: 'env_note',
            source: { kind: 'text', locator: 'env.yaml' },
            content: [
              'id: local',
              'base_url: http://127.0.0.1:4173',
              'allowed_hosts: [127.0.0.1]',
              'login_path: /login',
              'username_ref: env:U',
              'password_ref: env:P',
              'reset_mode: script',
              'reset_ref: reset.sh',
              'entry_points: [/login, /app]',
            ].join('\n'),
          },
        ],
      }),
      { now: new Date('2026-12-25T05:00:00.000Z'), baseDir: dir },
    );
    expect(validateWithSchema('input-bundle', fromNote.bundle).errors).toEqual([]);
    expect(environmentsOf(fromNote.bundle)).toHaveLength(1);
    expect(environmentsOf(fromNote.bundle)[0]).toMatchObject({
      id: 'local',
      base_url: 'http://127.0.0.1:4173',
      reset: { mode: 'script', ref: 'reset.sh' },
    });
    expect(fromNote.gaps.map((gap) => gap.code)).not.toContain('input_missing_target');

    const conflict = await normalizeIntake(
      baseRequest({
        materials: [
          {
            kind: 'env_note',
            source: { kind: 'text', locator: 'env.yaml' },
            content: 'id: local\nbase_url: http://127.0.0.1:9999\n',
          },
        ],
      }),
      { now: new Date('2026-12-25T05:00:00.000Z'), baseDir: dir },
    );
    expect(environmentsOf(conflict.bundle)[0]?.base_url).toBe('http://127.0.0.1:4173');
    expect(conflict.gaps.some((gap) => gap.code === 'environment_conflict')).toBe(true);
  });

  it('派生默认环境标识、allowed_hosts 与假设', async () => {
    const result = await normalizeIntake(
      baseRequest({
        target: { environments: [{ base_url: 'https://demo.test/login' }] },
      }),
      { now: new Date('2026-12-25T05:00:00.000Z'), baseDir: workDir() },
    );
    expect(environmentsOf(result.bundle)[0]).toEqual({
      id: 'env-1',
      base_url: 'https://demo.test/login',
      allowed_hosts: ['demo.test'],
    });
    const statements = result.assumptions.map((item) => item.statement);
    expect(statements.some((text) => text.includes('env-1'))).toBe(true);
    expect(statements.some((text) => text.includes('allowed_hosts'))).toBe(true);
  });
});

describe('normalizeIntake 阻塞与非法输入', () => {
  it('缺少目标或目标时返回 CONFIG_MISSING_INPUT 并附带阻塞缺口', async () => {
    const missingGoal = await expectV1(
      baseRequest({ task: { ...baseRequest().task, goal: '  ' } }),
      'CONFIG_MISSING_INPUT',
      'input_missing_goal',
    );
    expect((missingGoal.details?.gaps as Array<{ severity: string }>)[0]?.severity).toBe('blocking');

    const missingTarget = await expectV1(
      baseRequest({ target: { environments: [] } }),
      'CONFIG_MISSING_INPUT',
      'input_missing_target',
    );
    expect((missingTarget.details?.gaps as Array<{ code: string }>)[0]?.code).toBe('input_missing_target');

    const emptyBase = await expectV1(
      baseRequest({ target: { environments: [{ id: 'local' }] } }),
      'CONFIG_MISSING_INPUT',
      'input_missing_target',
    );
    expect(emptyBase.message).toContain('base_url');

    const both = await expectV1(
      baseRequest({ task: { ...baseRequest().task, goal: '' }, target: { environments: [] } }),
      'CONFIG_MISSING_INPUT',
      'input_missing_target',
    );
    expect(both.message).toContain('目标环境');
    expect((both.details?.gaps as unknown[]).length).toBe(2);
  });

  it('格式非法或凭据明文直接拒绝', async () => {
    await expectV1(null as unknown as IntakeRequest, 'INPUT_INVALID', 'validation_failed');
    await expectV1(baseRequest({ created_at: 'not-a-date' }), 'INPUT_INVALID', 'validation_failed');
    await expectV1(baseRequest({ bundle_id: 'bundle-x' }), 'INPUT_INVALID', 'validation_failed');
    await expectV1(
      baseRequest({ target: { environments: [{ id: 'local', base_url: 'not-a-url', allowed_hosts: ['x'] }] } }),
      'INPUT_INVALID',
      'validation_failed',
    );
    await expectV1(
      baseRequest({ target: { environments: [{ id: 'local', base_url: 'ftp://x.test', allowed_hosts: ['x'] }] } }),
      'INPUT_INVALID',
      'validation_failed',
    );
    await expectV1(
      baseRequest({ target: { environments: ['not-an-object' as unknown as { id: string }] } }),
      'INPUT_INVALID',
      'validation_failed',
    );
    await expectV1(
      baseRequest({ task: { ...baseRequest().task, autonomy_level: 'L9' as 'L1' } }),
      'INPUT_INVALID',
      'validation_failed',
    );
    await expectV1(
      baseRequest({ task: { ...baseRequest().task, execution_mode: 'bogus' as 'readonly' } }),
      'INPUT_INVALID',
      'validation_failed',
    );
    await expectV1(
      baseRequest({ execution: { write_policy: { status: 'bogus' } } }),
      'INPUT_INVALID',
      'validation_failed',
    );
    await expectV1(
      baseRequest({ execution: { write_policy: 'nope' as unknown as Record<string, unknown> } }),
      'INPUT_INVALID',
      'validation_failed',
    );
    await expectV1(
      baseRequest({
        target: { environments: [{ id: 'local', base_url: 'http://x.test', allowed_hosts: ['x'], reset: { mode: 'bogus' as 'manual' } }] },
      }),
      'INPUT_INVALID',
      'validation_failed',
    );
    await expectV1(
      baseRequest({
        target: { environments: [{ id: 'local', base_url: 'http://x.test', allowed_hosts: ['x'], reset: 'nope' as unknown as { mode: 'manual' } }] },
      }),
      'INPUT_INVALID',
      'validation_failed',
    );
    await expectV1(
      baseRequest({
        target: {
          environments: [
            { id: 'local', base_url: 'http://x.test', allowed_hosts: ['x'], auth: 'nope' as unknown as Record<string, never> },
          ],
        },
      }),
      'INPUT_INVALID',
      'validation_failed',
    );
    for (const bad of ['plain-password', 'data:user#password', 'file:onlypath', 'ENV:U']) {
      await expectV1(
        baseRequest({
          target: {
            environments: [
              {
                id: 'local',
                base_url: 'http://x.test',
                allowed_hosts: ['x'],
                auth: { enabled: true, credential_refs: { username: 'env:U', password: bad } },
              },
            ],
          },
        }),
        'INPUT_INVALID',
        'validation_failed',
      );
    }
    await expectV1(
      baseRequest({
        materials: [
          { material_id: 'dup', kind: 'doc', source: { kind: 'text', locator: 'a' }, content: 'a' },
          { material_id: 'dup', kind: 'doc', source: { kind: 'text', locator: 'b' }, content: 'b' },
        ],
      }),
      'INPUT_INVALID',
      'validation_failed',
    );
    await expectV1(
      baseRequest({
        materials: [{ kind: 'unknown' as 'doc', source: { kind: 'text', locator: 'a' }, content: 'a' }],
      }),
      'INPUT_INVALID',
      'material_unsupported',
    );
    const schemaFailure = await expectV1(
      baseRequest({
        assumptions: [{ assumption_id: 'as-bad', statement: 'x', source_refs: [], confidence: 'high', status: 'bad' as 'accepted' }],
      }),
      'INPUT_INVALID',
      'validation_failed',
    );
    expect(Array.isArray(schemaFailure.details?.errors)).toBe(true);
    await expectV1(
      baseRequest({ gaps: [{ code: 'x', severity: 'bad' as 'info', area: 'requirement', message: 'm', impact: 'i' } as unknown as Gap] }),
      'INPUT_INVALID',
      'validation_failed',
    );
  });

  it('认证缺凭据或未配置时给出降级/提示缺口', async () => {
    const missingCreds = await normalizeIntake(
      baseRequest({
        target: {
          environments: [
            {
              id: 'local',
              base_url: 'http://x.test',
              allowed_hosts: ['x'],
              auth: { enabled: true, login_path: '/login', credential_refs: { username: 'env:U' } },
            },
          ],
        },
      }),
      { now: new Date('2026-12-25T05:00:00.000Z'), baseDir: workDir() },
    );
    expect(missingCreds.gaps.some((gap) => gap.code === 'missing_credentials' && gap.severity === 'degrading')).toBe(true);

    const disabled = await normalizeIntake(
      baseRequest({
        target: {
          environments: [
            {
              id: 'local',
              base_url: 'http://x.test',
              allowed_hosts: ['x'],
              auth: { enabled: false },
              reset: { mode: 'none' },
            },
          ],
        },
      }),
      { now: new Date('2026-12-25T05:00:00.000Z'), baseDir: workDir() },
    );
    expect(disabled.gaps.map((gap) => gap.code)).not.toContain('missing_credentials');
    expect(disabled.gaps.map((gap) => gap.code)).toContain('no_reset_plan');
  });
});

describe('normalizeIntake 材料处理与落盘', () => {
  it('适配器未知回退、材料读取失败降级且不阻塞', async () => {
    const dir = workDir();
    const result = await normalizeIntake(
      baseRequest({
        materials: [
          {
            material_id: 'mat-a',
            kind: 'doc',
            adapter: 'missing-adapter',
            source: { kind: 'text', locator: 'a.md' },
            content: '# 文档\n说明',
          },
          {
            material_id: 'mat-b',
            kind: 'requirement',
            adapter: 'requirement-markdown',
            source: { kind: 'file', locator: 'missing.md' },
          },
        ],
      }),
      { now: new Date('2026-12-25T05:00:00.000Z'), baseDir: dir },
    );
    expect(result.bundle.materials).toHaveLength(2);
    expect(result.bundle.materials[0]?.adapter).toBe('text-structured');
    expect(result.gaps.some((gap) => gap.code === 'adapter_unknown')).toBe(true);
    expect(result.bundle.materials[1]?.extracted.status).toBe('degraded');
    expect(result.gaps.some((gap) => gap.code === 'material_unreadable' && gap.severity === 'degrading')).toBe(true);
    expect(validateWithSchema('input-bundle', result.bundle).valid).toBe(true);
  });

  it('提供项目目录时落盘 bundle.yaml、抽取文本与原图', async () => {
    const dir = workDir();
    const projectDir = path.join(dir, 'project');
    fs.mkdirSync(projectDir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'screen.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]));
    const result = await normalizeIntake(
      baseRequest({
        bundle_id: 'bundle-1a2b3c4d',
        created_at: '2026-12-25T05:00:00.000Z',
        provenance: { built_by: 'user' },
        materials: [
          {
            material_id: 'mat-001',
            kind: 'requirement',
            source: { kind: 'text', locator: 'req.md', sha256: 'a'.repeat(64) },
            content: '# 需求\n正文',
            notes: '输入备注',
            trust: 'user_provided',
            captured_at: '2026-12-25T04:00:00.000Z',
          },
          {
            material_id: 'mat-002',
            kind: 'image',
            source: { kind: 'file', locator: 'screen.png' },
            sidecar: '设计说明',
          },
          {
            material_id: 'mat-003',
            kind: 'doc',
            source: { kind: 'text', locator: 'bad-hash.md', sha256: 'short' },
            content: '# 文档\n正文',
            notes: '材料备注',
          },
        ],
      }),
      { now: new Date('2026-12-25T05:00:00.000Z'), baseDir: dir, projectDir, toolVersion: '9.9.9' },
    );
    expect(result.bundle.bundle_id).toBe('bundle-1a2b3c4d');
    expect(result.bundle.provenance.built_by).toBe('user');
    expect(result.bundle.provenance.tool_version).toBe('9.9.9');
    expect(result.bundle.provenance.source_hashes).toHaveLength(2);
    expect(result.bundle.provenance.source_hashes[0]).toEqual({ ref: 'req.md', sha256: 'a'.repeat(64) });
    expect(result.bundle.provenance.source_hashes[1]?.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(result.bundle.materials[0]?.trust).toBe('user_provided');
    expect(result.bundle.materials[0]?.captured_at).toBe('2026-12-25T04:00:00.000Z');
    expect(result.bundle.materials[0]?.notes).toBe('输入备注');
    expect(result.artifacts).toContain('inputs/bundle-1a2b3c4d/bundle.yaml');
    const bundleFile = path.join(projectDir, 'inputs', 'bundle-1a2b3c4d', 'bundle.yaml');
    expect(fs.existsSync(bundleFile)).toBe(true);
    const parsed = YAML.parse(fs.readFileSync(bundleFile, 'utf8')) as Record<string, unknown>;
    expect(validateWithSchema('input-bundle', parsed).errors).toEqual([]);
    const materialFile = path.join(projectDir, 'inputs', 'bundle-1a2b3c4d', 'materials', 'mat-001.md');
    expect(fs.readFileSync(materialFile, 'utf8')).toContain('正文');
    const imageFile = path.join(projectDir, 'inputs', 'bundle-1a2b3c4d', 'materials', 'mat-002.png');
    expect(fs.readFileSync(imageFile).equals(fs.readFileSync(path.join(dir, 'screen.png')))).toBe(true);
    void workDir;
  });

  it('确定性生成 bundle_id 并保留提供的缺口与假设顺序', async () => {
    const request = baseRequest({
      gaps: [{ gap_id: 'gap-001', code: 'custom', severity: 'info', area: 'requirement', message: 'm', impact: 'i' }],
      assumptions: [{ assumption_id: 'as-001', statement: '已有假设', source_refs: [], confidence: 'high', status: 'accepted' }],
    });
    const options = { now: new Date('2026-12-25T05:00:00.000Z'), baseDir: workDir() };
    const first = await normalizeIntake(request, options);
    const second = await normalizeIntake(request, options);
    expect(first.bundle.bundle_id).toBe(second.bundle.bundle_id);
    expect(first.gaps[0]?.gap_id).toBe('gap-001');
    expect(first.gaps[0]?.code).toBe('custom');
    expect(first.bundle.assumptions[0]?.assumption_id).toBe('as-001');
    expect(first.bundle.assumptions.some((item) => item.assumption_id === 'as-001')).toBe(true);
    expect(new Set(first.gaps.map((gap) => gap.gap_id)).size).toBe(first.gaps.length);
    expect(new Set(first.bundle.assumptions.map((item) => item.assumption_id)).size).toBe(
      first.bundle.assumptions.length,
    );
  });
});

describe('normalizeIntake 安全与降级产物', () => {
  it('拒绝非法 material_id 并阻止路径穿越写出项目目录', async () => {
    const dir = workDir();
    const projectDir = path.join(dir, 'project');
    fs.mkdirSync(projectDir, { recursive: true });
    for (const bad of ['../escaped', '../../../../../../escaped', 'a/b', '.hidden', 'a'.repeat(129)]) {
      await expectV1(
        baseRequest({
          materials: [
            {
              material_id: bad,
              kind: 'requirement',
              source: { kind: 'text', locator: 'req.md' },
              content: '# hi\nbody',
            },
          ],
        }),
        'INPUT_INVALID',
        'validation_failed',
      );
    }
    expect(fs.existsSync(path.join(dir, 'escaped.md'))).toBe(false);
    expect(fs.existsSync(path.join(projectDir, 'escaped.md'))).toBe(false);
    const ok = await normalizeIntake(
      baseRequest({
        materials: [
          {
            material_id: 'mat_ok.1-A',
            kind: 'requirement',
            source: { kind: 'text', locator: 'req.md' },
            content: '# hi\nbody',
          },
        ],
      }),
      { now: new Date('2026-12-25T05:00:00.000Z'), baseDir: dir, projectDir },
    );
    expect(ok.bundle.materials[0]?.content_ref).toMatch(/\/mat_ok\.1-A\.md$/);
    expect(fs.existsSync(path.join(projectDir, ok.bundle.materials[0]?.content_ref ?? ''))).toBe(true);
  });

  it('降级材料也落盘可解析的占位元数据文件并规范扩展名', async () => {
    const dir = workDir();
    const projectDir = path.join(dir, 'project');
    fs.mkdirSync(projectDir, { recursive: true });
    const result = await normalizeIntake(
      baseRequest({
        materials: [
          {
            material_id: 'mat-missing',
            kind: 'requirement',
            source: { kind: 'file', locator: 'missing.md' },
          },
          {
            material_id: 'mat-url',
            kind: 'doc',
            source: { kind: 'url', locator: 'https://example.test/doc?token=secret' },
          },
        ],
      }),
      { now: new Date('2026-12-25T05:00:00.000Z'), baseDir: dir, projectDir },
    );
    for (const material of result.bundle.materials) {
      expect(material.content_ref.endsWith('.json')).toBe(true);
      const file = path.join(projectDir, material.content_ref);
      expect(fs.existsSync(file)).toBe(true);
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
      expect(parsed).toMatchObject({
        material_id: material.material_id,
        status: 'degraded',
        source: { kind: material.source.kind },
      });
      expect(String((parsed.source as Record<string, unknown>).locator)).not.toContain('secret');
    }
    expect(validateWithSchema('input-bundle', result.bundle).valid).toBe(true);
  });

  it('适配器返回异常扩展名时回退安全扩展名', async () => {
    const dir = workDir();
    const projectDir = path.join(dir, 'project');
    fs.mkdirSync(projectDir, { recursive: true });
    const registry = {
      resolve: () => ({
        adapter: {
          kind: 'custom',
          accepts: () => true,
          normalize: () => ({
            adapter: 'custom',
            title: '自定义',
            extracted: { status: 'ok' as const, text: 'content', summary: '摘要' },
            content: 'content',
            contentExtension: '../../evil',
            gaps: [],
          }),
        },
      }),
    };
    const result = await normalizeIntake(
      baseRequest({
        materials: [{ material_id: 'mat-custom', kind: 'doc', source: { kind: 'text', locator: 'custom' } }],
      }),
      { now: new Date('2026-12-25T05:00:00.000Z'), baseDir: dir, projectDir, adapterRegistry: registry },
    );
    expect(result.bundle.materials[0]?.content_ref).toBe(
      `inputs/${result.bundle.bundle_id}/materials/mat-custom.md`,
    );
    expect(fs.existsSync(path.join(projectDir, result.bundle.materials[0]?.content_ref ?? ''))).toBe(true);
  });
});

describe('normalizeIntake 凭据脱敏（Q11）与扩展名回退', () => {
  it('URL locator 派生的摘要、缺口、占位文件与 bundle.yaml 均不含明文凭据', async () => {
    const dir = workDir();
    const projectDir = path.join(dir, 'project');
    fs.mkdirSync(projectDir, { recursive: true });
    const secretUrl = 'https://admin:topsecret@example.test/docs/a.md?token=secret123#frag';
    const result = await normalizeIntake(
      baseRequest({
        gaps: [
          {
            gap_id: 'gap-in',
            code: 'custom_gap',
            severity: 'info',
            area: 'requirement',
            message: `参考 ${secretUrl}`,
            impact: `影响 ${secretUrl}`,
            needed_from: secretUrl,
          },
        ],
        materials: [
          {
            material_id: 'mat-url',
            kind: 'doc',
            source: { kind: 'url', locator: secretUrl },
            title: `标题 ${secretUrl}`,
            notes: `备注 ${secretUrl}`,
          },
          {
            material_id: 'mat-token',
            kind: 'requirement',
            source: { kind: 'text', locator: 'req.md' },
            content: `# 需求\n参见 ${secretUrl}`,
            notes: '无敏感',
          },
        ],
      }),
      { now: new Date('2026-12-25T05:00:00.000Z'), baseDir: dir, projectDir },
    );
    const serializedBundle = JSON.stringify(result.bundle);
    const bundleYaml = fs.readFileSync(
      path.join(projectDir, 'inputs', result.bundle.bundle_id, 'bundle.yaml'),
      'utf8',
    );
    for (const secret of ['topsecret', 'secret123', 'admin:']) {
      expect(serializedBundle, secret).not.toContain(secret);
      expect(bundleYaml, secret).not.toContain(secret);
    }
    const urlMaterial = result.bundle.materials.find((item) => item.material_id === 'mat-url');
    expect(urlMaterial?.source.locator).not.toContain('topsecret');
    expect(urlMaterial?.source.locator).not.toContain('secret123');
    expect(urlMaterial?.extracted.summary ?? '').not.toContain('secret123');
    expect(urlMaterial?.extracted.summary ?? '').not.toContain('topsecret');
    expect(urlMaterial?.title ?? '').not.toContain('secret123');
    expect(urlMaterial?.notes ?? '').not.toContain('secret123');
    const placeholderFile = path.join(projectDir, urlMaterial?.content_ref ?? '');
    const placeholder = fs.readFileSync(placeholderFile, 'utf8');
    expect(placeholder).not.toContain('secret123');
    expect(placeholder).not.toContain('topsecret');
    for (const gap of result.bundle.gaps) {
      expect(JSON.stringify(gap)).not.toContain('secret123');
      expect(JSON.stringify(gap)).not.toContain('topsecret');
    }
    const requirement = result.bundle.materials.find((item) => item.material_id === 'mat-token');
    expect(requirement?.extracted.text ?? '').not.toContain('secret123');
    expect(requirement?.extracted.text ?? '').not.toContain('topsecret');
    expect(validateWithSchema('input-bundle', result.bundle).valid).toBe(true);
  });

  it('base_url 与入口 URL 的明文凭据被拒绝且不回显敏感值', async () => {
    const userinfoUrl = 'http://admin:topsecret@127.0.0.1:4173';
    const queryUrl = 'http://127.0.0.1:4173/?token=secret123';
    for (const url of [userinfoUrl, queryUrl]) {
      let caught: V1Error | undefined;
      try {
        await normalizeIntake(
          baseRequest({
            target: { environments: [{ id: 'local', base_url: url, allowed_hosts: ['127.0.0.1'] }] },
          }),
          { now: new Date('2026-12-25T05:00:00.000Z'), baseDir: workDir() },
        );
      } catch (error) {
        caught = error as V1Error;
      }
      expect(caught).toBeInstanceOf(V1Error);
      expect(caught?.code).toBe('INPUT_INVALID');
      expect(caught?.reasonCode).toBe('validation_failed');
      expect(JSON.stringify({ message: caught?.message, details: caught?.details })).not.toContain(
        'topsecret',
      );
      expect(JSON.stringify({ message: caught?.message, details: caught?.details })).not.toContain(
        'secret123',
      );
    }

    let noteError: V1Error | undefined;
    try {
      await normalizeIntake(
        baseRequest({
          target: undefined,
          materials: [
            {
              kind: 'env_note',
              source: { kind: 'text', locator: 'env.yaml' },
              content: 'base_url: http://admin:topsecret@env.test\n',
            },
          ],
        }),
        { now: new Date('2026-12-25T05:00:00.000Z'), baseDir: workDir() },
      );
    } catch (error) {
      noteError = error as V1Error;
    }
    expect(noteError?.code).toBe('INPUT_INVALID');
    expect(noteError?.reasonCode).toBe('validation_failed');
    expect(noteError?.message).not.toContain('topsecret');

    await expectV1(
      baseRequest({
        target: {
          environments: [{ id: 'local', base_url: 'http://127.0.0.1:4173', allowed_hosts: ['127.0.0.1'] }],
          entry_points: [{ role: 'user', url: 'http://user:passtoken@127.0.0.1:4173/app' }],
        },
      }),
      'INPUT_INVALID',
      'validation_failed',
    );

    let entryError: V1Error | undefined;
    try {
      await normalizeIntake(
        baseRequest({
          target: undefined,
          materials: [
            {
              kind: 'env_note',
              source: { kind: 'text', locator: 'env.yaml' },
              content: 'base_url: http://env.test\nentry_points: ["http://env.test/app?token=secret999"]\n',
            },
          ],
        }),
        { now: new Date('2026-12-25T05:00:00.000Z'), baseDir: workDir() },
      );
    } catch (error) {
      entryError = error as V1Error;
    }
    expect(entryError?.code).toBe('INPUT_INVALID');
    expect(entryError?.message).not.toContain('secret999');
  });

  it('无扩展名源文件回退 .bin 并复制落盘', async () => {
    const dir = workDir();
    const projectDir = path.join(dir, 'project');
    fs.mkdirSync(projectDir, { recursive: true });
    const assetPath = path.join(dir, 'assetfile');
    fs.writeFileSync(assetPath, Buffer.from([1, 2, 3, 4]));
    const registry = {
      resolve: () => ({
        adapter: {
          kind: 'binary-custom',
          accepts: () => true,
          normalize: () => ({
            adapter: 'binary-custom',
            title: '二进制资产',
            extracted: { status: 'ok' as const, summary: '资产' },
            sourceFile: assetPath,
            gaps: [],
          }),
        },
      }),
    };
    const result = await normalizeIntake(
      baseRequest({
        materials: [{ material_id: 'mat-bin', kind: 'doc', source: { kind: 'file', locator: 'assetfile' } }],
      }),
      { now: new Date('2026-12-25T05:00:00.000Z'), baseDir: dir, projectDir, adapterRegistry: registry },
    );
    const contentRef = result.bundle.materials[0]?.content_ref ?? '';
    expect(contentRef).toMatch(/\/mat-bin\.bin$/);
    expect(fs.readFileSync(path.join(projectDir, contentRef)).equals(fs.readFileSync(assetPath))).toBe(true);
  });
});

describe('normalizeIntake 适配器异常与材料假设', () => {
  it('非契约异常降级并脱敏，材料假设补齐 ID', async () => {
    const dir = workDir();
    const registry = {
      resolve: (material: { material_id?: string }) => ({
        adapter: {
          kind: 'custom',
          accepts: () => true,
          normalize: () => {
            if (material.material_id === 'mat-throw') {
              throw new Error('boom https://example.test/x?token=secret9');
            }
            return {
              adapter: 'custom',
              title: '带假设材料',
              extracted: { status: 'ok' as const, text: '内容', summary: '摘要' },
              content: '内容',
              contentExtension: '.md',
              gaps: [],
              assumptions: [
                {
                  assumption_id: '',
                  statement: '来自材料的假设',
                  source_refs: [],
                  confidence: 'high' as const,
                  status: 'accepted' as const,
                },
              ],
            };
          },
        },
      }),
    };
    const result = await normalizeIntake(
      baseRequest({
        materials: [
          { material_id: 'mat-throw', kind: 'doc', source: { kind: 'text', locator: 'a.md' } },
          { material_id: 'mat-assume', kind: 'doc', source: { kind: 'text', locator: 'b.md' } },
        ],
      }),
      { now: new Date('2026-12-25T05:00:00.000Z'), baseDir: dir, adapterRegistry: registry },
    );
    const failed = result.bundle.materials.find((item) => item.material_id === 'mat-throw');
    expect(failed?.extracted.status).toBe('degraded');
    expect(JSON.stringify(result.bundle)).not.toContain('secret9');
    expect(result.bundle.assumptions.some((item) => item.statement === '来自材料的假设')).toBe(true);
    expect(result.bundle.assumptions.every((item) => item.assumption_id.length > 0)).toBe(true);
  });
});

describe('normalizeIntake Q16 畸形输入与 Q17 端点字段凭据', () => {
  it('畸形 gaps/assumptions 返回 INPUT_INVALID 而非 TypeError', async () => {
    const gapsError = await expectV1(
      baseRequest({
        gaps: [{ code: 'x', severity: 'info', area: 'requirement' } as unknown as Gap],
      }),
      'INPUT_INVALID',
      'validation_failed',
    );
    expect(Array.isArray(gapsError.details?.errors)).toBe(true);

    const assumptionsError = await expectV1(
      baseRequest({
        assumptions: [
          {
            assumption_id: 'as-1',
            statement: 'x',
            confidence: 'high',
            status: 'accepted',
          } as unknown as Assumption,
        ],
      }),
      'INPUT_INVALID',
      'validation_failed',
    );
    expect(Array.isArray(assumptionsError.details?.errors)).toBe(true);

    const nonArrayRefs = await expectV1(
      baseRequest({
        assumptions: [
          {
            assumption_id: 'as-2',
            statement: 'x',
            source_refs: 'bad',
            confidence: 'high',
            status: 'accepted',
          } as unknown as Assumption,
        ],
      }),
      'INPUT_INVALID',
      'validation_failed',
    );
    expect(Array.isArray(nonArrayRefs.details?.errors)).toBe(true);

    const badGapItem = await expectV1(
      baseRequest({
        gaps: [{ code: 'x', severity: 'bad', area: 'requirement', message: 'm', impact: 'i' } as unknown as Gap],
      }),
      'INPUT_INVALID',
      'validation_failed',
    );
    expect(Array.isArray(badGapItem.details?.errors)).toBe(true);
  });

  it('自定义适配器返回畸形 gaps 时安全降级并记录缺口', async () => {
    const dir = workDir();
    const registry = {
      resolve: () => ({
        adapter: {
          kind: 'custom-malformed',
          accepts: () => true,
          normalize: () => ({
            adapter: 'custom-malformed',
            title: '畸形输出',
            extracted: { status: 'ok' as const, summary: '摘要' },
            content: '内容',
            gaps: 'oops' as never,
          }),
        },
      }),
    };
    const result = await normalizeIntake(
      baseRequest({
        materials: [{ material_id: 'mat-bad', kind: 'doc', source: { kind: 'text', locator: 'a.md' } }],
      }),
      { now: new Date('2026-12-25T05:00:00.000Z'), baseDir: dir, adapterRegistry: registry },
    );
    expect(result.gaps.some((gap) => gap.code === 'adapter_outcome_invalid')).toBe(true);
    expect(validateWithSchema('input-bundle', result.bundle).valid).toBe(true);
  });

  it('login_path / success_url_contains / reset.ref 的凭据在请求与环境说明路径均被拒绝', async () => {
    const cases: IntakeEnvironmentInput[] = [
      {
        id: 'local',
        base_url: 'http://127.0.0.1:4173',
        allowed_hosts: ['127.0.0.1'],
        auth: { enabled: true, login_path: '/login?token=secret123' },
      },
      {
        id: 'local',
        base_url: 'http://127.0.0.1:4173',
        allowed_hosts: ['127.0.0.1'],
        auth: { enabled: true, success_url_contains: '/app?token=secret456' },
      },
      {
        id: 'local',
        base_url: 'http://127.0.0.1:4173',
        allowed_hosts: ['127.0.0.1'],
        reset: { mode: 'script', ref: 'scripts/reset.sh?token=secret789' },
      },
      {
        id: 'local',
        base_url: 'http://127.0.0.1:4173',
        allowed_hosts: ['127.0.0.1'],
        auth: { enabled: true, login_path: 'http://user:passtoken@127.0.0.1:4173/login' },
      },
    ];
    for (const env of cases) {
      let caught: V1Error | undefined;
      try {
        await normalizeIntake(
          baseRequest({ target: { environments: [env] } }),
          { now: new Date('2026-12-25T05:00:00.000Z'), baseDir: workDir() },
        );
      } catch (error) {
        caught = error as V1Error;
      }
      expect(caught).toBeInstanceOf(V1Error);
      expect(caught?.code).toBe('INPUT_INVALID');
      expect(caught?.reasonCode).toBe('validation_failed');
      expect(JSON.stringify({ message: caught?.message, details: caught?.details })).not.toMatch(
        /secret123|secret456|secret789|passtoken|secret999/,
      );
    }

    const noteCases = [
      'base_url: http://127.0.0.1:4173\nlogin_path: /login?token=secret123\n',
      'base_url: http://127.0.0.1:4173\nsuccess_url_contains: /app?token=secret456\n',
      'base_url: http://127.0.0.1:4173\nreset:\n  mode: script\n  ref: reset.sh?token=secret789\n',
      'base_url: http://127.0.0.1:4173\nlogin_path: http://user:passtoken@127.0.0.1:4173/login\n',
      'base_url: http://127.0.0.1:4173\nsuccess_url_contains: token=secret999\n',
    ];
    for (const content of noteCases) {
      let caught: V1Error | undefined;
      try {
        await normalizeIntake(
          baseRequest({
            target: undefined,
            materials: [{ kind: 'env_note', source: { kind: 'text', locator: 'env.yaml' }, content }],
          }),
          { now: new Date('2026-12-25T05:00:00.000Z'), baseDir: workDir() },
        );
      } catch (error) {
        caught = error as V1Error;
      }
      expect(caught).toBeInstanceOf(V1Error);
      expect(caught?.code).toBe('INPUT_INVALID');
      expect(caught?.reasonCode).toBe('validation_failed');
      expect(JSON.stringify({ message: caught?.message, details: caught?.details })).not.toMatch(
        /secret123|secret456|secret789|passtoken|secret999/,
      );
    }
    const safe = await normalizeIntake(
      baseRequest({
        target: {
          environments: [
            {
              id: 'local',
              base_url: 'http://127.0.0.1:4173',
              allowed_hosts: ['127.0.0.1'],
              auth: { enabled: true, login_path: '/login', success_url_contains: '/app' },
              reset: { mode: 'script', ref: 'scripts/reset.sh' },
            },
          ],
        },
      }),
      { now: new Date('2026-12-25T05:00:00.000Z'), baseDir: workDir() },
    );
    expect(safe.bundle.target.environments).toHaveLength(1);
  });
});
