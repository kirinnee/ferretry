import { describe, expect, it } from 'bun:test';
import { needsYouFerrets } from '../../../app/lib/needs-you-rows.ts';
import { row } from '../../support/app/ask-world.ts';

describe('the ferrets that wait on the owner', () => {
  it('has one row per ferret: how many, the oldest ask, and when the newest was raised, newest first', () => {
    const rows = needsYouFerrets([
      row(1, { from: 'a', at: '2026-12-09T10:00:00.000Z', title: 'first' }),
      row(2, { from: 'a', at: '2026-12-09T11:00:00.000Z' }),
      row(3, { from: 'b', at: '2026-12-09T12:00:00.000Z' }),
    ]);
    expect(rows).toEqual([
      { ferret: 'b', count: 1, ask: 'Ask 3', first: 'A3', latestAt: '2026-12-09T12:00:00.000Z' },
      { ferret: 'a', count: 2, ask: 'first', first: 'A1', latestAt: '2026-12-09T11:00:00.000Z' },
    ]);
  });

  it('leaves out a machine’s own ask, a notice, an ask resting on its ferret, a closed one and a topic', () => {
    expect(
      needsYouFerrets([
        row(1, { from: undefined }),
        row(2, { type: 'notice' }),
        row(3, { waiting: 'ferret' }),
        row(4, { state: 'answered' }),
        row(5, { type: 'topic' }),
      ]),
    ).toEqual([]);
  });
});
