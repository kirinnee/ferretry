/**
 * WHO IS TOLD INSTEAD OF THE OWNER: a ferret's lead.
 *
 * The design (Warden › Messages, People) is that a stuck queue, a message typed and never sent, and a card nobody works
 * on never reach the owner's phone: the ferret's LEAD hears, and the Warden's Activity says so. The lead is the ferret
 * that started this one (`config.parent`). A lead that has finished is skipped for ITS lead, one level at a time.
 *
 * Where there is no lead to tell — a top-level ferret, whose lead is the owner — the answer is `undefined`: the owner hears it
 * silently (a quiet notice, never a buzz). A ferret the owner chats with leads like any other; HOW it is told is `chat-leads.ts`.
 *
 * Pure: the fleet arrives through the argument.
 */
import { instantMs } from './time.ts';
import { isTerminalStatus, type WardenSessionView } from './types.ts';

/** More generations than a real lineage has: a loop in the records ends here, never spins. */
const MAX_GENERATIONS = 16;

/**
 * The live ferret to tell about `sessionId`: its parent, else that parent's parent when it has finished or
 * is gone from the machine's records, and so on. `undefined` when the line ends at the owner: no parent, a record
 * that is no longer held (its own parent is unknowable), or a loop.
 */
export function leadOf(sessionId: string, fleet: ReadonlyMap<string, WardenSessionView>): string | undefined {
  const seen = new Set<string>([sessionId]);
  let current = fleet.get(sessionId);
  for (let generation = 0; generation < MAX_GENERATIONS; generation += 1) {
    const parent = current?.config.parent;
    if (parent === undefined || seen.has(parent)) return undefined;
    seen.add(parent);
    const lead = fleet.get(parent);
    if (lead === undefined) return undefined;
    if (!isTerminalStatus(lead.state.status)) return parent;
    current = lead;
  }
  return undefined;
}

/**
 * How much of its OWN time a lead has had since an instant: the middle of a turn counts for nothing, and a turn that ended since then
 * begins it anew. A lead whose turn is not known has had all of it.
 */
export function ownTimeMs(lead: WardenSessionView | undefined, sinceMs: number, nowMs: number): number {
  const { turnState, turnStateAt } = lead?.state ?? {};
  if (turnState === 'working') return 0;
  return nowMs - Math.max(sinceMs, turnState === 'your-turn' ? (instantMs(turnStateAt) ?? 0) : 0);
}

/** Whether the line above a ferret ends at a record that was not read: who leads it is then not known. */
export function lineIsCut(sessionId: string, fleet: ReadonlyMap<string, WardenSessionView>): boolean {
  const seen = new Set<string>();
  for (let next: string | undefined = sessionId; next !== undefined && !seen.has(next); ) {
    seen.add(next);
    const found = fleet.get(next);
    if (found === undefined) return true;
    next = found.config.parent;
  }
  return false;
}

/** Every live lead above a ferret, nearest first and each once: a loop in the records ends the walk. */
export function leadsAbove(sessionId: string, fleet: ReadonlyMap<string, WardenSessionView>): readonly string[] {
  const found: string[] = [];
  for (let next = leadOf(sessionId, fleet); next !== undefined; next = leadOf(next, fleet)) {
    if (next === sessionId || found.includes(next)) break;
    found.push(next);
  }
  return found;
}

/**
 * The message a lead is typed: what happened to the ferret it started, in the Warden's voice, and that nothing is
 * asked of the owner. `line` is the one sentence the notice would have said.
 */
export function leadNoticeMessage(name: string, sessionId: string, line: string): string {
  return (
    `Warden notice about your ferret ${name} (${sessionId}): ${line.replaceAll(/\s+/gu, ' ').trim()} ` +
    'The Warden did not raise this with the owner; you lead this ferret, so look at it, or ask the Warden to. No reply is needed.'
  );
}

/**
 * Whether a lead that was told is no longer there to look: finished, or gone from the machine's records. A notice
 * told to such a lead is made again (to the next lead, else the owner's quiet list), so a ferret that is still
 * stuck never ends up reaching nobody.
 */
export function leadGoneFrom(fleet: readonly WardenSessionView[]): (lead: string) => boolean {
  const byId = new Map(fleet.map(session => [session.config.id, session]));
  return lead => {
    const session = byId.get(lead);
    return session === undefined || isTerminalStatus(session.state.status);
  };
}
