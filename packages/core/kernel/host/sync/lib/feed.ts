import type { SyncRecord, SyncSource, SyncVersion } from '../../../contract/sync.ts';
import type { SyncFrame } from '../../session/wire/sync-frames.ts';
import { encodeFrame, frameBytes } from './frames.ts';
import { SYNC_CATCH_UP_MAX_BYTES, SYNC_CATCH_UP_MAX_CHANGES, SYNC_RESET_PAGE_MAX_BYTES } from './limits.ts';

/** Where a feed writes: one text record of the socket, already encoded. `guarded` frames pass the per-object guard just before the write; `sync-gone` does not (it is how the guard says no). */
export type FeedOut = (text: string, guarded: boolean) => void;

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
 * never takes the socket or the other objects down with it.
 */
export class ObjectFeed {
  #last: SyncVersion | undefined;
  #buffer: SyncRecord[] | undefined = [];
  #cancel: (() => void) | undefined;
  #ended = false;

  constructor(
    readonly id: string,
    private readonly source: SyncSource,
    private readonly out: FeedOut,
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
    for (const record of held) this.#deliver(record);
  }

  /** The object is no longer this caller's, or is gone: say so once and stop. */
  end(): void {
    if (this.#ended) return;
    this.#stop();
    this.#send({ t: 'sync-gone', object: this.id });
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
      this.#send({ t: 'sync-idle', object: this.id, version: head });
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
    const texts: string[] = [];
    let bytes = 0;
    for (const record of skipStale(records)) {
      const text = encodeFrame({ t: 'sync-change', object: this.id, version: record.version, change: record.change });
      if (text === undefined) {
        this.#reset();
        return;
      }
      bytes += frameBytes(text);
      texts.push(text);
    }
    if (bytes > SYNC_CATCH_UP_MAX_BYTES) {
      this.#reset();
      return;
    }
    for (const text of texts) this.out(text, true);
    this.#last = records[records.length - 1]!.version;
    this.#send({ t: 'sync-idle', object: this.id, version: this.#last });
  }

  #onLive(record: SyncRecord): void {
    if (this.#ended) return;
    if (this.#buffer !== undefined) this.#buffer.push(record);
    else this.#deliver(record);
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
    const text = encodeFrame({ t: 'sync-change', object: this.id, version: record.version, change: record.change });
    if (text === undefined) {
      this.#resetSafely();
      return;
    }
    this.out(text, true);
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
    const text = encodeFrame({
      t: 'sync-reset',
      object: this.id,
      version: snapshot.version,
      snapshot: snapshot.page,
      more: snapshot.more,
    });
    if (text === undefined) {
      this.end();
      return;
    }
    this.out(text, true);
    this.#last = snapshot.version;
  }

  #send(frame: SyncFrame): void {
    const text = encodeFrame(frame);
    if (text !== undefined) this.out(text, frame.t !== 'sync-gone');
  }
}
