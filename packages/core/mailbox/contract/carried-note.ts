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
  on: 'Agenda is now ON for you. The agenda part of your instructions holds again, from this message on. If you were started without it, read it now: fy instructions --text agenda',
  off: 'Agenda is OFF for you. This stands over the agenda part of your instructions: answer in this chat, the answer first, your questions too, and make no new agenda item. Are you asked to put something on the agenda: say that it is off for you and is turned on under Options, Agenda, and give the thing itself here. Your open items stay. `fy notify` only for a blocker. Passwords, codes and approvals go as before.',
} as const;
/** Work (the Board's tasks) switched for one ferret: `fy task new` is refused while off; what it holds goes on. */
export const WORK_NOTES = {
  on: 'Work is now ON for you. The work part of your instructions holds again, from this message on. If you were started without it, read it now: fy instructions --text work',
  off: 'Work is OFF for you. This stands over the work part of your instructions: make no new task (`fy task new` is refused); the tasks you hold stay and go on, and your pull request still moves its task. Passwords, codes and approvals go as before.',
} as const;
/** Topics switched for one ferret: `fy topic new` is refused while off; open topics stay. */
export const TOPICS_NOTES = {
  on: 'Topics are now ON for you. The topics part of your instructions holds again, from this message on. If you were started without it, read it now: fy instructions --text topics',
  off: 'Topics are OFF for you. This stands over the topics part of your instructions: make no new topic (`fy topic new` is refused); your open topics stay. Passwords, codes and approvals go as before.',
} as const;
/** Sentences that were reworded: the messages that carried them still lose them, under the part they spoke for. */
const EARLIER: readonly { readonly part: string; readonly words: string }[] = [
  {
    part: 'Agenda',
    words: 'Agenda is now ON for you. The agenda part of your instructions holds again, from this message on.',
  },
  {
    part: 'Work',
    words: 'Work is now ON for you. The work part of your instructions holds again, from this message on.',
  },
  {
    part: 'Topics',
    words: 'Topics are now ON for you. The topics part of your instructions holds again, from this message on.',
  },
];
const PARTS: readonly { readonly part: string; readonly notes: Readonly<Record<'on' | 'off', string>> }[] = [
  { part: 'Agenda', notes: AGENDA_NOTES },
  { part: 'Work', notes: WORK_NOTES },
  { part: 'Topics', notes: TOPICS_NOTES },
];
const NOTES: readonly string[] = [
  ...PARTS.flatMap(({ notes }) => Object.values(notes)),
  ...EARLIER.map(each => each.words),
];

/** Which part of Ferretry a note speaks for: only the newest note of each part waits (Agenda off then Work off are two lines, off-on-off is one). */
export const partOfNote = (words: string): string | undefined =>
  PARTS.find(({ notes }) => Object.values(notes).includes(words))?.part ??
  EARLIER.find(each => each.words === words)?.part;

/** Whether these words are one of the notes: nothing else may be left for a next message, because nothing else comes off again. */
export const isCarriedNote = (words: string): boolean => NOTES.includes(words);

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
const noteUnder = (words: string): string | undefined => NOTES.map(carriedNote).find(note => words.endsWith(note));

const NOTE_SEND = 'with-next-';

/** The send id of such a note: what it is for, and when. */
export const carriedNoteId = (what: string, at: string): string => `${NOTE_SEND}${what}-${at}`;

/** Whether a row of the send record is such a note: Ferretry's own, under such an id (a sender may choose its id, never that Ferretry wrote it). */
export const isCarriedNoteSend = (row: {
  readonly sendId: string;
  readonly by?: { readonly kind: string } | undefined;
}): boolean => row.by?.kind === 'ferretry' && row.sendId.startsWith(NOTE_SEND);
