/**
 * A NOTE OF FERRETRY'S THAT GOES WITH THE NEXT MESSAGE: it starts no turn and stands under the sender's own words in the same delivery (a
 * switch that was pressed for this ferret). The agent reads whose words they are from the opening; the app takes the note off again, so a
 * person's bubble holds what they typed. Written and read in this one place.
 *
 * ONLY THE SENTENCES OF THIS LIST ARE EVER TAKEN OFF, word for word. A ferret, or a text somebody pastes, may write the same opening with words
 * of its own under a message: the owner must see everything his agent was told, so such a line stays where it is. A sentence that is reworded
 * stays in `EARLIER`, for the messages that carried it.
 */
export const AGENDA_NOTES = {
  on: 'Agenda is now ON for you. The agenda part of your instructions holds again, from this message on.',
  off: 'Agenda is OFF for you. This stands over the agenda part of your instructions: answer in this chat, the answer first, your questions too, and make no new agenda item. Are you asked to put something on the agenda: say that it is off for you and is turned on under Options, Agenda, and give the thing itself here. Your open items stay. `fy notify` only for a blocker. Passwords, codes and approvals go as before.',
} as const;
/** Work (the Board's tasks) switched for one ferret: `fy task new` is refused while off; what it holds goes on. */
export const WORK_NOTES = {
  on: 'Work is now ON for you. The work part of your instructions holds again, from this message on.',
  off: 'Work is OFF for you. This stands over the work part of your instructions: make no new task (`fy task new` is refused); the tasks you hold stay and go on, and your pull request still moves its task. Passwords, codes and approvals go as before.',
} as const;
/** Topics switched for one ferret: `fy topic new` is refused while off; open topics stay. */
export const TOPICS_NOTES = {
  on: 'Topics are now ON for you. The topics part of your instructions holds again, from this message on.',
  off: 'Topics are OFF for you. This stands over the topics part of your instructions: make no new topic (`fy topic new` is refused); your open topics stay. Passwords, codes and approvals go as before.',
} as const;
/** A ferret that drew in its chat in a language that is no longer drawn: told once, with the next message it gets anyway. */
export const DRAWING_NOTES = {
  old: 'Mermaid and fy-render are no longer drawn: what you wrote shows as code in your chat. From now on write graph, sequence, state or chart, or interactive for a script of your own (`fy render guide`).',
} as const;
/** Some of Ferretry's own rules are others than this ferret read at its start: told once for each change, whatever number of them changed. */
export const RULES_NOTES = {
  changed:
    'Ferretry changed some of its own rules since you read them. Before you go on, read the new words once: `fy instructions --text changed`. They replace the old ones.',
} as const;
/** The Git account of the folder a ferret works in went, or Git works there again. Git accounts says the same words (a row compares them): `back` takes the place of a `gone` that still waits. */
export const GIT_ACCOUNT_NOTES = {
  gone: 'Git has no account of Ferretry in this folder any more: `git push` over ssh is refused, and your commits keep the last name and are not signed. If your work needs it, tell the person: once this folder is in one project with a linked account it works again at once, without a restart.',
  back: 'Git works in this folder now, whatever you were told before about a missing account: commit and push as usual. A push that is closed here says so itself.',
} as const;
/**
 * The writing prompt in effect changed (Writing says the same words, a row compares them). Not exported on purpose: the sentence is Writing's, and the
 * Mailbox only has to know it for the part it belongs to.
 */
const WRITING_NOTES = {
  changed:
    'Ferretry changed the writing prompt the owner set. Before your next task title or spec, agenda ask, topic page or title, run `fy writing` and follow what it prints in place of the prompt you were given. No reply is needed; carry on with your work.',
} as const;
const EARLIER: readonly string[] = [];
const PARTS: readonly { readonly part: string; readonly notes: Readonly<Record<string, string>> }[] = [
  { part: 'Agenda', notes: AGENDA_NOTES },
  { part: 'Work', notes: WORK_NOTES },
  { part: 'Topics', notes: TOPICS_NOTES },
  { part: 'Drawings', notes: DRAWING_NOTES },
  { part: 'Rules', notes: RULES_NOTES },
  { part: 'Git accounts', notes: GIT_ACCOUNT_NOTES },
  { part: 'Writing', notes: WRITING_NOTES },
];
const NOTES: readonly string[] = [...PARTS.flatMap(({ notes }) => Object.values(notes)), ...EARLIER];

/** Which part of Ferretry a note speaks for: only the newest note of each part waits (Agenda off then Work off are two lines, off-on-off is one). */
export const partOfNote = (words: string): string | undefined =>
  PARTS.find(({ notes }) => Object.values(notes).includes(words))?.part ??
  (EARLIER.includes(words) ? 'Agenda' : undefined);

/** Whether these words are one of the notes: nothing else may be left for a next message, because nothing else comes off again. */
export const isCarriedNote = (words: string): boolean => NOTES.includes(words);

/**
 * WHO CUT THE STEP (a `send --now` that pressed the stop key), said to the ferret that was cut. It stands UNDER the words like any carried note, never
 * before them: the chat knows a ferret's message by its first line, and a line in front would turn a lead's words into the owner's own bubble. The
 * owner's own words may say "stop, do the other thing", so the owner's sentence says only who and never "go on". A ferret is not NAMED in its
 * sentence (a name may hold blanks and dots, so no pattern could tell it from words): the banner in the first line names it already. All three
 * are word for word, like every note here.
 */
export const CUT_NOTES = {
  owner: 'Your step was interrupted by the owner.',
  ferret:
    'Your step was interrupted by the ferret that sent this message, not by the owner. Go on with your work after reading this.',
  ferretry: 'Your step was interrupted by Ferretry itself, not by the owner. Go on with your work after reading this.',
} as const;

/** The note as it is typed: under the sender's words, on one line. */
export const carriedNote = (words: string): string => `\n\nFrom Ferretry, not from the owner: ${words}`;

/** A delivered message without the notes under it; Claude Code may have closed its paste mark behind them. */
export const withoutCarriedNotes = (text: string): string => {
  const whole = text.trimEnd();
  const closed = /<\/pasted_content[^>]*>$/u.exec(whole)?.index ?? whole.length;
  let words = whole.slice(0, closed).trimEnd();
  const end = words.length;
  for (let note = noteUnder(words); note !== undefined; note = noteUnder(words)) words = words.slice(0, -note.length);
  return words.length === end ? text : words + text.slice(end);
};
const noteUnder = (words: string): string | undefined =>
  [...NOTES, ...Object.values(CUT_NOTES)].map(carriedNote).find(note => words.endsWith(note));

const NOTE_SEND = 'with-next-';

/** The send id of such a note: what it is for, and when. */
export const carriedNoteId = (what: string, at: string): string => `${NOTE_SEND}${what}-${at}`;

/** Whether a row of the send record is such a note: Ferretry's own, under such an id (a sender may choose its id, never that Ferretry wrote it). */
export const isCarriedNoteSend = (row: {
  readonly sendId: string;
  readonly by?: { readonly kind: string } | undefined;
}): boolean => row.by?.kind === 'ferretry' && row.sendId.startsWith(NOTE_SEND);
