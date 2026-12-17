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
 * The live autonomous ferret to tell about `sessionId`: its parent, else that parent's parent when it has finished or
 * is gone from the machine's records, and so on. `undefined` when the line ends at the owner: no parent, a record
 * that is no longer held (its own parent is unknowable), an interactive ferret (the owner's own chat, where a message
 * would land in the middle of their conversation), or a loop.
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
    if (!isTerminalStatus(lead.state.status)) return lead.config.mode === 'auto' ? parent : undefined;
    current = lead;
  }
  return undefined;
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
