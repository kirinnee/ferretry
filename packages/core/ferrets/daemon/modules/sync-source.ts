import type { Clock } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import type { FerretId, FerretSummary } from '../../contract/index.ts';
import { type FerretMarks, ferretMarker } from '../lib/agent-pins/view.ts';
import { FerretSyncSources } from '../lib/sync/sources.ts';
import { hiddenFromLiveList } from './archive.ts';

/** A burst of registry changes is one read of the objects, this long after the first. */
const COALESCE_MS = 25;

/** A first read of the pins that failed is tried again after this long, doubling up to the cap. */
const RETRY_FIRST_MS = 1_000;
const RETRY_CAP_MS = 15_000;

/** What the module reads of the daemon, each at every use. */
export interface FerretSyncWiring {
  readonly registry: {
    list(): readonly FerretSummary[];
    summary(ferret: FerretId): FerretSummary | undefined;
  };
  readonly isArchived: (ferret: string) => boolean;
  /** Its reading when the sources are built is the epoch: when the daemon began this history of its records. */
  readonly clock: Pick<Clock, 'nowMs' | 'after'>;
  /** The owner's pins (ferret id → when pinned), as `GET /v1/ferrets` stamps them. First asked when an object is first read. */
  readonly pinnedAt: () => Promise<FerretMarks['pinned']>;
  /** What a reader is told of each ferret's tags, as the same read stamps them. It never rejects: unreadable is none. */
  readonly tags: () => Promise<FerretMarks['tags']>;
  /** A ferret on a machine that cannot be reached carries its link chip, as `GET /v1/ferrets` stamps it; every other summary comes back as it is. */
  readonly linkMark: (summary: FerretSummary) => FerretSummary;
  /** Told once when the pins cannot be read: the last good ones stay in force. */
  readonly warn: (message: string) => void;
}

/** The sources and the one change the registry does not carry: a pin or a tag (read both again, then say the ferret changed). */
export type PinnedFerretSyncSources = FerretSyncSources & { readonly pinChanged: (ferret: string) => void };

/**
 * Ferrets' Device Sync objects over the registry: the live ones only, the same set `GET /v1/ferrets` lists, each with the
 * owner's pin and its tags stamped by the same marker `withPinned` uses (one way to stamp, identity kept per summary and mark).
 * What is said of the pins below holds for the tags: they are read together.
 *
 * THE PINS ARE READ AT THE FIRST USE, and the kernel asks nothing of these objects until they are in (`ready`): not an empty
 * fleet, not a ferret that is "gone", so the first row a device gets after a start never says "not pinned" for a ferret that is.
 * A first read that fails is tried again (1 s, doubling to 15 s) and said once; the device sees the object loading until then. A pin that changes is read again BEFORE the ferret is told
 * changed; two quick ones end on the last; a read that fails keeps the last good pins and is said once.
 */
export function ferretSyncSources(wiring: FerretSyncWiring): PinnedFerretSyncSources {
  const live = (summary: FerretSummary): boolean => !hiddenFromLiveList(summary.state, wiring.isArchived(summary.id));
  const mark = ferretMarker();
  let pins: FerretMarks | undefined;
  let asked = 0;
  let current = 0;
  let warned = false;
  const waiting = new Set<string>();
  /** Resolved the first time the pins are in: the kernel asks nothing of these objects before it. It never rejects. */
  let firstIn: () => void = () => undefined;
  const first = new Promise<void>(resolve => {
    firstIn = resolve;
  });
  let retryAfter = RETRY_FIRST_MS;
  const stamped = (summary: FerretSummary): FerretSummary =>
    wiring.linkMark(pins === undefined ? summary : (mark(summary, pins) as FerretSummary));
  const load = (ferret?: string): void => {
    if (ferret !== undefined) waiting.add(ferret);
    asked += 1;
    const mine = asked;
    void Promise.all([wiring.pinnedAt(), wiring.tags()]).then(
      ([pinned, tags]) => settle(mine, { pinned, tags }),
      () => {
        if (pins === undefined) {
          // Never read yet: nothing is answered (the kernel waits on `ready`), and it is tried again, not settled on none.
          if (!warned) {
            warned = true;
            wiring.warn('the pins could not be read yet: Device Sync waits and tries again');
          }
          const wait = retryAfter;
          retryAfter = Math.min(retryAfter * 2, RETRY_CAP_MS);
          wiring.clock.after(milliseconds(wait), () => load());
          return;
        }
        if (!warned) {
          warned = true;
          wiring.warn('the pins could not be read: Device Sync keeps the last good ones');
        }
        settle(mine, pins);
      },
    );
  };
  const settle = (mine: number, next: FerretMarks): void => {
    // A read that began before the one that answered last is older news.
    if (mine < current) return;
    current = mine;
    pins = next;
    firstIn();
    const told = ferretsToTell();
    for (const ferret of told) sources.changed(ferret);
  };
  const ferretsToTell = (): readonly string[] => {
    const told = [...new Set([...waiting, ...wiring.registry.list().map(summary => summary.id)])];
    waiting.clear();
    return told;
  };
  /** The first read of the pins begins at the first use (the wiring is not all there while the daemon is being built). */
  const ensureLoading = (): void => {
    if (asked === 0) load();
  };
  const sources = new FerretSyncSources({
    live: () => {
      ensureLoading();
      return wiring.registry.list().filter(live).map(stamped);
    },
    summary: ferret => {
      ensureLoading();
      const found = wiring.registry.summary(ferret as FerretId);
      return found !== undefined && live(found) ? stamped(found) : undefined;
    },
    epoch: wiring.clock.nowMs(),
    defer: (run, ms) => void wiring.clock.after(milliseconds(ms ?? COALESCE_MS), run),
    now: () => wiring.clock.nowMs(),
    ready: () => {
      ensureLoading();
      return first;
    },
  });
  return Object.assign(sources, { pinChanged: (ferret: string) => load(ferret) });
}

/** Ferrets' `sync.objects` contribution: the fleet rows and each ferret's status, for a device that follows them. */
export const ferretSyncObjects = (sources: FerretSyncSources) => () => [
  { id: 'fleet', order: 0, item: sources.fleet },
  { id: 'ferret', order: 1, item: sources.ferret },
];
