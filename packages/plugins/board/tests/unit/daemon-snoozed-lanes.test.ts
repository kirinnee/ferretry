import { describe, expect, it } from 'bun:test';
import { snoozedLaneCounts } from '../../daemon/adapters/store/snoozed-lanes.ts';

const NOW = Date.parse('2026-12-16T00:00:00.000Z');

describe('snoozedLaneCounts', () => {
  it('counts each stored lane snoozes that still hold, and drops a woken or empty one', () => {
    const counts = snoozedLaneCounts(
      [
        { lane: 'implement', until: '2099-01-01T00:00:00.000Z' },
        { lane: 'implement', until: '2098-01-01T00:00:00.000Z' },
        { lane: 'review', until: '2099-01-01T00:00:00.000Z' },
        { lane: 'implement', until: '2026-12-01T00:00:00.000Z' },
        { lane: 'implement', until: null },
      ],
      NOW,
    );
    expect(counts).toEqual({ implement: 2, review: 1 });
  });
});
