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
const EARLIER: readonly string[] = [];
const PARTS: readonly { readonly part: string; readonly notes: Readonly<Record<'on' | 'off', string>> }[] = [
  { part: 'Agenda', notes: AGENDA_NOTES },
  { part: 'Work', notes: WORK_NOTES },
  { part: 'Topics', notes: TOPICS_NOTES },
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
 * owner's own words may say "stop, do the other thing", so the owner's sentence says only who and never "go on". The ferret's sentence names it
 * (its own pattern below); the other two are word for word.
 */
export const CUT_NOTES = {
  owner: 'Your step was interrupted by the owner.',
  ferretry: 'Your step was interrupted by Ferretry itself, not by the owner. Go on with your work after reading this.',
} as const;
/** The sentence for a cut by a ferret: its name goes in, which is why it is a pattern when taken off again. */
export const cutByFerretNote = (name: string): string =>
  `Your step was interrupted by ferret ${name}, not by the owner. Go on with your work after reading this.`;
const CUT_BY_FERRET =
  /\n\nFrom Ferretry, not from the owner: Your step was interrupted by ferret [^\n,]{1,80}, not by the owner\. Go on with your work after reading this\.$/u;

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
  [...NOTES, ...Object.values(CUT_NOTES)].map(carriedNote).find(note => words.endsWith(note)) ??
  CUT_BY_FERRET.exec(words)?.[0];

const NOTE_SEND = 'with-next-';

/** The send id of such a note: what it is for, and when. */
export const carriedNoteId = (what: string, at: string): string => `${NOTE_SEND}${what}-${at}`;

/** Whether a row of the send record is such a note: Ferretry's own, under such an id (a sender may choose its id, never that Ferretry wrote it). */
export const isCarriedNoteSend = (row: {
  readonly sendId: string;
  readonly by?: { readonly kind: string } | undefined;
}): boolean => row.by?.kind === 'ferretry' && row.sendId.startsWith(NOTE_SEND);
