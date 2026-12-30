/**
 * P5 coverage of the notices' edges: a close the board refuses, an item that is none of ours, a reminder whose memory was
 * lost, a memory that cannot be written, the memory store over `state`, and the job `registerNotices` adds.
 */
import { describe, expect, it } from 'bun:test';
import type { AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import type { Instant } from '@ferretry/std';
import { LOGINS_NOTICES, type NoticesState } from '../../../../contract/index.ts';
import type { LoginsDaemonContext } from '../../../../daemon/lib/health/index.ts';
import { LoginNotices, type LoginNoticeRow, endedEntry } from '../../../../daemon/lib/notices/index.ts';
import { registerNotices } from '../../../../daemon/lib/notices/index.ts';
import { StateNoticeMemory } from '../../../../daemon/lib/notices/memory.ts';

const DAY = 86_400_000;
const T0 = Date.parse('2026-12-08T17:14:00.000Z');
const iso = (ms: number): Instant => new Date(ms).toISOString() as Instant;
const freshAsks = (): AsksApiV2 => new StubAsksV2Store().view('logins');
const EMPTY: NoticesState = { format: 1, raised: {}, tokenReminded: {}, subscriptionReminded: {} };

const dead: LoginNoticeRow = {
  id: 'claude-4',
  signInCounter: 3,
  ended: { signIn: 3, reason: 'time_limit', since: iso(T0) },
};
const alive: LoginNoticeRow = { id: 'claude-4', signInCounter: 4 };

function build(
  asks: AsksApiV2,
  rows: () => readonly LoginNoticeRow[],
  memory: { read(): Promise<NoticesState>; write(next: NoticesState): Promise<void> },
  now: () => number = () => T0,
) {
  const warnings: string[] = [];
  const notices = new LoginNotices({
    asks: () => asks,
    reader: { rows: async () => rows() },
    memory,
    subscriptionReminders: false,
    nowMs: now,
    warn: message => warnings.push(message),
  });
  return { notices, warnings };
}

describe('the notices edges', () => {
  it('a close the board refuses is warned about, and the next pass is not stopped', async () => {
    const asks = freshAsks();
    let current: readonly LoginNoticeRow[] = [dead];
    let kept: NoticesState = EMPTY;
    const { notices, warnings } = build(asks, () => current, {
      read: async () => kept,
      write: async next => {
        kept = next;
      },
    });
    await notices.reconcile();
    (asks as { close: AsksApiV2['close'] }).close = async () => {
      throw new Error('board refused');
    };
    current = [alive];
    const result = await notices.reconcile();
    expect(result.closed).toBe(0);
    expect(warnings).toEqual(['a login notice could not be closed']);
  });

  it('an open item that is none of the notices is left alone', async () => {
    const asks = freshAsks();
    await asks.raise(
      {
        kind: 'notice',
        title: 'not ours',
        why: 'a different notice from the same raiser',
        about: { kind: 'machine' },
        raisedBy: 'daemon',
      },
      { requestId: 'other-1', raiseKey: 'something-else:1', mode: 'standing' },
    );
    const { notices } = build(asks, () => [alive], { read: async () => EMPTY, write: async () => {} });
    expect(await notices.reconcile()).toEqual({ raised: 0, closed: 0, reminded: 0 });
  });

  it('a reminder already on the board is not said twice when its memory was lost', async () => {
    const asks = freshAsks();
    let state: NoticesState = EMPTY;
    const memory = {
      read: async () => state,
      write: async (next: NoticesState) => {
        state = next;
      },
    };
    const rows = [{ ...alive, tokenIssuedAt: iso(T0) }];
    const { notices } = build(
      asks,
      () => rows,
      memory,
      () => T0 + 360 * DAY,
    );
    expect((await notices.reconcile()).reminded).toBe(1);
    state = EMPTY;
    expect((await notices.reconcile()).reminded).toBe(0);
    expect(Object.keys(state.tokenReminded)).toEqual(['claude-4']);
    expect((await asks.find({ in: 'machine-own', type: ['notice'], state: ['open'] })).rows).toHaveLength(1);
  });

  it('a memory that cannot be written is warned about once, and the pass still answers', async () => {
    const asks = freshAsks();
    const { notices, warnings } = build(asks, () => [dead], {
      read: async () => EMPTY,
      write: async () => {
        throw new Error('disk full');
      },
    });
    expect((await notices.reconcile()).raised).toBe(1);
    await notices.reconcile();
    expect(warnings).toEqual(['the login notices memory could not be written']);
    expect(endedEntry('claude-4', 3)).toBe('logins.login-ended:claude-4:3');
  });
});

describe('the notices memory over state', () => {
  const ok = <T>(value: T) => ({ ok: true as const, value });

  it('reads what state holds', async () => {
    const held: NoticesState = { ...EMPTY, raised: { 'claude-4': 3 } };
    const memory = new StateNoticeMemory({
      read: (async () => ok(held)) as never,
      update: (async () => ok(held)) as never,
    });
    expect(await memory.read()).toEqual(held);
  });

  it('reads a missing, damaged or refused file as empty', async () => {
    const damaged = { ok: false, error: { file: 'notices.json', reason: 'unparsable', sentence: 'x' } };
    for (const read of [async () => ok(undefined), async () => damaged, async () => Promise.reject(new Error('io'))]) {
      const memory = new StateNoticeMemory({ read: read as never, update: (async () => ok(EMPTY)) as never });
      expect(await memory.read()).toEqual(EMPTY);
    }
  });

  it('writes through update, and a refused write throws', async () => {
    const seen: unknown[] = [];
    const written = new StateNoticeMemory({
      read: (async () => ok(EMPTY)) as never,
      update: (async (file: unknown, fn: (current: undefined) => NoticesState) => {
        seen.push(file, fn(undefined));
        return ok(EMPTY);
      }) as never,
    });
    const next: NoticesState = { ...EMPTY, raised: { 'claude-4': 4 } };
    await written.write(next);
    expect(seen).toEqual([LOGINS_NOTICES, next]);

    const refused = new StateNoticeMemory({
      read: (async () => ok(EMPTY)) as never,
      update: (async () => ({ ok: false, error: { file: 'notices.json', reason: 'io', sentence: 'x' } })) as never,
    });
    await expect(refused.write(next)).rejects.toThrow('the login notices memory could not be written');
  });
});

describe('registerNotices', () => {
  it('adds the one job, and the job runs a pass', async () => {
    const asks = freshAsks();
    const jobs: { id: string; schedule: unknown; run: (signal: AbortSignal) => Promise<void> }[] = [];
    let stored: NoticesState = EMPTY;
    const context = {
      kernel: {
        clock: { nowMs: () => T0 },
        jobs: { add: (job: (typeof jobs)[number]) => void jobs.push(job) },
        log: { warn: () => {} },
        state: {
          read: async () => ({ ok: true, value: stored }),
          update: async (_file: unknown, fn: (current: NoticesState | undefined) => NoticesState) => {
            stored = fn(stored);
            return { ok: true, value: stored };
          },
        },
      },
      uses: { asks: { current: () => asks } },
    } as unknown as LoginsDaemonContext;
    registerNotices(context, { rows: async () => [dead] });
    expect(jobs.map(job => job.id)).toEqual(['logins.notices']);
    await jobs[0]?.run(new AbortController().signal);
    expect((await asks.find({ in: 'machine-own', type: ['notice'], state: ['open'] })).rows).toHaveLength(1);
    expect(stored.raised).toEqual({ 'claude-4': 3 });
  });

  it('forgets by itself what an older build remembered about the line on automatic moves, and keeps what it remembers of the logins', async () => {
    const asks = freshAsks();
    let stored: NoticesState = {
      ...EMPTY,
      raised: { 'moves:allowed': 5, 'moves:jobs': 5, 'moves:jobs-stop': 5, 'moves:fresh': 1, 'claude-4': 3 },
    };
    const notices = new LoginNotices({
      asks: () => asks,
      reader: { rows: async () => [dead] },
      memory: {
        read: async () => stored,
        write: async next => {
          stored = next;
        },
      },
      nowMs: () => T0,
      warn: () => {},
    });
    await notices.reconcile();
    expect(stored.raised).toEqual({ 'claude-4': 3 });
  });

  /** An item of the three the older build raised once about automatic moves, as it left them: the program's own standing notice under the exact key. */
  const OLD_KEYS = ['logins.moves-allowed', 'logins.moves-jobs', 'logins.moves-stop-jobs'] as const;
  const raiseOld = async (asks: AsksApiV2) => {
    for (const key of OLD_KEYS)
      await asks.raise(
        {
          kind: 'notice',
          title: 'An old line',
          why: 'Nothing to do.',
          urgency: 1,
          about: { kind: 'machine' },
          raisedBy: 'daemon',
        },
        { requestId: `old:${key}`, raiseKey: key as never, mode: 'standing' },
      );
  };
  const oldOpen = async (asks: AsksApiV2) =>
    (await asks.find({ keyPrefix: 'logins.moves-', state: ['open'] })).rows.length;

  it('closes an open item under each of the three old keys as withdrawn in one pass, and a second pass closes nothing', async () => {
    const asks = freshAsks();
    await raiseOld(asks);
    expect(await oldOpen(asks)).toBe(3);
    const { notices, warnings } = build(asks, () => [alive], { read: async () => EMPTY, write: async () => {} });
    expect(await notices.reconcile()).toEqual({ raised: 0, closed: 3, reminded: 0 });
    expect(await oldOpen(asks)).toBe(0);
    const closed = (await asks.find({ keyPrefix: 'logins.moves-', state: ['answered', 'dismissed', 'archived'] })).rows;
    expect(closed).toHaveLength(3);
    const shown = await Promise.all(closed.map(async row => await asks.show(row.id)));
    expect(shown.map(each => each?.raiseKey).sort()).toEqual([...OLD_KEYS].sort());
    expect(shown.map(each => each?.closeReason)).toEqual(['withdrawn', 'withdrawn', 'withdrawn']);
    expect(await notices.reconcile()).toEqual({ raised: 0, closed: 0, reminded: 0 });
    expect(warnings).toEqual([]);
  });

  it('says a close that fails once, in one line, tries again at the next pass, and then closes all three', async () => {
    const asks = freshAsks();
    await raiseOld(asks);
    const close = asks.close.bind(asks);
    let refused = 0;
    (asks as { close: AsksApiV2['close'] }).close = async (...args) => {
      if (refused < 2) {
        refused += 1;
        throw new Error('board refused');
      }
      return await close(...args);
    };
    const { notices, warnings } = build(asks, () => [alive], { read: async () => EMPTY, write: async () => {} });
    expect((await notices.reconcile()).closed).toBe(0);
    expect(warnings).toEqual(['the old line about automatic moves could not be closed']);
    expect(await oldOpen(asks)).toBe(3);
    // The next pass tries again, is refused again, and does not say it a second time.
    expect((await notices.reconcile()).closed).toBe(0);
    expect(warnings).toHaveLength(1);
    expect(refused).toBe(2);
    expect(await notices.reconcile()).toEqual({ raised: 0, closed: 3, reminded: 0 });
    expect(await oldOpen(asks)).toBe(0);
    expect(warnings).toHaveLength(1);
  });
});
