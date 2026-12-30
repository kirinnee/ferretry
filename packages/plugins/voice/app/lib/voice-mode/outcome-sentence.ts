import { BEHIND_BOX_CODE, SPEED_CODES, type TurnOutcome } from '../../../contract/index.ts';

/** What the machine says about a turn that ended badly. A good turn needs no sentence: the chat shows the message. */
const OUTCOME_SENTENCE: Readonly<Record<string, string>> = {
  dropped: 'No words that time.',
  failed: 'The machine could not turn that into words. Try again.',
  cancelled: 'The machine did not hear back from this device, so nothing was sent.',
};

/** Dropped on purpose (backchannel, a bare stop, the reply's own words), or shown as a chip with the person's words (another voice, too short): no sentence. */
const SILENT_CODES: ReadonlySet<string> = new Set([
  'backchannel',
  'stop_word',
  'echo',
  'other_speaker',
  'speaker_unsure',
  ...Object.values(SPEED_CODES),
]);

/** A turn the machine was too late with and gave up: what was said is NOT sent, and the person is asked out loud to say it again. */
export const NOT_SENT_SENTENCE = 'That was not sent. Please say it again.';

/** The message is kept, but waits for text in the ferret's own box: without a word the person would only hear silence. */
export const BEHIND_BOX_SENTENCE =
  'Your message is waiting: the ferret’s message box holds text that was not sent. Send or clear it in the chat.';

/**
 * The sentence for how the last turn ended, or `null` for nothing. A backchannel ("mm-hm"), a bare stop word said over the
 * reply, or the reply's own words heard back (`echo`) is dropped by the machine on purpose (noise plan N1, voice echo fix): it
 * was never meant as a message (a stop already cut the reply), so nothing is said about it.
 */
export const outcomeSentence = (last: TurnOutcome): string | null =>
  SILENT_CODES.has(last.code ?? '')
    ? null
    : last.code === BEHIND_BOX_CODE
      ? BEHIND_BOX_SENTENCE
      : last.outcome === 'failed' && (last.code === 'engine_behind' || last.code === 'engine_timeout')
        ? NOT_SENT_SENTENCE
        : (OUTCOME_SENTENCE[last.outcome] ?? null);
