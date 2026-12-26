/**
 * A NOTE OF FERRETRY'S THAT GOES WITH THE NEXT MESSAGE: it starts no turn and stands under the sender's own words in the same delivery (a
 * switch that was pressed for this ferret). The agent reads whose words they are from the opening; the app takes the note off again, so a
 * person's bubble holds what they typed. Written and read in this one place.
 */
const OPENING = '\n\nFrom Ferretry, not from the owner: ';
/** The last such notes of a text, one line each; Claude Code may have closed its paste mark behind them. */
const AT_THE_END = /(?:\n\nFrom Ferretry, not from the owner: [^\n]*)+(?=\s*(?:<\/pasted_content[^>]*>)?\s*$)/u;

/** The note as it is typed: under the sender's words, on one line. */
export const carriedNote = (words: string): string => `${OPENING}${words.replace(/\s+/gu, ' ').trim()}`;

/** A delivered message without the notes under it. */
export const withoutCarriedNotes = (text: string): string => text.replace(AT_THE_END, '');

const NOTE_SEND = 'with-next-';

/** The send id of such a note: what it is for, and when. */
export const carriedNoteId = (what: string, at: string): string => `${NOTE_SEND}${what}-${at}`;

/** Whether a row of the send record is such a note: Ferretry's own, under such an id (a sender may choose its id, never that Ferretry wrote it). */
export const isCarriedNoteSend = (row: {
  readonly sendId: string;
  readonly by?: { readonly kind: string } | undefined;
}): boolean => row.by?.kind === 'ferretry' && row.sendId.startsWith(NOTE_SEND);
