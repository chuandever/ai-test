import type { AssertionResult, RunResult, StepResult } from '../src/types.js';

export function makeStepResult(
  overrides: Partial<StepResult> & { id: string; action: string },
): StepResult {
  return {
    index: 0,
    status: 'passed',
    started_at: '2026-12-25T05:46:00.000Z',
    duration_ms: 1,
    assertions: [],
    evidence: [],
    ...overrides,
  };
}

export function makeAssertion(
  overrides: Partial<AssertionResult> & { kind: string },
): AssertionResult {
  return {
    expected: 'expected',
    actual: 'actual',
    passed: true,
    ...overrides,
  };
}

export function makeRunResult(
  overrides: Partial<RunResult> & { status: RunResult['status'] },
): RunResult {
  const steps = overrides.steps ?? [];
  const base: RunResult = {
    run_id: 'run-1',
    kind: 'case',
    project: 'demo',
    started_at: '2026-12-25T05:46:00.000Z',
    finished_at: '2026-12-25T05:46:30.000Z',
    status: overrides.status,
    summary: {
      total: steps.length,
      passed: steps.filter((step) => step.status === 'passed').length,
      failed: steps.filter((step) => step.status === 'failed').length,
      blocked: steps.filter((step) => step.status === 'blocked').length,
    },
    steps,
    blockers: [],
    evidence_dir: '',
    audit_file: '',
  };
  return {
    ...base,
    ...overrides,
    summary: { ...base.summary, ...(overrides.summary ?? {}) },
  };
}
