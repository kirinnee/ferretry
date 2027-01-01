import type { ByteLink } from './byte-link.ts';

/**
 * LANES: how one worker link carries more than one thing at once. The link after the welcome is ONE byte stream; two kinds of
 * thing ride it (a phone's screen, a process the daemon asked the worker to run), each with a framing of its own that only its
 * own reader may look at. A lane is one such stream, so each reader sees only the bytes meant for it and nothing else can reach
 * it: a frame on the wrong lane is not parsed by the wrong reader, it is never delivered to it.
 *
 *   u32 big-endian N (2 ≤ N ≤ 1 + LANE_CHUNK_BYTES), u8 lane id, then N - 1 bytes of that lane's stream.
 *
 * `commands` is newer than the other two: an end that does not know it would end the link on its first byte, so the daemon writes
 * there only to a worker whose hello offered commands, and a worker writes there only in answer. `pages` is newer still: the daemon
 * writes there only to a worker that said `page` among what a yes there can allow.
 *
 * A lane's bytes are a stream, not messages: a lane frame is a slice of one, cut however the writer likes (at most
 * {@link LANE_CHUNK_BYTES}, so a megabyte picture cannot hold the link while a browser waits behind it) and the reader on the
 * lane puts it back together. Writers take turns: a lane that has a frame waiting is served in order of lane id, one frame at
 * a time, and a lane never has more than one frame waiting (its `write` takes nothing until that one has gone).
 *
 * The same class runs at both ends, so the daemon's reader and the worker's writer cannot drift. FAIL CLOSED: a length that is
 * zero-body or over the cap, or a lane id this contract does not name, ends the whole link (`onFail`, with one sentence);
 * a byte stream that lost its framing cannot find it again honestly. A lane nobody listens on drops its bytes (the plugin that
 * reads it is off), which is not a fault.
 */
export const LANES = { phones: 1, processes: 2, commands: 3, pages: 4 } as const;
export type LaneName = keyof typeof LANES;

/** The most stream bytes one lane frame carries. */
export const LANE_CHUNK_BYTES = 32 * 1024;

const HEADER_BYTES = 5;

interface WaitingBytes {
  bytes: Uint8Array;
  readonly permit?: () => boolean;
}

interface Lane {
  readonly id: number;
  readonly data: Set<(chunk: Uint8Array) => void>;
  readonly writable: Set<() => void>;
  readonly closed: Set<() => void>;
  /** The one frame this lane has waiting for the link. */
  pending: WaitingBytes | undefined;
  ended: boolean;
}

export class LaneMux {
  readonly #lanes: ReadonlyMap<number, Lane>;
  readonly #head = new Uint8Array(HEADER_BYTES);
  #headFilled = 0;
  #remaining = 0;
  #target: Lane | undefined;
  /** The frame the link is taking now, possibly part-way. A frame is never interleaved with another. */
  #current: WaitingBytes | undefined;
  #pumping = false;
  /**
   * The lanes inside their own `write` right now. A lane is never told "writable" from within that call: its writer advances
   * its outbox only after `write` returns, so a callback in between would re-enter it and send a byte twice.
   */
  readonly #writing = new Set<Lane>();
  /** Lanes whose waiting frame has gone to the link and who have not been told, in the order they were freed. */
  readonly #owed = new Set<Lane>();
  /** One notification at a time: a lane told "writable" that writes in answer cannot start another lane's callback inside its own. */
  #notifying = false;
  #lastServed = 0;
  #over = false;

  constructor(
    private readonly raw: ByteLink,
    private readonly onFail: (sentence: string) => void,
  ) {
    this.#lanes = new Map(
      Object.values(LANES).map(id => [
        id,
        { id, data: new Set(), writable: new Set(), closed: new Set(), pending: undefined, ended: false },
      ]),
    );
    raw.onData(chunk => this.#receive(chunk));
    raw.onWritable(() => this.#pump());
    raw.onClose(() => this.#finish());
  }

  /** One lane as a byte link. Its `close` ends only that lane's use of the link; the link is the raw link's. */
  lane(name: LaneName): ByteLink {
    const lane = this.#lanes.get(LANES[name]);
    if (lane === undefined) throw new Error(`no lane ${name}`);
    const add = <T>(set: Set<T>, listener: T) => {
      set.add(listener);
      return () => set.delete(listener);
    };
    return {
      write: (bytes, permit) => this.#write(lane, bytes, permit),
      bufferedBytes: () =>
        this.#over || lane.ended
          ? Number.POSITIVE_INFINITY
          : (this.#current?.bytes.length ?? 0) +
            [...this.#lanes.values()].reduce((sum, one) => sum + (one.pending?.bytes.length ?? 0), 0) +
            (this.raw.bufferedBytes?.() ?? Number.POSITIVE_INFINITY),
      onData: listener => add(lane.data, listener),
      onWritable: listener => add(lane.writable, listener),
      onClose: listener => add(lane.closed, listener),
      close: () => this.#endLane(lane),
    };
  }

  #write(lane: Lane, bytes: Uint8Array, permit?: () => boolean): number {
    if (this.#over || lane.ended || lane.pending !== undefined || bytes.length === 0) return 0;
    const chunk = bytes.subarray(0, LANE_CHUNK_BYTES);
    const frame = new Uint8Array(HEADER_BYTES + chunk.length);
    new DataView(frame.buffer).setUint32(0, 1 + chunk.length, false);
    frame[4] = lane.id;
    frame.set(chunk, HEADER_BYTES);
    lane.pending = { bytes: frame, ...(permit === undefined ? {} : { permit }) };
    this.#writing.add(lane);
    try {
      this.#pump();
    } finally {
      this.#writing.delete(lane);
    }
    // If this very write sent the lane's frame the caller learns it from this answer (its next write is taken), not from a callback.
    this.#owed.delete(lane);
    return chunk.length;
  }

  #pump(): void {
    if (this.#pumping || this.#over) return;
    this.#pumping = true;
    try {
      for (;;) {
        if (this.#current === undefined) {
          const next = this.#nextWaiting();
          if (next?.pending === undefined) break;
          this.#current = next.pending;
          next.pending = undefined;
          this.#owed.add(next);
        }
        const current = this.#current;
        const taken = this.raw.write(current.bytes, current.permit);
        // A link that took SOME bytes is asked again at once: stopping after progress would leave the rest of the frame
        // waiting for a "writable" the link has no reason to send (it did not refuse anything).
        if (taken <= 0 || this.#over) break;
        if (taken >= current.bytes.length) this.#current = undefined;
        else current.bytes = current.bytes.subarray(taken);
      }
    } finally {
      this.#pumping = false;
    }
    this.#notify();
  }

  /**
   * Tells every lane whose frame has gone to the link that it may write its next one, ONE CALLBACK AT A TIME: a callback that
   * writes starts another pump, whose notifications wait for this loop rather than nesting inside it. A lane with a write on
   * the stack is skipped; its writer finds out from that write's answer.
   */
  #notify(): void {
    if (this.#notifying) return;
    this.#notifying = true;
    try {
      for (;;) {
        const lane = [...this.#owed].find(candidate => !this.#writing.has(candidate));
        if (lane === undefined) return;
        this.#owed.delete(lane);
        for (const listener of [...lane.writable]) listener();
      }
    } finally {
      this.#notifying = false;
    }
  }

  /** The next lane with a frame waiting, taking turns: the one after the lane served last, wrapping round. */
  #nextWaiting(): Lane | undefined {
    const ids = [...this.#lanes.keys()];
    for (let step = 1; step <= ids.length; step += 1) {
      const id = ids[(ids.indexOf(this.#lastServed) + step) % ids.length];
      const lane = id === undefined ? undefined : this.#lanes.get(id);
      if (lane?.pending !== undefined) {
        this.#lastServed = lane.id;
        return lane;
      }
    }
    return undefined;
  }

  #receive(chunk: Uint8Array): void {
    let at = 0;
    while (at < chunk.length && !this.#over) {
      if (this.#target === undefined) {
        const take = Math.min(HEADER_BYTES - this.#headFilled, chunk.length - at);
        this.#head.set(chunk.subarray(at, at + take), this.#headFilled);
        this.#headFilled += take;
        at += take;
        if (this.#headFilled < HEADER_BYTES) return;
        this.#headFilled = 0;
        const length = new DataView(this.#head.buffer).getUint32(0, false);
        if (length < 2 || length > 1 + LANE_CHUNK_BYTES) {
          this.#fail('A lane frame was empty or larger than a frame can be.');
          return;
        }
        const lane = this.#lanes.get(this.#head[4] ?? 0);
        if (lane === undefined) {
          this.#fail('A frame named a lane this link does not have.');
          return;
        }
        this.#target = lane;
        this.#remaining = length - 1;
        if (at >= chunk.length) return;
      }
      const take = Math.min(this.#remaining, chunk.length - at);
      const part = chunk.subarray(at, at + take);
      at += take;
      this.#remaining -= take;
      const lane = this.#target;
      if (lane === undefined) return;
      if (this.#remaining === 0) this.#target = undefined;
      if (!lane.ended) for (const listener of [...lane.data]) listener(part);
    }
  }

  #endLane(lane: Lane): void {
    if (lane.ended) return;
    lane.ended = true;
    lane.pending = undefined;
    this.#owed.delete(lane);
    for (const listener of [...lane.closed]) listener();
  }

  #fail(sentence: string): void {
    if (this.#over) return;
    this.#finish();
    this.onFail(sentence);
  }

  #finish(): void {
    if (this.#over) return;
    this.#over = true;
    this.#current = undefined;
    for (const lane of this.#lanes.values()) this.#endLane(lane);
  }
}
