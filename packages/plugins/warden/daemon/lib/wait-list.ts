import { leadOf } from './lead.ts';
import type { WardenSessionView } from './types.ts';

/** Board alone decides whether a dependency is open; Warden retains its original instant. */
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
  readonly step: 'nudge' | 'lead' | 'cycle';
  readonly to: string | undefined;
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

/**
 * Pure deadlines and loop routing. An absent live autonomous recipient means nobody is told.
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
  for (const wait of waits.filter(sendable)) {
    const target = fleet.get(wait.to)!;
    const age = now - wait.since;
    if (age >= 15 * 60_000 && target.config.mode === 'auto' && target.state.turnState === 'your-turn')
      notices.push({
        key: wait.key,
        step: 'nudge',
        to: wait.to,
        message: `Warden wait list: ${words(wait)} (open ${Math.floor(age / 60_000)} minutes). Please look at the wait.`,
      });
    const lead = leads(wait.to, fleet)[0];
    if (age >= 45 * 60_000)
      notices.push({
        key: wait.key,
        step: 'lead',
        to: lead,
        message: `Warden wait list: ${words(wait)} (open ${Math.floor(age / 60_000)} minutes). You lead ${wait.to}; please look at the wait.`,
      });
  }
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
