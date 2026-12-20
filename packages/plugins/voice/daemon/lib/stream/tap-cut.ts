/**
 * "IT'S ME" ENDS THE OPEN TURN WHERE THE TAP LANDED. The print the open turn was judged by is thrown away, and the audio of the turn is one
 * decode: left open, what he says right after the tap (no pause) would be decoded together with what the old voice said before it, and
 * (with no word times) all of it sent. So the turn's speech ends at the tap: it is judged as another voice's and dropped, greyed, never sent,
 * and what follows is a NEW turn. `at` is a sample offset into the stream's buffer (stable while a turn is open).
 */
export class TapCut {
  private at: number | undefined;
  private done = false;

  /** The tap came while a turn was open (`open`) at buffer offset `at`; with none open there is nothing to end. */
  mark(open: boolean, at: number): void {
    this.at = open ? at : undefined;
    this.done = true;
  }

  /** The next turn opens: an earlier tap is no cut of it. */
  clear(): void {
    this.at = undefined;
    this.done = false;
  }

  /** A tap came in this turn (open, or its last window still being embedded): every window that finishes now began before it, so it is the old turn's, never the new print's. */
  get tapped(): boolean {
    return this.done;
  }

  /** Where the open turn's speech ends: where the detector says (`end`), but no later than the tap. */
  limit(end: number): number {
    return this.at === undefined ? end : Math.min(end, this.at);
  }
}
