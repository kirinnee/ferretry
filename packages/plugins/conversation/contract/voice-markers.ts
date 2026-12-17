/**
 * THE VOICE MARKERS: the notes voice mode puts in front of a person's words, as TYPED parts. One grammar, written by
 * Voice and read by everything that shows a message's text (the chat, search, the conversation list and previews), so no
 * surface prints a raw `(voice)` or `[cut after: …]` again. It lives in Conversation's contract beside `voice-tag.ts`,
 * because the chat and the daemon's readers are who first meet the text and Voice imports it.
 *
 * THE AGENT STILL GETS THE SAME WORDS. A harness reads only text, so the markers stay in the text it is sent; what changes
 * is that each is one exact, recognisable shape with one writer and one reader here, instead of a string several files
 * spell and none checks.
 *
 *   entry   `(voice mode on) `                      rides the FIRST spoken turn of a voice-mode session, between the cut note and
 *                                                    `(voice) `. Nothing is sent when voice mode starts or stops; voice mode is OFF
 *                                                    implicitly, by a message that does not start with `(voice)`.
 *   cut     `[cut after: "…last words heard"]`       where the person cut a reply off: only the last few words heard (the ferret has its own
 *                                                    reply, so the rest is implied); nothing is sent when all of it was heard.
 *   spoken  `(voice) words`                          the person's words were spoken aloud and transcribed.
 *
 * A message is read as: an optional cut note, then an optional `(voice mode on) `, then `(voice) ` and the words. A bare
 * `(voice mode on)` followed by anything else reads as an entry with no words. Anything else is the person's own text, unchanged. PURE AND TOTAL: any string returns, nothing is kept or logged.
 */

/** What a spoken turn starts with (after a cut note, when there is one). */
export const VOICE_SPOKEN_PREFIX = '(voice) ';
/** What marks the first spoken turn of a voice-mode session (after a cut note, before `(voice) `). */
export const VOICE_ENTRY_PREFIX = '(voice mode on)';

/** The most of a cut note's quoted text a chip shows. */
const CHIP_QUOTE_CHARS = 60;

export type VoiceMarker =
  | { readonly kind: 'entry' }
  | { readonly kind: 'spoken' }
  | { readonly kind: 'cut'; readonly heard: string | null };

/** A message read: its markers, in the order they were written, and the person's own words left once they are taken off. */
export interface VoiceMessage {
  readonly markers: readonly VoiceMarker[];
  readonly words: string;
}

/** The cut note in front of a turn: `[cut after: nothing|"…"]`. Quoted text never holds `"` (the writer turns each into `'`). */
const CUT_NOTE = /^\[cut after: (nothing|"[^"]*")\](?: \[interrupted: [^\]]*\])?[ \t]*/u;

const CUT_ONLY_TURN = /^\[cut after: (?:nothing|"[^"]*")\] \[interrupted: /u;

/** Words between the quotes of a note, with a leading `… ` (more was said before) taken off. */
const unquote = (quoted: string): string => quoted.slice(1, -1).replace(/^…/u, '');

/**
 * What the ferret is told after a cut note when the person said NOTHING else (a bare stop, a tap): this is the whole message, so the
 * instruction must say plainly that they interrupted, that the reply is over, and that it waits for them. The reader takes it off with
 * the note, so a chat still shows one chip and no words.
 */
const INTERRUPTED_NOTE =
  '[interrupted: the person stopped you and said nothing else. They said stop on purpose and want you to wait: a tool call cut short just now was them, not a tool guard or an error. Stop here: do not continue or repeat your reply, run no more tools, start or restart no work, stop every background watcher, monitor, timer or loop you started (stop them now; do not wait for them or speak when one fires), and wait for them to speak. Reply only "Waiting." as plain text, with no <voice> line]';

/** Whether this message is one a person's bare stop sent alone (the cut note and the instruction to wait): its reply is shown, never spoken. */
export const isCutOnlyTurn = (text: string): boolean => CUT_ONLY_TURN.test(text.trimStart());

/** The message that tells the ferret the person cut it off and said nothing more: the cut note, then the instruction to wait. */
export const formatCutOnlyTurn = (cutNote: string): string => `${cutNote} ${INTERRUPTED_NOTE}`;

/**
 * The text of one spoken turn as the ferret is sent it: the cut note when there is one, then `(voice mode on) ` when this turn
 * announces voice mode, then `(voice) ` and the words.
 */
export const formatSpokenTurn = (words: string, cutNote?: string, announce?: boolean): string =>
  `${cutNote === undefined ? '' : `${cutNote} `}${announce === true ? `${VOICE_ENTRY_PREFIX} ` : ''}${VOICE_SPOKEN_PREFIX}${words}`;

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
    const after = rest.slice(VOICE_ENTRY_PREFIX.length).trimStart();
    markers.push({ kind: 'entry' });
    if (after.startsWith(VOICE_SPOKEN_PREFIX) || after === '(voice)') {
      markers.push({ kind: 'spoken' });
      return { markers, words: after.slice('(voice)'.length).trim() };
    }
    // A bare `(voice mode on)` followed by anything else is an entry with no words.
    return markers.length === 1 ? { markers, words: '' } : null;
  }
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
  if (marker.kind === 'spoken') return 'Spoken';
  return marker.heard === null ? 'You cut in before it was heard' : `You cut in after: '${clip(marker.heard)}'`;
}

/**
 * The text a LIST, PREVIEW or SEARCH shows for a message: the person's words when there are any, else the entry's chip
 * label (`Voice mode on`). A message with no voice marker comes back exactly as it was.
 */
export function quietVoiceText(text: string): string {
  const message = readVoiceMessage(text);
  if (message === null) return text;
  return message.words === '' && message.markers.some(marker => marker.kind === 'entry')
    ? voiceMarkerLabel({ kind: 'entry' })
    : message.words;
}
