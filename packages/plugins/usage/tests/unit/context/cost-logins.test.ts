/**
 * WHICH SIGN-IN A CALL RAN ON. A same-harness move resumes the conversation under another login, so what the session spent
 * before the move belongs to the login it left. The fold stamps each call with the login in force at the call's own time
 * (read from the session's move history), and a move the fold had not seen yet makes it read again.
 */
import { describe, expect, test } from 'bun:test';
import type { FerretId, FerretSummary } from '@ferretry/core-ferrets/contract';
import { ok } from '@ferretry/std';
import type { SessionSpend } from '../../../contract/index.ts';
import { FoldReads } from '../../../daemon/lib/context/fold-reads.ts';
import { emptyFold, type FerretFold, type LoginTimeline } from '../../../daemon/lib/context/fold-state.ts';
import { buildLiveCost } from '../../../daemon/lib/context/live-cost.ts';
import { rollByLogin, rollWindows } from '../../../daemon/lib/context/rolling.ts';
import { foldEvents } from '../../../daemon/lib/context/turn-fold.ts';
import { CATALOG, T0, usage } from '../../support/context-fixtures.ts';

const MINUTE = 60;
const CALL = 6_000;
const nowAt = (seconds: number): number => T0 + seconds * 1_000;
const moved = (...moves: readonly [seconds: number, to: string][]): LoginTimeline => ({
  first: 'login-a',
  moves: moves.map(([seconds, to]) => ({ at: nowAt(seconds), to })),
});
const run = (events: Parameters<typeof foldEvents>[1], timeline: LoginTimeline | undefined): FerretFold => {
  const fold = emptyFold();
  foldEvents(fold, events, CATALOG, timeline);
  return fold;
};

describe('each call is booked to the login in force when it ran', () => {
  test('splits one 15-minute bucket at a move that falls inside it', () => {
    // Arrange: two calls before the move, one after, all in the same bucket.
    const fold = run(
      [
        usage(2 * MINUTE, { messageId: 'a1' }),
        usage(4 * MINUTE, { messageId: 'a2' }),
        usage(6 * MINUTE, { messageId: 'b1' }),
      ],
      moved([5 * MINUTE, 'login-b']),
    );

    // Act
    const byLogin = rollByLogin(fold.windows, nowAt(10 * MINUTE))['1h'];

    // Assert
    expect(byLogin.get('login-a')).toEqual({ usdMicros: 2 * CALL, calls: 2, unpricedCalls: 0 });
    expect(byLogin.get('login-b')).toEqual({ usdMicros: CALL, calls: 1, unpricedCalls: 0 });
    expect(rollWindows(fold.windows, nowAt(10 * MINUTE))['1h'].get('sonnet-x')?.calls).toBe(3);
  });

  test('books a call made exactly at the move to the login it went to', () => {
    const fold = run([usage(5 * MINUTE, { messageId: 'edge' })], moved([5 * MINUTE, 'login-b']));
    expect([...rollByLogin(fold.windows, nowAt(10 * MINUTE))['1h'].keys()]).toEqual(['login-b']);
  });

  test('follows A to B to C, and books a session that never moved to the one login', () => {
    const events = [
      usage(0, { messageId: 'a' }),
      usage(10 * MINUTE, { messageId: 'b' }),
      usage(20 * MINUTE, { messageId: 'c' }),
    ];
    const moves = run(events, moved([5 * MINUTE, 'login-b'], [15 * MINUTE, 'login-c']));
    expect([...rollByLogin(moves.windows, nowAt(30 * MINUTE))['1h'].keys()].sort()).toEqual([
      'login-a',
      'login-b',
      'login-c',
    ]);
    const still = run(events, { first: 'login-a', moves: [] });
    expect([...rollByLogin(still.windows, nowAt(30 * MINUTE))['1h'].keys()]).toEqual(['login-a']);
  });

  test('keeps a repeated record of a request on the login its first record ran on', () => {
    // Arrange: the reply is written, the session moves, and the same reply is written again as it grew.
    const fold = run(
      [usage(MINUTE, { messageId: 'x', output: 100 }), usage(10 * MINUTE, { messageId: 'x', output: 200 })],
      moved([5 * MINUTE, 'login-b']),
    );

    // Assert
    expect([...rollByLogin(fold.windows, nowAt(20 * MINUTE))['1h'].entries()]).toEqual([
      ['login-a', { usdMicros: CALL, calls: 1, unpricedCalls: 0 }],
    ]);
  });

  test('puts a call in an explicit unknown bucket when the history could not be read, never on the current login', () => {
    const fold = run([usage(MINUTE, { messageId: 'u' })], undefined);
    expect(rollByLogin(fold.windows, nowAt(10 * MINUTE))['1h'].get('')).toEqual({
      usdMicros: CALL,
      calls: 1,
      unpricedCalls: 0,
    });
  });
});

describe('the rows by login', () => {
  const ferret = {
    id: 'lead' as FerretId,
    name: 'lead-name',
    state: 'working',
    login: 'login-b',
  } as unknown as FerretSummary;
  const read = (fold: FerretFold): SessionSpend => ({
    status: 'read',
    turns: 0,
    calls: fold.totals.calls,
    inputTokens: 0,
    cachedInputTokens: 0,
    outputTokens: 0,
    cost: { usdMicros: fold.totals.costMicros, unpricedCalls: 0 },
  });

  test('charge the past to the login that ran it, not to the login the session is on now', () => {
    // Arrange: the lead is on login-b now, but two of its three calls ran on login-a.
    const fold = run(
      [
        usage(MINUTE, { messageId: 'a1' }),
        usage(2 * MINUTE, { messageId: 'a2' }),
        usage(8 * MINUTE, { messageId: 'b1' }),
      ],
      moved([5 * MINUTE, 'login-b']),
    );

    // Act
    const cost = buildLiveCost({
      ferrets: [ferret],
      spend: new Map([['lead', read(fold)]]),
      windowsOf: () => ({ windows: fold.windows, truncated: false }),
      nowMs: nowAt(10 * MINUTE),
      mayRead: () => true,
    });

    // Assert
    const rows = Object.fromEntries(cost.logins.map(row => [row.id, row]));
    expect(rows['login-a']?.windows['1h']).toEqual({ usdMicros: 2 * CALL, calls: 2, unpricedCalls: 0 });
    expect(rows['login-b']?.windows['1h']).toEqual({ usdMicros: CALL, calls: 1, unpricedCalls: 0 });
    expect(cost.windows['1h'].usdMicros).toBe(3 * CALL);
  });

  test('name the unknown bucket in words', () => {
    const fold = run([usage(MINUTE, { messageId: 'u' })], undefined);
    const cost = buildLiveCost({
      ferrets: [ferret],
      spend: new Map([['lead', read(fold)]]),
      windowsOf: () => ({ windows: fold.windows, truncated: false }),
      nowMs: nowAt(10 * MINUTE),
      mayRead: () => true,
    });
    expect(cost.logins.map(row => [row.id, row.label])).toEqual([['(none)', 'no sign-in recorded for these calls']]);
  });
});

describe('a move the fold has not seen', () => {
  const page = (all: ReturnType<typeof usage>[], from: number) =>
    ok({
      v: 1 as const,
      file: 'invented',
      from,
      spendFromOffset: 0,
      end: from === 0 ? 1_000_000 : 1_000_000,
      size: 1_000_000,
      events: all.filter(event => event.offset >= from),
    });
  const subject = (timeline: () => LoginTimeline | undefined) => {
    const stored = new Map<string, FerretFold>();
    const fetched: number[] = [];
    const events = [usage(MINUTE, { messageId: 'a1' }), usage(8 * MINUTE, { messageId: 'a2' })];
    const reads = new FoldReads({
      events: async (_ferret, options) => {
        fetched.push(options.from ?? 0);
        return page(events, options.from ?? 0) as never;
      },
      store: {
        read: async ferret => stored.get(ferret),
        write: async (ferret, fold) => {
          stored.set(ferret, fold);
        },
        remove: ferret => void stored.delete(ferret),
      },
      logins: async () => timeline(),
      nowMs: () => nowAt(60 * MINUTE),
      yieldToLoop: async () => undefined,
      pageBytes: 1_000_000,
    });
    return { reads, fetched };
  };
  const readLogins = async (reads: FoldReads) => {
    const read = await reads.read('lead' as FerretId, CATALOG, false, {
      bytes: 10_000_000,
      deadline: Number.MAX_SAFE_INTEGER,
    });
    return [...rollByLogin(read.fold.windows, nowAt(30 * MINUTE))['1h'].entries()].map(([login, row]) => [
      login,
      row.calls,
    ]);
  };

  test('is read again from the start when it fell inside what the fold already counted', async () => {
    // Arrange: read once with no move, then the session turns out to have moved between its two calls.
    let timeline: LoginTimeline = { first: 'login-a', moves: [] };
    const { reads } = subject(() => timeline);
    expect(await readLogins(reads)).toEqual([['login-a', 2]]);

    // Act
    timeline = moved([5 * MINUTE, 'login-b']);

    // Assert
    expect(await readLogins(reads)).toEqual([
      ['login-a', 1],
      ['login-b', 1],
    ]);
  });

  test('is read again from the start even when it is after everything the fold counted: a fold is never reused across a changed history', async () => {
    // Arrange
    let timeline: LoginTimeline = { first: 'login-a', moves: [] };
    const { reads, fetched } = subject(() => timeline);
    await readLogins(reads);
    const before = fetched.length;

    // Act: a move later than the last call the fold holds
    timeline = moved([30 * MINUTE, 'login-b']);
    await readLogins(reads);

    // Assert: the fold booked under the old history is discarded, and the transcript is read from its start
    expect(fetched.slice(before)[0]).toBe(0);
  });
});
