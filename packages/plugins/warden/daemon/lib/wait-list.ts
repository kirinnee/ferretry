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
  readonly message: string;
}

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

/** One episode per ferret waited on: every open wait on it shares its steps, so it hears one message per step. */
export const waitGroupKey = (to: string): string => JSON.stringify(['group', to]);

const NUDGE_MS = 15 * 60_000;
const LEAD_MS = 45 * 60_000;
const TOP_MS = 60 * 60_000;

/**
 * Pure deadlines, batching and loop routing. An absent live autonomous recipient means nobody is told.
 * Waits on one ferret are batched into ONE message per step: the ferret at 15 minutes, its nearest lead at 45 and, when a
 * lead stands above that one, its top lead at 60. A wait that joins after a step was sent is named by the next step's
 * message and not announced alone (declared gap: one message per lane, never one per wait).
 */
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
  /** `recipient` is who hears it (`undefined`: nobody to tell, logged) or `null`: this step does not apply. */
  const batch = (
    step: 'nudge' | 'lead' | 'top',
    minimum: number,
    recipient: (to: string) => string | undefined | null,
    close: (to: string) => string,
  ): void => {
    for (const to of [...new Set(open.map(wait => wait.to))]) {
      const group = open.filter(wait => wait.to === to && now - wait.since >= minimum);
      const target = recipient(to);
      if (group.length === 0 || target === null) continue;
      const lines = group.map(wait => `${words(wait)} (open ${Math.floor((now - wait.since) / 60_000)} minutes)`);
      notices.push({
        key: waitGroupKey(to),
        step,
        to: target,
        message: `Warden wait list: ${group.length} ${group.length === 1 ? 'wait' : 'waits'} on ${to}: ${lines.join('; ')}. ${close(to)}`,
      });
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
    'lead',
    LEAD_MS,
    to => leads(to, fleet)[0],
    to => `You lead ${to}; please look at the waits.`,
  );
  batch(
    'top',
    TOP_MS,
    to => {
      const chain = leads(to, fleet);
      return chain.length > 1 ? chain.at(-1) : null;
    },
    to => `You are the top lead above ${to}; please look at the waits.`,
  );
  // A loop is one episode over every open wait in it: it is told only while all of them can be, and under one key.
  for (const loop of waitLoops(waits).filter(members => members.every(sendable))) {
    const members = [...new Set(loop.map(wait => wait.from))].sort();
    const ancestors = members.map(id => leads(id, fleet));
    const shared = ancestors[0]!.find(id => ancestors.every(chain => chain.includes(id)));
    const to = shared ?? ancestors.flatMap(chain => chain.slice(-1))[0];
    notices.push({
      key: JSON.stringify(['cycle', loop.map(wait => wait.key).sort()]),
      step: 'cycle',
      to,
      message: `Warden wait loop: ${loop.map(words).sort().join('; ')}. Please break the loop.`,
    });
  }
  return notices;
}
