import fs from 'node:fs';
import path from 'node:path';

import YAML from 'yaml';
import { describe, expect, it } from 'vitest';

import type { InputBundle, SystemModel, TestPlan } from '../../../src/contracts/types.js';
import {
  compileCase,
  compileGeneratedCase,
  knownActionV1,
} from '../../../src/design/caseCompiler.js';
import {
  buildCaseStaticGateOptions,
  buildTraceabilityIndex,
} from '../../../src/design/traceability.js';
import { cleanup, tempDir } from '../../helpers.js';

const NOW = new Date('2026-12-25T05:00:00.000Z');

function generatedCase(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schema: 'aitest/case@1',
    id: 'tc-1',
    title: '用例',
    read_only: true,
    plan_id: 'plan-1',
    test_point_ids: ['tp-1'],
    source: { kind: 'generated' },
    expected_items: [
      {
        id: 'ei-1',
        description: '可见',
        criterion: 'machine',
        source: { kind: 'requirement', ref: 'AC-1' },
        evidence_type: ['dom'],
      },
    ],
    evidence_plan: { items: [] },
    steps: [{ id: 's1', action: 'expect_visible', selector: '#a', covers: ['ei-1'] }],
    ...overrides,
  };
}

describe('design/caseCompiler', () => {
  it('补齐 generated 用例的可选元数据、证据计划默认值与能力声明', () => {
    const compiled = compileGeneratedCase(
      generatedCase({
        requires: ['cell_series_read', 'api_data_assert', 'cell_series_read'],
        capability_claims: [
          { capability: 'api_data_assert', available_at_design_time: true, fallback: 'bad' },
          { capability: 'cell_series_read', available_at_design_time: false, fallback: 'skip' },
          { capability: 'cell_series_read', available_at_design_time: true, fallback: 'blocked' },
          { capability: '' },
        ],
      }),
      { now: NOW, promptVersion: 'brain.v2', model: 'mock-model', planId: 'plan-1' },
    );
    expect(compiled.schema).toBe('aitest/case@1');
    expect(compiled.source).toEqual({
      kind: 'generated',
      generator: 'aitest-brain',
      prompt_version: 'brain.v2',
      model: 'mock-model',
      generated_at: NOW.toISOString(),
    });
    expect(compiled.evidence_plan.min_completeness).toBe(0.95);
    expect(compiled.metadata).toEqual({
      created_at: NOW.toISOString(),
      tags: [],
      version: 1,
    });
    expect(compiled.capability_claims).toEqual([
      { capability: 'api_data_assert', available_at_design_time: false, fallback: 'blocked' },
      { capability: 'cell_series_read', available_at_design_time: true, fallback: 'skip' },
    ]);
  });

  it('保留已有 source/metadata/evidence_plan 值与未知能力声明', () => {
    const compiled = compileGeneratedCase(
      generatedCase({
        source: {
          kind: 'generated',
          generator: 'human',
          prompt_version: 'custom',
          model: 'm1',
          generated_at: '2026-01-01T00:00:00.000Z',
        },
        metadata: { created_at: '2026-01-01T00:00:00.000Z', tags: ['x'], version: 3 },
        evidence_plan: { items: [], min_completeness: 0.8 },
        capability_claims: [
          { capability: 'custom.cap', available_at_design_time: true, fallback: 'manual' },
        ],
      }),
      { now: NOW, model: 'ignored' },
    );
    expect(compiled.source).toEqual({
      kind: 'generated',
      generator: 'human',
      prompt_version: 'custom',
      model: 'm1',
      generated_at: '2026-01-01T00:00:00.000Z',
    });
    expect(compiled.metadata).toEqual({
      created_at: '2026-01-01T00:00:00.000Z',
      tags: ['x'],
      version: 3,
    });
    expect(compiled.evidence_plan.min_completeness).toBe(0.8);
    expect(compiled.capability_claims).toEqual([
      { capability: 'custom.cap', available_at_design_time: true, fallback: 'manual' },
    ]);
  });

  it('manual/legacy_import 原样透传不做补全，非法输入得到最小对象', () => {
    const manualRaw = generatedCase({
      source: { kind: 'manual', generator: 'human' },
    });
    delete manualRaw.evidence_plan;
    const manual = compileCase(manualRaw, { now: NOW });
    expect(manual).toEqual(manualRaw);
    expect(manual.evidence_plan).toBeUndefined();

    const legacyRaw = generatedCase({ source: { kind: 'legacy_import', source_file: 'x' } });
    expect(compileCase(legacyRaw, { now: NOW })).toEqual(legacyRaw);

    const unknownKind = compileCase(
      generatedCase({ source: { kind: 'generated' } }),
      { now: NOW },
    );
    expect(unknownKind.id).toBe('tc-1');

    const minimal = compileCase(undefined, { now: NOW });
    expect(minimal.schema).toBe('aitest/case@1');
    expect(minimal.metadata).toEqual({ created_at: NOW.toISOString(), tags: [], version: 1 });

    expect(knownActionV1('goto')).toBe(true);
    expect(knownActionV1('nope')).toBe(false);
  });
});

describe('design/traceability', () => {
  function loadBundle(): InputBundle {
    return YAML.parse(
      fs.readFileSync(path.join(process.cwd(), 'examples', 'input-bundle.example.yaml'), 'utf8'),
    ) as InputBundle;
  }

  function loadModel(): SystemModel {
    return JSON.parse(
      fs.readFileSync(path.join(process.cwd(), 'examples', 'system-model.example.json'), 'utf8'),
    ) as SystemModel;
  }

  function loadPlan(): TestPlan {
    return YAML.parse(
      fs.readFileSync(path.join(process.cwd(), 'examples', 'test-plan.example.yaml'), 'utf8'),
    ) as TestPlan;
  }

  it('从输入、模型与计划构建解析索引', () => {
    const index = buildTraceabilityIndex({
      bundle: loadBundle(),
      model: loadModel(),
      plan: loadPlan(),
      now: NOW,
    });
    expect(index.acceptanceCriteria.has('AC-1')).toBe(true);
    expect(index.requirementRefs.has('req:mat-001')).toBe(true);
    expect(index.requirementRefs.has('src-req-1')).toBe(true);
    expect(index.ruleRefs.has('rule-login-required')).toBe(true);
    expect(index.permissionRefs.has('perm-read-articles')).toBe(true);
    expect(index.stateRefs.has('state-article')).toBe(true);
    expect(index.interfaceRefs.has('if-login')).toBe(true);
    expect(index.pageRefs.has('pg-login-a1b2c3d4')).toBe(true);
    expect(index.sourceRefs.has('src-page-articles')).toBe(true);
    expect(index.now).toBe(NOW);
  });

  it('无 bundle 时从计划推导验收标准；空输入安全', () => {
    const plan = loadPlan();
    const index = buildTraceabilityIndex({ plan, now: NOW });
    expect(index.acceptanceCriteria.has('AC-1')).toBe(true);
    expect(index.requirementRefs.has('AC-2')).toBe(true);
    expect(index.ruleRefs.has('src-req-1')).toBe(true);

    const empty = buildTraceabilityIndex();
    expect(empty.acceptanceCriteria.size).toBe(0);
    expect(empty.sourceRefs.size).toBe(0);
    expect(empty.knowledgeStore).toBeNull();
  });

  it('buildCaseStaticGateOptions 按需创建知识库存储', () => {
    const dir = tempDir('aitest-design-gate-');
    try {
      const withProject = buildCaseStaticGateOptions({
        plan: loadPlan(),
        bundle: loadBundle(),
        model: loadModel(),
        projectDir: dir,
        capabilityTable: ['cell_series_read'],
        now: NOW,
        requiredTestPointIds: ['tp-auth-guard'],
      });
      expect(withProject.knowledgeStore).not.toBeNull();
      expect(withProject.traceability?.knowledgeStore).toBe(withProject.knowledgeStore);
      expect(withProject.requiredTestPointIds).toEqual(['tp-auth-guard']);
      expect(withProject.capabilityTable).toEqual(['cell_series_read']);
      expect(withProject.projectCaptureResponse).toBe('declared');

      const noProject = buildCaseStaticGateOptions({ plan: loadPlan(), now: NOW });
      expect(noProject.knowledgeStore).toBeNull();
      expect(noProject.traceability?.knowledgeStore).toBeNull();
      expect(noProject.projectCaptureResponse).toBe('declared');

      const captureDir = tempDir('aitest-design-capture-');
      try {
        fs.cpSync(path.join(process.cwd(), 'examples'), path.join(captureDir, 'examples'), { recursive: true });
        fs.writeFileSync(
          path.join(captureDir, 'project.yaml'),
          YAML.stringify({
            schema: 'aitest/project@1',
            identity: { id: 'project-test', name: 'demo', created_at: NOW.toISOString() },
            status: 'ready_readonly',
            environments: [{ id: 'local', base_url: 'http://127.0.0.1:4173', allowed_hosts: ['127.0.0.1'], tls: 'default' }],
            network: { capture: { response: 'all', max_body_bytes: 1024 } },
          }),
          'utf8',
        );
        const withCapture = buildCaseStaticGateOptions({ plan: loadPlan(), projectDir: captureDir, now: NOW });
        expect(withCapture.projectCaptureResponse).toBe('all');
        expect(
          buildCaseStaticGateOptions({
            plan: loadPlan(),
            projectDir: captureDir,
            projectCaptureResponse: 'declared',
            now: NOW,
          }).projectCaptureResponse,
        ).toBe('declared');

        fs.writeFileSync(path.join(captureDir, 'project.yaml'), 'identity: [broken', 'utf8');
        expect(buildCaseStaticGateOptions({ plan: loadPlan(), projectDir: captureDir, now: NOW }).projectCaptureResponse).toBe('declared');
      } finally {
        cleanup(captureDir);
      }
    } finally {
      cleanup(dir);
    }
  });

  it('项目未配置 network.capture.response 时默认按 declared 校验内联捕获', () => {
    const dir = tempDir('aitest-design-default-capture-');
    try {
      fs.writeFileSync(
        path.join(dir, 'project.yaml'),
        YAML.stringify({
          schema: 'aitest/project@1',
          identity: { id: 'project-default', name: 'demo', created_at: NOW.toISOString() },
          status: 'ready_readonly',
          environments: [
            {
              id: 'local',
              base_url: 'http://127.0.0.1:4173',
              allowed_hosts: ['127.0.0.1'],
              tls: 'default',
            },
          ],
        }),
        'utf8',
      );
      expect(buildCaseStaticGateOptions({ plan: loadPlan(), projectDir: dir, now: NOW }).projectCaptureResponse).toBe('declared');
    } finally {
      cleanup(dir);
    }
  });
});
