/** The task's page over the real rows: what was decided stays what is shown, whatever moves afterwards. */
import { expect, test } from 'bun:test';
import { ApiError } from '@ferretry/kernel/contract';
import { RoundDetailService } from '../../daemon/lib/rounds/detail-service.ts';
import { HEAD_A, HEAD_B } from '../support/rounds-facts.ts';
import { type Rig, nextRound, openRound, review, rig, toReviewing } from '../support/rounds-rig.ts';

const detailOf = (r: Rig, looked: string[] = []) =>
  new RoundDetailService({
    rounds: r.rounds,
    runs: r.runs,
    ledger: r.ledger,
    board: r.fakes.board,
    git: r.fakes.git,
    watch: async () => {
      throw new ApiError(404, 'no watch', 'not-found');
    },
    // answers only for the key really held: the task, the generation and the round of a STALLED trip
    ask: async key => {
      looked.push(key);
      return key === 'loops.held:F12:g1:3' ? '!17' : null;
    },
  }).show('F12');

test('a run that goes on waits, a push voids the verdict that counted, and a head nobody can read counts nothing', async () => {
  const r = await rig();
  const reviewer = await toReviewing(r, HEAD_A);
  await review(r, reviewer, 1, HEAD_A, 'ready');
  const waiting = await detailOf(r);
  expect(waiting).toMatchObject({ run: { state: 'active' }, judge: { outcome: 'waiting' } });
  expect(waiting.verdicts).toHaveLength(1);
  expect(waiting.headStatus).toContain(HEAD_A.slice(0, 7));
  r.fakes.head = { ok: true, value: HEAD_B };
  expect((await detailOf(r)).verdicts).toHaveLength(0);
  r.fakes.head = { ok: false, error: 'git is gone' };
  const unread = await detailOf(r);
  expect(unread.verdicts).toHaveLength(0);
  expect(unread.headStatus).toContain('cannot be read');
  await r.w.host.stop();
});

test('a recorded pass stays a pass when the work folder changes or is gone', async () => {
  const r = await rig();
  await toReviewing(r, HEAD_A);
  await r.pass(HEAD_A);
  for (const head of [
    { ok: true as const, value: HEAD_B },
    { ok: false as const, error: 'git is gone' },
  ]) {
    r.fakes.head = head;
    const detail = await detailOf(r);
    expect(detail.judge).toEqual({ outcome: 'pass' });
    expect(detail.headStatus).toContain('Recorded history');
  }
  await r.w.host.stop();
});

test('a stop shows its recorded reason', async () => {
  const r = await rig();
  await openRound(r);
  await r.end('stopped', 'the lead stopped it');
  expect((await detailOf(r)).judge).toEqual({ outcome: 'stopped', reason: 'the lead stopped it' });
  await r.w.host.stop();
});

test('why a round failed is recorded with it and shown while the next one waits', async () => {
  const r = await rig();
  await toReviewing(r, HEAD_A);
  await nextRound(r, ['1 open need(s)']);
  expect((await detailOf(r)).judge).toMatchObject({
    outcome: 'another-round',
    round: 1,
    head: HEAD_A,
    reasons: ['1 open need(s)'],
    waiting: expect.stringContaining('builder'),
  });
  expect(await r.ledger.lastJudgement('F12', 2)).toBeUndefined();
  await r.w.host.stop();
});

test('a stalled trip shows the owner’s item found by its own key, past 500 older messages, and no other', async () => {
  const r = await rig();
  await openRound(r, 3);
  const run = (await r.run())!;
  for (let i = 0; i < 500; i++)
    await r.ledger.enqueue(
      run,
      {
        round: 3,
        visit: 0,
        kind: `wait:probe-${String(i)}`,
        terminal: false,
        recipient: run.lead,
        message: { type: 'text', text: `Wait ${String(i)}`, note: false, wake: false },
      },
      r.fakes.now,
    );
  await r.trip(['round-cap']);
  // Held only once the Board took it.
  expect((await detailOf(r)).breaker).toBeNull();
  await r.look(12);
  const looked: string[] = [];
  expect((await detailOf(r, looked)).breaker).toMatchObject({ askKey: 'loops.held:F12:g1:3', askId: '!17' });
  expect(looked).toEqual(['loops.held:F12:g1:3']);
  expect(await r.ledger.decisionOf('F12', run.generation + 1)).toBeUndefined();
  await r.w.host.stop();
});

test('a deadline trip has no breaker block and looks nothing up: its task failed, nothing is held', async () => {
  const r = await rig();
  await openRound(r);
  await r.end();
  await r.start('start-2');
  await r.trip(['deadline-passed'], 'The deadline has passed.');
  await r.look(2);
  const looked: string[] = [];
  const detail = await detailOf(r, looked);
  expect(detail).toMatchObject({ run: { state: 'tripped' }, breaker: null, judge: { outcome: 'stop' } });
  expect(looked).toEqual([]);
  await r.w.host.stop();
});
