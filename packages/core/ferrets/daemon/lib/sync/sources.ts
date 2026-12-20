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
  /** Runs a function soon, once the changes of this moment have all been told (a timer); refreshes ride it. */
  readonly defer: (run: () => void) => void;
}

/**
 * Fleet rows, one ferret's status, as Device Sync objects (`fleet:rows`, `ferret:<id>`): a device follows them over one
 * stream instead of re-reading lists, and a resume costs only what changed.
 *
 * The registry says WHEN a ferret changed ({@link FerretSyncSources.changed}); the summary it holds says WHAT. Changes are
 * told once per moment (`defer`), however many a burst makes. An object nobody has read costs nothing; once read it is read
 * again at each such moment until the engine forgets it.
 */
export class FerretSyncSources {
  readonly #objects: VersionedObjects;
  readonly #dirty = new Set<string>();
  #queued = false;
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
    this.deps.defer(() => this.#flush());
  }

  #flush(): void {
    this.#queued = false;
    const ferrets = [...this.#dirty];
    this.#dirty.clear();
    const hadMore = this.#fleetMore;
    this.#objects.refresh(FLEET_OBJECT);
    // The page is the only thing that says rows were left out, and only a reset carries it: tell every follower when it flips.
    if (this.#fleetMore !== hadMore) this.#objects.resync(FLEET_OBJECT);
    for (const ferret of ferrets) this.#objects.refresh(ferretObject(ferret));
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
      // An object that is not there answers no, so a caller cannot tell "absent" from "not yours".
      allows: (object: string, request: ApiRequest): boolean => deviceAudience(request) && this.#exists(object),
      head: (object: string): SyncVersion | undefined => objects.head(object),
      since: (object: string, from: SyncVersion, limit: number): readonly SyncRecord[] | undefined =>
        objects.since(object, from, limit),
      snapshot: (object: string, maxBytes: number) => {
        const snapshot = objects.snapshot(object, maxBytes);
        // The fleet document is a window, so it fits any page whole and the engine cannot tell that ferrets were left out.
        return snapshot !== undefined && object === FLEET_OBJECT ? { ...snapshot, more: this.#fleetMore } : snapshot;
      },
      follow: (object: string, listener: (record: SyncRecord) => void): (() => void) =>
        objects.follow(object, listener),
    };
  }
}
