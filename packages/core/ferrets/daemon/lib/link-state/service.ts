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
 *  - While the link is down the host works alone (agents run, its log grows, MCP calls stay local): nothing here asks it to stop.
 *
 * The hold is memory only. The `prepared` row is the durable record: after a daemon restart the ledger offers each prepared
 * attempt again through `deliver`, which holds it again while the link is down.
 */
import type { Clock } from '@ferretry/kernel/contract';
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

export interface LinkStateDeps {
  readonly clock: Pick<Clock, 'now'>;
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
}

const sameAttempt = (a: DeliverRequest, b: DeliverRequest): boolean =>
  a.sendId === b.sendId && a.attempt.n === b.attempt.n;
const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export function createLinkState(deps: LinkStateDeps): LinkState {
  const table = createLinkTable({ clock: deps.clock });
  const hosts = new Map<TailHostId, HostEntry>();
  const say = deps.say ?? (() => undefined);

  const entry = (host: TailHostId): HostEntry => {
    let found = hosts.get(host);
    if (found === undefined) {
      found = { held: [], returning: 0 };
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
        // Not knowing is not a reason to send: it stays held and the next return or send looks again.
        say(`link-state: could not tell whether held send ${next.request.sendId} is still wanted: ${reasonOf(error)}`);
        return;
      }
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
    const heldAt = deps.clock.now();
    own.held.push({ host, ferretId, request, heldAt });
    // A link that is up with nothing returning is only holding because an earlier drain stopped: look again.
    if (table.reach(host).state === 'up' && own.returning === 0) void drain(host);
    return { outcome: 'held', since: heldAt };
  };

  return {
    reach: host => table.reach(host),
    chip: (host): LinkChip => {
      if (host === undefined) return { show: 'none' };
      const link = table.reach(host);
      if (link.state === 'up') return { show: 'none' };
      return { show: 'unreachable', since: link.since, held: entry(host).held.length };
    },
    deliver: async (host, ferretId, request) => {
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
    linkUp: async (host, back) => {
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
