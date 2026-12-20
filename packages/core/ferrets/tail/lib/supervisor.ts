/**
 * THE TAIL SUPERVISOR's wiring (FT-7b): what the daemon does when the Tail host comes up, goes away and comes back.
 *
 * The kernel's `HostedSupervisor` owns the process: it starts it in its slice, judges its hello, counts crashes and restarts
 * it after a backoff, WAITING FOR THE OLD ONE TO EXIT first (S4: a new Tail host started while the old one was still being
 * torn down died on a locked database). This only listens to its state:
 *
 *   - `up`: link the mirror (resume by version), then attach every ferret the roster names.
 *   - anything else: unlink. What was mirrored stays readable; nothing is asked of a host that is not there.
 *
 * Link changes and roster changes run ONE AT A TIME, in the order they happened, so a return that arrives while the roster is
 * being applied can never interleave with it.
 */
import type { BusPeer, ProcessState } from '@ferretry/kernel/contract/bus';
import type { Cancel } from '@ferretry/kernel/contract';
import type { TailsApi } from './api.ts';
import type { TailMirror } from './mirror.ts';

/** One ferret the host should tail. */
export interface RosterItem {
  readonly ferretId: string;
  readonly harness: string;
  readonly file: string;
}

/** Which ferrets have a tail and which file each one writes: the daemon's answer, however it reads its registry. */
interface TailRoster {
  list(): readonly RosterItem[];
  /** The list changed (a ferret started, stopped, or moved to another transcript file). */
  onChange(listener: () => void): Cancel;
}

export interface TailSupervisorDeps {
  readonly mirror: TailMirror;
  readonly roster: TailRoster;
  /** The host end of the bus to the process that is up now (`HostedSupervisor.peer`). */
  readonly peer: () => BusPeer<TailsApi>;
}

export interface TailSupervisor {
  /** Give this to `SupervisorOptions.onState`. */
  onState(state: ProcessState): void;
  /** Resolves when every change heard so far has been applied. */
  settled(): Promise<void>;
  stop(): void;
}

export function createTailSupervisor(deps: TailSupervisorDeps): TailSupervisor {
  /** The mirror's desired set, kept even while the host is down. The mirror replays it on each link. */
  const told = new Map<string, string>();
  let stopped = false;
  let chain: Promise<void> = Promise.resolve();
  const then = (work: () => Promise<void>): void => {
    chain = chain.then(() => (stopped ? undefined : work())).catch(() => undefined);
  };

  const reconcile = async (): Promise<void> => {
    const wanted = new Map(deps.roster.list().map(item => [item.ferretId, item]));
    for (const ferret of [...told.keys()].filter(held => !wanted.has(held))) {
      if (stopped) return;
      told.delete(ferret);
      await deps.mirror.detach(ferret);
    }
    for (const item of wanted.values()) {
      if (stopped) return;
      const signature = `${item.harness}\0${item.file}`;
      if (told.get(item.ferretId) === signature) continue;
      // Marked first: a change heard while this runs is applied after it, never in the middle of it.
      told.set(item.ferretId, signature);
      await deps.mirror.attach(item.ferretId, item.harness, item.file);
    }
  };

  const stopListening = deps.roster.onChange(() => then(reconcile));
  return {
    onState: state =>
      then(async () => {
        if (state !== 'up') {
          deps.mirror.unlink();
          return;
        }
        // Whole or not, the link is up: a ferret the roster names is attached either way, and one that could not be caught up, or
        // that the host did not take, is tried again by the mirror itself (it remembers the attachment).
        await reconcile();
        if (stopped) return;
        await deps.mirror.link(deps.peer());
      }),
    settled: () => chain,
    stop: () => {
      stopped = true;
      stopListening();
      deps.mirror.unlink();
      told.clear();
    },
  };
}
