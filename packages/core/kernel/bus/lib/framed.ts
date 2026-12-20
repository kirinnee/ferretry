import {
  BUS_CLOSE_SENTENCES,
  type BusClosed,
  type BusCloseCode,
  type TransportSend,
} from '../../contract/bus/index.ts';
import type { Cancel } from '../../contract/ports/clock.ts';
import { decodeFrame, encodeFrame } from './codec.ts';
import type { SizedTransport } from './engine.ts';

/**
 * A BYTE LINK: the one thing a message port, a pair of stdio pipes and a socket have in common, and the only thing
 * their adapters implement. It never waits: `write` takes what the link can take NOW and says how much.
 */
export interface ByteLink {
  /** Bytes taken, 0 to `bytes.length`. A link that takes less will call `onWritable` when it can take more. */
  write(bytes: Uint8Array): number;
  onData(listener: (chunk: Uint8Array) => void): Cancel;
  onWritable(listener: () => void): Cancel;
  /** The link ended, from either side. Called once. */
  onClose(listener: () => void): Cancel;
  close(): void;
}

const HEADER = 4;

/**
 * THE ONE TRANSPORT (docs/process-bus.md rule 6): length-prefixed frames over any {@link ByteLink}.
 *
 * - INBOUND: the 4-byte length is read first and a frame over `maxFrameBytes` closes the bus `too-large` BEFORE one
 *   byte of it is allocated. A zero length or bytes that are not JSON close it `malformed`. Parsing the frame is the engine's.
 * - OUTBOUND: `send` never waits (S1: a blocking write stalled Bun for 3.7 s). The bytes go to the link as far as it takes
 *   them; the rest waits in an outbox of at most one frame over `maxFrameBytes`, and past that `send` answers `full`
 *   and the engine holds the frame until `onDrain`.
 */
export class FramedTransport<Out> implements SizedTransport<Out> {
  private readonly frames = new Set<(frame: unknown) => void>();
  private readonly drains = new Set<() => void>();
  private readonly closers = new Set<(closed: BusClosed) => void>();
  private readonly stops: Cancel[];
  private closed = false;
  private blocked = false;
  private readonly queue: Uint8Array[] = [];
  private queued = 0;
  private measured: { readonly frame: Out; readonly bytes: Uint8Array } | undefined;
  private head = new Uint8Array(HEADER);
  private headFilled = 0;
  private body: Uint8Array | undefined;
  private bodyFilled = 0;

  constructor(
    private readonly link: ByteLink,
    private readonly maxFrameBytes: number,
  ) {
    this.stops = [
      link.onData(chunk => this.receive(chunk)),
      link.onWritable(() => this.pump()),
      link.onClose(() => this.finish('ended')),
    ];
  }

  measure(frame: Out): number | undefined {
    const bytes = encodeFrame(frame);
    this.measured = bytes === undefined ? undefined : { frame, bytes };
    return bytes?.length;
  }

  send(frame: Out): TransportSend {
    if (this.closed) return 'closed';
    if (this.queued > this.maxFrameBytes) {
      this.blocked = true;
      return 'full';
    }
    const bytes = this.measured?.frame === frame ? this.measured.bytes : encodeFrame(frame);
    this.measured = undefined;
    if (bytes === undefined || bytes.length > this.maxFrameBytes) {
      this.finish('too-large');
      return 'closed';
    }
    const framed = new Uint8Array(HEADER + bytes.length);
    new DataView(framed.buffer).setUint32(0, bytes.length);
    framed.set(bytes, HEADER);
    this.queue.push(framed);
    this.queued += framed.length;
    this.pump();
    return this.closed ? 'closed' : 'sent';
  }

  onFrame(listener: (frame: unknown) => void): Cancel {
    this.frames.add(listener);
    return () => this.frames.delete(listener);
  }

  onDrain(listener: () => void): Cancel {
    this.drains.add(listener);
    return () => this.drains.delete(listener);
  }

  onClosed(listener: (closed: BusClosed) => void): Cancel {
    this.closers.add(listener);
    return () => this.closers.delete(listener);
  }

  close(closed?: BusClosed): void {
    this.finish(closed?.code ?? 'ended');
  }

  private pump(): void {
    while (!this.closed && this.queue[0] !== undefined) {
      const chunk = this.queue[0];
      const taken = this.link.write(chunk);
      if (this.closed) return;
      this.queued -= taken;
      if (taken < chunk.length) {
        this.queue[0] = chunk.subarray(taken);
        return;
      }
      this.queue.shift();
    }
    if (this.closed || !this.blocked) return;
    this.blocked = false;
    for (const listener of [...this.drains]) listener();
  }

  private receive(chunk: Uint8Array): void {
    let at = 0;
    while (at < chunk.length && !this.closed) {
      if (this.body === undefined) {
        const take = Math.min(HEADER - this.headFilled, chunk.length - at);
        this.head.set(chunk.subarray(at, at + take), this.headFilled);
        this.headFilled += take;
        at += take;
        if (this.headFilled < HEADER) return;
        const length = new DataView(this.head.buffer).getUint32(0);
        this.headFilled = 0;
        if (length > this.maxFrameBytes) {
          this.finish('too-large');
          return;
        }
        if (length === 0) {
          this.finish('malformed');
          return;
        }
        this.body = new Uint8Array(length);
        this.bodyFilled = 0;
      }
      const take = Math.min(this.body.length - this.bodyFilled, chunk.length - at);
      this.body.set(chunk.subarray(at, at + take), this.bodyFilled);
      this.bodyFilled += take;
      at += take;
      if (this.bodyFilled < this.body.length) return;
      const done = this.body;
      this.body = undefined;
      const frame = decodeFrame(done);
      if (frame === undefined) {
        this.finish('malformed');
        return;
      }
      for (const listener of [...this.frames]) listener(frame);
    }
  }

  private finish(code: BusCloseCode): void {
    if (this.closed) return;
    this.closed = true;
    this.queue.length = 0;
    this.queued = 0;
    for (const stop of this.stops) stop();
    this.link.close();
    const closed: BusClosed = { code, sentence: BUS_CLOSE_SENTENCES[code] };
    for (const listener of [...this.closers]) listener(closed);
  }
}
