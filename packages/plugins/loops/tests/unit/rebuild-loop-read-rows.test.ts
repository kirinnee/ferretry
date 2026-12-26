import { describe, expect, it } from 'bun:test';
import { EMPTY_BOOK, type RoundRunRow } from '../../contract/index.ts';
import { type SeatKnown, projectLoopRead } from '../../daemon/lib/rebuild/loop-read.ts';

const SHA = 'b'.repeat(40);
const run: RoundRunRow = {
  task: 'F1',
  project: 'unfiled',
  lead: 'lead-1',
  state: 'active',
  reason: null,
  config: { folder: '/w/x', runtimes: { builder: 'b', reviewers: ['r'] } },
  startedAt: 1_000,
  endedAt: null,
  generation: 1,
};
const meta = {
  task: 'F1',
  n: 1,
  headSha: SHA,
  state: 'closed' as const,
  startedAt: 0,
  endedAt: null,
  missed: false,
  rev: 1,
  generation: 1,
  specDigest: null,
  visit: 1,
};
/** A seat an older runner wrote: it has a stored role word and no slot. */
const olderSeat = (ferret: string, role: string) => ({
  task: 'F1',
  round: 1,
  ferret,
  role: role as never,
  lead: 'lead-1',
  startedAt: 5,
  endedAt: null,
  generation: 1,
});
const nothing: SeatKnown = { model: null, waiting: null, spend: undefined };

describe('the seats of a round an older runner wrote', () => {
  it('should be read by the stored role word when there is no slot, and a word that names no seat of this loop is left out', () => {
    const answer = projectLoopRead({
      task: 'F1',
      run,
      of: 6,
      rounds: [
        {
          meta,
          roles: [
            olderSeat('f-v', 'verifier'),
            olderSeat('f-b', 'builder'),
            olderSeat('f-r', 'reviewer'),
            olderSeat('f-x', 'manager'),
          ],
        },
      ],
      book: EMPTY_BOOK,
      known: () => nothing,
      areaOf: () => 'area 1',
    });

    expect(answer.rounds[0]?.seats.map(seat => [seat.role, seat.ferret])).toEqual([
      ['builder', 'f-b'],
      ['reviewer', 'f-r'],
      ['dampener', 'f-v'],
    ]);
    expect(answer.rounds[0]?.seats[1]?.area).toBeNull();
  });
});
