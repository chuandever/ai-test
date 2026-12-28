import { describe, expect, it } from 'vitest';

import {
  CAPABILITY_TABLE_V1,
  isCapabilityAvailableV1,
  missingCaseCapabilities,
} from '../../../src/execute/capabilityOutlet.js';

describe('能力声明出口', () => {
  it('能力表区分已实现与未启用能力，不虚报可用', () => {
    expect(isCapabilityAvailableV1('cell_series_read')).toBe(true);
    expect(isCapabilityAvailableV1('icon_segment_read')).toBe(true);
    expect(isCapabilityAvailableV1('cross_source_compare')).toBe(false);
    expect(isCapabilityAvailableV1('temporal_compare')).toBe(false);
    expect(isCapabilityAvailableV1('trend_compare')).toBe(false);
    expect(isCapabilityAvailableV1('export_read')).toBe(false);
    for (const name of [
      'api_data_assert',
      'complex_interaction',
      'visual_compare',
      'a11y_check',
      'self_heal',
    ]) {
      expect(CAPABILITY_TABLE_V1[name]?.available).toBe(false);
      expect(isCapabilityAvailableV1(name)).toBe(false);
    }
    expect(CAPABILITY_TABLE_V1.data_prepare_cleanup?.available).toBe(true);
    expect(isCapabilityAvailableV1('data_prepare_cleanup')).toBe(true);
    expect(isCapabilityAvailableV1('not-registered')).toBe(false);
  });

  it('missingCaseCapabilities 汇总 requires 与 blocked 回退声明', () => {
    expect(missingCaseCapabilities({})).toEqual([]);
    expect(missingCaseCapabilities({ requires: [] })).toEqual([]);
    expect(missingCaseCapabilities({ requires: ['cell_series_read', 'icon_segment_read'] })).toEqual([]);
    expect(
      missingCaseCapabilities({
        requires: ['api_data_assert', 'cell_series_read', 'unknown_capability', 'api_data_assert'],
      }),
    ).toEqual(['api_data_assert', 'unknown_capability']);
    expect(
      missingCaseCapabilities({
        requires: ['cell_series_read'],
        capability_claims: [
          { capability: 'visual_compare', available_at_design_time: false, fallback: 'blocked' },
          { capability: 'a11y_check', available_at_design_time: false, fallback: 'manual' },
          { capability: 'self_heal', available_at_design_time: false, fallback: 'skip' },
          { capability: 'cross_source_compare', available_at_design_time: false, fallback: 'blocked' },
          { capability: 'icon_segment_read', available_at_design_time: true, fallback: 'blocked' },
        ],
      }),
    ).toEqual(['visual_compare', 'cross_source_compare']);
  });
});
