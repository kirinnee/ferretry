import { expect, test } from 'bun:test';
import { NEWER_FILE_WORDS } from '@ferretry/kernel/contract';
import { BLIND_TITLE, blindHelp, type BlindItem } from '../../daemon/lib/rounds/money-blind.ts';
import { elapse, moneyWorld } from '../support/money-world.ts';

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
function breakDatabase(w: World): () => void {
  const runs = w.deps.runs as unknown as { active: () => Promise<unknown> };
  const store = w.store as unknown as Record<string, unknown>;
  const kept = { active: runs.active, store: {} as Record<string, unknown> };
  runs.active = async () => {
    throw new Error('database or disk is full');
  };
  for (const name of ['run', 'rememberRun', 'stops', 'stop', 'heldRuns', 'members', 'hasUnclosedMembers', 'member']) {
    kept.store[name] = store[name];
    store[name] = async () => {
      throw new Error('database or disk is full');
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
    throw new Error('database or disk is full');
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
    throw new Error('database or disk is full');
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
