/**
 * E10 fix 3 (PR 3498 r3): a push near the end of a reviewer's time.
 *  - O2: a reviewer's time on a visit after the first runs from the LATER of its own start and the moment it was woken for that visit.
 * (What the older heads raised is the needs ledger's since fix 4: see `rounds-ledger.test.ts`.)
 */
import { describe, expect, test } from 'bun:test';
import { HEAD_A, HEAD_B } from '../support/rounds-facts.ts';
import { review, rig, toReviewing } from '../support/rounds-rig.ts';

const min = (n: number): number => n * 60_000;

describe('O2: a reviewer woken for a new head gets a full limit on it', () => {
  test('READY at +29 min, a push, the woken reviewer is not missed two minutes later (probe 4)', async () => {
    const r = await rig();
    const reviewer = await toReviewing(r, HEAD_A);
    r.fakes.advance(min(29));
    await review(r, reviewer, 1, HEAD_A, 'ready');
    r.fakes.head = { ok: true, value: HEAD_B };
    await r.ticks(1);
    r.fakes.advance(min(2));
    await r.ticks(1);
    expect((await r.round(1))?.missed).toBe(false);
    expect(r.fakes.stopped).toEqual([]);
    // it does get a limit, not forever: 31 minutes after the move it is missed
    r.fakes.advance(min(29));
    await r.ticks(1);
    expect((await r.round(1))?.missed).toBe(true);
  });

  test('no verdict yet, a rebase at +25 min: the woken reviewer has 30 minutes on the new head, not 5', async () => {
    const r = await rig();
    await toReviewing(r, HEAD_A);
    r.fakes.advance(min(25));
    r.fakes.head = { ok: true, value: HEAD_B };
    await r.ticks(1);
    r.fakes.advance(min(10));
    await r.ticks(1);
    expect((await r.round(1))?.missed).toBe(false);
    r.fakes.advance(min(21));
    await r.ticks(1);
    expect((await r.round(1))?.missed).toBe(true);
  });

  test('a push right after a verdict, CI slow within its grace: the round is not missed (P2)', async () => {
    const r = await rig();
    const reviewer = await toReviewing(r, HEAD_A);
    await review(r, reviewer, 1, HEAD_A, 'ready');
    r.fakes.required = { kind: 'required', names: ['lint'] };
    await r.ticks(1);
    r.fakes.advance(min(29));
    await r.ticks(1);
    r.fakes.head = { ok: true, value: HEAD_B };
    await r.ticks(1);
    r.fakes.advance(min(2));
    await r.ticks(1);
    expect((await r.round())?.missed).toBe(false);
  });

  test('a reviewer on the FIRST visit still times out from its own start', async () => {
    const r = await rig();
    await toReviewing(r, HEAD_A);
    r.fakes.advance(min(31));
    await r.ticks(1);
    expect((await r.round(1))?.missed).toBe(true);
  });
});
