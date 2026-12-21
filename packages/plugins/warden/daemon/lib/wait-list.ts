import { leadOf } from './lead.ts';
import type { WardenSessionView } from './types.ts';

/**
 * Board alone decides whether a dependency is open; Warden retains its original instant.
 *
 * DECLARED GAP (people case 4, a file freeze): Board records an external block as a reason and an instant only, and no
 * freeze with an owner, so there is no freeze owner to tell and nothing here pretends to find one. A freeze that
 * blocks a card as a card wait is told like any other wait on the card it waits for.
 */
export interface FerretWait {
  readonly key: string;
  readonly from: string;
  readonly to: string;
  readonly card: string;
  readonly on: string;
  readonly since: number;
}

export interface WaitNotice {
  readonly key: string;
  readonly step: 'nudge' | 'lead' | 'top' | 'cycle';
  readonly to: string | undefined;
  /** Every wait this notice names, by key (a loop: its own key). A receipt is spent only for the members a send named. */
  readonly members: readonly string[];
  /** The words for the given members; the whole notice is `message`. */
  readonly compose: (members: readonly string[]) => string;
  readonly message: string;
}

// read-scoped: none — answers a yes or no about a ferret's state; it reads and shows no text
export const waitLive = (ferret: WardenSessionView): boolean =>
  ferret.hasLiveMonitor && ferret.state.status === 'running' && ferret.state.finishedAt === undefined;

/** All live leads, nearest first. Existing lead routing refuses interactive ancestors and broken lineages. */
function leads(id: string, fleet: ReadonlyMap<string, WardenSessionView>): readonly string[] {
  const found: string[] = [];
  const seen = new Set([id]);
  let next = leadOf(id, fleet);
  while (next !== undefined && !seen.has(next)) {
    seen.add(next);
    const candidate = fleet.get(next)!;
    if (waitLive(candidate)) found.push(next);
    next = leadOf(next, fleet);
  }
  return found;
}

/** A strongly connected group is one loop notice, naming every internal wait, even for overlapping cycles. */
// read-scoped: none — groups wait ids; it reads and shows no text
export function waitLoops(waits: readonly FerretWait[]): readonly (readonly FerretWait[])[] {
  const nodes = [...new Set(waits.map(wait => wait.from))].sort();
  const adjacency = new Map(nodes.map(id => [id, waits.filter(wait => wait.from === id).map(wait => wait.to)]));
  const reaches = (start: string): ReadonlySet<string> => {
    const seen = new Set<string>();
    const pending = [start];
    while (pending.length > 0) {
      const id = pending.pop()!;
      if (seen.has(id)) continue;
      seen.add(id);
      pending.push(...(adjacency.get(id) ?? []));
    }
    return seen;
  };
  const reach = new Map(nodes.map(id => [id, reaches(id)]));
  const grouped = new Set<string>();
  const groups: (readonly FerretWait[])[] = [];
  for (const id of nodes) {
    if (grouped.has(id)) continue;
    const group = nodes.filter(other => reach.get(id)!.has(other) && reach.get(other)!.has(id));
    for (const member of group) grouped.add(member);
    if (group.length < 2) continue;
    groups.push(waits.filter(wait => group.includes(wait.from) && group.includes(wait.to)));
  }
  return groups;
}

const NUDGE_MS = 15 * 60_000;
const LEAD_MS = 45 * 60_000;
const TOP_MS = 60 * 60_000;
const MAX_GENERATIONS = 16;

/** Every ancestor of a ferret, walked along its whole parent chain; `undefined` when the chain is not fully known. */
function ancestors(id: string, fleet: ReadonlyMap<string, WardenSessionView>): ReadonlySet<string> | undefined {
  if (!fleet.has(id)) return undefined;
  const found = new Set<string>();
  let next = fleet.get(id)!.config.parent;
  for (let generation = 0; generation < MAX_GENERATIONS; generation += 1) {
    if (next === undefined) return found;
    if (next === id || found.has(next) || !fleet.has(next)) return undefined;
    found.add(next);
    next = fleet.get(next)!.config.parent;
  }
  return undefined;
}

/** Peers: neither ferret is an ancestor of the other. A chain that cannot be read in full is not a peer (the plain wait). */
export function peerWait(wait: FerretWait, fleet: ReadonlyMap<string, WardenSessionView>): boolean {
  const from = ancestors(wait.from, fleet);
  const to = ancestors(wait.to, fleet);
  return from !== undefined && to !== undefined && !from.has(wait.to) && !to.has(wait.from);
}

/** One episode for every peer wait on one ferret. */
export const peerGroupKey = (to: string): string => JSON.stringify(['peer', to]);

/**
 * Pure deadlines, batching and loop routing. An absent live autonomous recipient means nobody is told.
 *
 * A wait between ferrets where one leads the other (or whose lineage is not fully known) is told as before: the ferret
 * waited on at 15 minutes, its nearest lead at 45. A wait between PEERS is batched: every peer wait on one ferret is one
 * message to it at 15 minutes and one message to its top lead at 60, and the 45 minute step skips it.
 *
 * Its sentences name ferrets and tasks by id only, and the service masks every one before it is sent or logged.
 */
// read-scoped: none — builds sentences from ids alone; WardenWaitList masks each through the redactor before delivery
export function waitNotices(
  waits: readonly FerretWait[],
  sessions: readonly WardenSessionView[],
  now: number,
): readonly WaitNotice[] {
  const fleet = new Map(sessions.map(session => [session.config.id, session]));
  const sendable = (wait: FerretWait): boolean => {
    const from = fleet.get(wait.from);
    const to = fleet.get(wait.to);
    return (
      from !== undefined &&
      to !== undefined &&
      waitLive(from) &&
      waitLive(to) &&
      wait.from !== wait.to &&
      Number.isFinite(wait.since) &&
      wait.since <= now
    );
  };
  const notices: WaitNotice[] = [];
  const words = (wait: FerretWait): string => `${wait.from} on &${wait.card} waits for ${wait.to} on &${wait.on}`;
  const open = waits.filter(sendable);
  const peers = open.filter(wait => peerWait(wait, fleet));
  for (const wait of open.filter(each => !peers.includes(each))) {
    const target = fleet.get(wait.to)!;
    const age = now - wait.since;
    const single = (message: string) => ({ key: wait.key, members: [wait.key], compose: () => message, message });
    if (age >= NUDGE_MS && target.config.mode === 'auto' && target.state.turnState === 'your-turn')
      notices.push({
        ...single(
          `Warden wait list: ${words(wait)} (open ${Math.floor(age / 60_000)} minutes). Please look at the wait.`,
        ),
        step: 'nudge',
        to: wait.to,
      });
    const lead = leads(wait.to, fleet)[0];
    // A lead that is itself the waiter is never told about its own wait.
    if (age >= LEAD_MS && lead !== wait.from)
      notices.push({
        ...single(
          `Warden wait list: ${words(wait)} (open ${Math.floor(age / 60_000)} minutes). You lead ${wait.to}; please look at the wait.`,
        ),
        step: 'lead',
        to: lead,
      });
  }
  /** One message per ferret waited on, naming the peer waits that are due; `null` recipient: the step does not apply. */
  const batch = (
    step: 'nudge' | 'top',
    minimum: number,
    recipient: (to: string) => string | undefined | null,
    close: (to: string) => string,
  ): void => {
    for (const to of [...new Set(peers.map(wait => wait.to))]) {
      const group = peers.filter(wait => wait.to === to && now - wait.since >= minimum);
      const target = recipient(to);
      if (group.length === 0 || target === null) continue;
      const compose = (members: readonly string[]): string => {
        const named = group.filter(wait => members.includes(wait.key));
        const lines = named.map(wait => `${words(wait)} (open ${Math.floor((now - wait.since) / 60_000)} minutes)`);
        return `Warden wait list: ${named.length} ${named.length === 1 ? 'wait' : 'waits'} on ${to}: ${lines.join('; ')}. ${close(to)}`;
      };
      const members = group.map(wait => wait.key);
      notices.push({ key: peerGroupKey(to), step, to: target, members, compose, message: compose(members) });
    }
  };
  batch(
    'nudge',
    NUDGE_MS,
    to => {
      const target = fleet.get(to)!;
      return target.config.mode === 'auto' && target.state.turnState === 'your-turn' ? to : null;
    },
    () => 'Please look at the waits.',
  );
  batch(
    'top',
    TOP_MS,
    to => leads(to, fleet).at(-1),
    to => `You are the top lead above ${to}; please look at the waits.`,
  );
  // A loop is one episode over every open wait in it: it is told only while all of them can be, and under one key.
  for (const loop of waitLoops(waits).filter(members => members.every(sendable))) {
    const members = [...new Set(loop.map(wait => wait.from))].sort();
    const ancestry = members.map(id => leads(id, fleet));
    const shared = ancestry[0]!.find(id => ancestry.every(chain => chain.includes(id)));
    const to = shared ?? ancestry.flatMap(chain => chain.slice(-1))[0];
    const message = `Warden wait loop: ${loop.map(words).sort().join('; ')}. Please break the loop.`;
    const key = JSON.stringify(['cycle', loop.map(wait => wait.key).sort()]);
    notices.push({ key, step: 'cycle', to, message, members: [key], compose: () => message });
  }
  return notices;
}
