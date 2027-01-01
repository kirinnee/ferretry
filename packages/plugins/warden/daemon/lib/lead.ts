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
import { STOP_STEP_MS } from '../../contract/stops.ts';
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

/** When the turn that a lead at its prompt ended last was over, if that was after an instant. */
export function turnEndedSince(lead: WardenSessionView | undefined, sinceMs: number): number | undefined {
  const ended = lead?.state.turnState === 'your-turn' ? instantMs(lead.state.turnStateAt) : undefined;
  return ended !== undefined && ended > sinceMs ? ended : undefined;
}

/** How long a lead has to answer a word before the next one above it is told: the same ten minutes as for a stop that waits for its answer. */
export const LEAD_HAS_MS = STOP_STEP_MS;
/** The most a lead has, however long its turns are. */
export const LEAD_HAS_MOST_MS = 2 * 60 * 60_000;

/**
 * One word a lead has: since when, and the end of its first turn after it, once that was seen. `heard`: when it first had the word, where
 * something it did about it has begun its ten minutes anew.
 */
interface LeadWordTime {
  readonly at: number;
  readonly heard?: number | undefined;
  readonly turned?: number | undefined;
}

/**
 * Whether a lead still has its time for a word it was given. THE ONE RULE, for every word that goes from lead to lead: ten minutes that
 * begin anew once, at the end of the first turn that ended since, for that turn may be about it; begun anew at every end they would never
 * be over for a lead of many short turns. They never end in the middle of a turn, but {@link LEAD_HAS_MOST_MS} are the most.
 */
export function leadTime(
  lead: WardenSessionView | undefined,
  word: LeadWordTime,
  /** How long it is since an instant. */
  sinceMs: (fromMs: number) => number,
): { readonly turned: number | undefined; readonly has: boolean } {
  const turned = word.turned ?? turnEndedSince(lead, word.at);
  const its = lead?.state.turnState === 'working' || sinceMs(turned ?? word.at) < LEAD_HAS_MS;
  return { turned, has: its && sinceMs(word.heard ?? word.at) < LEAD_HAS_MOST_MS };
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
