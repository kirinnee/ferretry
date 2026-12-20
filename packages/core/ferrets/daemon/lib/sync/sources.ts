import type { ApiRequest, SyncRecord, SyncSource, SyncVersion } from '@ferretry/kernel/contract';
import { deviceAudience, VersionedObjects } from '@ferretry/kernel/contract';
import type { JsonValue } from '@ferretry/std';
import type { FerretSummary } from '../../../contract/index.ts';
import { FLEET_OBJECT, ferretObject, ferretOfObject, ferretStatus, fleetWindow } from './projection.ts';

/** What the fleet sources read of the daemon: each is asked again at every use. */
export interface FerretSyncDeps {
  /** The live ferrets (not the ones the archive took out of the live set), oldest first. */
  readonly live: () => readonly FerretSummary[];
  /** One live ferret's summary, or `undefined` when it does not exist or left the live set. */
  readonly summary: (ferret: string) => FerretSummary | undefined;
  /** The epoch of every version: the data's, new each time the daemon rebuilds its history from the records. */
  readonly epoch: number;
  /** Runs a function after `ms` (a timer; {@link FERRET_BATCH_MS} when none is said); refreshes ride it. */
  readonly defer: (run: () => void, ms?: number) => void;
  /** The clock the fleet object's rate is kept by (epoch ms). */
  readonly now: () => number;
  /** Resolves once the first read of what the objects depend on is in; the kernel asks nothing of them before. Never rejects. */
  readonly ready?: () => Promise<void>;
}

/** The changes of one moment are told together after this long. */
export const FERRET_BATCH_MS = 25;
/**
 * The fleet object is one document for every follower, so at most four batches a second go out: the first change is told at
 * the usual moment, and the changes that follow within this long wait and go together. One ferret's own object keeps the short
 * moment. A list does not show the difference; a phone gets a tenth of the traffic of a busy fleet.
 */
export const FLEET_BATCH_MS = 250;

/**
 * Fleet rows, one ferret's status, as Device Sync objects (`fleet:rows`, `ferret:<id>`): a device follows them over one
 * stream instead of re-reading lists, and a resume costs only what changed.
 *
 * The registry says WHEN a ferret changed ({@link FerretSyncSources.changed}); the summary it holds says WHAT. Changes are
 * told once per moment (`defer`), however many a burst makes. An object nobody has read costs nothing; once read it is read
 * again at each such moment until the engine forgets it. WHILE NOBODY FOLLOWS an object nothing is rebuilt for it: it is only
 * marked stale, and the next device to ask for it (head, resume, snapshot or follow) finds it read once, fresh.
 */
export class FerretSyncSources {
  readonly #objects: VersionedObjects;
  readonly #dirty = new Set<string>();
  #queued = false;
  /** A later fleet batch waits for its time. */
  #fleetQueued = false;
  /** When the fleet object was last told (epoch ms). */
  #fleetAt = Number.NEGATIVE_INFINITY;
  /** Open follows per object. */
  readonly #followers = new Map<string, number>();
  /** Objects that changed while nobody followed them: read again when somebody asks. */
  readonly #stale = new Set<string>();
  /** Whether the fleet document, as last read, leaves ferrets out. */
  #fleetMore = false;

  /** One source per kind; the `sync.objects` hook contributes both. */
  readonly fleet: SyncSource;
  readonly ferret: SyncSource;

  constructor(private readonly deps: FerretSyncDeps) {
    this.#objects = new VersionedObjects(id => this.#read(id), { epoch: deps.epoch });
    this.fleet = this.#source('fleet');
    this.ferret = this.#source('ferret');
  }

  /** A ferret was added, changed or went away. */
  changed(ferret: string): void {
    this.#dirty.add(ferret);
    if (this.#queued) return;
    this.#queued = true;
    this.deps.defer(() => this.#flush(), FERRET_BATCH_MS);
  }

  #now(): number {
    return this.deps.now();
  }

  #flush(): void {
    this.#queued = false;
    const ferrets = [...this.#dirty];
    this.#dirty.clear();
    this.#tell(ferrets.map(ferretObject));
    this.#fleetDue();
  }

  /** The fleet object goes out now when it has been quiet for the batch time; else once, when that time is up (it reads everything then). */
  #fleetDue(): void {
    if (this.#fleetQueued) return;
    const wait = this.#fleetAt + FLEET_BATCH_MS - this.#now();
    // A clock that jumped back leaves the last batch in the future: that is no wait at all, the change goes out now.
    if (wait <= 0 || wait > FLEET_BATCH_MS) {
      this.#fleetAt = this.#now();
      this.#tell([FLEET_OBJECT]);
      return;
    }
    this.#fleetQueued = true;
    this.deps.defer(() => {
      this.#fleetQueued = false;
      this.#fleetAt = this.#now();
      this.#tell([FLEET_OBJECT]);
    }, wait);
  }

  /** An object somebody follows is read again now; one nobody follows is only marked, and read once by the next to ask. */
  #tell(objects: readonly string[]): void {
    for (const object of objects) {
      if ((this.#followers.get(object) ?? 0) > 0) this.#refresh(object);
      else this.#stale.add(object);
    }
  }

  #refresh(object: string): void {
    this.#stale.delete(object);
    if (object !== FLEET_OBJECT) {
      this.#objects.refresh(object);
      return;
    }
    const hadMore = this.#fleetMore;
    this.#objects.refresh(FLEET_OBJECT);
    // The page is the only thing that says rows were left out, and only a reset carries it: tell every follower when it flips.
    if (this.#fleetMore !== hadMore) this.#objects.resync(FLEET_OBJECT);
  }

  /** An object nobody followed while it changed is read once now, before anyone is told anything of it. */
  #current(object: string): void {
    if (this.#stale.has(object)) this.#refresh(object);
  }

  #read(object: string): JsonValue | undefined {
    if (object === FLEET_OBJECT) {
      const window = fleetWindow(this.deps.live(), undefined, this.#fleetMore);
      this.#fleetMore = window.more;
      return window.document;
    }
    const ferret = ferretOfObject(object);
    const summary = ferret === undefined ? undefined : this.deps.summary(ferret);
    return summary === undefined ? undefined : ferretStatus(summary);
  }

  #exists(object: string): boolean {
    if (object === FLEET_OBJECT) return true;
    const ferret = ferretOfObject(object);
    return ferret !== undefined && this.deps.summary(ferret) !== undefined;
  }

  #source(kind: 'fleet' | 'ferret'): SyncSource {
    const objects = this.#objects;
    return {
      kind,
      ...(this.deps.ready === undefined ? {} : { ready: this.deps.ready }),
      // An object that is not there answers no, so a caller cannot tell "absent" from "not yours".
      allows: (object: string, request: ApiRequest): boolean => deviceAudience(request) && this.#exists(object),
      head: (object: string): SyncVersion | undefined => {
        this.#current(object);
        return objects.head(object);
      },
      since: (object: string, from: SyncVersion, limit: number): readonly SyncRecord[] | undefined => {
        this.#current(object);
        return objects.since(object, from, limit);
      },
      snapshot: (object: string, maxBytes: number) => {
        this.#current(object);
        const snapshot = objects.snapshot(object, maxBytes);
        // The fleet document is a window, so it fits any page whole and the engine cannot tell that ferrets were left out.
        return snapshot !== undefined && object === FLEET_OBJECT ? { ...snapshot, more: this.#fleetMore } : snapshot;
      },
      follow: (object: string, listener: (record: SyncRecord) => void): (() => void) => {
        this.#current(object);
        this.#followers.set(object, (this.#followers.get(object) ?? 0) + 1);
        const cancel = objects.follow(object, listener);
        let open = true;
        return () => {
          if (!open) return;
          open = false;
          cancel();
          const left = (this.#followers.get(object) ?? 1) - 1;
          // Nobody following keeps no count: the next to ask reads the object fresh, so the map does not grow with every ferret.
          if (left > 0) this.#followers.set(object, left);
          else this.#followers.delete(object);
        };
      },
    };
  }
}
