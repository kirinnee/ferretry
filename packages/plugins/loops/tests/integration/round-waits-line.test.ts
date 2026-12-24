/**
 * ROUND_WAITS, section B: the START LINE with the REAL Loops door. Core/ferrets' real service, line and look joined to Loops' real
 * money service (`support/line-world.ts`): the door answers from the real money rules, the clock moves in looks of 5 s (Loops' own look
 * every 15 s) and timers really fire. Only the outside is a stand-in (terminals, Usage's readings, the Board's facts).
 *
 * The proof for every row: TOLD (the line words, once, the lead not spoken to while it waits), WAKES (5 looks without the fact: no
 * start; give the fact: the start within the looks named), END (one look before the time: still waiting; after it: out, once), and a
 * CONTROL (the end taken out: it does not happen). The first look of the line only rebuilds it.
 * A row that is red on today's code is a finding for the builder of the wait, written as `test.failing` with its case.
 */
import { describe, expect, test } from 'bun:test';
import { FerretLoopRunFiles } from '../../../../core/ferrets/contract/index.ts';
import { ferretId } from '../../../../core/ferrets/contract/testing/index.ts';
import { facts } from '../support/rounds-facts.ts';
import { lineWorld, LOOK_MS } from '../support/line-world.ts';

type World = Awaited<ReturnType<typeof lineWorld>>;
const kid = ferretId('kid1');
const MONEY = /waiting for the money check of its task/u;
const MEMORY = /waiting for memory/u;
const MIN = 60_000;

/** The helper has had its one yes and waits in the line; the machine is open from now on. */
async function inLine(options: Parameters<typeof lineWorld>[0] = {}): Promise<World> {
  const w = await lineWorld(options);
  return w;
}
async function helperWaits(w: World): Promise<void> {
  const started = await w.startHelper();
  if (!started.ok) throw new Error(JSON.stringify(started.error));
  expect(w.line.has(kid)).toBe(true);
}
const looks = async (w: World, n: number): Promise<void> => {
  for (let i = 0; i < n; i += 1) await w.look();
};
/** Looks until `done`, at most `limitMs`: how long it took. */
async function until(w: World, done: () => boolean, limitMs: number): Promise<number> {
  const t0 = w.clock.now;
  while (!done() && w.clock.now - t0 < limitMs) await w.look();
  return w.clock.now - t0;
}
/** TOLD: the words show within the look after the first, stay for 20 more looks, and nobody is spoken to meanwhile. */
async function expectToldWords(w: World, words: RegExp): Promise<void> {
  await looks(w, 3);
  expect(w.shown.get('kid1') ?? '').toMatch(words);
  await looks(w, 20);
  expect(w.shown.get('kid1') ?? '').toMatch(words);
  expect(w.told).toEqual([]);
}
/** WAKES, first half: five looks without the fact change nothing. */
async function expectNoStart(w: World): Promise<void> {
  await looks(w, 5);
  expect(w.f.runner.starts).toBe(0);
  expect(w.line.has(kid)).toBe(true);
}
const startedOnce = (w: World): void => {
  expect(w.f.runner.starts).toBe(1);
  expect(w.line.has(kid)).toBe(false);
};

describe('line-unknown: the figure of the builder is not read yet', () => {
  const enter = async (): Promise<World> => {
    const w = await inLine();
    await w.member('builder', 1);
    await helperWaits(w);
    w.unread('builder');
    w.open();
    return w;
  };
  test('told: the line words say it waits for the money check, once', async () => {
    await expectToldWords(await enter(), MONEY);
  });
  test('wakes: nothing starts without the figure; once it is read the helper starts within one look', async () => {
    const w = await enter();
    await expectNoStart(w);
    w.read('builder', 1);
    await looks(w, 1);
    startedOnce(w);
  });
  test('end: a figure never read stops the run after five minutes; the helper is taken out, never launched, its lead told once', async () => {
    const w = await enter();
    await looks(w, (4 * MIN + 45_000) / LOOK_MS);
    expect(w.line.has(kid)).toBe(true);
    expect(await w.w.store.stops()).toHaveLength(0);
    const took = await until(w, () => !w.line.has(kid), 2 * MIN);
    expect(took).toBeLessThanOrEqual(60_000);
    expect(await w.w.store.stops()).toHaveLength(1);
    expect(w.f.runner.starts).toBe(0);
    expect(w.told).toHaveLength(1);
    await looks(w, 20);
    expect(w.told).toHaveLength(1);
  });
  test('control: a figure read after four minutes and a half ends nothing: the helper starts, the run is not stopped', async () => {
    const w = await enter();
    await looks(w, (4 * MIN + 30_000) / LOOK_MS);
    expect(w.line.has(kid)).toBe(true);
    w.read('builder', 1);
    await looks(w, 2);
    startedOnce(w);
    expect(await w.w.store.stops()).toHaveLength(0);
    expect(w.told).toHaveLength(1); // its lead hears once that it started
    expect(w.told[0]?.text).toMatch(/started after waiting/u);
  });
  // FINDING, same cause: the notice of a START after a money wait also says "for memory".
  test.failing('FINDING: the lead is not told it started after waiting for memory when it waited for the money check', async () => {
    const w = await enter();
    await looks(w, (4 * MIN + 30_000) / LOOK_MS);
    w.read('builder', 1);
    await looks(w, 2);
    expect(w.told[0]?.text).not.toMatch(/for memory/u);
  });
  // FINDING (for the builder of the wait): the lead's notice names the wrong thing. The helper waited for money; the line's own
  // words for the notice still say "for memory" ("kid1 could not start after waiting 5 min for memory: Stopped because spend could
  // not be read ..."), so the lead is told it waited for the machine.
  test.failing('FINDING: the lead is not told the helper waited for memory when it waited for the money check', async () => {
    const w = await enter();
    await until(w, () => !w.line.has(kid), 8 * MIN);
    expect(w.told[0]?.text).not.toMatch(/for memory/u);
  });
});

describe('line-reserve: only the reserves of live ferrets fill the limit', () => {
  const MEMBERS = ['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7', 'm8', 'm9'];
  const enter = async (): Promise<World> => {
    const w = await inLine({ projectDayUsd: 2 });
    await helperWaits(w);
    for (const id of MEMBERS) await w.member(id, 0.01);
    w.open();
    return w;
  };
  test('told: the line words say it waits for the money check, once', async () => {
    await expectToldWords(await enter(), MONEY);
  });
  test('wakes: nothing starts while nine reserves are held; one reserve ending lets it start at Loops\u2019 next look (at most four looks)', async () => {
    const w = await enter();
    await expectNoStart(w);
    await w.endMember('m1');
    await looks(w, 4);
    startedOnce(w);
  });
  test('end: its own lead ends: cancelled fifteen seconds after the look that sees it, not before', async () => {
    const w = await enter();
    await looks(w, 3);
    await w.f.service.stop(w.f.id, 'now', 'done');
    await looks(w, 3); // the look that sees the end, then ten more seconds: not yet
    expect(w.line.has(kid)).toBe(true);
    await looks(w, 1);
    expect(w.line.has(kid)).toBe(false);
    expect(w.f.runner.starts).toBe(0);
    expect(w.told).toEqual([]); // its lead is gone: nobody to tell
  });
  // FINDING (for the builder of the wait; matters for a computer restart): the table says a helper whose lead crashed is waited for
  // for ten minutes. On this code the RUN is stopped after five (\"Stopped because spend could not be read for five minutes. kid1: Not
  // read yet.\") and the helper is taken out then: while the lead is down the line stops asking the door for the helper, so its own
  // figure stays unread and Loops' look counts it as unknown. With the lead up the same helper waits an hour (control below).
  test.failing('FINDING: its lead crashed (the terminal vanished): ten minutes, then cancelled', async () => {
    const w = await enter();
    await looks(w, 3);
    const lead = w.f.registry.get(w.f.id);
    if (lead === undefined) throw new Error('no lead');
    w.f.registry.put({ ...lead, state: 'stopped', cause: { kind: 'terminal_gone' } });
    await looks(w, (9 * MIN + 50_000) / LOOK_MS);
    expect(w.line.has(kid)).toBe(true);
    await looks(w, 4);
    expect(w.line.has(kid)).toBe(false);
    expect(w.f.runner.starts).toBe(0);
  });
  test('control: the lead stays up and no reserve ends: it waits an hour', async () => {
    const w = await enter();
    await looks(w, (60 * MIN) / LOOK_MS);
    expect(w.line.has(kid)).toBe(true);
    expect(w.f.runner.starts).toBe(0);
  });
});

describe('board-unread (W-3): the Board gives no facts', () => {
  const enter = async (): Promise<{ w: World; back: () => void }> => {
    const w = await inLine();
    await w.member('builder', 1);
    await helperWaits(w);
    const original = w.w.r.fakes.task;
    w.w.r.fakes.task = undefined;
    w.open();
    return { w, back: () => void (w.w.r.fakes.task = original ?? facts()) };
  };
  test('told: the line words say it waits for the money check, once', async () => {
    await expectToldWords((await enter()).w, MONEY);
  });
  test('wakes: nothing starts without the Board; with it back the helper starts within one look', async () => {
    const { w, back } = await enter();
    await expectNoStart(w);
    back();
    await looks(w, 1);
    startedOnce(w);
  });
  test('end: the Board never comes back: five minutes, the run is stopped, the helper taken out once and never launched', async () => {
    const { w } = await enter();
    await looks(w, (4 * MIN + 45_000) / LOOK_MS);
    expect(w.line.has(kid)).toBe(true);
    expect(await w.w.store.stops()).toHaveLength(0);
    const took = await until(w, () => !w.line.has(kid), 2 * MIN);
    expect(took).toBeLessThanOrEqual(60_000);
    expect(await w.w.store.stops()).toHaveLength(1);
    expect(w.f.runner.starts).toBe(0);
    expect(w.told).toHaveLength(1);
  });
  test('control: without the Loops look the Board missing ends nothing', async () => {
    const { w } = await enter();
    w.flags.moneyLook = false;
    await looks(w, (10 * MIN) / LOOK_MS);
    expect(w.line.has(kid)).toBe(true);
  });
});

describe('loops-off: Loops is not there', () => {
  const enter = async (): Promise<World> => {
    const w = await inLine();
    await helperWaits(w);
    w.loopsOff();
    w.open();
    return w;
  };
  test('told: the line words say it waits for the money check, once', async () => {
    await expectToldWords(await enter(), MONEY);
  });
  test('wakes: nothing starts while Loops is off; with Loops on the helper starts within one look', async () => {
    const w = await enter();
    await expectNoStart(w);
    w.loopsOn();
    await looks(w, 1);
    startedOnce(w);
  });
  test('end: open and told once: a day of looks changes nothing, the words stand, nobody is spoken to', async () => {
    const w = await enter();
    await looks(w, 3);
    const words = w.shown.get('kid1');
    expect(words).toMatch(MONEY);
    await looks(w, (24 * 60 * MIN) / LOOK_MS);
    expect(w.line.has(kid)).toBe(true);
    expect(w.shown.get('kid1')).toBe(words);
    expect(w.f.runner.starts).toBe(0);
    expect(w.told).toEqual([]);
  });
});

describe('line-machine-again (g5): the computer holds while it waits for the money check', () => {
  const enter = async (): Promise<World> => {
    const w = await inLine();
    await w.member('builder', 1);
    await helperWaits(w);
    w.unread('builder');
    w.open();
    await looks(w, 3);
    expect(w.shown.get('kid1') ?? '').toMatch(MONEY);
    return w;
  };
  test('told: the words change back to the computer\u2019s wait within one look, and nobody is spoken to', async () => {
    const w = await enter();
    w.hold();
    await looks(w, 1);
    expect(w.shown.get('kid1') ?? '').toMatch(MEMORY);
    await looks(w, 20);
    expect(w.shown.get('kid1') ?? '').toMatch(MEMORY);
    expect(w.told).toEqual([]);
  });
  test('wakes: nothing starts while the computer holds; with the hold gone and the figure read it starts within one look', async () => {
    const w = await enter();
    w.hold();
    w.read('builder', 1);
    await looks(w, 5);
    expect(w.f.runner.starts).toBe(0);
    w.open();
    await looks(w, 1);
    startedOnce(w);
  });
  test('end: the hold gone and the figure still unread: it is the money wait again, and ends as that one does', async () => {
    const w = await enter();
    w.hold();
    await looks(w, 3);
    w.open();
    await looks(w, 3);
    expect(w.shown.get('kid1') ?? '').toMatch(MONEY);
    await until(w, () => !w.line.has(kid), 8 * MIN);
    expect(w.line.has(kid)).toBe(false);
    expect(w.f.runner.starts).toBe(0);
  });
});

describe('not waits: settled at their turn, the lead told once', () => {
  test('a damaged run mark: refused for good at its turn, never launched', async () => {
    const w = await inLine();
    await helperWaits(w);
    w.disk.plant(FerretLoopRunFiles, '{', kid);
    await w.f.service.get(kid, { forLaunch: true });
    w.open();
    await looks(w, 4);
    expect(w.line.has(kid)).toBe(false);
    expect(w.f.runner.starts).toBe(0);
    expect(w.told).toHaveLength(1);
    await looks(w, 20);
    expect(w.told).toHaveLength(1);
  });
  test('a limit where not even one reserve fits: refused for good at its turn, never launched', async () => {
    const w = await inLine({ projectDayUsd: 1 });
    await w.member('builder', 0.01);
    await helperWaits(w);
    w.read('builder', 0.95);
    w.open();
    await looks(w, 4);
    expect(w.line.has(kid)).toBe(false);
    expect(w.f.runner.starts).toBe(0);
    expect(w.told).toHaveLength(1);
    await looks(w, 20);
    expect(w.told).toHaveLength(1);
  });
});
