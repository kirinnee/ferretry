import { STREAM_CLOSES, VoiceEngineError } from '../../../contract/index.ts';
import { TurnUnavailable } from '../google/turns.ts';
import { wasStopped } from '../native/stopped.ts';

/** Sentences a person reads, one per refusal code. None carries a transcript. */
const SENTENCES: Readonly<Record<string, string>> = {
  engine_behind: 'This machine is too busy to keep up, so that turn was lost. Say it again.',
  engine_timeout: 'This machine took too long to turn that into words, so that turn was lost. Say it again.',
  engine_stopped: 'The speech engine stopped on this machine, so that turn was lost. Say it again.',
  engine_overloaded: 'This machine is overloaded: three turns in a row were lost.',
  voice_no_memory: 'This machine does not have enough free memory to load speech right now.',
  voice_not_ready: 'Speech is not installed on this machine yet.',
  voice_busy: 'Another voice chat already holds this ferret.',
  voice_unavailable: 'Voice chat cannot send messages on this machine right now.',
  engine_failed: 'Speech could not start on this machine.',
  codec_failed: 'The sound codec stopped on this machine, so the voice stream ended.',
  send_refused: 'The machine could not hand that message to the ferret.',
  phone_silent: 'The device stopped answering, so that message was not sent.',
  no_words: 'No words were heard.',
  fleet_not_granted:
    'This device may not use the agent fleet, so voice chat cannot send to a ferret. Voice chat needs both the voice and the fleet permissions.',
  ferret_unknown: 'No single ferret goes by that name on this machine.',
};
/** The close each refusal ends the stream with; any other refusal is a failure on the machine. */
export const CLOSE_FOR: Readonly<Record<string, { readonly code: number; readonly reason: string }>> = {
  engine_overloaded: STREAM_CLOSES.overloaded,
  voice_busy: STREAM_CLOSES.busy,
  fleet_not_granted: STREAM_CLOSES.forbidden,
  voice_no_memory: STREAM_CLOSES.noRoom,
};
export const sentenceOf = (code: string): string => SENTENCES[code] ?? 'Something went wrong on the machine.';

/** The refusal's own sentence, where it knows more than its code does: how much memory voice needs and how much there is (`room-keeper.ts`). */
export const ownWords = (error: unknown): string | undefined =>
  error instanceof VoiceEngineError && error.code === 'no_memory' ? error.message : undefined;

/** The final decode did not answer within its budget. */
export class StreamTimeout extends Error {}

/** The refusal code a failed engine call becomes. */
export function codeOf(error: unknown): string {
  if (error instanceof StreamTimeout) return 'engine_timeout';
  // Another chat held the one transcriber for the whole wait: this turn is lost, the healthy engine and this stream are not.
  if (error instanceof TurnUnavailable) return 'engine_behind';
  // A speech host that stopped (a crash, a deadline) loses THIS turn; the engine starts a new one, and after three in a row falls back.
  if (wasStopped(error)) return 'engine_stopped';
  if (error instanceof VoiceEngineError) {
    if (error.code === 'no_memory') return 'voice_no_memory';
    if (error.code === 'not_ready') return 'voice_not_ready';
    return 'engine_failed';
  }
  return 'engine_failed';
}
