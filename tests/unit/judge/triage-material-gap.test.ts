import { describe, expect, it } from 'vitest';

import { MockBrainAdapter } from '../../../src/brain/backends/mock.js';
import {
  formatMaterialGapWarning,
  isMaterialGap,
  materialGapWarnings,
  parseMaterialGapWarning,
  prepareUntrustedMaterials,
} from '../../../src/brain/contextBuilder.js';
import { validateById } from '../../../src/contracts/loader.js';
import type {
  BrainAdapter,
  BrainRequest,
  BrainResponse,
  Gap,
  Verdict,
} from '../../../src/contracts/types.js';
import type { JudgeCase } from '../../../src/judge/evidenceGate.js';
import { applyTriage, judgeCaseWithTriage, runTriage } from '../../../src/judge/triage.js';
import { judgeCase } from '../../../src/judge/verdictEngine.js';
import type { RunResult } from '../../../src/types.js';
import { makeAssertion, makeRunResult, makeStepResult } from '../../helpers-v1.js';

type FailureCase = JudgeCase & {
  id: string;
  title?: string;
  test_point_ids?: string[];
};

function failureCase(): FailureCase {
  return {
    id: 'tc-fail',
    title: '提交失败',
    test_point_ids: ['tp-1'],
    expected_items: [
      { id: 'ei-1', description: '提交成功', criterion: 'machine', step_ids: ['check'] },
    ],
    evidence_plan: {
      items: [
        {
          evidence_id: 'ev-1',
          type: 'dom',
          step_id: 'check',
          expected_item_ids: ['ei-1'],
          purpose: '取证',
          required: true,
        },
      ],
    },
    steps: [{ id: 'check', action: 'expect_visible', covers: ['ei-1'] }],
  };
}

function failureRun(): RunResult {
  return makeRunResult({
    status: 'failed',
    evidence_dir: 'runs/r1/screenshots',
    steps: [
      makeStepResult({
        id: 'check',
        action: 'expect_visible',
        status: 'failed',
        assertions: [makeAssertion({ kind: 'visible', passed: false, actual: 'false' })],
        evidence: [
          {
            kind: 'screenshot',
            path: 'runs/r1/screenshots/fail.png',
            captured_at: '2026-12-25T05:46:30.000Z',
          },
        ],
      }),
    ],
  });
}

function materialGap(overrides: Partial<Gap> = {}): Gap {
  return {
    gap_id: 'gap-abc',
    code: 'material_truncated',
    severity: 'degrading',
    area: 'requirement',
    message: '材料 m1 内容已截断',
    impact: 'Brain 看不到全文',
    needed_from: 'log:run-1',
    ...overrides,
  };
}

function validResponse(request: BrainRequest, attributions: unknown[]): BrainResponse {
  return {
    schema: 'aitest/brain-response@1',
    request_id: request.request_id,
    task: 'triage',
    status: 'ok',
    output: {
      attributions,
      summary: '归因摘要',
      questions: [],
      unknowns: [],
    },
    warnings: [],
    echo: {
      schema_id: request.output.schema_id,
      context_hash: request.metadata.context_hash,
    },
  };
}

function validAttribution(): Record<string, unknown> {
  return {
    attribution_id: 'att-1',
    case_id: 'tc-fail',
    category: 'product_defect',
    hypothesis: '提交按钮无响应',
    evidence_refs: ['runs/r1/screenshots/fail.png'],
    confidence: 'medium',
    suggested_next_action: '修复提交逻辑',
  };
}

function fakeAdapter(
  handler: (request: BrainRequest) => BrainResponse | Promise<BrainResponse>,
): BrainAdapter {
  return {
    backend: 'mock',
    describe: () => ({
      backend: 'mock',
      model: 'mock',
      agent_id: null,
      prompt_version: 'brain.v1',
      contract_version: 'contract-v1',
    }),
    async invoke(request) {
      return handler(request);
    },
  };
}

describe('材料截断/超限 gap 辅助函数', () => {
  it('识别材料 gap 并格式化为可读警告', () => {
    expect(isMaterialGap(materialGap())).toBe(true);
    expect(isMaterialGap(materialGap({ code: 'untrusted_material_too_large' }))).toBe(true);
    expect(isMaterialGap(materialGap({ code: 'other_gap' }))).toBe(false);
    expect(materialGapWarnings([materialGap(), materialGap({ code: 'other_gap' })])).toEqual([
      'material_truncated:gap-abc:材料 m1 内容已截断',
    ]);
    expect(formatMaterialGapWarning(materialGap())).toBe(
      'material_truncated:gap-abc:材料 m1 内容已截断',
    );
    expect(parseMaterialGapWarning('material_truncated:gap-abc:材料：含冒号')).toEqual({
      code: 'material_truncated',
      gap_id: 'gap-abc',
      message: '材料：含冒号',
    });
    expect(parseMaterialGapWarning('untrusted_material_too_large:gap-1:超限')).toMatchObject({
      code: 'untrusted_material_too_large',
    });
    expect(parseMaterialGapWarning('triage_failed')).toBeNull();
  });

  it('准备材料时按各类来源与截断标记生成 gap', () => {
    const prepared = prepareUntrustedMaterials(
      [
        {
          material_id: 'm-ui',
          kind: 'ui_design',
          source_ref: 'design:1',
          content: 'design content long',
          truncated: true,
        },
        { material_id: 'm-code', kind: 'code', source_ref: 'code:1', content: 'code content long' },
        {
          material_id: 'm-runtime',
          kind: 'runtime',
          source_ref: 'runtime:1',
          content: 'runtime content long',
          original_length: 999,
        },
        {
          material_id: 'm-api',
          kind: 'api_response',
          source_ref: 'api:1',
          content: 'api content long',
        },
        {
          material_id: 'm-legacy',
          kind: 'legacy_case',
          source_ref: 'legacy:1',
          content: 'legacy content long',
        },
        {
          material_id: 'm-req',
          kind: 'requirement',
          source_ref: 'req:1',
          content: 'req content long',
        },
      ],
      { maxMaterialChars: 4, maxTotalChars: 10 },
    );
    expect(prepared.gaps.length).toBeGreaterThan(0);
    expect(prepared.gaps.map((gap) => gap.area)).toEqual(
      expect.arrayContaining(['design', 'code', 'environment', 'requirement']),
    );
    const ui = prepared.materials.find((item) => item.material_id === 'm-ui');
    expect(ui).toMatchObject({ truncated: true, original_length: expect.any(Number) });
    const runtime = prepared.materials.find((item) => item.material_id === 'm-runtime');
    expect(runtime?.original_length).toBe(999);
    const overLimit = prepareUntrustedMaterials(
      [{ material_id: 'm-zero', kind: 'note', source_ref: 'note:1', content: 'abc' }],
      { maxTotalChars: 0 },
    );
    expect(overLimit.materials[0]).toMatchObject({ content: '', truncated: true });
    expect(overLimit.gaps[0]).toMatchObject({ code: 'material_truncated' });
  });
});

describe('triage 将材料 gap 汇总到 Verdict.warnings', () => {
  it('归因成功时保留材料截断警告且不改变判定', async () => {
    const caseDef = failureCase();
    const run = failureRun();
    const verdict = judgeCase({ taskId: 'task-1', caseDefinition: caseDef, run });
    const adapter = fakeAdapter((request) => validResponse(request, [validAttribution()]));
    const outcome = await runTriage({
      taskId: 'task-1',
      caseDefinition: caseDef,
      run,
      verdict,
      adapter,
      untrustedMaterials: [
        {
          material_id: 'mat-1',
          kind: 'note',
          source_ref: 'log:run-1',
          content: '很长的日志内容需要被截断以便进入上下文',
        },
      ],
      materialLimits: { maxMaterialChars: 8, maxTotalChars: 8 },
    });
    expect(outcome.invoked).toBe(true);
    expect(outcome.error).toBeUndefined();
    expect(outcome.gaps).toHaveLength(1);
    expect(outcome.gaps?.[0]?.code).toBe('material_truncated');
    expect(outcome.warnings).toHaveLength(1);
    expect(outcome.warnings[0]).toMatch(/^material_truncated:gap-/);
    const applied = applyTriage(verdict, outcome);
    expect(applied.status).toBe(verdict.status);
    expect(applied.reason_code).toBe(verdict.reason_code);
    expect(applied.attribution?.category).toBe('product_defect');
    expect(applied.warnings).toEqual(expect.arrayContaining(outcome.warnings));
    expect(validateById('aitest/verdict@1', applied).errors).toEqual([]);
  });

  it('judgeCaseWithTriage 在自动化判定中带上材料截断警告', async () => {
    const adapter = new MockBrainAdapter({
      handler: (request) => ({
        response: validResponse(request, [validAttribution()]),
      }),
    });
    const result = await judgeCaseWithTriage({
      taskId: 'task-1',
      caseDefinition: failureCase(),
      run: failureRun(),
      adapter,
      untrustedMaterials: [
        {
          material_id: 'mat-2',
          kind: 'api_response',
          source_ref: 'response:run-1',
          content: '响应内容超长需要截断',
        },
      ],
      materialLimits: { maxMaterialChars: 4, maxTotalChars: 4 },
    });
    expect(result.verdict.status).toBe('fail');
    expect(result.verdict.warnings?.some((item) => item.startsWith('material_truncated:'))).toBe(
      true,
    );
    expect(validateById('aitest/verdict@1', result.verdict).errors).toEqual([]);
  });

  it('归因失败降级时同时保留 triage_failed 与材料警告', async () => {
    const caseDef = failureCase();
    const run = failureRun();
    const verdict = judgeCase({ taskId: 'task-1', caseDefinition: caseDef, run });
    const adapter = fakeAdapter(() => {
      throw new Error('budget exhausted');
    });
    const outcome = await runTriage({
      taskId: 'task-1',
      caseDefinition: caseDef,
      run,
      verdict,
      adapter,
      untrustedMaterials: [
        {
          material_id: 'mat-3',
          kind: 'note',
          source_ref: 'note:run-1',
          content: '需要截断的文本内容',
        },
      ],
      materialLimits: { maxMaterialChars: 2, maxTotalChars: 2 },
    });
    expect(outcome.warnings[0]).toBe('triage_failed');
    expect(outcome.warnings.some((item) => item.startsWith('material_truncated:'))).toBe(true);
    const applied = applyTriage(verdict, outcome);
    expect(applied.warnings).toEqual(expect.arrayContaining(outcome.warnings));
    expect(validateById('aitest/verdict@1', applied).errors).toEqual([]);
  });

  it('归因输出非法时同样保留材料警告', async () => {
    const caseDef = failureCase();
    const run = failureRun();
    const verdict = judgeCase({ taskId: 'task-1', caseDefinition: caseDef, run });
    const adapter = fakeAdapter((request) => ({
      ...validResponse(request, [validAttribution()]),
      output: null,
    }));
    const outcome = await runTriage({
      taskId: 'task-1',
      caseDefinition: caseDef,
      run,
      verdict,
      adapter,
      untrustedMaterials: [
        {
          material_id: 'mat-4',
          kind: 'note',
          source_ref: 'note:run-1',
          content: '需要截断的说明文字',
        },
      ],
      materialLimits: { maxMaterialChars: 1, maxTotalChars: 1 },
    });
    expect(outcome.warnings[0]).toBe('triage_failed');
    expect(outcome.warnings).toHaveLength(2);
    expect(outcome.warnings[1]).toMatch(/^material_truncated:/);
  });

  it('pass/unverified 判定也带材料截断警告且不触发 Brain', async () => {
    const passCase: FailureCase = {
      ...failureCase(),
      id: 'tc-pass',
      title: '通过用例',
    };
    const passRun = makeRunResult({
      status: 'passed',
      steps: [
        makeStepResult({
          id: 'check',
          action: 'expect_visible',
          status: 'passed',
          assertions: [makeAssertion({ kind: 'visible', passed: true })],
        }),
      ],
    });
    const adapter = fakeAdapter(() => {
      throw new Error('pass 不应调用 Brain');
    });
    const passResult = await judgeCaseWithTriage({
      taskId: 'task-1',
      caseDefinition: passCase,
      run: passRun,
      adapter,
      untrustedMaterials: [
        {
          material_id: 'mat-pass',
          kind: 'note',
          source_ref: 'note:pass',
          content: '超长材料内容需要截断',
        },
      ],
      materialLimits: { maxMaterialChars: 2, maxTotalChars: 2 },
    });
    expect(passResult.verdict.status).toBe('pass');
    expect(passResult.triage.invoked).toBe(false);
    expect(
      passResult.verdict.warnings?.some((item) => item.startsWith('material_truncated:')),
    ).toBe(true);
    expect(validateById('aitest/verdict@1', passResult.verdict).errors).toEqual([]);

    const unverifiedRun = makeRunResult({
      status: 'passed',
      steps: [
        makeStepResult({
          id: 'check',
          action: 'expect_visible',
          status: 'passed',
        }),
      ],
    });
    const unverifiedResult = await judgeCaseWithTriage({
      taskId: 'task-1',
      caseDefinition: passCase,
      run: unverifiedRun,
      adapter,
      untrustedMaterials: [
        {
          material_id: 'mat-unverified',
          kind: 'note',
          source_ref: 'note:unverified',
          content: '另一段超长材料内容',
        },
      ],
      materialLimits: { maxMaterialChars: 1, maxTotalChars: 1 },
    });
    expect(unverifiedResult.verdict.status).toBe('unverified');
    expect(
      unverifiedResult.verdict.warnings?.some((item) => item.startsWith('material_truncated:')),
    ).toBe(true);
    expect(validateById('aitest/verdict@1', unverifiedResult.verdict).errors).toEqual([]);
  });

  it('非 fail/blocked 判定不触发 triage 也不改写警告', async () => {
    const caseDef = failureCase();
    const run = failureRun();
    const verdict: Verdict = {
      ...judgeCase({ taskId: 'task-1', caseDefinition: caseDef, run }),
      status: 'pass',
      reason_code: 'all_expected_items_verified',
    };
    const outcome = await runTriage({
      taskId: 'task-1',
      caseDefinition: caseDef,
      run,
      verdict,
      adapter: fakeAdapter(() => {
        throw new Error('should not be called');
      }),
      untrustedMaterials: [
        { material_id: 'm', kind: 'note', source_ref: 'note:1', content: 'x' },
      ],
      materialLimits: { maxMaterialChars: 0, maxTotalChars: 0 },
    });
    expect(outcome.invoked).toBe(false);
    expect(outcome.warnings).toEqual([]);
    expect(applyTriage(verdict, outcome).warnings).toBe(verdict.warnings);
  });
});
