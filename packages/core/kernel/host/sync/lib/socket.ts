/**
 * `GET /v1/sync` (the kernel's own socket): Device Sync. A device sends `sync-subscribe` with the version it holds for
 * each object it follows; the daemon answers with the changes after it, one `sync-reset` page when it cannot, and a
 * `sync-idle` when the device is caught up (`docs/relay-protocol.md` §14).
 *
 * THE PER-OBJECT GUARD is the owning source's `allows`, asked at `sync-subscribe`, immediately before every frame is
 * written (the socket's `permit`), and again on every {@link SyncSources.rechecks} signal (a grant
 * change): an object the caller may no longer see ends with `sync-gone`. A frame that is denied as it leaves is NEVER
 * sent, and its denial drops only its own object (its queued frames go, its `sync-gone` is sent): every other object keeps
 * flowing. A caller that lost standing altogether (a revoked device, a locked machine) is ended by the transport, whole.
 * Nothing is compressed.
 *
 * PACING. The handler writes only what the downstream can take: a frame goes down while the downstream holds less than
 * {@link SYNC_PACE_BYTES}, the rest waits here until it drains, and an object's catch-up is not even started until the
 * handler's own queue has room for it. So a long catch-up or a batch of reset pages never lands at once on a fast link, and
 * a slow reader holds the host to a bounded amount (a queue past {@link SYNC_MAX_QUEUE_BYTES} closes it).
 */
import type { ApiRequest } from '../../../contract/http.ts';
import type { SyncSource, SyncVersion } from '../../../contract/sync.ts';
import type {
  SocketAccept,
  SocketAttachment,
  SocketDownstream,
  SocketFrame,
  SocketHandler,
} from '../../../contract/socket.ts';
import { ObjectFeed } from './feed.ts';
import { type EncodedFrame, parseClientFrame, smallFrame } from './frames.ts';
import {
  SYNC_CLOSES,
  SYNC_MAX_BUFFER_BYTES,
  SYNC_MAX_OBJECTS,
  SYNC_MAX_QUEUE_BYTES,
  SYNC_MAX_TOLD,
  SYNC_PACE_BYTES,
} from './limits.ts';
import { SyncRegistry } from './registry.ts';

export interface SyncSources {
  /** The sources every plugin contributes, read at each socket's arrival. */
  sources(): readonly SyncSource[];
  /** Called when a grant changed: every open socket asks its guard again. Returns the cancel. */
  rechecks?(listener: () => void): () => void;
}

/** One frame waiting to go down. A guarded one belongs to a feed and is dropped when that feed is no longer the object's. */
interface Outgoing {
  readonly feed: ObjectFeed | undefined;
  readonly source: SyncSource | undefined;
  readonly frame: EncodedFrame;
}

class SyncHandler implements SocketHandler {
  readonly #feeds = new Map<string, ObjectFeed>();
  /** Objects asked for whose catch-up has not started: it starts when the queue has room. In ask order. */
  readonly #pending = new Map<string, SyncVersion | 'none'>();
  /** Objects asked for whose source is not ready for them (its first load is not in): nothing is said of them until it is. */
  readonly #waiting = new Map<string, { readonly source: SyncSource; readonly from: SyncVersion | 'none' }>();
  /** Objects a source was asked to be ready for and has not answered: each once, and at most {@link SYNC_MAX_OBJECTS}, however often objects are asked for and dropped. */
  readonly #asked = new Set<string>();
  /**
   * How far this socket was told of each object it let go: what was sent may still be on its way when it is asked for again. It knows
   * nothing of another socket of the same page: a page that moves to a new one hears nothing more from the old one before it asks there.
   */
  readonly #told = new Map<string, SyncVersion>();
  readonly #queue: Outgoing[] = [];
  #queued = 0;
  readonly #drained: ((listener: () => void) => () => void) | undefined;
  #cancelDrain: (() => void) | undefined;
  #cancelRechecks: (() => void) | undefined;
  #advancing = false;
  #closed = false;

  constructor(
    private readonly sources: SyncSources,
    private readonly request: ApiRequest,
    private readonly downstream: SocketDownstream,
  ) {
    this.#drained = downstream.drained?.bind(downstream);
  }

  async open(): Promise<void> {
    if (this.#closed) return;
    this.#cancelRechecks = this.sources.rechecks?.(() => this.#recheck());
  }

  fromClient(frame: SocketFrame): void {
    if (this.#closed) return;
    if (typeof frame !== 'string') {
      this.#end(SYNC_CLOSES.binary);
      return;
    }
    const parsed = parseClientFrame(frame);
    if (parsed === undefined) {
      this.#end(SYNC_CLOSES.badFrame);
      return;
    }
    if (parsed.t === 'sync-unsubscribe') {
      for (const id of parsed.objects) this.#drop(id);
      return;
    }
    const registry = new SyncRegistry(this.sources.sources());
    for (const { id, from } of parsed.objects) {
      this.#drop(id);
      if (this.#feeds.size + this.#pending.size + this.#waiting.size >= SYNC_MAX_OBJECTS) {
        this.#end(SYNC_CLOSES.tooMany);
        return;
      }
      const source = registry.sourceOf(id);
      if (source === undefined) this.#gone(id);
      else if (source.ready !== undefined) this.#waiting.set(id, { source, from });
      else if (!this.#allowed(source, id)) this.#gone(id);
      else this.#pending.set(id, from);
    }
    this.#awaitReady();
    this.#advance();
  }

  /**
   * A source that is not ready for an object says nothing yet (no frame, not even `sync-gone`): the device keeps it loading. Once
   * it is, the guard is asked with the grants of that moment. A drop, a close or a new ask for the object ends the wait.
   */
  #awaitReady(): void {
    for (const [id, { source }] of this.#waiting) {
      if (this.#asked.has(id)) continue;
      if (this.#asked.size >= SYNC_MAX_OBJECTS) return;
      this.#asked.add(id);
      const ready = new Promise<void>(resolve => resolve(source.ready?.(id))).catch(() => undefined);
      void ready.then(() => {
        this.#asked.delete(id);
        if (this.#closed) return;
        const wait = this.#waiting.get(id);
        if (wait?.source === source) {
          this.#waiting.delete(id);
          if (this.#allowed(source, id)) this.#pending.set(id, wait.from);
          else this.#gone(id);
        }
        this.#awaitReady();
        this.#advance();
      });
    }
  }

  close(): void {
    this.#closed = true;
    this.#cancelRechecks?.();
    this.#cancelRechecks = undefined;
    this.#cancelDrain?.();
    this.#cancelDrain = undefined;
    for (const feed of this.#feeds.values()) feed.stop();
    this.#feeds.clear();
    this.#told.clear();
    this.#pending.clear();
    this.#waiting.clear();
    this.#asked.clear();
    this.#queue.length = 0;
    this.#queued = 0;
  }

  /** An object nobody serves, or one this caller may not see: told once, in the same words either way. */
  #gone(id: string): void {
    this.#enqueue({ feed: undefined, source: undefined, frame: smallFrame({ t: 'sync-gone', object: id }) });
  }

  #drop(id: string): void {
    this.#waiting.delete(id);
    this.#pending.delete(id);
    const feed = this.#feeds.get(id);
    feed?.stop();
    if (feed !== undefined) this.#ended(feed);
  }

  #allowed(source: SyncSource, id: string): boolean {
    try {
      return source.allows(id, this.request);
    } catch {
      return false;
    }
  }

  /** Pump what is queued, and start the next object's catch-up while the queue has room for one; until nothing moves. */
  #advance(): void {
    if (this.#advancing) return;
    this.#advancing = true;
    try {
      for (;;) {
        this.#pump();
        const next = this.#pending.entries().next();
        if (this.#closed || next.done || this.#queued > SYNC_PACE_BYTES) return;
        this.#pending.delete(next.value[0]);
        this.#start(next.value[0], next.value[1]);
      }
    } finally {
      this.#advancing = false;
    }
  }

  #start(id: string, from: SyncVersion | 'none'): void {
    const source = new SyncRegistry(this.sources.sources()).sourceOf(id);
    if (source === undefined || !this.#allowed(source, id)) {
      this.#gone(id);
      return;
    }
    const feed: ObjectFeed = new ObjectFeed(
      id,
      source,
      (frame, guarded) => this.#enqueue({ feed: guarded ? feed : undefined, source, frame }),
      () => this.#ended(feed),
    );
    this.#feeds.set(id, feed);
    // Too many objects to remember them all: for one it does not know it says everything by itself, whatever the version.
    const unknown = this.#told.size >= SYNC_MAX_TOLD ? { epoch: -1, seq: 0 } : undefined;
    feed.start(from, this.#told.get(id) ?? unknown);
  }

  /** A feed that ended itself (or was ended by a denial) is no longer followed, so it no longer counts. */
  #ended(feed: ObjectFeed): void {
    if (this.#feeds.get(feed.id) !== feed) return;
    this.#feeds.delete(feed.id);
    if (feed.told !== undefined && (this.#told.has(feed.id) || this.#told.size < SYNC_MAX_TOLD))
      this.#told.set(feed.id, feed.told);
  }

  /**
   * A frame of this feed was denied as it left (it was NOT sent): that object, and only it, ends with `sync-gone`; its
   * other queued frames are dropped and the rest of the stream goes on.
   */
  #denied(feed: ObjectFeed): void {
    if (this.#feeds.get(feed.id) === feed) feed.end();
  }

  #enqueue(outgoing: Outgoing): void {
    if (this.#closed) return;
    this.#queue.push(outgoing);
    this.#queued += outgoing.frame.bytes;
    this.#pump();
    if (this.#queued > SYNC_MAX_QUEUE_BYTES) this.#end(SYNC_CLOSES.slowReader);
  }

  /** Write queued frames while the downstream can take them; wait for it to drain when it cannot. */
  #pump(): void {
    while (!this.#closed) {
      const outgoing = this.#queue[0];
      if (outgoing === undefined) return;
      const { feed } = outgoing;
      if (feed !== undefined && this.#feeds.get(feed.id) !== feed) {
        // Its object was dropped, denied or ended since: what it showed is not shown any more.
        this.#take(outgoing);
        continue;
      }
      const buffered = this.downstream.bufferedBytes();
      if (this.#drained !== undefined && buffered > 0 && buffered + outgoing.frame.bytes > SYNC_PACE_BYTES) {
        this.#cancelDrain ??= this.#drained(() => {
          this.#cancelDrain = undefined;
          this.#advance();
        });
        return;
      }
      this.#take(outgoing);
      this.#write(outgoing);
      if (this.downstream.bufferedBytes() > SYNC_MAX_BUFFER_BYTES) this.#end(SYNC_CLOSES.slowReader);
    }
  }

  #take(outgoing: Outgoing): void {
    this.#queue.shift();
    this.#queued -= outgoing.frame.bytes;
  }

  /** The final authorization is the transport's, asked just before the write: a denied frame's bytes are never sent. */
  #write({ feed, source, frame }: Outgoing): void {
    if (feed === undefined || source === undefined) {
      this.downstream.send(frame.text);
      return;
    }
    const id = feed.id;
    this.downstream.send(
      frame.text,
      () => this.#feeds.get(id) === feed && this.#allowed(source, id),
      () => this.#denied(feed),
    );
  }

  #recheck(): void {
    if (this.#closed) return;
    const registry = new SyncRegistry(this.sources.sources());
    for (const id of [...this.#pending.keys()]) {
      const source = registry.sourceOf(id);
      if (source !== undefined && this.#allowed(source, id)) continue;
      this.#pending.delete(id);
      this.#gone(id);
    }
    for (const [id, feed] of [...this.#feeds]) {
      const source = registry.sourceOf(id);
      if (source !== undefined && this.#allowed(source, id)) continue;
      feed.end();
    }
    this.#advance();
  }

  #end(why: { readonly code: number; readonly reason: string }): void {
    this.close();
    this.downstream.close(why.code, why.reason);
  }
}

/** The accept for `GET /v1/sync`. */
export function syncAccept(sources: SyncSources): SocketAccept {
  return async call => {
    const attachment: SocketAttachment = async downstream => new SyncHandler(sources, call.request, downstream);
    return attachment;
  };
}
