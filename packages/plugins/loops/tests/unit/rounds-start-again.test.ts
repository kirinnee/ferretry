/** A slow start is tried again on the SAME seat under a new request id (`:again2`, kept in `round_starts.request_id`). */
import { expect, test } from 'bun:test';
import { type Rig, openRound, rig } from '../support/rounds-rig.ts';

const ID = 'round:F12:g1:1:builder:v0';
/** A seat of the open round that was asked for and not launched. */
const waiting = async (): Promise<Rig> => {
  const r = await rig();
  await openRound(r);
  const round = await r.round();
  const at = { task: 'F12', generation: 1, n: 1, rev: round?.rev ?? 0, spec: round?.specDigest ?? '' };
  const intent = {
    slot: 'builder',
    visit: 0,
    role: 'builder' as const,
    requestId: ID,
    runtime: 'claude-build',
    title: 't',
    prompt: 'p',
    baseSha: 'a'.repeat(40),
  };
  expect(await r.ledger.intend(at, intent, 1)).toBe(true);
  return r;
};
const seatOf = async (r: Rig) => {
  const seat = (await r.ledger.starts('F12', 1))[0];
  if (seat === undefined) throw new Error('no seat');
  return seat;
};

test('the seat is written ONCE, from the id it was read with: a seat that was launched, moved or stopped is not written again', async () => {
  const launched = await waiting();
  expect(await launched.ledger.launched(await seatOf(launched), 'fy-builder', 'fy-lead', 2)).toBe(true);
  expect(await launched.ledger.startAgain(await seatOf(launched), `${ID}:again2`)).toBe(false);

  const r = await waiting();
  const first = await seatOf(r);
  expect(await r.ledger.startAgain(first, `${ID}:again2`)).toBe(true);
  expect((await seatOf(r)).requestId).toBe(`${ID}:again2`);
  // The id it was read with is no longer the seat's.
  expect(await r.ledger.startAgain(first, `${ID}:again3`)).toBe(false);
  const second = await seatOf(r);
  await r.end();
  expect(await r.ledger.startAgain(second, `${ID}:again3`)).toBe(false);
});
