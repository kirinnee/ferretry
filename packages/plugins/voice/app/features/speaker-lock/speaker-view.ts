/**
 * SPEAKER LOCK, WHAT THE PAGE SAYS (owner order 2026-12-15). Pure: a snapshot's `speaker` key becomes the words and the one
 * question the page draws, and nothing here touches a stream, a store or a screen.
 *
 * Every sentence is short on purpose. A snapshot with NO `speaker` key (a machine that does not know the lock, or a stream that did
 * not ask) draws nothing at all: the page behaves as it did before the lock.
 */
import {
  SPEAKER_ASK_SENTENCE,
  SPEAKER_DROP_CODES,
  type SpeakerAnswer,
  ECHO_DROP_CODE,
  type NotSentCode,
  type SpeakerSnapshot,
} from '../../../contract/index.ts';

export { SPEAKER_ASK_SENTENCE };

/** The lock mark's sentence: `learning` and `locked` only (`off` and a missing key say nothing; the others are a note, once). */
const LOCK_SENTENCES = {
  learning: 'Learning your voice…',
  locked: 'Locked to your voice',
} as const;

/** After "It's me" the voiceprint is learned again from the person's next turns: say so, and what to do. */
const RELEARN_SENTENCE = 'Learning your voice — say a sentence';

/** Why every voice is heard although the person asked for one, and `joined`: the end of `coming`, once the lock holds their voice. */
export type SpeakerNote = 'unavailable' | 'coming' | 'failed' | 'joined';
/** The notes' words: each is said once per voice-mode session (the machine logs why). */
export const NOTE_SENTENCES: Readonly<Record<SpeakerNote, string>> = {
  unavailable: '"Only my voice" can\'t run on this machine, so every voice is heard.',
  coming: '"Only my voice" is still being downloaded. Until then this call hears every voice.',
  failed: '"Only my voice" could not be downloaded, so this call hears every voice. Ferretry tries again later.',
  joined: 'From now on only your voice is heard.',
};

/** Why, on the chip of a turn that was not sent. */
export const NOT_SENT_LABELS: Readonly<Record<NotSentCode, string>> = {
  [ECHO_DROP_CODE]: 'not sent, sounded like the reply',
  [SPEAKER_DROP_CODES.other]: 'not sent, another voice',
  [SPEAKER_DROP_CODES.unsure]: 'not sent, too short',
};

/** The small label on words the machine holds for more speech (an unfinished sentence, or a turn too short to tell): one message, not sent yet. */
export const HELD_LABEL = 'Not sent yet';

/** The three answers, in the order they are drawn, with their button words. */
export const ASK_ANSWERS: readonly { readonly answer: SpeakerAnswer; readonly label: string }[] = [
  { answer: 'me', label: "It's me" },
  { answer: 'admit', label: 'Let them in' },
  { answer: 'ignore', label: 'Ignore them' },
];

/** What the panel draws for one snapshot's `speaker` key. */
export interface SpeakerView {
  /** The status line's words, or `null` for none. */
  readonly status: string | null;
  /** The lock state the status stands for (a hook for the page's own markup). */
  readonly lock: SpeakerSnapshot['lock'] | null;
  /** Why the lock does not run in this call, or not yet; `null` when it does, or was not asked for. */
  readonly note: Exclude<SpeakerNote, 'joined'> | null;
  /** The open question's id, unless the person has already answered it here. */
  readonly ask: number | null;
}

export const HIDDEN: SpeakerView = { status: null, lock: null, note: null, ask: null };

/**
 * `speaker` is the snapshot's key (or `undefined` when it has none); `answered` are the ask ids this stream was already answered.
 * `relearning`: the person answered "It's me" and the lock has not locked again yet, so `learning` asks for a sentence.
 */
export function speakerView(
  speaker: SpeakerSnapshot | undefined,
  answered: ReadonlySet<number>,
  relearning = false,
): SpeakerView {
  if (speaker === undefined) return HIDDEN;
  const status =
    speaker.lock === 'learning' && relearning
      ? RELEARN_SENTENCE
      : speaker.lock === 'learning' || speaker.lock === 'locked'
        ? LOCK_SENTENCES[speaker.lock]
        : null;
  // A lock that is off or cannot run has no one to ask about.
  const asking = speaker.lock === 'learning' || speaker.lock === 'locked';
  return {
    status,
    lock: speaker.lock,
    note:
      speaker.lock === 'unavailable' || speaker.lock === 'coming' || speaker.lock === 'failed' ? speaker.lock : null,
    ask: asking && speaker.ask !== undefined && !answered.has(speaker.ask) ? speaker.ask : null,
  };
}

/** The label for a turn that was not sent, from the code the machine gave. */
export const notSentLabel = (code: NotSentCode): string => NOT_SENT_LABELS[code];
