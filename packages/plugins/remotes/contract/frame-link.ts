import type { z } from 'zod';
import type { ByteLink } from './byte-link.ts';
import { FRAME_MAX_BYTES } from './process-channel.ts';

/** Past this many unsent bytes the other end is not reading: the link ends rather than grow without bound. */
export const OUTBOX_MAX_BYTES = 8 * 1_048_576;

const HEADER = 4;
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

/**
 * Length-prefixed JSON frames over a {@link ByteLink}, checked at the edge: a frame over {@link FRAME_MAX_BYTES} is refused
 * BEFORE any of it is allocated, and bytes that are not JSON of the expected shape end the link with a sentence, never a
 * guess. `send` never waits; what the pipe cannot take yet waits in an outbox of at most {@link OUTBOX_MAX_BYTES}.
 */
export class FrameLink<In, Out> {
  readonly #frames = new Set<(frame: In) => void>();
  readonly #ends = new Set<(why: string) => void>();
  readonly #stops: (() => void)[];
  readonly #queue: { bytes: Uint8Array; permit?: () => boolean }[] = [];
  #queued = 0;
  #over = false;
  #head = new Uint8Array(HEADER);
  #headFilled = 0;
  #body: Uint8Array | undefined;
  #bodyFilled = 0;

  constructor(
    private readonly pipe: ByteLink,
    private readonly schema: z.ZodType<In>,
  ) {
    this.#stops = [
      pipe.onData(chunk => this.#receive(chunk)),
      pipe.onWritable(() => this.#pump()),
      pipe.onClose(() => this.#finish('The link ended.')),
    ];
  }

  /** Includes every layer's accepted bytes. Unknown transport state is never treated as an empty link. */
  get bufferedBytes(): number {
    return this.#over
      ? Number.POSITIVE_INFINITY
      : this.#queued + (this.pipe.bufferedBytes?.() ?? Number.POSITIVE_INFINITY);
  }

  /** What this side still holds because the pipe would not take it yet: a writer that can wait looks here before it reads more. */
  get waitingBytes(): number {
    return this.#queued;
  }

  /** No await between the final check and the write. A sensitive frame never joins an existing queue. */
  sendNow(frame: Out, valid: () => boolean): boolean {
    if (this.bufferedBytes !== 0 || !valid()) return false;
    return this.#send(frame, () => !this.#over && valid());
  }

  /** Queues one frame. False when the link is over (nothing was sent). */
  send(frame: Out): boolean {
    return this.#send(frame);
  }

  #send(frame: Out, permit?: () => boolean): boolean {
    if (this.#over) return false;
    const body = encoder.encode(JSON.stringify(frame));
    if (body.length > FRAME_MAX_BYTES) {
      this.#finish('This side tried to send a message larger than the link allows.');
      return false;
    }
    if (this.#queued + body.length > OUTBOX_MAX_BYTES) {
      this.#finish('The other side stopped reading, so the link was ended.');
      return false;
    }
    const framed = new Uint8Array(HEADER + body.length);
    new DataView(framed.buffer).setUint32(0, body.length);
    framed.set(body, HEADER);
    this.#queue.push({ bytes: framed, ...(permit === undefined ? {} : { permit }) });
    this.#queued += framed.length;
    this.#pump();
    return !this.#over;
  }

  onFrame(listener: (frame: In) => void): () => void {
    this.#frames.add(listener);
    return () => this.#frames.delete(listener);
  }

  /** Told once, with one sentence, when the link is over for any reason. */
  onEnd(listener: (why: string) => void): () => void {
    this.#ends.add(listener);
    return () => this.#ends.delete(listener);
  }

  close(): void {
    this.#finish('The link was closed.');
  }

  #pump(): void {
    while (!this.#over && this.#queue[0] !== undefined) {
      const pending = this.#queue[0];
      const chunk = pending.bytes;
      const taken = this.pipe.write(chunk, pending.permit);
      // A pipe that took nothing says when it can take more. One that took SOME is asked again at once: it refused nothing,
      // so it owes no notice, and stopping here would strand the rest until unrelated traffic woke the pipe.
      if (taken <= 0) return;
      this.#queued -= taken;
      if (taken < chunk.length) pending.bytes = chunk.subarray(taken);
      else this.#queue.shift();
    }
  }

  #receive(chunk: Uint8Array): void {
    let at = 0;
    while (at < chunk.length && !this.#over) {
      if (this.#body === undefined) {
        const take = Math.min(HEADER - this.#headFilled, chunk.length - at);
        this.#head.set(chunk.subarray(at, at + take), this.#headFilled);
        this.#headFilled += take;
        at += take;
        if (this.#headFilled < HEADER) return;
        this.#headFilled = 0;
        const length = new DataView(this.#head.buffer).getUint32(0);
        if (length > FRAME_MAX_BYTES) {
          this.#finish('The other side sent a message larger than the link allows.');
          return;
        }
        if (length === 0) {
          this.#finish('The other side sent an empty message.');
          return;
        }
        this.#body = new Uint8Array(length);
        this.#bodyFilled = 0;
      }
      const take = Math.min(this.#body.length - this.#bodyFilled, chunk.length - at);
      this.#body.set(chunk.subarray(at, at + take), this.#bodyFilled);
      this.#bodyFilled += take;
      at += take;
      if (this.#bodyFilled < this.#body.length) return;
      const done = this.#body;
      this.#body = undefined;
      const frame = this.#parse(done);
      if (frame === undefined) {
        this.#finish('The other side sent a message the link could not read.');
        return;
      }
      for (const listener of [...this.#frames]) listener(frame);
    }
  }

  #parse(bytes: Uint8Array): In | undefined {
    try {
      const parsed = this.schema.safeParse(JSON.parse(decoder.decode(bytes)));
      return parsed.success ? parsed.data : undefined;
    } catch {
      return undefined;
    }
  }

  #finish(why: string): void {
    if (this.#over) return;
    this.#over = true;
    this.#queue.length = 0;
    this.#queued = 0;
    for (const stop of this.#stops) stop();
    this.pipe.close();
    for (const listener of [...this.#ends]) listener(why);
  }
}
