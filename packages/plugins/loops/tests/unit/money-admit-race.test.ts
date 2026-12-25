import { expect, test } from 'bun:test';
import type { FerretId, FerretSummary } from '@ferretry/core-ferrets/contract';
import { moneyWorld } from '../support/money-world.ts';

/**
 * The money door is asked ONCE for a start (the yes), and no second ask follows at the launch. What keeps a run's money stop from
 * missing a ferret that the one yes let in is the tick: a stopped run's members are settled on EVERY look (`tickOnce`, `members` over
 * the active AND the held runs, then `settleMember`), whether their record appears working or waiting in the start line.
 */
for (const how of ['working', 'waiting in the start line'] as const)
  test(`a money stop that lands between the one yes and the launch still stops the ferret that appears ${how}`, async () => {
    const w = await moneyWorld();
    const ferret = 'late';
    const answer = await w.money.admit({
      ferret,
      run: { task: w.run.task, generation: w.run.generation },
      by: 'start',
      signal: new AbortController().signal,
    });
    expect(answer.allow).toBe(true);
    // The run goes over its money before the ferret's record is written.
    await w.add('builder', 3.1);
    await w.money.tick();
    expect(await w.store.stops()).toHaveLength(1);
    expect(w.stopped).not.toContain(ferret);
    // The launch's record appears now: nothing asked the door again, the next look settles it.
    w.records.set(ferret, {
      id: ferret as FerretId,
      name: 'Invented',
      role: 'helper',
      harness: 'fake',
      runner: 'tmux',
      folder: '/work/example',
      state: how === 'working' ? 'working' : 'starting',
      createdAt: new Date(w.r.fakes.now).toISOString(),
      stateAt: new Date(w.r.fakes.now).toISOString(),
      loopRun: { task: w.run.task, generation: w.run.generation },
    } as FerretSummary);
    if (how !== 'working') w.proof.set(ferret, true);
    await w.money.tick();
    expect(w.stopped).toContain(ferret);
  });
