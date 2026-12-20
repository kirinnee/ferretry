import { expect, test } from 'bun:test';
import { decideAssignedWardens } from '../../daemon/lib/concurrency.ts';

test('pressure preserves FIFO, deduplication and live-target exclusions through recovery', () => {
  const input = {
    maxConcurrent: 3,
    live: [{ wardenId: 'w1', targetId: 'already' }],
    candidates: ['new', 'old', 'already'],
    queued: ['old', 'recovered'],
    isStillSuspect: (id: string) => id !== 'recovered',
  };
  const held = decideAssignedWardens({ ...input, startsHeld: true });
  expect(held).toEqual({ spawn: [], queue: ['old', 'new'], dropped: ['recovered'] });
  expect(decideAssignedWardens({ ...input, queued: held.queue, startsHeld: false }).spawn).toEqual(['old', 'new']);
});
