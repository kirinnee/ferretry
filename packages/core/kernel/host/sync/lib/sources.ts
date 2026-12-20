import type { ContributeHook, Contribution } from '../../../contract/define.ts';
import { SyncObjects, type SyncSource } from '../../../contract/sync.ts';
import type { SyncSources } from './socket.ts';

/** The events whose arrival means "who may see what" may have moved: every open socket asks its per-object guard again. */
const GUARD_MOVED: ReadonlySet<string> = new Set(['gate.policy-changed']);

/**
 * What `GET /v1/sync` reads, built from what the kernel already holds: the sources plugins contribute through the
 * `sync.objects` hook (read at each use, so a plugin turned off stops serving at once) and the event bus, on which a
 * grant change reaches every open socket as a recheck. With no hook engine nothing is contributed.
 */
export function syncSources(
  hooks: { contributions(hook: ContributeHook<string, SyncSource>): readonly Contribution<SyncSource>[] } | undefined,
  bus: { subscribe(listener: (name: string, payload: unknown) => void): () => void },
): SyncSources {
  return {
    sources: () => hooks?.contributions(SyncObjects).map(contribution => contribution.item) ?? [],
    rechecks: listener =>
      bus.subscribe(name => {
        if (GUARD_MOVED.has(name)) listener();
      }),
  };
}
