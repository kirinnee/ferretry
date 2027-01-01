import type { Cancel } from '@ferretry/kernel/contract';
import {
  type ByteLink,
  LINK_CLOSES,
  MAX_LIVE_WORKERS,
  type Hello,
  type LaneName,
  type RemoteWorker,
} from '../../contract/index.ts';

/** How a link is ended from outside it (a revoke, a newer link): a close code and its one sentence. */
export interface LinkClose {
  readonly code: number;
  readonly reason: string;
}

/** What the registry holds for one live worker: who it is, what it said, and the two ways to reach it. */
export interface LiveWorker {
  /** The worker's device id: the identity the session proved, never anything the hello said. */
  readonly id: string;
  readonly name: string;
  readonly capabilities: Hello['capabilities'];
  readonly counts?: Hello['counts'];
  /** What it said about commands, when it was started to take them. Not in {@link WorkerRegistry.list}: that is every page's list. */
  readonly commands?: Hello['commands'];
  /** Whether the KERNEL says this link came through the relay. */
  readonly relay: boolean;
  readonly linkedAt: string;
  /** The bytes of this worker's process bus, as a byte link over the stream's `data` frames. */
  readonly bytes: ByteLink;
  /** One lane of that stream: the byte stream a plugin's own wire rides (contract/lanes.ts). */
  readonly lane: (name: LaneName) => ByteLink;
  /** Ends the link now. */
  end(close: LinkClose): void;
}

export type Admission =
  | { readonly ok: true; readonly worker: LiveWorker; readonly release: () => void }
  | { readonly ok: false; readonly close: LinkClose };

/**
 * The workers whose links are up right now, by device id. Memory only: a link that is down is not listed, and a
 * restart starts empty (each worker redials).
 *
 * ONE LINK PER WORKER: a worker that links again (its old socket died without telling us) replaces the older link, so
 * a reconnect is never refused by its own ghost. A NEW worker past `MAX_LIVE_WORKERS` is refused; one already linked
 * is never turned away by the cap.
 */
export class WorkerRegistry {
  readonly #live = new Map<string, LiveWorker>();
  readonly #linked = new Set<(worker: LiveWorker) => void>();

  constructor(private readonly max: number = MAX_LIVE_WORKERS) {}

  /**
   * Registers a worker whose hello was accepted. `welcome` runs once the entry exists and BEFORE any listener hears of
   * it, so the worker is told it is welcome before the first bus frame can be asked of it.
   */
  admit(worker: LiveWorker, welcome: () => void): Admission {
    // A name that equals ANOTHER live worker's id is that worker's identity said aloud: refused, whatever shape the id has.
    for (const other of this.#live.values())
      if (other.id !== worker.id && other.id === worker.name) return { ok: false, close: LINK_CLOSES.nameIsAnId };
    const older = this.#live.get(worker.id);
    if (older === undefined && this.#live.size >= this.max) return { ok: false, close: LINK_CLOSES.full };
    this.#live.set(worker.id, worker);
    older?.end(LINK_CLOSES.replaced);
    welcome();
    for (const listener of [...this.#linked]) {
      try {
        listener(worker);
      } catch {
        // One listener failing must not leave the worker half-announced to the rest.
      }
    }
    return {
      ok: true,
      worker,
      // Only the entry this link made: a replaced link's late release must not remove its successor.
      release: () => {
        if (this.#live.get(worker.id) === worker) this.#live.delete(worker.id);
      },
    };
  }

  /** The owner's list, in the order the links came up. */
  list(): readonly RemoteWorker[] {
    return [...this.#live.values()].map(worker => ({
      id: worker.id,
      name: worker.name,
      capabilities: [...worker.capabilities],
      ...(worker.counts === undefined ? {} : { counts: { ...worker.counts } }),
      linkedAt: worker.linkedAt,
    }));
  }

  /** Every live worker with its link, in the order the links came up. */
  live(): readonly LiveWorker[] {
    return [...this.#live.values()];
  }

  /** A worker's link, when it is up. */
  get(id: string): LiveWorker | undefined {
    return this.#live.get(id);
  }

  /** Ends one worker's link (revoked, expired). True when it had one. */
  end(id: string, close: LinkClose): boolean {
    const worker = this.#live.get(id);
    if (worker === undefined) return false;
    this.#live.delete(id);
    worker.end(close);
    return true;
  }

  /** Told of every worker that links, synchronously, before the link reads its next frame (its bus listeners attach here). */
  onLinked(listener: (worker: LiveWorker) => void): Cancel {
    this.#linked.add(listener);
    return () => this.#linked.delete(listener);
  }
}
