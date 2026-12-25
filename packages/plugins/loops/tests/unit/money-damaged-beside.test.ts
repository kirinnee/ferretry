/** One damaged ferret ANYWHERE makes Ferrets' list "not whole". A seat whose start is only SAVED has no record either: it is not the damaged one. */
import { expect, test } from 'bun:test';
import { MoneyService } from '../../daemon/lib/rounds/money-service.ts';
import { elapse, moneyWorld } from '../support/money-world.ts';
import { facts } from '../support/rounds-facts.ts';

for (const restart of [false, true])
  test(`a saved seat waits six minutes beside a damaged ferret of nobody’s run${restart ? ', after a restart' : ''}: the run goes on`, async () => {
    const w = await moneyWorld();
    w.r.fakes.task = facts({ specVersion: 1 });
    await w.r.ticks(1);
    const round = await w.r.round();
    if (round === undefined || round.specDigest === null) throw new Error('no round');
    await w.r.ledger.intend(
      { task: w.run.task, generation: w.run.generation, n: round.n, rev: round.rev, spec: round.specDigest },
      {
        slot: 'worker',
        visit: 1,
        role: 'builder',
        requestId: 'saved-builder',
        runtime: 'claude-build',
        title: 'Invented builder',
        prompt: 'Invented work',
        baseSha: '0'.repeat(40),
      },
      w.r.fakes.now,
    );
    await w.store.admit({ id: 'saved-seat', ...w.run, endedAt: null, live: true }, 'saved-builder');
    w.ferrets.rosterComplete = async () => false;
    (w.ferrets as { unreadableRecords: unknown }).unreadableRecords = async () => new Set(['somebody-else']);
    if (!restart) await w.money.tick();
    const money = restart ? new MoneyService(w.deps) : w.money;
    await elapse(w, 6 * 60_000, () => money.tick());
    await money.tick();
    expect(await w.store.stops()).toHaveLength(0);
    expect((await w.r.run())?.state).toBe('active');
    expect((await money.check(w.run, false)).kind).toBe('allow');
    expect((await w.store.member('saved-seat', w.run))?.endedAt).toBeNull();
  });
