import type { ScoredWindow } from '../speaker/reading.ts';
import type { StopSpan } from '../speaker/stop-spans.ts';
import { stopInOtherTurn } from './stop-verdict.ts';

/**
 * THE CALLER'S STOP, SEEN WHILE ANOTHER VOICE'S TURN IS STILL OPEN (the final speaker-lock review, P0-2). A TV keeps one turn open over
 * the reply, so the caller's "Stop." inside it was only acted on when that turn ENDED: up to two minutes under a TV that never pauses,
 * and for a turn the judge accepted (a TV word or her own words kept) it was only a plain, queued message. It is acted on the moment it
 * is seen, once for the turn: the whole stop word held by a window of hers, by the engine's own word times (`stopInOtherTurn`, the same
 * proof as for a dropped turn, never the brush with its edge that cuts only the reply's audio, so a TV's word is never taken for hers).
 */
export class StopSeen {
  /** The open turn's words so far (a bare stop is the page's and the turn's end, not this). */
  words = '';
  private turn: number | undefined;

  /** `true` the first time turn `turn` shows the caller's vouched stop. */
  check(
    turn: number,
    windows: readonly ScoredWindow[],
    stops: readonly StopSpan[],
    overReply: boolean,
    nearReply: boolean,
  ): boolean {
    if (this.turn === turn || !stopInOtherTurn(windows, stops, overReply, nearReply, this.words)) return false;
    this.turn = turn;
    return true;
  }
}
