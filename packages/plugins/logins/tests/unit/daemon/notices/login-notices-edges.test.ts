/**
 * P5 coverage of the notices' edges: a close the board refuses, an item that is none of ours, a reminder whose memory was
 * lost, a memory that cannot be written, the memory store over `state`, and the job `registerNotices` adds.
 */
import { describe, expect, it } from 'bun:test';
import { type EntryId, MACHINE_AGENDA_ID, type SourceKey } from '@ferretry/core-asks/contract';
import { FakeAsks } from '@ferretry/core-asks/contract/testing';
import type { Instant } from '@ferretry/std';
import { LOGINS_NOTICES, type NoticesState } from '../../../../contract/index.ts';
import type { LoginsDaemonContext } from '../../../../daemon/lib/health/index.ts';
import { LoginNotices, type LoginNoticeRow, endedEntry } from '../../../../daemon/lib/notices/index.ts';
import { registerNotices } from '../../../../daemon/lib/notices/index.ts';
import { StateNoticeMemory } from '../../../../daemon/lib/notices/memory.ts';

const DAY = 86_400_000;
const T0 = Date.parse('2026-12-08T17:14:00.000Z');
const iso = (ms: number): Instant => new Date(ms).toISOString() as Instant;
const SOURCE = 'daemon' as SourceKey;
const EMPTY: NoticesState = { format: 1, raised: {}, tokenReminded: {}, subscriptionReminded: {} };

const dead: LoginNoticeRow = {
  id: 'claude-4',
  signInCounter: 3,
  ended: { signIn: 3, reason: 'time_limit', since: iso(T0) },
};
const alive: LoginNoticeRow = { id: 'claude-4', signInCounter: 4 };

function build(
  asks: FakeAsks,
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
    const asks = new FakeAsks();
    let current: readonly LoginNoticeRow[] = [dead];
    const { notices, warnings } = build(asks, () => current, {
      read: async () => EMPTY,
      write: async () => {},
    });
    await notices.reconcile();
    asks.close = async () => {
      throw new Error('board refused');
    };
    current = [alive];
    const result = await notices.reconcile();
    expect(result.closed).toBe(0);
    expect(warnings).toEqual(['a login notice could not be closed']);
  });

  it('an open item that is none of the notices is left alone', async () => {
    const asks = new FakeAsks();
    await asks.standing({
      source: SOURCE,
      ref: {},
      entry: 'something-else:1' as EntryId,
      subject: 'not ours',
      why: 'a different notice from the same source',
      raisedBy: { kind: 'daemon' },
      ferret: MACHINE_AGENDA_ID,
    });
    const { notices } = build(asks, () => [alive], { read: async () => EMPTY, write: async () => {} });
    expect(await notices.reconcile()).toEqual({ raised: 0, closed: 0, reminded: 0 });
  });

  it('a reminder already on the board is not said twice when its memory was lost', async () => {
    const asks = new FakeAsks();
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
    expect(await asks.open({ source: SOURCE, state: 'open' })).toHaveLength(1);
  });

  it('a memory that cannot be written is warned about once, and the pass still answers', async () => {
    const asks = new FakeAsks();
    const { notices, warnings } = build(asks, () => [dead], {
      read: async () => EMPTY,
      write: async () => {
        throw new Error('disk full');
      },
    });
    expect((await notices.reconcile()).raised).toBe(1);
    await notices.reconcile();
    expect(warnings).toEqual(['the login notices memory could not be written']);
    expect(endedEntry('claude-4', 3)).toBe('login-ended:claude-4:3');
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
    const asks = new FakeAsks();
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
    expect(await asks.open({ source: SOURCE, state: 'open' })).toHaveLength(1);
    expect(stored.raised).toEqual({ 'claude-4': 3 });
  });
});
