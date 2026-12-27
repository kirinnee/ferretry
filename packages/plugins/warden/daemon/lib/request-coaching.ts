/**
 * REQUEST COACHING (Warden › People, case 14 "Asks in chat, no Request"): a ferret that ends its turn on a question to the
 * owner, with no Request open, is told once to raise one.
 *
 * ═══ WHY ═══
 *
 * A ferret that writes its question in its own chat and waits is invisible to the owner: they read their Requests, not a
 * ferret's reply. The fix is not a Warden message to the owner (the design says the owner hears nothing from the Warden here) but
 * a word to the ferret: "raise a Request now: one line, the choice, your pick". The ferret's one Request is what reaches the owner.
 *
 * ═══ WHAT IT IS ═══
 *
 * Facts only. A ferret is a CANDIDATE when it is a live autonomous ferret whose own lead is the owner, it is at its prompt with its
 * turn ended (`your-turn`), it declared no wait and no long work, and this turn was not judged before. It is COACHED when its
 * newest word is a message of its own whose last line is a question and it has no Request open. Everything else is left alone,
 * and a fact that cannot be read leaves the ferret alone too (the caller fails closed).
 *
 * A ferret is judged ONCE per turn: the turn that ended at `turnStateAt` is remembered whether it was coached or not, so a ferret
 * that ignores the word is not told again until it has ended another turn on a question.
 *
 * Pure: the fleet, the memory and the clock arrive through the arguments.
 */
import { leadOf } from './lead.ts';
import { drivenMayRun } from './interactive-gate.ts';
import { isTerminalStatus, WARDEN_LABEL, type WardenSessionView } from './types.ts';

/** The ref the memory of coached turns is kept under (`machineNotices.<ref>` in the Warden's state file). */
export const REQUEST_COACH_REF = 'warden:request-coach';

/** A turn that ended less than this ago is not judged yet: its last message may not have reached the transcript. */
export const COACH_SETTLE_MS = 20_000;

/** What the Warden judged of one ferret's ended turn: told, or looked at and left alone. */
export type CoachOutcome = 'claimed' | 'coached' | 'checked' | 'failed';

/** The memory: ferret id → [the turn's end instant, what was judged]. */
export type CoachMemory = Readonly<Record<string, readonly string[]>>;

const OUTCOMES: readonly string[] = ['claimed', 'coached', 'checked', 'failed'];

/** The turn that was judged for one ferret, or `undefined` when none was. */
export function judgedTurn(
  memory: CoachMemory,
  ferret: string,
): { turnKey: string; outcome: CoachOutcome } | undefined {
  const held = memory[ferret];
  const turnKey = held?.[0];
  const outcome = held?.[1];
  if (turnKey === undefined || outcome === undefined || !OUTCOMES.includes(outcome)) return undefined;
  return { turnKey, outcome: outcome as CoachOutcome };
}

/** Why a ferret was not coached; the Warden's journal says it. */
export type CoachSkip =
  | 'not_autonomous'
  | 'warden_own'
  | 'not_running'
  | 'not_at_prompt'
  | 'declared_wait'
  | 'declared_work'
  | 'has_lead'
  | 'background'
  | 'turn_unknown'
  | 'settling'
  | 'already_judged';

/**
 * The ferret that may be coached, or why not. Cheap and total: no read of a transcript or of Asks happens before this says yes.
 * `turnKey` is the instant the turn ended; a ferret whose turn has no instant is never judged (nothing names the turn).
 */
export function coachCandidate(
  session: WardenSessionView,
  fleet: ReadonlyMap<string, WardenSessionView>,
  memory: CoachMemory,
  nowMs: number,
): { readonly kind: 'candidate'; readonly turnKey: string } | { readonly kind: 'skip'; readonly why: CoachSkip } {
  const skip = (why: CoachSkip) => ({ kind: 'skip' as const, why });
  if (!drivenMayRun('coaching', session.config.mode)) return skip('not_autonomous');
  if (session.config.label === WARDEN_LABEL || session.config.wardenLineage === true) return skip('warden_own');
  if (isTerminalStatus(session.state.status) || session.state.status !== 'running') return skip('not_running');
  if (session.state.turnState !== 'your-turn') return skip('not_at_prompt');
  if (session.state.waiting !== undefined) return skip('declared_wait');
  if (session.state.working !== undefined) return skip('declared_work');
  // A ferret with a lead asks its lead, not the owner: a question it ends on is the lead's to hear.
  if (leadOf(session.config.id, fleet) !== undefined || session.config.parent !== undefined) return skip('has_lead');
  // It would be told to raise an item, be refused, say its question at the end of the turn, and be told again: once a turn without an end.
  if (session.config.background === true) return skip('background');
  const turnKey = session.state.turnStateAt;
  const endedAt = turnKey === undefined ? Number.NaN : Date.parse(turnKey);
  if (turnKey === undefined || !Number.isFinite(endedAt)) return skip('turn_unknown');
  if (nowMs - endedAt < COACH_SETTLE_MS) return skip('settling');
  if (judgedTurn(memory, session.config.id)?.turnKey === turnKey) return skip('already_judged');
  return { kind: 'candidate', turnKey };
}

/** Whether a line sits inside an open code fence, where a trailing `?` is code and not a question. */
function insideFence(lines: readonly string[]): boolean {
  return lines.filter(line => line.trimStart().startsWith('```')).length % 2 === 1;
}

/** A question mark's closing company: a quote, bracket, emphasis mark or a space after it is still the end of the line. */
const TRAILING = /[\s"'”’)\]}*_`>]+$/u;
/** The words of a line a question needs to be one: "ok?" alone is not asking the owner anything. */
const MIN_QUESTION_WORDS = 3;

/**
 * Whether a ferret's last message ends on a question: its last non-empty line, outside a code fence, ends in `?` and has
 * at least {@link MIN_QUESTION_WORDS} words. A message that ends on a statement after a question earlier in it is not
 * "ended on a question": the design reads the LAST line.
 */
export function endsOnQuestion(message: string): boolean {
  const lines = message.split(/\r?\n/u);
  const last = lines.findLast(line => line.trim() !== '');
  if (last === undefined) return false;
  if (insideFence(lines.slice(0, lines.lastIndexOf(last) + 1))) return false;
  const line = last.replace(TRAILING, '');
  if (!line.endsWith('?')) return false;
  return line.split(/\s+/u).filter(word => /[\p{L}\p{N}]/u.test(word)).length >= MIN_QUESTION_WORDS;
}

/** The word typed into the ferret: what happened, what to do, and which kind a thing is. Never says anything about the owner being told. With the agenda off there are no items: a notice. */
export function coachMessage(agendaOn = true): string {
  if (!agendaOn)
    return (
      "Ferretry's Warden: your last turn ended on a question to the owner, and nothing tells them that it waits. " +
      'Send it as a notice now: `fy notify "<the question, your pick>"`, then carry on. No reply is needed.'
    );
  return (
    "Ferretry's Warden: your last turn ended on a question to the owner, and you have no ask open. " +
    'Only what stands on the agenda is guaranteed to reach the owner, your chat may never be read. Put it on an item now with `fy agenda add`: one line, the choice, your pick, then carry on. ' +
    'A result or an answer is a `got-it` item too. No reply is needed.'
  );
}
