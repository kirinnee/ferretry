import { SPEED_CODES, type TurnOutcome } from '../../../contract/index.ts';

/** A voice was heard and no word came of it. Shown, never spoken, and not while the reply is being read (`voice-mode-panel.tsx`). */
export const NOT_CAUGHT_SENTENCE = 'I did not catch that. Say it again.';

/** What the machine says about a turn that ended badly. A good turn needs no sentence: the chat shows the message. */
const OUTCOME_SENTENCE: Readonly<Record<string, string>> = {
  dropped: NOT_CAUGHT_SENTENCE,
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

/**
 * The sentence for how the last turn ended, or `null` for nothing. A backchannel ("mm-hm"), a bare stop word said over the
 * reply, or the reply's own words heard back (`echo`) is dropped by the machine on purpose (noise plan N1, voice echo fix): it
 * was never meant as a message (a stop already cut the reply), so nothing is said about it.
 */
export const outcomeSentence = (last: TurnOutcome): string | null =>
  SILENT_CODES.has(last.code ?? '')
    ? null
    : last.outcome === 'failed' && (last.code === 'engine_behind' || last.code === 'engine_timeout')
      ? NOT_SENT_SENTENCE
      : (OUTCOME_SENTENCE[last.outcome] ?? null);
