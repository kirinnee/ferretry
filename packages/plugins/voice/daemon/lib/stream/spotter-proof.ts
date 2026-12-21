import type { ScoredWindow } from '../speaker/reading.ts';
import { heldByCaller, type StopSpan } from '../speaker/stop-spans.ts';

/**
 * WHAT A STOP ONLY THE KEYWORD SPOTTER HEARD MAY DO (the final speaker-lock review, P1-1). A spotted stop is a span of the turn's audio, and
 * a window of the caller that brushes it (`tiedToCaller`, 200 ms) is enough to CUT THE REPLY's audio. The WORK stops on the engine's own
 * proof or not at all: a window of hers must hold the whole stop (`heldByCaller`), or a TV's "stop" that ends just past her "Yeah." would
 * stop what the owner's rule says another voice never stops.
 */
export function spotStopsWork(windows: readonly ScoredWindow[], spot: StopSpan | undefined): boolean {
  return spot !== undefined && heldByCaller(windows, [spot]);
}
