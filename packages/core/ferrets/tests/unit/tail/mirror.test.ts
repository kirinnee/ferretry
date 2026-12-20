import { describe, expect, test } from 'bun:test';
import type { BusPeer, BusResult, StreamEvent, StreamFrom } from '@ferretry/kernel/contract/bus';
import { fixedClock } from '@ferretry/kernel/testing';
import type { FerretId } from '../../../contract/index.ts';
import type { ResumeWire, TailsApi, WireRecord } from '../../../tail/lib/api.ts';
import {
  CATCH_UP_RETRY_MS,
  REFOLLOW_MS,
  RPC_PARALLEL,
  RPC_PAUSE_MS,
  RPC_TRIES,
  createTailMirror,
} from '../../../tail/lib/mirror.ts';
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
        return await (answers[method] ?? (() => okay(null)))(body, options);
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
const turns = async (n = 8): Promise<void> => {
  for (let i = 0; i < n; i += 1) await settle();
};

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

describe('the tail mirror: a host that cannot mask yet', () => {
  const heldBack: Answer = () =>
    ({ ok: false, error: { code: 'refused', reason: 'masks-unavailable', sentence: 'no masks' } }) as never;
  /** Lets every pause (a request's, then the re-attach's) run out, as many times as `rounds`. */
  const waitOut = async (time: ReturnType<typeof make>['time'], rounds = 12): Promise<void> => {
    for (let i = 0; i < rounds; i += 1) {
      await turns();
      await time.advance(4_000);
    }
    await turns();
  };

  test('an attach it holds back is asked again until it can, then the ferret is caught up from the log', async () => {
    const { mirror, time } = make();
    let masks = false;
    const log = logs({ oak: 2 });
    const host = fakePeer({
      'tails.resume': resumed([]),
      'tails.attach': () => (masks ? okay({ epoch: 1, seq: 2 }) : heldBack({})),
      'tails.read': log.read,
    });
    await mirror.link(host.peer);
    const attaching = mirror.attach('oak', 'h', '/f');
    await waitOut(time);
    expect(await attaching).toBeUndefined();
    const asked = host.calls.filter(call => call.method === 'tails.attach').length;
    expect(asked).toBeGreaterThan(RPC_TRIES); // the held-back attach is asked again, not given up
    expect(log.reads).toEqual([]);
    masks = true;
    await waitOut(time);
    expect(log.reads.length).toBeGreaterThan(0);
    const heard = records(mirror);
    await turns();
    expect(heard).toEqual(['r1', 'r2']);
  });

  test('a ferret held back on a return makes the link not whole and is asked again; it stops when the link goes or the ferret does', async () => {
    const { mirror, time } = make();
    await mirror.attach('oak', 'h', '/f');
    await mirror.attach('elm', 'h', '/g');
    const first = fakePeer({ 'tails.resume': resumed([]), 'tails.attach': heldBack });
    const linking = mirror.link(first.peer);
    await waitOut(time, 4);
    expect(await linking).toBe(false);
    await mirror.detach('elm');
    const before = first.calls.filter(call => call.method === 'tails.attach').length;
    mirror.unlink();
    await waitOut(time, 6);
    expect(first.calls.filter(call => call.method === 'tails.attach').length).toBe(before);
    const second = fakePeer({ 'tails.resume': resumed([]), 'tails.attach': () => okay(null) });
    expect(await mirror.link(second.peer)).toBe(true);
  });

  test('a ferret detached while its attach is held back is not asked for again', async () => {
    const { mirror, time } = make();
    const host = fakePeer({ 'tails.resume': resumed([]), 'tails.attach': heldBack });
    await mirror.link(host.peer);
    const attaching = mirror.attach('oak', 'h', '/f');
    await waitOut(time, 6);
    await attaching;
    await mirror.detach('oak');
    await waitOut(time, 3); // a request already out finishes its own tries
    const before = host.calls.filter(call => call.method === 'tails.attach').length;
    await waitOut(time, 6);
    expect(host.calls.filter(call => call.method === 'tails.attach').length).toBe(before);
  });
});

describe('the tail mirror: the view', () => {
  test('a ferret the mirror holds has a view of its window that answers at once; one it does not hold has none', async () => {
    const { mirror } = make();
    expect(mirror.view('oak')).toBeUndefined();
    const log = logs({ oak: 2 });
    const host = fakePeer({
      'tails.resume': resumed([]),
      'tails.attach': () => okay({ epoch: 1, seq: 2 }),
      'tails.read': log.read,
    });
    await mirror.link(host.peer);
    await mirror.attach('oak', 'h', '/f');
    const view = mirror.view('oak');
    expect(view?.all().map(record => record.recordId)).toEqual(['r1', 'r2']);
    const heard: string[] = [];
    const stop = view?.subscribe(event => heard.push(event.type === 'reset' ? 'reset' : event.record.recordId));
    host.opened[0]?.listener(live('oak', 3));
    await turns();
    expect(heard).toEqual(['r3']);
    stop?.();
  });
});
