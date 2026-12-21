import { describe, expect, test } from 'bun:test';
import type { WorkerExit, WorkerHandle } from '@ferretry/kernel/contract';
import { err, ok } from '@ferretry/std';
import type { RowsDescriptor } from '../../../contract/index.ts';
import type { RowsReply, RowsRequest } from '../../../daemon/lib/tail-rows/serve.ts';
import {
  HOLD_FIRST_MS,
  HOLD_MAX_MS,
  MAX_IN_FLIGHT,
  ROWS_DEADLINE_MS,
  createRowsClient,
} from '../../../tail/lib/rows-client.ts';
import type { TranscriptFiles } from '../../../tail/lib/taps.ts';

const descriptor = {} as RowsDescriptor;
const request = { session: 's', scan: {}, overlapMs: 1, overlapRows: 1, openMessages: [], pageRows: 1, capRows: 1 };

interface Thread {
  posted: RowsRequest[];
  reply(message: unknown): void;
  exit(exit: WorkerExit): void;
  ended: number;
}

/** A thread the test drives: it sees each request and answers (or not) when told. `autoAnswer` answers every request but a hanging key's. */
function rig(
  options: {
    startFails?: boolean;
    startFailsFrom?: number;
    postFails?: boolean;
    endFails?: boolean;
    hangs?: ReadonlySet<string>;
    auto?: boolean;
  } = {},
) {
  const started: Thread[] = [];
  const timers: { at: number; fn: () => void; live: boolean }[] = [];
  let now = 0;
  const warns: string[] = [];
  const fence = new Map<string, 'missing' | 'unreadable' | 'throws' | 'hang' | string>();
  const proofs: string[] = [];
  /** The birth-based generation the walk reports for a file, where the host reports one. */
  const births = new Map<string, string>();
  /** A walk that answers only when the test lets it (a slow one). */
  const gates = new Map<string, () => void>();
  const files: Pick<TranscriptFiles, 'read'> = {
    read: async file => {
      proofs.push(file);
      const verdict = fence.get(file) ?? `obj:${file}`;
      if (verdict === 'hang') return new Promise<never>(() => undefined);
      if (verdict === 'gate') {
        await new Promise<void>(release => gates.set(file, release));
        return ok({ bytes: new Uint8Array(), size: 1, identity: `obj:${file}` });
      }
      if (verdict === 'throws') throw new Error('walk failed');
      if (verdict === 'missing' || verdict === 'unreadable') return err(verdict);
      const sourceId = births.get(file);
      return ok({
        bytes: new Uint8Array(),
        size: 1,
        identity: verdict,
        ...(sourceId === undefined ? {} : { sourceId }),
      });
    },
  };
  const client = createRowsClient({
    url: new URL('file:///worker.ts'),
    files,
    warn: sentence => warns.push(sentence),
    clock: {
      nowMs: () => now,
      after: (delay, fn) => {
        const timer = { at: now + Number(delay), fn, live: true };
        timers.push(timer);
        return () => {
          timer.live = false;
        };
      },
    },
    workers: {
      start: () => {
        if (options.startFails || (options.startFailsFrom !== undefined && started.length >= options.startFailsFrom))
          throw new Error('no thread');
        const messages = new Set<(message: unknown) => void>();
        const exits = new Set<(exit: WorkerExit) => void>();
        let blocked = false;
        const thread: Thread = {
          posted: [],
          ended: 0,
          reply: message => {
            for (const listener of [...messages]) listener(message);
          },
          exit: exit => {
            for (const listener of [...exits]) listener(exit);
          },
        };
        started.push(thread);
        const handle: WorkerHandle = {
          post: message => {
            if (options.postFails) throw new Error('closed');
            const posted = message as RowsRequest;
            thread.posted.push(posted);
            // The thread answers in order: a request of a hanging key blocks it for good, and everything after waits.
            if (options.hangs?.has(posted.key)) blocked = true;
            if (options.auto && !blocked)
              queueMicrotask(() => thread.reply({ id: posted.id, ok: true, value: posted.op === 'close' ? null : 1 }));
          },
          onMessage: listener => {
            messages.add(listener);
            return () => messages.delete(listener);
          },
          onExit: listener => {
            exits.add(listener);
            return () => exits.delete(listener);
          },
          terminate: async () => {
            thread.ended += 1;
            if (options.endFails) throw new Error('already gone');
          },
        };
        return handle;
      },
    },
  });
  const advance = (ms: number): void => {
    now += ms;
    for (const timer of timers.filter(t => t.live && t.at <= now)) {
      if (!timer.live) continue;
      timer.live = false;
      timer.fn();
    }
  };
  return { client, started, warns, advance, fence, proofs, release: (file: string) => gates.get(file)?.(), births };
}
const answer = (id: number, value: Extract<RowsReply, { ok: true }>['value']): RowsReply => ({ id, ok: true, value });
const tick = () => new Promise<void>(resolve => setTimeout(resolve, 0));
/** Lets the fence's promise run and the request be posted. */
const posted = async (): Promise<void> => {
  await tick();
};

describe('the rows client', () => {
  test('starts the thread with the first request, not before; the request names the object the fence proved', async () => {
    const r = rig();
    const source = r.client.source('/db', descriptor);
    expect(r.started).toHaveLength(0);
    const asked = source.version();
    await posted();
    expect(r.started).toHaveLength(1);
    expect(r.started[0]?.posted[0]).toMatchObject({ op: 'version', file: '/db', identity: 'obj:/db', key: '1' });
    r.started[0]?.reply(answer(r.started[0].posted[0]?.id ?? 0, 4));
    expect(await asked).toEqual({ ok: true, value: 4 });
    const polled = source.poll(request, undefined);
    await posted();
    const second = r.started[0]?.posted[1];
    expect(second).toMatchObject({ op: 'poll', descriptor, request, identity: 'obj:/db' });
    r.started[0]?.reply(answer(second?.id ?? 0, { ok: true, rows: [], truncated: false, scan: {} }));
    expect(await polled).toEqual({
      ok: true,
      value: { ok: true, rows: [], truncated: false, scan: {}, identity: 'obj:/db' },
    });
    expect(r.started).toHaveLength(1);
  });

  test('a path the fence does not prove is never posted: missing is missing, a link or a path outside is unreadable', async () => {
    const r = rig();
    const source = r.client.source('/db', descriptor);
    r.fence.set('/db', 'missing');
    expect(await source.version()).toEqual({ ok: false, error: 'missing' });
    r.fence.set('/db', 'unreadable');
    expect(await source.poll(request, undefined)).toEqual({ ok: false, error: 'unreadable' });
    r.fence.set('/db', 'throws');
    expect(await source.version()).toEqual({ ok: false, error: 'unreadable' });
    expect(r.started).toHaveLength(0);
  });

  test('a failure answer, or one of the wrong shape, is a failure the tap can name', async () => {
    const r = rig();
    const source = r.client.source('/db', descriptor);
    const a = source.version();
    await posted();
    r.started[0]?.reply({ id: r.started[0].posted[0]?.id, ok: false, error: 'missing' });
    expect(await a).toEqual({ ok: false, error: 'missing' });
    const b = source.version();
    await posted();
    r.started[0]?.reply(answer(r.started[0].posted[1]?.id ?? 0, null));
    expect(await b).toEqual({ ok: false, error: 'unreadable' });
    const c = source.poll(request, undefined);
    await posted();
    r.started[0]?.reply(answer(r.started[0].posted[2]?.id ?? 0, 3));
    expect(await c).toEqual({ ok: false, error: 'unreadable' });
  });

  test('a late answer, and an answer nobody waits for, change nothing', async () => {
    const r = rig();
    const source = r.client.source('/db', descriptor);
    const asked = source.version();
    await posted();
    r.advance(ROWS_DEADLINE_MS);
    expect(await asked).toEqual({ ok: false, error: 'timeout' });
    r.started[0]?.reply(answer(999, 4));
    // The one request that missed is the oldest: the thread is ended (a fresh one starts with the next request that is posted).
    expect(r.started[0]?.ended).toBe(1);
    expect(r.started).toHaveLength(1);
  });
});

describe('one bad database does not hang the others', () => {
  test('the oldest request that misses its deadline is blamed: the thread is ended, that ferret is left out 30 s, doubling to 10 min, and one reply forgives', async () => {
    const r = rig({ hangs: new Set(['1']), auto: true });
    const bad = r.client.source('/bad', descriptor);
    const first = bad.version();
    await posted();
    r.advance(ROWS_DEADLINE_MS);
    expect(await first).toEqual({ ok: false, error: 'timeout' });
    await tick();
    expect(r.started[0]?.ended).toBe(1);
    expect(r.warns).toHaveLength(1);
    // Left out: nothing is posted for it for 30 s, then one try; the next miss doubles the leave.
    const postedBefore = r.started.reduce((n, thread) => n + thread.posted.length, 0);
    expect(await bad.version()).toEqual({ ok: false, error: 'timeout' });
    expect(r.started.reduce((n, thread) => n + thread.posted.length, 0)).toBe(postedBefore);
    r.advance(HOLD_FIRST_MS);
    const again = bad.version();
    await posted();
    r.advance(ROWS_DEADLINE_MS);
    await again;
    r.advance(HOLD_FIRST_MS);
    expect(await bad.version()).toEqual({ ok: false, error: 'timeout' });
    r.advance(HOLD_FIRST_MS);
    const third = bad.version();
    await posted();
    r.advance(ROWS_DEADLINE_MS);
    await third;
    // The leave never passes 10 minutes.
    for (let miss = 0; miss < 12; miss += 1) {
      r.advance(HOLD_MAX_MS);
      const next = bad.version();
      await posted();
      r.advance(ROWS_DEADLINE_MS);
      await next;
    }
    const before = r.started.reduce((n, thread) => n + thread.posted.length, 0);
    r.advance(HOLD_MAX_MS - 1);
    await bad.version();
    expect(r.started.reduce((n, thread) => n + thread.posted.length, 0)).toBe(before);
  });

  test('1 hanging and 10 healthy ferrets: the healthy ones are read again on a fresh thread and answer inside their deadline', async () => {
    const r = rig({ hangs: new Set(['1']), auto: true });
    const bad = r.client.source('/bad', descriptor);
    const healthy = Array.from({ length: 10 }, (_, index) => r.client.source(`/ok${index}`, descriptor));
    const asks = [bad.version(), ...healthy.map(source => source.version())];
    await posted();
    // Nothing answers after the hanging one, so far.
    expect(r.started).toHaveLength(1);
    r.advance(ROWS_DEADLINE_MS - 1);
    await tick();
    expect(r.started).toHaveLength(1);
    r.advance(1);
    const answers = await Promise.all(asks);
    expect(answers[0]).toEqual({ ok: false, error: 'timeout' });
    await tick();
    expect(r.started).toHaveLength(2);
    expect(r.started[0]?.ended).toBe(1);
    expect(answers.slice(1).every(answered => answered.ok)).toBe(true);
    // The next looks: the healthy ones answer at once, the bad one is left out.
    const next = await Promise.all(healthy.map(source => source.version()));
    expect(next.every(answered => answered.ok)).toBe(true);
    expect(await bad.version()).toEqual({ ok: false, error: 'timeout' });
  });
});

describe('two hung databases', () => {
  test('the one behind is read again with a deadline of its own, and when it hangs too it is the next to be left out', async () => {
    const r = rig({ hangs: new Set(['1', '2']), auto: true });
    const one = r.client.source('/one', descriptor);
    const two = r.client.source('/two', descriptor);
    const first = one.version();
    await posted();
    const second = two.version();
    await posted();
    r.advance(ROWS_DEADLINE_MS);
    expect(await first).toEqual({ ok: false, error: 'timeout' });
    // The second waited behind the first: it was posted again to a fresh thread, with a fresh deadline.
    await tick();
    expect(r.started).toHaveLength(2);
    expect(r.started[1]?.posted[0]).toMatchObject({ key: '2' });
    r.advance(ROWS_DEADLINE_MS - 1);
    await tick();
    r.advance(1);
    expect(await second).toEqual({ ok: false, error: 'timeout' });
    expect(r.warns).toHaveLength(2);
  });
});

describe('the thread itself', () => {
  test('a hung thread that cannot be ended is still let go, and the next request starts another', async () => {
    const r = rig({ hangs: new Set(['1']), endFails: true });
    const source = r.client.source('/bad', descriptor);
    const asked = source.version();
    await posted();
    r.advance(ROWS_DEADLINE_MS);
    expect(await asked).toEqual({ ok: false, error: 'timeout' });
    await tick();
    expect(r.started[0]?.ended).toBe(1);
    r.advance(HOLD_FIRST_MS);
    void source.version();
    await posted();
    expect(r.started).toHaveLength(2);
  });

  test('when the fresh thread cannot start, the ones that waited behind the hung one answer timeout, not hang', async () => {
    const r = rig({ hangs: new Set(['1']), startFailsFrom: 1 });
    // The first thread starts (the rig lets it), then none can.
    const bad = r.client.source('/bad', descriptor);
    const good = r.client.source('/good', descriptor);
    const first = bad.version();
    await posted();
    const second = good.version();
    await posted();
    r.advance(ROWS_DEADLINE_MS);
    expect(await first).toEqual({ ok: false, error: 'timeout' });
    expect(await second).toEqual({ ok: false, error: 'timeout' });
  });

  test('a thread that exits answers what it held as timeout, says why, and the next request starts another', async () => {
    const r = rig();
    const source = r.client.source('/db', descriptor);
    const a = source.version();
    await posted();
    r.started[0]?.exit({ code: 1, reason: 'out of memory' });
    expect(await a).toEqual({ ok: false, error: 'timeout' });
    expect(r.warns[0]).toContain('out of memory');
    const b = source.version();
    await posted();
    expect(r.started).toHaveLength(2);
    r.started[1]?.exit({ code: 3 });
    await b;
    expect(r.warns[1]).toContain('code 3');
    // An exit of a thread that was already replaced says nothing more.
    r.started[0]?.exit({ code: 9 });
    expect(r.warns).toHaveLength(2);
  });

  test('a thread that cannot start or take a post is a timeout, never a throw', async () => {
    const dead = rig({ startFails: true });
    expect(await dead.client.source('/db', descriptor).version()).toEqual({ ok: false, error: 'timeout' });
    expect(dead.warns[0]).toContain('could not be started');
    const closed = rig({ postFails: true });
    expect(await closed.client.source('/db', descriptor).version()).toEqual({ ok: false, error: 'timeout' });
    expect(closed.warns[0]).toContain('could not be started');
  });

  test('more than the bound in flight is busy at once', async () => {
    const r = rig();
    const source = r.client.source('/db', descriptor);
    const held = Array.from({ length: MAX_IN_FLIGHT }, () => source.version());
    await posted();
    expect(await source.version()).toEqual({ ok: false, error: 'busy' });
    await r.client.stop();
    await Promise.all(held);
  });

  test('close asks the thread to let go of that source only, and asks nothing when no thread runs', async () => {
    const r = rig();
    const one = r.client.source('/one', descriptor);
    const two = r.client.source('/two', descriptor);
    await one.close();
    expect(r.started).toHaveLength(0);
    const a = one.version();
    await posted();
    const b = two.version();
    await posted();
    expect(r.started[0]?.posted.map(entry => entry.key)).toEqual(['1', '2']);
    r.started[0]?.reply(answer(r.started[0].posted[0]?.id ?? 0, 1));
    r.started[0]?.reply(answer(r.started[0].posted[1]?.id ?? 0, 1));
    await Promise.all([a, b]);
    const closing = one.close();
    expect(r.started[0]?.posted.at(-1)).toMatchObject({ op: 'close', key: '1' });
    r.started[0]?.reply({ id: r.started[0].posted.at(-1)?.id, ok: true, value: null });
    await closing;
  });

  test('stop ends the thread without a sentence, answers what waits, and later requests answer timeout', async () => {
    const r = rig();
    const source = r.client.source('/db', descriptor);
    const waiting = source.version();
    await posted();
    await r.client.stop();
    expect(await waiting).toEqual({ ok: false, error: 'timeout' });
    expect(r.started[0]?.ended).toBe(1);
    expect(r.warns).toEqual([]);
    expect(await source.version()).toEqual({ ok: false, error: 'timeout' });
    expect(r.started).toHaveLength(1);
    await r.client.stop();
  });

  test('a thread that cannot be ended is still let go', async () => {
    const r = rig({ endFails: true });
    const source = r.client.source('/db', descriptor);
    void source.version();
    await posted();
    await r.client.stop();
    expect(r.started[0]?.ended).toBe(1);
  });
});

describe('the proof is inside the deadline, and is made again for a request posted again', () => {
  test('a fence walk that never answers (a FIFO, a stuck mount) is a timeout at the deadline; the host and 10 other ferrets carry on, and the stuck one is left out', async () => {
    const r = rig({ auto: true });
    r.fence.set('/stuck', 'hang');
    const stuck = r.client.source('/stuck', descriptor);
    const healthy = Array.from({ length: 10 }, (_, index) => r.client.source(`/ok${index}`, descriptor));
    const asked = stuck.version();
    const others = healthy.map(source => source.version());
    expect((await Promise.all(others)).every(answered => answered.ok)).toBe(true);
    r.advance(ROWS_DEADLINE_MS);
    expect(await asked).toEqual({ ok: false, error: 'timeout' });
    // Left out like a hung read: the fence is not walked again for it until the leave is over.
    const walks = r.proofs.length;
    expect(await stuck.version()).toEqual({ ok: false, error: 'timeout' });
    expect(r.proofs).toHaveLength(walks);
    expect((await Promise.all(healthy.map(source => source.version()))).every(answered => answered.ok)).toBe(true);
    // No thread was ended for a proof that hung: nothing was running that could be stuck.
    expect(r.started.every(thread => thread.ended === 0)).toBe(true);
    r.advance(HOLD_FIRST_MS);
    void stuck.version();
    await posted();
    expect(r.proofs.filter(file => file === '/stuck')).toHaveLength(2);
  });

  test('a request posted again to a fresh thread proves its path again and carries the new identity', async () => {
    const r = rig({ hangs: new Set(['1']), auto: true });
    const bad = r.client.source('/bad', descriptor);
    const next = r.client.source('/next', descriptor);
    const first = bad.version();
    await posted();
    const second = next.version();
    await posted();
    expect(r.proofs.filter(file => file === '/next')).toHaveLength(1);
    // The path is swapped for another object while the second waits behind the hung one.
    r.fence.set('/next', 'obj:swapped');
    r.advance(ROWS_DEADLINE_MS);
    expect(await first).toEqual({ ok: false, error: 'timeout' });
    await posted();
    expect(r.proofs.filter(file => file === '/next')).toHaveLength(2);
    expect(r.started[1]?.posted[0]).toMatchObject({ key: '2', identity: 'obj:swapped' });
    expect((await second).ok).toBe(true);
  });

  test('a path that no longer proves when it is posted again is answered with the proof’s own failure, never posted', async () => {
    const r = rig({ hangs: new Set(['1']), auto: true });
    const bad = r.client.source('/bad', descriptor);
    const next = r.client.source('/next', descriptor);
    const first = bad.version();
    await posted();
    const second = next.version();
    await posted();
    r.fence.set('/next', 'missing');
    r.advance(ROWS_DEADLINE_MS);
    await first;
    expect(await second).toEqual({ ok: false, error: 'missing' });
    expect(r.started[1]?.posted ?? []).toHaveLength(0);
  });
});

describe('close is never lost to a full queue', () => {
  test('with the queue full a close is still posted at once and answered; a version is busy', async () => {
    const r = rig();
    const sources = Array.from({ length: MAX_IN_FLIGHT }, (_, index) => r.client.source(`/db${index}`, descriptor));
    const asks = sources.map(source => source.version());
    await posted();
    expect(r.started[0]?.posted).toHaveLength(MAX_IN_FLIGHT);
    expect(await r.client.source('/extra', descriptor).version()).toEqual({ ok: false, error: 'busy' });
    const closing = sources[0]?.close() ?? Promise.resolve();
    const post = r.started[0]?.posted.at(-1);
    expect(post).toMatchObject({ op: 'close', key: '1' });
    expect(r.started[0]?.posted).toHaveLength(MAX_IN_FLIGHT + 1);
    r.started[0]?.reply({ id: post?.id ?? 0, ok: true, value: null });
    await closing;
    for (const [index, entry] of (r.started[0]?.posted ?? []).slice(0, MAX_IN_FLIGHT).entries())
      r.started[0]?.reply(answer(entry.id, index));
    await Promise.all(asks);
  });
});

describe('the object a poll expects', () => {
  test('a poll answers the object the fence proved it on', async () => {
    const r = rig();
    const source = r.client.source('/db', descriptor);
    const answered = source.poll(request, 'obj:/db');
    await posted();
    const post = r.started[0]?.posted[0];
    r.started[0]?.reply(answer(post?.id ?? 0, { ok: true, rows: [], truncated: false, scan: {} }));
    expect(await answered).toEqual({
      ok: true,
      value: { ok: true, rows: [], truncated: false, scan: {}, identity: 'obj:/db' },
    });
  });

  test('a name that now means another object than the one the position was taken on is `replaced`, and nothing is posted', async () => {
    const r = rig({ auto: true });
    const source = r.client.source('/db', descriptor);
    expect(await source.poll(request, 'obj:other')).toEqual({ ok: false, error: 'replaced' });
    expect(r.started.flatMap(thread => thread.posted)).toEqual([]);
  });

  test('no expectation (a first read, a fresh start) accepts whatever the fence proves', async () => {
    const r = rig();
    const source = r.client.source('/db', descriptor);
    const answered = source.poll(request, undefined);
    await posted();
    expect(r.started[0]?.posted[0]).toMatchObject({ op: 'poll', identity: 'obj:/db' });
    r.started[0]?.reply(answer(r.started[0].posted[0]?.id ?? 0, { ok: true, rows: [], truncated: false, scan: {} }));
    expect((await answered).ok).toBe(true);
  });
});

describe('the proof deadline is not the worker deadline (N1)', () => {
  test('a slow proof (1,990 ms) and a healthy request at 1,500 ms: both answer, nothing is ended, nobody is left out', async () => {
    const r = rig();
    r.fence.set('/slow', 'gate');
    const slow = r.client.source('/slow', descriptor);
    const healthy = r.client.source('/ok', descriptor);
    const a = slow.version();
    await posted();
    r.advance(1_500);
    const b = healthy.version();
    await posted();
    r.started[0]?.reply(answer(r.started[0].posted[0]?.id ?? 0, 1));
    expect(await b).toEqual({ ok: true, value: 1 });
    r.advance(490);
    r.release('/slow');
    await posted();
    // The slow one reached the thread at 1,990 ms; the thread answers 20 ms later (t = 2,010, past 2,000 from the call).
    expect(r.started[0]?.posted.at(-1)).toMatchObject({ key: '1', op: 'version' });
    r.advance(20);
    r.started[0]?.reply(answer(r.started[0].posted.at(-1)?.id ?? 0, 2));
    expect(await a).toEqual({ ok: true, value: 2 });
    expect(r.started).toHaveLength(1);
    expect(r.started[0]?.ended).toBe(0);
    expect(r.warns).toEqual([]);
    // Not held: the next look is posted at once.
    const again = slow.version();
    r.release('/slow');
    await posted();
    expect(r.started[0]?.posted.length).toBe(3);
    await r.client.stop();
    await again;
  });

  test('the worker deadline runs from the post: a request the thread never answers misses it 2 s after it was posted, not 2 s after the call', async () => {
    const r = rig({ hangs: new Set(['1']) });
    r.fence.set('/slow', 'gate');
    const slow = r.client.source('/slow', descriptor);
    const asked = slow.version();
    await posted();
    r.advance(1_990);
    r.release('/slow');
    await posted();
    r.advance(ROWS_DEADLINE_MS - 1);
    await tick();
    expect(r.started[0]?.ended).toBe(0);
    r.advance(1);
    expect(await asked).toEqual({ ok: false, error: 'timeout' });
    await tick();
    expect(r.started[0]?.ended).toBe(1);
  });

  test('a request that waited behind a slower one is expired, and only the oldest post is ever blamed', async () => {
    const r = rig({ hangs: new Set(['1']) });
    const bad = r.client.source('/bad', descriptor);
    const next = r.client.source('/next', descriptor);
    const first = bad.version();
    await posted();
    r.advance(1_000);
    const second = next.version();
    await posted();
    r.advance(1_000);
    expect(await first).toEqual({ ok: false, error: 'timeout' });
    await tick();
    expect(r.started[0]?.ended).toBe(1);
    // The one behind is read again on a fresh thread with a deadline of its own, and its key was not left out.
    expect(r.started[1]?.posted[0]).toMatchObject({ key: '2' });
    r.started[1]?.reply(answer(r.started[1].posted[0]?.id ?? 0, 5));
    expect(await second).toEqual({ ok: true, value: 5 });
  });
});

describe('the source generation is part of the object (N3)', () => {
  test('the object the answer names carries the generation, and the thread is told both', async () => {
    const r = rig();
    r.births.set('/db', 'born-1');
    const source = r.client.source('/db', descriptor);
    const answered = source.poll(request, undefined);
    await posted();
    const post = r.started[0]?.posted[0];
    expect(post).toMatchObject({ op: 'poll', identity: 'obj:/db', generation: 'born-1' });
    r.started[0]?.reply(answer(post?.id ?? 0, { ok: true, rows: [], truncated: false, scan: {} }));
    const done = await answered;
    expect(done.ok && done.value.identity).toBe('obj:/db#born-1');
  });

  test('a database recreated at the same path with the same device and inode is another object: replaced, nothing posted', async () => {
    const r = rig({ auto: true });
    r.births.set('/db', 'born-2');
    const source = r.client.source('/db', descriptor);
    expect(await source.poll(request, 'obj:/db#born-1')).toEqual({ ok: false, error: 'replaced' });
    // A checkpoint written before generations existed names no generation: it is a rotation too.
    expect(await source.poll(request, 'obj:/db')).toEqual({ ok: false, error: 'replaced' });
    expect(r.started.flatMap(thread => thread.posted)).toEqual([]);
  });

  test('a host that reports no birth names the device and inode alone', async () => {
    const r = rig();
    const source = r.client.source('/db', descriptor);
    const answered = source.poll(request, 'obj:/db');
    await posted();
    expect(r.started[0]?.posted[0]).not.toHaveProperty('generation');
    r.started[0]?.reply(answer(r.started[0].posted[0]?.id ?? 0, { ok: true, rows: [], truncated: false, scan: {} }));
    const done = await answered;
    expect(done.ok && done.value.identity).toBe('obj:/db');
  });
});

describe('a close is settled only by the thread that holds the connection (N5)', () => {
  /** A hung ferret ("/bad", key 1) whose thread was replaced by a fresh one that a healthy ferret ("/ok", key 2) started. */
  async function replaced() {
    const r = rig({ hangs: new Set(['1']) });
    const bad = r.client.source('/bad', descriptor);
    const healthy = r.client.source('/ok', descriptor);
    const first = bad.version();
    await posted();
    r.advance(ROWS_DEADLINE_MS);
    await first;
    await tick();
    const ok = healthy.version();
    await posted();
    r.started[1]?.reply(answer(r.started[1].posted[0]?.id ?? 0, 1));
    await ok;
    return { r, bad, healthy };
  }

  test('the replacement thread never had the connection: its ack does not settle the close, the old thread’s exit does', async () => {
    const { r, bad } = await replaced();
    let result: boolean | undefined;
    const closing = bad.close().then(released => {
      result = released;
      return released;
    });
    await tick();
    // Nothing was asked of the replacement, and nothing is settled while the old thread still owns the database.
    expect(r.started[1]?.posted.some(entry => entry.op === 'close')).toBe(false);
    expect(result).toBeUndefined();
    r.started[0]?.exit({ code: 0 });
    expect(await closing).toBe(true);
  });

  test('a holder that was seen to end while an earlier one was awaited is released without a wait of its own', async () => {
    const { r, bad } = await replaced();
    // Left out for a while, then read again: the replacement now holds the connection too, beside the old thread.
    r.advance(HOLD_FIRST_MS);
    const again = bad.version();
    await posted();
    const closing = bad.close();
    await tick();
    // The live thread exits while the close still waits for the old one's exit; then the old one is seen to end.
    r.started[1]?.exit({ code: 1 });
    r.started[0]?.exit({ code: 0 });
    expect(await closing).toBe(true);
    await again;
  });

  test('a thread that never ends is reported: the close says the connection was not released, after one deadline', async () => {
    const { r, bad } = await replaced();
    const closing = bad.close();
    await tick();
    r.advance(ROWS_DEADLINE_MS);
    expect(await closing).toBe(false);
  });

  test('a ferret whose connection is on the live thread is closed by that thread’s own ack', async () => {
    const r = rig();
    const source = r.client.source('/db', descriptor);
    const asked = source.version();
    await posted();
    r.started[0]?.reply(answer(r.started[0].posted[0]?.id ?? 0, 1));
    await asked;
    const closing = source.close();
    const post = r.started[0]?.posted.at(-1);
    expect(post).toMatchObject({ op: 'close', key: '1' });
    r.started[0]?.reply({ id: post?.id ?? 0, ok: true, value: null });
    expect(await closing).toBe(true);
  });

  test('a close the live thread never answers is not released unless that thread is seen to end', async () => {
    const r = rig();
    const source = r.client.source('/db', descriptor);
    const asked = source.version();
    await posted();
    r.started[0]?.reply(answer(r.started[0].posted[0]?.id ?? 0, 1));
    await asked;
    const closing = source.close();
    r.advance(ROWS_DEADLINE_MS);
    await tick();
    // The unanswered close ended that thread (it is stuck); until its exit is seen the file may still be held.
    r.advance(ROWS_DEADLINE_MS);
    expect(await closing).toBe(false);
  });

  test('a close that misses its deadline leaves no stale hold behind: the key is not left out, so a later look is posted at once (R4-3)', async () => {
    const r = rig();
    const source = r.client.source('/db', descriptor);
    const asked = source.version();
    await posted();
    r.started[0]?.reply(answer(r.started[0].posted[0]?.id ?? 0, 1));
    await asked;
    const closing = source.close();
    r.advance(ROWS_DEADLINE_MS);
    await tick();
    r.advance(ROWS_DEADLINE_MS);
    expect(await closing).toBe(false);
    // The close was never an ordinary look: nothing may have been left out for it.
    const again = source.version();
    await tick();
    expect(r.started[1]?.posted.some(entry => entry.op === 'version')).toBe(true);
    r.started[1]?.reply(answer(r.started[1].posted.at(-1)?.id ?? 0, 1));
    expect((await again).ok).toBe(true);
  });

  test('a thread that crashed holds nothing: closing what it held is released at once, with nothing asked', async () => {
    const r = rig();
    const source = r.client.source('/db', descriptor);
    const asked = source.version();
    await posted();
    r.started[0]?.exit({ code: 1 });
    await asked;
    expect(await source.close()).toBe(true);
    expect(r.started).toHaveLength(1);
  });

  test('a ferret that never read anything has nothing to release', async () => {
    const r = rig();
    expect(await r.client.source('/db', descriptor).close()).toBe(true);
    expect(r.started).toHaveLength(0);
  });
});

describe('a close queued behind a stalled request stays bound to its original thread (N5, round 3)', () => {
  /** Key 1 ("/a") read on the first thread; key 2 ("/b") is posted after it and stalls the thread for good. */
  async function stalled() {
    const r = rig({ hangs: new Set(['2']) });
    const a = r.client.source('/a', descriptor);
    const b = r.client.source('/b', descriptor);
    const first = a.version();
    await posted();
    r.started[0]?.reply(answer(r.started[0].posted[0]?.id ?? 0, 1));
    await first;
    const stall = b.version();
    await posted();
    return { r, a, b, stall };
  }
  const closesOf = (r: ReturnType<typeof rig>) =>
    r.started.map(thread => thread.posted.filter(entry => entry.op === 'close').length);

  test('the close waits behind the stalled request; the stall ends the thread; the fresh thread’s ack never settles it, the old thread’s exit does', async () => {
    const { r, a, stall } = await stalled();
    let result: boolean | undefined;
    const closing = a.close().then(released => {
      result = released;
      return released;
    });
    await tick();
    expect(closesOf(r)).toEqual([1]);
    // The stalled request misses its deadline: the thread is ended (it never exits in this rig) and the others start again.
    r.advance(ROWS_DEADLINE_MS);
    await stall;
    await tick();
    // The close is NOT posted again to a fresh thread: a thread that never had the connection could only say nothing about it.
    expect(
      closesOf(r)
        .slice(1)
        .every(count => count === 0),
    ).toBe(true);
    expect(result).toBeUndefined();
    r.started[0]?.exit({ code: 0 });
    expect(await closing).toBe(true);
  });

  test('a fake fresh thread that acks every close while the original never exits: the close says the connection was not released', async () => {
    const { r, a, stall } = await stalled();
    const closing = a.close();
    await tick();
    r.advance(ROWS_DEADLINE_MS);
    await stall;
    await tick();
    // Whatever a replacement would answer, it is not heard for this close.
    for (const thread of r.started.slice(1))
      for (const entry of thread.posted) thread.reply({ id: entry.id, ok: true, value: null });
    await tick();
    r.advance(ROWS_DEADLINE_MS);
    expect(await closing).toBe(false);
  });
});

describe('the client forgets a thread it has seen end (N12, round 3)', () => {
  test('an exit seen takes the thread out of every holder set, with nothing asked and nothing closed', async () => {
    const r = rig();
    const one = r.client.source('/one', descriptor);
    const two = r.client.source('/two', descriptor);
    const a = one.version();
    const b = two.version();
    await posted();
    r.started[0]?.reply(answer(r.started[0].posted[0]?.id ?? 0, 1));
    r.started[0]?.reply(answer(r.started[0].posted[1]?.id ?? 0, 1));
    await Promise.all([a, b]);
    expect(r.client.tracked()).toBe(2);
    r.started[0]?.exit({ code: 1 });
    expect(r.client.tracked()).toBe(0);
  });

  test('a close that was acknowledged leaves no empty entry behind', async () => {
    const r = rig();
    const source = r.client.source('/db', descriptor);
    const asked = source.version();
    await posted();
    r.started[0]?.reply(answer(r.started[0].posted[0]?.id ?? 0, 1));
    await asked;
    const closing = source.close();
    r.started[0]?.reply({ id: r.started[0].posted.at(-1)?.id ?? 0, ok: true, value: null });
    expect(await closing).toBe(true);
    expect(r.client.tracked()).toBe(0);
  });

  test('a replaced thread’s exit leaves the live thread as the only holder, and a close of it then leaves nothing', async () => {
    const r = rig({ hangs: new Set(['2']) });
    const a = r.client.source('/a', descriptor);
    const b = r.client.source('/b', descriptor);
    const first = a.version();
    await posted();
    r.started[0]?.reply(answer(r.started[0].posted[0]?.id ?? 0, 1));
    await first;
    const stall = b.version();
    await posted();
    r.advance(ROWS_DEADLINE_MS);
    await stall;
    await tick();
    // A fresh thread reads for key 1 again: both threads may hold its connection.
    const again = a.version();
    await posted();
    r.started[1]?.reply(answer(r.started[1].posted.at(-1)?.id ?? 0, 1));
    await again;
    r.started[0]?.exit({ code: 0 });
    const closing = a.close();
    await tick();
    r.started[1]?.reply({ id: r.started[1].posted.at(-1)?.id ?? 0, ok: true, value: null });
    expect(await closing).toBe(true);
    expect(r.client.tracked()).toBe(0);
  });
});
