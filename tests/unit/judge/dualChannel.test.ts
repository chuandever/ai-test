import { describe, expect, it } from 'vitest';

import {
  detectDualChannelConflicts,
  evaluateDualChannel,
} from '../../../src/judge/dualChannel.js';

describe('双路判定冲突', () => {
  it('pass 与 fail 互相冲突并记录两路结论', () => {
    const conflicts = detectDualChannelConflicts(
      { channel: 'deterministic', status: 'pass', expected_item_id: 'ei-1' },
      { channel: 'visual', status: 'fail', detail: '像素差异 12%' },
    );
    expect(conflicts).toEqual([
      {
        channel_a: 'deterministic',
        channel_b: 'visual',
        detail: 'deterministic=pass 与 visual=fail 结论相反；预期项 ei-1；像素差异 12%',
      },
    ]);
    const reversed = detectDualChannelConflicts(
      { channel: 'visual', status: 'fail' },
      { channel: 'deterministic', status: 'pass' },
    );
    expect(reversed).toHaveLength(1);
  });

  it('一路通过、另一路阻塞或未核验时按冲突处理', () => {
    expect(
      detectDualChannelConflicts(
        { channel: 'a', status: 'pass' },
        { channel: 'b', status: 'blocked' },
      ),
    ).toHaveLength(1);
    expect(
      detectDualChannelConflicts(
        { channel: 'a', status: 'pass' },
        { channel: 'b', status: 'unverified' },
      ),
    ).toHaveLength(1);
    expect(
      detectDualChannelConflicts(
        { channel: 'a', status: 'unverified' },
        { channel: 'b', status: 'pass' },
      ),
    ).toHaveLength(1);
  });

  it('两路指向不同预期项时不视为冲突；一侧未标 scope 时仍按结论比较', () => {
    expect(
      detectDualChannelConflicts(
        { channel: 'deterministic', status: 'pass', expected_item_id: 'ei-1' },
        { channel: 'visual', status: 'fail', expected_item_id: 'ei-2' },
      ),
    ).toEqual([]);
    expect(
      detectDualChannelConflicts(
        { channel: 'deterministic', status: 'pass', expected_item_id: 'ei-1' },
        { channel: 'visual', status: 'fail' },
      ),
    ).toHaveLength(1);
  });

  it('一致、任一路未知或同为非通过结论时不冲突', () => {
    const cases: Array<[Parameters<typeof detectDualChannelConflicts>[0], Parameters<typeof detectDualChannelConflicts>[1]]> = [
      [{ channel: 'a', status: 'pass' }, { channel: 'b', status: 'pass' }],
      [{ channel: 'a', status: 'fail' }, { channel: 'b', status: 'fail' }],
      [{ channel: 'a', status: 'fail' }, { channel: 'b', status: 'blocked' }],
      [{ channel: 'a', status: 'blocked' }, { channel: 'b', status: 'unverified' }],
      [{ channel: 'a', status: 'unknown' }, { channel: 'b', status: 'fail' }],
      [{ channel: 'a', status: 'pass' }, { channel: 'b', status: 'unknown' }],
    ];
    for (const [primary, secondary] of cases) {
      expect(detectDualChannelConflicts(primary, secondary)).toEqual([]);
    }
  });

  it('evaluateDualChannel 汇总多路冲突', () => {
    const conflicts = evaluateDualChannel({ channel: 'deterministic', status: 'pass' }, [
      { channel: 'visual', status: 'fail' },
      { channel: 'semantic', status: 'pass' },
      { channel: 'a11y', status: 'unverified' },
    ]);
    expect(conflicts).toHaveLength(2);
    expect(conflicts.map((item) => item.channel_b)).toEqual(['visual', 'a11y']);
  });
});
