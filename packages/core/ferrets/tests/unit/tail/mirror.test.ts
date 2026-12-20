import { describe, expect, test } from 'bun:test';
import type { BusPeer, BusResult, StreamEvent, StreamFrom } from '@ferretry/kernel/contract/bus';
import { fixedClock } from '@ferretry/kernel/testing';
import type { FerretId } from '../../../contract/index.ts';
import type { ResumeWire, TailsApi, WireRecord } from '../../../tail/lib/api.ts';
import { REFOLLOW_MS, createTailMirror } from '../../../tail/lib/mirror.ts';
import { nextId, settle } from './support.ts';

type Answer = (body: unknown) => BusResult<unknown> | Promise<BusResult<unknown>>;
const okay = (value: unknown): BusResult<unknown> => ({ ok: true, value }) as never;
const bad = (): BusResult<unknown> =>
  ({
    ok: false,
    error: { code: 'closed', sentence: 'The process ended before it answered; send the same request again.' },
  }) as never;

/** A peer that records what it is asked and lets a test drive what its streams and events say. */
function fakePeer(answers: Record<string, Answer> = {}) {
  const calls: { method: string; body: unknown }[] = [];
  const opened: { topic: string; from: StreamFrom; listener: (event: StreamEvent<never, never>) => void }[] = [];
  const cancelled: string[] = [];
  const events = new Map<string, (body: unknown) => void>();
  const peer = {
    call: async (_id: unknown, method: string, body: unknown) => {
      calls.push({ method, body });
      return (answers[method] ?? (() => okay(null)))(body);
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
  return { peer, calls, opened, cancelled, events };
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
const item = (body: unknown) => ({ kind: 'item', version: { epoch: 1, seq: 1 }, body }) as never;

const bump = (counter: { n: number }): number => {
  counter.n += 1;
  return counter.n;
};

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
const records = (mirror: ReturnType<typeof make>['mirror']): string[] => {
  const heard: string[] = [];
  void (async () => {
    for await (const event of mirror.feed.subscribe('oak' as FerretId, { epoch: 1, seq: 0 }))
      heard.push(event.type === 'reset' ? 'reset' : event.record.recordId);
  })();
  return heard;
};

describe('the tail mirror', () => {
  test('it follows each ferret the host holds, from nothing the first time and from its own version after', async () => {
    const { mirror } = make();
    const first = fakePeer({ 'tails.resume': resumed([{ ferretId: 'oak', epoch: 1, seq: 4, registers: '{}' }]) });
    expect(await mirror.link(first.peer)).toBe(true);
    expect(first.calls.map(call => call.method)).toEqual(['tails.resume', 'tails.warm']);
    expect(first.opened.map(open => [open.topic, open.from])).toEqual([['tail.oak', 'none']]);
    first.opened[0]?.listener({
      kind: 'reset',
      version: { epoch: 1, seq: 4 },
      page: { records: [wire(3), wire(4)] },
      more: false,
    } as never);
    mirror.unlink();
    expect(first.cancelled).toEqual(['tail.oak']);

    const second = fakePeer({ 'tails.resume': resumed([{ ferretId: 'oak', epoch: 1, seq: 6, registers: '{}' }]) });
    await mirror.link(second.peer);
    expect(second.opened[0]?.from).toEqual({ epoch: 1, seq: 4 });
  });

  test('items, a reset page, and what they carry reach the feed; bad bodies are ignored', async () => {
    const { mirror } = make();
    const host = fakePeer({ 'tails.resume': resumed([{ ferretId: 'oak', epoch: 1, seq: 1, registers: '{}' }]) });
    await mirror.link(host.peer);
    const heard = records(mirror);
    const listener = host.opened[0]?.listener;
    listener?.(item({ nonsense: true }));
    listener?.({ kind: 'reset', version: { epoch: 1, seq: 1 }, page: { records: 'no' }, more: false } as never);
    listener?.(item(wire(1)));
    listener?.(item(wire(2)));
    await settle();
    listener?.({ kind: 'reset', version: { epoch: 2, seq: 1 }, page: { records: [wire(1, 2)] }, more: false } as never);
    await settle();
    expect(heard).toEqual(['r1', 'r2', 'reset', 'r1']);
  });

  test('a stream the host ended on a live link is followed again later; one it does not serve is not', async () => {
    const { mirror, time } = make();
    const host = fakePeer({ 'tails.resume': resumed([{ ferretId: 'oak', epoch: 1, seq: 1, registers: '{}' }]) });
    await mirror.link(host.peer);
    host.opened[0]?.listener({ kind: 'end', error: { code: 'busy', sentence: 's' } } as never);
    await time.advance(REFOLLOW_MS);
    await Promise.resolve();
    await Promise.resolve();
    expect(host.opened).toHaveLength(2);
    host.opened[1]?.listener({ kind: 'end', error: { code: 'unknown-method', sentence: 's' } } as never);
    await time.advance(REFOLLOW_MS * 3);
    expect(host.opened).toHaveLength(2);
    host.opened[1]?.listener({ kind: 'end' } as never);
    mirror.unlink();
    await time.advance(REFOLLOW_MS * 3);
    expect(host.opened).toHaveLength(2);
  });

  test('a stream that ends after the link went does not follow again', async () => {
    const { mirror, time } = make();
    const host = fakePeer({ 'tails.resume': resumed([{ ferretId: 'oak', epoch: 1, seq: 1, registers: '{}' }]) });
    await mirror.link(host.peer);
    const listener = host.opened[0]?.listener;
    mirror.unlink();
    listener?.({ kind: 'end', error: { code: 'closed', sentence: 's' } } as never);
    await time.advance(REFOLLOW_MS * 2);
    expect(host.opened).toHaveLength(1);
  });

  test('registers: a good event is learned and told; a malformed one or one for another ferret is ignored', async () => {
    const { mirror, registers } = make();
    const host = fakePeer({ 'tails.resume': resumed([{ ferretId: 'oak', epoch: 1, seq: 1, registers: '{}' }]) });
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

  test('a host that does not answer the resume leaves the link unlinked-in-effect: false', async () => {
    const { mirror } = make();
    const host = fakePeer({ 'tails.resume': bad });
    expect(await mirror.link(host.peer)).toBe(false);
    expect(host.opened).toEqual([]);
  });

  test('a link that is replaced while it waits for the host stops there', async () => {
    const { mirror } = make();
    let release!: (value: BusResult<unknown>) => void;
    const slow = fakePeer({ 'tails.resume': () => new Promise(resolve => (release = resolve)) });
    const waiting = mirror.link(slow.peer);
    const fast = fakePeer({ 'tails.resume': resumed([{ ferretId: 'oak', epoch: 1, seq: 1, registers: '{}' }]) });
    await mirror.link(fast.peer);
    release(okay({ boot: 'b', ferrets: [{ ferretId: 'elm', epoch: 1, seq: 1, registers: '{}' }] }));
    expect(await waiting).toBe(false);
    expect(slow.opened).toEqual([]);
    expect(mirror.registers('elm')).toBeUndefined();
  });

  test('attach before a link is remembered and sent when the link comes; a ferret the host lost is attached again', async () => {
    const { mirror } = make();
    expect(await mirror.attach('oak', 'claude-code', '/p/oak.jsonl')).toBeUndefined();
    const host = fakePeer({
      'tails.resume': resumed([]),
      'tails.attach': () => okay({ epoch: 1, seq: 3 }),
    });
    await mirror.link(host.peer);
    expect(host.calls.filter(call => call.method === 'tails.attach')).toEqual([
      { method: 'tails.attach', body: { ferretId: 'oak', harness: 'claude-code', file: '/p/oak.jsonl' } },
    ]);
    expect(host.opened.map(open => open.topic)).toEqual(['tail.oak']);
  });

  test('attach on a live link follows once; a repeat does not open a second stream', async () => {
    const { mirror } = make();
    const host = fakePeer({ 'tails.resume': resumed([]), 'tails.attach': () => okay(null) });
    await mirror.link(host.peer);
    expect(await mirror.attach('oak', 'h', '/f')).toBeNull();
    await mirror.attach('oak', 'h', '/f');
    expect(host.opened).toHaveLength(1);
  });

  test('an attach the host refuses is not followed', async () => {
    const { mirror } = make();
    const host = fakePeer({ 'tails.resume': resumed([]), 'tails.attach': bad });
    await mirror.link(host.peer);
    expect(await mirror.attach('oak', 'h', '/f')).toBeUndefined();
    expect(host.opened).toEqual([]);
  });

  test('an attach whose link went meanwhile is not followed on the old peer', async () => {
    const { mirror } = make();
    let release!: (value: BusResult<unknown>) => void;
    const host = fakePeer({
      'tails.resume': resumed([]),
      'tails.attach': () => new Promise(resolve => (release = resolve)),
    });
    await mirror.link(host.peer);
    const attaching = mirror.attach('oak', 'h', '/f');
    mirror.unlink();
    release(okay(null));
    await attaching;
    expect(host.opened).toEqual([]);
  });

  test('a warm that fails or arrives after the link went opens nothing', async () => {
    const { mirror } = make();
    const failing = fakePeer({
      'tails.resume': resumed([{ ferretId: 'oak', epoch: 1, seq: 1, registers: '{}' }]),
      'tails.warm': bad,
    });
    await mirror.link(failing.peer);
    expect(failing.opened).toEqual([]);

    let release!: (value: BusResult<unknown>) => void;
    const late = fakePeer({
      'tails.resume': resumed([{ ferretId: 'oak', epoch: 1, seq: 1, registers: '{}' }]),
      'tails.warm': () => new Promise(resolve => (release = resolve)),
    });
    const linking = mirror.link(late.peer);
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    mirror.unlink();
    release(okay(null));
    await linking;
    expect(late.opened).toEqual([]);
  });

  test('a host that cannot mask yet is asked again: an attach, a warm, and a ferret it lost across a return', async () => {
    const held = (): BusResult<unknown> =>
      ({
        ok: false,
        error: { code: 'refused', reason: 'masks-unavailable', sentence: 'The Tail host refused this request.' },
      }) as never;
    // attach refused 'masks-unavailable' → asked again every REFOLLOW_MS until it answers, then followed
    const { mirror, time } = make();
    const attaching = { n: 0 };
    const host = fakePeer({
      'tails.resume': resumed([]),
      'tails.attach': () => (bump(attaching) < 3 ? held() : okay({ epoch: 1, seq: 1 })),
    });
    await mirror.link(host.peer);
    expect(await mirror.attach('oak', 'h', '/f')).toBeUndefined();
    await time.advance(REFOLLOW_MS);
    await settle();
    expect(host.opened).toEqual([]);
    await time.advance(REFOLLOW_MS);
    await settle();
    expect(attaching.n).toBe(3);
    expect(host.opened).toHaveLength(1);

    // a warm that fails on a live link is asked again; one that comes after the link went is not
    const warming = make();
    const warms = { n: 0 };
    const warmHost = fakePeer({
      'tails.resume': resumed([{ ferretId: 'oak', epoch: 1, seq: 1, registers: '{}' }]),
      'tails.warm': () => (bump(warms) < 2 ? held() : okay({ epoch: 1, seq: 1 })),
    });
    await warming.mirror.link(warmHost.peer);
    expect(warmHost.opened).toEqual([]);
    await warming.time.advance(REFOLLOW_MS);
    await settle();
    expect(warmHost.opened).toHaveLength(1);

    // a ferret the host lost is attached again on a return, and asked again while the host holds back
    const returning = make();
    await returning.mirror.attach('elm', 'h', '/f');
    const lost = { n: 0 };
    const lostHost = fakePeer({
      'tails.resume': resumed([]),
      'tails.attach': () => (bump(lost) < 2 ? held() : okay({ epoch: 1, seq: 1 })),
    });
    await returning.mirror.link(lostHost.peer);
    await returning.time.advance(REFOLLOW_MS);
    await settle();
    expect(lost.n).toBe(2);
    expect(lostHost.opened).toHaveLength(1);
  });

  test('a refusal for any other reason stands, and a retry that waits is cancelled by the link going', async () => {
    const { mirror, time } = make();
    const host = fakePeer({ 'tails.resume': resumed([]), 'tails.attach': bad });
    await mirror.link(host.peer);
    await mirror.attach('oak', 'h', '/f');
    await time.advance(REFOLLOW_MS * 3);
    expect(host.calls.filter(call => call.method === 'tails.attach')).toHaveLength(1);

    const held = (): BusResult<unknown> =>
      ({ ok: false, error: { code: 'refused', reason: 'masks-unavailable', sentence: 's' } }) as never;
    const waiting = make();
    const asked = { n: 0 };
    const slow = fakePeer({
      'tails.resume': resumed([]),
      'tails.attach': () => {
        bump(asked);
        return held();
      },
    });
    await waiting.mirror.link(slow.peer);
    await waiting.mirror.attach('oak', 'h', '/f');
    waiting.mirror.unlink();
    await waiting.time.advance(REFOLLOW_MS * 3);
    expect(asked.n).toBe(1);
    // a retry that fires after the ferret was detached or the link replaced asks nothing
    const replaced = make();
    const first = fakePeer({ 'tails.resume': resumed([]), 'tails.attach': held });
    await replaced.mirror.link(first.peer);
    await replaced.mirror.attach('oak', 'h', '/f');
    await replaced.mirror.detach('oak');
    await replaced.time.advance(REFOLLOW_MS * 3);
    expect(first.calls.filter(call => call.method === 'tails.attach')).toHaveLength(1);
  });

  test('detach tells a live host, forgets the ferret, and is quiet for one never attached or while unlinked', async () => {
    const { mirror } = make();
    await mirror.detach('ghost');
    const host = fakePeer({ 'tails.resume': resumed([{ ferretId: 'oak', epoch: 1, seq: 1, registers: '{}' }]) });
    await mirror.link(host.peer);
    await mirror.detach('oak');
    expect(host.calls.at(-1)).toEqual({ method: 'tails.detach', body: { ferretId: 'oak' } });
    expect(host.cancelled).toEqual(['tail.oak']);
    await mirror.attach('elm', 'h', '/f');
    mirror.unlink();
    const before = host.calls.length;
    await mirror.detach('elm');
    expect(host.calls.length).toBe(before);
    expect(mirror.linked()).toBe(false);
  });
});
