import { describe, expect, test } from 'bun:test';
import type { BusPayload, StreamEvent, StreamFrom, StreamVersion } from '../../../contract/bus/index.ts';
import type { Cancel } from '../../../contract/ports/clock.ts';
import type { StreamItem, StreamSource, StreamStart } from '../../../bus/index.ts';
import { makeRig, OWNER, settle, type Rig } from './rig.ts';

/** A log the tests append to: the source is re-readable by version, as the Tail log is. */
class Log implements StreamSource {
  readonly items: StreamItem[] = [];
  readonly wakes = new Set<() => void>();
  resetWith: StreamStart | undefined;
  append(body: BusPayload, epoch = 1): void {
    const seq = this.items.length + 1;
    this.items.push({ version: { epoch, seq }, body });
    for (const wake of [...this.wakes]) wake();
  }
  start(from: StreamFrom): StreamStart {
    if (this.resetWith !== undefined) return this.resetWith;
    return { kind: 'resume', after: from === 'none' ? (this.items.at(-1)?.version ?? null) : from };
  }
  read(after: StreamVersion | null, max: number): readonly StreamItem[] {
    const index = after === null ? 0 : this.items.findIndex(item => item.version.seq > after.seq);
    return index < 0 ? [] : this.items.slice(index, index + max);
  }
  watch(wake: () => void): Cancel {
    this.wakes.add(wake);
    return () => this.wakes.delete(wake);
  }
}

const follow = (
  rig: Rig,
  from: StreamFrom = 'none',
): { events: StreamEvent<BusPayload, BusPayload>[]; stop: Cancel } => {
  const events: StreamEvent<BusPayload, BusPayload>[] = [];
  const stop = rig.ask.open('tail', from, event => events.push(event));
  return { events, stop };
};
const bodies = (events: StreamEvent<BusPayload, BusPayload>[]): BusPayload[] =>
  events.flatMap(event => (event.kind === 'item' ? [event.body] : []));

describe('streams', () => {
  test('items flow in order after open, and a late append wakes the stream', async () => {
    const log = new Log();
    log.append('before');
    const rig = await makeRig({ procSources: { tail: log } });
    const { events } = follow(rig);
    await settle();
    log.append('a');
    log.append('b');
    await settle();
    expect(bodies(events)).toEqual(['a', 'b']);
  });

  test('a resume drops what the follower already holds', async () => {
    const log = new Log();
    for (const body of ['a', 'b', 'c']) log.append(body);
    const rig = await makeRig({ procSources: { tail: log } });
    const { events } = follow(rig, { epoch: 1, seq: 1 });
    await settle();
    expect(bodies(events)).toEqual(['b', 'c']);
    // the same versions sent again (a replay after a reconnect) are dropped, a new epoch's are kept
    const stream = rig.hostT.sent.find(sent => sent.t === 'stream-open');
    const id = stream?.t === 'stream-open' ? stream.stream : '';
    rig.hostT.receive({ t: 'stream-item', stream: id, version: { epoch: 1, seq: 2 }, body: 'dup' });
    rig.hostT.receive({ t: 'stream-item', stream: id, version: { epoch: 2, seq: 1 }, body: 'new-epoch' });
    await settle();
    expect(bodies(events)).toEqual(['b', 'c', 'new-epoch']);
  });

  test('a resume the source cannot honour is ONE reset page, then items continue after it', async () => {
    const log = new Log();
    log.resetWith = { kind: 'reset', version: { epoch: 2, seq: 0 }, page: { state: 1 }, more: true };
    const rig = await makeRig({ procSources: { tail: log } });
    const { events } = follow(rig, { epoch: 1, seq: 9 });
    await settle();
    expect(events).toEqual([{ kind: 'reset', version: { epoch: 2, seq: 0 }, page: { state: 1 }, more: true }]);
    log.append('x', 2);
    await settle();
    expect(bodies(events)).toEqual(['x']);
  });

  test('a reset page over the page limit is cut: the stream ends `too-large`', async () => {
    const log = new Log();
    log.resetWith = { kind: 'reset', version: { epoch: 2, seq: 0 }, page: 'p'.repeat(300 * 1024), more: false };
    const rig = await makeRig({ procSources: { tail: log } });
    const { events } = follow(rig);
    await settle();
    expect(events.length).toBe(1);
    expect(events[0]?.kind === 'end' && events[0].error?.code).toBe('too-large');
    expect(log.wakes.size).toBe(0);
  });

  test('credit is regranted as items are consumed, so a long stream is not stuck at its window', async () => {
    const log = new Log();
    for (let n = 0; n < 40; n += 1) log.append(n);
    const rig = await makeRig({ procSources: { tail: log }, welcome: { maxStreamWindow: 8 } });
    const { events } = follow(rig);
    await settle();
    expect(bodies(events)).toEqual([]);
    const fromStart = follow(rig, { epoch: 1, seq: 0 });
    await settle();
    expect(bodies(fromStart.events).length).toBe(40);
    expect(rig.hostT.sent.some(sent => sent.t === 'stream-credit')).toBe(true);
  });

  test('credit stalls only the follower that stopped granting it', async () => {
    const log = new Log();
    const rig = await makeRig({ procSources: { tail: log } });
    const live = follow(rig);
    // a follower that opens with a window of 2 and never grants more
    rig.procT.receive({ t: 'stream-open', stream: 'slow', caller: OWNER, topic: 'tail', from: 'none', window: 2 });
    await settle();
    for (let n = 0; n < 10; n += 1) log.append(n);
    await settle();
    expect(bodies(live.events)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    const toSlow = rig.procT.sent.filter(sent => sent.t === 'stream-item' && sent.stream === 'slow');
    expect(toSlow.length).toBe(2);
    rig.procT.receive({ t: 'stream-credit', stream: 'slow', n: 3 });
    rig.procT.receive({ t: 'stream-credit', stream: 'unknown', n: 3 });
    await settle();
    expect(rig.procT.sent.filter(sent => sent.t === 'stream-item' && sent.stream === 'slow').length).toBe(5);
  });

  test('items the transport could not take are read again, in order, with none lost or doubled', async () => {
    const log = new Log();
    const rig = await makeRig({ procSources: { tail: log } });
    const { events } = follow(rig);
    await settle();
    rig.procT.setFull(true);
    log.append('a');
    log.append('b');
    await settle();
    expect(bodies(events)).toEqual([]);
    rig.procT.setFull(false);
    log.append('c');
    await settle();
    expect(bodies(events)).toEqual(['a', 'b', 'c']);
  });

  test('closing a stream releases the source and sends `stream-close`; a closed stream gets no more events', async () => {
    const log = new Log();
    const rig = await makeRig({ procSources: { tail: log } });
    const { events, stop } = follow(rig);
    await settle();
    stop();
    stop();
    await settle();
    expect(log.wakes.size).toBe(0);
    log.append('late');
    await settle();
    expect(events).toEqual([]);
    rig.procT.receive({ t: 'stream-close', stream: 'never-opened' });
  });

  test('an unknown topic, a used id and a full cap each end the stream with their own error', async () => {
    const log = new Log();
    const rig = await makeRig({ procSources: { tail: log }, welcome: { maxStreamsPerCaller: 2, maxStreams: 3 } });
    const ends = (): string[] =>
      rig.procT.sent.flatMap(sent => (sent.t === 'stream-end' ? [`${sent.stream}:${sent.error?.code}`] : []));
    const open = (stream: string, topic = 'tail'): void =>
      rig.procT.receive({ t: 'stream-open', stream, caller: OWNER, topic, from: 'none', window: 4 });
    open('a', 'nope');
    open('b');
    open('b');
    open('c');
    open('d');
    await settle();
    expect(ends()).toEqual(['a:unknown-method', 'b:conflict', 'd:busy']);
  });

  test('a follower past its own cap hears `busy` at once and sends nothing', async () => {
    const rig = await makeRig({ procSources: { tail: new Log() }, welcome: { maxStreamsPerCaller: 1 } });
    follow(rig);
    const second = follow(rig);
    expect(second.events.length).toBe(1);
    expect(second.events[0]?.kind === 'end' && second.events[0].error?.code).toBe('busy');
    second.stop();
    expect(rig.hostT.sent.filter(sent => sent.t === 'stream-open').length).toBe(1);
  });

  test('an item over the frame limit ends the stream `too-large` and never crosses', async () => {
    const log = new Log();
    const rig = await makeRig({ procSources: { tail: log }, welcome: { maxFrameBytes: 1_000 } });
    const { events } = follow(rig);
    await settle();
    log.append('x'.repeat(2_000));
    await settle();
    expect(events.map(event => event.kind === 'end' && event.error?.code)).toEqual(['too-large']);
    expect(rig.procT.sent.some(sent => sent.t === 'stream-item')).toBe(false);
  });

  test('the end of a stream, and a bus that closes under followers, are each one `end` event', async () => {
    const log = new Log();
    const rig = await makeRig({ procSources: { tail: log } });
    const { events } = follow(rig);
    await settle();
    rig.hostT.receive({ t: 'stream-end', stream: 's1' });
    rig.hostT.receive({ t: 'stream-item', stream: 'ghost', version: { epoch: 1, seq: 1 }, body: 1 });
    rig.hostT.receive({ t: 'stream-reset', stream: 'ghost', version: { epoch: 1, seq: 1 }, page: 1, more: false });
    rig.hostT.receive({ t: 'stream-end', stream: 'ghost' });
    await settle();
    expect(events).toEqual([{ kind: 'end' }]);
    const second = follow(rig);
    rig.hostT.close();
    expect(second.events.map(event => event.kind === 'end' && event.error?.code)).toEqual(['closed']);
  });

  test('a listener that throws cannot break the stream', async () => {
    const log = new Log();
    const rig = await makeRig({ procSources: { tail: log } });
    const seen: BusPayload[] = [];
    rig.ask.open('tail', 'none', event => {
      if (event.kind === 'item') seen.push(event.body);
      throw new Error('listener bug');
    });
    await settle();
    log.append(1);
    log.append(2);
    await settle();
    expect(seen).toEqual([1, 2]);
  });

  test('a source that wakes at once and a pump called inside a read do not loop', async () => {
    const log = new Log();
    const watch = log.watch.bind(log);
    log.watch = wake => {
      wake();
      return watch(wake);
    };
    const read = log.read.bind(log);
    log.read = (after, max) => {
      for (const wake of [...log.wakes]) wake();
      return read(after, max);
    };
    log.append('a');
    const rig = await makeRig({ procSources: { tail: log } });
    const { events } = follow(rig, { epoch: 1, seq: 0 });
    await settle();
    expect(bodies(events)).toEqual(['a']);
  });

  test('the host answers a stream-open that names another caller than the process owner `not-granted`, and serves none of them', async () => {
    const log = new Log();
    const started: string[] = [];
    const source: StreamSource = {
      start: (from, caller) => {
        started.push(caller);
        return log.start(from);
      },
      read: (after, max) => log.read(after, max),
      watch: wake => log.watch(wake),
    };
    const rig = await makeRig({ hostSources: { tail: source }, welcome: { maxStreamsPerCaller: 1 } });
    for (const caller of ['chat', 'vault', 'gate', 'work']) {
      rig.hostT.receive({ t: 'stream-open', stream: `s-${caller}`, caller, topic: 'tail', from: 'none', window: 4 });
    }
    await settle();
    const ends = rig.hostT.sent.flatMap(sent => (sent.t === 'stream-end' ? [sent] : []));
    expect(ends.map(end => [String(end.stream), end.error?.code])).toEqual([
      ['s-chat', 'not-granted'],
      ['s-vault', 'not-granted'],
      ['s-gate', 'not-granted'],
    ]);
    expect(started).toEqual(['work']);
  });

  test('a process can follow a stream the host serves', async () => {
    const log = new Log();
    const rig = await makeRig({ hostSources: { tail: log } });
    const mine: BusPayload[] = [];
    rig.proc.peer({ caller: OWNER }).open('tail', 'none', event => event.kind === 'item' && mine.push(event.body));
    await settle();
    log.append('hello');
    await settle();
    expect(mine).toEqual(['hello']);
  });
});
