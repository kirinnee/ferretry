import type { SyncRecord, SyncSource, SyncVersion } from '../../../contract/sync.ts';
import type { SyncGoneFrame, SyncIdleFrame } from '../../session/wire/sync-frames.ts';
import { type EncodedFrame, encodeFrame, smallFrame } from './frames.ts';
import {
  SYNC_CATCH_UP_MAX_BYTES,
  SYNC_CATCH_UP_MAX_CHANGES,
  SYNC_MAX_PENDING_CHANGES,
  SYNC_RESET_PAGE_MAX_BYTES,
} from './limits.ts';

/** Where a feed writes: one text record of the socket, already encoded. `guarded` frames pass the per-object guard just before the write; `sync-gone` does not (it is how the guard says no). */
export type FeedOut = (frame: EncodedFrame, guarded: boolean) => void;

function same(a: SyncVersion, b: SyncVersion): boolean {
  return a.epoch === b.epoch && a.seq === b.seq;
}

/** `records` are one unbroken run after `from`: one epoch, seq rising by exactly one. */
function contiguous(from: SyncVersion, records: readonly SyncRecord[]): boolean {
  let last = from;
  for (const record of records) {
    if (record.version.epoch !== last.epoch || record.version.seq !== last.seq + 1) return false;
    last = record.version;
  }
  return records.length > 0;
}

/**
 * Skip what is stale: a `text` change replaces the whole text, so of a run of them only the last one is worth sending.
 * The versions of the dropped ones are never sent; the device keeps the newest version it saw, which is all a resume needs.
 */
export function skipStale(records: readonly SyncRecord[]): readonly SyncRecord[] {
  return records.filter((record, index) => {
    const next = records[index + 1];
    return !(record.change.op === 'text' && next?.change.op === 'text');
  });
}

/**
 * ONE object followed by ONE socket (§14, "Device Sync"). It resumes from the version the device holds, delivers the
 * object's changes in version order and exactly once, and answers anything it cannot honour with ONE `sync-reset` (the
 * state at a version, in one bounded page) rather than a silent gap.
 *
 * A source that throws, or hands back something that does not line up, ends this subscription with `sync-gone`: it
 * never takes the socket or the other objects down with it. A feed that ends ITSELF says so through `onEnd`, so its owner
 * stops counting it.
 *
 * Every size is the CARRIED record's (`encodeFrame`): the catch-up budget, a change's fit and a reset's fit are one rule.
 */
export class ObjectFeed {
  #last: SyncVersion | undefined;
  #buffer: SyncRecord[] | undefined = [];
  /** More live changes arrived during the catch-up than {@link SYNC_MAX_PENDING_CHANGES}: they are superseded by a reset. */
  #overflowed = false;
  #cancel: (() => void) | undefined;
  #ended = false;

  constructor(
    readonly id: string,
    private readonly source: SyncSource,
    private readonly out: FeedOut,
    private readonly onEnd: () => void,
  ) {}

  get ended(): boolean {
    return this.#ended;
  }

  /** Begin from the device's version. Live changes that arrive meanwhile are held and delivered after the catch-up. */
  start(from: SyncVersion | 'none'): void {
    try {
      const cancel = this.source.follow(this.id, record => this.#onLive(record));
      // Stopped while the source was still answering: nothing may stay subscribed.
      if (this.#ended) {
        cancel();
        return;
      }
      this.#cancel = cancel;
      const head = this.source.head(this.id);
      if (head === undefined) {
        this.end();
        return;
      }
      this.#catchUp(from, head);
    } catch {
      this.end();
      return;
    }
    if (this.#ended) return;
    const held = this.#buffer ?? [];
    this.#buffer = undefined;
    if (this.#overflowed) {
      this.#resetSafely();
      return;
    }
    for (const record of held) this.#deliver(record);
  }

  /** The object is no longer this caller's, or is gone: say so once and stop. */
  end(): void {
    if (this.#ended) return;
    this.#stop();
    this.out(smallFrame({ t: 'sync-gone', object: this.id } satisfies SyncGoneFrame), false);
    this.onEnd();
  }

  /** Stop without a word (the device asked, or the socket closed). */
  stop(): void {
    this.#ended = true;
    this.#stop();
  }

  #stop(): void {
    this.#ended = true;
    this.#buffer = undefined;
    const cancel = this.#cancel;
    this.#cancel = undefined;
    cancel?.();
  }

  #catchUp(from: SyncVersion | 'none', head: SyncVersion): void {
    if (from === 'none') {
      this.#reset();
      return;
    }
    if (same(from, head)) {
      this.#last = head;
      this.out(smallFrame({ t: 'sync-idle', object: this.id, version: head } satisfies SyncIdleFrame), true);
      return;
    }
    if (from.epoch !== head.epoch || from.seq > head.seq) {
      this.#reset();
      return;
    }
    const records = this.source.since(this.id, from, SYNC_CATCH_UP_MAX_CHANGES + 1);
    if (records === undefined || records.length > SYNC_CATCH_UP_MAX_CHANGES || !contiguous(from, records)) {
      this.#reset();
      return;
    }
    const frames: EncodedFrame[] = [];
    let bytes = 0;
    for (const record of skipStale(records)) {
      const frame = encodeFrame({ t: 'sync-change', object: this.id, version: record.version, change: record.change });
      if (frame === undefined) {
        this.#reset();
        return;
      }
      bytes += frame.bytes;
      frames.push(frame);
    }
    if (bytes > SYNC_CATCH_UP_MAX_BYTES) {
      this.#reset();
      return;
    }
    for (const frame of frames) this.out(frame, true);
    this.#last = records[records.length - 1]!.version;
    this.out(smallFrame({ t: 'sync-idle', object: this.id, version: this.#last }), true);
  }

  #onLive(record: SyncRecord): void {
    if (this.#ended) return;
    if (this.#buffer === undefined) this.#deliver(record);
    else if (this.#buffer.length < SYNC_MAX_PENDING_CHANGES) this.#buffer.push(record);
    else this.#overflowed = true;
  }

  #deliver(record: SyncRecord): void {
    if (this.#ended) return;
    const last = this.#last;
    if (last === undefined) return;
    if (record.version.epoch === last.epoch && record.version.seq <= last.seq) return;
    if (record.version.epoch !== last.epoch || record.version.seq !== last.seq + 1) {
      this.#resetSafely();
      return;
    }
    const frame = encodeFrame({ t: 'sync-change', object: this.id, version: record.version, change: record.change });
    if (frame === undefined) {
      this.#resetSafely();
      return;
    }
    this.out(frame, true);
    this.#last = record.version;
  }

  #resetSafely(): void {
    try {
      this.#reset();
    } catch {
      this.end();
    }
  }

  #reset(): void {
    const snapshot = this.source.snapshot(this.id, SYNC_RESET_PAGE_MAX_BYTES);
    if (snapshot === undefined) {
      this.end();
      return;
    }
    const frame = encodeFrame({
      t: 'sync-reset',
      object: this.id,
      version: snapshot.version,
      snapshot: snapshot.page,
      more: snapshot.more,
    });
    if (frame === undefined) {
      this.end();
      return;
    }
    this.out(frame, true);
    this.#last = snapshot.version;
  }
}
