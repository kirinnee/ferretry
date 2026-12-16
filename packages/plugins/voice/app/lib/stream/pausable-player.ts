import type { SampleCut } from '../../../contract/index.ts';
import type { ReplyPlayer } from './voice-stream.ts';

/**
 * A reply player that can be PAUSED in place (voice noise plan, N1). A loud noise over the reply only freezes it
 * (`barge-confirm.ts`); the machine is told nothing, and words decide whether it is stopped or carries on. Every member is optional,
 * so a plain {@link ReplyPlayer} is already one that cannot pause, and the panel needs no cast to ask.
 */
export interface PausableReplyPlayer extends ReplyPlayer {
  /**
   * Freezes the sound where it is (the audio clock stops: what was scheduled holds its place and `position()` stays put) while the
   * machine goes on sending; sound that arrives meanwhile waits. Nothing is dropped. A player that cannot pause leaves it out.
   */
  pause?(): void;
  /** Carries on from exactly where `pause` froze it. */
  resume?(): void;
  /** True between a `pause` and its `resume` (or a `stop`, which also gives a pause back so the next reply is heard). */
  paused?(): boolean;
}

/**
 * Whether the reply is being HEARD now: sound actually in the player, or held there by a pause. Not the reader being active,
 * which starts while the machine is still making the first sound. It is the one moment both voice-mode decisions read: whose words
 * stop the reply (`barge-confirm.ts`), and the `heard` mark on each uplink unit that tells the machine a backchannel was said over it.
 */
export const replyHeard = (player: PausableReplyPlayer | undefined): boolean =>
  player !== undefined && (player.remainingMs() > 0 || player.paused?.() === true);

/**
 * Where the person's ears are in the reply's sound NOW (`position()`, the audible place: the audio clock less the output's own
 * latency), or nowhere while it is paused (a pause says nothing). The microphone asks it AT CAPTURE and stamps each unit with
 * the answer, so a unit that waits behind the encoder still says what the reply was saying when it was heard.
 */
export const replyPlace = (player: PausableReplyPlayer | undefined): SampleCut | undefined =>
  player === undefined || player.paused?.() === true ? undefined : player.position();
