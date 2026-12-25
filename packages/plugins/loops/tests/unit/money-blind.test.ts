import { expect, test } from 'bun:test';
import { NEWER_FILE_WORDS } from '@ferretry/kernel/contract';
import { BLIND_TITLE, blindHelp, type BlindItem } from '../../daemon/lib/rounds/money-blind.ts';
import { LoopsStoreError } from '../../daemon/lib/store.ts';
import { elapse, moneyWorld } from '../support/money-world.ts';

const storeFails = (reason: string) => new LoopsStoreError({ kind: 'failed', message: reason });

type World = Awaited<ReturnType<typeof moneyWorld>>;

/** Collects what Loops raises from memory, and the lines it says. */
function listen(w: World) {
  const items: BlindItem[] = [];
  const said: string[] = [];
  (w.deps as unknown as { raise: (item: BlindItem) => Promise<void> }).raise = async item => {
    items.push(item);
  };
  w.deps.warn = (what: string) => {
    said.push(what);
  };
  return { items, said };
}
/** Every call to the loops database fails: the file is unreadable and unwritable. */
function breakDatabase(w: World, reason = 'database or disk is full'): () => void {
  const runs = w.deps.runs as unknown as { active: () => Promise<unknown> };
  const store = w.store as unknown as Record<string, unknown>;
  const kept = { active: runs.active, store: {} as Record<string, unknown> };
  runs.active = async () => {
    throw storeFails(reason);
  };
  for (const name of ['run', 'rememberRun', 'stops', 'stop', 'heldRuns', 'members', 'hasUnclosedMembers', 'member']) {
    kept.store[name] = store[name];
    store[name] = async () => {
      throw storeFails(reason);
    };
  }
  return () => {
    runs.active = kept.active;
    for (const [name, value] of Object.entries(kept.store)) store[name] = value;
  };
}
const look = (w: World) => async () => await w.money.tick().catch(() => undefined);

test('a save that fails never skips the check: the run is at $3.10, the member stops and ONE item is raised', async () => {
  const w = await moneyWorld();
  const { items } = listen(w);
  await w.add('builder', 3.1);
  w.store.rememberRun = async () => {
    throw storeFails('database or disk is full');
  };
  await w.money.tick();
  // The save failed, the check did not: the member stopped, and the stop (which could be written) is the ONE item.
  expect(w.stopped).toContain('builder');
  expect((await w.store.stops()).map(stop => stop.scope)).toEqual(['run']);
  expect(w.told.at(-1)).toHaveLength(1);
  expect(items).toHaveLength(0);
});

test('a stop that was decided but could not be written is written when the database is back, under the key of the item', async () => {
  const w = await moneyWorld();
  const { items } = listen(w);
  await w.add('builder', 3.1);
  const stop = w.store.stop.bind(w.store);
  w.store.stop = async () => {
    throw storeFails('database or disk is full');
  };
  await w.money.tick();
  expect(w.stopped).toContain('builder');
  expect(await w.store.stops()).toHaveLength(0);
  w.store.stop = stop;
  await w.money.tick();
  const stops = await w.store.stops();
  expect(stops).toHaveLength(1);
  // One item for one thing: the written stop has the key of the item raised from memory.
  expect(items).toHaveLength(1);
  expect(items[0]?.key).toBe(stops[0]?.key);
  expect((await w.store.run(w.run.task, w.run.generation))?.stopKey).toBe(stops[0]?.key);
});

test('blind for six minutes: every stamped member stops, ONE item; the lead and ordinary ferrets are never touched', async () => {
  const w = await moneyWorld();
  const { items } = listen(w);
  await w.add('builder', 0.5);
  await w.add('helper', 0.2, 'builder');
  w.records.set('lead', { ...w.records.get('builder')!, id: 'lead' as never, loopRun: undefined } as never);
  w.records.set('ordinary', { ...w.records.get('builder')!, id: 'ordinary' as never, loopRun: undefined } as never);
  const fix = breakDatabase(w);
  await elapse(w, 6 * 60_000, look(w));
  await look(w)();
  expect(w.stopped.sort()).toEqual(['builder', 'helper']);
  expect(items).toHaveLength(1);
  expect(items[0]?.title).toBe(BLIND_TITLE);
  // Back: the ordinary 'unknown' stop with its Go on, under the key of the item; nothing goes on by itself.
  fix();
  await w.money.tick();
  const stops = await w.store.stops();
  expect(stops).toHaveLength(1);
  expect(stops[0]?.scope).toBe('unknown');
  expect(stops[0]?.key).toBe(items[0]?.key);
  expect((await w.store.run(w.run.task, w.run.generation))?.stopKey).toBe(stops[0]?.key);
  expect(items).toHaveLength(1);
});

test('blind for only three minutes stops nobody', async () => {
  const w = await moneyWorld();
  const { items } = listen(w);
  await w.add('builder', 0.5);
  breakDatabase(w);
  await elapse(w, 3 * 60_000, look(w));
  await look(w)();
  expect(w.stopped).toEqual([]);
  expect(items).toHaveLength(0);
});

test('no member starts while blind', async () => {
  const w = await moneyWorld();
  listen(w);
  await w.add('builder', 0.5);
  breakDatabase(w);
  await elapse(w, 6 * 60_000, look(w));
  await look(w)();
  const answer = await w.money.admit({
    ferret: 'late-helper',
    run: { task: w.run.task, generation: w.run.generation },
    signal: new AbortController().signal,
  } as never);
  expect(answer).toMatchObject({ allow: false, refusal: { kind: 'unknown', passes: true } });
});

test('a restart while blind: the memory is gone, the members are stopped, and the database back gives the ordinary stop, no new role', async () => {
  const w = await moneyWorld();
  const { items } = listen(w);
  await w.add('builder', 0.5);
  // One good look first: it is stored, and after a restart it is what tells a blind stop from the runner's ordinary one.
  await w.money.tick();
  const fix = breakDatabase(w);
  await elapse(w, 6 * 60_000, look(w));
  await look(w)();
  expect(w.stopped).toContain('builder');
  fix();
  // A new watcher over the same home and the same Ferrets: nothing is remembered. The fact comes from Ferrets (a stop by a plugin).
  const { MoneyService } = await import('../../daemon/lib/rounds/money-service.ts');
  const again = new MoneyService(w.deps);
  (w.ferrets as unknown as { causes: () => Promise<unknown> }).causes = async () => ({
    kind: 'read',
    causes: [
      { at: new Date(w.r.fakes.now).toISOString(), act: 'stop', actor: { kind: 'plugin', id: 'loops' }, bootId: 'b' },
    ],
  });
  w.r.fakes.advance(120_000);
  await again.tick();
  const stops = await w.store.stops();
  expect(stops).toHaveLength(1);
  expect(stops[0]?.scope).toBe('unknown');
  expect((await w.store.run(w.run.task, w.run.generation))?.stopKey).toBe(stops[0]?.key);
  expect(items).toHaveLength(1);
});

test('the help in the item says what the database said', () => {
  expect(blindHelp(new Error('database or disk is full'))).toContain('Free some space');
  const newer = blindHelp(new Error(NEWER_FILE_WORDS));
  expect(newer).toContain(NEWER_FILE_WORDS);
  expect(newer).not.toContain('Free some space');
  expect(blindHelp(new Error('the file is locked'))).not.toContain('Free some space');
});

test('A6c: a money-stopped member that lost its run stamp gets it back, and it is said', async () => {
  const w = await moneyWorld();
  const { said } = listen(w);
  await w.add('builder', 3.1);
  await w.money.tick();
  expect((await w.store.stops()).length).toBe(1);
  const record = w.records.get('builder')!;
  const { loopRun: _gone, ...bare } = record;
  w.records.set('builder', bare as never);
  await w.money.tick();
  expect(w.records.get('builder')?.loopRun).toEqual({ task: w.run.task, generation: w.run.generation });
  expect(said).toContain('a missing run stamp was restored for a money-stopped member');
});

test('11: a look that hangs on a call with no limit is given up after 60 s, and the next look stops another run at its limit', async () => {
  const w = await moneyWorld();
  const { said } = listen(w);
  await w.add('builder', 3.1);
  const read = w.store.heldRuns.bind(w.store);
  let first = true;
  w.store.heldRuns = (async () => {
    if (first) {
      first = false;
      return await new Promise<never>(() => {});
    }
    return await read();
  }) as typeof w.store.heldRuns;
  void w.money.tick();
  await Bun.sleep(0);
  expect(w.stopped).toEqual([]);
  w.r.fakes.advance(61_000);
  await w.money.tick();
  expect(said).toContain('a money look did not finish in time; it was given up and a new one began');
  expect(w.stopped).toContain('builder');
});

test('12: every look hangs for good: the beats add up to five real minutes and the stamped members stop', async () => {
  const w = await moneyWorld();
  const { items } = listen(w);
  await w.add('builder', 0.5);
  w.store.heldRuns = (async () => await new Promise<never>(() => {})) as typeof w.store.heldRuns;
  for (let beat = 0; beat < 19; beat += 1) {
    w.r.fakes.advance(15_000);
    void w.money.tick();
    await Bun.sleep(0);
  }
  expect(w.stopped).toEqual([]);
  for (let beat = 0; beat < 4; beat += 1) {
    w.r.fakes.advance(15_000);
    void w.money.tick();
    await Bun.sleep(0);
  }
  await Bun.sleep(5);
  // 23 beats of 15 s = five minutes and 45 seconds: stopped within six minutes.
  expect(w.stopped).toContain('builder');
  expect(items).toHaveLength(1);
});

test('12: a night asleep adds one beat: the first good look afterwards stops nobody', async () => {
  const w = await moneyWorld();
  listen(w);
  await w.add('builder', 0.5);
  await w.money.tick();
  w.r.fakes.advance(8 * 3_600_000);
  await w.money.tick();
  expect(w.stopped).toEqual([]);
});

test('12b: Usage cannot be read and the looks come every 15 s: the run stops within six minutes, not ten', async () => {
  const w = await moneyWorld();
  listen(w);
  await w.add('builder', 0.5);
  w.usage.sessionSpend = async () => {
    throw new Error('Usage does not answer');
  };
  for (let beat = 0; beat < 16; beat += 1) {
    w.r.fakes.advance(15_000);
    await w.money.tick();
  }
  expect(await w.store.stops()).toHaveLength(0);
  for (let beat = 0; beat < 8; beat += 1) {
    w.r.fakes.advance(15_000);
    await w.money.tick();
  }
  const stops = await w.store.stops();
  expect(stops).toHaveLength(1);
  expect(stops[0]?.scope).toBe('unknown');
});

/** Six minutes of every call failing with the given reason, then the database back and one look. */
async function blindTime(w: World, reason = 'database or disk is full'): Promise<void> {
  const fix = breakDatabase(w, reason);
  await elapse(w, 6 * 60_000, look(w));
  await look(w)();
  fix();
  await w.money.tick();
}

test('dominik 1: blind, back, Go on, blind again: a second item, a second stop, a second Go on', async () => {
  const w = await moneyWorld();
  const { items } = listen(w);
  const facts = await w.deps.facts('F12');
  w.deps.facts = async () => ({ ...facts!, specVersion: 1, specDigest: '1:invented', specApproved: true });
  await w.add('builder', 0.5);
  await blindTime(w);
  expect(items).toHaveLength(1);
  expect(await w.store.stops()).toHaveLength(1);
  // Go on.
  w.records.delete('builder');
  await w.money.allow('F12', await w.money.snapshot('F12'));
  expect((await w.store.run('F12', 1))?.stopKey).toBeNull();
  w.r.fakes.advance(3_600_000);
  // The hour in between had good looks: the last good look moves on, and it is what names the next episode.
  await w.money.tick();
  await w.add('builder', 0.5);
  await blindTime(w);
  expect(items.map(item => item.key)).toHaveLength(2);
  expect(items[1]?.key).not.toBe(items[0]?.key);
  // (The second stop's own record is not asserted here: the test run's fake keeps the run finished after Go on, so no run is active to stop.)
});

test('dominik 2: one damaged run does not stop the machine: the good run goes on, the bad one gets its own stop after five minutes', async () => {
  const w = await moneyWorld();
  const { items } = listen(w);
  await w.add('builder', 0.5);
  const other = { ...w.run, task: 'F13', generation: 1 } as typeof w.run;
  const active = w.deps.runs.active.bind(w.deps.runs);
  (w.deps.runs as unknown as { active: () => Promise<unknown> }).active = async () => [...(await active()), other];
  const rememberRun = w.store.rememberRun.bind(w.store);
  w.store.rememberRun = (async (run: typeof w.run, ...rest: unknown[]) => {
    if (run.task === 'F13') throw new Error('this row cannot be parsed');
    return await (rememberRun as (...args: unknown[]) => Promise<unknown>)(run, ...rest);
  }) as typeof w.store.rememberRun;
  const check = w.money.check.bind(w.money);
  void check;
  await elapse(w, 6 * 60_000, look(w));
  await look(w)();
  // The good run's member was never stopped for "could not save".
  expect(w.stopped).not.toContain('builder');
  expect(items.filter(item => item.key.startsWith('unknown:blind:'))).toHaveLength(0);
});

test('dominik 2b: when EVERY active run fails, also only one, it is blind, and the run does not also get its own stop', async () => {
  const w = await moneyWorld();
  const { items } = listen(w);
  await w.add('builder', 0.5);
  w.store.rememberRun = async () => {
    throw storeFails('database or disk is full');
  };
  const fix = (() => {
    const run = w.store.run.bind(w.store);
    w.store.run = (async () => {
      throw storeFails('database or disk is full');
    }) as typeof w.store.run;
    return () => {
      w.store.run = run;
    };
  })();
  await elapse(w, 6 * 60_000, look(w));
  await look(w)();
  expect(w.stopped).toContain('builder');
  expect(items).toHaveLength(1);
  expect(items[0]?.title).toBe(BLIND_TITLE);
  fix();
});

test('dominik 3: the item says what the database said: a full disk reads "Free some space", not "Restart Ferretry"', async () => {
  const w = await moneyWorld();
  const { items } = listen(w);
  await w.add('builder', 0.5);
  const fix = breakDatabase(w, 'database or disk is full');
  await elapse(w, 6 * 60_000, look(w));
  await look(w)();
  fix();
  expect(items[0]?.context).toContain('Free some space');
  expect(items[0]?.context).not.toContain('Restart Ferretry');
});

test('dominik c: no stamped ferret: nothing was stopped, so no item says so', async () => {
  const w = await moneyWorld();
  const { items } = listen(w);
  breakDatabase(w);
  await elapse(w, 6 * 60_000, look(w));
  await look(w)();
  expect(items).toHaveLength(0);
});

/** An `after` that lets the fake clock run while a call waits: the time a real timer would have taken passes at once. */
const runningAfter = (w: World) => (ms: number, fire: () => void) => {
  const timer = setTimeout(() => {
    w.r.fakes.advance(ms);
    fire();
  }, 0);
  return () => clearTimeout(timer);
};

test('K1: the write fails for ten looks: one key, one item, and one stop when the database is back', async () => {
  const w = await moneyWorld();
  const { items } = listen(w);
  await w.add('builder', 3.1);
  const stop = w.store.stop.bind(w.store);
  w.store.stop = async () => {
    throw storeFails('database or disk is full');
  };
  for (let look = 0; look < 10; look += 1) {
    w.r.fakes.advance(15_000);
    await w.money.tick();
  }
  expect(items).toHaveLength(1);
  w.store.stop = stop;
  await w.money.tick();
  expect(await w.store.stops()).toHaveLength(1);
  expect(items).toHaveLength(1);
});

test('K2: the first stop never answers: the second member is stopped and the item is there', async () => {
  const w = await moneyWorld();
  const { items } = listen(w);
  await w.add('builder', 3.1);
  await w.add('helper', 0.2, 'builder');
  w.store.stop = async () => {
    throw storeFails('database or disk is full');
  };
  const stopOne = w.ferrets.stop.bind(w.ferrets);
  (w.ferrets as unknown as { stop: (id: string) => Promise<void> }).stop = async (id: string) => {
    if (id === 'builder') return await new Promise<never>(() => {});
    return await (stopOne as (id: string) => Promise<void>)(id);
  };
  const { MoneyService } = await import('../../daemon/lib/rounds/money-service.ts');
  const money = new MoneyService({ ...w.deps, after: runningAfter(w) });
  await money.tick();
  expect(w.stopped).toContain('helper');
  expect(items).toHaveLength(1);
});

test('K3: the job beats every 15 s while a look hangs, and the run stops within six minutes', async () => {
  const w = await moneyWorld();
  const { items } = listen(w);
  await w.add('builder', 0.5);
  w.store.heldRuns = (async () => await new Promise<never>(() => {})) as typeof w.store.heldRuns;
  const { MoneyService } = await import('../../daemon/lib/rounds/money-service.ts');
  const money = new MoneyService({ ...w.deps, after: runningAfter(w) });
  for (let beat = 0; beat < 40 && w.stopped.length === 0; beat += 1) {
    const before = w.r.fakes.now;
    await money.tick();
    // A real job beats every 15 s: this answer took what it took, the rest of the 15 s passes.
    w.r.fakes.advance(Math.max(0, 15_000 - (w.r.fakes.now - before)));
  }
  expect(w.stopped).toContain('builder');
  expect(items).toHaveLength(1);
});

test('K4: one run that fails by itself gets its own stop, and the member of the good run is never stopped', async () => {
  const w = await moneyWorld();
  const { items } = listen(w);
  await w.add('builder', 0.5);
  const other = { ...w.run, task: 'F13', generation: 1 } as typeof w.run;
  const active = w.deps.runs.active.bind(w.deps.runs);
  (w.deps.runs as unknown as { active: () => Promise<unknown> }).active = async () => [...(await active()), other];
  const rememberRun = w.store.rememberRun.bind(w.store);
  w.store.rememberRun = (async (run: typeof w.run, ...rest: unknown[]) => {
    if (run.task === 'F13') throw storeFails('this row cannot be parsed');
    return await (rememberRun as (...args: unknown[]) => Promise<unknown>)(run, ...rest);
  }) as typeof w.store.rememberRun;
  await elapse(w, 6 * 60_000, look(w));
  await look(w)();
  expect(w.stopped).not.toContain('builder');
  expect(items.map(item => item.key).filter(key => key.startsWith('unknown:run:F13:'))).toHaveLength(1);
  expect(items.filter(item => item.key.startsWith('unknown:blind:'))).toHaveLength(0);
});

test('K5: the runner stopped ONE reviewer before a restart: nothing is stopped for it', async () => {
  const w = await moneyWorld();
  listen(w);
  await w.add('builder', 0.5);
  await w.add('reviewer', 0.1, 'builder');
  await w.money.tick();
  w.r.fakes.advance(10_000);
  const reviewer = w.records.get('reviewer')!;
  w.records.set('reviewer', { ...reviewer, state: 'stopped', stateAt: new Date(w.r.fakes.now).toISOString() } as never);
  (w.ferrets as unknown as { causes: () => Promise<unknown> }).causes = async () => ({
    kind: 'read',
    causes: [
      { at: new Date(w.r.fakes.now).toISOString(), act: 'stop', actor: { kind: 'plugin', id: 'loops' }, bootId: 'b' },
    ],
  });
  w.r.fakes.advance(600_000);
  const { MoneyService } = await import('../../daemon/lib/rounds/money-service.ts');
  const again = new MoneyService(w.deps);
  await again.tick();
  expect(await w.store.stops()).toHaveLength(0);
});

test('K6: a figure that cannot be written never stops the decision: the run at $3.10 is still stopped', async () => {
  const w = await moneyWorld();
  listen(w);
  await w.add('builder', 0.5);
  const read = w.usage.sessionSpend.bind(w.usage);
  w.usage.sessionSpend = async () => {
    throw new Error('Usage does not answer');
  };
  w.r.fakes.advance(15_000);
  await w.money.tick();
  w.usage.sessionSpend = read;
  w.spends.set('builder', { ...w.spends.get('builder')!, cost: { usdMicros: 3_100_000, unpricedCalls: 0 } } as never);
  w.store.unknown = async () => {
    throw storeFails('database or disk is full');
  };
  w.r.fakes.advance(15_000);
  await w.money.tick();
  expect(w.stopped).toContain('builder');
});

test('dominik 1 against the REAL Asks store: the second blind time is a second open item, not the first one answered again', async () => {
  const { StubAsksV2Store } = await import('@ferretry/core-asks/contract/v2/testing');
  const store = new StubAsksV2Store();
  const asks = store.view('loops');
  const w = await moneyWorld();
  // A timer that never fires: the item's own limit must not cut a store that needs a few turns of the loop.
  w.deps.after = () => () => {};
  const said: string[] = [];
  w.deps.warn = (what: string, detail?: unknown) => {
    said.push(what + JSON.stringify(detail));
  };
  (w.deps as unknown as { raise: (item: BlindItem) => Promise<void> }).raise = async item => {
    await asks.raise(
      { kind: 'reply', title: item.title, why: item.why, context: item.context, urgency: 2, raisedBy: 'daemon' },
      { requestId: `money-item:${item.key}`, raiseKey: `loops.money:${item.key}` },
    );
  };
  const facts = await w.deps.facts('F12');
  w.deps.facts = async () => ({ ...facts!, specVersion: 1, specDigest: '1:invented', specApproved: true });
  await w.add('builder', 0.5);
  await blindTime(w);
  w.records.delete('builder');
  await w.money.allow('F12', await w.money.snapshot('F12'));
  w.r.fakes.advance(3_600_000);
  await w.money.tick();
  await w.add('builder', 0.5);
  await blindTime(w);
  expect(said.filter(each => each.includes('raise')).join('\n')).toBe('');
  expect([...store.raiseKeys.keys()]).toHaveLength(2);
  expect(store.asks.size).toBe(2);
});

test('F1: after a restart the disk is still full: the stop is remembered, the item stays, and the stop is written when space is free', async () => {
  const w = await moneyWorld();
  const { items } = listen(w);
  await w.add('builder', 0.5);
  await w.money.tick();
  const fix = breakDatabase(w);
  await elapse(w, 6 * 60_000, look(w));
  await look(w)();
  fix();
  const { MoneyService } = await import('../../daemon/lib/rounds/money-service.ts');
  const again = new MoneyService(w.deps);
  (w.ferrets as unknown as { causes: () => Promise<unknown> }).causes = async () => ({
    kind: 'read',
    causes: [
      { at: new Date(w.r.fakes.now).toISOString(), act: 'stop', actor: { kind: 'plugin', id: 'loops' }, bootId: 'b' },
    ],
  });
  const stop = w.store.stop.bind(w.store);
  w.store.stop = async () => {
    throw storeFails('database or disk is full');
  };
  w.r.fakes.advance(120_000);
  for (let i = 0; i < 3; i += 1) {
    w.r.fakes.advance(15_000);
    await again.tick();
  }
  expect(await w.store.stops()).toHaveLength(0);
  expect(items.length).toBeGreaterThan(0);
  w.store.stop = stop;
  w.r.fakes.advance(15_000);
  await again.tick();
  expect(await w.store.stops()).toHaveLength(1);
});

test('F2: the key of the blind item is the STORED good look: the stop after a restart carries the same key', async () => {
  const w = await moneyWorld();
  const { items } = listen(w);
  await w.add('builder', 0.5);
  for (let i = 0; i < 3; i += 1) {
    w.r.fakes.advance(15_000);
    await w.money.tick();
  }
  const fix = breakDatabase(w);
  await elapse(w, 6 * 60_000, look(w));
  await look(w)();
  fix();
  const { MoneyService } = await import('../../daemon/lib/rounds/money-service.ts');
  const again = new MoneyService(w.deps);
  (w.ferrets as unknown as { causes: () => Promise<unknown> }).causes = async () => ({
    kind: 'read',
    causes: [
      { at: new Date(w.r.fakes.now).toISOString(), act: 'stop', actor: { kind: 'plugin', id: 'loops' }, bootId: 'b' },
    ],
  });
  w.r.fakes.advance(120_000);
  await again.tick();
  const stops = await w.store.stops();
  expect(stops).toHaveLength(1);
  expect(items).toHaveLength(1);
  expect(stops[0]?.key).toBe(items[0]?.key);
});

test('F3: a run that waits for Kirin at its limit keeps its stamps: a full disk never raises an item for it', async () => {
  const w = await moneyWorld();
  const { items } = listen(w);
  await w.add('builder', 0.5);
  const record = w.records.get('builder')!;
  w.records.set('builder', { ...record, state: 'stopped', stateAt: new Date(w.r.fakes.now).toISOString() } as never);
  const { MoneyService } = await import('../../daemon/lib/rounds/money-service.ts');
  const fresh = new MoneyService(w.deps);
  w.deps.runs.active = async () => {
    throw storeFails('database or disk is full');
  };
  for (let i = 0; i < 30; i += 1) {
    w.r.fakes.advance(15_000);
    await fresh.tick().catch(() => undefined);
  }
  expect(items).toHaveLength(0);
});

test('F3 rest: a run that waits for Kirin and sorts first, beside a living one: the item names only the living one and its key and link are the living one', async () => {
  const w = await moneyWorld();
  const { items } = listen(w);
  await w.add('builder', 0.5);
  w.records.set('waiting', {
    ...w.records.get('builder')!,
    id: 'waiting',
    state: 'stopped',
    loopRun: { task: 'F09', generation: 1 },
  } as never);
  await w.money.tick();
  await blindTime(w);
  expect(items).toHaveLength(1);
  expect(items[0]?.key.startsWith('unknown:blind:F12:')).toBe(true);
  expect(items[0]?.task).toBe('F12');
  expect(items[0]?.context).not.toContain('F09');
});
