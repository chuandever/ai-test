import fs from 'node:fs';
import path from 'node:path';

import YAML from 'yaml';
import { afterEach, describe, expect, it } from 'vitest';

import type {
  InputBundle,
  SystemModel,
  TestCaseV1,
  TestPlan,
} from '../../../src/contracts/types.js';
import { adaptLegacyCase } from '../../../src/design/legacyAdapter.js';
import {
  allowedDesignActions,
  extensionActionCapabilityMap,
  validateCasesStatic,
  type StaticValidateOptions,
} from '../../../src/design/staticValidate.js';
import { buildTraceabilityIndex } from '../../../src/design/traceability.js';
import { KnowledgeStore } from '../../../src/knowledge/index.js';
import { cleanup, tempDir } from '../../helpers.js';
import { makeLesson, makeMap, makeProfile, makeRecipe, T0 } from '../knowledge/fixtures.js';

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length > 0) {
    cleanup(dirs.pop() as string);
  }
});

function examplePlan(): TestPlan {
  return YAML.parse(
    fs.readFileSync(path.join(process.cwd(), 'examples', 'test-plan.example.yaml'), 'utf8'),
  ) as TestPlan;
}

function exampleCase(): TestCaseV1 {
  return YAML.parse(
    fs.readFileSync(path.join(process.cwd(), 'examples', 'test-case.example.yaml'), 'utf8'),
  ) as TestCaseV1;
}

function exampleBundle(): InputBundle {
  return YAML.parse(
    fs.readFileSync(path.join(process.cwd(), 'examples', 'input-bundle.example.yaml'), 'utf8'),
  ) as InputBundle;
}

function exampleModel(): SystemModel {
  return JSON.parse(
    fs.readFileSync(path.join(process.cwd(), 'examples', 'system-model.example.json'), 'utf8'),
  ) as SystemModel;
}

function options(overrides: Partial<StaticValidateOptions> = {}): StaticValidateOptions {
  const plan = examplePlan();
  const traceability = buildTraceabilityIndex({
    bundle: exampleBundle(),
    model: exampleModel(),
    plan,
    now: new Date(T0),
  });
  return {
    capabilityTable: ['cell_series_read', 'api_data_assert'],
    traceability,
    now: new Date(T0),
    ...overrides,
  };
}

function caseWith(mutate: (candidate: TestCaseV1) => void): TestCaseV1 {
  const candidate = structuredClone(exampleCase());
  mutate(candidate);
  return candidate;
}


function projectCapabilityEntries(): NonNullable<StaticValidateOptions['capabilityTableEntries']> {
  return [
    {
      capability: 'items.create',
      available: true,
      summary: '创建记录',
      effect: 'write',
      reversible: 'cleanup',
      scope: 'data',
      inputs: { name: { type: 'string', required: true } },
      readback: { declared: true, path: '/api/items/1', json_path: 'name' },
      cleanup: { declared: true, method: 'DELETE', path: '/api/items/1', readback: true },
      restore: { declared: false, readback: false },
    },
    {
      capability: 'items.other',
      available: true,
      summary: '更新记录',
      effect: 'write',
      reversible: 'restore',
      scope: 'data',
      inputs: {},
      readback: { declared: true, path: '/api/items/1', json_path: 'name' },
      cleanup: { declared: false, readback: false },
      restore: { declared: true, method: 'PUT', path: '/api/items/1', readback: true },
    },
    {
      capability: 'items.get',
      available: true,
      summary: '读取记录',
      effect: 'read',
      reversible: 'none',
      scope: 'data',
      inputs: { id: { type: 'string', required: true } },
      readback: { declared: true, json_path: 'name' },
      cleanup: { declared: false, readback: false },
      restore: { declared: false, readback: false },
    },
    {
      capability: 'items.broken',
      available: false,
      summary: '定义有问题的能力',
      effect: 'write',
      reversible: 'cleanup',
      scope: 'data',
      inputs: {},
      readback: { declared: false },
      cleanup: { declared: false, readback: false },
      restore: { declared: false, readback: false },
    },
  ];
}

function writeCaseV2(mutate?: (candidate: TestCaseV1) => void): TestCaseV1 {
  const candidate = caseWith((item) => {
    item.read_only = false;
    item.write = true;
    item.phase = 2;
    delete item.requires;
    item.capability_claims = [
      { capability: 'items.create', available_at_design_time: true, fallback: 'blocked' },
    ];
    item.test_point_ids = ['tp-auth-guard'];
    item.expected_items = [
      {
        id: 'ei-w1',
        description: '创建后回读标题一致',
        criterion: 'machine',
        source: { kind: 'requirement', ref: 'AC-1' },
        evidence_type: ['data'],
        step_ids: ['s-create'],
        acceptance_criterion_ids: ['AC-1'],
      },
      {
        id: 'ei-w2',
        description: '清理后回读不存在',
        criterion: 'machine',
        source: { kind: 'requirement', ref: 'AC-1' },
        evidence_type: ['data'],
        step_ids: ['q-read'],
        acceptance_criterion_ids: ['AC-1'],
      },
    ];
    item.evidence_plan = {
      items: [
        {
          evidence_id: 'ev-w1',
          type: 'data',
          step_id: 's-create',
          expected_item_ids: ['ei-w1'],
          purpose: '写后回读',
          required: true,
        },
        {
          evidence_id: 'ev-w2',
          type: 'data',
          step_id: 'q-read',
          expected_item_ids: ['ei-w2'],
          purpose: '清理后无残留回读',
          required: true,
        },
      ],
      min_completeness: 0.95,
    };
    item.steps = [
      {
        id: 's-create',
        action: 'seed_data',
        capability: 'items.create',
        handle: 'record',
        input: { name: '写用例-${run.short}' },
        covers: ['ei-w1'],
        evidence: { types: ['data'], on: 'always' },
      },
      {
        id: 'q-read',
        action: 'seed_data',
        capability: 'items.get',
        input: { id: '${record.result.id}' },
        expect: { status: 200 },
        covers: ['ei-w2'],
        evidence: { types: ['data'], on: 'failure' },
      },
    ];
    item.cleanup = {
      steps: [
        { id: 'c-delete', action: 'cleanup_data', handle: 'record', capability: 'items.create' },
        {
          id: 'qc-read',
          action: 'seed_data',
          capability: 'items.get',
          input: { id: '${record.result.id}' },
          expect: { status: 404 },
          covers: ['ei-w2'],
        },
      ],
      always_run: true,
    };
  });
  mutate?.(candidate);
  return candidate;
}

function codes(cases: TestCaseV1[], opts: StaticValidateOptions = options()): string[] {
  return validateCasesStatic(cases, examplePlan(), opts).errors.map((error) => error.code);
}

describe('design/staticValidate G4', () => {
  it('示例用例通过；选中测试点未覆盖时拦截', () => {
    const valid = validateCasesStatic([exampleCase()], examplePlan(), {
      ...options(),
      requiredTestPointIds: ['tp-auth-guard'],
    });
    expect(valid).toEqual({ passed: true, errors: [] });

    const missing = validateCasesStatic([exampleCase()], examplePlan(), {
      ...options(),
      requiredTestPointIds: ['tp-auth-guard', 'tp-login-ok'],
    });
    expect(missing.passed).toBe(false);
    expect(missing.errors.some((error) => error.code === 'case_expected_item_uncovered')).toBe(true);
  });

  it('拦截空集合、Schema 非法、重复 ID、未知测试点与非法动作', () => {
    expect(codes([])).toEqual(['case_static_invalid']);

    const schemaBad = caseWith((item) => {
      (item as unknown as Record<string, unknown>).schema = 'aitest/case@2';
    });
    expect(codes([schemaBad])).toContain('case_schema_invalid');

    const mismatchedPlan = caseWith((item) => {
      item.plan_id = 'plan-other';
    });
    expect(codes([mismatchedPlan])).toContain('case_static_invalid');

    const duplicate = caseWith(() => {});
    expect(codes([duplicate, structuredClone(duplicate)])).toContain('case_static_invalid');

    const unknownPoint = caseWith((item) => {
      item.test_point_ids = ['tp-missing'];
    });
    expect(codes([unknownPoint])).toContain('case_unknown_test_point');

    const synthetic = caseWith((item) => {
      item.source = { kind: 'legacy_import', source_file: 'x', source_sha256: 'a' };
      item.id = 'legacy-case';
      item.test_point_ids = ['tp-legacy-legacy-case'];
    });
    expect(codes([synthetic])).not.toContain('case_unknown_test_point');

    const noPoints = caseWith((item) => {
      item.test_point_ids = [];
    });
    expect(codes([noPoints])).toContain('case_unknown_test_point');

    const badAction = caseWith((item) => {
      item.steps = [
        { id: 's1', action: 'hack', covers: ['ei-1'] },
        { id: 's2', action: 'expect_visible', selector: '#a', covers: ['ei-2'] },
      ];
    });
    expect(codes([badAction])).toContain('case_action_unsupported');

    const extensionAction = caseWith((item) => {
      item.steps = [
        { id: 's1', action: 'assert_json', covers: ['ei-1'] },
        { id: 's2', action: 'expect_visible', selector: '#a', covers: ['ei-2'] },
      ];
    });
    expect(codes([extensionAction])).toContain('case_action_unsupported');

    const badSteps = caseWith((item) => {
      item.steps = [
        { id: '', action: 'expect_visible', selector: '#a', covers: ['ei-1'] },
        { id: 'dup', action: 'expect_visible', selector: '#a', covers: ['ei-2'] },
        { id: 'dup', action: 'expect_visible', selector: '#a', covers: ['ei-2'] },
      ];
    });
    expect(codes([badSteps]).filter((code) => code === 'case_static_invalid').length).toBeGreaterThanOrEqual(2);

    const emptyAssertion = caseWith((item) => {
      item.steps = [{ id: 'open', action: 'goto', path: '/' }];
    });
    expect(codes([emptyAssertion])).toContain('case_empty_assertion');
  });

  it('拦截预期项来源、证据类型、覆盖与验收标准问题', () => {
    const noItems = caseWith((item) => {
      item.expected_items = [];
    });
    expect(codes([noItems])).toContain('case_expected_item_without_source');

    const missingSource = caseWith((item) => {
      delete (item.expected_items[0] as unknown as Record<string, unknown>).source;
    });
    expect(codes([missingSource])).toContain('case_expected_item_without_source');

    const badKind = caseWith((item) => {
      (item.expected_items[0] as unknown as Record<string, unknown>).source = {
        kind: 'unknown',
        ref: 'x',
      };
    });
    expect(codes([badKind])).toContain('case_expected_item_without_source');

    for (const [kind, ref] of [
      ['requirement', 'AC-MISSING'],
      ['rule', 'rule-missing'],
      ['interface_contract', 'if-missing'],
      ['permission', 'perm-missing'],
      ['state', 'state-missing'],
      ['ui_design', 'pg-missing'],
    ] as const) {
      const unresolved = caseWith((item) => {
        item.expected_items[0]!.source = { kind, ref };
      });
      expect(codes([unresolved]), `${kind}:${ref}`).toContain('case_expected_item_without_source');
    }

    const sourceRefFallback = caseWith((item) => {
      item.expected_items[0]!.source = { kind: 'rule', ref: 'src-req-1' };
    });
    expect(codes([sourceRefFallback])).toEqual([]);

    const noEvidenceTypes = caseWith((item) => {
      item.expected_items[0]!.evidence_type = [];
    });
    expect(codes([noEvidenceTypes])).toContain('case_static_invalid');

    const badEvidenceType = caseWith((item) => {
      item.expected_items[0]!.evidence_type = ['bad' as never];
    });
    expect(codes([badEvidenceType])).toContain('case_static_invalid');

    const manualOnly = caseWith((item) => {
      item.expected_items[0]!.evidence_type = ['manual'];
    });
    expect(codes([manualOnly])).toContain('case_static_invalid');

    const unknownAc = caseWith((item) => {
      item.expected_items[0]!.acceptance_criterion_ids = ['AC-MISSING'];
    });
    expect(codes([unknownAc])).toContain('case_static_invalid');

    const uncovered = caseWith((item) => {
      item.expected_items[0]!.step_ids = [];
      item.steps.forEach((step) => {
        delete step.covers;
      });
    });
    expect(codes([uncovered])).toContain('case_expected_item_uncovered');

    const missingStep = caseWith((item) => {
      item.expected_items[0]!.step_ids = ['missing-step'];
      item.steps.forEach((step) => {
        if (step.id === 'check-url') delete step.covers;
      });
    });
    expect(codes([missingStep])).toContain('case_static_invalid');

    const nonObservation = caseWith((item) => {
      item.steps = [
        { id: 'open', action: 'goto', path: '/', covers: ['ei-1'] },
        { id: 'check-list-hidden', action: 'expect_count', selector: '#x', equals: 0, covers: ['ei-2'] },
      ];
      item.expected_items[0]!.step_ids = ['open'];
    });
    expect(codes([nonObservation])).toContain('case_empty_assertion');

    const unknownCover = caseWith((item) => {
      item.steps[0]!.covers = ['ei-missing'];
    });
    expect(codes([unknownCover])).toContain('case_static_invalid');

    const duplicateItem = caseWith((item) => {
      item.expected_items[1]!.id = 'ei-1';
    });
    expect(codes([duplicateItem])).toContain('case_static_invalid');
  });

  it('校验 requirement_ids / knowledge_refs 与应用知识来源', () => {
    const dir = tempDir('aitest-design-knowledge-');
    dirs.push(dir);
    const store = new KnowledgeStore(dir, { now: () => new Date(T0) });
    store.saveProfile(makeProfile());
    store.saveMap(makeMap());
    store.saveRecipe(makeRecipe());
    store.upsertLesson(makeLesson());

    const opts = options({
      knowledgeStore: store,
      traceability: buildTraceabilityIndex({
        bundle: exampleBundle(),
        model: exampleModel(),
        plan: examplePlan(),
        knowledgeStore: store,
        now: new Date(T0),
      }),
    });
    const lessonSource = caseWith((item) => {
      item.expected_items[0]!.source = { kind: 'knowledge', ref: 'lesson:lsn-1' };
    });
    expect(codes([lessonSource], opts)).toContain('case_static_invalid');

    const recipeSource = caseWith((item) => {
      item.expected_items[0]!.source = { kind: 'knowledge', ref: 'recipe:rcp-login' };
    });
    expect(codes([recipeSource], opts)).toEqual([]);

    const missingKnowledge = caseWith((item) => {
      item.expected_items[0]!.source = { kind: 'knowledge', ref: 'recipe:missing' };
    });
    expect(codes([missingKnowledge], opts)).toContain('case_expected_item_without_source');

    const noStoreKnowledge = caseWith((item) => {
      item.expected_items[0]!.source = { kind: 'knowledge', ref: 'recipe:rcp-login' };
    });
    expect(codes([noStoreKnowledge], options())).toContain('case_expected_item_without_source');

    const validRefs = caseWith((item) => {
      item.requirement_ids = ['AC-1', 'req:mat-001'];
      item.knowledge_refs = [
        'profile:profile-1',
        'map:map-1',
        'recipe:rcp-login',
        'lesson:lsn-1',
        'knowledge/v1/recipes/rcp-login.yaml',
        'profile',
        'map',
        'knowledge/v1/lessons.jsonl',
        'knowledge/v1/profile.yaml',
        'knowledge/v1/map.json',
        'lessons/lsn-1',
      ];
      item.steps[0]!.requirement_ids = ['AC-1'];
      item.steps[0]!.knowledge_refs = ['recipe:rcp-login'];
    });
    expect(codes([validRefs], opts)).toEqual([]);

    const unknownRefs = caseWith((item) => {
      item.requirement_ids = ['AC-MISSING'];
      item.knowledge_refs = ['recipe:missing', 'missing'];
      item.steps[0]!.requirement_ids = ['AC-MISSING'];
      item.steps[0]!.knowledge_refs = ['missing'];
    });
    expect(codes([unknownRefs], opts).filter((code) => code === 'case_static_invalid').length).toBeGreaterThanOrEqual(4);

    const staleStore = {
      readProfile: () => null,
      readMap: () => ({ ...makeMap(), stale: { is_stale: true, reasons: ['x'], marked_at: T0 } }),
      readRecipes: () => [],
      readRecipe: () => null,
      readLessons: () => {
        throw new Error('broken');
      },
    } as unknown as KnowledgeStore;
    const staleOpts = options({ knowledgeStore: staleStore });
    const staleSource = caseWith((item) => {
      item.expected_items[0]!.source = { kind: 'knowledge', ref: 'map:map-1' };
    });
    expect(codes([staleSource], staleOpts)).toContain('case_static_invalid');

    const brokenStore = {
      readProfile: () => {
        throw new Error('broken');
      },
      readMap: () => {
        throw new Error('broken');
      },
      readRecipes: () => {
        throw new Error('broken');
      },
      readRecipe: () => null,
      readLessons: () => {
        throw new Error('broken');
      },
    } as unknown as KnowledgeStore;
    const brokenRef = caseWith((item) => {
      item.knowledge_refs = ['profile:profile-1'];
    });
    expect(codes([brokenRef], options({ knowledgeStore: brokenStore }))).toContain('case_static_invalid');
  });

  it('校验 legacy_case 来源格式与用例一致性', () => {
    const adapted = adaptLegacyCase(
      {
        id: 'legacy-1',
        title: '旧用例',
        read_only: true,
        expected_items: [
          { id: 'ei-1', description: '可见', criterion: 'machine', step_ids: ['s1'] },
        ],
        steps: [{ id: 's1', action: 'expect_visible', selector: '#ok' }],
      },
      { plan: examplePlan(), sourceFile: 'f', sourceSha256: 'a'.repeat(64) },
    ).case!;
    expect(validateCasesStatic([adapted], examplePlan(), options()).passed).toBe(true);

    const badFormat = structuredClone(adapted);
    badFormat.expected_items[0]!.source = { kind: 'legacy_case', ref: 'bad-ref' };
    expect(codes([badFormat])).toContain('case_expected_item_without_source');

    const mismatch = structuredClone(adapted);
    mismatch.expected_items[0]!.source = { kind: 'legacy_case', ref: 'legacy_case:other#ei-1' };
    expect(codes([mismatch])).toContain('case_expected_item_without_source');

    const generatedUnknownLegacy = caseWith((item) => {
      item.expected_items[0]!.source = { kind: 'legacy_case', ref: 'legacy_case:not-exist#ei-1' };
    });
    expect(codes([generatedUnknownLegacy])).toContain('case_expected_item_without_source');

    const legacyBundle = exampleBundle();
    legacyBundle.materials = [
      ...legacyBundle.materials,
      {
        material_id: 'mat-legacy',
        kind: 'legacy_case',
        adapter: 'legacy-case',
        source: { kind: 'file', locator: 'legacy/legacy-1.yaml' },
        content_ref: 'inputs/materials/mat-legacy.yaml',
        extracted: {
          status: 'ok',
          text: YAML.stringify({
            id: 'legacy-1',
            title: '旧用例',
            read_only: true,
            expected_items: [{ id: 'ei-1', description: '可见', criterion: 'machine' }],
            steps: [{ id: 's1', action: 'expect_visible', selector: '#ok' }],
          }),
        },
        trust: 'untrusted',
        captured_at: T0,
      },
    ];
    const legacyIndex = buildTraceabilityIndex({
      bundle: legacyBundle,
      model: exampleModel(),
      plan: examplePlan(),
      now: new Date(T0),
    });
    const knownLegacy = caseWith((item) => {
      item.expected_items[0]!.source = { kind: 'legacy_case', ref: 'legacy_case:legacy-1#ei-1' };
    });
    expect(codes([knownLegacy], options({ traceability: legacyIndex }))).toEqual([]);
  });

  it('校验证据计划结构、绑定完整性与必需证据覆盖', () => {
    const badStructure = caseWith((item) => {
      item.evidence_plan.min_completeness = 2;
      item.evidence_plan.items = [
        { evidence_id: '', type: 'bad' as never, step_id: 'missing', purpose: '', required: 'yes' as never },
        { evidence_id: 'ev-1', type: 'dom', step_id: 'check-url', purpose: 'x', required: true },
        { evidence_id: 'ev-1', type: 'dom', step_id: 'check-url', purpose: 'x', required: true, expected_item_ids: ['missing'] },
        'bad' as never,
      ];
    });
    const structureCodes = codes([badStructure]);
    expect(structureCodes.filter((code) => code === 'case_static_invalid').length).toBeGreaterThanOrEqual(5);

    const noBinding = caseWith((item) => {
      delete item.steps[0]!.covers;
      item.evidence_plan.items = [
        { evidence_id: 'ev-orphan', type: 'dom', step_id: 'open-articles', purpose: '无绑定', required: true },
        { evidence_id: 'ev-1', type: 'dom', step_id: 'check-url', expected_item_ids: ['ei-1', 'ei-2'], purpose: 'x', required: true },
      ];
    });
    const bindingCodes = codes([noBinding]);
    expect(bindingCodes).toContain('case_static_invalid');
    expect(bindingCodes).not.toContain('case_expected_item_uncovered');

    const optionalOrphan = caseWith((item) => {
      item.evidence_plan.items.push({
        evidence_id: 'ev-optional',
        type: 'screenshot',
        step_id: 'open-articles',
        purpose: '失败截图',
        required: false,
      });
    });
    expect(codes([optionalOrphan])).toContain('case_static_invalid');

    const noRequiredEvidence = caseWith((item) => {
      item.evidence_plan.items = [
        { evidence_id: 'ev-1', type: 'dom', step_id: 'check-url', expected_item_ids: ['ei-1'], purpose: 'x', required: false },
      ];
    });
    expect(codes([noRequiredEvidence])).toContain('case_expected_item_uncovered');
  });

  it('校验能力声明与能力注册表一致性', () => {
    const requiresUnknown = caseWith((item) => {
      item.requires = ['cap-missing'];
    });
    expect(codes([requiresUnknown])).toContain('case_capability_unknown');

    const claimUnknown = caseWith((item) => {
      item.capability_claims = [
        { capability: 'cap-missing', available_at_design_time: false, fallback: 'blocked' },
      ];
    });
    expect(codes([claimUnknown])).toContain('case_capability_unknown');

    const claimMismatch = caseWith((item) => {
      item.capability_claims = [
        { capability: 'api_data_assert', available_at_design_time: true, fallback: 'blocked' },
      ];
    });
    expect(codes([claimMismatch])).toContain('case_static_invalid');

    const claimShape = caseWith((item) => {
      item.capability_claims = ['bad' as never];
    });
    expect(codes([claimShape])).toContain('case_static_invalid');

    const unaligned = caseWith((item) => {
      item.requires = ['cell_series_read'];
      item.capability_claims = [
        { capability: 'cell_series_read', available_at_design_time: true, fallback: 'blocked' },
      ];
    });
    expect(codes([unaligned])).toEqual([]);

    const unalignedMissing = caseWith((item) => {
      item.requires = ['cell_series_read', 'icon_segment_read'];
      item.capability_claims = [
        { capability: 'cell_series_read', available_at_design_time: true, fallback: 'blocked' },
      ];
    });
    expect(codes([unalignedMissing])).toContain('case_static_invalid');

    const noTable = caseWith((item) => {
      item.requires = ['anything'];
    });
    expect(codes([noTable], options({ capabilityTable: undefined }))).toContain('case_capability_unknown');
  });

  it('校验写用例阶段限制、来源测试点与清理声明', () => {
    const writeOptions = options({ capabilityTableEntries: projectCapabilityEntries() });
    const writeCase = writeCaseV2();
    const plan = examplePlan();
    expect(codes([writeCase], writeOptions)).toEqual(expect.arrayContaining(['case_write_not_allowed']));

    const writePlan = structuredClone(plan);
    writePlan.test_points.find((point) => point.test_point_id === 'tp-auth-guard')!.needs_write = true;
    writePlan.strategy.phases.push({ phase: 'write_sandbox', test_point_ids: ['tp-auth-guard'] });
    expect(validateCasesStatic([writeCase], writePlan, writeOptions).passed).toBe(true);

    const noCleanup = structuredClone(writeCase);
    delete noCleanup.cleanup;
    expect(codes([noCleanup], { ...options(), traceability: undefined })).toContain('case_schema_invalid');

    const badCleanup = structuredClone(writeCase);
    badCleanup.cleanup = { steps: [], always_run: false as never };
    expect(validateCasesStatic([badCleanup], writePlan, writeOptions).errors.map((error) => error.code)).toContain('case_static_invalid');

    const nonWritePointPlan = structuredClone(plan);
    nonWritePointPlan.strategy.phases.push({ phase: 'write_sandbox', test_point_ids: ['tp-auth-guard'] });
    expect(validateCasesStatic([writeCase], nonWritePointPlan, writeOptions).errors.map((error) => error.code)).toContain('case_write_not_allowed');

    const notInWritePhase = structuredClone(writePlan);
    notInWritePhase.strategy.phases = [{ phase: 'write_sandbox', test_point_ids: ['tp-login-ok'] }];
    expect(validateCasesStatic([writeCase], notInWritePhase, writeOptions).errors.map((error) => error.code)).toContain('case_write_not_allowed');

    const legacyWrite = adaptLegacyCase(
      {
        id: 'legacy-w',
        title: '旧写用例',
        read_only: false,
        write: true,
        phase: 2,
        cleanup: { steps: [{ id: 'c1', action: 'cleanup_data' }], always_run: true },
        expected_items: [
          { id: 'ei-1', description: '可见', criterion: 'machine', step_ids: ['s1'] },
        ],
        steps: [{ id: 's1', action: 'expect_visible', selector: '#ok' }],
      },
      { plan: examplePlan() },
    ).case!;
    expect(validateCasesStatic([legacyWrite], examplePlan(), writeOptions).errors.map((error) => error.code)).toContain('case_write_not_allowed');
    const legacyPlan = structuredClone(examplePlan());
    legacyPlan.strategy.phases.push({
      phase: 'write_sandbox',
      test_point_ids: ['tp-auth-guard', 'tp-legacy-legacy-w'],
    });
    expect(validateCasesStatic([legacyWrite], legacyPlan, writeOptions).errors.map((error) => error.code)).toContain('case_static_invalid');

    const syntheticWrite = writeCaseV2((item) => {
      item.id = 'legacy-w';
      item.source = { kind: 'legacy_import', source_file: 'legacy-w.yaml', source_sha256: 'a'.repeat(64) };
      item.test_point_ids = ['tp-legacy-legacy-w'];
    });
    expect(validateCasesStatic([syntheticWrite], legacyPlan, writeOptions).passed).toBe(true);
  });

  it('允许动作清单只包含基础动作与当前已启用能力对应的扩展动作', () => {
    const actions = allowedDesignActions();
    expect(actions).toEqual(expect.arrayContaining(['goto', 'login', 'fill', 'expect_count', 'http_get']));
    expect(actions).not.toContain('interact');
    expect(actions).not.toContain('http_request');
    expect(extensionActionCapabilityMap().http_request).toBe('api_data_assert');
    expect(extensionActionCapabilityMap().interact).toBe('complex_interaction');
  });
});

describe('design/staticValidate G4 capture 接口声明', () => {
  function caseWithResponseStep(mutateStep: (step: Record<string, unknown>) => void, mutateCase?: (item: TestCaseV1) => void): TestCaseV1 {
    const candidate = caseWith((item) => {
      const step: Record<string, unknown> = { id: 'resp', action: 'wait_for_response', expect: { status: 200 } };
      mutateStep(step);
      item.steps = [...item.steps, step as unknown as TestCaseV1['steps'][number]];
      mutateCase?.(item);
    });
    return candidate;
  }

  it('assert_series_order 的 order 枚举不在允许范围时被 G4 拦截', () => {
    const badOrder = caseWith((item) => {
      item.steps = [
        { id: 's1', action: 'expect_visible', selector: '#ok', covers: ['ei-1'] },
        { id: 's2', action: 'assert_series_order', selector: '.row', order: 'ascending' as never, covers: ['ei-2'] },
      ];
    });
    expect(
      validateCasesStatic([badOrder], examplePlan(), options()).errors.some((error) =>
        error.message.includes('order 只支持'),
      ),
    ).toBe(true);
    const goodOrder = caseWith((item) => {
      item.steps = [
        ...item.steps,
        {
          id: 's-order',
          action: 'assert_series_order',
          selector: '.row',
          order: 'desc',
          covers: ['ei-1', 'ei-2'],
        } as unknown as TestCaseV1['steps'][number],
      ];
    });
    expect(validateCasesStatic([goodOrder], examplePlan(), options()).errors.some((error) =>
      error.message.includes('order 只支持'),
    )).toBe(false);
  });

  it('引用 interface 但未在 capture.interfaces 声明时被 G4 拦截（含项目 capture.response=all）', () => {
    const undeclared = caseWithResponseStep((step) => {
      step.interface = 'if-login';
    });
    const errors = validateCasesStatic([undeclared], examplePlan(), options()).errors;
    expect(errors.some((error) => error.message.includes('未声明的捕获接口：if-login'))).toBe(true);

    const allResponse = caseWithResponseStep(
      (step) => {
        step.interface = 'if-login';
      },
      (item) => {
        item.capture = { response: 'all', max_body_bytes: 1024, interfaces: [] };
      },
    );
    expect(
      validateCasesStatic([allResponse], examplePlan(), options()).errors.some((error) =>
        error.message.includes('未声明的捕获接口：if-login'),
      ),
    ).toBe(true);
  });

  it('在用例 capture.interfaces 声明同 id 接口后通过；内联地址按捕获范围校验', () => {
    const declared = caseWithResponseStep(
      (step) => {
        step.interface = 'if-login';
      },
      (item) => {
        item.capture = {
          response: 'declared',
          max_body_bytes: 1024,
          interfaces: [{ id: 'if-login', url_contains: '/api/users/login', method: 'POST' }],
        };
      },
    );
    expect(validateCasesStatic([declared], examplePlan(), options()).passed).toBe(true);

    const inline = caseWithResponseStep((step) => {
      step.url_contains = '/api/users/login';
      step.method = 'POST';
    });
    expect(
      validateCasesStatic([inline], examplePlan(), {
        ...options(),
        projectCaptureResponse: 'declared',
      }).errors.some((error) => error.message.includes('未在 capture.interfaces 声明')),
    ).toBe(true);
    expect(
      validateCasesStatic([inline], examplePlan(), { ...options(), projectCaptureResponse: 'all' }).passed,
    ).toBe(true);
    expect(
      validateCasesStatic([inline], examplePlan(), options()).passed,
    ).toBe(true);

    const noneResponse = caseWithResponseStep(
      (step) => {
        step.url_contains = '/api/users/login';
      },
      (item) => {
        item.capture = { response: 'none', max_body_bytes: 1024, interfaces: [] };
      },
    );
    expect(
      validateCasesStatic([noneResponse], examplePlan(), options()).errors.some((error) =>
        error.message.includes('捕获范围为 none'),
      ),
    ).toBe(true);

    const invalidShape = caseWithResponseStep(
      (step) => {
        step.url_contains = '/api/users/login';
      },
      (item) => {
        item.capture = { response: 'weird', max_body_bytes: 1024, interfaces: ['bad', { id: 'no-url' }, { id: 'm1', url_contains: '/api/users/login', method: 'POST' }] };
      },
    );
    expect(validateCasesStatic([invalidShape], examplePlan(), options()).passed).toBe(true);

    const methodMismatch = caseWithResponseStep(
      (step) => {
        step.url_contains = '/api/users/login';
        step.method = 'GET';
      },
      (item) => {
        item.capture = {
          response: 'declared',
          max_body_bytes: 1024,
          interfaces: [{ id: 'm1', url_contains: '/api/users/login', method: 'POST' }, { id: 'empty' }],
        };
      },
    );
    expect(
      validateCasesStatic([methodMismatch], examplePlan(), { ...options(), projectCaptureResponse: 'declared' }).errors.some((error) =>
        error.message.includes('未在 capture.interfaces 声明'),
      ),
    ).toBe(true);

    const equalsMatch = caseWithResponseStep(
      (step) => {
        step.url_equals = '/api/users/login';
      },
      (item) => {
        item.capture = {
          response: 'declared',
          max_body_bytes: 1024,
          interfaces: [{ id: 'eq', url_equals: '/api/users/login' }, { id: 'rx', url_regex: '^/api/users/.*' }],
        };
      },
    );
    expect(validateCasesStatic([equalsMatch], examplePlan(), { ...options(), projectCaptureResponse: 'declared' }).passed).toBe(true);

    const equalsContains = caseWithResponseStep(
      (step) => {
        step.url_equals = 'http://x/api/users/login?next=1';
      },
      (item) => {
        item.capture = {
          response: 'declared',
          max_body_bytes: 1024,
          interfaces: [{ id: 'eq', url_equals: '/api/users/login' }, { id: 'c', url_contains: '/api/users' }],
        };
      },
    );
    expect(validateCasesStatic([equalsContains], examplePlan(), { ...options(), projectCaptureResponse: 'declared' }).passed).toBe(true);

    const regexMatch = caseWithResponseStep(
      (step) => {
        step.url_contains = '/api/users/login';
      },
      (item) => {
        item.capture = {
          response: 'declared',
          max_body_bytes: 1024,
          interfaces: [{ id: 'rx', url_regex: '^/api/users/' }, { id: 'badrx', url_regex: '[' }],
        };
      },
    );
    expect(validateCasesStatic([regexMatch], examplePlan(), { ...options(), projectCaptureResponse: 'declared' }).passed).toBe(true);

    const regexToRegex = caseWithResponseStep(
      (step) => {
        step.url_regex = '^/api/users/';
      },
      (item) => {
        item.capture = {
          response: 'declared',
          max_body_bytes: 1024,
          interfaces: [{ id: 'rx', url_regex: '^/api/users/' }],
        };
      },
    );
    expect(validateCasesStatic([regexToRegex], examplePlan(), { ...options(), projectCaptureResponse: 'declared' }).passed).toBe(true);

    const noStepUrl = caseWithResponseStep(
      (step) => {
        step.expect = { status: 200 };
      },
      (item) => {
        item.capture = {
          response: 'declared',
          max_body_bytes: 1024,
          interfaces: [{ id: 'c', url_contains: '/api/users' }],
        };
      },
    );
    expect(
      validateCasesStatic([noStepUrl], examplePlan(), { ...options(), projectCaptureResponse: 'declared' }).passed,
    ).toBe(false);

    const matchedDeclared = caseWithResponseStep(
      (step) => {
        step.url_contains = '/api/users/login';
        step.method = 'POST';
      },
      (item) => {
        item.capture = {
          response: 'declared',
          max_body_bytes: 1024,
          interfaces: [{ id: 'if-login', url_contains: '/api/users/login', method: 'POST' }],
        };
      },
    );
    expect(validateCasesStatic([matchedDeclared], examplePlan(), options()).passed).toBe(true);
  });
});

describe('design/staticValidate G4 生成用例证据绑定规则', () => {
  it('manual 证据不得 required:true 或绑定 machine 预期项', () => {
    const bad = caseWith((item) => {
      item.evidence_plan.items.push({
        evidence_id: 'ev-manual',
        type: 'manual',
        step_id: 's1',
        expected_item_ids: ['ei-1'],
        purpose: '人工确认',
        required: true,
      });
    });
    const errors = validateCasesStatic([bad], examplePlan(), options()).errors;
    expect(errors.some((error) => error.message.includes('不得设为 required:true'))).toBe(true);
    expect(errors.some((error) => error.message.includes('manual 证据只能绑定 manual 预期项'))).toBe(true);

    const optionalManual = caseWith((item) => {
      item.evidence_plan.items.push({
        evidence_id: 'ev-manual-2',
        type: 'manual',
        step_id: 's1',
        expected_item_ids: ['ei-1'],
        purpose: '人工确认',
        required: false,
      });
    });
    expect(
      validateCasesStatic([optionalManual], examplePlan(), options()).errors.some((error) =>
        error.message.includes('manual 证据只能绑定 manual 预期项'),
      ),
    ).toBe(true);
  });

  it('screenshot/api 证据必须绑定实际产出对应证据的步骤', () => {
    const badShot = caseWith((item) => {
      item.evidence_plan.items.push({
        evidence_id: 'ev-shot',
        type: 'screenshot',
        step_id: 'check-list-hidden',
        expected_item_ids: ['ei-2'],
        purpose: '截图',
        required: false,
      });
    });
    expect(
      validateCasesStatic([badShot], examplePlan(), options()).errors.some((error) =>
        error.message.includes('未声明 screenshot 证据采集'),
      ),
    ).toBe(true);

    const badApi = caseWith((item) => {
      item.evidence_plan.items.push({
        evidence_id: 'ev-api',
        type: 'api',
        step_id: 'check-list-hidden',
        expected_item_ids: ['ei-2'],
        purpose: '接口证据',
        required: false,
      });
    });
    expect(
      validateCasesStatic([badApi], examplePlan(), options()).errors.some((error) =>
        error.message.includes('不产生接口证据'),
      ),
    ).toBe(true);
  });

  it('必需 api 证据绑定在后续 http_get 步骤时要求 on_failure: continue_readonly', () => {
    const build = (continueOnFailure: boolean): TestCaseV1 =>
      caseWith((item) => {
        item.steps = [
          { id: 's1', action: 'goto', path: '/' },
          { id: 's2', action: 'http_get', path: '/api/a', expect: { status: 200 }, covers: ['ei-1'] },
          { id: 's3', action: 'http_get', path: '/api/b', expect: { status: 200 }, covers: ['ei-2'] },
        ];
        item.evidence_plan.items = [
          { evidence_id: 'ev-1', type: 'api', step_id: 's2', expected_item_ids: ['ei-1'], purpose: 'a', required: true },
          { evidence_id: 'ev-2', type: 'api', step_id: 's3', expected_item_ids: ['ei-2'], purpose: 'b', required: true },
        ];
        if (continueOnFailure) {
          item.on_failure = 'continue_readonly';
        }
      });
    expect(
      validateCasesStatic([build(false)], examplePlan(), options()).errors.some((error) =>
        error.message.includes('前存在断言步骤'),
      ),
    ).toBe(true);
    expect(
      validateCasesStatic([build(true)], examplePlan(), options()).errors.some((error) =>
        error.message.includes('前存在断言步骤'),
      ),
    ).toBe(false);
  });
});

describe('design/staticValidate G4 断言写法与消费语义', () => {
  it('expect_url.equals 使用相对路径被 G4 拦截，完整 URL 放行', () => {
    const bad = caseWith((item) => {
      item.steps = [
        ...item.steps,
        { id: 's-url', action: 'expect_url', equals: '/', covers: ['ei-1'] } as unknown as TestCaseV1['steps'][number],
      ];
    });
    expect(
      validateCasesStatic([bad], examplePlan(), options()).errors.some((error) =>
        error.message.includes('expect_url.equals 必须为完整 URL'),
      ),
    ).toBe(true);
    const good = caseWith((item) => {
      item.steps = [
        ...item.steps,
        { id: 's-url', action: 'expect_url', equals: 'http://127.0.0.1:4173/', covers: ['ei-1'] } as unknown as TestCaseV1['steps'][number],
      ];
    });
    expect(
      validateCasesStatic([good], examplePlan(), options()).errors.some((error) =>
        error.message.includes('expect_url.equals 必须为完整 URL'),
      ),
    ).toBe(false);
  });

  it('assert_series_order 使用 JSON 路径选择器被 G4 拦截', () => {
    const bad = caseWith((item) => {
      item.steps = [
        ...item.steps,
        { id: 's-order', action: 'assert_series_order', selector: 'articles[].createdAt', order: 'desc', covers: ['ei-1'] } as unknown as TestCaseV1['steps'][number],
      ];
    });
    expect(
      validateCasesStatic([bad], examplePlan(), options()).errors.some((error) =>
        error.message.includes('必须是页面 DOM 的 CSS 选择器'),
      ),
    ).toBe(true);
  });

  it('连续多个 expect_response 消费同一响应被 G4 拦截', () => {
    const bad = caseWith((item) => {
      item.capture = { response: 'all', max_body_bytes: 1024, interfaces: [] };
      item.steps = [
        { id: 's0', action: 'goto', path: '/' },
        { id: 's1', action: 'wait_for_response', url_contains: '/api/x', expect: { status: 200 } },
        { id: 's2', action: 'expect_response', url_contains: '/api/x', expect: { status: 200 }, covers: ['ei-1'] },
        { id: 's3', action: 'expect_response', url_contains: '/api/x', expect: { json_path: 'user.email', exists: true }, covers: ['ei-2'] },
      ];
    });
    expect(
      validateCasesStatic([bad], examplePlan(), options()).errors.some((error) =>
        error.message.includes('同一捕获响应只能被一个 expect_response 断言消费'),
      ),
    ).toBe(true);
  });

});

describe('design/staticValidate G4 用例登录自包含', () => {
  it('假设预置已登录会话但无登录步骤的生成用例被 G4 拦截，补充 login 后通过', () => {
    const anonymousCase = caseWith((item) => {
      item.title = '未登录访问 /editor 重定向到 /login';
      item.description = '匿名会话直接访问 /editor，应重定向到 /login。';
      item.preconditions = [{ id: 'pre-1', description: '浏览器无已登录会话（匿名状态）。' }];
      item.steps = [
        { id: 's1', action: 'goto', path: '/editor' },
        { id: 's2', action: 'expect_url', contains: '/login', covers: ['ei-1'] },
      ];
    });
    expect(
      validateCasesStatic([anonymousCase], examplePlan(), options()).errors.some((error) =>
        error.message.includes('不共享登录态'),
      ),
    ).toBe(false);

    const noLogin = caseWith((item) => {
      item.title = '已登录会话访问首页显示当前用户';
      item.steps = [
        { id: 's1', action: 'goto', path: '/' },
        { id: 's2', action: 'expect_visible', selector: '.navbar a[href="/profile/alice"]', covers: ['ei-1'] },
      ];
    });
    expect(
      validateCasesStatic([noLogin], examplePlan(), options()).errors.some((error) =>
        error.message.includes('不共享登录态'),
      ),
    ).toBe(true);

    const withLogin = caseWith((item) => {
      item.title = '已登录会话访问首页显示当前用户';
      item.steps = [
        { id: 's0', action: 'login' },
        { id: 's1', action: 'goto', path: '/' },
        { id: 's2', action: 'expect_visible', selector: '.navbar a[href="/profile/alice"]', covers: ['ei-1'] },
      ];
    });
    expect(
      validateCasesStatic([withLogin], examplePlan(), options()).errors.some((error) =>
        error.message.includes('不共享登录态'),
      ),
    ).toBe(false);
  });
});

describe('design/staticValidate G4 交互步骤观测要求', () => {
  it('连续交互无观测（fill→fill→click）被 G4 拦截，改用 login 动作通过', () => {
    const manualLogin = caseWith((item) => {
      item.steps = [
        { id: 's1', action: 'goto', path: '/login' },
        { id: 's2', action: 'fill', selector: 'input[name="email"]', value_ref: 'env:USER' },
        { id: 's3', action: 'fill', selector: 'input[name="password"]', value_ref: 'env:PASS' },
        { id: 's4', action: 'click', selector: 'button[type="submit"]' },
        { id: 's5', action: 'expect_url', contains: '/login', covers: ['ei-1'] },
      ];
    });
    expect(
      validateCasesStatic([manualLogin], examplePlan(), options()).errors.some((error) =>
        error.message.includes('交互动作且其后没有观测断言'),
      ),
    ).toBe(true);

    const loginAction = caseWith((item) => {
      item.steps = [
        { id: 's1', action: 'goto', path: '/login' },
        { id: 's2', action: 'login' },
        { id: 's3', action: 'expect_url', contains: '/', covers: ['ei-1'] },
      ];
    });
    expect(
      validateCasesStatic([loginAction], examplePlan(), options()).errors.some((error) =>
        error.message.includes('交互动作且其后没有观测断言'),
      ),
    ).toBe(false);
  });
});

describe('design/staticValidate G4 JSON 路径与 expect_response 边界', () => {
  function caseWithOrderSelector(selector: string): TestCaseV1 {
    return caseWith((item) => {
      item.steps = [
        ...item.steps,
        {
          id: 's-order',
          action: 'assert_series_order',
          selector,
          order: 'desc',
          covers: ['ei-1'],
        } as unknown as TestCaseV1['steps'][number],
      ];
    });
  }

  it('合法 CSS 属性加类选择器不被误判为 JSON 路径', () => {
    for (const selector of ['a[href].active', 'input[name="email"]', '.row[data-x="1"]']) {
      expect(
        validateCasesStatic([caseWithOrderSelector(selector)], examplePlan(), options()).errors.some(
          (error) => error.message.includes('必须是页面 DOM 的 CSS 选择器'),
        ),
        selector,
      ).toBe(false);
    }
  });

  it('JSON 路径（$ 开头、[]、[数字]）仍被拦截', () => {
    for (const selector of ['$.items', 'articles[].createdAt', 'data.items[0].title']) {
      expect(
        validateCasesStatic([caseWithOrderSelector(selector)], examplePlan(), options()).errors.some(
          (error) => error.message.includes('必须是页面 DOM 的 CSS 选择器'),
        ),
        selector,
      ).toBe(true);
    }
  });

  function responseCase(steps: unknown[], mutate?: (item: TestCaseV1) => void): TestCaseV1 {
    return caseWith((item) => {
      item.capture = { response: 'all', max_body_bytes: 1024, interfaces: [] };
      item.steps = steps as TestCaseV1['steps'];
      mutate?.(item);
    });
  }

  it('跨步骤重复消费同一响应来源（含中间隔开其他步骤）被 G4 拦截', () => {
    const spaced = responseCase([
      { id: 's0', action: 'goto', path: '/' },
      { id: 's1', action: 'wait_for_response', url_contains: '/api/x', expect: { status: 200 } },
      { id: 's2', action: 'expect_response', url_contains: '/api/x', expect: { status: 200 }, covers: ['ei-1'] },
      { id: 's3', action: 'expect_visible', selector: '#ok', covers: ['ei-2'] },
      { id: 's4', action: 'expect_response', url_contains: '/api/x', expect: { json_path: 'user.email' }, covers: ['ei-1'] },
    ]);
    expect(
      validateCasesStatic([spaced], examplePlan(), options()).errors.some((error) =>
        error.message.includes('与步骤 s2 重复消费同一捕获响应'),
      ),
    ).toBe(true);

    const overlappingContains = responseCase([
      { id: 's0', action: 'goto', path: '/' },
      { id: 's1', action: 'expect_response', url_contains: '/api/x', covers: ['ei-1'] },
      { id: 's2', action: 'expect_response', url_contains: '/api/x?page=1', covers: ['ei-2'] },
    ]);
    expect(
      validateCasesStatic([overlappingContains], examplePlan(), options()).errors.some((error) =>
        error.message.includes('重复消费同一捕获响应'),
      ),
    ).toBe(true);
  });

  it('相同 interface id 跨步骤重复，以及 interface 与内联地址指向同一响应时被拦截', () => {
    const sameInterface = responseCase(
      [
        { id: 's0', action: 'goto', path: '/' },
        { id: 's1', action: 'expect_response', interface: 'if-a', covers: ['ei-1'] },
        { id: 's2', action: 'expect_visible', selector: '#ok', covers: ['ei-2'] },
        { id: 's3', action: 'expect_response', interface: 'if-a', covers: ['ei-1'] },
      ],
      (item) => {
        item.capture = {
          response: 'declared',
          max_body_bytes: 1024,
          interfaces: [{ id: 'if-a', url_contains: '/api/x', method: 'GET' }],
        };
      },
    );
    expect(
      validateCasesStatic([sameInterface], examplePlan(), options()).errors.some((error) =>
        error.message.includes('重复消费同一捕获响应'),
      ),
    ).toBe(true);

    const interfaceAndInline = responseCase(
      [
        { id: 's0', action: 'goto', path: '/' },
        { id: 's1', action: 'expect_response', interface: 'if-a', covers: ['ei-1'] },
        { id: 's2', action: 'expect_visible', selector: '#ok', covers: ['ei-2'] },
        { id: 's3', action: 'expect_response', url_contains: '/api/x', method: 'GET', covers: ['ei-1'] },
      ],
      (item) => {
        item.capture = {
          response: 'declared',
          max_body_bytes: 1024,
          interfaces: [{ id: 'if-a', url_contains: '/api/x', method: 'GET' }],
        };
      },
    );
    expect(
      validateCasesStatic([interfaceAndInline], examplePlan(), options()).errors.some((error) =>
        error.message.includes('重复消费同一捕获响应'),
      ),
    ).toBe(true);
  });

  it('不同接口来源或方法不同不触发重复消费，重复 wait_for_response 不消费响应', () => {
    const distinct = responseCase([
      { id: 's0', action: 'goto', path: '/' },
      { id: 's1', action: 'wait_for_response', url_contains: '/api/a', covers: ['ei-1'] },
      { id: 's2', action: 'wait_for_response', url_contains: '/api/a' },
      { id: 's3', action: 'expect_response', url_contains: '/api/a', covers: ['ei-1'] },
      { id: 's4', action: 'expect_response', url_contains: '/api/b', covers: ['ei-2'] },
    ]);
    expect(
      validateCasesStatic([distinct], examplePlan(), options()).errors.some((error) =>
        error.message.includes('重复消费同一捕获响应'),
      ),
    ).toBe(false);

    const methodDiff = responseCase([
      { id: 's0', action: 'goto', path: '/' },
      { id: 's1', action: 'expect_response', url_equals: 'http://demo.test/api/x', method: 'GET', covers: ['ei-1'] },
      { id: 's2', action: 'expect_response', url_equals: 'http://demo.test/api/x', method: 'POST', covers: ['ei-2'] },
    ]);
    expect(
      validateCasesStatic([methodDiff], examplePlan(), options()).errors.some((error) =>
        error.message.includes('重复消费同一捕获响应'),
      ),
    ).toBe(false);
  });

  it('内联匹配条件的重叠判断覆盖 equals/contains/regex 组合', () => {
    const equalsWithContains = responseCase([
      { id: 's0', action: 'goto', path: '/' },
      { id: 's1', action: 'expect_response', url_equals: 'http://demo.test/api/x?y=1', covers: ['ei-1'] },
      { id: 's2', action: 'expect_response', url_contains: '/api/x', covers: ['ei-2'] },
    ]);
    expect(
      validateCasesStatic([equalsWithContains], examplePlan(), options()).errors.some((error) =>
        error.message.includes('重复消费同一捕获响应'),
      ),
    ).toBe(true);

    const regexOverlap = responseCase([
      { id: 's0', action: 'goto', path: '/' },
      { id: 's1', action: 'expect_response', url_regex: '^http://demo\\.test/api/x', covers: ['ei-1'] },
      { id: 's2', action: 'expect_response', url_equals: 'http://demo.test/api/x', covers: ['ei-2'] },
    ]);
    expect(
      validateCasesStatic([regexOverlap], examplePlan(), options()).errors.some((error) =>
        error.message.includes('重复消费同一捕获响应'),
      ),
    ).toBe(true);

    const sameRegex = responseCase([
      { id: 's0', action: 'goto', path: '/' },
      { id: 's1', action: 'expect_response', url_regex: '^/api/x$', covers: ['ei-1'] },
      { id: 's2', action: 'expect_response', url_regex: '^/api/x$', covers: ['ei-2'] },
    ]);
    expect(
      validateCasesStatic([sameRegex], examplePlan(), options()).errors.some((error) =>
        error.message.includes('重复消费同一捕获响应'),
      ),
    ).toBe(true);
  });

  it('只读生成用例点击登出/退出动作被 G4 提前拦截，普通点击通过', () => {
    const logoutLink = caseWith((item) => {
      item.steps = [
        { id: 's0', action: 'goto', path: '/settings' },
        { id: 's1', action: 'click_link', text: 'Or click here to logout.' },
        { id: 's2', action: 'expect_visible', selector: '#ok', covers: ['ei-1'] },
        { id: 's3', action: 'expect_visible', selector: '#ok2', covers: ['ei-2'] },
      ];
    });
    expect(
      validateCasesStatic([logoutLink], examplePlan(), options()).errors.some((error) =>
        error.message.includes('只读用例中点击登出/退出动作'),
      ),
    ).toBe(true);

    const logoutButton = caseWith((item) => {
      item.steps = [
        { id: 's0', action: 'goto', path: '/settings' },
        { id: 's1', action: 'click', selector: 'button.logout', text: '退出登录' },
        { id: 's2', action: 'expect_visible', selector: '#ok', covers: ['ei-1'] },
        { id: 's3', action: 'expect_visible', selector: '#ok2', covers: ['ei-2'] },
      ];
    });
    expect(
      validateCasesStatic([logoutButton], examplePlan(), options()).errors.some((error) =>
        error.message.includes('只读用例中点击登出/退出动作'),
      ),
    ).toBe(true);

    const ordinaryClick = caseWith((item) => {
      item.steps = [
        { id: 's0', action: 'goto', path: '/' },
        { id: 's1', action: 'click', selector: 'button.more', text: '查看详情' },
        { id: 's2', action: 'expect_visible', selector: '#ok', covers: ['ei-1'] },
        { id: 's3', action: 'expect_visible', selector: '#ok2', covers: ['ei-2'] },
      ];
    });
    expect(
      validateCasesStatic([ordinaryClick], examplePlan(), options()).errors.some((error) =>
        error.message.includes('只读用例中点击登出/退出动作'),
      ),
    ).toBe(false);
  });
});

describe('design/staticValidate G4 登录自包含对照/条件表述', () => {
  it('否定与对照表述不误拦，条件恢复语句不误拦', () => {
    const contrast = caseWith((item) => {
      item.title = '首页导航与登录入口';
      item.description = '未登录时跳转登录页；已登录用户可见导航。';
      item.preconditions = [{ id: 'pre-1', description: '匿名访问首页' }];
      item.steps = [
        { id: 's1', action: 'goto', path: '/' },
        { id: 's2', action: 'expect_visible', selector: '#ok', covers: ['ei-1'] },
      ];
    });
    expect(
      validateCasesStatic([contrast], examplePlan(), options()).errors.some((error) =>
        error.message.includes('不共享登录态'),
      ),
    ).toBe(false);

    const conditionalRecovery = caseWith((item) => {
      item.title = 'GET /api/articles 分页契约';
      item.description = '通过只读 http_get 验证分页。';
      item.preconditions = [
        {
          id: 'pre-api-anon',
          description:
            '首页 / 可访问以建立同源页面上下文；系统模型标注 GET /api/articles auth_required=false；若运行时返回 401 需登录后重试。',
        },
      ];
      item.steps = [
        { id: 's1', action: 'goto', path: '/' },
        { id: 's2', action: 'http_get', path: '/api/articles', expect: { status: 200 }, covers: ['ei-1'] },
        { id: 's3', action: 'expect_visible', selector: '#ok', covers: ['ei-2'] },
      ];
    });
    expect(
      validateCasesStatic([conditionalRecovery], examplePlan(), options()).errors.some((error) =>
        error.message.includes('不共享登录态'),
      ),
    ).toBe(false);

    const recoveryClause = caseWith((item) => {
      item.description = '会话失效时重新登录后重试。';
      item.steps = [
        { id: 's1', action: 'goto', path: '/' },
        { id: 's2', action: 'expect_visible', selector: '#ok', covers: ['ei-1'] },
        { id: 's3', action: 'expect_visible', selector: '#ok2', covers: ['ei-2'] },
      ];
    });
    expect(
      validateCasesStatic([recoveryClause], examplePlan(), options()).errors.some((error) =>
        error.message.includes('不共享登录态'),
      ),
    ).toBe(false);
  });

  it('正面假设登录态且无登录步骤仍被拦截', () => {
    const assumed = caseWith((item) => {
      item.title = '文章列表';
      item.description = '登录后页面显示文章列表。';
      item.steps = [
        { id: 's1', action: 'goto', path: '/' },
        { id: 's2', action: 'expect_visible', selector: '#ok', covers: ['ei-1'] },
        { id: 's3', action: 'expect_visible', selector: '#ok2', covers: ['ei-2'] },
      ];
    });
    expect(
      validateCasesStatic([assumed], examplePlan(), options()).errors.some((error) =>
        error.message.includes('不共享登录态'),
      ),
    ).toBe(true);
  });
});

describe('design/staticValidate G4 只读动作字段归属与必填字段', () => {
  function readCase(
    steps: unknown[],
    evidenceItems: unknown[],
    expectedItems?: unknown[],
  ): TestCaseV1 {
    return caseWith((item) => {
      (item as unknown as Record<string, unknown>).steps = steps;
      item.expected_items = (expectedItems ?? [
        {
          id: 'ei-1',
          description: '接口返回数据',
          criterion: 'machine',
          source: { kind: 'requirement', ref: 'AC-1' },
          evidence_type: ['api'],
          step_ids: ['s2'],
          acceptance_criterion_ids: ['AC-1'],
        },
      ]) as TestCaseV1['expected_items'];
      item.evidence_plan = {
        items: evidenceItems as TestCaseV1['evidence_plan']['items'],
        min_completeness: 0.95,
      };
    });
  }

  const apiEvidence = [
    {
      evidence_id: 'ev-1',
      type: 'api',
      step_id: 's2',
      expected_item_ids: ['ei-1'],
      purpose: '证明响应状态',
      required: true,
    },
  ];

  it('http_get 缺 path/url 被 G4 拦截为 case_static_invalid', () => {
    const missing = readCase(
      [
        { id: 'open', action: 'goto', path: '/' },
        { id: 's2', action: 'http_get', expect: { status: 200 }, covers: ['ei-1'] },
      ],
      apiEvidence,
    );
    const errors = validateCasesStatic([missing], examplePlan(), options()).errors;
    expect(errors.some((error) => error.code === 'case_static_invalid' && error.message.includes('需要 url 或 path'))).toBe(true);
  });

  it('只读动作携带 capability/input/handle/expect_rejection/idempotency_key 均被 G4 拦截', () => {
    const defectShape = readCase(
      [
        { id: 'open', action: 'goto', path: '/' },
        {
          id: 's2',
          action: 'http_get',
          capability: 'rw.articles.list',
          input: { tag: 'x' },
          expect: { status: 200 },
          covers: ['ei-1'],
        },
      ],
      apiEvidence,
    );
    const defectErrors = validateCasesStatic([defectShape], examplePlan(), options()).errors;
    expect(defectErrors.some((error) => error.code === 'case_static_invalid' && error.message.includes('capability'))).toBe(true);
    expect(defectErrors.some((error) => error.code === 'case_static_invalid' && error.message.includes('input'))).toBe(true);

    for (const [field, value] of [
      ['capability', 'rw.articles.list'],
      ['input', { tag: 'x' }],
      ['handle', 'article'],
      ['expect_rejection', { status: [400] }],
      ['idempotency_key', 'key-1'],
    ] as const) {
      const withField = readCase(
        [
          { id: 'open', action: 'goto', path: '/' },
          {
            id: 's2',
            action: 'http_get',
            path: '/api/articles',
            expect: { status: 200 },
            covers: ['ei-1'],
            [field]: value,
          },
        ],
        apiEvidence,
      );
      const errors = validateCasesStatic([withField], examplePlan(), options()).errors;
      expect(
        errors.some(
          (error) =>
            error.code === 'case_static_invalid' &&
            error.message.includes('只读动作') &&
            error.message.includes(field),
        ),
        field,
      ).toBe(true);
    }
  });

  it('合法只读 http_get（path + expect）通过 G4', () => {
    const valid = readCase(
      [
        { id: 'open', action: 'goto', path: '/' },
        {
          id: 's2',
          action: 'http_get',
          path: '/api/articles',
          expect: { status: 200 },
          covers: ['ei-1'],
        },
      ],
      apiEvidence,
    );
    expect(validateCasesStatic([valid], examplePlan(), options()).errors).toEqual([]);
  });

  it('合法写能力步骤携带能力字段不被误伤', () => {
    const writeOptions = options({ capabilityTableEntries: projectCapabilityEntries() });
    const writePlan = structuredClone(examplePlan());
    writePlan.test_points.find((point) => point.test_point_id === 'tp-auth-guard')!.needs_write = true;
    writePlan.strategy.phases.push({ phase: 'write_sandbox', test_point_ids: ['tp-auth-guard'] });
    const writeCase = writeCaseV2((item) => {
      const step = item.steps[0] as unknown as Record<string, unknown>;
      step.idempotency_key = 'idem-${run.short}';
      item.steps.push({
        id: 's-reject',
        action: 'seed_data',
        capability: 'items.create',
        handle: 'rejected',
        input: { name: 'bad' },
        expect_rejection: { status: [409] },
      } as never);
    });
    expect(validateCasesStatic([writeCase], writePlan, writeOptions).errors).toEqual([]);
  });

  it('G4 与运行时解析共用动作必填规则（goto/expect_text/fill/expect_count）', () => {
    const badGoto = readCase(
      [
        { id: 'open', action: 'goto' },
        { id: 's2', action: 'http_get', path: '/api/articles', expect: { status: 200 }, covers: ['ei-1'] },
      ],
      apiEvidence,
    );
    expect(validateCasesStatic([badGoto], examplePlan(), options()).errors.some((error) => error.message.includes('需要 url 或 path'))).toBe(true);

    const badText = caseWith((item) => {
      item.steps = [
        { id: 's1', action: 'expect_visible', selector: '#ok', covers: ['ei-1'] },
        { id: 's2', action: 'expect_text', selector: '#ok', covers: ['ei-1'] },
        { id: 's3', action: 'expect_count', selector: '#ok', covers: ['ei-1'] },
        { id: 's4', action: 'fill', selector: '#name', covers: ['ei-1'] },
        { id: 's5', action: 'fill', value: 'x', covers: ['ei-1'] },
        { id: 's6', action: 'click', covers: ['ei-1'] },
      ] as never;
    });
    const errors = validateCasesStatic([badText], examplePlan(), options()).errors;
    expect(errors.some((error) => error.message.includes('需要 contains、equals 或 regex 之一'))).toBe(true);
    expect(errors.some((error) => error.message.includes('需要 equals、min 或 max 之一'))).toBe(true);
    expect(errors.some((error) => error.message.includes('需要字符串 value 或 value_ref'))).toBe(true);
    expect(errors.filter((error) => error.message.includes('需要 selector')).length).toBeGreaterThanOrEqual(2);
  });
});

describe('design/staticValidate G4 证据类型与绑定动作兼容', () => {
  function withEvidence(
    steps: unknown[],
    evidenceType: string,
    expectedEvidenceType: string[],
    stepId = 's2',
  ): TestCaseV1 {
    return caseWith((item) => {
      (item as unknown as Record<string, unknown>).steps = steps;
      item.expected_items = [
        {
          id: 'ei-1',
          description: '目标值',
          criterion: 'machine',
          source: { kind: 'requirement', ref: 'AC-1' },
          evidence_type: expectedEvidenceType as TestCaseV1['expected_items'][0]['evidence_type'],
          step_ids: [stepId],
          acceptance_criterion_ids: ['AC-1'],
        },
      ];
      item.evidence_plan = {
        items: [
          {
            evidence_id: 'ev-1',
            type: evidenceType as TestCaseV1['evidence_plan']['items'][0]['type'],
            step_id: stepId,
            expected_item_ids: ['ei-1'],
            purpose: '证明目标值',
            required: true,
          },
        ],
        min_completeness: 0.95,
      };
    });
  }

  it('data 绑定 http_get 被 G4 拒绝，api 绑定 http_get 通过', () => {
    const steps = [
      { id: 'open', action: 'goto', path: '/' },
      { id: 's2', action: 'http_get', path: '/api/articles', expect: { status: 200 }, covers: ['ei-1'] },
    ];
    const bad = withEvidence(steps, 'data', ['data']);
    const badErrors = validateCasesStatic([bad], examplePlan(), options()).errors;
    expect(badErrors.some((error) => error.code === 'case_static_invalid' && error.message.includes('不兼容') && error.message.includes('http_get'))).toBe(true);
    const good = withEvidence(steps, 'api', ['api']);
    expect(validateCasesStatic([good], examplePlan(), options()).errors).toEqual([]);
  });

  it('dom 绑定 assert_* 被 G4 拒绝，data 绑定 assert_* 通过', () => {
    const steps = [
      { id: 'open', action: 'goto', path: '/' },
      {
        id: 's2',
        action: 'assert_series_order',
        selector: '.row',
        order: 'desc',
        covers: ['ei-1'],
      },
    ];
    const bad = withEvidence(steps, 'dom', ['dom']);
    const badErrors = validateCasesStatic([bad], examplePlan(), options()).errors;
    expect(badErrors.some((error) => error.code === 'case_static_invalid' && error.message.includes('不兼容') && error.message.includes('assert_series_order'))).toBe(true);
    const good = withEvidence(steps, 'data', ['data']);
    expect(validateCasesStatic([good], examplePlan(), options()).errors).toEqual([]);
  });

  it('只读 DOM 动作保持 dom 证据口径，合法 api/dom/data 不受影响', () => {
    const domSteps = [
      { id: 'open', action: 'goto', path: '/' },
      { id: 's2', action: 'expect_visible', selector: '#ok', covers: ['ei-1'] },
    ];
    const domCase = withEvidence(domSteps, 'dom', ['dom']);
    expect(validateCasesStatic([domCase], examplePlan(), options()).errors).toEqual([]);

    const apiBoundDom = withEvidence(domSteps, 'api', ['api']);
    const apiErrors = validateCasesStatic([apiBoundDom], examplePlan(), options()).errors;
    expect(apiErrors.some((error) => error.code === 'case_static_invalid' && error.message.includes('不兼容'))).toBe(true);
  });
});
