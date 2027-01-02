import { createHash } from 'node:crypto';
import {
  ANSWER_ON_ITEM,
  ASK_REFERENCE_SIGIL,
  ownerAsks,
  parseAgendaMessage,
  readOwnerReply,
  withoutOurParts,
} from '@ferretry/core-asks/contract/v2';
import { promptOfAssignedTask } from '@ferretry/core-ferrets/contract';
import { parseHandoffPointer, type TranscriptEvent } from '@ferretry/plugin-conversation/contract';

/**
 * THE SAFETY NET UNDER THE AGENDA RULE (docs/agenda.md, "The turn-end check").
 *
 * Every ferret is told that each thing the owner must do is its own Agenda item, never prose alone. A prose rule is
 * not reliable: a ferret ends a reply with "Next steps: You: …" and raises nothing, and the owner, who reads the board,
 * never learns there was something to do. So when a turn ends the daemon reads the ferret's final reply. If it asks the
 * owner to act (`ownerAsks`, a structural detector) and the turn wrote nothing that can hold a question (an item, a topic, a plan, an
 * ask tool: closing, resting or dismissing one holds none), the ferret gets ONE short message saying which asks to raise, or to say
 * why not. Two things that belong together are ONE item, so the number of items is never counted against the number of asks.
 *
 * - **Never a loop.** A ferret is nudged at most ONCE until a message that is not Agenda's reaches it ({@link nudgeSpent},
 *   kept in Agenda's own state so a restart does not reset it). The send id is keyed on the reply, so a turn end observed
 *   twice is one send. A turn the nudge itself started is also never checked: its opener carries
 *   {@link AGENDA_NUDGE_MARK} or says the words of Agenda's newest send ({@link startedByNudge}).
 * - **Only replies the owner reads.** A helper's reply goes to the ferret that started it, which raises what the owner
 *   must do, so a helper is never checked (Pack mode).
 * - **An answer that stands only in the chat.** Only the agenda is sure to reach the owner. When THEIR message opened the turn and
 *   its reply answers while the turn's own commands wrote nothing on the agenda, the same one message says so ({@link answerNudgeMessage}).
 *   Never for a turn a ferret, a watch or Ferretry opened, never after "thanks", never once anything was written.
 * - **Evidence over inference.** The turn's own tool calls are what count as "raised": a command running `agenda add|edit`,
 *   an `ask_owner` tool or the harness's question tool. A `notify` asks nothing (the owner has only a Got it), so it never counts
 *   for a question; it does count as a word to the owner, so a turn that ended with nothing else is left alone. A board change somebody else made in the same
 *   seconds is not evidence.
 *
 * Pure except {@link AgendaTurnNudge}, which reads and sends through its ports.
 */

/** The first words of every nudge: how a later turn knows the nudge started it. */
export const AGENDA_NUDGE_MARK = '[attention check]';

/** How every nudge's send id begins; with the send's author, how a send is known as Agenda's. */
export const AGENDA_NUDGE_ID_PREFIX = 'attention-nudge-';

/** How many transcript events back the final turn is looked for. A turn longer than this is read in part. */
export const AGENDA_NUDGE_TAIL = 400;

/** The ferret's last turn, as the check needs it. */
export interface FinishedTurn {
  /** The message that started it; empty when the tail holds none. */
  readonly opener: string;
  /** The final assistant reply: the text written after the turn's last tool call. */
  readonly reply: string;
  /** How many Agenda items the turn's own tool calls raised or edited. */
  readonly raised: number;
  /** The turn told the owner something with `notify`: a word to them, never a question raised or an answer kept. */
  readonly noticed: boolean;
  /** How many of the turn's own tool calls wrote on the agenda (an item or a topic). A notice is no place an answer stands. */
  readonly wrote: number;
  /** The items the opener was an owner reply about (`[re ^A5 «title»] …`), without the sigil. */
  readonly discussed: readonly string[];
  /** Of those, the ones the turn's own tool calls answered, rested, edited, closed or surfaced. */
  readonly handled: readonly string[];
  /** The turn ran at least one tool call: it did something, whatever it said. */
  readonly worked: boolean;
  /** A tool call of the turn moved a task to built or done: the Board asks for that result itself when no item tells it. */
  readonly staged: boolean;
  /** The turn did nothing but write the owner's rules down (`agenda rule add`): they stand in their own place. */
  readonly ruled?: true;
}

/**
 * A tool call that raises, edits or answers: a shell command running `agenda add` / `edit` / `answer` /
 * `topic agenda new` / `put` (or `agenda doc new` / `put`), a Ferretry `*_ask_owner` tool, or the harness's own question tool, which the daemon raises as a card itself.
 */
const RAISING_COMMAND =
  /\b(?:(?:attention|agenda)["',\s]+(?:add|edit|answer|put)|topic["',\s]+(?:new|put|agenda["',\s]+(?:new|put))|agenda["',\s]+doc["',\s]+(?:new|put)|task["',\s]+spec)\b/u;
/** `fy notify "…"`. Not `notify agenda on`, which is a switch. */
const NOTIFYING_COMMAND = /\bnotify\b(?!["',\s]+agenda\b)/u;
const RAISING_TOOL = /(?:^|_)ask_owner$|^AskUserQuestion$/u;

/** A tool that asks the owner itself: a `*_ask_owner` tool, the harness's question tool, or a page opened with `askOwner`. */
const asksOwnerByTool = (event: TranscriptEvent): boolean =>
  event.kind === 'tool-call' &&
  (RAISING_TOOL.test(event.call.name) ||
    (event.call.name.endsWith('_open') && JSON.stringify(event.call.input).includes('"askOwner"')));

export const raisesAgendaItem = (event: TranscriptEvent): boolean =>
  event.kind === 'tool-call' && (asksOwnerByTool(event) || RAISING_COMMAND.test(JSON.stringify(event.call.input)));

/**
 * A shell command that writes an item or a topic (`fy task spec` too: the daemon puts the spec's ask on the agenda by itself, and a
 * second item would double it). Wider than {@link raisesAgendaItem} by `put`, `done` and a topic's own verbs. No `notify`: a notice
 * passes by, the owner finds no answer in it later.
 */
const WRITING_COMMAND =
  /\b(?:(?:attention|agenda)["',\s]+(?:add|edit|answer|put|done|dismiss|surface|rest)|topic["',\s]+(?:new|put|agenda["',\s]+(?:new|put))|agenda["',\s]+doc["',\s]+(?:new|put)|task["',\s]+spec)\b/u;

export const writesOnAgenda = (event: TranscriptEvent): boolean =>
  event.kind === 'tool-call' && (asksOwnerByTool(event) || WRITING_COMMAND.test(JSON.stringify(event.call.input)));

/** A command that answers, rests, edits, closes or surfaces the item: `agenda answer|rest|edit|done|dismiss|surface` or `topic agenda put` naming it. */
const handles = (event: TranscriptEvent, id: string): boolean =>
  event.kind === 'tool-call' &&
  new RegExp(
    `\\b(?:(?:attention|agenda)\\W+(?:answer|put|rest|edit|done|dismiss|surface)|topic\\W+agenda\\W+put|agenda\\W+doc\\W+put)\\b.{0,400}?\\b!?${id}\\b`,
    'u',
  ).test(JSON.stringify(event.call.input));

/** A command that writes one of the owner's rules down, and the reads that go with it. Chained to another command it is more than that. */
const RULE_COMMAND = /\bagenda["',\s]+rule["',\s]+(?:add|replace|drop)\b/u;
const AGENDA_READ = /\bagenda["',\s]+(?:rules|all|guide|show)\b/u;
/** Words handed to a command on its standard input (`<<EOF … EOF`), as they stand in the JSON of the call: whatever is in them is no command. */
const HANDED_WORDS = /<<-?\s*(?:\\"|')?(\w+)(?:\\"|')?\\n.*?\\n\1/gsu;
const isCommand = (event: TranscriptEvent, command: RegExp): boolean => {
  if (event.kind !== 'tool-call') return false;
  const input = JSON.stringify(event.call.input).replaceAll(HANDED_WORDS, '');
  return command.test(input) && !/&&|[;|]|\\n/u.test(input);
};

/** Whether a turn did nothing but write the owner's rules down: one write at least went through, and every other call only read the agenda. */
const onlyRules = (turn: readonly TranscriptEvent[], refused: ReadonlySet<string>): boolean => {
  const calls = turn.filter(event => event.kind === 'tool-call');
  return (
    calls.some(event => isCommand(event, RULE_COMMAND) && !refused.has(event.call.id)) &&
    calls.every(event => isCommand(event, RULE_COMMAND) || isCommand(event, AGENDA_READ))
  );
};

/** A command that moves a task to built or done: the Board asks for that result itself when no item tells it, so the check leaves a silent turn of it alone. */
const STAGING_COMMAND = /\btask\s+stage\s+\S+\s+(?:built|done)\b/u;
const stagesTask = (event: TranscriptEvent): boolean =>
  event.kind === 'tool-call' && STAGING_COMMAND.test(JSON.stringify(event.call.input));

/** The Board's own send-back about a task of the owner's (`built-first.ts`, `turn-check.ts`): a turn it opens is a part of the turn before it. */
const BOARD_SEND_BACK =
  /^(?:\[board\]\s*)?You changed (?:files, but &[A-Z]+\d+ |code this turn without a (?:task|card)\b)/u;
/** The tags Claude Code wraps a long typed message in when it records it. */
const PASTE_TAGS = /<\/?pasted_content(?:\s+id="[^"]*")?\s*>/giu;
const sendBackWords = (text: string): boolean => BOARD_SEND_BACK.test(text.replace(PASTE_TAGS, '').trimStart());
/**
 * Whether the opener is the Board's send-back: its words, with the paste wrapper taken off, or, for a pointer ("Read the file …"), the words
 * of the send it names. A ferret's own message begins with `[message` and stays an opener.
 */
const isBoardSendBack = (text: string, sends: readonly NudgeSend[]): boolean => {
  const pointer = parseHandoffPointer(text);
  const sent =
    pointer?.kind === 'queued'
      ? sends.find(send => !send.agenda && send.sendId === pointer.sendId)
      : pointer?.kind === 'turn'
        ? sends.findLast(send => !send.agenda && send.turn === pointer.turn)
        : undefined;
  return pointer === null ? sendBackWords(text) : sent !== undefined && sendBackWords(sent.message);
};

/** The items an owner chat message was about: the opener the daemon words for one, `[re ^A5 «title», ^A7 «title»] …`. */
const discussedIn = (opener: string): string[] => {
  const [first] = parseAgendaMessage(opener)?.parts ?? [];
  if (first?.kind === 're') return [...new Set(first.items.map(item => item.id))];
  // The box beside an item sends "The owner wrote about ^A5 (title):" with its words: the item was discussed as much as with `[re ^A5 …]`.
  const wrote = /^\s*The owner wrote about /u.test(opener) ? readOwnerReply(opener)?.parts[0] : undefined;
  // Words written while several items waited name them all: which they are for is the ferret's to find out, so none is one it must write.
  return wrote?.kind === 're' && wrote.items.length === 1 ? wrote.items.map(item => item.id) : [];
};

/**
 * The last turn in a transcript tail, or `undefined` when there is none to check: one that ran no tool and said nothing. A turn
 * that ran tools and ended with no word is a turn with an empty `reply` (the check runs only for a turn that completed: an
 * interrupted one never reaches it). A turn starts at the last user-channel
 * message; the harness's own records (`inputSource: 'harness'`) and tool results are not openers.
 */
export function finishedTurn(
  events: readonly TranscriptEvent[],
  sends: readonly NudgeSend[] = [],
): FinishedTurn | undefined {
  // A message Ferretry queues while the ferret is busy (the Board's triage line, a notice) arrives INSIDE the turn the owner's words opened: it
  // is not the opener, or the owner's first prompt would be hidden and the turn judged as no one's (wish 02 ended with no item). The
  // owner's own queued words are still an opener. The Board's send-back line ("You changed files, but &F5 has no plan") opens a turn of its own about
  // the owner's task: that turn is a part of the owner's, so it is no opener either (a helper, an automatic ferret and a peer's message still are).
  const start = events.findLastIndex(
    event =>
      event.kind === 'message' &&
      event.role === 'user' &&
      event.inputSource !== 'harness' &&
      !(event.inputSource === 'native-queue' && !queuedOpensTurn(event.text, sends)) &&
      !isBoardSendBack(event.text, sends),
  );
  const opening = events[start];
  const opener = opening?.kind === 'message' ? opening.text : '';
  const turn = events.slice(start + 1);
  const lastTool = turn.findLastIndex(event => event.kind === 'tool-call' || event.kind === 'tool-result');
  const reply = turn
    .slice(lastTool + 1)
    .flatMap(event =>
      event.kind === 'message' && event.role === 'assistant' && event.inputSource !== 'harness' ? [event.text] : [],
    )
    .join('\n')
    .trim();
  // A turn that did things and ended without a word is still a turn (an interrupted one never reaches this check): one that ran nothing is no one's.
  const worked = turn.some(event => event.kind === 'tool-call');
  if (reply === '' && !worked) return undefined;
  const discussed = discussedIn(opener);
  /** The calls whose result was an error: a write that was refused wrote nothing. */
  const refused = new Set(
    turn.flatMap(event => (event.kind === 'tool-result' && event.result.isError === true ? [event.result.callId] : [])),
  );
  return {
    opener,
    reply,
    raised: turn.filter(
      event => raisesAgendaItem(event) && !refused.has(event.kind === 'tool-call' ? event.call.id : ''),
    ).length,
    noticed: turn.some(
      event =>
        event.kind === 'tool-call' &&
        NOTIFYING_COMMAND.test(JSON.stringify(event.call.input)) &&
        !refused.has(event.call.id),
    ),
    wrote: turn.filter(event => writesOnAgenda(event) && !refused.has(event.kind === 'tool-call' ? event.call.id : ''))
      .length,
    discussed,
    handled: discussed.filter(id => turn.some(event => handles(event, id))),
    worked,
    // A call the harness refused (no plan, no review yet) moved nothing: the Board has no result to tell, so the owner needs the reminder.
    staged: turn.some(event => stagesTask(event) && !refused.has(event.kind === 'tool-call' ? event.call.id : '')),
    ...(onlyRules(turn, refused) ? { ruled: true as const } : {}),
  };
}

/** The items the owner answered in the words a turn was opened with, by either way an answer reaches a ferret. */
const answeredIn = (words: string): readonly string[] => {
  const delivered = DELIVERED_ANSWER.exec(withoutOurParts(words))?.[1];
  const parts = parseAgendaMessage(words)?.parts ?? [];
  return [
    ...new Set([
      ...(delivered === undefined ? [] : [delivered]),
      ...parts.flatMap(part => (part.kind === 'answer' ? part.items.map(item => item.id) : [])),
    ]),
  ];
};

/**
 * THE REMINDER OF A REPLY: the turn that got the owner's answer on an item ended, and nothing is on the item since, so it still says that this ferret works on
 * it. Once: a turn this line opens has no answer in it.
 */
function repliedNudgeMessage(ids: readonly string[], binary: string): string {
  const named = ids.map(id => `${ASK_REFERENCE_SIGIL}${id}`).join(', ');
  const first = ids[0] as string;
  return `${AGENDA_NUDGE_MARK} The owner replied on ${named}, and nothing is on ${ids.length === 1 ? 'it' : 'them'} since: for them you are still working on it. Done: \`${binary} agenda done ${first} --result "<what came out>"\`. You need something more of them: \`${binary} agenda put ${first} --file f\`. Still at work: go on, and close it that way at the end.`;
}

/** What the session is, as far as the check is concerned. */
export interface NudgeSubject {
  /** A helper reports to the ferret that started it, never to the owner. */
  readonly parent: boolean;
  /** An interactive ferret may also ask with its question tool; an auto one has none. */
  readonly mode: 'interactive' | 'auto';
  /** Agenda mode is on for the session: only then is it reminded of anything. */
  readonly agenda: boolean;
}

/**
 * The words of one nudge. Short on purpose: it starts a turn. It names an agenda item whatever the session's agenda mode says: this
 * plugin runs, so nobody is sent to a notice (owner, 2026-12-25).
 */
export function agendaNudgeMessage(
  asks: readonly string[],
  subject: Pick<NudgeSubject, 'mode'>,
  binary: string,
): string {
  const listed = asks.map(ask => `- ${ask}`).join('\n');
  const add = `\`${binary} agenda add --file f\` (\`type: todo\` with \`steps\`, or \`type: choice\` with \`options\`; \`${binary} agenda guide\` shows how)`;
  const how = subject.mode === 'interactive' ? `${add}, or your question tool` : add;
  return `${AGENDA_NUDGE_MARK} Your last reply asked the owner to:\n${listed}\nOnly what stands on the agenda is guaranteed to reach the owner, not every reply. Raise each as its own agenda item — ${how} — or, if an open item already covers it or it needs no owner, say why not in one line.`;
}

/** Words of thanks and nothing else: the owner asked nothing, so nothing has to stand anywhere. Any other word makes it a message. */
const ONLY_THANKS =
  /^(?:(?:thanks?|thank|thx|you|ok|okay|great|perfect|nice|good|cool|super|got|it|that|is|was|very|much|so|a|lot|well|done|all|sounds|looks|lgtm|noted|awesome|understood|appreciate|appreciated)\b|[\s\p{P}]|\p{Extended_Pictographic}|\u{FE0F}|[\u{1F3FB}-\u{1F3FF}])+$/iu;

/**
 * Text that is never the owner's, whoever the ledger says typed it: a ferret's message as the mailbox heads it (alone or as a
 * burst) and Ferretry's own notices. Board, Lessons, Voice and an item's answer all send as the owner's CALLER, so the ledger calls
 * them `human` and only the words tell a notice from the owner. (The same lines Conversation's owner-words reader drops; kept
 * here because that list is not in Conversation's contract.)
 */
const NOT_THE_OWNERS: readonly RegExp[] = [
  /^\[(?:message|\d+ messages?|reply|question)\b[^\]]{0,400}\bfrom (?:ferrets?|a ferret)\b/u,
  /^\[(?:ferretry|board|attention check|instructions updated)\]/u,
  /^&[A-Z]+\d+\b/u,
  /^Your card &[A-Z]+\d+\b/u,
  /^The owner marked &[A-Z]+\d+/u,
  /^The wait you declared\b/u,
  /^The Warden\b/u,
  /^Ferretry (?:restarted|could not|changed)\b/u,
  /^You changed code this turn without a card\b/u,
  /^You were (?:stopped|killed|migrated|revived)\b/u,
  /^Continue the assigned task\b/u,
];

/**
 * Whether a message queued behind a busy ferret may open the turn. A message too long to queue inline stands there as a POINTER
 * ("Read the queued message file …"), which says nothing of who wrote it: the send it names does, by the ledger. So a pointer is
 * judged by that send (the owner's own, and words that may be the owner's), and one whose send the ledger does not hold is not an
 * opener, as an opener matching no send is not the owner's in {@link openedByOwner}. Any other queued text is judged by its words.
 */
const queuedOpensTurn = (text: string, sends: readonly NudgeSend[]): boolean => {
  const pointer = parseHandoffPointer(text);
  if (pointer?.kind !== 'queued') return mayBeOwners(text);
  const send = sends.find(candidate => !candidate.agenda && candidate.sendId === pointer.sendId);
  return send !== undefined && send.owner === true && mayBeOwners(send.message);
};

/** Whether these words may be the owner's: not a ferret's, not a notice, not a slash command, not only thanks. */
const mayBeOwners = (text: string): boolean => {
  const words = text.trim();
  if (words === '' || words.startsWith('/') || ONLY_THANKS.test(words)) return false;
  return !NOT_THE_OWNERS.some(pattern => pattern.test(words));
};

/**
 * Whether the opener is, or holds, these words. Equal always counts; a message held inside other words counts only from
 * {@link HELD_WORDS_MIN} words up and only at word borders, so a one-word "yes" is not found inside "yesterday" or any other text.
 */
const HELD_WORDS_MIN = 3;
const holds = (opener: string, words: string): boolean => {
  if (words === '') return false;
  if (opener === words) return true;
  return words.split(' ').length >= HELD_WORDS_MIN && borderHeld(opener, words);
};

/**
 * Whether the opener holds EVERY paragraph of these words (each at word borders, at least {@link HELD_WORDS_MIN} words or equal to a whole
 * paragraph's own): how a turn of several messages is found from the ledger's words, which are the messages joined with a blank line while
 * the opener has each message under its sender's banner.
 */
const holdsEvery = (opener: string, words: string): boolean => {
  const paragraphs = words
    .split(/\n{2,}/u)
    .map(squeezed)
    .filter(paragraph => paragraph !== '');
  return paragraphs.length > 1 && paragraphs.every(paragraph => borderHeld(opener, paragraph));
};

/** Whether the opener has these words inside it between word borders (any length: the caller has checked it holds more than one paragraph). */
const borderHeld = (opener: string, words: string): boolean => {
  for (let at = opener.indexOf(words); at >= 0; at = opener.indexOf(words, at + 1)) {
    const before = opener.slice(0, at).at(-1) ?? ' ';
    const after = opener.slice(at + words.length)[0] ?? ' ';
    if (!/[\p{L}\p{N}]/u.test(before) && !/[\p{L}\p{N}]/u.test(after)) return true;
  }
  return false;
};

/**
 * One of the ferret's turn documents (`turns/turn-NNN.md`), as the check reads it. A message too long to type, a revive and a
 * ferret's first prompt reach the pane as "Read the file …/turn-NNN.md", which carries none of the words: the document does, and
 * the record beside it says who it is from.
 */
export interface NudgeTurnDocument {
  readonly turn: number;
  readonly text: string;
  /** `owner`: recorded as the owner's with no Ferretry feature; `other`: recorded as a ferret's or a feature's; `unrecorded`: no record. */
  readonly author: 'owner' | 'other' | 'unrecorded';
}

/**
 * Whether the OWNER opened the turn with something to answer. A pointer or a paste carries no author, so the send LEDGER says who
 * wrote the message, found three ways: a queued-message pointer names its send; a turn pointer names the turn a send started (or, when
 * no send did, the turn document, whose record beside it says who it is from; one with no record is the owner's only as the first
 * prompt of an interactive ferret); any other opener is matched to the send whose words it holds. An opener that matches nothing, or
 * whose author the ledger does not mark as the owner, is no: silence is harmless, a wrong nudge costs the owner a turn. No send at
 * all is the prompt the ferret was started with, the owner's when it is interactive.
 * An owner's reply about an item (`[re ^A5 …]`, `[answer to …]`, `[done …]`) has its own line and is never this one.
 */
export function openedByOwner(
  opener: string,
  sends: readonly NudgeSend[],
  mode: NudgeSubject['mode'],
  documents: readonly NudgeTurnDocument[] = [],
): boolean {
  if (opener.trim() === '' || parseAgendaMessage(opener) !== undefined) return false;
  const own = sends.filter(send => !send.agenda);
  const newest = (list: readonly NudgeSend[]): NudgeSend | undefined =>
    list.reduce<NudgeSend | undefined>(
      (last, send) => (last === undefined || Date.parse(send.acceptedAt) >= Date.parse(last.acceptedAt) ? send : last),
      undefined,
    );
  const byLedger = (send: NudgeSend | undefined): boolean =>
    send !== undefined && send.owner === true && mayBeOwners(send.message);
  const pointer = parseHandoffPointer(opener);
  if (pointer?.kind === 'queued') return byLedger(own.find(send => send.sendId === pointer.sendId));
  if (pointer?.kind === 'turn') {
    const started = newest(own.filter(send => send.turn === pointer.turn));
    if (started !== undefined) return byLedger(started);
    const document = documents.find(candidate => candidate.turn === pointer.turn);
    if (document === undefined || !mayBeOwners(document.text)) return false;
    if (document.author === 'unrecorded') return pointer.turn === 1 && mode === 'interactive';
    return document.author === 'owner';
  }
  const said = squeezed(opener);
  const named = own.filter(
    send => holds(said, squeezed(send.message)) || (send.several === true && holdsEvery(said, send.message)),
  );
  const send = newest(named.filter(candidate => squeezed(candidate.message) === said)) ?? newest(named);
  // A turn of several messages opens with the banner of whoever's message came first, which is no reason to say it is not the owner's:
  // the ledger already said one of them is a person's, and the opener holds every one of its paragraphs.
  if (send !== undefined)
    return byLedger(send) && ((send.several === true && holdsEvery(said, send.message)) || mayBeOwners(opener));
  return sends.length === 0 && mode === 'interactive' && mayBeOwners(opener);
}

/**
 * A short reply that is the harness or the API speaking, not the ferret answering: a turn that ended on a limit or an error. A nudge
 * typed into it would spend the owner's quota on a ferret that cannot answer, so it says nothing.
 */
const ENDED_ON_A_LIMIT =
  /\b(?:usage limit|rate limit|limit reached|hit your limit|limit resets?|resets? at \d|overloaded|api error|credit balance)\b/iu;
const endedOnALimit = (reply: string): boolean => reply.length < 400 && ENDED_ON_A_LIMIT.test(reply);

/**
 * A one- or two-word order or yes ("yes", "go on", "do it") that the ferret acknowledged in a line: no question, so no answer to keep.
 * A question mark, a third word or a long reply makes it a message again.
 */
const terse = (opener: string, reply: string): boolean =>
  !opener.includes('?') && opener.trim().split(/\s+/u).length <= 2 && reply.length < 160;

/** A reply that only says "I have your order": none of these tells what came of anything. */
const RECEIPT =
  /^(?:(?:ok(?:ay)?|got it|understood|noted|will do|(?:i am |i['’]m )?(?:on it|working on it|standing by)|starting(?: now)?|(?:done reading|i have read it))\b[\s.,!…]*)+$/iu;
/** "Ready." is a receipt only of a turn that did nothing: after work it may be the result. */
const READY = /^(?:ok(?:ay)?[\s.,!]+)?ready[\s.!…]*$/iu;
/** Words that may make a question of a sentence with no question mark ("say if it is done"). One of them, and the reply may be an answer. */
const MAY_ASK =
  /\b(?:what|which|who|whom|whose|when|where|why|how|if|whether|is it|is there|are (?:you|we|they|there)|do (?:you|we|they)|did|does|have you|has|can|could|would|should|will you|tell|say|know|ask|check|confirm|answer|reply|report|status|progress|opinion|think)\b/iu;
/** The one word the owner wants to hear, where their message ends on it with no condition before it: "… answer with one word, Ready." */
const ONE_WORD =
  /(?:^|[.!?;:\n])(?:(?!\b(?:if|whether|when|once|after|as soon as|until|unless)\b)[^.!?;:\n]){0,200}\b(?:answer|reply)(?: me)?(?: only| just)? with (?:only |just )?(?:one|a single|the) word[\s:,]+["“'‘]?(\p{L}+)["”'’]?[\s.!]*$/iu;

/**
 * Whether the reply only takes what the owner said, so there is nothing of it to keep: it is the very word they told the ferret to say, or it is
 * nothing but words of receipt and their message can not have been a question. In doubt it is no, and the check asks as for every other reply.
 */
const onlyReceives = (owners: string, turn: Pick<FinishedTurn, 'reply' | 'worked' | 'ruled'>): boolean => {
  const said = turn.reply.trim();
  if (owners.includes('?') || said.length > 80) return false;
  const word = ONE_WORD.exec(owners.trim())?.[1];
  if (word !== undefined && !turn.worked && said.replaceAll(/[^\p{L}]/gu, '').toLowerCase() === word.toLowerCase())
    return true;
  // A rule that was written down stands in its own place, which the owner can read: a short word that it does is no answer to keep.
  return !MAY_ASK.test(owners) && (RECEIPT.test(said) || turn.ruled === true || (!turn.worked && READY.test(said)));
};

/**
 * Words that ask nothing and order nothing: "Wait for work, please", "stand by", "hold on". The check is for a question of the owner's
 * that has no item, so a message that only tells the ferret to wait gets none, whatever the ferret answers.
 */
const WAIT_START =
  /^\W*(?:(?:ok(?:ay)?|then|now|please|just|and|so)\W+)*(?:wait|hold on|stand by|standby|idle|sit tight)\b/iu;
/** The only words that may follow a word of waiting: any other word is an order or a question ("Wait, revert that"), and in doubt it asks. */
const WAIT_REST: ReadonlySet<string> = new Set(
  'wait hold sit stand tight by for work more now please here a moment while bit some something new task tasks further order orders instruction instructions until from on again there just few minute minutes second seconds thanks thank ok okay'.split(
    ' ',
  ),
);
/** What may follow "until": a plain end of the wait. Alone, "tell", "say" or "hear" begin an order ("Wait, tell me more"). */
const UNTIL_ENDS = /\buntil i (?:am back|say so|say|tell you(?: so)?|hear (?:from you|back)|know)\b/gu;

/** Whether the owner's words ask something or give an order: a question mark, or anything but a sentence that is wholly a wait. */
export const askedSomething = (words: string): boolean => {
  const said = words.trim();
  if (said.includes('?')) return true;
  const waiting = WAIT_START.exec(said);
  if (waiting === null) return true;
  const rest =
    said
      .slice(waiting[0].length)
      .toLowerCase()
      .replace(UNTIL_ENDS, ' until ')
      .match(/[\p{L}\p{N}']+/gu) ?? [];
  return !rest.every(word => WAIT_REST.has(word));
};

/** The words for an answer that stands only in the chat. */
/** The sentence about a topic stands only while topics are on: with the plugin off nobody holds one to send a ferret to. */
export const answerNudgeMessage = (binary: string, topics = true): string =>
  `${AGENDA_NUDGE_MARK} Your answer to the owner stands only in this chat, which may never be read. Only what stands on the agenda is guaranteed to reach them. Put it there now: \`${binary} agenda all\`, then \`${binary} agenda put <id> --file f\` on the item it belongs to (one they answered goes on sleeping), or \`${binary} agenda add --file f\`. ${topics ? 'A decision of theirs goes on its topic. ' : ''}Never write their own order back to them as an item. If your reply holds no answer, result or question, only takes an order, or only names items that are open already, do nothing.`;

/** The words for a turn that did its work and ended with no word and nothing on the agenda: the owner learns nothing of it. */
export const silentNudgeMessage = (binary: string): string =>
  `${AGENDA_NUDGE_MARK} Your turn ended with no word to the owner and nothing on the agenda. Only what stands there is guaranteed to reach them. If it produced a result, an answer or a question for them, put it there now: \`${binary} agenda add --file f\` (or \`${binary} agenda all\`, then \`${binary} agenda put <id> --file f\` on the item it belongs to). If it holds nothing for them, do nothing.`;

/**
 * The other way an answer reaches a ferret: the ask's own delivery (`The owner answered ^A2 (title): chose\n<option>\n<typed words>`, made by
 * `deliveryText`), which an answer on a ferret's own item takes instead of the board's `[answer to ^A5 «title»]` opener. It reads ONLY at the
 * start of the words, so a title or typed words that repeat the sentence name no item; the item is the one named FIRST. Only the owner's reads
 * (a lead's says `Your lead …`, a dismissal `dismissed`); the words after the first line are the option and what was typed.
 */
const DELIVERED_ANSWER = /^\s*The owner answered \^([A-Za-z][0-9]+) \(.*\): [^\n]*([\s\S]*)$/u;

/** Where Ferretry's own rules begin in a sub-ferret's first prompt: a line of three dashes, then its first line. The owner writes such lines too. */
const FERRETRY_RULES_BEGIN = '\n---\nYou are a sub-ferret, started by ferret ';

/**
 * The owner's words in a turn's document. The first one opens with Ferretry's heading ("# Assigned task") and a sub-ferret's carries
 * Ferretry's own rules at its end: neither is the owner speaking, so "Wait for work, please" is read as that, not as an order with a
 * heading in front of it. Only the LAST place where those rules begin is cut, so a line of dashes the owner wrote, and the words behind
 * it, stay. Any other document is its text.
 */
function ownersWordsIn(document: string): string {
  const prompt = promptOfAssignedTask(document);
  if (prompt === undefined) return document;
  const rules = prompt.lastIndexOf(FERRETRY_RULES_BEGIN);
  return rules < 0 ? prompt : prompt.slice(0, rules);
}

/**
 * The words a turn was opened with. A turn that opens on a pointer ("Read the queued message file …", "Read the file …/turn-NNN.md") holds its
 * words in the ledger (or the turn's document), not in the opener; anything else is the opener itself. A pointer that names nothing known is the
 * opener, which reads as nothing.
 */
function turnWords(opener: string, sends: readonly NudgeSend[], documents: readonly NudgeTurnDocument[]): string {
  const pointer = parseHandoffPointer(opener);
  if (pointer?.kind === 'queued') return sends.find(send => send.sendId === pointer.sendId)?.message ?? opener;
  if (pointer?.kind === 'turn')
    return (
      sends.find(send => send.turn === pointer.turn)?.message ??
      ownersWordsIn(documents.find(document => document.turn === pointer.turn)?.text ?? opener)
    );
  return opener;
}

/**
 * An owner's ANSWER ON AN ITEM that is the owner's own words. The board delivers every answer as `[answer to ^A5 «title»] <answer>`, whoever
 * wrote the answer: a picked option, a form's labels and the item's own title are the ferret's words, so a bare button press says nothing. Only an
 * answer whose text stands, whole and at least {@link HELD_WORDS_MIN} words long, in what the owner TYPED on that item (Asks' own record:
 * `typedOn`, which answers the typed text of an answer the owner gave, or nothing) is the owner speaking, and the same answer-only-in-chat check
 * then reads it as it reads a message. A read that fails is no.
 */
async function answeredWithTypedWords(
  opener: string,
  typedOn: (item: string) => Promise<string | undefined>,
): Promise<boolean> {
  // What the item asked is ours, wherever it stands in the text: the words are what is left.
  const delivered = DELIVERED_ANSWER.exec(withoutOurParts(opener));
  if (delivered?.[1] !== undefined) {
    const typed = squeezed((await typedOn(delivered[1]).catch(() => undefined)) ?? '');
    if (typed.split(' ').length >= HELD_WORDS_MIN && borderHeld(squeezed(delivered[2] ?? ''), typed)) return true;
  }
  for (const part of parseAgendaMessage(opener)?.parts ?? []) {
    const [item] = part.items;
    if (part.kind !== 'answer' || item === undefined) continue;
    const typed = squeezed((await typedOn(item.id).catch(() => undefined)) ?? '');
    if (typed.split(' ').length < HELD_WORDS_MIN) continue;
    const said = squeezed(part.text);
    if (said === typed || borderHeld(said, typed)) return true;
  }
  return false;
}

/**
 * The nudge for a finished turn, or `undefined` when there is nothing to say. Pure: a helper, a turn the nudge itself
 * started, a reply that asks nothing of the owner, and a turn that wrote an item, a topic or a plan are all
 * left alone. One message at most: the discussed-item line first, then, only when the reply also asked the owner to
 * act, the raise line.
 */
export function attentionNudge(
  turn: FinishedTurn,
  subject: NudgeSubject,
  binary: string,
  lastNudge?: string,
  byOwner = false,
  topics = true,
  asked = true,
): { readonly asks: readonly string[]; readonly message: string } | undefined {
  // Agenda off for this ferret: it answers in its chat, and nothing reminds it of an agenda.
  if (subject.parent || !subject.agenda) return undefined;
  if (turn.opener.trimStart().startsWith(AGENDA_NUDGE_MARK)) return undefined;
  if (startedByNudge(turn.opener, lastNudge)) return undefined;
  const left = turn.discussed.filter(id => !turn.handled.includes(id));
  const asks = ownerAsks(turn.reply);
  // Two things that belong together are ONE item: a turn that wrote something that can hold a question is not asked to raise "the rest",
  // whatever the reply lists. Closing, resting or dismissing an item holds none, so a question after `agenda done` still stands alone.
  const toRaise = asks.length > 0 && turn.raised === 0;
  const raise = toRaise ? agendaNudgeMessage(asks, subject, binary) : undefined;
  if (left.length === 0 && raise === undefined && turn.reply === '')
    // No word at all: only a turn the owner opened, that wrote nothing on the agenda, sent no notice and moved no task to built or done (then the Board asks for that result).
    return byOwner && asked && turn.worked && turn.wrote === 0 && turn.raised === 0 && !turn.noticed && !turn.staged
      ? { asks: [], message: silentNudgeMessage(binary) }
      : undefined;
  if (left.length === 0 && raise === undefined)
    return byOwner && asked && turn.wrote === 0 && !endedOnALimit(turn.reply) && !terse(turn.opener, turn.reply)
      ? { asks: [], message: answerNudgeMessage(binary, topics) }
      : undefined;
  if (left.length === 0) return { asks, message: raise as string };
  const discussion = discussionNudgeMessage(left, binary);
  return {
    asks: [...left.map(id => `discussed ${ASK_REFERENCE_SIGIL}${id}`), ...(toRaise ? asks : [])],
    message: raise === undefined ? discussion : `${discussion}\n${raise.slice(AGENDA_NUDGE_MARK.length).trim()}`,
  };
}

/**
 * THE DISCUSSED-ITEM LINE (as v4): the owner replied about items (`[re ^A5 …]`) and the ferret answered in chat only. A
 * replied item RESTS, off the owner's list and waiting on the ferret: the words say to answer on it (back to the owner,
 * in its old place), or to close it when nothing more is expected.
 */
export function discussionNudgeMessage(ids: readonly string[], binary: string): string {
  const named = ids.map(id => `${ASK_REFERENCE_SIGIL}${id}`).join(', ');
  const first = ids[0] as string;
  const off = ids.length === 1 ? 'it rests, waiting on you' : 'they rest, waiting on you';
  return `${AGENDA_NUDGE_MARK} Owner replied about ${named}; ${off}. Rewrite it and answer in it: \`${binary} agenda show ${first} --yaml\`, then \`${binary} agenda put ${first} --file f\` ${ANSWER_ON_ITEM} (back on their list), or \`${binary} agenda done ${first}\` when nothing more is expected.`;
}

/**
 * THE SAME FOR A QUESTION OF THE PROGRAM'S (a yes that a command of the ferret waits for): the ferret can write nothing on it, so it is told what does help.
 * Its chat answers, and the same command run again puts the question back before the owner.
 */
export function questionNudgeMessage(ids: readonly string[]): string {
  const one = ids.length === 1;
  return `${AGENDA_NUDGE_MARK} Owner replied about ${ids.map(id => `${ASK_REFERENCE_SIGIL}${id}`).join(', ')}; ${one ? 'it rests' : 'they rest'}, waiting on you. ${one ? 'It is a question' : 'They are questions'} of Ferretry’s own, so nothing can be written on ${one ? 'it' : 'them'}: answer them in the chat, if you have not. If a command of yours waits for this yes, run the same command again: that puts the question back before them.`;
}

/** And for a yes to a plan of the ferret's: no command asks for that again, an item of its own shows it again. */
export function planNudgeMessage(ids: readonly string[], binary: string): string {
  const one = ids.length === 1;
  return `${AGENDA_NUDGE_MARK} Owner replied about ${ids.map(id => `${ASK_REFERENCE_SIGIL}${id}`).join(', ')}, where a yes to your plan waits; ${one ? 'it rests' : 'they rest'}, waiting on you. Nothing can be written on ${one ? 'it' : 'them'}: put your answer on an item of yours that names the task (\`${binary} agenda add --file f\`), and the yes is asked there again. If the plan changes, write its next version: \`${binary} task spec <task> --file f\`.`;
}

/** How long after a turn ends the transcript is read: the pane shows the end before the last words reach the file (as v4). */
export const AGENDA_NUDGE_SETTLE_MS = 2000;

/** Whitespace folded away, so a message compares equal however a harness wraps or re-flows it. */
const squeezed = (text: string): string => text.replace(/\s+/gu, ' ').trim();

/**
 * Whether a turn's opener is a nudge's own delivery: the opener says what the newest Agenda send said, bare or wrapped
 * (a Claude paste is recorded inside `<pasted_content …>`). A nudge delivered by pointer (a turn file, a queued-message
 * pointer) carries none of its words; the one-nudge cap ({@link nudgeSpent}) is what holds for those.
 */
export function startedByNudge(opener: string, lastNudge: string | undefined): boolean {
  const said = squeezed(lastNudge ?? '');
  return said !== '' && squeezed(opener).includes(said);
}

/** The one nudge a ferret holds: its send and when it was made, as Agenda's own state keeps them. */
export interface NudgeMark {
  readonly sendId: string;
  readonly at: string;
}

/** One send to the ferret, as the check reads the ledger. A withdrawn send (nothing was typed) is not listed. */
export interface NudgeSend {
  readonly sendId: string;
  readonly acceptedAt: string;
  readonly message: string;
  /** Agenda's own words: the send's author is Ferretry's Agenda, or its id is a nudge's. */
  readonly agenda: boolean;
  /** The turn this send started, when it started one: how a "Read the file …/turn-NNN.md" opener finds its send. */
  readonly turn?: number;
  /** The owner wrote it. Absent when the ledger does not say who did. */
  readonly owner?: boolean;
  /**
   * The turn held several messages and one was a person's (the ledger names it `Several`): its text is every message's, each with the banner its
   * sender typed it under, so no one banner opens it and it is found by holding every paragraph of the ledger's words.
   */
  readonly several?: true;
}

/** The part of a ledger row that says who sent it. */
export interface SendAuthor {
  readonly senderKind?: 'human' | 'agent' | 'daemon';
  readonly from?: unknown;
  readonly by?: { readonly kind: string; readonly feature?: string };
}

/** What the ledger calls a turn that held several messages, one of them a person's. */
const SEVERAL = 'Several';

/**
 * Whether the owner wrote a send. The ledger says `human` for anything sent without a sending ferret, Board's and Lessons' notices included:
 * a named author that is not the owner and a Ferretry feature are none of them the owner's. A turn of SEVERAL messages one of which is a
 * person's is the owner's too: the ledger names it so exactly when a person's message is in it, and no ferret's or part's messages alone.
 */
export const sentByOwner = (send: SendAuthor): boolean =>
  send.senderKind === 'human' &&
  send.from === undefined &&
  (send.by === undefined ||
    (send.by.kind === 'owner' && (send.by.feature === undefined || send.by.feature === SEVERAL)));

/** Whether the ledger names the send a turn of several messages with a person's among them. */
export const sentSeveral = (send: Pick<SendAuthor, 'by'>): boolean =>
  send.by?.kind === 'owner' && send.by.feature === SEVERAL;

/** Where the cap is kept: Agenda's own small state, so a restart does not reset it. */
export interface NudgeStore {
  mark(ferret: string): Promise<NudgeMark | undefined>;
  /** Records the nudge when the ferret still holds `replacing` (or none); whether this call took it. */
  reserve(ferret: string, taken: NudgeMark, replacing: string | undefined): Promise<boolean>;
  /** Takes back a nudge whose send failed, so nothing was nudged. */
  release(ferret: string, sendId: string): Promise<void>;
}

/**
 * THE CAP: at most one nudge per ferret until a message that is not Agenda's (the owner, a peer, a notice) reaches it.
 * A turn a nudge started often ends on a "Next steps: You: …" line again; without the cap that is a nudge every turn.
 */
export function nudgeSpent(mark: NudgeMark | undefined, sends: readonly NudgeSend[]): boolean {
  if (mark === undefined) return false;
  const since = Date.parse(mark.at);
  return !sends.some(send => !send.agenda && Date.parse(send.acceptedAt) > since);
}

/** The words of the newest Agenda send, and how many Agenda sends the ferret has had. */
export function agendaSends(sends: readonly NudgeSend[]): {
  readonly newest: string | undefined;
  readonly count: number;
} {
  const own = sends.filter(send => send.agenda).sort((a, b) => Date.parse(a.acceptedAt) - Date.parse(b.acceptedAt));
  return { newest: own.at(-1)?.message, count: own.length };
}

/** The send id of the one nudge a reply may get: keyed on the reply (its digest), so a state flicker never nudges it twice. */
export const agendaNudgeSendId = (ferret: string, reply: string, count: number): string =>
  `${AGENDA_NUDGE_ID_PREFIX}${ferret}-${createHash('sha256').update(reply).digest('hex').slice(0, 16)}-${count}`;

/**
 * A send the port did not accept, with the code Conversation answered. The code is what tells "nothing was typed" from
 * "typed, landing not proven": see {@link nothingTyped}.
 */
export class NudgeSendFailure extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'NudgeSendFailure';
  }
}

/** The answers that prove nothing reached the ferret's box: a refusal, a draft in the way, a launch in flight. */
const NOTHING_TYPED: ReadonlySet<string> = new Set([
  'send_refused',
  'not_found',
  'composer_occupied',
  'session_launching',
  'invalid',
]);

/**
 * Whether a failed send is KNOWN to have typed nothing, so the cap may be given back. Anything else (`send_unconfirmed`,
 * a `session_send_failed` whose record is kept, a code not listed, a throw that is not a {@link NudgeSendFailure}) may
 * have reached the prompt, and keeps the mark: an under-nudge is harmless, a nudge loop spends the owner's model.
 */
export const nothingTyped = (error: unknown): boolean =>
  error instanceof NudgeSendFailure && NOTHING_TYPED.has(error.code);

/** What the check reads and how it sends. */
export interface AgendaNudgePorts extends NudgeStore {
  /** Whether the Topics plugin is on, asked at each turn end: off, no sentence sends a ferret to a topic. Absent: on. */
  readonly topicsLive?: () => boolean;
  /** The machine's switch (`agenda.yaml` `agendaNudge`), read per turn so turning it off is immediate. */
  readonly enabled: () => boolean;
  /** The ferret, or `undefined` when it cannot be read. */
  readonly subject: (ferret: string) => Promise<NudgeSubject | undefined>;
  /** The newest transcript events, oldest first; empty when none can be proved to be the ferret's. */
  readonly tail: (ferret: string, limit: number) => Promise<readonly TranscriptEvent[]>;
  /** What has been sent to the ferret, from the send ledger. */
  readonly sends: (ferret: string) => Promise<readonly NudgeSend[]>;
  /** The typed words of the owner's answer on one item of the ferret's (`A5`), or nothing: read only for an answer message. Absent: no answer is the owner's own. */
  readonly typedOn?: (ferret: string, item: string) => Promise<string | undefined>;
  /** The ferret's items that are with it after a reply of the owner (`AskRow.reply`, arrived): read only for a turn an answer opened. Absent: none. */
  readonly replied?: (ferret: string) => Promise<readonly string[]>;
  /** Which of these items are questions of the program's own, which no ferret writes on, and whether each still waits on its ferret. Absent: none is. */
  readonly questions?: (
    items: readonly string[],
  ) => Promise<readonly { readonly id: string; readonly rests: boolean; readonly plan?: boolean }[]>;
  /** The ferret's turn documents, read only for a turn opened by a "Read the file" pointer. Absent: such a turn is unknown, so unchecked. */
  readonly turnDocuments?: (ferret: string) => Promise<readonly NudgeTurnDocument[]>;
  /**
   * Whether the ferret is in a round again, asked once the wait is over. A turn end can be announced before the ferret's first message is in
   * (its launch counts as a round, and the first look at an idle screen ends it), and the words the check then reads are already the first
   * REAL turn, still going on. A ferret that works has not ended anything. Absent: never.
   */
  readonly working?: (ferret: string) => Promise<boolean>;
  /** Lets this long pass. */
  readonly pause: (ms: number) => Promise<void>;
  /** Now, as an instant. */
  readonly now: () => string;
  /** The send; the same id twice is one message. Throws a {@link NudgeSendFailure} for an answer that is not an acceptance. */
  readonly send: (ferret: string, sendId: string, message: string) => Promise<void>;
}

/** Runs the check at a turn end. A send that may have been typed keeps its mark.  A check that cannot read the transcript says nothing rather than guessing. */
export class AgendaTurnNudge {
  constructor(
    private readonly ports: AgendaNudgePorts,
    private readonly binary: string,
  ) {}

  /** Checks the ferret's turn that just ended; whether a nudge was sent. */
  async check(ferret: string): Promise<boolean> {
    if (!this.ports.enabled()) return false;
    const subject = await this.ports.subject(ferret);
    if (subject === undefined) return false;
    // A helper is checked for one thing only: an item of its own that the owner replied to. With none, nothing of it is read.
    if (subject.parent && (!subject.agenda || ((await this.ports.replied?.(ferret)) ?? []).length === 0)) return false;
    await this.ports.pause(AGENDA_NUDGE_SETTLE_MS);
    const mark = await this.ports.mark(ferret);
    const sends = await this.ports.sends(ferret);
    if (nudgeSpent(mark, sends)) return false;
    let finished = finishedTurn(await this.ports.tail(ferret, AGENDA_NUDGE_TAIL), sends);
    if (finished === undefined) return false;
    if (finished.reply === '') {
      // On a busy computer the last words may reach the transcript later than the first wait: look once more before telling a ferret that
      // its turn ended with no word. Words there are an ordinary turn.
      await this.ports.pause(AGENDA_NUDGE_SETTLE_MS);
      finished = finishedTurn(await this.ports.tail(ferret, AGENDA_NUDGE_TAIL), sends);
      if (finished === undefined) return false;
    }
    if ((await this.ports.working?.(ferret)) === true) return false;
    const own = agendaSends(sends);
    const pointer = parseHandoffPointer(finished.opener);
    const named = pointer?.kind === 'turn' && sends.some(send => !send.agenda && send.turn === pointer.turn);
    const documents = pointer?.kind === 'turn' && !named ? ((await this.ports.turnDocuments?.(ferret)) ?? []) : [];
    const typedOn = this.ports.typedOn;
    const words = turnWords(finished.opener, sends, documents);
    const answered = subject.agenda ? answeredIn(words) : [];
    const replied =
      answered.length > 0 || (subject.parent && finished.discussed.length > 0)
        ? ((await this.ports.replied?.(ferret)) ?? [])
        : [];
    const silentOn = answered.filter(id => replied.includes(id));
    const byOwner =
      openedByOwner(finished.opener, sends, subject.mode, documents) ||
      (typedOn !== undefined && (await answeredWithTypedWords(words, item => typedOn(ferret, item))));
    const questions =
      subject.agenda && finished.discussed.length > 0 ? ((await this.ports.questions?.(finished.discussed)) ?? []) : [];
    const general = attentionNudge(
      { ...finished, discussed: finished.discussed.filter(id => !questions.some(each => each.id === id)) },
      subject,
      this.binary,
      own.newest,
      byOwner,
      this.ports.topicsLive?.() ?? true,
      askedSomething(words) && !onlyReceives(words, finished),
    );
    const resting = questions.filter(each => each.rests && each.plan !== true).map(each => each.id);
    const plans = questions.filter(each => each.rests && each.plan === true).map(each => each.id);
    // A helper hears nothing else of this check, so words on an item of its own are named here; any other ferret hears of them above.
    const written =
      subject.parent && subject.agenda
        ? finished.discussed.filter(id => !questions.some(each => each.id === id) && replied.includes(id))
        : [];
    const reminder =
      silentOn.length > 0
        ? repliedNudgeMessage(silentOn, this.binary)
        : resting.length > 0
          ? questionNudgeMessage(resting)
          : plans.length > 0
            ? planNudgeMessage(plans, this.binary)
            : written.length > 0
              ? discussionNudgeMessage(written, this.binary)
              : undefined;
    // What it asked in its reply stands beside the reminder; that its answer stands only in the chat is what the reminder says already, and is right for
    // a question of the program's.
    const message =
      reminder === undefined
        ? questions.length > 0 && (general?.asks.length ?? 0) === 0
          ? undefined
          : general?.message
        : (general?.asks.length ?? 0) === 0
          ? reminder
          : `${reminder}\n${general?.message.slice(AGENDA_NUDGE_MARK.length).trim()}`;
    if (message === undefined) return false;
    const sendId = agendaNudgeSendId(ferret, finished.reply, own.count);
    if (!(await this.ports.reserve(ferret, { sendId, at: this.ports.now() }, mark?.sendId))) return false;
    try {
      await this.ports.send(ferret, sendId, message);
    } catch (error) {
      if (nothingTyped(error)) await this.ports.release(ferret, sendId).catch(() => undefined);
      throw error;
    }
    return true;
  }
}
