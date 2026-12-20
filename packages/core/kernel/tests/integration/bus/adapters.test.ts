import { describe, expect, test } from 'bun:test';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import type { BusRequestId } from '../../../contract/bus/index.ts';
import { fixedClock } from '../../../testing/clock.ts';
import { HELLO, OWNER, PRINCIPAL, rid, welcome } from '../../unit/bus/rig.ts';
import {
  BusEngine,
  FramedTransport,
  messagePortLink,
  socketLink,
  stdioLink,
  type ByteLink,
  type SizedTransport,
  type SocketLike,
} from '../../../bus/index.ts';

/** Waits for `done()` to be true, up to a bounded number of event-loop turns; names what never came. */
async function until(what: string, done: () => boolean): Promise<void> {
  for (let turn = 0; turn < 2_000 && !done(); turn += 1) await new Promise(resolve => setImmediate(resolve));
  if (!done()) throw new Error(`never happened: ${what}`);
}

const MAX = 1024 * 1024;

/** A writable that answers `accept` to every write, as a pipe above its high-water mark answers `false`. */
class FakeOutput extends EventEmitter {
  accept = false;
  writes = 0;
  write(_chunk: Uint8Array): boolean {
    this.writes += 1;
    return this.accept;
  }
  end(): void {
    this.emit('close');
  }
}

/** Two framed transports over two links: what A sends B hears. */
function framedPair(
  a: ByteLink,
  b: ByteLink,
): { a: FramedTransport<unknown>; b: FramedTransport<unknown>; heard: unknown[] } {
  const left = new FramedTransport<unknown>(a, MAX);
  const right = new FramedTransport<unknown>(b, MAX);
  const heard: unknown[] = [];
  right.onFrame(frame => heard.push(frame));
  return { a: left, b: right, heard };
}

describe('a message port', () => {
  test('frames cross a real MessageChannel, bytes included, and a message that is not ours is ignored', async () => {
    const channel = new MessageChannel();
    const { a, heard } = framedPair(messagePortLink(channel.port1), messagePortLink(channel.port2));
    channel.port1.postMessage('not bus bytes');
    expect(a.send({ n: 1, raw: new Uint8Array([9, 8]) })).toBe('sent');
    await until('the frame', () => heard.length === 1);
    expect(heard).toEqual([{ n: 1, raw: new Uint8Array([9, 8]) }]);
    a.close();
    channel.port2.close();
  });
});

describe('stdio pipes', () => {
  for (const side of ['input', 'output'] as const) {
    test(`an ${side} error closes the link once, with errors still handled after teardown`, () => {
      // Arrange: the observers let the broken implementation fail an assertion instead of crashing the test runner.
      const input = new EventEmitter();
      const output = new FakeOutput();
      input.on('error', () => undefined);
      output.on('error', () => undefined);
      const subject = stdioLink(input as never, output);
      let closed = 0;
      const stop = subject.onClose(() => {
        closed += 1;
        subject.close();
      });

      // Act
      (side === 'input' ? input : output).emit('error', new Error('broken pipe'));
      stop();
      input.emit('error', new Error('late read failure'));
      output.emit('error', new Error('late flush failure'));
      input.emit('end');
      input.emit('close');
      output.emit('close');

      // Assert
      expect(closed).toBe(1);
      expect(subject.write(new Uint8Array(1))).toBe(0);
      expect(input.listenerCount('error')).toBeGreaterThan(1);
      expect(output.listenerCount('error')).toBeGreaterThan(1);
    });
  }

  test('a synchronous write or end failure is a single close, never an escaping exception', () => {
    // Arrange
    const output = new FakeOutput();
    output.write = () => {
      throw new Error('EPIPE');
    };
    output.end = () => {
      throw new Error('flush failed');
    };
    const subject = stdioLink(new EventEmitter() as never, output);
    let closed = 0;
    subject.onClose(() => (closed += 1));

    // Act / Assert
    expect(subject.write(new Uint8Array(1))).toBe(0);
    expect(() => subject.close()).not.toThrow();
    expect(closed).toBe(1);
  });

  test('a close before the transport subscribes is delivered after construction, and can be cancelled', async () => {
    // Arrange
    const input = new EventEmitter();
    input.on('error', () => undefined);
    const subject = stdioLink(input as never, new FakeOutput());
    input.emit('error', new Error('early failure'));
    let cancelled = 0;
    const stop = subject.onClose(() => (cancelled += 1));
    stop();
    const transport = new FramedTransport(subject, MAX);
    const closed: string[] = [];
    transport.onClosed(why => closed.push(why.code));

    // Act
    await until('the early close delivered to the transport', () => closed.length === 1);

    // Assert
    expect(closed).toEqual(['ended']);
    expect(cancelled).toBe(0);
  });

  test('frames cross a pair of real streams in both directions, and ending the input closes the bus', async () => {
    const aToB = new PassThrough();
    const bToA = new PassThrough();
    const left = stdioLink(bToA, aToB);
    const right = stdioLink(aToB, bToA);
    const { a, b, heard } = framedPair(left, right);
    const back: unknown[] = [];
    a.onFrame(frame => back.push(frame));
    const closed: string[] = [];
    b.onClosed(c => closed.push(c.code));
    a.send({ ping: 1 });
    b.send({ pong: 2 });
    await until('both frames', () => heard.length === 1 && back.length === 1);
    expect(heard).toEqual([{ ping: 1 }]);
    expect(back).toEqual([{ pong: 2 }]);
    aToB.end();
    await until('the close', () => closed.length === 1);
    expect(closed).toEqual(['ended']);
  });

  test('a writable that says "wait" is not written to again until it drains', () => {
    const output = new FakeOutput();
    const link = stdioLink(new EventEmitter() as never, output as never);
    expect(link.write(new Uint8Array(5))).toBe(5);
    expect(link.write(new Uint8Array(5))).toBe(0);
    expect(output.writes).toBe(1);
    let writable = 0;
    link.onWritable(() => (writable += 1));
    output.emit('drain');
    expect(writable).toBe(1);
    output.accept = true;
    expect(link.write(new Uint8Array(5))).toBe(5);
    link.close();
  });
});

describe('a socket', () => {
  test('frames cross a real unix socket, and a header that claims too much closes the server side `too-large`', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fy-bus-'));
    const path = join(dir, 'bus.sock');
    const serverHeard: unknown[] = [];
    const serverClosed: string[] = [];
    const links = new Map<unknown, ReturnType<typeof socketLink>>();
    const listener = Bun.listen({
      unix: path,
      socket: {
        open(socket) {
          const link = socketLink(socket);
          links.set(socket, link);
          const transport = new FramedTransport<unknown>(link, MAX);
          transport.onFrame(frame => {
            serverHeard.push(frame);
            transport.send({ echo: frame });
          });
          transport.onClosed(c => serverClosed.push(c.code));
        },
        data: (socket, chunk) => links.get(socket)?.feed.data(new Uint8Array(chunk)),
        drain: socket => links.get(socket)?.feed.drain(),
        close: socket => links.get(socket)?.feed.close(),
      },
    });
    const clientLinks: ReturnType<typeof socketLink>[] = [];
    const clientHeard: unknown[] = [];
    const connect = async (): Promise<{ transport: FramedTransport<unknown>; raw: SocketLike }> => {
      const socket = await Bun.connect({
        unix: path,
        socket: {
          data: (_s, chunk) => clientLinks[0]?.feed.data(new Uint8Array(chunk)),
          drain: () => clientLinks[0]?.feed.drain(),
          close: () => clientLinks[0]?.feed.close(),
        },
      });
      const link = socketLink(socket);
      clientLinks[0] = link;
      const transport = new FramedTransport<unknown>(link, MAX);
      transport.onFrame(frame => clientHeard.push(frame));
      return { transport, raw: socket };
    };
    try {
      const good = await connect();
      good.transport.send({ n: 1 });
      await until('the echo', () => clientHeard.length === 1);
      expect(clientHeard).toEqual([{ echo: { n: 1 } }]);
      good.transport.close();
      await until('the first server side closing', () => serverClosed.length === 1);
      const bad = await connect();
      const header = new Uint8Array(4);
      new DataView(header.buffer).setUint32(0, MAX + 1);
      bad.raw.write(header);
      await until('the too-large close', () => serverClosed.includes('too-large'));
      expect(serverHeard).toEqual([{ n: 1 }]);
    } finally {
      listener.stop(true);
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a short write leaves the rest for `drain`, and a socket that is closed takes nothing', () => {
    let room = 3;
    const raw: SocketLike & { ended: number } = {
      ended: 0,
      write: bytes => (room < 0 ? -1 : Math.min(room, bytes.length)),
      end() {
        this.ended += 1;
      },
    };
    const link = socketLink(raw);
    expect(link.write(new Uint8Array(10))).toBe(3);
    room = -1;
    expect(link.write(new Uint8Array(10))).toBe(0);
    const heard: string[] = [];
    const stopData = link.onData(chunk => heard.push(`data${chunk.length}`));
    link.onWritable(() => heard.push('drain'));
    link.onClose(() => heard.push('close'));
    link.feed.data(new Uint8Array(2));
    link.feed.drain();
    link.feed.close();
    stopData();
    link.feed.data(new Uint8Array(2));
    expect(heard).toEqual(['data2', 'drain', 'close']);
    link.close();
    expect(raw.ended).toBe(1);
  });
});

describe('the engine over a real transport', () => {
  test('a host and a process shake hands and answer a request over a MessageChannel, and an oversize reply closes nothing', async () => {
    const channel = new MessageChannel();
    const clock = fixedClock();
    const hostSide = new FramedTransport<never>(messagePortLink(channel.port1), MAX);
    const processSide = new FramedTransport<never>(messagePortLink(channel.port2), MAX);
    const host = new BusEngine({
      side: 'host',
      transport: hostSide as SizedTransport<never>,
      clock,
      admit: () => ({ ok: true, welcome: welcome() }),
    });
    const process = new BusEngine({
      side: 'process',
      transport: processSide as SizedTransport<never>,
      clock,
      hello: HELLO,
      methods: { echo: { effect: 'none' } },
      handlers: { echo: async body => ({ ok: true, value: body }) },
    });
    host.start();
    process.start();
    expect(await process.ready).toBeDefined();
    const peer = host.peer({ caller: OWNER, principal: PRINCIPAL });
    const call = peer.call as unknown as (id: BusRequestId, method: string, body: unknown) => Promise<unknown>;
    expect(await call(rid('1'), 'echo', { raw: new Uint8Array([1, 2, 3]), n: 5 })).toEqual({
      ok: true,
      value: { raw: new Uint8Array([1, 2, 3]), n: 5 },
    });
    expect(await call(rid('2'), 'echo', 'x'.repeat(2 * MAX))).toMatchObject({
      ok: false,
      error: { code: 'too-large' },
    });
    expect(host.state).toBe('ready');
    host.close();
    channel.port1.close();
    channel.port2.close();
  });
});
