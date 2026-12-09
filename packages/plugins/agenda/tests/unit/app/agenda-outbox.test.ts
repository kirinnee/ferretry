/**
 * THE AGENDA ANSWER OUTBOX (F7974, PR 5), through the half's one client over a scripted daemon that behaves like the real
 * one where it matters: it applies an answer ONCE per request id and answers a repeat of that id with the first result
 * (`replayed: true`, PR 4). Time is injected: a manual timer list and a fixed random, so backoff is read, never waited for.
 */
import { describe, expect, it } from 'bun:test';
import { DaemonAgendaClient } from '../../../app/lib/agenda-client.ts';
import {
  AgendaOutbox,
  type AgendaOutboxBackend,
  type AgendaOutboxEntry,
  type AgendaOutboxLocks,
  type AgendaOutboxOptions,
  MemoryAgendaOutboxBackend,
  backoffDelay,
  browserAgendaOutboxLocks,
  isWaitingFailure,
} from '../../../app/features/outbox/agenda-outbox.ts';
import { daemonConnection, daemonSessionScope } from '../../../app/shell.ts';
import { callFromFetch, type TestFetch } from '../../support/app/call-from-fetch.ts';

const daemonA = daemonConnection({ daemonId: 'daemon-a' });
const scopeA = daemonSessionScope(daemonA, 'ferret-1');

const board = (updatedAt = '2026-07-31T00:00:00.000Z', count = 0) => ({
  v: 1,
  sessionId: 'ferret-1',
  items: Array.from({ length: count }, (_, index) => ({
    id: `A${index + 1}`,
    source: 'question',
    sourceRef: null,
    subject: `Question ${index + 1}`,
    why: 'A decision is needed.',
    waitingSince: '2026-07-31T00:00:00.000Z',
    howToResolve: 'Choose an option.',
    raisedBy: 'human',
    raisedBySession: null,
    raisedByName: null,
  })),
  resolved: [],
  count,
  parseErrors: 0,
  updatedAt,
});

const json = (value: unknown, status = 200): Response =>
  new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });

/** The daemon: applies each request id once; a repeat gets the first result, flagged `replayed`. */
class ScriptedDaemon {
  /** `down`: nothing arrives. `lose-reply`: the request arrives and is applied, the reply is lost. `up`: all is well. */
  mode: 'up' | 'down' | 'lose-reply' = 'up';
  /** A status to answer every POST with instead (a refusal or a failure). */
  refuse: { readonly status: number; readonly error: string; readonly code?: string } | null = null;
  /** How many board reads (GET) reached the daemon: a "may have applied" answer is followed by one. */
  reads = 0;
  applied = 0;
  /** Answer a repeat of a known id as the daemon does for an answer too big to keep. */
  unkept = false;
  readonly results = new Map<string, unknown>();
  /** The request id of every POST that reached the daemon, in order. */
  readonly arrived: string[] = [];
  /** The request id of every POST the client made, reached or not. */
  readonly attempted: string[] = [];

  readonly fetcher: TestFetch = async (_url, init) => {
    if (init.method !== 'POST') {
      this.reads += 1;
      return json(board());
    }
    const id = new Headers(init.headers).get('x-fy-request-id') ?? '';
    this.attempted.push(id);
    if (this.mode === 'down') throw new TypeError('Failed to fetch');
    this.arrived.push(id);
    if (this.refuse !== null)
      return json(
        { error: this.refuse.error, ...(this.refuse.code === undefined ? {} : { code: this.refuse.code }) },
        this.refuse.status,
      );
    const known = this.results.get(id);
    if (known !== undefined) {
      if (this.mode === 'lose-reply') throw new TypeError('Failed to fetch');
      if (this.unkept)
        return json({
          replayed: true,
          answerKept: false,
          reconcile: 'GET /v1/ferrets/:ferretId/agenda',
          note: 'too big to keep',
        });
      return json({ ...(known as object), replayed: true });
    }
    this.applied += 1;
    const result = board('2026-07-31T01:00:00.000Z', 0);
    this.results.set(id, result);
    if (this.mode === 'lose-reply') throw new TypeError('Failed to fetch');
    return json(result);
  };
}

/** A manual clock: timers run only when the test says so. */
const manualTimers = () => {
  const pending = new Map<number, { run: () => void; ms: number }>();
  let next = 0;
  return {
    pending,
    setTimer: (run: () => void, ms: number): unknown => {
      next += 1;
      pending.set(next, { run, ms });
      return next;
    },
    clearTimer: (handle: unknown): void => void pending.delete(handle as number),
    /** Runs every timer now due (all of them), oldest first. */
    fire: (): void => {
      for (const [handle, timer] of [...pending]) {
        pending.delete(handle);
        timer.run();
      }
    },
  };
};

const settle = async (): Promise<void> => {
  for (let spin = 0; spin < 8; spin += 1) await new Promise(resolve => setTimeout(resolve, 0));
};

const clientOver = (
  daemon: ScriptedDaemon,
  backend: AgendaOutboxBackend = new MemoryAgendaOutboxBackend(),
  timers = manualTimers(),
  extra: Partial<AgendaOutboxOptions> = {},
) => {
  let sequence = 0;
  const mint = (): string => {
    sequence += 1;
    return `req-${sequence}`;
  };
  const client = new DaemonAgendaClient(undefined, callFromFetch(daemon.fetcher), undefined, {
    backend,
    random: () => 0.5,
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
    mintId: mint,
    ...extra,
  });
  return { client, timers, backend };
};

/** Whether a promise has settled yet, without waiting on it. */
const state = async (promise: Promise<unknown>): Promise<'pending' | 'resolved' | 'rejected'> =>
  await Promise.race([
    promise.then(
      () => 'resolved' as const,
      () => 'rejected' as const,
    ),
    new Promise<'pending'>(resolve => setTimeout(() => resolve('pending'), 20)),
  ]);

describe('the answer outbox', () => {
  it('keeps an answer given with no signal and sends it exactly once when the signal is back', async () => {
    const daemon = new ScriptedDaemon();
    daemon.mode = 'down';
    const { client } = clientOver(daemon);

    const answering = client.dismiss(daemonA, scopeA, 'A1');
    await settle();
    expect(await state(answering)).toBe('pending');
    expect(daemon.applied).toBe(0);
    expect(client.outbox.snapshot().map(entry => [entry.itemId, entry.phase])).toEqual([['A1', 'queued']]);

    daemon.mode = 'up';
    await client.outbox.drainDaemon('daemon-a');
    await answering;
    expect(daemon.applied).toBe(1);
    expect(client.outbox.snapshot()).toEqual([]);
    // Nothing is left to send again.
    await client.outbox.drainAll();
    expect(daemon.applied).toBe(1);
  });

  it('sends every resend under the one request id the answer was minted', async () => {
    const daemon = new ScriptedDaemon();
    daemon.mode = 'down';
    const { client, timers } = clientOver(daemon);

    const answering = client.dismiss(daemonA, scopeA, 'A1');
    await settle();
    timers.fire();
    await settle();
    timers.fire();
    await settle();
    daemon.mode = 'up';
    await client.outbox.drainDaemon('daemon-a');
    await answering;

    expect(daemon.attempted.length).toBeGreaterThanOrEqual(3);
    expect(new Set(daemon.attempted)).toEqual(new Set(['req-1']));
  });

  it('shows "sent", not "not sent", when the blackout came AFTER the daemon applied the answer', async () => {
    const daemon = new ScriptedDaemon();
    daemon.mode = 'lose-reply';
    const { client } = clientOver(daemon);

    const answering = client.dismiss(daemonA, scopeA, 'A1');
    await settle();
    expect(daemon.applied).toBe(1);
    expect(await state(answering)).toBe('pending');

    daemon.mode = 'up';
    await client.outbox.drainDaemon('daemon-a');
    // The resend found its receipt: the answer is settled as sent, and was applied once.
    await answering;
    expect(daemon.applied).toBe(1);
    expect(daemon.arrived).toEqual(['req-1', 'req-1']);
    expect(client.outbox.snapshot()).toEqual([]);
    expect(client.outbox.refusals()).toEqual([]);
  });

  it('stops on a refusal and says the daemon’s own words (a 409 ask_changed, a 403 grant)', async () => {
    for (const [status, error] of [
      [409, 'The ask changed; read it again.'],
      [403, 'This device may not answer.'],
    ] as const) {
      const daemon = new ScriptedDaemon();
      daemon.refuse = { status, error };
      const { client, timers } = clientOver(daemon);

      await expect(client.dismiss(daemonA, scopeA, 'A1')).rejects.toThrow(error);
      expect(daemon.attempted).toEqual(['req-1']);
      expect(client.outbox.snapshot()).toEqual([]);
      expect(timers.pending.size).toBe(0);
    }
  });

  it('keeps an answer queued, and tries again by backoff, on 401, 408, 425, 429, 5xx and a dropped link', async () => {
    for (const status of [401, 408, 425, 429, 500, 503]) {
      const daemon = new ScriptedDaemon();
      daemon.refuse = { status, error: 'not now' };
      const { client, timers } = clientOver(daemon);

      const answering = client.dismiss(daemonA, scopeA, 'A1');
      await settle();
      expect(await state(answering)).toBe('pending');
      expect(client.outbox.snapshot()).toHaveLength(1);
      expect(timers.pending.size).toBe(1);

      daemon.refuse = null;
      timers.fire();
      await answering;
      expect(daemon.applied).toBe(1);
    }
  });

  it('refuses an answer the protocol does not allow before anything is stored or sent', async () => {
    const daemon = new ScriptedDaemon();
    const { client, backend } = clientOver(daemon);

    await expect(client.dismiss(daemonA, scopeA, '')).rejects.toThrow();
    // A later read is not held behind it either.
    await client.revalidate(daemonA, scopeA);
    expect(daemon.attempted).toEqual([]);
    expect(await backend.all()).toEqual([]);
    expect(client.outbox.snapshot()).toEqual([]);
  });

  it('sends one ferret’s answers one at a time, oldest first, and holds the later ones behind a queued one', async () => {
    const daemon = new ScriptedDaemon();
    daemon.mode = 'down';
    const { client } = clientOver(daemon);

    const first = client.dismiss(daemonA, scopeA, 'A1');
    const second = client.resolve(daemonA, scopeA, 'A2');
    await settle();
    expect(daemon.attempted).toEqual(['req-1']);

    daemon.mode = 'up';
    await client.outbox.drainDaemon('daemon-a');
    await Promise.all([first, second]);
    expect(daemon.arrived).toEqual(['req-1', 'req-2']);
    expect(daemon.applied).toBe(2);
  });

  it('survives a reload: what a previous page queued is sent, once, by the next', async () => {
    const backend = new MemoryAgendaOutboxBackend();
    const daemon = new ScriptedDaemon();
    daemon.mode = 'down';
    const before = clientOver(daemon, backend);
    void before.client.dismiss(daemonA, scopeA, 'A1').catch(() => undefined);
    await settle();
    expect(await backend.all()).toHaveLength(1);

    // A new page: a new client over the same storage, the machine reachable now.
    daemon.mode = 'up';
    const after = clientOver(daemon, backend);
    await after.client.outbox.start();
    await settle();
    expect(daemon.applied).toBe(1);
    expect(await backend.all()).toEqual([]);
  });

  it('is wiped by the person’s own unpair: nothing is stored, nothing is sent, the waiting caller is told', async () => {
    const backend = new MemoryAgendaOutboxBackend();
    const daemon = new ScriptedDaemon();
    daemon.mode = 'down';
    const { client, timers } = clientOver(daemon, backend);
    const answering = client.dismiss(daemonA, scopeA, 'A1');
    const told = answering.then(
      () => 'sent',
      (failure: Error) => failure.message,
    );
    await settle();
    expect(await backend.all()).toHaveLength(1);

    await client.outbox.wipe('daemon-a');
    expect(await told).toContain('no longer paired');
    expect(await backend.all()).toEqual([]);
    expect(client.outbox.snapshot()).toEqual([]);
    expect(timers.pending.size).toBe(0);

    daemon.mode = 'up';
    await client.outbox.drainAll();
    expect(daemon.arrived).toEqual([]);
  });

  it('wipes only that machine’s answers', async () => {
    const backend = new MemoryAgendaOutboxBackend();
    const daemon = new ScriptedDaemon();
    daemon.mode = 'down';
    const { client } = clientOver(daemon, backend);
    const other = daemonConnection({ daemonId: 'daemon-b' });
    void client.dismiss(daemonA, scopeA, 'A1').catch(() => undefined);
    void client.dismiss(other, daemonSessionScope(other, 'ferret-9'), 'A9').catch(() => undefined);
    await settle();
    await client.outbox.wipe('daemon-a');
    expect((await backend.all()).map(entry => entry.daemonId)).toEqual(['daemon-b']);
  });

  it('reads no board behind an answer that is waiting for the signal, and reads it again once it lands', async () => {
    const daemon = new ScriptedDaemon();
    daemon.mode = 'down';
    const { client } = clientOver(daemon);
    const reads: string[] = [];
    const base = daemon.fetcher;
    daemon.mode = 'down';
    const counting = new DaemonAgendaClient(
      undefined,
      callFromFetch(async (url, init) => {
        if (init.method !== 'POST') reads.push(url);
        return await base(url, init);
      }),
      undefined,
      { backend: new MemoryAgendaOutboxBackend(), random: () => 0.5, ...manualTimers() },
    );
    void client;

    const answering = counting.dismiss(daemonA, scopeA, 'A1');
    await settle();
    // The signal is not back, yet a read is not held hostage by it.
    await counting.revalidate(daemonA, scopeA);
    expect(reads).toHaveLength(1);

    daemon.mode = 'up';
    await counting.outbox.drainDaemon('daemon-a');
    await answering;
    await settle();
    expect(reads).toHaveLength(2);
  });
});

describe('backoff', () => {
  it('is a full jitter: uniform from zero up to base × 2^(n-1), never above the 60 s cap', () => {
    expect(backoffDelay(1, () => 1)).toBe(1_000);
    expect(backoffDelay(2, () => 1)).toBe(2_000);
    expect(backoffDelay(3, () => 1)).toBe(4_000);
    expect(backoffDelay(7, () => 1)).toBe(60_000);
    expect(backoffDelay(30, () => 1)).toBe(60_000);
    expect(backoffDelay(4, () => 0)).toBe(0);
    expect(backoffDelay(4, () => 0.5)).toBe(4_000);
  });

  it('reads what is a signal problem and what is the daemon’s answer', () => {
    for (const status of [0, 401, 408, 425, 429, 500, 502, 503, 504]) expect(isWaitingFailure({ status })).toBe(true);
    for (const status of [400, 403, 404, 409, 410, 422]) expect(isWaitingFailure({ status })).toBe(false);
    expect(isWaitingFailure(new TypeError('Failed to fetch'))).toBe(true);
    expect(isWaitingFailure(new Error('timed out'))).toBe(true);
  });

  it('waits longer each time the same ferret’s answer fails to leave, and starts over when the signal comes back', async () => {
    const delays: number[] = [];
    const outbox = new AgendaOutbox({
      backend: new MemoryAgendaOutboxBackend(),
      resolve: () => ({
        send: async () => {
          throw new TypeError('Failed to fetch');
        },
      }),
      random: () => 1,
      // A send's own deadline is not a backoff: a distinct one is told apart and left out.
      sendTimeoutMs: 99_000,
      setTimer: (run, ms) => {
        if (ms !== 99_000) delays.push(ms);
        return run;
      },
      clearTimer: () => undefined,
    });
    await outbox.submit({ daemonId: 'd', ferretId: 'f', request: { route: 'act', body: {} } });
    await settle();
    await outbox.drain('d', 'f');
    await outbox.drain('d', 'f');
    expect(delays.slice(0, 3)).toEqual([1_000, 2_000, 4_000]);
    await outbox.drainDaemon('d');
    expect(delays[3]).toBe(1_000);
  });
});

/** One lock per name across every "tab" that shares it: what the browser's Web Locks give two tabs of one origin. */
const sharedLocks = (): AgendaOutboxLocks => {
  const tails = new Map<string, Promise<unknown>>();
  return {
    run: (name, task) => {
      const run = (tails.get(name) ?? Promise.resolve()).then(task, task);
      tails.set(
        name,
        run.catch(() => undefined),
      );
      return run;
    },
  };
};

/** A store whose `put` waits to be released, or fails: what a slow or refusing IndexedDB does. */
class ControlledBackend implements AgendaOutboxBackend {
  readonly inner = new MemoryAgendaOutboxBackend();
  hold = false;
  failPut = false;
  readonly #released: (() => void)[] = [];
  all(): Promise<readonly AgendaOutboxEntry[]> {
    return this.inner.all();
  }
  async put(entry: AgendaOutboxEntry): Promise<void> {
    if (this.hold) await new Promise<void>(resolve => this.#released.push(resolve));
    if (this.failPut) throw new Error('QuotaExceededError');
    await this.inner.put(entry);
  }
  delete(id: string): Promise<void> {
    return this.inner.delete(id);
  }
  release(): void {
    for (const resolve of this.#released.splice(0)) resolve();
  }
}

describe('the answer outbox, round 1 (PR 2769 review)', () => {
  it('sends nothing until the answer is stored: a drain while the write is open posts no request', async () => {
    const daemon = new ScriptedDaemon();
    const backend = new ControlledBackend();
    backend.hold = true;
    const { client } = clientOver(daemon, backend);

    const answering = client.dismiss(daemonA, scopeA, 'A1');
    await settle();
    await client.outbox.drainDaemon('daemon-a');
    await client.outbox.drainAll();
    expect(daemon.attempted).toEqual([]);
    expect(await backend.all()).toEqual([]);

    backend.hold = false;
    backend.release();
    await answering;
    expect(daemon.attempted).toEqual(['req-1']);
    expect(await backend.all()).toEqual([]);
  });

  it('keeps a finished answer out of the store when it was wiped while its write was open', async () => {
    const daemon = new ScriptedDaemon();
    const backend = new ControlledBackend();
    backend.hold = true;
    const { client } = clientOver(daemon, backend);
    const answering = client.dismiss(daemonA, scopeA, 'A1').catch(() => undefined);
    await settle();

    await client.outbox.wipe('daemon-a');
    backend.hold = false;
    backend.release();
    await answering;
    await settle();
    expect(await backend.all()).toEqual([]);
    expect(daemon.attempted).toEqual([]);
  });

  it('says so when this device cannot store the answer, and still sends it while the page is open', async () => {
    const daemon = new ScriptedDaemon();
    daemon.mode = 'down';
    const backend = new ControlledBackend();
    backend.failPut = true;
    const { client } = clientOver(daemon, backend);

    const answering = client.dismiss(daemonA, scopeA, 'A1');
    await settle();
    expect(client.outbox.snapshot().map(entry => [entry.phase, entry.kept])).toEqual([['queued', false]]);

    daemon.mode = 'up';
    await client.outbox.drainDaemon('daemon-a');
    await answering;
    expect(daemon.applied).toBe(1);
  });

  it('marks a stored answer as kept', async () => {
    const daemon = new ScriptedDaemon();
    daemon.mode = 'down';
    const { client } = clientOver(daemon);
    void client.dismiss(daemonA, scopeA, 'A1').catch(() => undefined);
    await settle();
    expect(client.outbox.snapshot().map(entry => entry.kept)).toEqual([true]);
  });

  it('sends a row once and in order when two tabs share one store', async () => {
    const backend = new MemoryAgendaOutboxBackend();
    const daemon = new ScriptedDaemon();
    daemon.mode = 'down';
    const locks = sharedLocks();
    const tabA = clientOver(daemon, backend, manualTimers(), { locks });
    void tabA.client.dismiss(daemonA, scopeA, 'A1').catch(() => undefined);
    void tabA.client.resolve(daemonA, scopeA, 'A2').catch(() => undefined);
    await settle();
    // A second tab opens over the same store and reads the same two rows.
    const tabB = clientOver(daemon, backend, manualTimers(), { locks });
    await tabB.client.outbox.load();

    daemon.mode = 'up';
    await Promise.all([tabA.client.outbox.drainDaemon('daemon-a'), tabB.client.outbox.drainDaemon('daemon-a')]);
    await settle();
    expect(daemon.arrived).toEqual(['req-1', 'req-2']);
    expect(daemon.applied).toBe(2);
    expect(await backend.all()).toEqual([]);
    expect(tabB.client.outbox.snapshot()).toEqual([]);
  });

  it('hands the caller of an answer another tab sent a fresh read, not a hang', async () => {
    const backend = new MemoryAgendaOutboxBackend();
    const daemon = new ScriptedDaemon();
    daemon.mode = 'down';
    const locks = sharedLocks();
    const tabB = clientOver(daemon, backend, manualTimers(), { locks });
    const answering = tabB.client.dismiss(daemonA, scopeA, 'A1');
    await settle();
    expect(await state(answering)).toBe('pending');
    // Another tab started afterwards finds the row and takes it as its own.
    const tabA = clientOver(daemon, backend, manualTimers(), { locks });
    await tabA.client.outbox.load();

    daemon.mode = 'up';
    await tabA.client.outbox.drainDaemon('daemon-a');
    await tabB.client.outbox.drainDaemon('daemon-a');
    await answering;
    expect(daemon.arrived).toEqual(['req-1']);
    expect(daemon.applied).toBe(1);
  });

  it('lets a read go ahead behind two answers held by an offline head, and keeps their order', async () => {
    const daemon = new ScriptedDaemon();
    daemon.mode = 'down';
    const reads: string[] = [];
    const base = daemon.fetcher;
    const counting = new DaemonAgendaClient(
      undefined,
      callFromFetch(async (url, init) => {
        if (init.method !== 'POST') reads.push(url);
        return await base(url, init);
      }),
      undefined,
      { backend: new MemoryAgendaOutboxBackend(), random: () => 0.5, ...manualTimers(), locks: null },
    );

    const first = counting.dismiss(daemonA, scopeA, 'A1');
    const second = counting.resolve(daemonA, scopeA, 'A2');
    await settle();
    // The signal is not back, yet the read is not held hostage by the second answer queued behind the first.
    expect(await state(counting.revalidate(daemonA, scopeA))).toBe('resolved');
    expect(reads).toHaveLength(1);

    daemon.mode = 'up';
    await counting.outbox.drainDaemon('daemon-a');
    await Promise.all([first, second]);
    // The head went first, then the answer behind it: two ids, each applied once, the held one first.
    expect(daemon.arrived).toHaveLength(2);
    expect(daemon.arrived[0]).toBe(daemon.attempted[0]);
    expect(daemon.applied).toBe(2);
  });
});

describe('the cross-tab lock', () => {
  it('is the browser’s Web Lock by name, and none where the browser has none', async () => {
    expect(browserAgendaOutboxLocks({})).toBeNull();
    expect(browserAgendaOutboxLocks(undefined)).toBeNull();
    expect(
      browserAgendaOutboxLocks({
        get locks(): never {
          throw new Error('blocked');
        },
      }),
    ).toBeNull();
    const asked: string[] = [];
    const held = new Set<string>();
    const waiting: (() => void)[] = [];
    // A Web Lock manager as the browser has it: `ifAvailable` gets `null` while the name is held; a plain request waits.
    const request = async (name: string, ...rest: unknown[]): Promise<unknown> => {
      asked.push(name);
      const task = rest[rest.length - 1] as (lock: unknown) => Promise<unknown>;
      const ifAvailable = typeof rest[0] === 'object';
      while (held.has(name)) {
        if (ifAvailable) return await task(null);
        await new Promise<void>(resolve => waiting.push(resolve));
      }
      held.add(name);
      try {
        return await task({ name });
      } finally {
        held.delete(name);
        for (const wake of waiting.splice(0)) wake();
      }
    };
    const locks = browserAgendaOutboxLocks({ locks: { request } });
    expect(await locks?.run('fy-agenda-outbox:x', async () => 'done')).toBe('done');
    expect(asked).toEqual(['fy-agenda-outbox:x']);

    // Held by another tab: it is said (`onBusy`), then waited for, and the task runs once the holder lets go.
    let letGo!: () => void;
    const holder = locks?.run(
      'fy-agenda-outbox:y',
      () => new Promise<string>(resolve => (letGo = () => resolve('first'))),
    );
    await settle();
    let busy = 0;
    const second = locks?.run(
      'fy-agenda-outbox:y',
      async () => 'second',
      () => (busy += 1),
    );
    await settle();
    expect(busy).toBe(1);
    letGo();
    expect(await holder).toBe('first');
    expect(await second).toBe('second');
  });
});

describe('the answer outbox, round 2 (PR 2769 recheck)', () => {
  it('sends a row whose write lands while the drain that stopped at it is still leaving, with no outside trigger', async () => {
    const daemon = new ScriptedDaemon();
    const backend = new ControlledBackend();
    backend.hold = true;
    // A lock that gives itself back late: the drain's task has returned, the request for the lock has not settled.
    let leave!: () => void;
    const leaving = new Promise<void>(resolve => (leave = resolve));
    const locks: AgendaOutboxLocks = {
      run: async (_name, task) => {
        const result = await task();
        await leaving;
        return result;
      },
    };
    const { client } = clientOver(daemon, backend, undefined, { locks });
    const answering = client.dismiss(daemonA, scopeA, 'A1');
    await settle();
    // A drain finds the head still being written and stops — but has not yet cleared.
    void client.outbox.drainDaemon('daemon-a');
    await settle();

    backend.hold = false;
    backend.release();
    await settle();
    // The write is durable now, while that drain is still leaving; once it clears, the answer goes by itself.
    leave();
    await settle();
    expect(daemon.attempted).toEqual(['req-1']);
    await answering;
    expect(daemon.applied).toBe(1);
  });

  it('keeps nothing, and says so, when there is no IndexedDB: the answer is not marked kept', async () => {
    const daemon = new ScriptedDaemon();
    daemon.mode = 'down';
    // The browser's fallback: a store that takes the put and keeps nothing past the page.
    const { client } = clientOver(daemon, new MemoryAgendaOutboxBackend(false));
    void client.dismiss(daemonA, scopeA, 'A1').catch(() => undefined);
    await settle();
    expect(client.outbox.snapshot().map(entry => entry.kept)).toEqual([false]);
  });

  it('falls back to a store that keeps nothing when the browser has no IndexedDB, so the card does not promise a queue', async () => {
    expect(globalThis.indexedDB).toBeUndefined();
    const daemon = new ScriptedDaemon();
    daemon.mode = 'down';
    const client = new DaemonAgendaClient(undefined, callFromFetch(daemon.fetcher), undefined, {
      random: () => 0.5,
      ...manualTimers(),
    });
    void client.dismiss(daemonA, scopeA, 'A1').catch(() => undefined);
    await settle();
    expect(client.outbox.snapshot().map(entry => entry.kept)).toEqual([false]);
  });

  it('ends a send that waits past its deadline, frees the lock, and tries again under the same request id', async () => {
    const posts: { id: string; signal: AbortSignal | undefined }[] = [];
    const call = {
      call: async (route: string, init: { headers?: Record<string, string>; signal?: AbortSignal } = {}) => {
        if (!route.startsWith('POST')) return board();
        posts.push({ id: init.headers?.['x-fy-request-id'] ?? '', signal: init.signal });
        // The first try hangs until its signal aborts, as a request on a dead link does; the second is answered.
        if (posts.length > 1) return board('2026-07-31T01:00:00.000Z');
        return await new Promise<never>((_, reject) =>
          init.signal?.addEventListener('abort', () => reject(init.signal?.reason)),
        );
      },
    };
    let held = 0;
    let acquired = 0;
    const locks: AgendaOutboxLocks = {
      run: async (_name, task) => {
        held += 1;
        acquired += 1;
        try {
          return await task();
        } finally {
          held -= 1;
        }
      },
    };
    const timers = manualTimers();
    let sequence = 0;
    const client = new DaemonAgendaClient(undefined, call as never, undefined, {
      backend: new MemoryAgendaOutboxBackend(),
      random: () => 0.5,
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer,
      mintId: () => {
        sequence += 1;
        return `req-${sequence}`;
      },
      sendTimeoutMs: 5_000,
      locks,
    });

    const answering = client.dismiss(daemonA, scopeA, 'A1');
    await settle();
    expect(posts).toHaveLength(1);
    expect(held).toBe(1);

    // Its deadline passes: the request is aborted, the lock is given back, the answer waits for its backoff.
    const deadline = [...timers.pending.values()].find(timer => timer.ms === 5_000);
    deadline?.run();
    await settle();
    expect(posts[0]?.signal?.aborted).toBe(true);
    expect(held).toBe(0);
    expect(client.outbox.snapshot().map(entry => [entry.id, entry.phase])).toEqual([['req-1', 'queued']]);

    timers.fire();
    await answering;
    expect(posts.map(post => post.id)).toEqual(['req-1', 'req-1']);
    expect(acquired).toBe(2);
    expect(client.outbox.snapshot()).toEqual([]);
  });

  it('frees the lock at the deadline even when the sender never looks at its signal', async () => {
    const timers = manualTimers();
    let held = 0;
    const locks: AgendaOutboxLocks = {
      run: async (_name, task) => {
        held += 1;
        try {
          return await task();
        } finally {
          held -= 1;
        }
      },
    };
    const outbox = new AgendaOutbox({
      backend: new MemoryAgendaOutboxBackend(),
      resolve: () => ({ send: () => new Promise<never>(() => undefined) }),
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer,
      random: () => 0.5,
      sendTimeoutMs: 7_000,
      locks,
    });
    await outbox.submit({ daemonId: 'd', ferretId: 'f', request: { route: 'act', body: {} } });
    await settle();
    expect(held).toBe(1);
    [...timers.pending.values()].find(timer => timer.ms === 7_000)?.run();
    await settle();
    expect(held).toBe(0);
    expect(outbox.snapshot()).toHaveLength(1);
  });

  it('lets a board read go ahead while another instance holds the ferret’s lock', async () => {
    const daemon = new ScriptedDaemon();
    const reads: string[] = [];
    const base = daemon.fetcher;
    // Another tab holds the lock and does not let go: this one says it is busy, then waits for ever.
    const locks: AgendaOutboxLocks = {
      run: async (_name, _task, onBusy) => {
        onBusy?.();
        return await new Promise<never>(() => undefined);
      },
    };
    const counting = new DaemonAgendaClient(
      undefined,
      callFromFetch(async (url, init) => {
        if (init.method !== 'POST') reads.push(url);
        return await base(url, init);
      }),
      undefined,
      { backend: new MemoryAgendaOutboxBackend(), random: () => 0.5, ...manualTimers(), locks },
    );

    void counting.dismiss(daemonA, scopeA, 'A1').catch(() => undefined);
    await settle();
    // A second answer given while the lock is still held counts as queued too.
    void counting.resolve(daemonA, scopeA, 'A2').catch(() => undefined);
    await settle();
    expect(await state(counting.revalidate(daemonA, scopeA))).toBe('resolved');
    expect(reads).toHaveLength(1);
    expect(daemon.attempted).toEqual([]);
  });
});

/** A Web Lock that gives itself back late: the drain's task has returned, the request for the lock has not settled. */
const leavingLocks = () => {
  let open = false;
  const waiting: (() => void)[] = [];
  const locks: AgendaOutboxLocks = {
    run: async (_name, task) => {
      const result = await task();
      if (!open) await new Promise<void>(resolve => waiting.push(resolve));
      return result;
    },
  };
  return {
    locks,
    /** Every drain leaving now, and every one after it, gets its lock back. */
    leave: (): void => {
      open = true;
      for (const resolve of waiting.splice(0)) resolve();
    },
  };
};

describe('the answer outbox, round 3 (PR 2769 recheck): a wake-up while a drain is leaving is never lost', () => {
  it('sends an answer committed while an empty-queue drain is leaving, and lets the held board read start', async () => {
    const daemon = new ScriptedDaemon();
    const { locks, leave } = leavingLocks();
    const { client } = clientOver(daemon, undefined, undefined, { locks });
    // A drain finds nothing to send and has returned from its lock task, but has not given the lock back.
    void client.outbox.drain('daemon-a', 'ferret-1');
    await settle();

    const answering = client.dismiss(daemonA, scopeA, 'A1');
    await settle();
    const reading = client.revalidate(daemonA, scopeA);
    await settle();
    expect(await state(reading)).toBe('pending');
    expect(daemon.attempted).toEqual([]);

    leave();
    await answering;
    expect(daemon.attempted).toEqual(['req-1']);
    expect(await state(reading)).toBe('resolved');
    expect(client.outbox.snapshot()).toEqual([]);
  });

  it('retries a failed send when the signal comes back while its drain is leaving, and keeps the backoff until then', async () => {
    const daemon = new ScriptedDaemon();
    daemon.mode = 'down';
    const { locks, leave } = leavingLocks();
    const { client, timers } = clientOver(daemon, undefined, undefined, { locks });
    const answering = client.dismiss(daemonA, scopeA, 'A1');
    await settle();
    // The send failed and its backoff is set; the drain is still leaving.
    expect(daemon.attempted).toEqual(['req-1']);
    expect(timers.pending.size).toBe(1);

    daemon.mode = 'up';
    void client.outbox.drainDaemon('daemon-a');
    await settle();
    // The reconnect did not take the only retry timer away.
    expect(timers.pending.size).toBe(1);

    leave();
    await answering;
    expect(daemon.attempted).toEqual(['req-1', 'req-1']);
    expect(daemon.applied).toBe(1);
    expect(client.outbox.snapshot()).toEqual([]);
  });

  it('retries a failed send when its backoff timer fires while its drain is leaving', async () => {
    const daemon = new ScriptedDaemon();
    daemon.mode = 'down';
    const { locks, leave } = leavingLocks();
    const { client, timers } = clientOver(daemon, undefined, undefined, { locks });
    const answering = client.dismiss(daemonA, scopeA, 'A1');
    await settle();
    expect(daemon.attempted).toEqual(['req-1']);
    expect(timers.pending.size).toBe(1);

    daemon.mode = 'up';
    timers.fire();
    await settle();
    expect(timers.pending.size).toBe(0);

    leave();
    await answering;
    expect(daemon.attempted).toEqual(['req-1', 'req-1']);
    expect(daemon.applied).toBe(1);
    expect(client.outbox.snapshot()).toEqual([]);
  });
});

describe('the answer outbox, round 4 (PR 2769 recheck): a recovery finds a row another tab left in the store', () => {
  /** Tab B is open with an empty queue and has already read the store; tab A then saves an answer offline and goes away. */
  const strandedByAnotherTab = async () => {
    const backend = new MemoryAgendaOutboxBackend();
    const daemon = new ScriptedDaemon();
    daemon.mode = 'down';
    const locks = sharedLocks();
    const tabB = clientOver(daemon, backend, manualTimers(), { locks });
    await tabB.client.outbox.load();
    expect(tabB.client.outbox.snapshot()).toEqual([]);

    const tabA = clientOver(daemon, backend, manualTimers(), { locks });
    void tabA.client.dismiss(daemonA, scopeA, 'A1').catch(() => undefined);
    await settle();
    tabA.client.outbox.stop();
    expect((await backend.all()).map(row => row.id)).toEqual(['req-1']);
    // Tab A's own failed try is behind it; from here only tab B can send the row.
    daemon.arrived.length = 0;
    daemon.attempted.length = 0;
    daemon.mode = 'up';
    return { backend, daemon, tabB };
  };

  it('sends it, once and under its original request id, when the machine’s feed comes live or a client is offered', async () => {
    const { backend, daemon, tabB } = await strandedByAnotherTab();

    await tabB.client.outbox.drainDaemon('daemon-a');
    await settle();
    expect(daemon.arrived).toEqual(['req-1']);
    expect(daemon.applied).toBe(1);
    expect(await backend.all()).toEqual([]);
    expect(tabB.client.outbox.snapshot()).toEqual([]);

    // Asked again, there is nothing left to send: it is not sent twice.
    await tabB.client.outbox.drainDaemon('daemon-a');
    await settle();
    expect(daemon.arrived).toEqual(['req-1']);
  });

  it('sends it, once and under its original request id, when the browser comes online', async () => {
    const { backend, daemon, tabB } = await strandedByAnotherTab();

    await tabB.client.outbox.drainAll();
    await settle();
    expect(daemon.arrived).toEqual(['req-1']);
    expect(daemon.applied).toBe(1);
    expect(await backend.all()).toEqual([]);
  });

  it('leaves a row of another machine alone when one machine’s feed comes live', async () => {
    const { backend, daemon, tabB } = await strandedByAnotherTab();

    await tabB.client.outbox.drainDaemon('daemon-b');
    await settle();
    expect(daemon.arrived).toEqual([]);
    expect((await backend.all()).map(row => row.id)).toEqual(['req-1']);
  });
});

describe('409 in_flight and 409 outcome_unknown (CORE-6b r1 B3)', () => {
  it('reads in_flight as a waiting failure and outcome_unknown as the daemon’s answer, not a signal problem', () => {
    expect(isWaitingFailure({ status: 409, code: 'in_flight' })).toBe(true);
    expect(isWaitingFailure({ status: 409, code: 'outcome_unknown' })).toBe(false);
    expect(isWaitingFailure({ status: 409, code: 'ask_changed' })).toBe(false);
  });

  it('a 409 in_flight waits and resends under the SAME id; it is never a refusal and nobody is invited to answer again', async () => {
    const daemon = new ScriptedDaemon();
    daemon.refuse = { status: 409, error: 'still being applied', code: 'in_flight' };
    const { client, timers } = clientOver(daemon);
    const answering = client.dismiss(daemonA, scopeA, 'A1');
    await settle();
    expect(await state(answering)).toBe('pending');
    expect(client.outbox.refusals()).toEqual([]);
    expect(client.outbox.snapshot().map(entry => entry.phase)).toEqual(['queued']);
    daemon.refuse = null;
    timers.fire();
    await answering;
    expect(new Set(daemon.attempted)).toEqual(new Set(['req-1']));
    expect(daemon.attempted.length).toBeGreaterThanOrEqual(2);
    expect(daemon.applied).toBe(1);
    expect(client.outbox.snapshot()).toEqual([]);
  });

  it('a 409 outcome_unknown settles as "may have applied": no refusal, no new id, the board is read again', async () => {
    const daemon = new ScriptedDaemon();
    daemon.refuse = { status: 409, error: 'the first attempt may have happened', code: 'outcome_unknown' };
    const { client, timers } = clientOver(daemon);
    const readsBefore = daemon.reads;
    await client.dismiss(daemonA, scopeA, 'A1');
    await settle();
    expect(daemon.attempted).toEqual(['req-1']);
    expect(client.outbox.snapshot()).toEqual([]);
    expect(client.outbox.refusals()).toEqual([]);
    expect(timers.pending.size).toBe(0);
    expect(daemon.reads).toBeGreaterThan(readsBefore);
  });

  it('a 200 "applied, answer not kept" (X2) is a success: no parse failure, no refusal, no new id, the board is read again', async () => {
    const daemon = new ScriptedDaemon();
    daemon.unkept = true;
    daemon.results.set('req-1', board());
    const { client } = clientOver(daemon);
    const readsBefore = daemon.reads;
    await client.dismiss(daemonA, scopeA, 'A1');
    await settle();
    expect(daemon.attempted).toEqual(['req-1']);
    expect(daemon.applied).toBe(0);
    expect(client.outbox.snapshot()).toEqual([]);
    expect(client.outbox.refusals()).toEqual([]);
    expect(daemon.reads).toBeGreaterThan(readsBefore);
  });
});
