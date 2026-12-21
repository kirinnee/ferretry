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

/**
 * THE CLOSED NEWS TITLES, EXACT MATCH ONLY. Free text cannot be judged safely: every earlier round found another phrasing of a real
 * request that a word list let through. So a title is news only when it EQUALS one of these strings (after trim, lower-cased, one optional
 * trailing period), or is "PR <number> merged". Nothing around a word, nothing after it: this is deliberately narrow.
 */
const NEWS_TITLES: ReadonlySet<string> = new Set([
  'build passed',
  'tests passed',
  'ci passed',
  'pr merged',
  'merged',
  'done',
  'finished',
  'deployed',
  'released',
]);
/** "PR 9 merged", "PR #4112 merged": a PR number is the one thing that varies in a title. */
const NEWS_PR_TITLE = /^pr #?\d{1,6} merged$/u;

/** The closed boilerplate reasons: they say nothing at all except that nothing is needed. */
const NEWS_REASONS: ReadonlySet<string> = new Set([
  'fyi',
  'for the record',
  'for your information',
  'no action needed',
  'no action required',
  'nothing needed',
  'nothing to do',
]);

/** A text as the exact-match sets read it: trimmed, lower-cased, with at most ONE trailing period removed. */
function normalized(text: string): string {
  const said = text.trim().toLowerCase();
  return said.endsWith('.') ? said.slice(0, -1) : said;
}

/** Whether a title is one of the closed news titles. Cheap, so a list row can be filtered before the whole ask is read. */
export function isNewsTitle(title: string): boolean {
  const said = normalized(title);
  return NEWS_TITLES.has(said) || NEWS_PR_TITLE.test(said);
}

/** Whether a reason is closed boilerplate, or the title restated with a leading "The " ("The build passed"): nothing else, no second sentence. */
function isNewsReason(text: string, title: string): boolean {
  const said = normalized(text);
  return NEWS_REASONS.has(said) || said === `the ${normalized(title)}`;
}

/** Every part of an ask the owner would read to decide what it wants. */
export interface NewsJudged {
  readonly type: string;
  readonly title: string;
  readonly summary?: string;
  readonly why?: string;
  readonly recommendation?: string;
  readonly howToResolve?: string;
  readonly context?: string;
  readonly options?: readonly unknown[];
  readonly fields?: readonly unknown[];
  /**
   * How many tabs the ask has, titles included (the caller reads the tab pages): a news ask has NONE, and a tab with only a title is
   * still a tab. `undefined`: the tabs could not be read, and an ask whose tabs are unknown is not news.
   */
  readonly tabCount?: number;
  /**
   * How many conversation messages the ask has (the caller reads the messages page): a news ask has NONE, because a raiser's own message
   * can carry the real question. `undefined`: the messages could not be read, and an ask whose messages are unknown is not news.
   */
  readonly messageCount?: number;
}

const blank = (text: string | undefined): boolean => text === undefined || text.trim() === '';

/**
 * Whether an open ask a ferret raised is only news. EXACT MATCH ONLY, never a judgment of free text (every round of a word list found
 * another phrasing, so there is none): everything not named here is a real ask.
 *
 *   1. its kind is yes/no, review or reply;
 *   2. its title is one of the closed news titles ({@link isNewsTitle});
 *   3. its reason is one closed boilerplate string, or the title restated with a leading "The"; an absent reason is not news. A summary,
 *      when there is one, is held to the same rule;
 *   4. it carries no option, field, recommendation, how-to-resolve, context, tab (a tab with only a title is a tab) and no conversation
 *      message; tabs or messages that could not be read are not none.
 *
 * Every doubt says NO and leaves the ask alone.
 */
export function isNewsOnlyRequest(ask: NewsJudged): boolean {
  if (!NEWS_MASQUERADES.includes(ask.type)) return false;
  if (ask.tabCount !== 0 || ask.messageCount !== 0) return false;
  if ((ask.options?.length ?? 0) > 0 || (ask.fields?.length ?? 0) > 0) return false;
  if (!blank(ask.recommendation) || !blank(ask.howToResolve) || !blank(ask.context)) return false;
  if (!isNewsTitle(ask.title)) return false;
  if (ask.why === undefined || !isNewsReason(ask.why, ask.title)) return false;
  return blank(ask.summary) || isNewsReason(ask.summary ?? '', ask.title);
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
