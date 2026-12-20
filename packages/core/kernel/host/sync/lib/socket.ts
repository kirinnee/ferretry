/**
 * `GET /v1/sync` (the kernel's own socket): Device Sync. A device sends `sync-subscribe` with the version it holds for
 * each object it follows; the daemon answers with the changes after it, one `sync-reset` page when it cannot, and a
 * `sync-idle` when the device is caught up (`docs/relay-protocol.md` §14).
 *
 * THE PER-OBJECT GUARD is the owning source's `allows`, asked at `sync-subscribe`, immediately before every frame is
 * written (the socket's `permit`), and again on every {@link SyncSources.rechecks} signal (a grant
 * change): an object the caller may no longer see ends with `sync-gone`. Nothing is compressed.
 */
import type { ApiRequest } from '../../../contract/http.ts';
import type { SyncSource } from '../../../contract/sync.ts';
import type {
  SocketAccept,
  SocketAttachment,
  SocketDownstream,
  SocketFrame,
  SocketHandler,
} from '../../../contract/socket.ts';
import { ObjectFeed } from './feed.ts';
import { parseClientFrame } from './frames.ts';
import { SYNC_CLOSES, SYNC_MAX_BUFFER_BYTES, SYNC_MAX_OBJECTS } from './limits.ts';
import { SyncRegistry } from './registry.ts';

export interface SyncSources {
  /** The sources every plugin contributes, read at each socket's arrival. */
  sources(): readonly SyncSource[];
  /** Called when a grant changed: every open socket asks its guard again. Returns the cancel. */
  rechecks?(listener: () => void): () => void;
}

class SyncHandler implements SocketHandler {
  readonly #feeds = new Map<string, ObjectFeed>();
  #cancelRechecks: (() => void) | undefined;
  #closed = false;

  constructor(
    private readonly sources: SyncSources,
    private readonly request: ApiRequest,
    private readonly downstream: SocketDownstream,
  ) {}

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
      if (this.#feeds.size >= SYNC_MAX_OBJECTS) {
        this.#end(SYNC_CLOSES.tooMany);
        return;
      }
      const source = registry.sourceOf(id);
      const feed = new ObjectFeed(id, source ?? REFUSING, (text, guarded) => this.#write(id, source, text, guarded));
      this.#feeds.set(id, feed);
      if (source === undefined || !this.#allowed(source, id)) feed.end();
      else feed.start(from);
      if (feed.ended) this.#feeds.delete(id);
      if (this.#closed) return;
    }
  }

  close(): void {
    this.#closed = true;
    this.#cancelRechecks?.();
    this.#cancelRechecks = undefined;
    for (const feed of this.#feeds.values()) feed.stop();
    this.#feeds.clear();
  }

  #drop(id: string): void {
    this.#feeds.get(id)?.stop();
    this.#feeds.delete(id);
  }

  #allowed(source: SyncSource, id: string): boolean {
    try {
      return source.allows(id, this.request);
    } catch {
      return false;
    }
  }

  #write(id: string, source: SyncSource | undefined, text: string, guarded: boolean): void {
    if (this.#closed) return;
    this.downstream.send(text, guarded ? () => source !== undefined && this.#allowed(source, id) : undefined);
    if (this.downstream.bufferedBytes() > SYNC_MAX_BUFFER_BYTES) this.#end(SYNC_CLOSES.slowReader);
  }

  #recheck(): void {
    if (this.#closed) return;
    const registry = new SyncRegistry(this.sources.sources());
    for (const [id, feed] of [...this.#feeds]) {
      const source = registry.sourceOf(id);
      if (source !== undefined && this.#allowed(source, id)) continue;
      feed.end();
      this.#feeds.delete(id);
    }
  }

  #end(why: { readonly code: number; readonly reason: string }): void {
    this.close();
    this.downstream.close(why.code, why.reason);
  }
}

/** What a feed with no source does: nothing is followed, and it answers `sync-gone` at once. */
const REFUSING: SyncSource = {
  kind: 'none',
  allows: () => false,
  head: () => undefined,
  since: () => undefined,
  snapshot: () => undefined,
  follow: () => () => undefined,
};

/** The accept for `GET /v1/sync`. */
export function syncAccept(sources: SyncSources): SocketAccept {
  return async call => {
    const attachment: SocketAttachment = async downstream => new SyncHandler(sources, call.request, downstream);
    return attachment;
  };
}
