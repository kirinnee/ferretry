import { describe, expect, test } from 'bun:test';
import type {
  BusApi,
  BusFrame,
  BusPayload,
  StreamEvent,
  StreamFrom,
  StreamVersion,
} from '../../../contract/bus/index.ts';
import { BusEngine, type SizedTransport, type StreamSource } from '../../../bus/index.ts';
import { FORWARD_HELD_FRAMES, type ForwardScope, Forwarder } from '../../../host/link/lib/forward.ts';
import { fixedClock } from '../../../testing/clock.ts';
import { HELLO, MemoryTransport, OWNER, PRINCIPAL, settle, welcome } from '../bus/rig.ts';

const SCOPE: ForwardScope = { incarnation: 'i', connection: 1 };

class Source implements StreamSource {
  stopped = 0;
  /** Watchers the source still holds: a stream the engine never settled keeps one. */
  watching = 0;
  start(_from: StreamFrom) {
    return { kind: 'reset' as const, version: { epoch: 1, seq: 0 }, page: 'initial', more: false };
  }
  read(after: StreamVersion | null, max: number) {
    const seq = after?.seq ?? 0;
    return Array.from({ length: Math.max(0, Math.min(max, 20 - seq)) }, (_, i) => ({
      version: { epoch: 1, seq: seq + i + 1 },
      body: seq + i + 1,
    }));
  }
  watch(_wake: () => void) {
    this.watching += 1;
    return () => {
      this.stopped += 1;
      this.watching -= 1;
    };
  }
}

describe('daemon streams through trusted link namespaces', () => {
  test('a malformed peer frame closes only its link before reaching the shared engine', async () => {
    // Arrange
    const clock = fixedClock();
    const hostPort = new MemoryTransport<BusFrame>();
    const outer = new MemoryTransport<unknown>();
    hostPort.peer = outer;
    outer.peer = hostPort as MemoryTransport<unknown>;
    const peers = [new MemoryTransport<unknown>(), new MemoryTransport<unknown>()];
    for (let i = 0; i < peers.length; i += 1) {
      const inner = new MemoryTransport<unknown>();
      inner.peer = peers[i]!;
      peers[i]!.peer = inner;
      new Forwarder(`h${i + 1}`, inner, outer, SCOPE);
    }
    const subject = new BusEngine({
      side: 'host',
      clock,
      transport: hostPort as SizedTransport<never>,
      admit: () => ({ ok: true, welcome: welcome() }),
      methods: { 'state.read': { effect: 'none' } },
      handlers: { 'state.read': async () => ({ ok: true, value: 'pong' }) },
    });
    const heard: unknown[] = [];
    peers[1]!.onFrame(frame => heard.push(frame));
    subject.start();
    hostPort.receive(HELLO);
    await settle();
    try {
      // Act: the id is valid, but the method breaks the real engine parser's contract.
      peers[0]!.send({ t: 'req', id: 'bad', caller: OWNER, method: 42, body: null, deadlineMs: 1000 });
      await settle();
      // Assert
      expect(subject.state).toBe('ready');
      expect(peers[0]!.closedWith).toBeDefined();
      expect(peers[1]!.closedWith).toBeUndefined();
      peers[1]!.send({ t: 'req', id: 'good', caller: OWNER, method: 'state.read', body: null, deadlineMs: 1000 });
      await settle();
      expect(heard).toContainEqual({
        t: 'res',
        id: 'good',
        caller: OWNER,
        result: { ok: true, value: 'pong' },
        replayed: false,
      });
    } finally {
      hostPort.close();
      peers.forEach(peer => {
        peer.close();
      });
      await settle();
    }
  });

  test('real engine ids route opens, reset, items, credit and close to their own links', async () => {
    // Arrange
    const clock = fixedClock();
    const hostPort = new MemoryTransport<BusFrame>();
    const outer = new MemoryTransport<BusFrame>();
    hostPort.peer = outer as MemoryTransport<unknown>;
    outer.peer = hostPort as MemoryTransport<unknown>;
    const subject = new BusEngine({
      side: 'host',
      clock,
      transport: hostPort as SizedTransport<never>,
      admit: () => ({ ok: true, welcome: welcome({ maxStreamWindow: 4 }) }),
      methods: {},
      handlers: {},
    });
    subject.start();
    hostPort.receive(HELLO);
    const sources = [new Source(), new Source()];
    const ports = [new MemoryTransport<BusFrame>(), new MemoryTransport<BusFrame>()];
    for (let i = 0; i < 2; i += 1) {
      const inner = new MemoryTransport<BusFrame>();
      const processPort = ports[i]!;
      inner.peer = processPort as MemoryTransport<unknown>;
      processPort.peer = inner as MemoryTransport<unknown>;
      new Forwarder(`h${i + 1}`, inner, outer, SCOPE);
      const process = new BusEngine({
        side: 'process',
        clock,
        transport: processPort as SizedTransport<never>,
        hello: HELLO,
        methods: {},
        handlers: {},
        sources: { tail: sources[i]! },
      });
      process.start();
      processPort.receive(welcome({ maxStreamWindow: 4 }));
    }
    await settle();
    const heard: StreamEvent<BusPayload, BusPayload>[][] = [[], []];
    // Act: these ids come from the real StreamFollower, not hand-written frames.
    const stops = ['h1.i', 'h2.i'].map((forwardName, i) =>
      subject
        .peer<BusApi>({ caller: OWNER, principal: PRINCIPAL, forwardName })
        .open('tail', { epoch: 1, seq: 0 }, event => heard[i]!.push(event)),
    );
    await settle();
    // Assert
    expect(hostPort.sent.filter(frame => frame.t === 'stream-open').map(frame => String(frame.stream))).toEqual([
      'h1.i/s1',
      'h2.i/s2',
    ]);
    for (const events of heard) {
      expect(events[0]).toEqual({ kind: 'reset', version: { epoch: 1, seq: 0 }, page: 'initial', more: false });
      expect(events.flatMap(event => (event.kind === 'item' ? [event.body] : []))).toEqual(
        Array.from({ length: 20 }, (_, i) => i + 1),
      );
    }
    expect(hostPort.sent.filter(frame => frame.t === 'stream-credit').length).toBeGreaterThan(2);
    stops[0]!();
    await settle();
    expect(sources.map(source => source.stopped)).toEqual([1, 0]);
    stops[1]!();
    await settle();
    expect(sources.map(source => source.stopped)).toEqual([1, 1]);
    expect(hostPort.closedWith).toBeUndefined();
    hostPort.close();
    ports.forEach(port => {
      port.close();
    });
  });

  test('a link that ends settles its streams in the shared engine, so a sibling link still gets caps', async () => {
    // Arrange: one caller may hold two streams on the shared engine, so a leaked pair would starve the sibling.
    const clock = fixedClock();
    const hostPort = new MemoryTransport<BusFrame>();
    const outer = new MemoryTransport<BusFrame>();
    hostPort.peer = outer as MemoryTransport<unknown>;
    outer.peer = hostPort as MemoryTransport<unknown>;
    const limits = { maxStreamWindow: 4, maxStreamsPerCaller: 2 };
    const hostSource = new Source();
    const subject = new BusEngine({
      side: 'host',
      clock,
      transport: hostPort as SizedTransport<never>,
      admit: () => ({ ok: true, welcome: welcome(limits) }),
      methods: {},
      handlers: {},
      sources: { tail: hostSource },
    });
    subject.start();
    hostPort.receive(HELLO);
    const processSources = [new Source(), new Source()];
    const ports = [new MemoryTransport<BusFrame>(), new MemoryTransport<BusFrame>()];
    const processes = ports.map((processPort, i) => {
      const inner = new MemoryTransport<BusFrame>();
      inner.peer = processPort as MemoryTransport<unknown>;
      processPort.peer = inner as MemoryTransport<unknown>;
      new Forwarder(`h${i + 1}`, inner, outer, SCOPE);
      const process = new BusEngine({
        side: 'process',
        clock,
        transport: processPort as SizedTransport<never>,
        hello: HELLO,
        methods: {},
        handlers: {},
        sources: { tail: processSources[i]! },
      });
      process.start();
      processPort.receive(welcome(limits));
      return process;
    });
    await settle();
    const heard = (): StreamEvent<BusPayload, BusPayload>[] => [];
    const servedByEngine = heard();
    const followedByEngine = heard();
    const siblingServed = heard();
    // Act: h1 follows the engine's stream and the engine follows h1's; then h1's link ends.
    processes[0]!.peer<BusApi>({ caller: OWNER }).open('tail', 'none', event => servedByEngine.push(event));
    subject
      .peer<BusApi>({ caller: OWNER, principal: PRINCIPAL, forwardName: 'h1.i' })
      .open('tail', 'none', event => followedByEngine.push(event));
    await settle();
    const before = { watching: hostSource.stopped, served: servedByEngine.length, followed: followedByEngine.length };
    ports[0]!.close();
    await settle();
    processes[1]!.peer<BusApi>({ caller: OWNER }).open('tail', 'none', event => siblingServed.push(event));
    await settle();
    // Assert
    expect(before.watching).toBe(0);
    expect(before.served).toBeGreaterThan(0);
    expect(before.followed).toBeGreaterThan(0);
    expect(hostSource.stopped).toBe(1);
    expect(followedByEngine.at(-1)).toMatchObject({ kind: 'end', error: { code: 'closed' } });
    expect(siblingServed[0]).toMatchObject({ kind: 'reset' });
    expect(siblingServed.some(event => event.kind === 'end')).toBe(false);
    expect(hostPort.closedWith).toBeUndefined();
    hostPort.close();
    ports.forEach(port => {
      port.close();
    });
    await settle();
  });

  /** A real host engine behind one forwarded link whose far end is a hand-driven peer, over the async memory transport. */
  async function oneLink(): Promise<{
    hostPort: MemoryTransport<BusFrame>;
    outer: MemoryTransport<BusFrame>;
    peer: MemoryTransport<unknown>;
    source: Source;
    finish: () => Promise<void>;
  }> {
    const hostPort = new MemoryTransport<BusFrame>();
    const outer = new MemoryTransport<BusFrame>();
    hostPort.peer = outer as MemoryTransport<unknown>;
    outer.peer = hostPort as MemoryTransport<unknown>;
    const source = new Source();
    const subject = new BusEngine({
      side: 'host',
      clock: fixedClock(),
      transport: hostPort as SizedTransport<never>,
      admit: () => ({ ok: true, welcome: welcome({ maxStreamWindow: 4 }) }),
      methods: {},
      handlers: {},
      sources: { tail: source },
    });
    subject.start();
    hostPort.receive(HELLO);
    const inner = new MemoryTransport<unknown>();
    const peer = new MemoryTransport<unknown>();
    inner.peer = peer;
    peer.peer = inner;
    new Forwarder('h1', inner, outer, SCOPE);
    await settle();
    return {
      hostPort,
      outer,
      peer,
      source,
      finish: async () => {
        hostPort.close();
        peer.close();
        await settle();
      },
    };
  }
  const openFrame = (stream: string, topic: string): unknown => ({
    t: 'stream-open',
    stream,
    caller: OWNER,
    topic,
    from: 'none',
    window: 4,
  });

  test('a peer that opens, closes and reopens one id cannot leave the second use behind in the shared engine', async () => {
    // Arrange
    const link = await oneLink();
    try {
      // Act: one batch. The engine answers the unknown topic with a stream-end that arrives after the reopen.
      link.peer.send(openFrame('x', 'nothing'));
      link.peer.send({ t: 'stream-close', stream: 'x' });
      link.peer.send(openFrame('x', 'tail'));
      await settle();
      const live = link.source.watching;
      link.peer.close();
      await settle();
      // Assert
      expect(live).toBe(1);
      expect(link.source.watching).toBe(0);
      expect(link.hostPort.closedWith).toBeUndefined();
    } finally {
      await link.finish();
    }
  });

  test('a link that ends while the shared transport is full still stops its streams once it drains', async () => {
    // Arrange
    const link = await oneLink();
    try {
      link.peer.send(openFrame('x', 'tail'));
      await settle();
      const live = link.source.watching;
      link.outer.setFull(true);
      // Act: the close is held, then the held frames overflow and end the link while the transport is still full.
      link.peer.send({ t: 'stream-close', stream: 'x' });
      for (let i = 0; i <= FORWARD_HELD_FRAMES; i += 1) {
        link.peer.send({ t: 'req', id: `r${i}`, caller: OWNER, method: 'state.read', body: null, deadlineMs: 1000 });
      }
      await settle();
      const whileFull = link.source.watching;
      link.outer.setFull(false);
      await settle();
      // Assert
      expect(live).toBe(1);
      expect(whileFull).toBe(1);
      expect(link.source.watching).toBe(0);
      expect(link.hostPort.closedWith).toBeUndefined();
    } finally {
      await link.finish();
    }
  });

  test('settlement overflow on a never-draining transport stops every engine source watcher', async () => {
    const hostPort = new MemoryTransport<BusFrame>();
    const outer = new MemoryTransport<BusFrame>();
    hostPort.peer = outer as MemoryTransport<unknown>;
    outer.peer = hostPort as MemoryTransport<unknown>;
    const source = new Source();
    const count = FORWARD_HELD_FRAMES + 1;
    const subject = new BusEngine({
      side: 'host',
      clock: fixedClock(),
      transport: hostPort as SizedTransport<never>,
      admit: () => ({ ok: true, welcome: welcome({ maxStreamsPerCaller: count, maxStreams: count }) }),
      methods: {},
      handlers: {},
      sources: { tail: source },
    });
    subject.start();
    hostPort.receive(HELLO);
    const inners = Array.from({ length: count }, (_, connection) => {
      const inner = new MemoryTransport<unknown>();
      new Forwarder('h1', inner, outer, { incarnation: 'i', connection });
      inner.receive(openFrame('x', 'tail'));
      return inner;
    });
    try {
      await settle();
      expect(source.watching).toBe(count);
      outer.setFull(true);
      for (const inner of inners.slice(0, FORWARD_HELD_FRAMES)) inner.close();
      await settle();
      expect(source.watching).toBe(count);
      expect(outer.closedWith).toBeUndefined();
      inners.at(-1)!.close();
      await settle();
      expect(outer.closedWith?.code).toBe('overflow');
      expect(subject.state).toBe('closed');
      expect(source.watching).toBe(0);
      expect(source.stopped).toBe(count);
    } finally {
      hostPort.close();
      for (const inner of inners) inner.close();
      await settle();
    }
  });

  test.each(['bad/name', '', 'bad name', 'n'.repeat(65)])(
    'refuses an invalid trusted namespace %j',
    async forwardName => {
      // Arrange
      const { makeRig } = await import('../bus/rig.ts');
      const rig = await makeRig();
      // Act + Assert
      expect(() => rig.host.peer({ caller: OWNER, principal: PRINCIPAL, forwardName })).toThrow(RangeError);
      rig.hostT.close();
    },
  );
});
