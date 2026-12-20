import type { Clock } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import type { FerretId, FerretSummary } from '../../contract/index.ts';
import { pinMarker } from '../lib/agent-pins/view.ts';
import { FerretSyncSources } from '../lib/sync/sources.ts';
import { hiddenFromLiveList } from './archive.ts';

/** A burst of registry changes is one read of the objects, this long after the first. */
const COALESCE_MS = 25;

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
  readonly pinnedAt: () => Promise<ReadonlyMap<string, string>>;
  /** Told once when the pins cannot be read: the last good ones stay in force. */
  readonly warn: (message: string) => void;
}

/** The sources and the one change the registry does not carry: a pin (read the pins again, then say the ferret changed). */
export type PinnedFerretSyncSources = FerretSyncSources & { readonly pinChanged: (ferret: string) => void };

/**
 * Ferrets' Device Sync objects over the registry: the live ones only, the same set `GET /v1/ferrets` lists, each with the
 * owner's pin stamped by the same marker `withPinned` uses (one way to stamp, identity kept per summary and pin).
 *
 * THE PINS ARE READ AT THE FIRST USE, and no answer is ever EMPTY or ABSENT for want of them: a device that asks before they are in
 * gets every row as the registry holds it (a running ferret is never missing), and each ferret is told changed the moment they
 * arrive, so a pinned one gains its pin as one small change. (Answering nothing until then would confirm an empty fleet, or end
 * a ferret's object for good, and the list would believe it.) A pin that changes is read again BEFORE the ferret is told
 * changed; two quick ones end on the last; a read that fails keeps the last good pins and is said once.
 */
export function ferretSyncSources(wiring: FerretSyncWiring): PinnedFerretSyncSources {
  const live = (summary: FerretSummary): boolean => !hiddenFromLiveList(summary.state, wiring.isArchived(summary.id));
  const mark = pinMarker();
  let pins: ReadonlyMap<string, string> | undefined;
  let asked = 0;
  let current = 0;
  let warned = false;
  const waiting = new Set<string>();
  const stamped = (summary: FerretSummary): FerretSummary => mark(summary, pins ?? new Map()) as FerretSummary;
  const load = (ferret?: string): void => {
    if (ferret !== undefined) waiting.add(ferret);
    asked += 1;
    const mine = asked;
    void wiring.pinnedAt().then(
      next => settle(mine, next),
      () => {
        if (!warned) {
          warned = true;
          wiring.warn('the pins could not be read: Device Sync keeps the last good ones');
        }
        settle(mine, pins ?? new Map());
      },
    );
  };
  const settle = (mine: number, next: ReadonlyMap<string, string>): void => {
    // A read that began before the one that answered last is older news.
    if (mine < current) return;
    current = mine;
    pins = next;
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
    defer: run => void wiring.clock.after(milliseconds(COALESCE_MS), run),
  });
  return Object.assign(sources, { pinChanged: (ferret: string) => load(ferret) });
}

/** Ferrets' `sync.objects` contribution: the fleet rows and each ferret's status, for a device that follows them. */
export const ferretSyncObjects = (sources: FerretSyncSources) => () => [
  { id: 'fleet', order: 0, item: sources.fleet },
  { id: 'ferret', order: 1, item: sources.ferret },
];
