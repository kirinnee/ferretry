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
      { ferret: 'b', count: 1, ask: 'Ask 3', first: 'A3', onlyTells: false, latestAt: '2026-12-09T12:00:00.000Z' },
      { ferret: 'a', count: 2, ask: 'first', first: 'A1', onlyTells: false, latestAt: '2026-12-09T11:00:00.000Z' },
    ]);
  });

  it('counts a notice that waits for a Got it, and names the ferret’s question before it, however old the notice is', () => {
    const notice = row(1, { type: 'notice', noticeAs: 'counts', at: '2026-12-09T08:00:00.000Z', title: 'It is live' });
    const [both] = needsYouFerrets([notice, row(2, { title: 'Pick a size' })]);
    expect([both?.count, both?.ask, both?.onlyTells]).toEqual([2, 'Pick a size', false]);
    const [alone] = needsYouFerrets([notice, row(3, { type: 'notice', noticeAs: 'told' })]);
    expect([alone?.count, alone?.ask, alone?.onlyTells]).toEqual([1, 'It is live', true]);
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
