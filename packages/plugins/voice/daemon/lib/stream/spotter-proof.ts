import type { ScoredWindow } from '../speaker/reading.ts';
import { heldByCaller, type StopSpan } from '../speaker/stop-spans.ts';

/** A memory guard only (a television's stops never reach it in practice): past it a new span takes the place of the newest, never an older one. */
const SPOTS_GUARD = 32;

/**
 * WHAT A STOP ONLY THE KEYWORD SPOTTER HEARD MAY DO (the final speaker-lock review, P1-1). A spotted stop is a span of the turn's audio, and
 * a window of the caller that brushes it (`tiedToCaller`, 200 ms) is enough to CUT THE REPLY's audio. The WORK stops on the engine's own
 * proof or not at all: a window of hers must hold the whole stop (`heldByCaller`), or a TV's "stop" that ends just past her "Yeah." would
 * stop what the owner's rule says another voice never stops.
 *
 * EVERY stop the spotter placed in the open turn is kept (review round 1): her "Stop." and a television's later one reach the gate before
 * the windows resolve, and the work stops once if ANY of them is held whole by her, however many came after hers.
 */
export class SpotStops {
  private spans: StopSpan[] = [];
  private last: StopSpan | undefined;

  /** A new turn: the stops of the last one are not this one's. */
  clear(): void {
    this.spans = [];
    this.last = undefined;
  }

  /** Every span kept, oldest first (they tie the turn's verdict to the caller like the engine's own stop words). */
  get all(): readonly StopSpan[] {
    return this.spans;
  }

  /** The stop the spotter placed `span` ms into the turn's audio (`lead`: the audio before the turn's onset the windows count too). */
  add(span: { readonly startMs: number; readonly endMs: number }, lead: number): void {
    const spot = { startMs: span.startMs + lead, endMs: span.endMs + lead, text: '' };
    this.last = this.spans.find(kept => kept.startMs === spot.startMs && kept.endMs === spot.endMs) ?? spot;
    if (!this.spans.includes(this.last)) this.spans = [...this.spans.slice(0, SPOTS_GUARD - 1), spot];
  }

  /** The span last added (the one a vouch asks about), alone. */
  get latest(): readonly StopSpan[] {
    return this.last === undefined ? [] : [this.last];
  }

  /** Whether the work stops: a window of the caller holds one of the stops whole. */
  stopsWork(windows: readonly ScoredWindow[]): boolean {
    return heldByCaller(windows, this.spans);
  }
}
