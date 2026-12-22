import { describe, expect, test } from 'bun:test';
import { COMMAND_COST_RULES_VERSION } from '../../../daemon/lib/context/command-cost.ts';
import {
  COMMAND_BACKFILL_DAYS,
  COMMAND_MAX_BITES,
  COMMAND_STALLED_TRIES,
  COMMAND_UNREAD_RETRY_MS,
  CommandCostFiller,
  type CommandCostRead,
  type CommandCostSource,
  commandInsightsOf,
  STUCK_SENTENCE,
} from '../../../daemon/lib/analytics/command-costs.ts';
import { costOf, groupRow, MemoryCommandStore } from '../../support/command-cost-fixtures.ts';

const HOUR = 3_600_000;
const NOW = Date.parse('2026-12-22T12:00:00.000Z');
const ago = (ms: number): string => new Date(NOW - ms).toISOString();

/** A read that stopped at a limit; `stalled`: not a byte of progress. */
const cut = (stalled: boolean): CommandCostRead => ({ kind: 'cut', stalled, cost: costOf([groupRow('git')]) });

/** A source that answers per session and records the order it was asked in. */
function sourceOf(answers: Record<string, CommandCostRead | Error>) {
  const asked: string[] = [];
  const source: CommandCostSource = {
    read: async id => {
      asked.push(id);
      const answer = answers[id] ?? { kind: 'whole', cost: costOf([groupRow('test')]) };
      if (answer instanceof Error) throw answer;
      return answer;
    },
  };
  return { source, asked };
}

function filler(
  store: MemoryCommandStore,
  source: CommandCostSource,
  options: { viewing?: () => boolean; now?: () => number } = {},
) {
  let now = NOW;
  return new CommandCostFiller({
    store,
    source,
    clock: { nowMs: options.now ?? (() => now++) },
    yieldToLoop: async () => {},
    ...(options.viewing === undefined ? {} : { viewing: options.viewing }),
  });
}

const session = (id: string, startedAgoMs: number, endedAgoMs: number) => ({
  id,
  createdAt: ago(startedAgoMs),
  finishedAt: ago(endedAgoMs),
});

describe('which sessions a pass reads, and in what order', () => {
  test('a session that just ended is read at once; old ones wait until ingestion is idle and then go newest first, eight a pass', async () => {
    const store = new MemoryCommandStore();
    store.sessions = [
      session('fresh', 2 * HOUR, HOUR),
      ...Array.from({ length: 10 }, (_, index) =>
        session(`day${index + 2}`, (index + 2) * 24 * HOUR, (index + 2) * 24 * HOUR - HOUR),
      ),
    ].reverse();
    const { source, asked } = sourceOf({});
    const run = filler(store, source);

    const busy = await run.pass({ idle: false });
    expect(asked).toEqual(['fresh']);
    expect(busy).toMatchObject({ counted: 1, due: 0 });

    // Nothing fresh is due, but the index is still busy: the old ones keep waiting.
    expect((await run.pass({ idle: false })).counted).toBe(0);

    const first = await run.pass({ idle: true });
    expect(asked.slice(1)).toEqual(['day2', 'day3', 'day4', 'day5', 'day6', 'day7', 'day8', 'day9']);
    expect(first).toMatchObject({ counted: 8, due: 2 });
    await run.pass({ idle: true });
    expect(asked.slice(9)).toEqual(['day10', 'day11']);
  });

  test('a session that started more than the backfill window ago is never read, and a fresh one waits behind nothing', async () => {
    const store = new MemoryCommandStore();
    store.sessions = [
      session('old', (COMMAND_BACKFILL_DAYS + 1) * 24 * HOUR, (COMMAND_BACKFILL_DAYS + 1) * 24 * HOUR - HOUR),
      session('older-but-just-ended', 90 * 24 * HOUR, HOUR),
    ];
    const { source, asked } = sourceOf({});

    await filler(store, source).pass({ idle: true });

    expect(asked).toEqual(['older-but-just-ended']);
  });

  test('more fresh sessions than a pass takes are read over several passes, and each is read once', async () => {
    const store = new MemoryCommandStore();
    store.sessions = Array.from({ length: 11 }, (_, index) => session(`s${index}`, 3 * HOUR, HOUR));
    const { source, asked } = sourceOf({});
    const run = filler(store, source);

    const first = await run.pass({ idle: true });
    const second = await run.pass({ idle: true });

    expect([first.counted, first.due, second.counted, second.due]).toEqual([8, 3, 3, 0]);
    expect(new Set(asked).size).toBe(11);
  });
});

describe('what makes a stored session due again', () => {
  const unpricedCost = costOf([groupRow('test', { usdFirst: null, usdCarried: null, unpricedRequests: 1 })]);
  const stored = (
    store: MemoryCommandStore,
    id: string,
    cost: ReturnType<typeof costOf> | undefined,
    version = COMMAND_COST_RULES_VERSION,
  ) =>
    store.writeCommandCosts([
      { session: id, finishedAt: ago(HOUR), readAt: ago(0), rulesVersion: version, pricedWith: 'prices-1', cost },
    ]);

  test('a session with an unpriced request is read again once the price list moved, and one with every price is not', async () => {
    const store = new MemoryCommandStore();
    store.sessions = [session('unpriced', 3 * HOUR, HOUR), session('priced', 3 * HOUR, HOUR)];
    stored(store, 'unpriced', unpricedCost);
    stored(store, 'priced', costOf([groupRow('test')]));
    const { source, asked } = sourceOf({});
    const moved: CommandCostSource = { ...source, prepare: async () => ({ pricing: 'prices-1' }) };

    await filler(store, moved).pass({ idle: true });
    expect(asked).toEqual([]);
    await filler(store, { ...source, prepare: async () => ({ pricing: 'prices-2' }) }).pass({ idle: true });

    expect(asked).toEqual(['unpriced']);
  });

  test('a session stored under older rules is read again whatever its age', async () => {
    const store = new MemoryCommandStore();
    store.sessions = [
      session('year-old', 400 * 24 * HOUR, 400 * 24 * HOUR - HOUR),
      session('never-read-year-old', 400 * 24 * HOUR, 400 * 24 * HOUR - HOUR),
    ];
    stored(store, 'year-old', costOf([groupRow('test')]), COMMAND_COST_RULES_VERSION - 1);
    const { source, asked } = sourceOf({});

    await filler(store, source).pass({ idle: true });

    expect(asked).toEqual(['year-old']);
  });
});

describe('what a pass refuses to store', () => {
  test('a price list that cannot be read ends the pass before any read: nothing is marked unreadable', async () => {
    const store = new MemoryCommandStore();
    store.sessions = [session('a', 3 * HOUR, HOUR)];
    const { source, asked } = sourceOf({});

    const summary = await filler(store, { ...source, prepare: async () => undefined }).pass({ idle: true });

    expect(asked).toEqual([]);
    expect(store.entries.size).toBe(0);
    expect(summary).toMatchObject({ counted: 0, unread: 0, gaveWay: true });
  });

  test('a cost the contract does not accept is remembered as not counted, and one the store refuses holds back none of the rest', async () => {
    const store = new MemoryCommandStore();
    store.sessions = [
      session('bad', 3 * HOUR, HOUR),
      session('refused', 3 * HOUR, HOUR),
      session('good', 3 * HOUR, HOUR),
    ];
    const write = store.writeCommandCosts.bind(store);
    // The table refuses one session's row, and so a batch that holds it.
    store.writeCommandCosts = entries => {
      if (entries.some(entry => entry.session === 'refused')) throw new Error('a value the table refuses');
      write(entries);
    };
    const { source } = sourceOf({
      bad: { kind: 'whole', cost: { ...costOf([groupRow('test')]), inputUsdMicros: -1 } },
    });
    const summary = await filler(store, source).pass({ idle: true });

    expect([...store.entries.keys()].sort()).toEqual(['bad', 'good']);
    expect(store.entries.get('bad')?.cost).toBeUndefined();
    expect(store.entries.get('good')?.cost).toBeDefined();
    expect(summary).toMatchObject({ counted: 1, unread: 1 });
  });
});

describe('a store that refuses everything', () => {
  test('is raised to the job, not swallowed', async () => {
    const store = new MemoryCommandStore();
    store.sessions = [session('a', 3 * HOUR, HOUR), session('b', 3 * HOUR, HOUR)];
    store.writeCommandCosts = () => {
      throw new Error('disk full');
    };
    const { source } = sourceOf({});

    await expect(filler(store, source).pass({ idle: true })).rejects.toThrow('disk full');
  });
});

describe('how long a pass may hold', () => {
  test('stops starting reads once it has held a second in all, and the rest wait for the next pass', async () => {
    const store = new MemoryCommandStore();
    store.sessions = Array.from({ length: 6 }, (_, index) => session(`s${index}`, 3 * HOUR, HOUR));
    const { source, asked } = sourceOf({});
    let now = NOW;
    const slow: CommandCostSource = {
      read: async id => {
        now += 400;
        return await source.read(id);
      },
    };

    const summary = await filler(store, slow, { now: () => now }).pass({ idle: true });

    expect(asked).toEqual(['s0', 's1', 's2']);
    expect(summary).toMatchObject({ counted: 3, due: 3, gaveWay: true });
  });
});

describe('what a read leaves behind', () => {
  test('a session stored under older counting rules is not served and is read again, newest first', async () => {
    const store = new MemoryCommandStore();
    store.sessions = [session('old-rules', 3 * HOUR, HOUR), session('current', 3 * HOUR, HOUR)];
    const stale = { finishedAt: ago(HOUR), readAt: ago(0), pricedWith: '', cost: costOf([groupRow('test')]) };
    store.writeCommandCosts([
      { ...stale, session: 'old-rules', rulesVersion: COMMAND_COST_RULES_VERSION - 1 },
      { ...stale, session: 'current', rulesVersion: COMMAND_COST_RULES_VERSION },
    ]);
    const { source, asked } = sourceOf({});

    expect(
      commandInsightsOf({ from: '2026-12-01', to: '2026-12-02' }, ['old-rules', 'current'], store).sessions,
    ).toEqual({
      counted: 1,
      notCounted: 1,
    });
    await filler(store, source).pass({ idle: true });

    expect(asked).toEqual(['old-rules']);
    expect(store.entries.get('old-rules')?.rulesVersion).toBe(COMMAND_COST_RULES_VERSION);
  });

  test('a read stopped at a limit is not stored as if it were whole, and is read on at the next pass', async () => {
    const store = new MemoryCommandStore();
    store.sessions = [session('long', 3 * HOUR, HOUR)];
    const answers: Record<string, CommandCostRead> = { long: cut(false) };
    const { source, asked } = sourceOf(answers);
    const run = filler(store, source);

    const first = await run.pass({ idle: true });
    expect(first).toMatchObject({ counted: 0, cut: 1, due: 1 });
    expect(store.entries.size).toBe(0);

    answers['long'] = { kind: 'whole', cost: costOf([groupRow('git')]) };
    await run.pass({ idle: true });
    expect(asked).toEqual(['long', 'long']);
    expect(store.entries.get('long')?.cost?.rows.map(row => row.group)).toEqual(['git']);
  });

  test('a session that makes no progress pass after pass is given up for now as not counted, never as a $0 answer; progress starts the count again', async () => {
    const store = new MemoryCommandStore();
    store.sessions = [session('slow', 3 * HOUR, HOUR)];
    const answers: Record<string, CommandCostRead> = { slow: cut(true) };
    const { source, asked } = sourceOf(answers);
    const run = filler(store, source);

    for (let pass = 0; pass < COMMAND_STALLED_TRIES - 1; pass += 1) await run.pass({ idle: true });
    answers['slow'] = cut(false);
    await run.pass({ idle: true });
    answers['slow'] = cut(true);
    for (let pass = 0; pass < COMMAND_STALLED_TRIES - 1; pass += 1) await run.pass({ idle: true });
    expect(store.entries.size).toBe(0);
    await run.pass({ idle: true });

    expect(asked).toHaveLength(2 * COMMAND_STALLED_TRIES);
    expect([...store.commandMarkers().values()].map(marker => marker.state)).toEqual(['unread']);
  });

  test('a session that keeps moving but never ends is stored, after a great many bites, as the floor of what was read', async () => {
    const store = new MemoryCommandStore();
    store.sessions = [session('huge', 3 * HOUR, HOUR)];
    const { source, asked } = sourceOf({ huge: cut(false) });
    const run = filler(store, source);

    for (let bite = 0; bite < COMMAND_MAX_BITES; bite += 1) await run.pass({ idle: true });

    expect(asked).toHaveLength(COMMAND_MAX_BITES);
    expect(store.entries.get('huge')?.cost?.partial).toEqual({ why: STUCK_SENTENCE });
  });

  test('a read that cannot go on is stored as a floor that says so, and keeps a reason of its own', async () => {
    const store = new MemoryCommandStore();
    store.sessions = [session('a', 3 * HOUR, HOUR), session('b', 3 * HOUR, HOUR)];
    const { source } = sourceOf({
      a: { kind: 'stuck', cost: costOf([groupRow('test')]) },
      b: { kind: 'stuck', cost: costOf([groupRow('test')], 60, { why: 'its own' }) },
    });

    await filler(store, source).pass({ idle: true });

    expect(store.entries.get('a')?.cost?.partial).toEqual({ why: STUCK_SENTENCE });
    expect(store.entries.get('b')?.cost?.partial).toEqual({ why: 'its own' });
  });

  test('an unreadable or failing transcript is remembered as not counted and left alone until the retry time', async () => {
    const store = new MemoryCommandStore();
    store.sessions = [session('gone', 3 * HOUR, HOUR), session('boom', 3 * HOUR, HOUR)];
    const { source, asked } = sourceOf({ gone: { kind: 'unreadable' }, boom: new Error('disk') });
    let now = NOW;
    const run = filler(store, source, { now: () => now });

    const first = await run.pass({ idle: true });
    await run.pass({ idle: true });
    expect(first).toMatchObject({ counted: 0, unread: 2, due: 0 });
    expect(asked).toEqual(['gone', 'boom']);
    expect([...store.commandMarkers().values()].map(marker => marker.state)).toEqual(['unread', 'unread']);

    now += COMMAND_UNREAD_RETRY_MS;
    await run.pass({ idle: true });
    expect(asked).toEqual(['gone', 'boom', 'gone', 'boom']);
  });

  test('a pass gives way to a page being looked at and reads nothing, then carries on', async () => {
    const store = new MemoryCommandStore();
    store.sessions = [session('a', 3 * HOUR, HOUR)];
    const { source, asked } = sourceOf({});
    let looking = true;
    const run = filler(store, source, { viewing: () => looking });

    const waited = await run.pass({ idle: true });
    looking = false;
    const read = await run.pass({ idle: true });

    expect(waited).toMatchObject({ counted: 0, gaveWay: true, due: 1 });
    expect(read.counted).toBe(1);
    expect(asked).toEqual(['a']);
  });
});

describe('the answer for a period', () => {
  test('adds the stored answers with the contract’s one sum, and says how many sessions have none', () => {
    const store = new MemoryCommandStore();
    store.writeCommandCosts([
      {
        session: 'a',
        finishedAt: ago(HOUR),
        readAt: ago(0),
        rulesVersion: COMMAND_COST_RULES_VERSION,
        pricedWith: '',
        cost: costOf([groupRow('test', { usdFirst: 10, usdCarried: 30 })], 60),
      },
      {
        session: 'b',
        finishedAt: ago(HOUR),
        readAt: ago(0),
        rulesVersion: COMMAND_COST_RULES_VERSION,
        pricedWith: '',
        cost: costOf([groupRow('test', { usdFirst: 5, usdCarried: 5, slowestMs: 9_000 })], 10, { why: 'cut' }),
      },
      {
        session: 'c',
        finishedAt: ago(HOUR),
        readAt: ago(0),
        rulesVersion: COMMAND_COST_RULES_VERSION,
        pricedWith: '',
        cost: undefined,
      },
    ]);

    const answer = commandInsightsOf({ from: '2026-12-01', to: '2026-12-02' }, ['a', 'b', 'c', 'd'], store);

    expect(answer.sessions).toEqual({ counted: 2, notCounted: 2 });
    expect(answer.cost).toMatchObject({ inputUsdMicros: 120, otherInputUsdMicros: 70, partial: { why: 'cut' } });
    expect(answer.cost.rows).toMatchObject([
      { group: 'test', runs: 2, usdFirst: 15, usdCarried: 35, slowestMs: 9_000 },
    ]);
    expect(answer).toMatchObject({ v: 1, from: '2026-12-01', to: '2026-12-02' });
  });

  test('a period with no session is an empty answer, not an error', () => {
    const answer = commandInsightsOf({ from: '2026-12-01', to: '2026-12-01' }, [], new MemoryCommandStore());
    expect(answer).toMatchObject({
      cost: { rows: [], inputUsdMicros: 0, partial: null },
      sessions: { counted: 0, notCounted: 0 },
    });
  });
});
