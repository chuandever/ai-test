import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import YAML from 'yaml';

import { createHash } from 'node:crypto';
import {
  createEvidenceResolver,
  evaluateEvidenceGate,
  isPlaceholderValue,
  normalizeMinCompleteness,
  type EvidencePlanItem,
  type JudgeCase,
  type JudgeExpectedItem,
} from '../../../src/judge/evidenceGate.js';
import { makeAssertion, makeRunResult, makeStepResult } from '../../helpers-v1.js';
import { cleanup, tempDir } from '../../helpers.js';
import type { EvidenceType, TestCaseV1 } from '../../../src/contracts/types.js';

function evidenceItem(
  overrides: Partial<EvidencePlanItem> & { evidence_id: string; type: EvidenceType; step_id: string },
): EvidencePlanItem {
  return { purpose: '取证', required: true, ...overrides };
}

function machineItem(
  overrides: Partial<JudgeExpectedItem> & { id: string },
): JudgeExpectedItem {
  return { description: '预期', criterion: 'machine', ...overrides };
}

function manualItem(
  overrides: Partial<JudgeExpectedItem> & { id: string },
): JudgeExpectedItem {
  return { description: '人工预期', criterion: 'manual', ...overrides };
}

function makeCase(overrides: Partial<JudgeCase> & { id: string }): JudgeCase & { id: string } {
  return {
    expected_items: [],
    evidence_plan: { items: [], min_completeness: 0.95 },
    steps: [],
    ...overrides,
  };
}

function writeFile(root: string, relative: string, content: string | Buffer): string {
  const file = path.join(root, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  return file;
}

describe('evidence_gate@1 公式与示例', () => {
  it('契约示例：counted=3/present=2/completeness=0.6667/blocked，ei-1 verified、ei-2 unverified', () => {
    const root = tempDir('aitest-gate-');
    try {
      const example = YAML.parse(
        fs.readFileSync(path.resolve('examples/test-case.example.yaml'), 'utf8'),
      ) as TestCaseV1;
      writeFile(root, 'runs/run-1/screenshots/step-check-url.png', Buffer.from([0x89, 0x50, 0x4e, 0x47]));
      const run = makeRunResult({
        run_id: 'run-1',
        status: 'blocked',
        steps: [
          makeStepResult({
            index: 1,
            id: 'check-url',
            action: 'expect_url',
            assertions: [
              makeAssertion({
                kind: 'urlContains',
                expected: '/login',
                actual: 'http://127.0.0.1:4173/login',
                passed: true,
              }),
            ],
            readback: { url: 'http://127.0.0.1:4173/login' },
            evidence: [
              {
                kind: 'screenshot',
                path: 'runs/run-1/screenshots/step-check-url.png',
                captured_at: '2026-12-25T05:46:30.000Z',
              },
            ],
          }),
          makeStepResult({
            index: 2,
            id: 'check-list-hidden',
            action: 'expect_count',
            status: 'blocked',
            error: {
              code: 'PAGE_UNAVAILABLE',
              category: 'environment',
              reason_code: 'page_unavailable',
              message: '页面加载超时',
            },
          }),
        ],
        blockers: [
          {
            step_id: 'check-list-hidden',
            code: 'PAGE_UNAVAILABLE',
            category: 'environment',
            reason_code: 'page_unavailable',
            message: '页面加载超时',
          },
        ],
      });
      const evaluation = evaluateEvidenceGate({
        caseDefinition: example,
        run,
        projectDir: root,
      });
      expect(evaluation.result).toEqual({
        formula_version: 'evidence_gate@1',
        required: 3,
        present: 2,
        completeness: 0.6667,
        passed: false,
        gaps: ['missing:ev-2:dom'],
      });
      expect(evaluation.counted_ids).toEqual(['ev-1', 'ev-2', 'ev-3']);
      expect(evaluation.present_ids.sort()).toEqual(['ev-1', 'ev-3']);
      expect(evaluation.missing_ids).toEqual(['ev-2']);
      expect(evaluation.expected_items).toMatchObject([
        {
          expected_item_id: 'ei-1',
          status: 'verified',
          criterion: 'machine',
          step_ids: ['check-url'],
        },
        {
          expected_item_id: 'ei-2',
          status: 'unverified',
          criterion: 'machine',
          step_ids: ['check-list-hidden'],
        },
      ]);
      expect(evaluation.expected_items[0]?.assertions).toHaveLength(1);
      expect(evaluation.expected_items[0]?.evidence_refs).toEqual([
        'runs/run-1/screenshots/step-check-url.png',
      ]);
      expect(evaluation.summary).toEqual({ total: 2, verified: 1, failed: 0, unverified: 1 });
    } finally {
      cleanup(root);
    }
  });

  it('通过时 required=false 不计入分母；失败/阻塞时计入', () => {
    const caseDef = makeCase({
      id: 'tc-1',
      expected_items: [machineItem({ id: 'ei-1' })],
      evidence_plan: {
        items: [
          evidenceItem({ evidence_id: 'ev-1', type: 'dom', step_id: 'check', expected_item_ids: ['ei-1'] }),
          evidenceItem({
            evidence_id: 'ev-2',
            type: 'dom',
            step_id: 'check',
            expected_item_ids: ['ei-1'],
            required: false,
          }),
        ],
      },
      steps: [{ id: 'check', action: 'expect_visible', covers: ['ei-1'] }],
    });
    const passedStep = makeStepResult({
      id: 'check',
      action: 'expect_visible',
      assertions: [makeAssertion({ kind: 'visible' })],
      readback: { visible: true },
    });
    const passedRun = makeRunResult({ status: 'passed', steps: [passedStep] });
    const passedGate = evaluateEvidenceGate({ caseDefinition: caseDef, run: passedRun });
    expect(passedGate.counted_ids).toEqual(['ev-1']);
    expect(passedGate.result.required).toBe(1);
    expect(passedGate.result.present).toBe(1);
    expect(passedGate.result.passed).toBe(true);

    const blockedStep = makeStepResult({
      id: 'check',
      action: 'expect_visible',
      assertions: [makeAssertion({ kind: 'visible' })],
      readback: { visible: true },
    });
    const failedRun = makeRunResult({
      status: 'failed',
      steps: [blockedStep],
      blockers: [
        { step_id: 'check', code: 'FAILED', category: 'environment', message: '失败' },
      ],
    });
    const failedGate = evaluateEvidenceGate({ caseDefinition: caseDef, run: failedRun });
    expect(failedGate.counted_ids).toEqual(['ev-1', 'ev-2']);
    expect(failedGate.result.required).toBe(2);
    expect(failedGate.result.present).toBe(2);
    expect(failedGate.result.passed).toBe(true);
  });

  it('completeness 展示四舍五入到 4 位，比较使用精确分数', () => {
    const caseDef = makeCase({
      id: 'tc-fraction',
      expected_items: [machineItem({ id: 'ei-1' })],
      evidence_plan: {
        items: [
          evidenceItem({ evidence_id: 'ev-1', type: 'dom', step_id: 'check', expected_item_ids: ['ei-1'] }),
          evidenceItem({ evidence_id: 'ev-2', type: 'dom', step_id: 'missing-step', expected_item_ids: ['ei-1'] }),
          evidenceItem({ evidence_id: 'ev-3', type: 'dom', step_id: 'missing-step', expected_item_ids: ['ei-1'] }),
        ],
      },
      steps: [{ id: 'check', action: 'expect_visible', covers: ['ei-1'] }],
    });
    const run = makeRunResult({
      status: 'passed',
      steps: [
        makeStepResult({
          id: 'check',
          action: 'expect_visible',
          assertions: [makeAssertion({ kind: 'visible' })],
          readback: { visible: true },
        }),
      ],
    });
    const atBoundary = evaluateEvidenceGate({ caseDefinition: caseDef, run, minCompleteness: 0.3333 });
    expect(atBoundary.result.completeness).toBe(0.3333);
    expect(atBoundary.result.passed).toBe(true);
    const below = evaluateEvidenceGate({ caseDefinition: caseDef, run, minCompleteness: 0.3334 });
    expect(below.result.passed).toBe(false);

    const twoThirdsCase = makeCase({
      id: 'tc-two-thirds',
      expected_items: [machineItem({ id: 'ei-1' })],
      evidence_plan: {
        items: [
          evidenceItem({ evidence_id: 'ev-1', type: 'dom', step_id: 'check', expected_item_ids: ['ei-1'] }),
          evidenceItem({ evidence_id: 'ev-2', type: 'dom', step_id: 'missing-step', expected_item_ids: ['ei-1'] }),
          evidenceItem({ evidence_id: 'ev-3', type: 'dom', step_id: 'missing-step', expected_item_ids: ['ei-1'] }),
        ],
      },
      steps: [{ id: 'check', action: 'expect_visible', covers: ['ei-1'] }],
    });
    const twoPresent = evaluateEvidenceGate({
      caseDefinition: {
        ...twoThirdsCase,
        evidence_plan: {
          items: [
            evidenceItem({ evidence_id: 'ev-1', type: 'dom', step_id: 'check', expected_item_ids: ['ei-1'] }),
            evidenceItem({ evidence_id: 'ev-2', type: 'dom', step_id: 'check', expected_item_ids: ['ei-1'] }),
            evidenceItem({ evidence_id: 'ev-3', type: 'dom', step_id: 'missing-step', expected_item_ids: ['ei-1'] }),
          ],
        },
      },
      run,
      minCompleteness: 0.6666,
    });
    expect(twoPresent.result.completeness).toBe(0.6667);
    expect(twoPresent.result.present).toBe(2);
    expect(twoPresent.result.passed).toBe(true);
    const twoPresentStrict = evaluateEvidenceGate({
      caseDefinition: {
        ...twoThirdsCase,
        evidence_plan: {
          items: [
            evidenceItem({ evidence_id: 'ev-1', type: 'dom', step_id: 'check', expected_item_ids: ['ei-1'] }),
            evidenceItem({ evidence_id: 'ev-2', type: 'dom', step_id: 'check', expected_item_ids: ['ei-1'] }),
            evidenceItem({ evidence_id: 'ev-3', type: 'dom', step_id: 'missing-step', expected_item_ids: ['ei-1'] }),
          ],
        },
      },
      run,
      minCompleteness: 0.6667,
    });
    expect(twoPresentStrict.result.passed).toBe(false);
  });

  it('min_completeness 缺省 0.95，非法值回退默认', () => {
    expect(normalizeMinCompleteness(undefined)).toBe(0.95);
    expect(normalizeMinCompleteness(Number.NaN)).toBe(0.95);
    expect(normalizeMinCompleteness(-0.1)).toBe(0.95);
    expect(normalizeMinCompleteness(1.1)).toBe(0.95);
    expect(normalizeMinCompleteness(0)).toBe(0);
    const caseDef = makeCase({
      id: 'tc-min',
      expected_items: [machineItem({ id: 'ei-1' })],
      evidence_plan: {
        items: [
          { evidence_id: 'ev-1', type: 'dom', step_id: 'check', expected_item_ids: ['ei-1'], purpose: 'p', required: true },
          { evidence_id: 'ev-2', type: 'dom', step_id: 'missing', expected_item_ids: ['ei-1'], purpose: 'p', required: true },
        ],
      },
      steps: [{ id: 'check', action: 'expect_visible', covers: ['ei-1'] }],
    });
    const run = makeRunResult({
      status: 'passed',
      steps: [
        makeStepResult({
          id: 'check',
          action: 'expect_visible',
          assertions: [makeAssertion({ kind: 'visible' })],
          readback: { visible: true },
        }),
      ],
    });
    const gate = evaluateEvidenceGate({ caseDefinition: caseDef, run });
    expect(gate.result.completeness).toBe(0.5);
    expect(gate.result.passed).toBe(false);
  });
});

describe('绑定规则', () => {
  it('counted 项无绑定目标时记 no_expected_item，即使证据齐全也不通过', () => {
    const caseDef = makeCase({
      id: 'tc-bind-1',
      expected_items: [machineItem({ id: 'ei-1' })],
      evidence_plan: {
        items: [
          evidenceItem({ evidence_id: 'ev-1', type: 'dom', step_id: 'check', expected_item_ids: ['ei-1'] }),
          evidenceItem({ evidence_id: 'ev-orphan', type: 'dom', step_id: 'no-covers' }),
        ],
      },
      steps: [
        { id: 'check', action: 'expect_visible', covers: ['ei-1'] },
        { id: 'no-covers', action: 'expect_visible' },
      ],
    });
    const run = makeRunResult({
      status: 'passed',
      steps: [
        makeStepResult({
          id: 'check',
          action: 'expect_visible',
          assertions: [makeAssertion({ kind: 'visible' })],
          readback: { visible: true },
        }),
        makeStepResult({
          id: 'no-covers',
          action: 'expect_visible',
          assertions: [makeAssertion({ kind: 'visible' })],
          readback: { visible: true },
        }),
      ],
    });
    const gate = evaluateEvidenceGate({ caseDefinition: caseDef, run });
    expect(gate.result.required).toBe(2);
    expect(gate.result.present).toBe(2);
    expect(gate.result.completeness).toBe(1);
    expect(gate.result.passed).toBe(false);
    expect(gate.result.gaps).toEqual(['binding:ev-orphan:no_expected_item']);
    expect(gate.binding_errors).toEqual(['binding:ev-orphan:no_expected_item']);
  });

  it('只绑定未知预期项时记 no_expected_item', () => {
    const caseDef = makeCase({
      id: 'tc-bind-unknown',
      expected_items: [machineItem({ id: 'ei-1' })],
      evidence_plan: {
        items: [
          evidenceItem({ evidence_id: 'ev-1', type: 'dom', step_id: 'check', expected_item_ids: ['ei-1'] }),
          evidenceItem({ evidence_id: 'ev-unknown', type: 'dom', step_id: 'no-covers', expected_item_ids: ['ei-404'] }),
        ],
      },
      steps: [
        { id: 'check', action: 'expect_visible', covers: ['ei-1'] },
        { id: 'no-covers', action: 'expect_visible' },
      ],
    });
    const run = makeRunResult({
      status: 'passed',
      steps: [
        makeStepResult({
          id: 'check',
          action: 'expect_visible',
          assertions: [makeAssertion({ kind: 'visible' })],
          readback: { visible: true },
        }),
        makeStepResult({
          id: 'no-covers',
          action: 'expect_visible',
          assertions: [makeAssertion({ kind: 'visible' })],
          readback: { visible: true },
        }),
      ],
    });
    const gate = evaluateEvidenceGate({ caseDefinition: caseDef, run });
    expect(gate.result.gaps).toEqual(['binding:ev-unknown:no_expected_item']);
    expect(gate.result.passed).toBe(false);
  });

  it('machine 预期项没有 counted 项绑定时报 no_evidence_item', () => {
    const caseDef = makeCase({
      id: 'tc-bind-2',
      expected_items: [machineItem({ id: 'ei-1' }), machineItem({ id: 'ei-orphan' })],
      evidence_plan: {
        items: [
          evidenceItem({ evidence_id: 'ev-1', type: 'dom', step_id: 'check', expected_item_ids: ['ei-1'] }),
        ],
      },
      steps: [
        { id: 'check', action: 'expect_visible', covers: ['ei-1'] },
        { id: 'check-orphan', action: 'expect_visible', covers: ['ei-orphan'] },
      ],
    });
    const run = makeRunResult({
      status: 'passed',
      steps: [
        makeStepResult({
          id: 'check',
          action: 'expect_visible',
          assertions: [makeAssertion({ kind: 'visible' })],
          readback: { visible: true },
        }),
        makeStepResult({
          id: 'check-orphan',
          action: 'expect_visible',
          assertions: [makeAssertion({ kind: 'visible' })],
          readback: { visible: true },
        }),
      ],
    });
    const gate = evaluateEvidenceGate({ caseDefinition: caseDef, run });
    expect(gate.result.gaps).toEqual(['binding:ei-orphan:no_evidence_item']);
    expect(gate.result.passed).toBe(false);
    const orphan = gate.expected_items.find((item) => item.expected_item_id === 'ei-orphan');
    expect(orphan?.status).toBe('unverified');
    expect(orphan?.reason_code).toBe('no_evidence_item');
  });

  it('条件证据在 passed 时不计入，导致 machine 项无绑定；失败时计入可解除', () => {
    const caseDef = makeCase({
      id: 'tc-conditional',
      expected_items: [machineItem({ id: 'ei-1' })],
      evidence_plan: {
        items: [
          evidenceItem({
            evidence_id: 'ev-1',
            type: 'dom',
            step_id: 'check',
            expected_item_ids: ['ei-1'],
            required: false,
          }),
        ],
      },
      steps: [{ id: 'check', action: 'expect_visible', covers: ['ei-1'] }],
    });
    const step = makeStepResult({
      id: 'check',
      action: 'expect_visible',
      assertions: [makeAssertion({ kind: 'visible' })],
      readback: { visible: true },
    });
    const passedGate = evaluateEvidenceGate({
      caseDefinition: caseDef,
      run: makeRunResult({ status: 'passed', steps: [step] }),
    });
    expect(passedGate.result.gaps).toContain('binding:ei-1:no_evidence_item');
    expect(passedGate.result.required).toBe(0);
    expect(passedGate.result.passed).toBe(false);

    const failedGate = evaluateEvidenceGate({
      caseDefinition: caseDef,
      run: makeRunResult({ status: 'failed', steps: [step] }),
    });
    expect(failedGate.result.required).toBe(1);
    expect(failedGate.result.present).toBe(1);
    expect(failedGate.result.gaps).toEqual([]);
    expect(failedGate.result.passed).toBe(true);
  });

  it('无 evidence_plan 时 machine 预期项报 no_evidence_item；无预期项时门禁通过', () => {
    const withoutPlan = makeCase({
      id: 'tc-no-plan',
      expected_items: [machineItem({ id: 'ei-1' })],
      evidence_plan: undefined,
      steps: [{ id: 'check', action: 'expect_visible', covers: ['ei-1'] }],
    });
    const run = makeRunResult({
      status: 'passed',
      steps: [
        makeStepResult({
          id: 'check',
          action: 'expect_visible',
          assertions: [makeAssertion({ kind: 'visible' })],
          readback: { visible: true },
        }),
      ],
    });
    const gate = evaluateEvidenceGate({ caseDefinition: withoutPlan, run });
    expect(gate.result.required).toBe(0);
    expect(gate.result.completeness).toBe(1);
    expect(gate.result.gaps).toEqual(['binding:ei-1:no_evidence_item']);
    expect(gate.result.passed).toBe(false);

    const emptyCase = makeCase({ id: 'tc-empty', expected_items: [], evidence_plan: undefined });
    const emptyGate = evaluateEvidenceGate({
      caseDefinition: emptyCase,
      run: makeRunResult({ status: 'passed', steps: [] }),
    });
    expect(emptyGate.result).toEqual({
      formula_version: 'evidence_gate@1',
      required: 0,
      present: 0,
      completeness: 1,
      passed: true,
      gaps: [],
    });
  });
});

describe('存在判定与类型', () => {
  it('dom 与 data：断言/回读为空或全脱敏占位不计 present', () => {
    const caseDef = makeCase({
      id: 'tc-placeholder',
      expected_items: [machineItem({ id: 'ei-1' })],
      evidence_plan: {
        items: [
          evidenceItem({ evidence_id: 'ev-dom', type: 'dom', step_id: 'check', expected_item_ids: ['ei-1'] }),
          evidenceItem({ evidence_id: 'ev-data', type: 'data', step_id: 'check', expected_item_ids: ['ei-1'] }),
        ],
      },
      steps: [{ id: 'check', action: 'expect_visible', covers: ['ei-1'] }],
    });
    const maskedRun = makeRunResult({
      status: 'passed',
      steps: [
        makeStepResult({
          id: 'check',
          action: 'expect_visible',
          assertions: [makeAssertion({ kind: 'visible', actual: '***' })],
          readback: { text: '***' },
        }),
      ],
    });
    const maskedGate = evaluateEvidenceGate({ caseDefinition: caseDef, run: maskedRun });
    expect(maskedGate.result.present).toBe(0);
    expect(maskedGate.result.gaps).toEqual([
      'missing:ev-dom:dom',
      'missing:ev-data:data',
    ]);

    const emptyReadbackRun = makeRunResult({
      status: 'passed',
      steps: [
        makeStepResult({
          id: 'check',
          action: 'expect_visible',
          assertions: [makeAssertion({ kind: 'visible', actual: '' })],
          readback: {},
        }),
      ],
    });
    const emptyGate = evaluateEvidenceGate({ caseDefinition: caseDef, run: emptyReadbackRun });
    expect(emptyGate.result.present).toBe(0);

    const failedStepNoObservation = makeRunResult({
      status: 'passed',
      steps: [
        makeStepResult({
          id: 'check',
          action: 'expect_visible',
          status: 'failed',
          assertions: [],
          readback: undefined,
        }),
      ],
    });
    expect(
      evaluateEvidenceGate({ caseDefinition: caseDef, run: failedStepNoObservation }).result.present,
    ).toBe(0);
  });

  it('screenshot/file：文件存在、空文件、占位文本与 sha256 校验', () => {
    const root = tempDir('aitest-files-');
    try {
      const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]);
      writeFile(root, 'run/shot.png', png);
      writeFile(root, 'run/empty.png', Buffer.alloc(0));
      writeFile(root, 'run/placeholder.txt', '***');
      writeFile(root, 'run/real.txt', 'actual-content');
      const sha = createHash('sha256').update(png).digest('hex');
      const caseDef = makeCase({
        id: 'tc-files',
        expected_items: [machineItem({ id: 'ei-1' })],
        evidence_plan: {
          items: [
            evidenceItem({ evidence_id: 'ev-shot', type: 'screenshot', step_id: 'shot', expected_item_ids: ['ei-1'], required: false }),
            evidenceItem({ evidence_id: 'ev-file', type: 'file', step_id: 'file', expected_item_ids: ['ei-1'], required: false }),
          ],
        },
        steps: [
          { id: 'shot', action: 'screenshot', covers: ['ei-1'] },
          { id: 'file', action: 'download', covers: ['ei-1'] },
        ],
      });
      const run = makeRunResult({
        status: 'failed',
        steps: [
          makeStepResult({
            id: 'shot',
            action: 'screenshot',
            evidence: [{ kind: 'screenshot', path: 'run/shot.png', captured_at: '2026-12-25T05:46:00.000Z', sha256: sha } as never],
          }),
          makeStepResult({
            id: 'file',
            action: 'download',
            evidence: [{ kind: 'file', path: 'run/real.txt', captured_at: '2026-12-25T05:46:00.000Z' }],
          }),
        ],
      });
      const okGate = evaluateEvidenceGate({ caseDefinition: caseDef, run, projectDir: root });
      expect(okGate.result.required).toBe(2);
      expect(okGate.result.present).toBe(2);
      expect(okGate.result.gaps).toEqual([]);

      const badFilesRun = makeRunResult({
        status: 'failed',
        steps: [
          makeStepResult({
            id: 'shot',
            action: 'screenshot',
            evidence: [
              { kind: 'screenshot', path: 'run/missing.png', captured_at: '2026-12-25T05:46:00.000Z' },
            ],
          }),
          makeStepResult({
            id: 'file',
            action: 'download',
            evidence: [
              { kind: 'file', path: 'run/empty.png', captured_at: '2026-12-25T05:46:00.000Z' },
            ],
          }),
        ],
      });
      const badGate = evaluateEvidenceGate({ caseDefinition: caseDef, run: badFilesRun, projectDir: root });
      expect(badGate.result.present).toBe(0);

      const placeholderRun = makeRunResult({
        status: 'failed',
        steps: [
          makeStepResult({
            id: 'shot',
            action: 'screenshot',
            evidence: [{ kind: 'screenshot', path: 'run/placeholder.txt', captured_at: '2026-12-25T05:46:00.000Z' }],
          }),
          makeStepResult({
            id: 'file',
            action: 'download',
            evidence: [{ kind: 'file', path: 'run/shot.png', captured_at: '2026-12-25T05:46:00.000Z', sha256: 'deadbeef' } as never],
          }),
        ],
      });
      const placeholderGate = evaluateEvidenceGate({
        caseDefinition: caseDef,
        run: placeholderRun,
        projectDir: root,
      });
      expect(placeholderGate.result.present).toBe(0);
    } finally {
      cleanup(root);
    }
  });

  it('api：断言/回读、http 证据引用与 network.jsonl 均可作为响应引用', () => {
    const root = tempDir('aitest-api-');
    try {
      writeFile(root, 'run/network.jsonl', '{"status":200}\n');
      writeFile(root, 'run/network-empty.jsonl', '');
      writeFile(root, 'run/http-ref.json', '{"ok":true}');
      const caseDef = makeCase({
        id: 'tc-api',
        expected_items: [machineItem({ id: 'ei-1' })],
        evidence_plan: {
          items: [
            evidenceItem({ evidence_id: 'ev-1', type: 'api', step_id: 'api', expected_item_ids: ['ei-1'] }),
          ],
        },
        steps: [{ id: 'api', action: 'http_get', covers: ['ei-1'] }],
      });
      const assertionGate = evaluateEvidenceGate({
        caseDefinition: caseDef,
        run: makeRunResult({
          status: 'passed',
          steps: [
            makeStepResult({
              id: 'api',
              action: 'http_get',
              assertions: [makeAssertion({ kind: 'statusEquals', actual: '200' })],
              readback: { status: 200 },
            }),
          ],
        }),
        projectDir: root,
      });
      expect(assertionGate.result.present).toBe(1);

      const httpRefGate = evaluateEvidenceGate({
        caseDefinition: caseDef,
        run: makeRunResult({
          status: 'passed',
          steps: [
            makeStepResult({
              id: 'api',
              action: 'http_get',
              evidence: [{ kind: 'http', path: 'run/http-ref.json', captured_at: '2026-12-25T05:46:00.000Z' }],
            }),
          ],
        }),
        projectDir: root,
      });
      expect(httpRefGate.result.present).toBe(1);

      const networkGate = evaluateEvidenceGate({
        caseDefinition: caseDef,
        run: makeRunResult({
          status: 'passed',
          network_file: 'run/network.jsonl',
          steps: [makeStepResult({ id: 'api', action: 'http_get' })],
        }),
        projectDir: root,
      });
      expect(networkGate.result.present).toBe(1);

      const emptyNetworkGate = evaluateEvidenceGate({
        caseDefinition: caseDef,
        run: makeRunResult({
          status: 'passed',
          network_file: 'run/network-empty.jsonl',
          steps: [makeStepResult({ id: 'api', action: 'http_get' })],
        }),
        projectDir: root,
      });
      expect(emptyNetworkGate.result.present).toBe(0);

      const nonApiGate = evaluateEvidenceGate({
        caseDefinition: {
          ...caseDef,
          evidence_plan: {
            items: [
              evidenceItem({ evidence_id: 'ev-1', type: 'api', step_id: 'click', expected_item_ids: ['ei-1'] }),
            ],
          },
        },
        run: makeRunResult({
          status: 'passed',
          network_file: 'run/network.jsonl',
          steps: [makeStepResult({ id: 'click', action: 'click' })],
        }),
        projectDir: root,
      });
      expect(nonApiGate.result.present).toBe(0);
    } finally {
      cleanup(root);
    }
  });

  it('api 与 data 证据按步骤来源类型收敛，非对应动作的观测不得顶包', () => {
    const apiCase = makeCase({
      id: 'tc-api-scope',
      expected_items: [machineItem({ id: 'ei-1' })],
      evidence_plan: {
        items: [
          evidenceItem({ evidence_id: 'ev-api', type: 'api', step_id: 'click', expected_item_ids: ['ei-1'] }),
        ],
      },
      steps: [{ id: 'click', action: 'click', covers: ['ei-1'] }],
    });
    const domClickGate = evaluateEvidenceGate({
      caseDefinition: apiCase,
      run: makeRunResult({
        status: 'passed',
        steps: [
          makeStepResult({
            id: 'click',
            action: 'click',
            assertions: [makeAssertion({ kind: 'visible', actual: 'done' })],
            readback: { text: 'done' },
          }),
        ],
      }),
    });
    expect(domClickGate.result.present).toBe(0);
    expect(domClickGate.result.passed).toBe(false);
    expect(domClickGate.result.gaps).toEqual(['missing:ev-api:api']);

    const dataCase = makeCase({
      id: 'tc-data-scope',
      expected_items: [machineItem({ id: 'ei-1' })],
      evidence_plan: {
        items: [
          evidenceItem({ evidence_id: 'ev-data', type: 'data', step_id: 'check', expected_item_ids: ['ei-1'] }),
        ],
      },
      steps: [{ id: 'check', action: 'expect_visible', covers: ['ei-1'] }],
    });
    const domObservationGate = evaluateEvidenceGate({
      caseDefinition: dataCase,
      run: makeRunResult({
        status: 'passed',
        steps: [
          makeStepResult({
            id: 'check',
            action: 'expect_visible',
            assertions: [makeAssertion({ kind: 'visible', actual: 'true' })],
            readback: { visible: true },
          }),
        ],
      }),
    });
    expect(domObservationGate.result.present).toBe(0);

    const dataActionGate = evaluateEvidenceGate({
      caseDefinition: {
        ...dataCase,
        evidence_plan: {
          items: [
            evidenceItem({ evidence_id: 'ev-data', type: 'data', step_id: 'rows', expected_item_ids: ['ei-1'] }),
          ],
        },
        steps: [{ id: 'rows', action: 'assert_data_distinct', covers: ['ei-1'] }],
      },
      run: makeRunResult({
        status: 'passed',
        steps: [
          makeStepResult({
            id: 'rows',
            action: 'assert_data_distinct',
            assertions: [makeAssertion({ kind: 'dataDistinct', actual: '3 个' })],
            readback: { distinct_count: 3 },
          }),
        ],
      }),
    });
    expect(dataActionGate.result.present).toBe(1);
  });

  it('manual：有效人工确认计 present；缺失时记 missing 且预期项 unverified；覆盖步骤失败判 failed', () => {
    const validManual = manualItem({
      id: 'ei-m',
      manual_evidence: {
        confirmed_by: '审阅人',
        confirmed_at: '2026-12-25T06:00:00.000Z',
      },
    });
    const caseDef = makeCase({
      id: 'tc-manual',
      expected_items: [validManual],
      evidence_plan: {
        items: [
          evidenceItem({ evidence_id: 'ev-m', type: 'manual', step_id: 'check', expected_item_ids: ['ei-m'] }),
        ],
      },
      steps: [{ id: 'check', action: 'expect_text', covers: ['ei-m'] }],
    });
    const passedStep = makeStepResult({ id: 'check', action: 'expect_text' });
    const validGate = evaluateEvidenceGate({
      caseDefinition: caseDef,
      run: makeRunResult({ status: 'passed', steps: [passedStep] }),
    });
    expect(validGate.result.present).toBe(1);
    expect(validGate.expected_items[0]?.status).toBe('verified');

    const missingCase = makeCase({
      ...caseDef,
      expected_items: [manualItem({ id: 'ei-m' })],
    });
    const missingGate = evaluateEvidenceGate({
      caseDefinition: missingCase,
      run: makeRunResult({ status: 'passed', steps: [passedStep] }),
    });
    expect(missingGate.result.present).toBe(0);
    expect(missingGate.result.gaps).toEqual(['missing:ev-m:manual']);
    expect(missingGate.expected_items[0]).toMatchObject({
      status: 'unverified',
      reason_code: 'expected_item_manual_missing',
    });

    const failedStepGate = evaluateEvidenceGate({
      caseDefinition: caseDef,
      run: makeRunResult({
        status: 'failed',
        steps: [makeStepResult({ id: 'check', action: 'expect_text', status: 'failed' })],
      }),
    });
    expect(failedStepGate.expected_items[0]?.status).toBe('failed');
    expect(failedStepGate.expected_items[0]?.reason_code).toBe('step_failed');

    const failedAssertionGate = evaluateEvidenceGate({
      caseDefinition: caseDef,
      run: makeRunResult({
        status: 'failed',
        steps: [
          makeStepResult({
            id: 'check',
            action: 'expect_text',
            assertions: [makeAssertion({ kind: 'text', passed: false, actual: '实际文本' })],
          }),
        ],
      }),
    });
    expect(failedAssertionGate.expected_items[0]?.status).toBe('failed');
    expect(failedAssertionGate.expected_items[0]?.reason_code).toBe('assertion_failed');
  });

  it('resolver 抛错按缺失处理', () => {
    const caseDef = makeCase({
      id: 'tc-resolver',
      expected_items: [machineItem({ id: 'ei-1' })],
      evidence_plan: {
        items: [
          evidenceItem({
            evidence_id: 'ev-shot',
            type: 'screenshot',
            step_id: 'shot',
            expected_item_ids: ['ei-1'],
          }),
        ],
      },
      steps: [{ id: 'shot', action: 'screenshot', covers: ['ei-1'] }],
    });
    const gate = evaluateEvidenceGate({
      caseDefinition: caseDef,
      run: makeRunResult({
        status: 'passed',
        steps: [
          makeStepResult({
            id: 'shot',
            action: 'screenshot',
            evidence: [{ kind: 'screenshot', path: 'x.png', captured_at: '2026-12-25T05:46:00.000Z' }],
          }),
        ],
      }),
      resolver: {
        inspect() {
          throw new Error('io error');
        },
      },
    });
    expect(gate.result.present).toBe(0);
  });
});

describe('预期项状态与占位判定', () => {
  it('断言失败判 failed，步骤失败但断言通过判 step_failed', () => {
    const caseDef = makeCase({
      id: 'tc-fail',
      expected_items: [machineItem({ id: 'ei-1' }), machineItem({ id: 'ei-2' })],
      evidence_plan: {
        items: [
          evidenceItem({ evidence_id: 'ev-1', type: 'dom', step_id: 's1', expected_item_ids: ['ei-1'] }),
          evidenceItem({ evidence_id: 'ev-2', type: 'dom', step_id: 's2', expected_item_ids: ['ei-2'] }),
        ],
      },
      steps: [
        { id: 's1', action: 'expect_visible', covers: ['ei-1'] },
        { id: 's2', action: 'expect_visible', covers: ['ei-2'] },
      ],
    });
    const run = makeRunResult({
      status: 'failed',
      steps: [
        makeStepResult({
          id: 's1',
          action: 'expect_visible',
          status: 'failed',
          assertions: [makeAssertion({ kind: 'visible', passed: false, actual: 'false' })],
        }),
        makeStepResult({
          id: 's2',
          action: 'expect_visible',
          status: 'failed',
          assertions: [makeAssertion({ kind: 'visible', passed: true, actual: 'true' })],
        }),
      ],
    });
    const gate = evaluateEvidenceGate({ caseDefinition: caseDef, run });
    expect(gate.expected_items[0]).toMatchObject({ status: 'failed', reason_code: 'assertion_failed' });
    expect(gate.expected_items[1]).toMatchObject({ status: 'failed', reason_code: 'step_failed' });
  });

  it('未被断言覆盖、绑定证据缺失分别给出 unverified 原因', () => {
    const uncoveredCase = makeCase({
      id: 'tc-uncovered',
      expected_items: [machineItem({ id: 'ei-1' })],
      evidence_plan: {
        items: [
          evidenceItem({ evidence_id: 'ev-1', type: 'dom', step_id: 's1', expected_item_ids: ['ei-1'] }),
        ],
      },
      steps: [{ id: 's1', action: 'goto', covers: ['ei-1'] }],
    });
    const uncoveredGate = evaluateEvidenceGate({
      caseDefinition: uncoveredCase,
      run: makeRunResult({
        status: 'passed',
        steps: [makeStepResult({ id: 's1', action: 'goto', readback: { url: 'http://demo.test/app' } })],
      }),
    });
    expect(uncoveredGate.expected_items[0]).toMatchObject({
      status: 'unverified',
      reason_code: 'expected_item_uncovered',
    });

    const missingEvidenceCase = makeCase({
      id: 'tc-missing-ev',
      expected_items: [machineItem({ id: 'ei-1' })],
      evidence_plan: {
        items: [
          evidenceItem({ evidence_id: 'ev-1', type: 'screenshot', step_id: 's1', expected_item_ids: ['ei-1'] }),
        ],
      },
      steps: [{ id: 's1', action: 'expect_visible', covers: ['ei-1'] }],
    });
    const missingGate = evaluateEvidenceGate({
      caseDefinition: missingEvidenceCase,
      run: makeRunResult({
        status: 'passed',
        steps: [
          makeStepResult({
            id: 's1',
            action: 'expect_visible',
            assertions: [makeAssertion({ kind: 'visible' })],
          }),
        ],
      }),
    });
    expect(missingGate.expected_items[0]).toMatchObject({
      status: 'unverified',
      reason_code: 'evidence_missing',
    });
    expect(missingGate.expected_items[0]?.reason).toContain('ev-1');
  });

  it('isPlaceholderValue 识别空值与全脱敏占位', () => {
    for (const value of ['', '   ', '***', '[redacted]', 'redacted', '***（长度 12）', null, undefined, [], {}, ['***'], { a: '' }]) {
      expect(isPlaceholderValue(value)).toBe(true);
    }
    for (const value of ['0', 'ok', 0, 1, false, true, { count: 0 }, { visible: false }, ['x']]) {
      expect(isPlaceholderValue(value)).toBe(false);
    }
  });

  it('createEvidenceResolver 支持绝对路径与非文本文件', () => {
    const root = tempDir('aitest-resolver-');
    try {
      const absolute = writeFile(root, 'bin.dat', Buffer.from([1, 2, 3]));
      writeFile(root, 'json-empty.json', '{}');
      const resolver = createEvidenceResolver(root);
      expect(resolver.inspect('bin.dat')).toMatchObject({ exists: true, empty: false });
      expect(resolver.inspect(absolute).exists).toBe(true);
      expect(resolver.inspect('json-empty.json')).toMatchObject({ exists: true, empty: true });
      expect(resolver.inspect('')).toEqual({ exists: false });
      expect(resolver.inspect('not-there.png')).toEqual({ exists: false });
      expect(resolver.inspect(root)).toEqual({ exists: false });
    } finally {
      cleanup(root);
    }
  });
});

describe('写能力步骤证据存在判定（seed/query/cleanup）', () => {
  function writeCaseDefinition(
    items: EvidencePlanItem[],
    stepId = 's1',
  ): JudgeCase & { id: string } {
    return makeCase({
      id: 'tc-write-gate',
      expected_items: [machineItem({ id: 'ei-1', step_ids: [stepId] })],
      evidence_plan: { items, min_completeness: 0.95 },
      steps: [{ id: stepId, action: 'seed_data', covers: ['ei-1'] }],
    });
  }

  function apiItem(stepId = 's1'): EvidencePlanItem {
    return evidenceItem({ evidence_id: 'ev-api', type: 'api', step_id: stepId, expected_item_ids: ['ei-1'] });
  }

  function dataItem(stepId = 's1'): EvidencePlanItem {
    return evidenceItem({ evidence_id: 'ev-data', type: 'data', step_id: stepId, expected_item_ids: ['ei-1'] });
  }

  it('seed 步骤通过且含 readback.request.status 与回读断言时 api/data 均 present，门禁通过', () => {
    const caseDef = writeCaseDefinition([apiItem(), dataItem()]);
    const run = makeRunResult({
      status: 'passed',
      steps: [
        makeStepResult({
          id: 's1',
          action: 'seed',
          assertions: [makeAssertion({ kind: 'readback', actual: 'title=ok' })],
          readback: { request: { method: 'POST', url: '/api/items', status: 201 }, readback: { title: 'ok' } },
        }),
      ],
    });
    const gate = evaluateEvidenceGate({ caseDefinition: caseDef, run });
    expect(gate.result).toMatchObject({ required: 2, present: 2, passed: true, gaps: [] });
    expect(gate.expected_items[0]?.status).toBe('verified');
  });

  it('seed 缺 readback.request.status 时 api 缺失；回读与断言为空时 data 缺失', () => {
    const caseDef = writeCaseDefinition([apiItem(), dataItem()]);
    const missingStatus = evaluateEvidenceGate({
      caseDefinition: caseDef,
      run: makeRunResult({
        status: 'passed',
        steps: [
          makeStepResult({
            id: 's1',
            action: 'seed',
            assertions: [makeAssertion({ kind: 'readback', actual: 'ok' })],
            readback: { body_preview: 'ok' },
          }),
        ],
      }),
    });
    expect(missingStatus.result.present).toBe(1);
    expect(missingStatus.result.gaps).toEqual(['missing:ev-api:api']);

    const emptyReadback = evaluateEvidenceGate({
      caseDefinition: writeCaseDefinition([dataItem()]),
      run: makeRunResult({
        status: 'passed',
        steps: [
          makeStepResult({
            id: 's1',
            action: 'seed',
            assertions: [],
            readback: {},
          }),
        ],
      }),
    });
    expect(emptyReadback.result.present).toBe(0);
    expect(emptyReadback.result.gaps).toEqual(['missing:ev-data:data']);
  });

  it('seed 步骤失败但含有效观测时 data 与 api 均 present', () => {
    const caseDef = writeCaseDefinition([apiItem(), dataItem()]);
    const gate = evaluateEvidenceGate({
      caseDefinition: caseDef,
      run: makeRunResult({
        status: 'failed',
        steps: [
          makeStepResult({
            id: 's1',
            action: 'seed',
            status: 'failed',
            assertions: [makeAssertion({ kind: 'readback', passed: false, actual: 'title=bad' })],
            readback: { request: { method: 'POST', url: '/api/items', status: 500 } },
          }),
        ],
      }),
    });
    expect(gate.present_ids).toEqual(['ev-api', 'ev-data']);
    expect(gate.missing_ids).toEqual([]);
    expect(gate.result.present).toBe(2);
  });

  it('失败 cleanup 回读步骤（删除后列表仍有残留）的 data 证据 present', () => {
    const caseDef = writeCaseDefinition([apiItem('c1'), dataItem('c1')], 'c1');
    const gate = evaluateEvidenceGate({
      caseDefinition: caseDef,
      run: makeRunResult({
        status: 'failed',
        steps: [
          makeStepResult({
            id: 'c1',
            action: 'cleanup',
            status: 'failed',
            assertions: [
              makeAssertion({
                kind: 'readback',
                expected: 'articlesCount=0',
                actual: 'articlesCount=1',
                passed: false,
              }),
            ],
            readback: {
              status: 200,
              body_preview: '{"articlesCount":1,"articles":[]}',
              readback: { passed: false },
            },
          }),
        ],
      }),
    });
    expect(gate.present_ids).toEqual(['ev-api', 'ev-data']);
    expect(gate.missing_ids).toEqual([]);
  });

  it('失败 expect_rejection 步骤（状态命中但 body_contains 未命中）的 data/api 证据 present', () => {
    const caseDef = writeCaseDefinition([apiItem(), dataItem()]);
    const gate = evaluateEvidenceGate({
      caseDefinition: caseDef,
      run: makeRunResult({
        status: 'failed',
        steps: [
          makeStepResult({
            id: 's1',
            action: 'seed',
            status: 'failed',
            assertions: [
              makeAssertion({
                kind: 'expect_rejection',
                expected: 'HTTP 400/422 且响应体包含 title',
                actual: 'HTTP 状态符合期望（HTTP 422）、响应体未包含 `title`（响应体预览：{"errors":{}}）',
                passed: false,
              }),
            ],
            readback: {
              request: { method: 'POST', url: '/api/items', status: 422 },
              body_preview: '{"errors":{}}',
              expect_rejection: {
                status: 422,
                expected_status: [400, 422],
                body_contains: 'title',
                matched: false,
              },
            },
          }),
        ],
      }),
    });
    expect(gate.present_ids).toEqual(['ev-api', 'ev-data']);
    expect(gate.missing_ids).toEqual([]);
  });

  it('未执行的下游步骤与跳过/空观测/占位观测的失败步骤 data 仍缺失', () => {
    const caseDef = writeCaseDefinition([dataItem()]);
    const unexecuted = evaluateEvidenceGate({
      caseDefinition: caseDef,
      run: makeRunResult({
        status: 'failed',
        steps: [
          makeStepResult({
            id: 's1',
            action: 'seed',
            status: 'passed',
            assertions: [makeAssertion({ kind: 'readback', actual: 'ok' })],
          }),
        ],
      }),
    });
    expect(unexecuted.present_ids).toEqual(['ev-data']);
    const downstreamCase = writeCaseDefinition([dataItem('s2')], 's2');
    const downstream = evaluateEvidenceGate({
      caseDefinition: downstreamCase,
      run: makeRunResult({
        status: 'failed',
        steps: [
          makeStepResult({
            id: 's1',
            action: 'seed',
            status: 'failed',
            assertions: [makeAssertion({ kind: 'readback', actual: 'ok', passed: false })],
          }),
        ],
      }),
    });
    expect(downstream.present_ids).toEqual([]);
    expect(downstream.missing_ids).toEqual(['ev-data']);

    const emptyObservation = evaluateEvidenceGate({
      caseDefinition: caseDef,
      run: makeRunResult({
        status: 'failed',
        steps: [
          makeStepResult({
            id: 's1',
            action: 'seed',
            status: 'failed',
            assertions: [],
            readback: {},
          }),
        ],
      }),
    });
    expect(emptyObservation.present_ids).toEqual([]);
    expect(emptyObservation.result.gaps).toEqual(['missing:ev-data:data']);

    const placeholderObservation = evaluateEvidenceGate({
      caseDefinition: caseDef,
      run: makeRunResult({
        status: 'failed',
        steps: [
          makeStepResult({
            id: 's1',
            action: 'seed',
            status: 'failed',
            assertions: [makeAssertion({ kind: 'readback', actual: '***', passed: false })],
            readback: { body_preview: '***' },
          }),
        ],
      }),
    });
    expect(placeholderObservation.present_ids).toEqual([]);

    const skippedOnFailure = evaluateEvidenceGate({
      caseDefinition: caseDef,
      run: makeRunResult({
        status: 'failed',
        steps: [
          makeStepResult({
            id: 's1',
            action: 'seed',
            status: 'failed',
            assertions: [makeAssertion({ kind: 'readback', actual: 'ok', passed: false })],
            readback: { skipped: true, reason: 'handle_not_registered' },
          }),
        ],
      }),
    });
    expect(skippedOnFailure.present_ids).toEqual([]);
  });

  it('未执行/被阻塞/跳过（readback.skipped=true）的步骤均不计 present', () => {
    const caseDef = writeCaseDefinition([apiItem(), dataItem()]);
    const blocked = evaluateEvidenceGate({
      caseDefinition: caseDef,
      run: makeRunResult({
        status: 'blocked',
        steps: [
          makeStepResult({
            id: 's1',
            action: 'seed',
            status: 'blocked',
            readback: { request: { status: 201 } },
          }),
        ],
      }),
    });
    expect(blocked.result.present).toBe(0);

    const skipped = evaluateEvidenceGate({
      caseDefinition: caseDef,
      run: makeRunResult({
        status: 'passed',
        steps: [
          makeStepResult({
            id: 's1',
            action: 'query',
            status: 'passed',
            assertions: [makeAssertion({ kind: 'readback', actual: 'ok' })],
            readback: { skipped: true, reason: 'handle_not_registered' },
          }),
        ],
      }),
    });
    expect(skipped.result.present).toBe(0);
    expect(skipped.result.gaps).toEqual(['missing:ev-api:api', 'missing:ev-data:data']);
  });

  it('query 步骤 api 取 readback.request.status；cleanup 步骤 api 取 readback.status 非 null', () => {
    const queryCase = writeCaseDefinition([apiItem(), dataItem()]);
    const queryPassed = evaluateEvidenceGate({
      caseDefinition: queryCase,
      run: makeRunResult({
        status: 'passed',
        steps: [
          makeStepResult({
            id: 's1',
            action: 'query',
            assertions: [makeAssertion({ kind: 'readback', actual: 'name=ok' })],
            readback: { request: { method: 'GET', url: '/api/items/1', status: 200 }, readback: { name: 'ok' } },
          }),
        ],
      }),
    });
    expect(queryPassed.result.present).toBe(2);

    const cleanupCase = writeCaseDefinition([apiItem('c1'), dataItem('c1')], 'c1');
    const cleanupPassed = evaluateEvidenceGate({
      caseDefinition: cleanupCase,
      run: makeRunResult({
        status: 'passed',
        steps: [
          makeStepResult({
            id: 'c1',
            action: 'cleanup',
            readback: { handle: 'record', kind: 'cleanup', status: 204, ok: true },
          }),
        ],
      }),
    });
    expect(cleanupPassed.result.present).toBe(2);

    const cleanupNoStatus = evaluateEvidenceGate({
      caseDefinition: cleanupCase,
      run: makeRunResult({
        status: 'passed',
        steps: [
          makeStepResult({
            id: 'c1',
            action: 'cleanup',
            readback: { handle: 'record', kind: 'cleanup', status: null, ok: true },
          }),
        ],
      }),
    });
    expect(cleanupNoStatus.present_ids).toEqual(['ev-data']);
    expect(cleanupNoStatus.missing_ids).toEqual(['ev-api']);
  });

  it('expect_rejection 步骤支持 readback.request.status 或 readback.expect_rejection.status', () => {
    const caseDef = writeCaseDefinition([apiItem(), dataItem()]);
    const withRequestStatus = evaluateEvidenceGate({
      caseDefinition: caseDef,
      run: makeRunResult({
        status: 'passed',
        steps: [
          makeStepResult({
            id: 's1',
            action: 'seed',
            assertions: [makeAssertion({ kind: 'expect_rejection', actual: 'HTTP 400' })],
            readback: {
              request: { method: 'POST', url: '/api/items', status: 400 },
              expect_rejection: { status: 400, matched: true },
            },
          }),
        ],
      }),
    });
    expect(withRequestStatus.result.present).toBe(2);

    const onlyRejectionStatus = evaluateEvidenceGate({
      caseDefinition: caseDef,
      run: makeRunResult({
        status: 'passed',
        steps: [
          makeStepResult({
            id: 's1',
            action: 'seed',
            assertions: [makeAssertion({ kind: 'expect_rejection', actual: 'HTTP 400' })],
            readback: { expect_rejection: { status: 400, matched: true } },
          }),
        ],
      }),
    });
    expect(onlyRejectionStatus.result.present).toBe(2);

    const noStatus = evaluateEvidenceGate({
      caseDefinition: caseDef,
      run: makeRunResult({
        status: 'passed',
        steps: [
          makeStepResult({
            id: 's1',
            action: 'seed',
            assertions: [makeAssertion({ kind: 'expect_rejection', actual: 'HTTP 400' })],
            readback: { body_preview: 'rejected' },
          }),
        ],
      }),
    });
    expect(noStatus.present_ids).toEqual(['ev-data']);
    expect(noStatus.missing_ids).toEqual(['ev-api']);
  });

  it('写能力步骤缺 readback / query 缺 request.status 时 api 缺失', () => {
    const caseDef = writeCaseDefinition([apiItem(), dataItem()]);
    const noReadback = evaluateEvidenceGate({
      caseDefinition: caseDef,
      run: makeRunResult({
        status: 'passed',
        steps: [
          makeStepResult({
            id: 's1',
            action: 'seed',
            assertions: [makeAssertion({ kind: 'readback', actual: 'ok' })],
          }),
        ],
      }),
    });
    expect(noReadback.present_ids).toEqual(['ev-data']);

    const queryMissingStatus = evaluateEvidenceGate({
      caseDefinition: caseDef,
      run: makeRunResult({
        status: 'passed',
        steps: [
          makeStepResult({
            id: 's1',
            action: 'query',
            assertions: [makeAssertion({ kind: 'readback', actual: 'ok' })],
            readback: { body_preview: 'ok' },
          }),
        ],
      }),
    });
    expect(queryMissingStatus.present_ids).toEqual(['ev-data']);
  });

  it('写能力步骤的 screenshot 证据按文件存在性判定', () => {
    const root = tempDir('aitest-write-shot-');
    try {
      const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]);
      writeFile(root, 'run/write-shot.png', png);
      const caseDef = writeCaseDefinition([
        evidenceItem({ evidence_id: 'ev-shot', type: 'screenshot', step_id: 's1', expected_item_ids: ['ei-1'] }),
      ]);
      const gate = evaluateEvidenceGate({
        caseDefinition: caseDef,
        run: makeRunResult({
          status: 'passed',
          steps: [
            makeStepResult({
              id: 's1',
              action: 'seed',
              assertions: [makeAssertion({ kind: 'readback', actual: 'ok' })],
              readback: { request: { status: 201 } },
              evidence: [
                {
                  kind: 'screenshot',
                  path: 'run/write-shot.png',
                  captured_at: '2026-12-27T09:00:00.000Z',
                },
              ],
            }),
          ],
        }),
        projectDir: root,
      });
      expect(gate.present_ids).toEqual(['ev-shot']);
    } finally {
      cleanup(root);
    }
  });

  it('dom/file 绑定写能力步骤在运行期防御性判缺失', () => {
    const caseDef = writeCaseDefinition([
      evidenceItem({ evidence_id: 'ev-dom', type: 'dom', step_id: 's1', expected_item_ids: ['ei-1'] }),
      evidenceItem({ evidence_id: 'ev-file', type: 'file', step_id: 's1', expected_item_ids: ['ei-1'] }),
    ]);
    const gate = evaluateEvidenceGate({
      caseDefinition: caseDef,
      run: makeRunResult({
        status: 'passed',
        steps: [
          makeStepResult({
            id: 's1',
            action: 'seed',
            assertions: [makeAssertion({ kind: 'readback', actual: 'ok' })],
            readback: { request: { status: 201 } },
          }),
        ],
      }),
    });
    expect(gate.result.present).toBe(0);
    expect(gate.result.gaps).toEqual(['missing:ev-dom:dom', 'missing:ev-file:file']);
  });

  it('assert_json 步骤的 data 证据可判 present', () => {
    const caseDef = makeCase({
      id: 'tc-assert-json',
      expected_items: [machineItem({ id: 'ei-1' })],
      evidence_plan: {
        items: [evidenceItem({ evidence_id: 'ev-data', type: 'data', step_id: 's1', expected_item_ids: ['ei-1'] })],
      },
      steps: [{ id: 's1', action: 'assert_json', covers: ['ei-1'] }],
    });
    const gate = evaluateEvidenceGate({
      caseDefinition: caseDef,
      run: makeRunResult({
        status: 'passed',
        steps: [
          makeStepResult({
            id: 's1',
            action: 'assert_json',
            assertions: [makeAssertion({ kind: 'json', actual: 'ok' })],
            readback: { json: { ok: true } },
          }),
        ],
      }),
    });
    expect(gate.result.present).toBe(1);
  });
});
