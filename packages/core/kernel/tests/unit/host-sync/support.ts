import type { SyncChange, SyncRecord, SyncSnapshot, SyncSource, SyncVersion } from '../../../contract/sync.ts';
import type { SocketDownstream } from '../../../contract/socket.ts';

/** An in-memory source: one epoch, seq rising by one, a kept floor, and every knob a test needs to break it. */
export class FakeSource implements SyncSource {
  kind = 'thing';
  epoch = 1;
  readonly log: SyncRecord[] = [];
  /** The oldest seq still kept; a resume from below it cannot be honoured. */
  floor = 0;
  allowed = true;
  exists = true;
  readonly listeners = new Set<(record: SyncRecord) => void>();
  readonly asked: string[] = [];
  /** Test hooks that replace one answer. */
  overrides: {
    since?: () => readonly SyncRecord[] | undefined;
    snapshot?: () => SyncSnapshot | undefined;
    head?: () => SyncVersion | undefined;
    follow?: () => () => void;
  } = {};
  /** Run inside `follow` and `snapshot`, to land a live change mid-resume. */
  midResume: (() => void) | undefined;

  allows(id: string): boolean {
    this.asked.push(id);
    return this.allowed;
  }

  head(): SyncVersion | undefined {
    if (this.overrides.head) return this.overrides.head();
    if (!this.exists) return undefined;
    return this.log.at(-1)?.version ?? { epoch: this.epoch, seq: 0 };
  }

  since(_id: string, from: SyncVersion, limit: number): readonly SyncRecord[] | undefined {
    if (this.overrides.since) return this.overrides.since();
    if (from.epoch !== this.epoch || from.seq < this.floor) return undefined;
    return this.log.filter(record => record.version.seq > from.seq).slice(0, limit);
  }

  snapshot(): SyncSnapshot | undefined {
    this.midResume?.();
    if (this.overrides.snapshot) return this.overrides.snapshot();
    const version = this.head();
    return version === undefined ? undefined : { version, page: { count: this.log.length }, more: false };
  }

  follow(_id: string, listener: (record: SyncRecord) => void): () => void {
    this.midResume?.();
    if (this.overrides.follow) return this.overrides.follow();
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Append one change at the next version and tell every follower. */
  push(change: SyncChange): SyncRecord {
    const record = { version: { epoch: this.epoch, seq: (this.log.at(-1)?.version.seq ?? 0) + 1 }, change };
    this.log.push(record);
    for (const listener of [...this.listeners]) listener(record);
    return record;
  }

  /** Add to the log without telling a follower (a change made while nobody was subscribed). */
  quietly(change: SyncChange): void {
    const listeners = [...this.listeners];
    this.listeners.clear();
    this.push(change);
    for (const listener of listeners) this.listeners.add(listener);
  }
}

export const text = (value: string): SyncChange => ({ op: 'text', text: value });
export const append = (...items: string[]): SyncChange => ({ op: 'append', items });

/** A downstream that keeps what it was sent and runs the `permit` the way the kernel does: just before the write. */
export class FakeDownstream implements SocketDownstream {
  readonly frames: unknown[] = [];
  readonly closes: { code: number; reason: string }[] = [];
  buffered = 0;
  refused = 0;

  send(frame: string | Uint8Array, permit?: () => boolean): number | undefined {
    if (permit !== undefined && !permit()) {
      this.refused += 1;
      return 0;
    }
    this.frames.push(JSON.parse(typeof frame === 'string' ? frame : new TextDecoder().decode(frame)));
    return 1;
  }

  close(code: number, reason: string): void {
    this.closes.push({ code, reason });
  }

  bufferedBytes(): number {
    return this.buffered;
  }

  /** The frames of one `t`, for brevity. */
  of(kind: string): unknown[] {
    return this.frames.filter(frame => (frame as { t: string }).t === kind);
  }
}
