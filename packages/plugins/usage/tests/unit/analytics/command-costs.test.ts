import { describe, expect, test } from 'bun:test';
import {
  COMMAND_BACKFILL_DAYS,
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
  test('a session that just ended is read at once; old ones wait until ingestion is idle and then go newest first, three a pass', async () => {
    const store = new MemoryCommandStore();
    store.sessions = [
      session('fresh', 2 * HOUR, HOUR),
      session('day3', 80 * HOUR, 79 * HOUR),
      session('day2', 56 * HOUR, 55 * HOUR),
      session('day5', 128 * HOUR, 127 * HOUR),
      session('day4', 104 * HOUR, 103 * HOUR),
    ];
    const { source, asked } = sourceOf({});
    const run = filler(store, source);

    const busy = await run.pass({ idle: false });
    expect(asked).toEqual(['fresh']);
    expect(busy).toMatchObject({ counted: 1, due: 0 });

    // Nothing fresh is due, but the index is still busy: the old ones keep waiting.
    expect((await run.pass({ idle: false })).counted).toBe(0);

    const first = await run.pass({ idle: true });
    expect(asked.slice(1)).toEqual(['day2', 'day3', 'day4']);
    expect(first).toMatchObject({ counted: 3, due: 1 });
    await run.pass({ idle: true });
    expect(asked.slice(4)).toEqual(['day5']);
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

describe('what a read leaves behind', () => {
  test('a read stopped at a limit is not stored as if it were whole, and is read on at the next pass', async () => {
    const store = new MemoryCommandStore();
    store.sessions = [session('long', 3 * HOUR, HOUR)];
    const answers: Record<string, CommandCostRead> = { long: { kind: 'cut' } };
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
        cost: costOf([groupRow('test', { usdFirst: 10, usdCarried: 30 })], 60),
      },
      {
        session: 'b',
        finishedAt: ago(HOUR),
        readAt: ago(0),
        cost: costOf([groupRow('test', { usdFirst: 5, usdCarried: 5, slowestMs: 9_000 })], 10, { why: 'cut' }),
      },
      { session: 'c', finishedAt: ago(HOUR), readAt: ago(0), cost: undefined },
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
