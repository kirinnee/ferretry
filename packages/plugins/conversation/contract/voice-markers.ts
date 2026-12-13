/**
 * THE VOICE MARKERS: the three notes voice mode puts in front of a person's words, as TYPED parts. One grammar, written by
 * Voice and read by everything that shows a message's text (the chat, search, the conversation list and previews), so no
 * surface prints a raw `(voice)` or `[cut after: …]` again. It lives in Conversation's contract beside `voice-tag.ts`,
 * because the chat and the daemon's readers are who first meet the text and Voice imports it.
 *
 * THE AGENT STILL GETS THE SAME WORDS. A harness reads only text, so the markers stay in the text it is sent; what changes
 * is that each is one exact, recognisable shape with one writer and one reader here, instead of a string several files
 * spell and none checks.
 *
 *   entry   `(voice mode on) …`                      the one message that switches voice mode on for a conversation; it
 *                                                    carries no words of the person's, only the rules for the ferret.
 *   exit    `(voice mode off) …`                     the one message that tells the ferret voice mode is gone; like the entry it carries no
 *                                                    words of the person's.
 *   cut     `[cut after: "…last words heard"]`       where the person cut a reply off: only the last few words heard (the ferret has its own
 *                                                    reply, so the rest is implied); nothing is sent when all of it was heard.
 *   spoken  `(voice) words`                          the person's words were spoken aloud and transcribed.
 *
 * A message is read as: an optional cut note, then either an entry message or an optional `(voice) ` and the words. Anything
 * else is the person's own text, unchanged. PURE AND TOTAL: any string returns, nothing is kept or logged.
 */

/** What a spoken turn starts with (after a cut note, when there is one). */
export const VOICE_SPOKEN_PREFIX = '(voice) ';
/** What the entry message starts with; the rest of it is the rules the ferret is given. */
export const VOICE_ENTRY_PREFIX = '(voice mode on)';
/** What the exit message starts with; the rest of it tells the ferret to answer in normal text. */
export const VOICE_EXIT_PREFIX = '(voice mode off)';

/** The most of a cut note's quoted text a chip shows. */
const CHIP_QUOTE_CHARS = 60;

export type VoiceMarker =
  | { readonly kind: 'entry' }
  | { readonly kind: 'exit' }
  | { readonly kind: 'spoken' }
  | { readonly kind: 'cut'; readonly heard: string | null };

/** A message read: its markers, in the order they were written, and the person's own words left once they are taken off. */
export interface VoiceMessage {
  readonly markers: readonly VoiceMarker[];
  readonly words: string;
}

/** The cut note in front of a turn: `[cut after: nothing|"…"]`. Quoted text never holds `"` (the writer turns each into `'`). */
const CUT_NOTE = /^\[cut after: (nothing|"[^"]*")\][ \t]*/u;

/** Words between the quotes of a note, with a leading `… ` (more was said before) taken off. */
const unquote = (quoted: string): string => quoted.slice(1, -1).replace(/^…/u, '');

/** The text of one spoken turn as the ferret is sent it: the cut note when there is one, then `(voice) ` and the words. */
export const formatSpokenTurn = (words: string, cutNote?: string): string =>
  `${cutNote === undefined ? '' : `${cutNote} `}${VOICE_SPOKEN_PREFIX}${words}`;

/**
 * The message read as voice markers, or `null` when it carries none (the person's own text, which every surface shows as
 * it is). The entry message has no words: its rules for the ferret are not the person's.
 */
export function readVoiceMessage(text: string): VoiceMessage | null {
  const markers: VoiceMarker[] = [];
  let rest = text.trimStart();
  const cut = CUT_NOTE.exec(rest);
  if (cut !== null) {
    const heard = cut[1] ?? 'nothing';
    markers.push({ kind: 'cut', heard: heard === 'nothing' ? null : unquote(heard) });
    rest = rest.slice(cut[0].length);
  }
  if (rest.startsWith(VOICE_ENTRY_PREFIX)) {
    // A cut note never rides the entry message; one in front of it is somebody's own text.
    return markers.length === 0 ? { markers: [{ kind: 'entry' }], words: '' } : null;
  }
  if (rest.startsWith(VOICE_EXIT_PREFIX))
    return markers.length === 0 ? { markers: [{ kind: 'exit' }], words: '' } : null;
  if (rest.startsWith(VOICE_SPOKEN_PREFIX)) {
    markers.push({ kind: 'spoken' });
    rest = rest.slice(VOICE_SPOKEN_PREFIX.length);
  } else if (rest === '(voice)') {
    markers.push({ kind: 'spoken' });
    rest = '';
  }
  return markers.length === 0 ? null : { markers, words: rest.trim() };
}

const clip = (words: string): string =>
  words.length <= CHIP_QUOTE_CHARS ? words : `${words.slice(0, CHIP_QUOTE_CHARS - 1).trimEnd()}…`;

/** What a quiet chip says for one marker. */
export function voiceMarkerLabel(marker: VoiceMarker): string {
  if (marker.kind === 'entry') return 'Voice mode on';
  if (marker.kind === 'exit') return 'Voice mode off';
  if (marker.kind === 'spoken') return 'Spoken';
  return marker.heard === null ? 'You cut in before it was heard' : `You cut in after: '${clip(marker.heard)}'`;
}

/**
 * The text a LIST, PREVIEW or SEARCH shows for a message: the person's words when there are any, else the entry's or exit's one chip
 * label. A message with no voice marker comes back exactly as it was.
 */
export function quietVoiceText(text: string): string {
  const message = readVoiceMessage(text);
  if (message === null) return text;
  const quiet = message.markers.find(marker => marker.kind === 'entry' || marker.kind === 'exit');
  return quiet === undefined ? message.words : voiceMarkerLabel(quiet);
}
