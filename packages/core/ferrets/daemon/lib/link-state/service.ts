/**
 * WHEN A LINK DROPS (FT-10, H18): what the daemon does about a Tail host it cannot reach.
 *
 *  - The ferret row says so: {@link LinkChip} is `unreachable` since the instant the link went down, with how many sends wait.
 *  - A new send is held `prepared` and NEVER handed while the link is down. It is handed once, in the order it was held, when
 *    the link returns. Taken out of the queue BEFORE it is handed and never put back, so a return that flaps can only ever
 *    send it once; a hand-over that fails is the ledger's to settle (`unknown`), not ours to retry.
 *  - Attempts that were open when the link dropped become `unknown`; on return they settle by the harness's own evidence (S-6)
 *    BEFORE any held send is released, so a held attempt the settling shows moot is dropped, not sent.
 *  - Approvals pending in the host's log are raised again on return, and the mirror resumes by version (a new boot makes
 *    every register stale).
 *  - A host holds at most {@link HELD_SENDS_MAX} sends: a full hold REFUSES the next one with its reason (nothing left, so the
 *    ledger settles it `refused`) instead of growing without end behind a machine that never returns.
 *  - A held send whose "is it still wanted?" lookup failed gets ONE more look after {@link WANTED_RETRY_MS}; if that fails too
 *    it stays held until the next send or return looks again, with no timer left running.
 *  - A revoked host is forgotten: every held send is settled `refused` and dropped, its chip goes, and it is handed nothing more.
 *  - While the link is down the host works alone (agents run, its log grows, MCP calls stay local): nothing here asks it to stop.
 *
 * The hold is memory only. The `prepared` row is the durable record: after a daemon restart the ledger offers each prepared
 * attempt again through `deliver`, which holds it again while the link is down.
 */
import type { Cancel, Clock } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import type {
  DeliverRequest,
  FerretId,
  HandOutcome,
  HeldSend,
  HostReturn,
  LinkChip,
  LinkStatePort,
  TailHostId,
} from '../../../contract/index.ts';
import type { ApprovalRaising, AttemptSettling, HandToHost, MirrorResuming } from './ports.ts';
import { createLinkTable } from './table.ts';

/** The most sends one host's hold keeps. */
export const HELD_SENDS_MAX = 256;
/** How long a failed "still wanted?" lookup waits for its one retry. */
export const WANTED_RETRY_MS = 5_000;

export interface LinkStateDeps {
  readonly clock: Pick<Clock, 'now' | 'after'>;
  readonly hand: HandToHost;
  readonly attempts: AttemptSettling;
  readonly approvals: ApprovalRaising;
  readonly mirror: MirrorResuming;
  /** A line for the operator's log: a neighbour that failed, a hand-over that failed. */
  readonly say?: (line: string) => void;
}

export interface LinkState extends LinkStatePort {
  /** A host's link is up (first time or again); `back` is what it said on hello. Resolves when the return is settled and the held sends are handed. */
  linkUp(host: TailHostId, back: HostReturn): Promise<void>;
  /** A host's link is down. Resolves when the open attempts are marked. */
  linkDown(host: TailHostId): Promise<void>;
}

interface HostEntry {
  held: HeldSend[];
  /** The boot the host last said, to know a new one. */
  boot?: string;
  /** Returns being settled now: sends made meanwhile queue behind the held ones, so order is kept. */
  returning: number;
  draining?: Promise<void>;
  /** The one retry of a failed "still wanted?" lookup, while it waits. */
  retry?: Cancel;
  /** Whether the retry was already used for this failure: a second failure leaves the send held with no timer. */
  retried: boolean;
}

const sameAttempt = (a: DeliverRequest, b: DeliverRequest): boolean =>
  a.sendId === b.sendId && a.attempt.n === b.attempt.n;
const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export function createLinkState(deps: LinkStateDeps): LinkState {
  const table = createLinkTable({ clock: deps.clock });
  const hosts = new Map<TailHostId, HostEntry>();
  /** Hosts that were revoked: a send for one is refused, never held. A host that links again is not forgotten any more. */
  const forgotten = new Set<TailHostId>();
  const say = deps.say ?? (() => undefined);

  const entry = (host: TailHostId): HostEntry => {
    let found = hosts.get(host);
    if (found === undefined) {
      found = { held: [], returning: 0, retried: false };
      hosts.set(host, found);
    }
    return found;
  };

  /** Runs one neighbour's part of a return or a drop; a neighbour that fails is said and never stops the rest. */
  const guarded = async (what: string, host: TailHostId, work: () => Promise<void>): Promise<void> => {
    try {
      await work();
    } catch (error) {
      say(`link-state: ${what} for host ${host} failed: ${reasonOf(error)}`);
    }
  };

  const run = async (host: TailHostId, own: HostEntry): Promise<void> => {
    while (table.reach(host).state === 'up' && own.held.length > 0) {
      const next = own.held[0]!;
      let wanted: boolean;
      try {
        wanted = await deps.attempts.wanted(next.request);
      } catch (error) {
        // Not knowing is not a reason to send: it stays held. One more look after a pause; after that the next send or
        // return looks again.
        say(`link-state: could not tell whether held send ${next.request.sendId} is still wanted: ${reasonOf(error)}`);
        if (!own.retried) {
          own.retried = true;
          own.retry = deps.clock.after(milliseconds(WANTED_RETRY_MS), () => {
            own.retry = undefined;
            void drain(host);
          });
        }
        return;
      }
      own.retried = false;
      // The link may have dropped while the ledger answered: then nothing is handed, and the send stays held.
      if (table.reach(host).state !== 'up') return;
      own.held.shift();
      if (!wanted) continue;
      try {
        await deps.hand(host, next.ferretId, next.request);
      } catch (error) {
        const reason = reasonOf(error);
        say(`link-state: handing held send ${next.request.sendId} to host ${host} failed: ${reason}`);
        await guarded('settling a failed hand-over', host, () => deps.attempts.failed(next.request, reason));
      }
    }
  };

  /** One drain per host at a time; asking while one runs joins it. */
  const drain = (host: TailHostId): Promise<void> => {
    const own = entry(host);
    own.draining ??= run(host, own).finally(() => {
      own.draining = undefined;
    });
    return own.draining;
  };

  const hold = (host: TailHostId, ferretId: FerretId, request: DeliverRequest): HandOutcome => {
    const own = entry(host);
    const already = own.held.find(item => sameAttempt(item.request, request));
    if (already !== undefined) return { outcome: 'held', since: already.heldAt };
    if (own.held.length >= HELD_SENDS_MAX)
      return { outcome: 'refused', reason: `the ${own.held.length} sends held for this machine are the most it keeps` };
    const heldAt = deps.clock.now();
    own.held.push({ host, ferretId, request, heldAt });
    // A link that is up with nothing returning is only holding because an earlier drain stopped: look again.
    if (table.reach(host).state === 'up' && own.returning === 0) void drain(host);
    return { outcome: 'held', since: heldAt };
  };

  return {
    reach: host => table.reach(host),
    chip: (host): LinkChip => {
      if (host === undefined || forgotten.has(host)) return { show: 'none' };
      const link = table.reach(host);
      if (link.state === 'up') return { show: 'none' };
      return { show: 'unreachable', since: link.since, held: entry(host).held.length };
    },
    deliver: async (host, ferretId, request) => {
      if (forgotten.has(host)) return { outcome: 'refused', reason: 'that machine was removed' };
      const own = entry(host);
      if (table.reach(host).state === 'up' && own.returning === 0 && own.held.length === 0) {
        await deps.hand(host, ferretId, request);
        return { outcome: 'handed' };
      }
      return hold(host, ferretId, request);
    },
    held: host =>
      host === undefined ? [...hosts.values()].flatMap(own => own.held) : [...(hosts.get(host)?.held ?? [])],
    onChange: listener => table.onChange(listener),
    linkDown: async host => {
      if (!table.set(host, 'down')) return;
      await guarded('marking open attempts unknown', host, () => deps.attempts.dropped(host));
    },
    forget: async host => {
      forgotten.add(host);
      const own = hosts.get(host);
      hosts.delete(host);
      table.forget(host);
      if (own === undefined) return;
      own.retry?.();
      own.retry = undefined;
      for (const item of own.held.splice(0))
        await guarded('settling a send held for a removed machine', host, () =>
          deps.attempts.refused(item.request, 'that machine was removed'),
        );
    },
    linkUp: async (host, back) => {
      forgotten.delete(host);
      const own = entry(host);
      const bootChanged = own.boot !== back.boot;
      own.boot = back.boot;
      own.returning += 1;
      table.set(host, 'up');
      try {
        await guarded('settling open attempts', host, () => deps.attempts.returned(host, back));
        await guarded('raising approvals again', host, () => deps.approvals.raiseAgain(host));
        await guarded('resuming the mirror', host, () => deps.mirror.resume(host, back, bootChanged));
      } finally {
        own.returning -= 1;
      }
      if (own.returning === 0) await drain(host);
    },
  };
}
