import type { Cancel, Clock, SocketDownstream } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';

/** One stream `data` frame carries at most this many bus bytes (the session's own frame cap is 64 KiB). */
const CHUNK_BYTES = 32 * 1024;
/**
 * Past this many bytes waiting in the session, the link takes no more. A bus frame is never dropped: the session drops
 * a BINARY frame it is backed up on, so the link holds the bytes back (`write` answers 0) until the session has room.
 */
const HIGH_WATER_BYTES = 256 * 1024;
const RETRY_MS = 25;

/**
 * The byte link a bus engine rides: the same five calls the kernel's own stdio, socket and message-port links implement
 * (`ByteLink` in the kernel bus), spelled here because a plugin does not import the kernel's engine. `write` never waits: it
 * takes what the session can take NOW, answers how many bytes that was, and calls `onWritable` when it can take more.
 */
export interface ByteLink {
  write(bytes: Uint8Array): number;
  onData(listener: (chunk: Uint8Array) => void): Cancel;
  onWritable(listener: () => void): Cancel;
  /** The link ended, from either side. Called once. */
  onClose(listener: () => void): Cancel;
  close(): void;
}

/**
 * The process bus's byte link over a stream session's `data` frames: the whole "transport" of the remote host link
 * (docs/process-bus.md, FT-4). The kernel's framed transport goes on top of it and does the length prefix, the size caps and
 * the `malformed` / `too-large` closes, so this file only moves bytes and never looks inside them.
 */
export class StreamByteLink implements ByteLink {
  readonly #data = new Set<(chunk: Uint8Array) => void>();
  readonly #writable = new Set<() => void>();
  readonly #closed = new Set<() => void>();
  #retry: Cancel | undefined;
  #ended = false;

  constructor(
    private readonly downstream: SocketDownstream,
    private readonly clock: Pick<Clock, 'after'>,
  ) {}

  write(bytes: Uint8Array): number {
    if (this.#ended || bytes.length === 0) return 0;
    if (this.downstream.bufferedBytes() > HIGH_WATER_BYTES) return this.#later();
    const chunk = bytes.subarray(0, CHUNK_BYTES);
    const sent = this.downstream.send(chunk);
    if (sent === undefined || sent === 0) return this.#later();
    if (sent < 0) {
      this.finish();
      return 0;
    }
    return chunk.length;
  }

  onData(listener: (chunk: Uint8Array) => void): Cancel {
    this.#data.add(listener);
    return () => this.#data.delete(listener);
  }

  onWritable(listener: () => void): Cancel {
    this.#writable.add(listener);
    return () => this.#writable.delete(listener);
  }

  onClose(listener: () => void): Cancel {
    this.#closed.add(listener);
    return () => this.#closed.delete(listener);
  }

  /** The bus ended it: the stream is the link's to close, so this only stops writing. */
  close(): void {
    this.#ended = true;
    this.#retry?.();
  }

  /** The worker's bytes, as the session delivered them. */
  receive(chunk: Uint8Array): void {
    if (this.#ended) return;
    for (const listener of [...this.#data]) listener(chunk);
  }

  /** The stream is over, from either side. Tells the bus once. */
  finish(): void {
    if (this.#ended) return;
    this.#ended = true;
    this.#retry?.();
    for (const listener of [...this.#closed]) listener();
  }

  #later(): number {
    this.#retry ??= this.clock.after(milliseconds(RETRY_MS), () => {
      this.#retry = undefined;
      for (const listener of [...this.#writable]) listener();
    });
    return 0;
  }
}
