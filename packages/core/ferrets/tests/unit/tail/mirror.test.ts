import { describe, expect, test } from 'bun:test';
import type { BusPeer, BusResult, StreamEvent, StreamFrom } from '@ferretry/kernel/contract/bus';
import { fixedClock } from '@ferretry/kernel/testing';
import type { FerretId } from '../../../contract/index.ts';
import type { ResumeWire, TailsApi, WireRecord } from '../../../tail/lib/api.ts';
import {
  CATCH_UP_RETRY_MS,
  LAST_WORDS_PAGES,
  REFOLLOW_MS,
  RPC_PARALLEL,
  RPC_PAUSE_MS,
  RPC_TRIES,
  createTailMirror,
} from '../../../tail/lib/mirror.ts';
import type { TailWindow } from '../../../tail/lib/window.ts';
import { nextId, settle } from './support.ts';

type Answer = (body: unknown, options?: unknown) => BusResult<unknown> | Promise<BusResult<unknown>>;
const okay = (value: unknown): BusResult<unknown> => ({ ok: true, value }) as never;
const fails =
  (code: string): Answer =>
  () =>
    ({
      ok: false,
      error: { code, sentence: 'The process ended before it answered; send the same request again.' },
    }) as never;
const bad = fails('closed');

/** A peer that records what it is asked and lets a test drive what its streams and events say. */
function fakePeer(answers: Record<string, Answer> = {}) {
  const calls: { method: string; body: unknown; options: unknown }[] = [];
  const opened: { topic: string; from: StreamFrom; listener: (event: StreamEvent<never, never>) => void }[] = [];
  const cancelled: string[] = [];
  const events = new Map<string, (body: unknown) => void>();
  const flight = { now: 0, most: 0 };
  const peer = {
    call: async (_id: unknown, method: string, body: unknown, options?: unknown) => {
      calls.push({ method, body, options });
      flight.now += 1;
      flight.most = Math.max(flight.most, flight.now);
      try {
        await Promise.resolve();
        return await (answers[method] ?? (() => okay(method === 'tails.detach' ? { head: null } : null)))(
          body,
          options,
        );
      } finally {
        flight.now -= 1;
      }
    },
    cancel: () => undefined,
    onEvent: (topic: string, listener: (body: unknown) => void) => {
      events.set(topic, listener);
      return () => void events.delete(topic);
    },
    open: (topic: string, from: StreamFrom, listener: (event: StreamEvent<never, never>) => void) => {
      opened.push({ topic, from, listener });
      return () => void cancelled.push(topic);
    },
  } as unknown as BusPeer<TailsApi>;
  return { peer, calls, opened, cancelled, events, flight };
}

const wire = (seq: number, epoch = 1): WireRecord => ({
  recordId: `r${seq}`,
  epoch,
  seq,
  kind: 'assistant-text',
  text: `t${seq}`,
});
const resumed =
  (ferrets: ResumeWire['ferrets'] = []): Answer =>
  () =>
    okay({ boot: 'b', ferrets });
const heads = (items: readonly [string, number][], epoch = 1): ResumeWire['ferrets'] =>
  items.map(([ferretId, seq]) => ({ ferretId, epoch, seq, registers: '{}' }));
const item = (body: unknown) => ({ kind: 'item', version: { epoch: 1, seq: 1 }, body }) as never;
const live = (ferretId: string, seq: number, epoch = 1) => item({ ferretId, record: wire(seq, epoch) });

/** The log of every ferret on a pretend host: `head` rows each, read in pages of at most `page`. */
function logs(head: Record<string, number>, page = 50, epoch = 1) {
  const reads: { ferretId: string; epoch: number; after: number }[] = [];
  const read: Answer = body => {
    const { ferretId, after, epoch: asked } = body as { ferretId: string; epoch: number; after: number };
    reads.push({ ferretId, epoch: asked, after });
    const top = head[ferretId] ?? 0;
    const records = Array.from({ length: Math.max(0, Math.min(page, top - after)) }, (_, i) =>
      wire(after + 1 + i, epoch),
    );
    return okay({ records, gapBefore: false });
  };
  return { read, reads, head };
}

const make = () => {
  const time = fixedClock();
  const registers: string[] = [];
  const mirror = createTailMirror({
    newId: nextId,
    clock: time,
    onRegisters: (ferret, snapshot) => registers.push(`${ferret}:${snapshot.turn?.value.state ?? '-'}`),
  });
  return { time, mirror, registers };
};
/** Every record id the feed gives a ferret (a `reset` as such). */
const records = (mirror: ReturnType<typeof make>['mirror'], ferret = 'oak'): string[] => {
  const heard: string[] = [];
  void (async () => {
    for await (const event of mirror.feed.subscribe(ferret as FerretId, { epoch: 1, seq: 0 }))
      heard.push(event.type === 'reset' ? 'reset' : event.record.recordId);
  })();
  return heard;
};
/** The mirror's view is the narrow read-only one; the window behind it (a test may look at its head or push into it) is the same object. */
const windowOf = (mirror: ReturnType<typeof make>['mirror'], ferret: string): TailWindow | undefined =>
  mirror.view(ferret) as unknown as TailWindow | undefined;
const turns = async (n = 8): Promise<void> => {
  for (let i = 0; i < n; i += 1) await settle();
};

test('a reconnect catches up healthy windows while another detach is unanswered', async () => {
  const { mirror } = make();
  const log = logs({ oak: 1, elm: 1 });
  await mirror.link(
    fakePeer({
      'tails.resume': resumed(
        heads([
          ['oak', 1],
          ['elm', 1],
        ]),
      ),
      'tails.read': log.read,
    }).peer,
  );
  mirror.unlink();
  await mirror.detach('oak');
  log.head.elm = 2;
  const gate = Promise.withResolvers<BusResult<unknown>>();
  const linking = mirror.link(
    fakePeer({
      'tails.resume': resumed(
        heads([
          ['oak', 1],
          ['elm', 2],
        ]),
      ),
      'tails.detach': () => gate.promise,
      'tails.read': log.read,
    }).peer,
  );
  await turns();
  const healthy = mirror.view('elm')?.all().at(-1)?.version;
  gate.resolve(okay({ head: { epoch: 1, seq: 1 } }));
  await linking;
  mirror.unlink();
  expect(healthy).toEqual({ epoch: 1, seq: 2 });
});

describe('the tail mirror: linking', () => {
  test('the live stream is opened BEFORE the host is asked what it holds, then each ferret is caught up from the log', async () => {
    const { mirror } = make();
    const log = logs({ oak: 4 });
    const host = fakePeer({ 'tails.resume': resumed(heads([['oak', 4]])), 'tails.read': log.read });
    expect(await mirror.link(host.peer)).toBe(true);
    expect(host.opened.map(open => [open.topic, open.from])).toEqual([['tails.live', 'none']]);
    expect(host.calls.map(call => call.method)).toEqual(['tails.resume', 'tails.read']);
    expect(host.calls[0]?.options).toEqual({ deadlineMs: 15_000 });
    expect(log.reads).toEqual([{ ferretId: 'oak', epoch: 1, after: 0 }]);
    expect(records(mirror)).toEqual([]); // the feed is given what the window holds when the reader listens
    await turns();
    const heard = records(mirror);
    await turns();
    expect(heard).toEqual(['r1', 'r2', 'r3', 'r4']);
  });

  test('a return asks only for what is newer than the window holds (resume by version)', async () => {
    const { mirror } = make();
    const log = logs({ oak: 4 });
    const first = fakePeer({ 'tails.resume': resumed(heads([['oak', 4]])), 'tails.read': log.read });
    await mirror.link(first.peer);
    mirror.unlink();
    expect(first.cancelled).toEqual(['tails.live']);

    log.head.oak = 9;
    const second = fakePeer({ 'tails.resume': resumed(heads([['oak', 9]])), 'tails.read': log.read });
    expect(await mirror.link(second.peer)).toBe(true);
    expect(log.reads.map(read => read.after)).toEqual([0, 4]);
    const heard = records(mirror);
    await turns();
    expect(heard).toEqual(['r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'r7', 'r8', 'r9']);
  });

  test('a head far past the window is read from the newest records the window can hold, then up to the head', async () => {
    const { mirror } = make();
    const log = logs({ oak: 400 });
    const host = fakePeer({ 'tails.resume': resumed(heads([['oak', 400]])), 'tails.read': log.read });
    expect(await mirror.link(host.peer)).toBe(true);
    expect(log.reads[0]).toEqual({ ferretId: 'oak', epoch: 1, after: 200 });
    expect(log.reads.map(read => read.after)).toEqual([200, 250, 300, 350]);
  });

  test('a short page is not the end: it pages on until the head the host named (a byte-limited answer)', async () => {
    const { mirror } = make();
    const log = logs({ oak: 6 }, 2);
    const host = fakePeer({ 'tails.resume': resumed(heads([['oak', 6]])), 'tails.read': log.read });
    expect(await mirror.link(host.peer)).toBe(true);
    expect(log.reads.map(read => read.after)).toEqual([0, 2, 4]);
    const heard = records(mirror);
    await turns();
    expect(heard).toEqual(['r1', 'r2', 'r3', 'r4', 'r5', 'r6']);
  });

  test('a page that comes back empty before the head is never "caught up": link says false and the ferret is tried again', async () => {
    const { mirror, time } = make();
    const log = logs({ oak: 3 });
    let empty = true;
    const host = fakePeer({
      'tails.resume': resumed(heads([['oak', 3]])),
      'tails.read': (body, options) => (empty ? okay({ records: [], gapBefore: false }) : log.read(body, options)),
    });
    expect(await mirror.link(host.peer)).toBe(false);
    empty = false;
    await time.advance(CATCH_UP_RETRY_MS);
    await turns();
    const heard = records(mirror);
    await turns();
    expect(heard).toEqual(['r1', 'r2', 'r3']);
  });

  test('a read the host refuses or a body it cannot read leaves the ferret not caught up; it is not marked done', async () => {
    const { mirror } = make();
    for (const read of [fails('closed'), () => okay({ records: 'no', gapBefore: false })]) {
      const host = fakePeer({ 'tails.resume': resumed(heads([['oak', 3]])), 'tails.read': read });
      expect(await mirror.link(host.peer)).toBe(false);
      expect(mirror.linked()).toBe(true);
      mirror.unlink();
    }
  });

  test('records the host swept from under the window (a gap) start the window over, and a new epoch starts from the head', async () => {
    const { mirror } = make();
    const host = fakePeer({
      'tails.resume': resumed(heads([['oak', 6]])),
      'tails.read': () => okay({ records: [wire(5), wire(6)], gapBefore: true }),
    });
    expect(await mirror.link(host.peer)).toBe(true);
    const heard = records(mirror);
    await turns();
    expect(heard).toEqual(['reset', 'r5', 'r6']);

    const later = fakePeer({
      'tails.resume': resumed(heads([['oak', 2]], 2)),
      'tails.read': () => okay({ records: [wire(1, 2), wire(2, 2)], gapBefore: false }),
    });
    expect(await mirror.link(later.peer)).toBe(true);
    expect(later.calls.at(-1)?.body).toEqual({ ferretId: 'oak', epoch: 2, after: 0 });
    await turns();
    expect(heard.slice(-3)).toEqual(['reset', 'r1', 'r2']);
  });

  test('a host that does not answer the resume: link is false, nothing is followed', async () => {
    const { mirror } = make();
    const host = fakePeer({ 'tails.resume': bad });
    expect(await mirror.link(host.peer)).toBe(false);
    expect(host.calls.filter(call => call.method !== 'tails.resume')).toEqual([]);
  });

  test('a link that is replaced while it waits for the host stops there', async () => {
    const { mirror } = make();
    let release!: (value: BusResult<unknown>) => void;
    const slow = fakePeer({ 'tails.resume': () => new Promise(resolve => (release = resolve)) });
    const waiting = mirror.link(slow.peer);
    await turns();
    const log = logs({ oak: 1 });
    const fast = fakePeer({ 'tails.resume': resumed(heads([['oak', 1]])), 'tails.read': log.read });
    await mirror.link(fast.peer);
    release(okay({ boot: 'b', ferrets: heads([['elm', 1]]) }));
    expect(await waiting).toBe(false);
    expect(slow.calls.map(call => call.method)).toEqual(['tails.resume']);
    expect(mirror.registers('elm')).toBeUndefined();
  });

  test('registers: a good event is learned and told; a malformed one or one for another ferret is ignored', async () => {
    const { mirror, registers } = make();
    const host = fakePeer({ 'tails.resume': resumed(heads([['oak', 0]])) });
    await mirror.link(host.peer);
    const saved = JSON.stringify({
      turn: { version: { boot: 'b', n: 1 }, value: { state: 'working', since: '2026-12-19T00:00:00.000Z' } },
    });
    host.events.get('tails.registers')?.({ ferretId: 'oak', registers: saved });
    host.events.get('tails.registers')?.({ ferretId: 'ghost', registers: saved });
    host.events.get('tails.registers')?.({ nope: 1 });
    expect(mirror.registers('oak')?.turn?.value.state).toBe('working');
    expect(mirror.registers('ghost')).toBeUndefined();
    expect(registers).toEqual(['oak:-', 'oak:working']);
    mirror.unlink();
    expect(host.events.size).toBe(0);
  });
});

describe('the tail mirror: the live stream', () => {
  const linked = async (head: Record<string, number> = { oak: 2 }, page = 50) => {
    const made = make();
    const log = logs(head, page);
    const host = fakePeer({
      'tails.resume': () => okay({ boot: 'b', ferrets: heads(Object.entries(log.head)) }),
      'tails.read': log.read,
    });
    expect(await made.mirror.link(host.peer)).toBe(true);
    return { ...made, host, log, listener: host.opened[0]?.listener as (event: never) => void };
  };

  test('the next record is pushed at once; one already held, one of another ferret and a bad body change nothing', async () => {
    const { mirror, listener, host } = await linked();
    const heard = records(mirror);
    const calls = host.calls.length;
    listener(live('oak', 3));
    listener(live('oak', 3));
    listener(live('oak', 1));
    listener(live('ghost', 1));
    listener(item({ nonsense: true }));
    await turns();
    expect(heard).toEqual(['r1', 'r2', 'r3']);
    expect(host.calls.length).toBe(calls); // the log was not asked for any of it
  });

  test('a record that is not next in line (a gap) asks the log for the missing ones instead of guessing', async () => {
    const { mirror, listener, log } = await linked();
    const heard = records(mirror);
    log.head.oak = 5;
    listener(live('oak', 5));
    await turns();
    expect(heard).toEqual(['r1', 'r2', 'r3', 'r4', 'r5']);
  });

  test('a record for a ferret not caught up yet, and records that arrive during a catch-up, are read from the log, once', async () => {
    const made = make();
    const log = logs({ oak: 3 });
    const host = fakePeer({ 'tails.resume': resumed(heads([['oak', 3]])), 'tails.read': log.read });
    await made.mirror.link(host.peer);
    const listener = host.opened[0]?.listener as (event: never) => void;
    log.head.oak = 8;
    listener(live('oak', 8));
    listener(live('oak', 9)); // while the catch-up to 8 runs
    log.head.oak = 9;
    await turns();
    const heard = records(made.mirror);
    await turns();
    expect(heard).toEqual(['r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'r7', 'r8', 'r9']);
  });

  test('a lost marker, or a reset the host sent, catches every ferret up from the log (and asks the host what it holds)', async () => {
    const { mirror, listener, log, host } = await linked({ oak: 2, elm: 1 });
    const heard = records(mirror);
    log.head.oak = 4;
    log.head.elm = 3;
    const resumes = host.calls.filter(call => call.method === 'tails.resume').length;
    listener(item({ lost: true }));
    await turns();
    expect(heard).toEqual(['r1', 'r2', 'r3', 'r4']);
    expect(host.calls.filter(call => call.method === 'tails.resume')).toHaveLength(resumes + 1);
    const elm = records(mirror, 'elm');
    await turns();
    expect(elm).toEqual(['r1', 'r2', 'r3']);

    log.head.oak = 6;
    listener({ kind: 'reset', version: { epoch: 1, seq: 9 }, page: { records: [] }, more: false } as never);
    await turns();
    expect(heard.slice(-2)).toEqual(['r5', 'r6']);
  });

  test('two catch-up requests at once are one run and ONE more, not a chain', async () => {
    const { listener, host } = await linked();
    const resumes = (): number => host.calls.filter(call => call.method === 'tails.resume').length;
    const before = resumes();
    for (let i = 0; i < 20; i += 1) listener(item({ lost: true }));
    await turns(20);
    expect(resumes() - before).toBeLessThanOrEqual(2);
  });

  test('a stream the host ended on a live link is followed again later, then caught up; one it does not serve is not', async () => {
    const { time, host, log, mirror } = await linked();
    const heard = records(mirror);
    log.head.oak = 4;
    host.opened[0]?.listener({ kind: 'end', error: { code: 'busy', sentence: 's' } } as never);
    await time.advance(REFOLLOW_MS);
    await turns();
    expect(host.opened).toHaveLength(2);
    expect(heard).toEqual(['r1', 'r2', 'r3', 'r4']);
    host.opened[1]?.listener({ kind: 'end', error: { code: 'unknown-method', sentence: 's' } } as never);
    await time.advance(REFOLLOW_MS * 3);
    expect(host.opened).toHaveLength(2);
    host.opened[1]?.listener({ kind: 'end' } as never);
    await time.advance(REFOLLOW_MS * 3);
    expect(host.opened).toHaveLength(3);
  });

  test('a stream that ends after the link went, or whose follow-up finds the link gone, does not follow again', async () => {
    const { mirror, time, host } = await linked();
    const listener = host.opened[0]?.listener;
    listener?.({ kind: 'end', error: { code: 'busy', sentence: 's' } } as never);
    mirror.unlink(); // the pending follow is cancelled with the link
    await time.advance(REFOLLOW_MS * 2);
    expect(host.opened).toHaveLength(1);
    listener?.({ kind: 'end', error: { code: 'closed', sentence: 's' } } as never);
    listener?.(live('oak', 3));
    await time.advance(REFOLLOW_MS * 2);
    expect(host.opened).toHaveLength(1);
  });
});

describe('the tail mirror: asking the host, a bounded way', () => {
  test('a request answered busy is sent again after a pause that grows; the caller never sees the busy', async () => {
    const { mirror, time } = make();
    let busy = 2;
    const log = logs({ oak: 2 });
    const host = fakePeer({
      'tails.resume': resumed(heads([['oak', 2]])),
      'tails.read': (body, options) => (busy-- > 0 ? fails('busy')(body) : log.read(body, options)),
    });
    const linking = mirror.link(host.peer);
    await turns();
    await time.advance(RPC_PAUSE_MS);
    await turns();
    await time.advance(RPC_PAUSE_MS * 2);
    expect(await linking).toBe(true);
    expect(host.calls.filter(call => call.method === 'tails.read')).toHaveLength(3);
  });

  test('a request that stays busy is given up after its tries (link says false); one the host will never answer is tried once', async () => {
    const { mirror, time } = make();
    const stuck = fakePeer({ 'tails.resume': resumed(heads([['oak', 2]])), 'tails.read': fails('busy') });
    const linking = mirror.link(stuck.peer);
    for (let i = 0; i < RPC_TRIES * 2; i += 1) {
      await turns();
      await time.advance(4_000);
    }
    expect(await linking).toBe(false);
    expect(stuck.calls.filter(call => call.method === 'tails.read').length).toBeGreaterThanOrEqual(RPC_TRIES);
    mirror.unlink();

    const never = fakePeer({ 'tails.resume': resumed(heads([['oak', 2]])), 'tails.read': fails('unknown-method') });
    expect(await mirror.link(never.peer)).toBe(false);
    expect(never.calls.filter(call => call.method === 'tails.read')).toHaveLength(1);
  });

  test("300 ferrets: every one is attached and caught up, with never more than the mirror's own bound of calls out at once", async () => {
    const { mirror } = make();
    const names = Array.from({ length: 300 }, (_, i) => `f${i}`);
    const log = logs(Object.fromEntries(names.map(name => [name, 3])));
    const host = fakePeer({
      'tails.resume': resumed(heads(names.map(name => [name, 3] as [string, number]))),
      'tails.read': log.read,
    });
    expect(await mirror.link(host.peer)).toBe(true);
    expect(log.reads).toHaveLength(300);
    expect(host.flight.most).toBeLessThanOrEqual(RPC_PARALLEL);
    for (const name of ['f0', 'f150', 'f299']) {
      const heard = records(mirror, name);
      await turns();
      expect(heard).toEqual(['r1', 'r2', 'r3']);
    }
  });

  test('a ferret that could not be caught up does not make the others wait; link says false and it is tried again until it is', async () => {
    const { mirror, time } = make();
    const log = logs({ oak: 2, elm: 2 });
    let elmFails = true;
    const host = fakePeer({
      'tails.resume': resumed(
        heads([
          ['oak', 2],
          ['elm', 2],
        ]),
      ),
      'tails.read': (body, options) =>
        elmFails && (body as { ferretId: string }).ferretId === 'elm'
          ? okay({ records: [], gapBefore: false })
          : log.read(body, options),
    });
    expect(await mirror.link(host.peer)).toBe(false);
    const oak = records(mirror, 'oak');
    await turns();
    expect(oak).toEqual(['r1', 'r2']);
    elmFails = false;
    await time.advance(CATCH_UP_RETRY_MS);
    await turns();
    const elm = records(mirror, 'elm');
    await turns();
    expect(elm).toEqual(['r1', 'r2']);
  });
});

describe('the tail mirror: attach and detach', () => {
  test('attach before a link is remembered and sent when the link comes; a ferret the host lost is attached again and caught up', async () => {
    const { mirror } = make();
    expect(await mirror.attach('oak', 'claude-code', '/p/oak.jsonl')).toBeUndefined();
    const log = logs({ oak: 3 });
    const host = fakePeer({
      'tails.resume': resumed([]),
      'tails.attach': () => okay({ epoch: 1, seq: 3 }),
      'tails.read': log.read,
    });
    expect(await mirror.link(host.peer)).toBe(true);
    expect(host.calls.filter(call => call.method === 'tails.attach').map(call => call.body)).toEqual([
      { ferretId: 'oak', harness: 'claude-code', file: '/p/oak.jsonl' },
    ]);
    expect(log.reads).toHaveLength(1);
  });

  test('a ferret the host lost and cannot attach again leaves the link not whole; one with an empty log is whole', async () => {
    const { mirror } = make();
    await mirror.attach('oak', 'h', '/f');
    const refusing = fakePeer({ 'tails.resume': resumed([]), 'tails.attach': bad });
    expect(await mirror.link(refusing.peer)).toBe(false);
    mirror.unlink();
    const empty = fakePeer({ 'tails.resume': resumed([]), 'tails.attach': () => okay(null) });
    expect(await mirror.link(empty.peer)).toBe(true);
  });

  test("many attaches at once never put more than the mirror's bound of calls out: the rest wait their turn", async () => {
    const { mirror } = make();
    const host = fakePeer({ 'tails.resume': resumed([]), 'tails.attach': () => okay(null) });
    await mirror.link(host.peer);
    const attached = await Promise.all(Array.from({ length: 40 }, (_, i) => mirror.attach(`f${i}`, 'h', `/f${i}`)));
    expect(attached).toEqual(Array.from({ length: 40 }, () => null));
    expect(host.flight.most).toBeLessThanOrEqual(RPC_PARALLEL);
    expect(host.calls.filter(call => call.method === 'tails.attach')).toHaveLength(40);
  });

  test('attach on a live link catches the ferret up to the head the host names; with an empty log there is nothing to read', async () => {
    const { mirror } = make();
    const log = logs({ oak: 2 });
    const host = fakePeer({
      'tails.resume': resumed([]),
      'tails.attach': body => okay((body as { ferretId: string }).ferretId === 'oak' ? { epoch: 1, seq: 2 } : null),
      'tails.read': log.read,
    });
    await mirror.link(host.peer);
    expect(await mirror.attach('oak', 'h', '/f')).toEqual({ epoch: 1, seq: 2 });
    expect(await mirror.attach('elm', 'h', '/g')).toBeNull();
    expect(log.reads).toHaveLength(1);
    const heard = records(mirror);
    await turns();
    expect(heard).toEqual(['r1', 'r2']);
  });

  test('an attach the host refuses is not caught up', async () => {
    const { mirror } = make();
    const host = fakePeer({ 'tails.resume': resumed([]), 'tails.attach': bad });
    await mirror.link(host.peer);
    expect(await mirror.attach('oak', 'h', '/f')).toBeUndefined();
  });

  test('an attach whose link went meanwhile is not followed on the old peer', async () => {
    const { mirror } = make();
    let release!: (value: BusResult<unknown>) => void;
    const log = logs({ elm: 2 });
    const slow = fakePeer({
      'tails.resume': resumed([]),
      'tails.attach': () => new Promise(resolve => (release = resolve)),
      'tails.read': log.read,
    });
    await mirror.link(slow.peer);
    const attaching = mirror.attach('elm', 'h', '/f');
    await turns();
    mirror.unlink();
    release(okay({ epoch: 1, seq: 2 }));
    await attaching;
    expect(log.reads).toEqual([]);
  });

  test('detach tells a live host and forgets the ferret; it is quiet for one never attached or while unlinked', async () => {
    const { mirror } = make();
    await mirror.detach('ghost');
    const log = logs({ oak: 1 });
    const host = fakePeer({ 'tails.resume': resumed(heads([['oak', 1]])), 'tails.read': log.read });
    await mirror.link(host.peer);
    await mirror.detach('oak');
    expect(host.calls.at(-1)?.method).toBe('tails.detach');
    expect(host.calls.at(-1)?.body).toEqual({ ferretId: 'oak' });
    await mirror.attach('elm', 'h', '/f');
    mirror.unlink();
    const before = host.calls.length;
    await mirror.detach('elm');
    expect(host.calls.length).toBe(before);
    expect(mirror.linked()).toBe(false);
  });
});

/** Lets `ms` of time pass a second at a time, with the loop turning in between: a retry chain needs both. */
const passing = async (time: ReturnType<typeof make>['time'], ms: number): Promise<void> => {
  for (let i = 0; i < ms / 1_000; i += 1) {
    await time.advance(1_000);
    await turns(2);
  }
};

describe('round 2: a read that fails is not an empty log (item 1)', () => {
  test('a ferret the host could not read is named by the resume: link says false and the resume is asked again until it answers', async () => {
    const { mirror, time } = make();
    const log = logs({ oak: 4 });
    let down = true;
    const host = fakePeer({
      'tails.resume': () =>
        okay({
          boot: 'b',
          ferrets: down ? [] : heads([['oak', 4]]),
          unreadable: down ? ['oak'] : [],
        }),
      'tails.read': log.read,
    });
    expect(await mirror.link(host.peer)).toBe(false);
    expect(host.calls.filter(call => call.method === 'tails.read')).toEqual([]);
    down = false;
    await time.advance(CATCH_UP_RETRY_MS);
    await turns();
    const heard = records(mirror);
    await turns();
    expect(heard).toEqual(['r1', 'r2', 'r3', 'r4']);
  });

  test('an attach the host refuses for an unreadable log is not "attached, empty": it returns nothing and is tried again', async () => {
    const { mirror, time } = make();
    const log = logs({ oak: 3 });
    let down = true;
    const host = fakePeer({
      'tails.resume': resumed([]),
      'tails.attach': () => (down ? fails('refused')(null) : okay({ epoch: 1, seq: 3 })),
      'tails.read': log.read,
    });
    await mirror.link(host.peer);
    const attaching = mirror.attach('oak', 'h', '/f');
    for (let i = 0; i < RPC_TRIES + 2; i += 1) {
      await turns();
      await time.advance(4_000);
    }
    expect(await attaching).toBeUndefined();
    down = false;
    await passing(time, 60_000);
    await turns();
    const heard = records(mirror);
    await turns();
    expect(heard).toEqual(['r1', 'r2', 'r3']);
  });
});

describe('round 2: an empty head is caught up (item 3)', () => {
  test('a head with no rows (a checkpoint only) is caught up at once: nothing is read and link says true', async () => {
    const { mirror, time } = make();
    const host = fakePeer({
      'tails.resume': resumed([{ ferretId: 'oak', epoch: 1, seq: 0, registers: '{}' }]),
      'tails.read': () => okay({ records: [], gapBefore: false }),
    });
    expect(await mirror.link(host.peer)).toBe(true);
    await passing(time, 60_000);
    await turns();
    expect(host.calls.filter(call => call.method === 'tails.read')).toEqual([]);
  });

  test('an attach that names an empty head reads nothing and is not retried', async () => {
    const { mirror, time } = make();
    const host = fakePeer({ 'tails.resume': resumed([]), 'tails.attach': () => okay({ epoch: 1, seq: 0 }) });
    await mirror.link(host.peer);
    expect(await mirror.attach('oak', 'h', '/f')).toEqual({ epoch: 1, seq: 0 });
    await passing(time, 60_000);
    await turns();
    expect(host.calls.filter(call => call.method === 'tails.read')).toEqual([]);
  });

  test('a new epoch with no rows empties the window the old epoch filled, and the reader is told', async () => {
    const { mirror } = make();
    const log = logs({ oak: 3 });
    const first = fakePeer({ 'tails.resume': resumed(heads([['oak', 3]])), 'tails.read': log.read });
    await mirror.link(first.peer);
    const heard = records(mirror);
    await turns();
    expect(heard).toEqual(['r1', 'r2', 'r3']);
    mirror.unlink();
    const second = fakePeer({ 'tails.resume': resumed(heads([['oak', 0]], 2)) });
    expect(await mirror.link(second.peer)).toBe(true);
    await turns();
    expect(heard.slice(3)).toEqual(['reset']);
    expect(second.calls.filter(call => call.method === 'tails.read')).toEqual([]);
    const after = records(mirror);
    await turns();
    expect(after).toEqual([]);
  });
});

describe('round 2: recovery does not give up (item 4)', () => {
  test('a lost marker followed by failed resumes is asked again later, with a pause that grows to a cap, until the host answers', async () => {
    const { mirror, time } = make();
    const log = logs({ oak: 2 });
    let up = true;
    const host = fakePeer({
      'tails.resume': () => (up ? okay({ boot: 'b', ferrets: heads([['oak', log.head.oak as number]]) }) : bad(null)),
      'tails.read': log.read,
    });
    await mirror.link(host.peer);
    const listener = host.opened[0]?.listener as (event: never) => void;
    const resumes = (): number => host.calls.filter(call => call.method === 'tails.resume').length;
    up = false;
    log.head.oak = 5;
    listener(item({ lost: true }));
    await turns();
    // Ten minutes of a host that does not answer: a few tries with a growing pause, never a busy loop.
    for (let i = 0; i < 600; i += 1) {
      await time.advance(1_000);
      await turns(2);
    }
    expect(resumes()).toBeGreaterThan(RPC_TRIES * 2);
    expect(resumes()).toBeLessThan(RPC_TRIES * 2 + 60);
    up = true;
    await passing(time, 60_000);
    await turns();
    const heard = records(mirror);
    await turns();
    expect(heard).toEqual(['r1', 'r2', 'r3', 'r4', 'r5']);
  });

  test('a first link whose resume is never answered is asked again, and stops when the link goes', async () => {
    const { mirror, time } = make();
    let up = false;
    const log = logs({ oak: 1 });
    const host = fakePeer({
      'tails.resume': () => (up ? okay({ boot: 'b', ferrets: heads([['oak', 1]]) }) : bad(null)),
      'tails.read': log.read,
    });
    expect(await mirror.link(host.peer)).toBe(false);
    up = true;
    await passing(time, 60_000);
    await turns();
    expect(records(mirror)).toEqual([]); // subscribing after the fact still reads the window
    expect(log.reads).toHaveLength(1);
    mirror.unlink();
    const calls = host.calls.length;
    up = false;
    await passing(time, 600_000);
    await turns();
    expect(host.calls.length).toBe(calls);
  });

  test('a remembered attachment that failed every try is attached again later, and not after detach or unlink', async () => {
    const { mirror, time } = make();
    const log = logs({ oak: 2, elm: 1 });
    let attachable = false;
    const host = fakePeer({
      'tails.resume': resumed([]),
      'tails.attach': body =>
        attachable
          ? okay({ epoch: 1, seq: log.head[(body as { ferretId: string }).ferretId] as number })
          : fails('busy')(body),
      'tails.read': log.read,
    });
    await mirror.link(host.peer);
    const settledTries = async (): Promise<void> => {
      for (let i = 0; i < RPC_TRIES * 2; i += 1) {
        await turns();
        await time.advance(4_000);
      }
    };
    const attaching = mirror.attach('oak', 'h', '/o');
    const other = mirror.attach('elm', 'h', '/e');
    await settledTries();
    expect(await attaching).toBeUndefined();
    expect(await other).toBeUndefined();
    const attachCalls = (): number => host.calls.filter(call => call.method === 'tails.attach').length;
    const letting = mirror.detach('elm'); // cancels elm's pending attempt
    await passing(time, 5_000);
    await letting;
    const before = attachCalls();
    attachable = true;
    await passing(time, 60_000);
    await turns();
    expect(
      host.calls
        .filter(call => call.method === 'tails.attach')
        .map(call => (call.body as { ferretId: string }).ferretId)
        .slice(before),
    ).toEqual(['oak']);
    const heard = records(mirror);
    await turns();
    expect(heard).toEqual(['r1', 'r2']);

    attachable = false;
    const pine = mirror.attach('pine', 'h', '/p');
    await passing(time, 8_000);
    await pine;
    mirror.unlink();
    const quiet = host.calls.length;
    attachable = true;
    await passing(time, 600_000);
    await turns();
    expect(host.calls.length).toBe(quiet);
  });
});

describe("round 2: one ferret's requests", () => {
  test("a request that throws is that caller's failure only: the next request about the ferret still goes out", async () => {
    const { mirror } = make();
    let throwing = true;
    const host = fakePeer({
      'tails.resume': resumed([]),
      'tails.attach': () => {
        if (throwing) throw new Error('the bus is gone');
        return okay(null);
      },
    });
    await mirror.link(host.peer);
    await expect(mirror.attach('oak', 'h', '/f')).rejects.toThrow('the bus is gone');
    throwing = false;
    expect(await mirror.attach('oak', 'h', '/f')).toBeNull();
  });
});

describe('round 2: a snapshot that is stale is not applied (item 5)', () => {
  const saved = (state: string, n: number, boot = 'b'): string =>
    JSON.stringify({ turn: { version: { boot, n }, value: { state, since: '2026-12-19T00:00:00.000Z' } } });

  test('a background resume that was answered before a detach does not bring the tail back', async () => {
    const { mirror, registers } = make();
    const log = logs({ oak: 2 });
    let release!: (value: BusResult<unknown>) => void;
    let slow = false;
    const host = fakePeer({
      'tails.resume': () =>
        slow ? new Promise(resolve => (release = resolve)) : okay({ boot: 'b', ferrets: heads([['oak', 2]]) }),
      'tails.read': log.read,
    });
    await mirror.link(host.peer);
    const listener = host.opened[0]?.listener as (event: never) => void;
    slow = true;
    listener(item({ lost: true }));
    await turns();
    await mirror.detach('oak');
    const before = registers.length;
    release(okay({ boot: 'b', ferrets: [{ ferretId: 'oak', epoch: 1, seq: 2, registers: saved('working', 1) }] }));
    await turns();
    expect(mirror.registers('oak')).toBeUndefined();
    expect(registers).toHaveLength(before);
    await expect(
      mirror.feed
        .subscribe('oak' as FerretId, 'end')
        [Symbol.asyncIterator]()
        .next(),
    ).rejects.toThrow();
    // The host was still tailing it: the mirror says so again instead of keeping a tail nobody asked for.
    expect(host.calls.filter(call => call.method === 'tails.detach')).toHaveLength(2);
  });

  test('a snapshot older than a register the mirror holds never takes it back; a newer one does', async () => {
    const { mirror } = make();
    const log = logs({ oak: 1 });
    let snapshot = saved('working', 1);
    const host = fakePeer({
      'tails.resume': () => okay({ boot: 'b', ferrets: [{ ferretId: 'oak', epoch: 1, seq: 1, registers: snapshot }] }),
      'tails.read': log.read,
    });
    await mirror.link(host.peer);
    expect(mirror.registers('oak')?.turn?.value.state).toBe('working');
    host.events.get('tails.registers')?.({ ferretId: 'oak', registers: saved('idle', 2) });
    expect(mirror.registers('oak')?.turn?.value.state).toBe('idle');
    const listener = host.opened[0]?.listener as (event: never) => void;
    listener(item({ lost: true })); // a background resume with the older snapshot
    await turns();
    expect(mirror.registers('oak')?.turn?.version.n).toBe(2);
    expect(mirror.registers('oak')?.turn?.value.state).toBe('idle');
    // An update of a start that is over is ignored too, and a newer count of this start is taken.
    host.events.get('tails.registers')?.({ ferretId: 'oak', registers: saved('working', 9, 'old') });
    expect(mirror.registers('oak')?.turn?.version.n).toBe(2);
    snapshot = saved('working', 3);
    listener(item({ lost: true }));
    await turns();
    expect(mirror.registers('oak')?.turn?.value).toMatchObject({ state: 'working' });
    expect(mirror.registers('oak')?.turn?.version.n).toBe(3);
  });

  test('a register the host no longer has is dropped only when it was of another start', async () => {
    const { mirror } = make();
    const log = logs({ oak: 1 });
    let snapshot = saved('working', 1, 'old');
    const host = fakePeer({
      'tails.resume': () => okay({ boot: 'b', ferrets: [{ ferretId: 'oak', epoch: 1, seq: 1, registers: snapshot }] }),
      'tails.read': log.read,
    });
    await mirror.link(host.peer);
    const listener = host.opened[0]?.listener as (event: never) => void;
    snapshot = '{}';
    listener(item({ lost: true }));
    await turns();
    expect(mirror.registers('oak')).toEqual({});
  });

  test('a link answered after it was replaced by the SAME peer is not applied', async () => {
    const { mirror } = make();
    let release!: (value: BusResult<unknown>) => void;
    let first = true;
    const host = fakePeer({
      'tails.resume': () => {
        if (!first) return okay({ boot: 'b', ferrets: [] });
        first = false;
        return new Promise(resolve => (release = resolve));
      },
    });
    const waiting = mirror.link(host.peer);
    await turns();
    mirror.unlink();
    expect(await mirror.link(host.peer)).toBe(true);
    release(okay({ boot: 'b', ferrets: heads([['ghost', 1]]) }));
    expect(await waiting).toBe(false);
    expect(mirror.registers('ghost')).toBeUndefined();
  });
});

describe('the tail mirror: the view', () => {
  test('a ferret the mirror holds has a view of its window that answers at once; one it does not hold has none', async () => {
    const { mirror } = make();
    expect(mirror.view('oak')).toBeUndefined();
    const log = logs({ oak: 2 });
    const host = fakePeer({
      'tails.resume': resumed(heads([['oak', 2]])),
      'tails.read': log.read,
    });
    await mirror.link(host.peer);
    const view = mirror.view('oak');
    expect(view?.all().map(record => record.recordId)).toEqual(['r1', 'r2']);
    expect(mirror.view('elm')).toBeUndefined();
  });
});

describe('the tail mirror: the host loses its masks, and gets them back', () => {
  test('a ferret refused for want of masks while a read fails is not "attached, empty": the link is not whole each time until both work, then it is caught up', async () => {
    const { mirror, time } = make();
    const log = logs({ oak: 2 });
    let masks = false;
    let readable = false;
    const refused = () =>
      ({ ok: false, error: { code: 'refused', reason: 'masks-unavailable', sentence: 'no masks' } }) as never;
    await mirror.attach('elm', 'h', '/g');
    const host = fakePeer({
      'tails.resume': resumed(heads([['oak', 2]])),
      'tails.attach': () => (masks ? okay(null) : refused()),
      'tails.read': (body, options) => (readable ? log.read(body, options) : fails('failed')(body)),
    });
    const pass = async (rounds: number): Promise<void> => {
      for (let i = 0; i < rounds; i += 1) {
        await turns();
        await time.advance(4_000);
      }
      await turns();
    };
    const linking = mirror.link(host.peer);
    await pass(RPC_TRIES * 2);
    expect(await linking).toBe(false);
    let seen = records(mirror, 'oak');
    await turns();
    expect(seen).toEqual([]); // nothing is invented while the read fails
    await pass(RPC_TRIES * 2);
    expect(records(mirror, 'oak')).toEqual([]);
    masks = true;
    readable = true;
    await pass(RPC_TRIES * 4);
    seen = records(mirror, 'oak');
    await turns();
    expect(seen).toEqual(['r1', 'r2']);
  });
});

describe('round 3: registers across a host restart', () => {
  const at = '2026-12-19T00:00:00.000Z';
  const turn = (state: string, n: number, boot: string) => ({
    turn: { version: { boot, n }, value: { state, since: at } },
  });
  const oakAt = (registers: object): ResumeWire['ferrets'] => [
    { ferretId: 'oak', epoch: 1, seq: 0, registers: JSON.stringify(registers) },
  ];

  test("an update of the NEW start heard before the resume answers is not lost to the old start's value", async () => {
    const { mirror } = make();
    const one = fakePeer({ 'tails.resume': () => okay({ boot: 'b', ferrets: oakAt(turn('idle', 5, 'b')) }) });
    await mirror.link(one.peer);
    mirror.unlink();
    let release!: (value: BusResult<unknown>) => void;
    const two = fakePeer({ 'tails.resume': () => new Promise(resolve => (release = resolve)) });
    const linking = mirror.link(two.peer);
    await turns();
    two.events.get('tails.registers')?.({ ferretId: 'oak', registers: JSON.stringify(turn('working', 2, 'c')) });
    expect(mirror.registers('oak')?.turn?.value.state).toBe('working');
    // The resume names the same start with an OLDER count: it never takes the newer value back.
    release(okay({ boot: 'c', ferrets: oakAt(turn('idle', 1, 'c')) }));
    await linking;
    expect(mirror.registers('oak')?.turn?.version).toEqual({ boot: 'c', n: 2 });
    expect(mirror.registers('oak')?.turn?.value.state).toBe('working');
  });

  test('after a host restart the first whole update of the new start drops what only the old start had (a half-written partial)', async () => {
    const { mirror } = make();
    const partial = { partial: { version: { boot: 'b', n: 3 }, value: { recordId: 'r9', text: 'half writ' } } };
    const approvals = { approvals: { version: { boot: 'b', n: 1 }, value: [] } };
    const one = fakePeer({
      'tails.resume': () =>
        okay({ boot: 'b', ferrets: oakAt({ ...turn('working', 5, 'b'), ...partial, ...approvals }) }),
    });
    await mirror.link(one.peer);
    expect(mirror.registers('oak')?.partial?.value).toEqual({ recordId: 'r9', text: 'half writ' });
    mirror.unlink();
    const two = fakePeer({ 'tails.resume': () => okay({ boot: 'c', ferrets: [] }), 'tails.attach': () => okay(null) });
    await mirror.link(two.peer);
    await mirror.attach('oak', 'claude', '/x');
    // An update of the OLD start, or one with no register at all, changes nothing.
    two.events.get('tails.registers')?.({ ferretId: 'oak', registers: JSON.stringify(turn('idle', 9, 'b')) });
    two.events.get('tails.registers')?.({ ferretId: 'oak', registers: '{}' });
    expect(mirror.registers('oak')?.turn?.version).toEqual({ boot: 'b', n: 5 });
    two.events.get('tails.registers')?.({ ferretId: 'oak', registers: JSON.stringify(turn('idle', 2, 'c')) });
    expect(mirror.registers('oak') as unknown).toEqual(turn('idle', 2, 'c'));
  });

  test('an older version of the same start never wins, and an update of another start than the resume named is ignored', async () => {
    const { mirror } = make();
    const host = fakePeer({ 'tails.resume': () => okay({ boot: 'c', ferrets: oakAt(turn('working', 4, 'c')) }) });
    await mirror.link(host.peer);
    host.events.get('tails.registers')?.({ ferretId: 'oak', registers: JSON.stringify(turn('idle', 3, 'c')) });
    host.events.get('tails.registers')?.({ ferretId: 'oak', registers: JSON.stringify(turn('idle', 99, 'b')) });
    expect(mirror.registers('oak') as unknown).toEqual(turn('working', 4, 'c'));
  });
});

describe('the tail mirror: a stop and a revive never leave a follower without a word (FT-14 blocker 1)', () => {
  const ids = (from: number, to: number): string[] => Array.from({ length: to - from + 1 }, (_, i) => `r${from + i}`);
  const rig = async (ferretHead: number, page = 50) => {
    const { time, mirror } = make();
    const log = logs({ oak: ferretHead }, page);
    const host = fakePeer({
      'tails.resume': resumed([]),
      'tails.attach': () => okay({ epoch: 1, seq: log.head.oak ?? 0 }),
      'tails.read': log.read,
    });
    await mirror.link(host.peer);
    await mirror.attach('oak', 'h', '/f');
    return { time, mirror, log, host };
  };

  test('a follower hears the last words flushed at the stop, then the revived ferret in the SAME window, with no hole and no repeat', async () => {
    const { mirror, log, host } = await rig(3);
    const heard = records(mirror);
    await turns();
    expect(heard).toEqual(ids(1, 3));
    const window = mirror.view('oak');
    log.head.oak = 5; // written when the host settled the tap at the stop, after the live stream stopped carrying it
    await mirror.detach('oak');
    await turns();
    expect(heard).toEqual(ids(1, 5));
    expect(host.calls.map(call => call.method).slice(-3)).toEqual(['tails.detach', 'tails.read', 'tails.read']); // the last read answers nothing: that ends it
    expect(mirror.view('oak')).toBe(window); // parked: still answered, because somebody follows it
    log.head.oak = 7;
    await mirror.attach('oak', 'h', '/f');
    await turns();
    expect(heard).toEqual(ids(1, 7));
    expect(mirror.view('oak')).toBe(window);
  });

  test('a revive that starts another epoch tells the follower to start over, and the old words never overwrite it', async () => {
    const { mirror, log } = await rig(2);
    const heard = records(mirror);
    await turns();
    await mirror.detach('oak');
    await turns();
    const reads: Answer = body => {
      const { epoch } = body as { epoch: number };
      return epoch === 2 ? okay({ records: [wire(1, 2), wire(2, 2)], gapBefore: false }) : log.read(body);
    };
    const host2 = fakePeer({
      'tails.resume': resumed([]),
      'tails.attach': () => okay({ epoch: 2, seq: 2 }),
      'tails.read': reads,
    });
    await mirror.unlink();
    await mirror.link(host2.peer);
    await mirror.attach('oak', 'h', '/f');
    await turns();
    expect(heard).toEqual(['r1', 'r2', 'reset', 'r1', 'r2']);
    expect(windowOf(mirror, 'oak')?.head()).toEqual({ epoch: 2, seq: 2 });
  });

  test('nobody follows: the window is gone at the detach, and one parked is dropped when its last follower leaves', async () => {
    const quiet = await rig(2);
    await quiet.mirror.detach('oak');
    expect(quiet.mirror.view('oak')).toBeUndefined();
    expect(quiet.host.calls.at(-1)?.method).toBe('tails.detach'); // no last read: nobody is waiting for it
    const { mirror } = await rig(2);
    const first = mirror.view('oak')?.subscribe(() => undefined);
    const second = mirror.view('oak')?.subscribe(() => undefined);
    await mirror.detach('oak');
    expect(mirror.view('oak')).toBeDefined();
    first?.();
    expect(mirror.view('oak')).toBeDefined();
    second?.();
    expect(mirror.view('oak')).toBeUndefined();
  });

  test('a parked window re-adopted by a revive is no longer dropped when its followers leave while the ferret lives again', async () => {
    const { mirror } = await rig(2);
    const leave = mirror.view('oak')?.subscribe(() => undefined);
    await mirror.detach('oak');
    await mirror.attach('oak', 'h', '/f');
    leave?.();
    expect(mirror.view('oak')).toBeDefined();
  });

  test('with the link down nothing is asked and the follower keeps the window; a host that does not answer the detach does not hold it, or get a read', async () => {
    const down = await rig(2);
    const follow = down.mirror.view('oak')?.subscribe(() => undefined);
    down.mirror.unlink();
    const calls = down.host.calls.length;
    await down.mirror.detach('oak');
    expect(down.host.calls.length).toBe(calls);
    expect(down.mirror.view('oak')).toBeDefined();
    follow?.();
    expect(down.mirror.view('oak')).toBeUndefined();

    const { mirror, time, host } = await (async () => {
      const { time, mirror } = make();
      const host = fakePeer({
        'tails.resume': resumed([]),
        'tails.attach': () => okay({ epoch: 1, seq: 0 }),
        'tails.detach': bad,
      });
      await mirror.link(host.peer);
      await mirror.attach('oak', 'h', '/f');
      return { time, mirror, host };
    })();
    mirror.view('oak')?.subscribe(() => undefined);
    const detaching = mirror.detach('oak');
    for (let i = 0; i < 12; i += 1) {
      await time.advance(1_000);
      await turns();
    }
    await detaching;
    expect(host.calls.map(call => call.method)).not.toContain('tails.read');
    expect(mirror.view('oak')).toBeDefined();
  });

  test('an empty stopped window verifies the final empty read, and a failed read leaves it as it was', async () => {
    const { mirror, log } = await rig(0);
    mirror.view('oak')?.subscribe(() => undefined);
    await mirror.detach('oak');
    expect(log.reads).toEqual([{ ferretId: 'oak', epoch: 0, after: 0 }]);
    const second = await rig(2);
    second.mirror.view('oak')?.subscribe(() => undefined);
    await turns();
    second.log.head.oak = 2;
    await second.mirror.detach('oak'); // nothing newer than held: the read answers no rows
    expect(windowOf(second.mirror, 'oak')?.head()).toEqual({ epoch: 1, seq: 2 });
  });

  test('300 ferrets stopped at once: only the followed windows stay', async () => {
    const { mirror } = make();
    const host = fakePeer({
      'tails.resume': resumed([]),
      'tails.attach': () => okay(null),
      'tails.read': logs({}).read,
    });
    await mirror.link(host.peer);
    const names = Array.from({ length: 300 }, (_, i) => `f${i}`);
    await Promise.all(names.map(name => mirror.attach(name, 'h', `/${name}`)));
    for (const name of names.slice(0, 3)) mirror.view(name)?.subscribe(() => undefined);
    await Promise.all(names.map(name => mirror.detach(name)));
    expect(names.filter(name => mirror.view(name) !== undefined)).toEqual(['f0', 'f1', 'f2']);
  });
});

describe('the tail mirror: the last words of a stopped ferret (round 3)', () => {
  const ids = (from: number, to: number): string[] => Array.from({ length: to - from + 1 }, (_, i) => `r${from + i}`);
  const rig = async (head: number, page: number, wrap: (read: Answer) => Answer = read => read) => {
    const { mirror } = make();
    const log = logs({ oak: head }, page);
    const host = fakePeer({
      'tails.resume': resumed([]),
      'tails.attach': () => okay({ epoch: 1, seq: log.head.oak ?? 0 }),
      'tails.read': wrap(log.read),
    });
    await mirror.link(host.peer);
    await mirror.attach('oak', 'h', '/f');
    return { mirror, log, host };
  };

  test('a last burst longer than one page is read on until an answer is empty', async () => {
    const { mirror, log } = await rig(3, 2);
    const heard = records(mirror);
    await turns();
    log.head.oak = 10;
    await mirror.detach('oak');
    await turns();
    expect(heard).toEqual(ids(1, 10));
    expect(log.reads.slice(-5).map(read => read.after)).toEqual([3, 5, 7, 9, 10]);
  });

  test('a burst longer than the page bound stops there; the next attach brings the rest', async () => {
    const { mirror, log } = await rig(1, 1);
    const heard = records(mirror);
    await turns();
    log.head.oak = 40;
    await mirror.detach('oak');
    await turns();
    expect(heard).toEqual(ids(1, 1 + LAST_WORDS_PAGES));
    await mirror.attach('oak', 'h', '/f');
    await turns();
    expect(heard.at(-1)).toBe('r40');
  });

  test('a revive that moved the window while the read was out is never taken back, whatever the read says', async () => {
    let moved = false;
    const { mirror, log } = await rig(3, 50, read => body => {
      const answer = read(body) as { value: { records: unknown[] } };
      if (!moved) return answer as never;
      // The revive's own catch-up pushed r4 while this read was out; the read still says it saw older rows, with a gap.
      windowOf(mirror, 'oak')?.push({
        recordId: 'r4',
        version: { epoch: 1, seq: 4 },
        kind: 'assistant-text',
        text: 't4',
      });
      return okay({ records: answer.value.records, gapBefore: true });
    });
    const heard = records(mirror);
    await turns();
    moved = true;
    log.head.oak = 6;
    await mirror.detach('oak');
    await turns();
    expect(heard).toEqual(ids(1, 4));
    expect(heard).not.toContain('reset');
  });
});

test('an open empty window sees its first row committed during detach', async () => {
  const { tailRig, memoryFiles, line } = await import('./support.ts');
  const files = memoryFiles();
  const gate = Promise.withResolvers<void>();
  const rig = tailRig({
    files: {
      ...files,
      read: async (...args) => {
        await gate.promise;
        return await files.read(...args);
      },
    },
  });
  files.append('/h/oak.jsonl', line('only'));
  const conn = await rig.connect();
  const mirror = createTailMirror({ newId: nextId, clock: rig.time });
  await mirror.link(conn.peer);
  await mirror.attach('oak', 'fake', '/h/oak.jsonl');
  const cancel = new AbortController();
  const iterator = mirror.feed.subscribe('oak' as FerretId, 'end', { signal: cancel.signal })[Symbol.asyncIterator]();
  const reading = iterator.next();
  const detaching = mirror.detach('oak');
  await settle();
  gate.resolve();
  await detaching;
  cancel.abort();
  const event = await reading;
  expect(event.done ? 'done' : event.value.type).toBe('record');
  await rig.host.stop();
});

test('successful stops retire detached IDs without requiring another resume', async () => {
  const via = fakePeer({ 'tails.resume': resumed() });
  const mirror = createTailMirror({ newId: nextId, clock: fixedClock() });
  await mirror.link(via.peer);
  for (let n = 0; n < 100; n += 1) {
    await mirror.attach(`oak-${n}`, 'fake', `/h/${n}`);
    await mirror.detach(`oak-${n}`);
  }
  await settle();
  expect(mirror.retained()).toEqual({ following: 0, detached: 0, parked: 0, lanes: 0 });
});

describe('the tail mirror: evidence that a detached transcript was drained', () => {
  const SOURCE = 'aaaaaaaaaaaaaaa1';
  const rig = async (head = 1) => {
    const drained: { ferret: string; source: string }[] = [];
    const mirror = createTailMirror({
      newId: nextId,
      clock: fixedClock(),
      onDrained: (ferret, source) => drained.push({ ferret, source }),
    });
    const log = logs({ oak: head }, 1);
    const answers: Record<string, Answer> = {
      'tails.resume': resumed([]),
      'tails.attach': () => okay({ epoch: 1, seq: log.head.oak ?? 0 }),
      'tails.read': log.read,
      'tails.detach': () => okay({ head: null, source: SOURCE }),
    };
    const host = fakePeer(answers);
    await mirror.link(host.peer);
    await mirror.attach('oak', 'h', '/invented-transcript');
    const leave = mirror.view('oak')?.subscribe(() => undefined);
    return { mirror, log, host, answers, drained, leave };
  };

  test('only a successful final empty read after detach announces the drained file', async () => {
    const { mirror, log, drained } = await rig();
    log.head.oak = 3;
    await mirror.detach('oak');
    expect(log.reads.slice(-3).map(read => read.after)).toEqual([1, 2, 3]);
    expect(drained).toEqual([{ ferret: 'oak', source: SOURCE }]);
  });

  test('a drain the host names no source for is never announced: no proof of which file it was', async () => {
    const { mirror, answers, drained } = await rig();
    answers['tails.detach'] = () => okay({ head: null });
    await mirror.detach('oak');
    expect(drained).toEqual([]);
  });

  test('a source that is not 16 lowercase hex is no proof and is never announced', async () => {
    for (const source of ['/invented-transcript', 'AAAAAAAAAAAAAAAA', 'aaaa', 'i:1:2']) {
      const { mirror, answers, drained } = await rig();
      answers['tails.detach'] = () => okay({ head: null, source });
      await mirror.detach('oak');
      expect(drained).toEqual([]);
    }
  });

  test('an initially disconnected detach reads and announces on reconnect, exactly once', async () => {
    const { mirror, log, answers, drained } = await rig();
    mirror.unlink();
    await mirror.detach('oak');
    expect(drained).toEqual([]);
    log.head.oak = 2;
    await mirror.link(fakePeer(answers).peer);
    await turns();
    expect(drained).toEqual([{ ferret: 'oak', source: SOURCE }]);
    mirror.unlink();
    await mirror.link(fakePeer(answers).peer);
    await turns();
    expect(drained).toHaveLength(1);
  });

  test('a later resume that still names a detached ferret never announces the same drain twice', async () => {
    const { mirror, answers, drained } = await rig();
    await mirror.detach('oak');
    mirror.unlink();
    await mirror.link(fakePeer({ ...answers, 'tails.resume': resumed(heads([['oak', 1]])) }).peer);
    await turns();
    expect(drained).toHaveLength(1);
  });

  test('an unacknowledged detach proves nothing; an empty followed window needs a real empty read', async () => {
    const failed = await rig();
    failed.answers['tails.detach'] = bad;
    await failed.mirror.detach('oak');
    expect(failed.drained).toEqual([]);
    const empty = await rig(0);
    await empty.mirror.detach('oak');
    expect(empty.drained).toEqual([{ ferret: 'oak', source: SOURCE }]);
    expect(empty.log.reads).toHaveLength(1);
  });

  for (const answer of [bad, () => okay({ not: 'a page' })])
    test('a failed or malformed final read is never a drained transcript', async () => {
      const { mirror, answers, drained } = await rig();
      answers['tails.read'] = answer;
      await mirror.detach('oak');
      expect(drained).toEqual([]);
    });

  test('a bounded last burst without an empty read is not drained', async () => {
    const { mirror, log, drained } = await rig();
    log.head.oak = 100;
    await mirror.detach('oak');
    expect(log.reads.at(-1)?.after).toBe(LAST_WORDS_PAGES);
    expect(drained).toEqual([]);
  });

  test('no follower and no readable head cannot announce a drain', async () => {
    const { mirror, leave, drained } = await rig();
    leave?.();
    await mirror.detach('oak');
    expect(drained).toEqual([]);
  });

  for (const changed of ['link', 'head', 'revive'] as const)
    test(`an empty read after a changed ${changed} cannot close the old transcript`, async () => {
      const { mirror, answers, drained } = await rig();
      let finish!: (answer: BusResult<unknown>) => void;
      answers['tails.read'] = () =>
        new Promise(resolve => {
          finish = resolve;
        });
      const detaching = mirror.detach('oak');
      await turns();
      let attached: Promise<unknown> | undefined;
      if (changed === 'link') mirror.unlink();
      else if (changed === 'head')
        windowOf(mirror, 'oak')?.push({
          recordId: 'invented-later',
          version: { epoch: 1, seq: 2 },
          kind: 'user',
          text: 'Invented later words.',
        });
      else attached = mirror.attach('oak', 'h', '/invented-revival');
      finish(okay({ records: [], gapBefore: false }));
      answers['tails.read'] = () => okay({ records: [], gapBefore: false });
      await detaching;
      await attached;
      expect(drained).toEqual([]);
    });
});
