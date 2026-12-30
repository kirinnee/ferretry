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
        identity: { daemonId: 'machine-1' },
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
    registerNotices(
      context,
      { rows: async () => [dead] },
      { noLoginEver: async () => false, noticesShown: () => true },
    );
    expect(jobs.map(job => job.id)).toEqual(['logins.notices']);
    await jobs[0]?.run(new AbortController().signal);
    expect((await asks.find({ in: 'machine-own', type: ['notice'], state: ['open'] })).rows).toHaveLength(1);
    expect(stored.raised).toEqual({ 'claude-4': 3 });
  });

  /** Two logins nobody answered for, the job, and a clock whose wait the test ends itself. */
  const twoLogins = () => {
    const asks = freshAsks();
    const jobs: { run: (signal: AbortSignal) => Promise<void> }[] = [];
    const kicked: string[] = [];
    const late: (() => void)[] = [];
    const held: { state: NoticesState; agenda: boolean } = { state: EMPTY, agenda: true };
    const context = {
      kernel: {
        identity: { daemonId: 'machine-1' },
        clock: {
          nowMs: () => T0,
          after: (_delay: unknown, fn: () => void) => {
            late.push(fn);
            return () => {};
          },
        },
        jobs: { add: (job: (typeof jobs)[number]) => void jobs.push(job), kick: (id: string) => void kicked.push(id) },
        log: { warn: () => {} },
        state: {
          read: async () => ({ ok: true, value: held.state }),
          update: async (_file: unknown, fn: (current: NoticesState | undefined) => NoticesState) => {
            held.state = fn(held.state);
            return { ok: true, value: held.state };
          },
        },
      },
      uses: { asks: { current: () => asks } },
    } as unknown as LoginsDaemonContext;
    const rows = ['home', 'work'].map(id => ({ id, place: 'codex openai ', moves: 'unset' as const }));
    const { jobsUnderMoves } = registerNotices(
      context,
      { rows: async () => rows },
      { noLoginEver: async () => false, noticesShown: () => held.agenda },
    );
    return {
      ...{ asks, held, kicked, late, jobsUnderMoves },
      look: async () => await jobs[0]?.run(new AbortController().signal),
    };
  };

  it('looks again at once when it is told whom to ask about background jobs', async () => {
    const w = twoLogins();
    await w.look();
    expect(w.held.state.raised).toEqual({});
    w.jobsUnderMoves(async () => ({ says: 'no', minutes: 5 }));
    expect(w.kicked).toEqual(['logins.notices']);
    await w.look();
    expect(w.held.state.raised).toEqual({ 'moves:allowed': T0, 'moves:jobs': T0 });
  });

  it('says nothing of background jobs either while no page shows a notice, and all of it once one does', async () => {
    const w = twoLogins();
    w.held.agenda = false;
    w.jobsUnderMoves(async () => ({ says: 'no', minutes: 5 }));
    await w.look();
    await w.look();
    expect(w.held.state.raised).toEqual({});
    w.held.agenda = true;
    await w.look();
    expect(w.held.state.raised).toEqual({ 'moves:allowed': T0, 'moves:jobs': T0 });
  });

  it('links the pages of Settings it names to this computer: the id comes from the kernel the plugin is given', async () => {
    const w = twoLogins();
    w.jobsUnderMoves(async () => ({ says: 'no', minutes: 5 }));
    await w.look();
    const [line] = (await w.asks.find({ in: 'machine-own', type: ['notice'], state: ['open'] })).rows;
    const context = (await w.asks.show(line?.id as never))?.context ?? '';
    expect(context).toContain('[Settings › Logins](/d/machine-1/settings/logins/logins)');
    expect(context).toContain('[Settings › Warden](/d/machine-1/settings/warden)');
  });

  it('stands at the second look when nobody brings an answer, and at the end of a short wait when the answer never comes', async () => {
    const off = twoLogins();
    await off.look();
    await off.look();
    expect(off.held.state.raised).toEqual({ 'moves:allowed': T0 });

    const silent = twoLogins();
    silent.jobsUnderMoves(async () => await new Promise<undefined>(() => {}));
    const look = silent.look();
    for (let turn = 0; turn < 1_000 && silent.late.length === 0; turn += 1) await Promise.resolve();
    silent.late[0]?.();
    await look;
    expect(silent.held.state.raised).toEqual({ 'moves:allowed': T0 });
  });
});
