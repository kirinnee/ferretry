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
 * Link and roster changes schedule their wishes in order. Actual attachments and detaches run one at a time PER FERRET,
 * so an outgoing file that takes time to drain holds only its own ferret. Link catch-up is tracked independently too.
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
  /** What the file is, when it is not the harness's own transcript. */
  readonly format?: string;
  /** The session of the database `file` is, when it is one. */
  readonly session?: string;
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
  const lanes = new Map<string, Promise<void>>();
  const linking = new Set<Promise<void>>();
  let stopped = false;
  let chain: Promise<void> = Promise.resolve();
  const then = (work: () => void): void => {
    chain = chain.then(() => (stopped ? undefined : work())).catch(() => undefined);
  };

  const serial = (ferret: string, work: () => Promise<unknown>): void => {
    const run = async (): Promise<void> => {
      if (!stopped) await work();
    };
    // A new lane starts now: the mirror learns the desired file before a reconnect replays its set.
    const prior = lanes.get(ferret);
    const done = (prior === undefined ? run() : prior.then(run)).catch(() => undefined);
    lanes.set(ferret, done);
    void done.then(() => {
      if (lanes.get(ferret) === done) lanes.delete(ferret);
    });
  };

  const reconcile = (): void => {
    const wanted = new Map(deps.roster.list().map(item => [item.ferretId, item]));
    for (const ferret of [...told.keys()].filter(held => !wanted.has(held))) {
      if (stopped) return;
      told.delete(ferret);
      serial(ferret, () => deps.mirror.detach(ferret));
    }
    for (const item of wanted.values()) {
      if (stopped) return;
      const signature = `${item.harness}\0${item.file}\0${item.format ?? ''}\0${item.session ?? ''}`;
      if (told.get(item.ferretId) === signature) continue;
      // Marked first: a later wish queues behind this ferret's operation, independently of the other lanes.
      told.set(item.ferretId, signature);
      serial(item.ferretId, () =>
        deps.mirror.attach(item.ferretId, item.harness, item.file, { format: item.format, session: item.session }),
      );
    }
  };

  const stopListening = deps.roster.onChange(() => then(reconcile));
  return {
    onState: state =>
      then(() => {
        if (state !== 'up') {
          deps.mirror.unlink();
          return;
        }
        // Whole or not, the link is up: a ferret the roster names is attached either way, and one that could not be caught up, or
        // that the host did not take, is tried again by the mirror itself (it remembers the attachment).
        reconcile();
        if (stopped) return;
        const done = deps.mirror.link(deps.peer()).then(
          () => undefined,
          () => undefined,
        );
        linking.add(done);
        void done.then(() => linking.delete(done));
      }),
    settled: async () => {
      for (;;) {
        const heard = chain;
        await heard;
        await Promise.all([...lanes.values(), ...linking]);
        if (heard === chain && lanes.size === 0 && linking.size === 0) return;
      }
    },
    stop: () => {
      stopped = true;
      stopListening();
      deps.mirror.unlink();
      told.clear();
    },
  };
}
