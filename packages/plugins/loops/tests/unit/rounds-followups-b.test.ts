/** E17f: the judge's "another round" is recorded with the round that advances, and the breaker is found past a long outbox. */
import { expect, test } from 'bun:test';
import { ApiError } from '@ferretry/kernel/contract';
import { RoundDetailService } from '../../daemon/lib/rounds/detail-service.ts';
import { HEAD_A, HEAD_B, HEAD_C, facts } from '../support/rounds-facts.ts';
import { NEED, type Rig, review, rig, toReviewing } from '../support/rounds-rig.ts';

const detailOf = (r: Rig) =>
  new RoundDetailService({
    rounds: r.rounds,
    runs: r.runs,
    ledger: r.ledger,
    board: r.fakes.board,
    git: r.fakes.git,
    ci: r.fakes.ci,
    ferrets: r.fakes.ferrets,
    limits: r.fakes.limits,
    nowMs: () => r.fakes.now,
    watch: async () => {
      throw new ApiError(404, 'no watch', 'not-found');
    },
    // answers only for the key really held: the task, the generation and the round of a STALLED trip
    ask: async key => (key === 'loops.held:F12:g1:3' ? '!17' : null),
  }).show('F12');

test('E17f the judge outcome of a round that sent the task on is recorded and shown while round two waits', async () => {
  const r = await rig();
  try {
    const reviewer = await toReviewing(r, HEAD_A);
    await review(r, reviewer, 1, HEAD_A, 'ready', [NEED]);
    r.fakes.checks = { kind: 'read', checks: [{ name: 'lint', sha: HEAD_A, status: 'pass' }] };
    await r.ticks(2);
    expect(await r.round(2)).toMatchObject({ n: 2, state: 'building' });
    const detail = await detailOf(r);
    expect(detail.judge).toMatchObject({ outcome: 'another-round', round: 1, head: HEAD_A });
    expect(detail.judge?.outcome === 'another-round' ? detail.judge.reasons.length : 0).toBeGreaterThan(0);
    expect(detail.judge?.outcome === 'another-round' ? detail.judge.waiting : '').toContain('builder or fixer');
    expect(await r.ledger.lastJudgement('F12', 1)).toMatchObject({ round: 1, head: HEAD_A });
    expect(await r.ledger.lastJudgement('F12', 2)).toBeUndefined();
  } finally {
    await r.w.host.stop();
  }
});

test('E17f the breaker choices and agenda link are found after 500 older outbox entries', async () => {
  const r = await rig();
  try {
    await r.ticks(1);
    const run = (await r.run())!;
    const round = (await r.round())!;
    for (let i = 0; i < 500; i++)
      await r.ledger.enqueue(
        run,
        {
          round: round.n,
          visit: round.visit,
          kind: `wait:probe-${String(i)}`,
          terminal: false,
          recipient: run.lead,
          message: { type: 'text', text: `Wait ${String(i)}`, note: false, wake: false },
        },
        r.fakes.now,
      );
    // three rounds that leave the same need open stall the task (the breaker's own rule)
    const heads = [HEAD_A, HEAD_B, HEAD_C];
    for (let n = 1; n <= 3; n += 1) {
      const head = heads[n - 1] as string;
      r.fakes.checks = { kind: 'read', checks: [{ name: 'lint', sha: head, status: 'pass' }] };
      const reviewer = await toReviewing(r, head, n);
      await review(r, reviewer, n, head, 'blocked', [n === 1 ? NEED : { ...NEED, issue: 'iss-1' }]);
      await r.ticks(2);
    }
    await r.ticks(15);
    expect((await r.run())?.state).toBe('tripped');
    const breaker = (await detailOf(r)).breaker;
    expect(breaker?.askKey).toBe('loops.held:F12:g1:3');
    expect(breaker).toMatchObject({ askId: '!17' });
    expect((await r.ledger.decisionOf('F12', run.generation))?.kind).toBe('trip');
    expect(await r.ledger.decisionOf('F12', run.generation + 1)).toBeUndefined();
  } finally {
    await r.w.host.stop();
  }
});

test('a deadline trip has no breaker block: its task failed, nothing is held and no item can exist', async () => {
  const r = await rig();
  try {
    await r.ticks(1);
    r.fakes.task = facts({ deadlineMs: r.fakes.now });
    await r.ticks(15);
    expect((await r.run())?.state).toBe('tripped');
    const detail = await detailOf(r);
    expect(detail.breaker).toBeNull();
    // the judge section still says why it stopped
    expect(detail.judge).toMatchObject({ outcome: 'stop' });
  } finally {
    await r.w.host.stop();
  }
});
