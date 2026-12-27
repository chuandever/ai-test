import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { parseCaseDefinition } from '../../../src/core/caseRunner.js';
import { caseDefinitionHash } from '../../../src/core/caseWorkflow.js';
import { sha256File } from '../../../src/core/fsx.js';
import {
  compileFailureToOutcome,
  compileWriteCase,
  type WriteCaseDefinitionInput,
} from '../../../src/execute/writeCaseCompiler.js';
import { createTestProject } from '../../helpers.js';
import type { LoadedProject } from '../../../src/types.js';

const CAPABILITIES: Record<string, string> = {
  'items.create.yaml': `id: items.create
title: 创建记录
effect: write
operation: data.seed
scope: data
inputs:
  name:
    type: string
    required: true
  tags:
    type: array
request:
  method: POST
  path: /api/items
  body:
    name: "\${input.name}"
readback:
  path: /api/items/\${result.id}
  json_path: name
  equals: "\${input.name}"
reversible: cleanup
cleanup:
  method: DELETE
  path: /api/items/\${result.id}
  readback:
    path: /api/items/\${result.id}
    exists: false
`,
  'items.get.yaml': `id: items.get
title: 读取记录
effect: read
operation: data.query
scope: data
inputs:
  id:
    type: string
    required: true
request:
  method: GET
  path: /api/items/\${input.id}
readback:
  json_path: name
  exists: true
`,
  'items.list.yaml': `id: items.list
title: 列表查询
effect: read
operation: data.query
scope: data
inputs:
  tag:
    type: string
request:
  method: GET
  path: /api/items
  query:
    tag: "\${input.tag}"
readback:
  json_path: count
  exists: true
`,
  'items.update.yaml': `id: items.update
title: 更新记录
effect: write
operation: data.update
scope: data
inputs:
  id:
    type: string
    required: true
  name:
    type: string
    required: true
before:
  path: /api/items/\${input.id}
  json_path: name
request:
  method: PUT
  path: /api/items/\${input.id}
  body:
    name: "\${input.name}"
readback:
  path: /api/items/\${input.id}
  json_path: name
  equals: "\${input.name}"
reversible: restore
restore:
  method: PUT
  path: /api/items/\${input.id}
  body:
    name: "\${before.value}"
  readback:
    path: /api/items/\${input.id}
    json_path: name
    equals: "\${before.value}"
`,
  'items.delete.yaml': `id: items.delete
title: 删除记录
effect: destructive
operation: data.delete
scope: config
irreversible: true
inputs: {}
request:
  method: DELETE
  path: /api/items/1
readback:
  path: /api/items/1
  exists: false
reversible: none
`,
  'items.secret.yaml': `id: items.secret
title: 带凭据请求
effect: write
operation: data.seed
scope: data
inputs: {}
request:
  method: POST
  path: /api/items
  headers:
    Authorization: "Bearer \${secret:env:ITEMS_TOKEN}"
readback:
  path: /api/items/1
  exists: true
reversible: cleanup
cleanup:
  method: DELETE
  path: /api/items/1
  headers:
    Authorization: "Bearer \${secret:env:ITEMS_TOKEN}"
`,
  'items.badwrite.yaml': `id: items.badwrite
title: 缺少清理
effect: write
operation: data.seed
scope: data
inputs: {}
request:
  method: POST
  path: /api/items
readback:
  path: /api/items/1
  exists: true
reversible: none
`,
  'items.noreadback.yaml': `id: items.noreadback
title: 无回读查询
effect: read
operation: data.query
scope: data
inputs: {}
request:
  method: GET
  path: /api/items
`,
};

function makeProject(overrides: Partial<{ approval_ref: string }> = {}): LoadedProject {
  const project = createTestProject({
    mutate: (data) => {
      data.write_policy = {
        status: 'approved',
        allowed_ops: ['data.seed', 'data.update', 'data.query', 'data.delete'],
        allowed_environments: ['demo-test'],
        allowed_scopes: ['data', 'config'],
        approval_ref: overrides.approval_ref ?? 'ref-write',
        rollback: 'auto',
        forbidden_ops: [],
        max_writes_per_run: 10,
        allow_irreversible: true,
      };
    },
  });
  const dir = path.join(project.dir, 'capabilities');
  fs.mkdirSync(dir, { recursive: true });
  for (const [file, content] of Object.entries(CAPABILITIES)) {
    fs.writeFileSync(path.join(dir, file), content, 'utf8');
  }
  return project;
}

function baseDefinition(): WriteCaseDefinitionInput {
  return {
    id: 'tc-write-1',
    title: '写闭环用例',
    description: '创建、回读与清理',
    read_only: false,
    write: true,
    phase: 2,
    steps: [
      {
        id: 's1',
        action: 'seed_data',
        capability: 'items.create',
        handle: 'item',
        input: { name: 'e2e-${run.short}' },
        idempotency_key: '${run.id}:create',
      },
      {
        id: 's2',
        action: 'seed_data',
        capability: 'items.get',
        input: { id: '${item.result.id}' },
        expect: { json_path: 'name', equals: 'e2e-${run.short}' },
      },
      {
        id: 's3',
        action: 'seed_data',
        capability: 'items.create',
        handle: 'rejected',
        input: { name: 'bad' },
        expect_rejection: { status: [400, 422], body_contains: 'title' },
      },
    ],
    cleanup: {
      always_run: true,
      steps: [
        { id: 'c1', action: 'cleanup_data', handle: 'item' },
        { id: 'c2', action: 'cleanup_data', handle: 'rejected', capability: 'items.create' },
        {
          id: 'qc1',
          action: 'seed_data',
          capability: 'items.list',
          input: { tag: '${run.short}' },
          expect: { json_path: 'count', equals: 0 },
        },
      ],
    },
  };
}

function compile(definition: WriteCaseDefinitionInput, project = makeProject()) {
  return compileWriteCase({
    definition,
    project,
    environment: project.data.environments[0]!,
  });
}

function errorText(result: ReturnType<typeof compile>): string {
  return result.ok ? '' : result.errors.map((item) => `${item.path}:${item.code}:${item.message}`).join('\n');
}

describe('写用例编译器', () => {
  it('按 steps[] 与 cleanup.steps[] 分离映射 WritePlan 并生成能力哈希', () => {
    const project = makeProject();
    const result = compile(baseDefinition(), project);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    const plan = result.plan;
    expect(plan.id).toBe('write-plan-tc-write-1');
    expect(plan.title).toBe('写闭环用例');
    expect(plan.description).toBe('创建、回读与清理');
    expect(plan.read_only).toBe(false);
    expect(plan.environment).toBe(project.data.environments[0]!.id);
    expect(plan.scope).toBe('data');
    expect(plan.approval_ref).toBe('ref-write');
    expect(plan.steps.map((step) => `${step.id}:${step.action}`)).toEqual([
      's1:seed',
      's2:query',
      's3:seed',
    ]);
    expect(plan.steps[0]).toMatchObject({
      capability: 'items.create',
      handle: 'item',
      input: { name: 'e2e-${run.short}' },
      idempotency_key: '${run.id}:create',
    });
    expect(plan.steps[1]).toMatchObject({
      capability: 'items.get',
      input: { id: '${item.result.id}' },
      expect: { json_path: 'name', equals: 'e2e-${run.short}' },
    });
    expect(plan.steps[1]?.handle).toBeUndefined();
    expect(plan.steps[2]?.expect_rejection).toEqual({ status: [400, 422], body_contains: 'title' });
    expect(plan.cleanup_steps?.map((step) => `${step.id}:${step.action}`)).toEqual([
      'c1:cleanup',
      'c2:cleanup',
      'qc1:query',
    ]);
    expect(plan.cleanup_steps?.[0]).toMatchObject({ handle: 'item' });
    expect(plan.cleanup_steps?.[1]).toMatchObject({ handle: 'rejected', capability: 'items.create' });
    expect(plan.cleanup_steps?.[2]).toMatchObject({
      capability: 'items.list',
      input: { tag: '${run.short}' },
      expect: { json_path: 'count', equals: 0 },
    });
    expect(result.capabilityIds).toEqual(['items.create', 'items.get', 'items.list']);
    expect(result.capabilityHashes).toEqual(
      ['items.create', 'items.get', 'items.list'].map((id) => ({
        capability_id: id,
        sha256: sha256File(path.join(project.dir, 'capabilities', `${id}.yaml`)),
      })),
    );
  });

  it('编译结果可复现：同一输入产出同一计划', () => {
    const project = makeProject();
    const first = compile(baseDefinition(), project);
    const second = compile(baseDefinition(), project);
    expect(first).toEqual(second);
  });

  it('写能力 scope 不唯一时省略 scope，无 approval_ref 时省略该字段', () => {
    const project = makeProject({ approval_ref: '' });
    const definition = baseDefinition();
    definition.steps[1] = {
      id: 's2',
      action: 'seed_data',
      capability: 'items.delete',
      handle: 'gone',
    };
    (definition.cleanup as { steps: unknown[] }).steps = [
      { id: 'c1', action: 'cleanup_data', handle: 'item' },
      { id: 'c2', action: 'cleanup_data', handle: 'gone' },
      {
        id: 'qc1',
        action: 'seed_data',
        capability: 'items.list',
        input: { tag: '${run.short}' },
        expect: { json_path: 'count', equals: 0 },
      },
    ];
    const result = compile(definition, project);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.plan.scope).toBeUndefined();
      expect(result.plan.approval_ref).toBeUndefined();
      expect(result.plan.steps[1]).toMatchObject({ handle: 'gone' });
      expect(result.plan.steps[1]?.handle).toBe('gone');
    }
  });

  it('能力模板中的凭据引用不进入编译校验，步骤字段中的 secret 引用被拒绝', () => {
    const project = makeProject();
    const withTemplate = baseDefinition();
    withTemplate.steps.push({
      id: 's4',
      action: 'seed_data',
      capability: 'items.secret',
      handle: 'secret',
    });
    (withTemplate.cleanup as { steps: unknown[] }).steps.push({
      id: 'c3',
      action: 'cleanup_data',
      handle: 'secret',
    });
    const ok = compile(withTemplate, project);
    expect(ok.ok).toBe(true);

    const secretInput = baseDefinition();
    secretInput.steps[0] = {
      ...secretInput.steps[0]!,
      input: { name: '${secret:env:ITEMS_TOKEN}' },
    };
    expect(errorText(compile(secretInput, project))).toContain('不得包含 ${secret:...}');

    const secretExpect = baseDefinition();
    secretExpect.steps[1] = {
      ...secretExpect.steps[1]!,
      expect: { json_path: 'name', equals: '${secret:env:ITEMS_TOKEN}' },
    };
    expect(errorText(compile(secretExpect, project))).toContain('不得包含 ${secret:...}');

    const secretKey = baseDefinition();
    secretKey.steps[0] = {
      ...secretKey.steps[0]!,
      idempotency_key: '${secret:env:ITEMS_TOKEN}',
    };
    expect(errorText(compile(secretKey, project))).toContain('不得包含 ${secret:...}');

    const arrayTemplate = baseDefinition();
    arrayTemplate.steps[0] = {
      ...arrayTemplate.steps[0]!,
      input: { name: 'x', tags: ['${run.short}', '${input.name}'] },
    };
    expect(compile(arrayTemplate, project).ok).toBe(false);
    const arrayTemplateOk = baseDefinition();
    arrayTemplateOk.steps[0] = {
      ...arrayTemplateOk.steps[0]!,
      input: { name: 'x', tags: ['${run.short}'] },
    };
    expect(compile(arrayTemplateOk, project).ok).toBe(true);
  });

  it('非法模板引用或非写用例被拒绝', () => {
    const project = makeProject();
    const unknownRoot = baseDefinition();
    unknownRoot.steps[1] = {
      ...unknownRoot.steps[1]!,
      input: { id: '${missing.id}' },
    };
    expect(errorText(compile(unknownRoot, project))).toContain('未声明句柄或未知作用域');

    const invalidScopeField = baseDefinition();
    invalidScopeField.steps[1] = {
      ...invalidScopeField.steps[1]!,
      input: { id: '${env.unknown}' },
    };
    expect(errorText(compile(invalidScopeField, project))).toContain('模板变量不在允许字段内');

    const validScopeFields = baseDefinition();
    validScopeFields.steps[1] = {
      ...validScopeFields.steps[1]!,
      input: { id: '${env.base_url}/${project.id}/${project.name}/${run.id}/${item.result.id}' },
    };
    expect(compile(validScopeFields, project).ok).toBe(true);

    const bareHandle = baseDefinition();
    bareHandle.steps[1] = {
      ...bareHandle.steps[1]!,
      input: { id: '${item}' },
    };
    expect(errorText(compile(bareHandle, project))).toContain('句柄模板必须包含字段路径');

    const forwardRef = baseDefinition();
    forwardRef.steps[1] = {
      id: 's2',
      action: 'seed_data',
      capability: 'items.get',
      input: { id: '${later.id}' },
    };
    forwardRef.steps[2] = {
      ...forwardRef.steps[2]!,
      handle: 'later',
    };
    expect(errorText(compile(forwardRef, project))).toContain('未声明句柄或未知作用域');

    const notWrite = compile(
      { id: 'tc-read', title: '只读', read_only: true, steps: [{ id: 's1', action: 'goto', path: '/app' }] },
      project,
    );
    expect(notWrite.ok).toBe(false);
    expect(errorText(notWrite)).toContain('不是写用例');

    expect(errorText(compile({ ...baseDefinition(), steps: [] }, project))).toContain('steps 必须是非空数组');
    expect(errorText(compile({ ...baseDefinition(), cleanup: undefined }, project))).toContain('缺少 cleanup');
    expect(
      errorText(compile({ ...baseDefinition(), cleanup: { always_run: false, steps: [] } }, project)),
    ).toContain('always_run 必须为 true');
    expect(
      errorText(compile({ ...baseDefinition(), cleanup: { always_run: true, steps: [] } }, project)),
    ).toContain('cleanup.steps 必须是非空数组');
  });

  it('步骤 ID、动作、能力与输入校验形成错误清单', () => {
    const project = makeProject();
    const dupId = baseDefinition();
    dupId.steps[1] = { ...dupId.steps[1]!, id: 's1' };
    expect(errorText(compile(dupId, project))).toContain('步骤 id 重复：s1');

    const missingId = baseDefinition();
    missingId.steps[0] = { ...missingId.steps[0]!, id: '' };
    expect(errorText(compile(missingId, project))).toContain('能力步骤缺少 id');

    const badAction = baseDefinition();
    badAction.steps[0] = { ...badAction.steps[0]!, action: 'cleanup_data' };
    expect(errorText(compile(badAction, project))).toContain('只允许 seed_data');

    const nonObjectStep = baseDefinition();
    (nonObjectStep.steps as unknown[])[0] = 'not-an-object';
    expect(errorText(compile(nonObjectStep, project))).toContain('步骤必须是对象');

    const missingCapability = baseDefinition();
    missingCapability.steps[0] = { ...missingCapability.steps[0]!, capability: '' };
    expect(errorText(compile(missingCapability, project))).toContain('缺少 capability');

    const unknownCapability = baseDefinition();
    unknownCapability.steps[0] = { ...unknownCapability.steps[0]!, capability: 'items.nope' };
    expect(errorText(compile(unknownCapability, project))).toContain('case_capability_unknown');
    const unknownOutcome = compile(unknownCapability, project);
    expect(unknownOutcome.ok).toBe(false);
    if (!unknownOutcome.ok) {
      expect(compileFailureToOutcome(unknownOutcome.errors)).toMatchObject({
        ok: false,
        reasonCode: 'capability_missing',
        details: { capability: 'items.nope' },
      });
    }

    const brokenCapability = baseDefinition();
    brokenCapability.steps[0] = { ...brokenCapability.steps[0]!, capability: 'items.badwrite' };
    expect(errorText(compile(brokenCapability, project))).toContain('capability_missing:items.badwrite');
    const brokenOutcome = compile(brokenCapability, project);
    if (!brokenOutcome.ok) {
      expect(compileFailureToOutcome(brokenOutcome.errors)).toMatchObject({
        reasonCode: 'capability_missing',
        details: { capability: 'items.badwrite' },
      });
    }

    const missingHandle = baseDefinition();
    delete (missingHandle.steps[0] as Record<string, unknown>).handle;
    const staticOutcome = compile(missingHandle, project);
    if (!staticOutcome.ok) {
      expect(compileFailureToOutcome(staticOutcome.errors)).toMatchObject({
        reasonCode: 'case_static_invalid',
      });
      expect(compileFailureToOutcome([]).message).toBe('写用例编译失败');
    }

    const unknownInput = baseDefinition();
    unknownInput.steps[0] = { ...unknownInput.steps[0]!, input: { name: 'x', extra: 1 } };
    expect(errorText(compile(unknownInput, project))).toContain('未声明输入：extra');

    const prototypeKey = baseDefinition();
    prototypeKey.steps[0] = {
      ...prototypeKey.steps[0]!,
      input: { name: 'x', constructor: 'y', toString: 'z' },
    };
    const prototypeErrors = errorText(compile(prototypeKey, project));
    expect(prototypeErrors).toContain('未声明输入：constructor');
    expect(prototypeErrors).toContain('未声明输入：toString');

    const missingInput = baseDefinition();
    missingInput.steps[0] = { ...missingInput.steps[0]!, input: {} };
    expect(errorText(compile(missingInput, project))).toContain('缺少必填输入：name');

    const badInput = baseDefinition();
    badInput.steps[0] = { ...badInput.steps[0]!, input: 'bad' };
    expect(errorText(compile(badInput, project))).toContain('input 必须是对象');

    const badKey = baseDefinition();
    badKey.steps[0] = { ...badKey.steps[0]!, idempotency_key: '' };
    expect(errorText(compile(badKey, project))).toContain('idempotency_key 必须是非空字符串');

    const badExpect = baseDefinition();
    badExpect.steps[1] = { ...badExpect.steps[1]!, expect: 'bad' };
    expect(errorText(compile(badExpect, project))).toContain('expect 必须是对象');

    const emptyExpect = baseDefinition();
    emptyExpect.steps[1] = { ...emptyExpect.steps[1]!, expect: {} };
    expect(errorText(compile(emptyExpect, project))).toContain('expect 需要');

    const noAssertion = baseDefinition();
    noAssertion.steps[1] = {
      id: 's2',
      action: 'seed_data',
      capability: 'items.noreadback',
      input: {},
    };
    expect(errorText(compile(noAssertion, project))).toContain('既无 expect 且能力未声明 readback');
  });

  it('句柄与 expect_rejection 规则校验', () => {
    const project = makeProject();
    const reserved = baseDefinition();
    reserved.steps[0] = { ...reserved.steps[0]!, handle: 'input' };
    expect(errorText(compile(reserved, project))).toContain('handle 不合法或为保留字');

    const badHandle = baseDefinition();
    badHandle.steps[0] = { ...badHandle.steps[0]!, handle: '1bad' };
    expect(errorText(compile(badHandle, project))).toContain('handle 不合法或为保留字');

    const dupHandle = baseDefinition();
    dupHandle.steps[2] = { ...dupHandle.steps[2]!, handle: 'item' };
    expect(errorText(compile(dupHandle, project))).toContain('句柄重复声明：item');

    const missingHandle = baseDefinition();
    delete (missingHandle.steps[0] as Record<string, unknown>).handle;
    expect(errorText(compile(missingHandle, project))).toContain('必须声明 handle');

    const readWithHandle = baseDefinition();
    readWithHandle.steps[1] = { ...readWithHandle.steps[1]!, handle: 'h' };
    expect(errorText(compile(readWithHandle, project))).toContain('只读能力步骤禁止声明 handle');

    const readWithRejection = baseDefinition();
    readWithRejection.steps[1] = {
      ...readWithRejection.steps[1]!,
      expect_rejection: { status: [400] },
    };
    expect(errorText(compile(readWithRejection, project))).toContain('expect_rejection 仅写能力步骤可用');

    const writeWithExpect = baseDefinition();
    writeWithExpect.steps[0] = {
      ...writeWithExpect.steps[0]!,
      expect: { json_path: 'name', exists: true },
    };
    expect(errorText(compile(writeWithExpect, project))).toContain('写能力步骤不得声明 expect');

    const badRejection = baseDefinition();
    badRejection.steps[2] = {
      ...badRejection.steps[2]!,
      expect_rejection: 'bad' as unknown as { status: number[] },
    };
    expect(errorText(compile(badRejection, project))).toContain('expect_rejection 必须是对象');

    const badStatus = baseDefinition();
    badStatus.steps[2] = {
      ...badStatus.steps[2]!,
      expect_rejection: { status: [200] },
    };
    expect(errorText(compile(badStatus, project))).toContain('expect_rejection.status 必须是非空数组');

    const badBody = baseDefinition();
    badBody.steps[2] = {
      ...badBody.steps[2]!,
      expect_rejection: { status: [400], body_contains: '' },
    };
    expect(errorText(compile(badBody, project))).toContain('expect_rejection.body_contains 必须是非空字符串');
  });

  it('清理阶段步骤校验：动作白名单、句柄、重复清理与只读回读约束', () => {
    const project = makeProject();
    const cleanupDef = (steps: unknown[]) => ({
      ...baseDefinition(),
      cleanup: { always_run: true, steps },
    });
    expect(errorText(compile(cleanupDef(['bad']), project))).toContain('清理步骤必须是对象');
    expect(errorText(compile(cleanupDef([{ id: 'c1', action: 'goto', path: '/app' }]), project))).toContain(
      '只允许 cleanup_data 或只读 seed_data 回读',
    );
    expect(
      errorText(
        compile(cleanupDef([{ id: 'c1', action: 'cleanup_data', handle: 'item', expect_rejection: { status: [400] } }]), project),
      ),
    ).toContain('清理阶段步骤不得声明 expect_rejection');

    expect(
      errorText(
        compile(
          cleanupDef([
            { id: 'c1', action: 'cleanup_data', handle: 'item' },
            { id: 'c2', action: 'cleanup_data', handle: 'item' },
          ]),
          project,
        ),
      ),
    ).toContain('同一句柄只允许声明一次 cleanup_data');

    expect(errorText(compile(cleanupDef([{ id: 'c1', action: 'cleanup_data' }]), project))).toContain(
      'cleanup_data 必须声明 handle',
    );
    expect(
      errorText(compile(cleanupDef([{ id: 'c1', action: 'cleanup_data', handle: 'ghost' }]), project)),
    ).toContain('cleanup_data 引用了未声明句柄：ghost');
    expect(
      errorText(
        compile(cleanupDef([{ id: 'c1', action: 'cleanup_data', handle: 'item', capability: 'items.get' }]), project),
      ),
    ).toContain('必须等于被清理句柄的能力');
    expect(
      errorText(
        compile(cleanupDef([{ id: 'c1', action: 'cleanup_data', handle: 'item', capability: '' }]), project),
      ),
    ).toContain('cleanup_data 的 capability 必须是非空字符串');
    expect(
      errorText(
        compile(cleanupDef([{ id: 'c1', action: 'cleanup_data', handle: 'item', expect: { exists: true } }]), project),
      ),
    ).toContain('清理能力步骤不得声明 expect');
    expect(
      errorText(
        compile(cleanupDef([{ id: 'c1', action: 'cleanup_data', handle: 'item', idempotency_key: '${run.id}' }]), project),
      ),
    ).toContain('cleanup_data 步骤不得声明 idempotency_key');
    expect(
      errorText(compile(cleanupDef([{ id: 'c1', action: 'cleanup_data', handle: 'item', input: 'x' }]), project)),
    ).toContain('input 必须是对象');
    expect(
      errorText(
        compile(
          cleanupDef([{ id: 'c1', action: 'cleanup_data', handle: 'item', input: { a: '${secret:env:X}' } }]),
          project,
        ),
      ),
    ).toContain('不得包含 ${secret:...}');

    expect(errorText(compile(cleanupDef([{ id: 'q1', action: 'seed_data', input: {} }]), project))).toContain(
      '缺少 capability',
    );
    expect(
      errorText(compile(cleanupDef([{ id: 'q1', action: 'seed_data', capability: 'items.nope' }]), project)),
    ).toContain('case_capability_unknown');
    expect(
      errorText(compile(cleanupDef([{ id: 'q1', action: 'seed_data', capability: 'items.create' }]), project)),
    ).toContain('cleanup 中不得发起写');
    expect(
      errorText(
        compile(
          cleanupDef([
            { id: 'q1', action: 'seed_data', capability: 'items.list', handle: 'h', expect: { exists: true } },
          ]),
          project,
        ),
      ),
    ).toContain('只读能力步骤禁止声明 handle');
    expect(
      errorText(compile(cleanupDef([{ id: 'q1', action: 'seed_data', capability: 'items.noreadback' }]), project)),
    ).toContain('既无 expect 且能力未声明 readback');
    expect(
      errorText(
        compile(
          cleanupDef([{ id: 'q1', action: 'seed_data', capability: 'items.list', expect: 'bad' }]),
          project,
        ),
      ),
    ).toContain('expect 必须是对象');
    expect(
      errorText(
        compile(
          cleanupDef([
            { id: 'q1', action: 'seed_data', capability: 'items.list', input: { tag: '${secret:env:X}' } },
          ]),
          project,
        ),
      ),
    ).toContain('不得包含 ${secret:...}');
    expect(
      errorText(
        compile(
          cleanupDef([{ id: 'q1', action: 'seed_data', capability: 'items.list', idempotency_key: '' }]),
          project,
        ),
      ),
    ).toContain('idempotency_key 必须是非空字符串');
  });

  it('旧用例解析与 case_hash 不受能力步骤解析影响，写步骤字段变化会改变哈希', () => {
    const legacyRaw = {
      id: 'golden-legacy',
      title: '旧用例',
      description: '旧格式',
      read_only: true,
      requirement_ids: ['R-1'],
      expected_items: [
        { id: 'ei-1', description: '可见', criterion: 'machine', step_ids: ['s1'] },
      ],
      steps: [
        { id: 's1', action: 'goto', path: '/login' },
        { id: 's2', action: 'expect_visible', selector: '#ok', covers: ['ei-1'] },
      ],
    };
    const legacy = parseCaseDefinition(legacyRaw);
    expect(legacy.errors).toEqual([]);
    expect(legacy.definition?.steps[0]).not.toHaveProperty('capability');
    expect(legacy.definition?.steps[0]).not.toHaveProperty('expect_rejection');
    expect(caseDefinitionHash(legacy.definition!)).toBe(
      '3c2adcbaf78b63585de2c884648a089eebaf857f6714a3ea8bff558a2a06d13a',
    );

    const writeRaw = {
      schema: 'aitest/case@1',
      id: 'tc-write',
      title: '写用例',
      read_only: false,
      write: true,
      steps: [
        {
          id: 's1',
          action: 'seed_data',
          capability: 'items.create',
          handle: 'item',
          input: { name: 'x' },
          expect_rejection: { status: [400, 422], body_contains: 'title' },
          idempotency_key: '${run.id}',
        },
      ],
      cleanup: {
        always_run: true,
        steps: [{ id: 'c1', action: 'cleanup_data', handle: 'item' }],
      },
    };
    const parsedWrite = parseCaseDefinition(writeRaw);
    expect(parsedWrite.errors).toEqual([]);
    const writeHash = caseDefinitionHash(parsedWrite.definition!);
    const changed = parseCaseDefinition({
      ...writeRaw,
      steps: [{ ...writeRaw.steps[0], expect_rejection: { status: [400, 422], body_contains: 'name' } }],
    });
    expect(caseDefinitionHash(changed.definition!)).not.toBe(writeHash);

    expect(
      parseCaseDefinition({
        ...writeRaw,
        steps: [{ ...writeRaw.steps[0], capability: '  ' }],
      }).errors,
    ).toContain('步骤 s1 的 capability 必须是非空字符串');
    expect(
      parseCaseDefinition({
        ...writeRaw,
        steps: [{ ...writeRaw.steps[0], handle: 1 }],
      }).errors,
    ).toContain('步骤 s1 的 handle 必须是非空字符串');
    expect(
      parseCaseDefinition({
        ...writeRaw,
        steps: [{ ...writeRaw.steps[0], input: [] }],
      }).errors,
    ).toContain('步骤 s1 的 input 必须是对象');
    expect(
      parseCaseDefinition({
        ...writeRaw,
        steps: [{ ...writeRaw.steps[0], expect: 'x' }],
      }).errors,
    ).toContain('步骤 s1 的 expect 必须是对象');
    expect(
      parseCaseDefinition({
        ...writeRaw,
        steps: [{ ...writeRaw.steps[0], expect_rejection: 'x' }],
      }).errors,
    ).toContain('步骤 s1 的 expect_rejection 必须是对象');
    expect(
      parseCaseDefinition({
        ...writeRaw,
        steps: [{ ...writeRaw.steps[0], expect_rejection: { status: [] } }],
      }).errors.join('\n'),
    ).toContain('expect_rejection.status 必须是非空数组');
    expect(
      parseCaseDefinition({
        ...writeRaw,
        steps: [{ ...writeRaw.steps[0], expect_rejection: { status: [400], body_contains: '' } }],
      }).errors.join('\n'),
    ).toContain('expect_rejection.body_contains 必须是非空字符串');
    expect(
      parseCaseDefinition({
        ...writeRaw,
        steps: [{ ...writeRaw.steps[0], idempotency_key: '' }],
      }).errors.join('\n'),
    ).toContain('idempotency_key 必须是非空字符串');
  });
});


describe('写用例编译器能力步骤校验边界', () => {
  it('只读 expect 拒绝 json 数组、assertions 数组与未知键，不再静默忽略', () => {
    const project = makeProject();
    for (const [expectValue, fragment] of [
      [{ json: [{ json_path: 'title', equals: 'x' }] }, 'json 数组'],
      [{ assertions: [{ status: 200 }] }, 'assertions 数组'],
      [{ status: 200, articlesCount: 1 }, 'articlesCount'],
    ] as const) {
      const definition = baseDefinition();
      definition.steps[1] = { ...definition.steps[1]!, expect: expectValue };
      const result = compile(definition, project);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(
          result.errors.some(
            (error) => error.code === 'case_static_invalid' && error.message.includes(fragment),
          ),
        ).toBe(true);
      }
    }
    const allowed = baseDefinition();
    allowed.steps[1] = {
      ...allowed.steps[1]!,
      expect: { status: 200, json_path: 'name', equals: 'e2e-${run.short}' },
    };
    expect(compile(allowed, project).ok).toBe(true);
  });

  it('句柄模板拒绝 ${<handle>.<字段>} 简写与无字段路径写法', () => {
    const project = makeProject();
    const shorthand = baseDefinition();
    shorthand.steps[1] = { ...shorthand.steps[1]!, input: { id: '${item.id}' } };
    expect(errorText(compile(shorthand, project))).toContain('句柄模板唯一写法为');

    const resultOnly = baseDefinition();
    resultOnly.steps[1] = { ...resultOnly.steps[1]!, input: { id: '${item.result}' } };
    expect(errorText(compile(resultOnly, project))).toContain('句柄模板唯一写法为');

    const shorthandInExpect = baseDefinition();
    shorthandInExpect.steps[1] = {
      ...shorthandInExpect.steps[1]!,
      expect: { json_path: 'name', equals: '${item.id}' },
    };
    expect(errorText(compile(shorthandInExpect, project))).toContain('句柄模板唯一写法为');

    const shorthandInCleanup = baseDefinition();
    (shorthandInCleanup.cleanup as { steps: unknown[] }).steps.push({
      id: 'qc2',
      action: 'seed_data',
      capability: 'items.get',
      input: { id: '${item.id}' },
      expect: { status: 404 },
    });
    expect(errorText(compile(shorthandInCleanup, project))).toContain('句柄模板唯一写法为');
  });

  it('能力输入键与必填校验覆盖未声明输入与空值', () => {
    const project = makeProject();
    const extraRead = baseDefinition();
    extraRead.steps[1] = {
      ...extraRead.steps[1]!,
      input: { id: '${item.result.id}', limit: 100 },
    };
    expect(errorText(compile(extraRead, project))).toContain('未声明输入：limit');

    const extraWrite = baseDefinition();
    extraWrite.steps[0] = {
      ...extraWrite.steps[0]!,
      input: { name: 'x', tagList: ['e2e'] },
    };
    expect(errorText(compile(extraWrite, project))).toContain('未声明输入：tagList');

    const emptyRequired = baseDefinition();
    emptyRequired.steps[0] = { ...emptyRequired.steps[0]!, input: { name: null } };
    expect(errorText(compile(emptyRequired, project))).toContain('缺少必填输入：name');
  });

  it('编译错误条目包含 path/code/message', () => {
    const project = makeProject();
    const result = compile(
      {
        ...baseDefinition(),
        steps: [
          {
            id: 's1',
            action: 'seed_data',
            capability: 'items.get',
            input: { id: '${missing.result.id}' },
            expect: { json: [] },
          },
        ],
      },
      project,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.length).toBeGreaterThan(0);
      for (const error of result.errors) {
        expect(typeof error.path).toBe('string');
        expect(error.path.length).toBeGreaterThan(0);
        expect(typeof error.code).toBe('string');
        expect(error.code.length).toBeGreaterThan(0);
        expect(typeof error.message).toBe('string');
        expect(error.message.length).toBeGreaterThan(0);
      }
    }
  });
});

describe('writeCaseCompiler 写用例证据类型预检', () => {
  it('禁止 dom/file 绑定写能力步骤，允许 data/api/screenshot/manual', () => {
    for (const type of ['dom', 'file'] as const) {
      const definition = baseDefinition();
      definition.evidence_plan = {
        items: [
          {
            evidence_id: 'ev-bad',
            type,
            step_id: 's1',
            expected_item_ids: ['ei-1'],
            purpose: '非法类型',
            required: true,
          },
        ],
      };
      const result = compile(definition);
      expect(result.ok).toBe(false);
      expect(errorText(result)).toContain(`不允许 ${type}`);
    }
    const badItem = baseDefinition();
    badItem.evidence_plan = { items: ['not-an-object'] };
    expect(errorText(compile(badItem))).toContain('证据项必须是对象');

    const badType = baseDefinition();
    badType.evidence_plan = {
      items: [
        {
          evidence_id: 'ev-bad-type',
          type: 'unknown',
          step_id: 's1',
          expected_item_ids: ['ei-1'],
          purpose: '非法类型',
          required: true,
        },
      ],
    };
    expect(errorText(compile(badType))).toContain('证据类型不合法');

    for (const type of ['data', 'api', 'screenshot', 'manual'] as const) {
      const definition = baseDefinition();
      definition.evidence_plan = {
        items: [
          {
            evidence_id: 'ev-ok',
            type,
            step_id: 's1',
            expected_item_ids: ['ei-1'],
            purpose: '合法类型',
            required: false,
          },
        ],
      };
      expect(compile(definition).ok).toBe(true);
    }
  });
});

describe('写用例编译器 rev 8 写用例证据放置与清理回读校验', () => {
  function definitionWithEvidence(
    items: Array<Record<string, unknown>>,
    mutate?: (definition: WriteCaseDefinitionInput) => void,
  ): WriteCaseDefinitionInput {
    const definition = baseDefinition();
    definition.evidence_plan = { items };
    mutate?.(definition);
    return definition;
  }

  it('证据项绑定 expect_rejection 之后的主步骤时报 case_static_invalid（required=true/false）', () => {
    for (const required of [true, false]) {
      const definition = definitionWithEvidence(
        [
          {
            evidence_id: 'ev-after',
            type: 'data',
            step_id: 's4',
            expected_item_ids: ['ei-1'],
            purpose: '绑定 expect_rejection 之后主步骤',
            required,
          },
        ],
        (item) => {
          item.steps.push({
            id: 's4',
            action: 'seed_data',
            capability: 'items.get',
            input: { id: '${item.result.id}' },
            expect: { json_path: 'name', exists: true },
          });
        },
      );
      const result = compile(definition);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(
          result.errors.some(
            (error) =>
              error.path === 'evidence_plan.items[0].step_id' &&
              error.code === 'case_static_invalid' &&
              error.message.includes('expect_rejection 步骤之后'),
          ),
        ).toBe(true);
      }
    }
  });

  it('允许绑定 expect_rejection 步骤自身、之前主步骤与 cleanup.steps 步骤；无 expect_rejection 不受影响', () => {
    const boundToRejection = definitionWithEvidence([
      {
        evidence_id: 'ev-reject',
        type: 'api',
        step_id: 's3',
        expected_item_ids: ['ei-1'],
        purpose: '预期拒绝响应',
        required: true,
      },
    ]);
    expect(compile(boundToRejection).ok).toBe(true);

    const boundToCleanup = definitionWithEvidence([
      {
        evidence_id: 'ev-cleanup',
        type: 'data',
        step_id: 'qc1',
        expected_item_ids: ['ei-1'],
        purpose: '清理回读',
        required: true,
      },
    ]);
    expect(compile(boundToCleanup).ok).toBe(true);

    const noRejection = definitionWithEvidence(
      [
        {
          evidence_id: 'ev-read',
          type: 'data',
          step_id: 's2',
          expected_item_ids: ['ei-1'],
          purpose: '只读回读',
          required: true,
        },
      ],
      (item) => {
        item.steps = item.steps.filter((step) => step.id !== 's3');
        (item.cleanup as { steps: unknown[] }).steps = (item.cleanup as { steps: unknown[] }).steps.filter(
          (step) => (step as Record<string, unknown>).id !== 'c2',
        );
      },
    );
    expect(compile(noRejection).ok).toBe(true);
  });

  it('多个 expect_rejection：绑定后续 expect_rejection 步骤被拒绝，绑定首个 expect_rejection 步骤允许', () => {
    const definition = definitionWithEvidence(
      [
        {
          evidence_id: 'ev-first',
          type: 'api',
          step_id: 's3',
          expected_item_ids: ['ei-1'],
          purpose: '首个预期拒绝',
          required: true,
        },
        {
          evidence_id: 'ev-second',
          type: 'api',
          step_id: 's4',
          expected_item_ids: ['ei-1'],
          purpose: '第二个预期拒绝',
          required: false,
        },
      ],
      (item) => {
        item.steps.push({
          id: 's4',
          action: 'seed_data',
          capability: 'items.create',
          handle: 'rejected2',
          input: { name: 'bad-2' },
          expect_rejection: { status: [400] },
        });
        (item.cleanup as { steps: unknown[] }).steps.push({
          id: 'c3',
          action: 'cleanup_data',
          handle: 'rejected2',
          capability: 'items.create',
        });
      },
    );
    const result = compile(definition);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.some((error) => error.path === 'evidence_plan.items[0].step_id')).toBe(false);
      expect(
        result.errors.some(
          (error) =>
            error.path === 'evidence_plan.items[1].step_id' &&
            error.code === 'case_static_invalid' &&
            error.message.includes('expect_rejection 步骤之后'),
        ),
      ).toBe(true);
    }
  });

  it('cleanup.steps 缺少只读能力回读、或仅依赖 expect_rejection 条件句柄时报 case_static_invalid', () => {
    const onlyCleanup = baseDefinition();
    (onlyCleanup.cleanup as { steps: unknown[] }).steps = [
      { id: 'c1', action: 'cleanup_data', handle: 'item' },
      { id: 'c2', action: 'cleanup_data', handle: 'rejected', capability: 'items.create' },
    ];
    const missing = compile(onlyCleanup);
    expect(missing.ok).toBe(false);
    if (!missing.ok) {
      expect(
        missing.errors.some(
          (error) =>
            error.path === 'cleanup.steps' &&
            error.code === 'case_static_invalid' &&
            error.message.includes('只读能力回读'),
        ),
      ).toBe(true);
    }

    const conditionalOnly = baseDefinition();
    (conditionalOnly.cleanup as { steps: unknown[] }).steps = [
      { id: 'c1', action: 'cleanup_data', handle: 'item' },
      { id: 'c2', action: 'cleanup_data', handle: 'rejected', capability: 'items.create' },
      {
        id: 'qc-cond',
        action: 'seed_data',
        capability: 'items.get',
        input: { id: '${rejected.result.id}' },
        expect: { status: 404 },
      },
    ];
    const conditional = compile(conditionalOnly);
    expect(conditional.ok).toBe(false);
    if (!conditional.ok) {
      expect(
        conditional.errors.some(
          (error) =>
            error.path === 'cleanup.steps' &&
            error.code === 'case_static_invalid' &&
            error.message.includes('只读能力回读'),
        ),
      ).toBe(true);
    }

    (conditionalOnly.cleanup as { steps: unknown[] }).steps.push({
      id: 'qc2',
      action: 'seed_data',
      capability: 'items.list',
      input: { tag: '${run.short}' },
      expect: { json_path: 'count', equals: 0 },
    });
    expect(compile(conditionalOnly).ok).toBe(true);
  });
});
