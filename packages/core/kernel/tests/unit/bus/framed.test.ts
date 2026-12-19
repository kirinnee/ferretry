import { describe, expect, test } from 'bun:test';
import type { BusClosed } from '../../../contract/bus/index.ts';
import { encodeFrame, FramedTransport, type ByteLink } from '../../../bus/index.ts';

class FakeLink implements ByteLink {
  readonly written: Uint8Array[] = [];
  /** At most this many bytes per `write`. */
  take = Number.POSITIVE_INFINITY;
  closes = 0;
  private readonly onDataL = new Set<(chunk: Uint8Array) => void>();
  private readonly onWritableL = new Set<() => void>();
  private readonly onCloseL = new Set<() => void>();
  write(bytes: Uint8Array): number {
    const taken = Math.min(bytes.length, this.take);
    this.written.push(bytes.slice(0, taken));
    return taken;
  }
  onData(listener: (chunk: Uint8Array) => void): () => void {
    this.onDataL.add(listener);
    return () => this.onDataL.delete(listener);
  }
  onWritable(listener: () => void): () => void {
    this.onWritableL.add(listener);
    return () => this.onWritableL.delete(listener);
  }
  onClose(listener: () => void): () => void {
    this.onCloseL.add(listener);
    return () => this.onCloseL.delete(listener);
  }
  close(): void {
    this.closes += 1;
  }
  feed(chunk: Uint8Array): void {
    for (const listener of [...this.onDataL]) listener(chunk);
  }
  writable(): void {
    for (const listener of [...this.onWritableL]) listener();
  }
  end(): void {
    for (const listener of [...this.onCloseL]) listener();
  }
  get bytes(): Uint8Array {
    return Uint8Array.from(this.written.flatMap(chunk => [...chunk]));
  }
}

const MAX = 1_000;
const wire = (frame: unknown): Uint8Array => {
  const body = encodeFrame(frame) ?? new Uint8Array();
  const out = new Uint8Array(4 + body.length);
  new DataView(out.buffer).setUint32(0, body.length);
  out.set(body, 4);
  return out;
};
const make = (): { link: FakeLink; transport: FramedTransport<unknown>; frames: unknown[]; closed: BusClosed[] } => {
  const link = new FakeLink();
  const transport = new FramedTransport<unknown>(link, MAX);
  const frames: unknown[] = [];
  const closed: BusClosed[] = [];
  transport.onFrame(frame => frames.push(frame));
  transport.onClosed(c => closed.push(c));
  return { link, transport, frames, closed };
};

describe('reading frames', () => {
  test('a frame in any chunking arrives whole: one byte at a time, or two in one chunk', () => {
    const { link, frames } = make();
    for (const byte of wire({ n: 1 })) link.feed(Uint8Array.of(byte));
    const both = Uint8Array.from([...wire({ n: 2 }), ...wire({ n: 3 })]);
    link.feed(both);
    expect(frames).toEqual([{ n: 1 }, { n: 2 }, { n: 3 }]);
  });

  test('a frame over the cap closes the bus `too-large` on its HEADER, before any of it is read', () => {
    const { link, frames, closed } = make();
    const header = new Uint8Array(4);
    new DataView(header.buffer).setUint32(0, MAX + 1);
    link.feed(header);
    expect(closed.map(c => c.code)).toEqual(['too-large']);
    link.feed(new Uint8Array(MAX + 1));
    expect(frames).toEqual([]);
    expect(link.closes).toBe(1);
  });

  test('an empty frame, and bytes that are not JSON, close the bus `malformed`', () => {
    const empty = make();
    empty.link.feed(new Uint8Array(4));
    expect(empty.closed.map(c => c.code)).toEqual(['malformed']);
    const junk = make();
    const body = new TextEncoder().encode('{nope');
    const framed = new Uint8Array(4 + body.length);
    new DataView(framed.buffer).setUint32(0, body.length);
    framed.set(body, 4);
    junk.link.feed(framed);
    expect(junk.closed.map(c => c.code)).toEqual(['malformed']);
  });

  test('a listener that leaves hears no more, and the link ending closes the bus `ended`', () => {
    const { link, transport, closed } = make();
    const heard: unknown[] = [];
    const leave = transport.onFrame(frame => heard.push(frame));
    link.feed(wire(1));
    leave();
    link.feed(wire(2));
    expect(heard).toEqual([1]);
    const late: string[] = [];
    transport.onClosed(c => late.push(c.code))();
    link.end();
    link.end();
    expect(closed.map(c => c.code)).toEqual(['ended']);
    expect(late).toEqual([]);
  });
});

describe('writing frames', () => {
  test('a link closing during a failed write releases the outbox instead of reconstructing it after close', () => {
    // Arrange: a caught synchronous pipe failure can report close from inside write.
    const { link, transport, closed } = make();
    link.write = () => {
      link.end();
      return 0;
    };

    // Act
    const actual = transport.send({ text: 'a pending write' });

    // Assert: this white-box tier checks the bounded outbox is released on every close path.
    expect(actual).toBe('closed');
    expect(closed).toHaveLength(1);
    const outbox = transport as unknown as { queue: readonly Uint8Array[]; queued: number };
    expect(outbox.queue).toHaveLength(0);
    expect(outbox.queued).toBe(0);
  });

  test('a frame goes out with its length in front, and measuring first does not encode twice', () => {
    const { link, transport } = make();
    const frame = { hello: 'world' };
    expect(transport.measure(frame)).toBe(encodeFrame(frame)?.length ?? -1);
    expect(transport.send(frame)).toBe('sent');
    expect(link.bytes).toEqual(wire(frame));
  });

  test('a link that takes part of a frame gets the rest when it can; `full` past one frame of backlog, then drain', () => {
    const { link, transport } = make();
    let drained = 0;
    const stop = transport.onDrain(() => (drained += 1));
    link.take = 3;
    const frame = { text: 'x'.repeat(400) };
    expect(transport.send(frame)).toBe('sent');
    expect(transport.send(frame)).toBe('sent');
    expect(transport.send(frame)).toBe('sent');
    expect(transport.send(frame)).toBe('full');
    link.take = Number.POSITIVE_INFINITY;
    link.writable();
    expect(drained).toBe(1);
    expect(link.bytes).toEqual(Uint8Array.from([...wire(frame), ...wire(frame), ...wire(frame)]));
    link.writable();
    expect(drained).toBe(1);
    stop();
    expect(transport.send(frame)).toBe('sent');
  });

  test('a link that takes nothing keeps the whole frame for later', () => {
    const { link, transport } = make();
    link.take = 0;
    transport.send({ a: 1 });
    expect(link.bytes.length).toBe(0);
    link.take = 100;
    link.writable();
    expect(link.bytes).toEqual(wire({ a: 1 }));
  });

  test('a frame over the cap, or one that cannot be written, closes the bus `too-large`', () => {
    const big = make();
    expect(big.transport.send({ text: 'x'.repeat(2_000) })).toBe('closed');
    expect(big.closed.map(c => c.code)).toEqual(['too-large']);
    const odd = make();
    expect(odd.transport.measure({ n: 1n })).toBeUndefined();
    expect(odd.transport.send({ n: 1n })).toBe('closed');
  });

  test('close is once; after it nothing is sent and the queue is dropped', () => {
    const { link, transport, closed } = make();
    link.take = 0;
    transport.send({ a: 1 });
    transport.close({ code: 'drained', sentence: 'x' });
    transport.close();
    expect(closed.map(c => c.code)).toEqual(['drained']);
    expect(transport.send({ a: 1 })).toBe('closed');
    expect(link.closes).toBe(1);
    const plain = make();
    plain.transport.close();
    expect(plain.closed.map(c => c.code)).toEqual(['ended']);
  });
});
