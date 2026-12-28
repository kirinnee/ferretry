import { describe, expect, test } from 'bun:test';
import { ownerStanding } from '@ferretry/core-gate/contract/testing';
import type { RouteHandler } from '@ferretry/kernel/contract';
import { owner, testArrival } from '@ferretry/kernel/testing';
import { AntigravityUsageReader } from '../../daemon/lib/usage.ts';
import { antigravityUsageRoutes } from '../../daemon/lib/usage-routes.ts';

/** What the lists are told (the Logins list, Status), and how often agy is asked for it. Made-up numbers. */
const MINUTE = 60_000;
const START = Date.parse('2026-12-28T10:00:00.000Z');
const printed = (fiveHours: number, week: number): string =>
  JSON.stringify({
    command: {
      data: {
        groups: [
          {
            name: 'Garden Models',
            buckets: [
              {
                window: '5h',
                remaining_fraction: fiveHours,
                reset_time: new Date(START + 30 * MINUTE).toISOString(),
              },
              { window: 'weekly', remaining_fraction: week },
            ],
          },
        ],
      },
    },
  });

const made = () => {
  const log = { now: START, runs: 0, says: printed(0.5, 0.8) as string | undefined, installed: true };
  const reader = new AntigravityUsageReader({
    program: async () => (log.installed ? { binary: '/made-up/agy' } : undefined),
    run: async () => {
      log.runs += 1;
      return log.says;
    },
    nowMs: () => log.now,
  });
  return { log, reader };
};
const windows = (left: { last?: { groups: readonly { windows: readonly { window: string; left: number }[] }[] } }) =>
  left.last?.groups.flatMap(group => group.windows.map(each => [each.window, each.left]));

describe('what a list is told', () => {
  test('what is held is answered at once and starts nothing, before the first look and long after it', async () => {
    const { log, reader } = made();
    expect(reader.held()).toEqual({});
    expect(log.runs).toBe(0);
    await reader.left();
    log.now += 20 * MINUTE;
    expect(reader.held().last?.at).toBe(START);
    expect(windows(reader.held())).toEqual([
      ['5h', 0.5],
      ['weekly', 0.8],
    ]);
    expect(log.runs).toBe(1);
  });

  test('lists ask agy at most once a minute together, a failed look included, and together with the sign-in panel', async () => {
    const { log, reader } = made();
    await Promise.all([reader.left(), reader.left(), reader.read()]);
    expect(log.runs).toBe(1);
    log.now += MINUTE - 1;
    await reader.left();
    expect(log.runs).toBe(1);
    log.now += 1;
    log.says = undefined;
    await reader.left();
    expect(log.runs).toBe(2);
    // The sign-in panel may try a failure again after ten seconds, as before; a list may not.
    log.now += 11_000;
    await reader.left();
    expect(log.runs).toBe(2);
    await reader.read();
    expect(log.runs).toBe(3);
  });

  test('a machine that never gave numbers is told nothing about, whatever the reason: nobody can say that it is signed in', async () => {
    const silent = made();
    silent.log.says = undefined;
    expect(await silent.reader.left()).toEqual({});
    const unreadable = made();
    unreadable.log.says = 'Please sign in';
    expect(await unreadable.reader.left()).toEqual({});
    const without = made();
    without.log.installed = false;
    expect(await without.reader.left()).toEqual({});
    expect(without.log.runs).toBe(0);
  });

  test('one that gave some and does not answer now keeps the last with their time, and says why; the next answer takes both away', async () => {
    const { log, reader } = made();
    await reader.left();
    log.now += 2 * MINUTE;
    log.says = undefined;
    const failed = await reader.left();
    expect(failed.reason).toContain('Antigravity did not answer.');
    expect(failed.last?.at).toBe(START);
    log.now += 2 * MINUTE;
    log.says = printed(0.4, 0.7);
    const again = await reader.left();
    expect(again.reason).toBeUndefined();
    expect(again.last?.at).toBe(START + 4 * MINUTE);
    expect(windows(again)).toEqual([
      ['5h', 0.4],
      ['weekly', 0.7],
    ]);
  });

  test('a window that refilled since the reading is left out: its number is not true any more', async () => {
    const { log, reader } = made();
    await reader.left();
    log.now = START + 30 * MINUTE;
    expect(windows(reader.held())).toEqual([['weekly', 0.8]]);
  });
});

describe('after a sign-in that ended well, maybe with another account', () => {
  test('nothing of the account before is said again, also when agy does not answer, and the next look asks at once', async () => {
    const { log, reader } = made();
    await reader.left();
    reader.forget();
    expect(reader.held()).toEqual({});
    log.says = undefined;
    expect(await reader.left()).toEqual({});
    expect(log.runs).toBe(2);
    log.now += MINUTE;
    log.says = printed(0.9, 0.95);
    expect(windows(await reader.left())).toEqual([
      ['5h', 0.9],
      ['weekly', 0.95],
    ]);
  });

  test('a look that began before it brings the old numbers to nobody, however late it ends', async () => {
    const waits: ((text: string) => void)[] = [];
    const reader = new AntigravityUsageReader({
      program: async () => ({ binary: '/made-up/agy' }),
      run: () => new Promise(resolve => waits.push(resolve)),
      nowMs: () => START,
    });
    const settle = async (): Promise<void> => {
      for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
    };
    const before = reader.left();
    await settle();
    reader.forget();
    const after = reader.left();
    await settle();
    expect(waits).toHaveLength(2);
    waits[0]?.(printed(0.1, 0.1));
    await settle();
    expect(reader.held()).toEqual({});
    waits[1]?.(printed(0.9, 0.95));
    const all = await Promise.all([before, after]);
    for (const told of [...all, reader.held()])
      expect(windows(told)).toEqual([
        ['5h', 0.9],
        ['weekly', 0.95],
      ]);
    expect(waits).toHaveLength(2);
  });
});

describe('the route, asked by a list', () => {
  /** The call as the kernel makes it, with no cast: what a handler is given is held by its type. */
  const ask = (look?: string): Parameters<RouteHandler>[0] => ({
    request: {
      method: 'GET',
      path: '/v1/antigravity/usage',
      query: new Map(look === undefined ? [] : [['look', [look]]]),
      headers: new Map(),
      arrival: testArrival(owner()),
      text: async () => '',
    },
    params: new Map(),
    ...ownerStanding('ui'),
  });
  const last = {
    at: START,
    groups: [{ name: 'Garden Models', windows: [{ window: 'weekly', name: 'Week', left: 1 }] }],
  };

  test('`held` and `now` are two answers, and without the word it is the answer the sign-in panel always had', async () => {
    const route = antigravityUsageRoutes({
      read: async () => ({ state: 'unavailable', reason: 'No answer.' }),
      held: () => ({}),
      left: async () => ({ last }),
    })['GET /v1/antigravity/usage'];
    expect(JSON.parse((await route(ask('held'))).body)).toEqual({});
    expect(JSON.parse((await route(ask('now'))).body)).toEqual({ last });
    expect(JSON.parse((await route(ask())).body)).toEqual({ state: 'unavailable', reason: 'No answer.' });
    await expect((async () => await route(ask('often')))()).rejects.toThrow();
  });
});
