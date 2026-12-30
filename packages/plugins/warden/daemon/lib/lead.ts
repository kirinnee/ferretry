/**
 * WHO IS TOLD INSTEAD OF THE OWNER: a ferret's lead.
 *
 * The design (Warden › Messages, People) is that a stuck queue, a message typed and never sent, and a card nobody works
 * on never reach the owner's phone: the ferret's LEAD hears, and the Warden's Activity says so. The lead is the ferret
 * that started this one (`config.parent`). A lead that has finished is skipped for ITS lead, one level at a time.
 *
 * Where there is no lead to tell — a top-level ferret, whose lead is the owner, or an owner who is chatting in an
 * interactive ferret — the answer is `undefined`: the owner is the lead, and hears it silently (a quiet notice, never a buzz).
 *
 * Pure: the fleet arrives through the argument.
 */
import { isTerminalStatus, type WardenSessionView } from './types.ts';

/** More generations than a real lineage has: a loop in the records ends here, never spins. */
const MAX_GENERATIONS = 16;

/**
 * The nearest ferret above `sessionId` that lives: its parent, else that parent's parent when it has finished, and so on. `undefined` when the
 * line ends at the owner: no parent, a record that is no longer held (its own parent is unknowable), or a loop.
 */
export function liveAbove(
  sessionId: string,
  fleet: ReadonlyMap<string, WardenSessionView>,
): WardenSessionView | undefined {
  const seen = new Set<string>([sessionId]);
  let current = fleet.get(sessionId);
  for (let generation = 0; generation < MAX_GENERATIONS; generation += 1) {
    const parent = current?.config.parent;
    if (parent === undefined || seen.has(parent)) return undefined;
    seen.add(parent);
    current = fleet.get(parent);
    if (current !== undefined && !isTerminalStatus(current.state.status)) return current;
  }
  return undefined;
}

/**
 * The live AUTONOMOUS ferret to tell about `sessionId` ({@link liveAbove}). Also `undefined` when the nearest one that lives is an interactive ferret:
 * the owner's own chat, where a notice would land in the middle of their conversation.
 */
export function leadOf(sessionId: string, fleet: ReadonlyMap<string, WardenSessionView>): string | undefined {
  const lead = liveAbove(sessionId, fleet);
  return lead?.config.mode === 'auto' ? lead.config.id : undefined;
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
