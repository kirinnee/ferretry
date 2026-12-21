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
import { isTerminalStatus, WARDEN_LABEL, type WardenSessionView } from './types.ts';

/** The ref the memory of coached turns is kept under (`machineNotices.<ref>` in the Warden's state file). */
export const REQUEST_COACH_REF = 'warden:request-coach';
/** The ref the memory of asks already told to move to the Inbox is kept under. */
export const REQUEST_COACH_KIND_REF = 'warden:request-coach-kind';

/** A turn that ended less than this ago is not judged yet: its last message may not have reached the transcript. */
export const COACH_SETTLE_MS = 20_000;

/**
 * What one look at a candidate is about: a ferret that ended its turn on a question with NO ask open (`missing`), or one that has an ask of
 * its own open (`ask-news`: it may be the wrong kind). The two never mix: an `ask-news` candidate is never told to raise an ask.
 */
export type CoachKind = 'ask-news' | 'missing';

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
):
  | { readonly kind: 'candidate'; readonly turnKey: string; readonly look: CoachKind }
  | { readonly kind: 'skip'; readonly why: CoachSkip } {
  const skip = (why: CoachSkip) => ({ kind: 'skip' as const, why });
  if (session.config.mode !== 'auto') return skip('not_autonomous');
  if (session.config.label === WARDEN_LABEL || session.config.wardenLineage === true) return skip('warden_own');
  // A ferret with an ask of its own open reads as `awaiting_question` at `needs-input`, since that ask opened: it is looked at for the
  // wrong KIND of ask (its turnKey is when the ask opened), and never for a missing one.
  const asking = session.state.status === 'awaiting_question';
  if (isTerminalStatus(session.state.status) || (session.state.status !== 'running' && !asking))
    return skip('not_running');
  if (session.state.turnState !== (asking ? 'needs-input' : 'your-turn')) return skip('not_at_prompt');
  if (session.state.waiting !== undefined) return skip('declared_wait');
  if (session.state.working !== undefined) return skip('declared_work');
  // A ferret with a lead asks its lead, not the owner: a question it ends on is the lead's to hear.
  if (leadOf(session.config.id, fleet) !== undefined || session.config.parent !== undefined) return skip('has_lead');
  const turnKey = session.state.turnStateAt;
  const endedAt = turnKey === undefined ? Number.NaN : Date.parse(turnKey);
  if (turnKey === undefined || !Number.isFinite(endedAt)) return skip('turn_unknown');
  if (nowMs - endedAt < COACH_SETTLE_MS) return skip('settling');
  // An ask is judged by its own identity (the told-asks memory), never by the turn: the oldest ask names the turn, so a newer news ask
  // would hide behind an older real one.
  if (!asking && judgedTurn(memory, session.config.id)?.turnKey === turnKey) return skip('already_judged');
  return { kind: 'candidate', turnKey, look: asking ? 'ask-news' : 'missing' };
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

/** The word typed into the ferret: what happened, what to do, and which kind a thing is. Never says anything about the owner being told. */
export function coachMessage(): string {
  return (
    "Ferretry's Warden: your last turn ended on a question to the owner, and you have no ask open. " +
    'The owner reads their asks, not your chat. Raise an ask now with `fy agenda add`: one line, the choice, your pick, then carry on. ' +
    'If it is only news, send it as a notice with `fy notify` instead. No reply is needed.'
  );
}

// ═══ THE WRONG KIND OF ASK (Warden › People, case 14: "a Request that is only news goes to the Inbox") ═══

/** The kinds a ferret raises to be answered with a plain yes/no or a reply. Anything with options, a form, an input or a permission is a real question. */
const NEWS_MASQUERADES: readonly string[] = ['yesno', 'review', 'reply'];

/** Words that only report something that happened. */
const NEWS_WORDS =
  /\b(?:done|finished|completed|merged|shipped|released|deployed|passed|green|fyi|for your information|no action (?:is )?(?:needed|required)|nothing (?:is )?needed|heads[- ]up)\b/iu;
/**
 * Words that ask for, or offer, a choice or a piece of work. One of them in ANY text of the ask makes it a real Request: the coach is
 * conservative, and a word in the summary or the reason counts as much as one in the title.
 */
const CHOICE_WORDS =
  /\b(?:should|shall|which|what|whether|approve|approval|decide|decision|choose|pick|confirm|permission|ok to|okay to|may i|can i|can you|could you|want me|do you|would you|your call|options?|either|please|review|feedback|reply|respond|answer|let me know|tell me|sign[- ]off|thoughts|input|check|look at|read the|need(?:s|ed)?|must|ask(?:ing)?|request(?:ing)?|deploy|ship it|release|merge it|merge this|run|fix|update|send|before|by (?:\d|noon|midnight|tonight|tomorrow|today|eod|cob|end of|the end|monday|tuesday|wednesday|thursday|friday|saturday|sunday))\b/iu;

/** Every text an ask carries: what the owner would read to decide what it wants. */
export interface NewsJudged {
  readonly type: string;
  readonly title: string;
  readonly summary?: string;
  readonly why?: string;
  readonly recommendation?: string;
  readonly howToResolve?: string;
  readonly context?: string;
  readonly options?: readonly { readonly label: string; readonly description?: string }[];
  readonly fields?: readonly unknown[];
  /** The BODY of every tab of the ask, read in full by the caller. A tab is part of what the owner reads: a question there is a question. */
  readonly tabs?: readonly string[];
}

/**
 * Whether an open ask a ferret raised is only news: a yes/no-style ask with NO options and NO fields, whose title reports something
 * done and whose every text (title, summary, reason, recommendation, how to resolve, context, every tab) neither asks, requests nor
 * offers anything: no question, no choice word and no imperative (deploy, ship it, run, fix, send, before noon, ...), because a real
 * request for action wearing a news title ("Build passed" / "Deploy this build before noon.") must never be called news.
 * A guess from words, so every doubt (a `?` or a choice or request word anywhere, a kind that carries options or input, a title
 * that does not read as news) says NO and leaves the ask alone. Judge the FULL ask, never a list row alone.
 */
export function isNewsOnlyRequest(ask: NewsJudged): boolean {
  if (!NEWS_MASQUERADES.includes(ask.type)) return false;
  if ((ask.options?.length ?? 0) > 0 || (ask.fields?.length ?? 0) > 0) return false;
  const words = [
    ask.title,
    ask.summary,
    ask.why,
    ask.recommendation,
    ask.howToResolve,
    ask.context,
    ...(ask.tabs ?? []),
  ]
    .filter((text): text is string => text !== undefined)
    .join('\n');
  if (words.includes('?') || CHOICE_WORDS.test(words)) return false;
  return NEWS_WORDS.test(ask.title);
}

/**
 * The word typed into a ferret whose open Request is only news: WHICH ask, where news goes, and how to close it. Names the ask (`ref`,
 * `^A12`) and never says "the" ask. Said once per ask.
 */
export function newsCoachMessage(ask: { readonly id: string; readonly ref: string }): string {
  return (
    `Ferretry's Warden: your open ask ${ask.ref} may be only news. ` +
    `Only if ${ask.ref} asks the owner for NOTHING (no decision, no action, no answer, no review): send it as news with \`fy notify\`, then close that ask with \`fy agenda dismiss ${ask.id}\`. ` +
    `If ${ask.ref} asks for anything, ignore this message and keep the ask. No reply is needed.`
  );
}
