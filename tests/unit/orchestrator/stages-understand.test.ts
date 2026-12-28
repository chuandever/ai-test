import { describe, expect, it, vi } from 'vitest';

const { runUnderstandMock } = vi.hoisted(() => ({
  runUnderstandMock: vi.fn(),
}));

vi.mock('../../../src/understand/pipeline.js', () => ({
  runUnderstand: runUnderstandMock,
}));

import { defaultConfigV1 } from '../../../src/contracts/config.js';
import { defaultUnderstandStage } from '../../../src/orchestrator/stages.js';

const NOW = new Date('2026-12-25T05:00:00.000Z');

describe('orchestrator/stages default understand', () => {
  it('调用 runUnderstand 并透传模型、问题、缺口与告警', async () => {
    runUnderstandMock.mockReset();
    runUnderstandMock.mockResolvedValue({
      model: { model_id: 'model-1' },
      questions: [{ question_id: 'q-1' }],
      gaps: [{ gap_id: 'gap-1' }],
      warnings: ['warn-1'],
    });
    const result = await defaultUnderstandStage({
      bundle: { task: { delivery: { language: 'zh-CN' } } } as never,
      adapter: { backend: 'mock' } as never,
      config: defaultConfigV1(),
      taskId: 'task-1',
      taskDir: '/tmp/task',
      now: NOW,
    });
    expect(result.model).toEqual({ model_id: 'model-1' });
    expect(result.questions).toHaveLength(1);
    expect(result.gaps).toHaveLength(1);
    expect(result.warnings).toEqual(['warn-1']);
    const call = runUnderstandMock.mock.calls[0]?.[0] as Record<string, unknown>;
    expect((call.options as Record<string, unknown>).now).toBe(NOW);
    expect((call.options as Record<string, unknown>).language).toBe('zh-CN');
    expect((call.options as Record<string, unknown>).promptVersion).toBe('brain.v1');
    expect((call.options as Record<string, unknown>).maxPages).toBe(50);
  });
});
