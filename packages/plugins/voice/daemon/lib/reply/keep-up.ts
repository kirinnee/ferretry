/**
 * THE HIGHEST SPEED THIS COMPUTER KEEPS UP WITH. A reply spoken at 3× is heard in a third of the time, but making it is the same work, so
 * a computer that needs 0.4 s for a second of speech has 1.2 s of work for each second heard: it falls behind and the person hears holes.
 * The highest speed without holes is therefore measured, from the latest pieces, never guessed from the computer. Pure: no clock, no engine.
 */

/** How many of the latest pieces the work is read over. */
const PIECES = 4;
/** The share of the time a piece plays that making the next one may take: the rest is room for a busy moment. */
const ROOM = 0.85;
/** The limit falls at once, and rises only by this much or more, so the voice does not change its speed at every sentence. */
const RISE = 0.3;

export class KeepUp {
  private readonly latest: { readonly workMs: number; readonly normalMs: number }[] = [];
  private limit: number | undefined;

  /** One piece was made: `workMs` of work for speech that lasts `normalMs` at normal speed. A piece with no sound says nothing. */
  note(workMs: number, normalMs: number): void {
    if (!(normalMs > 0) || !(workMs > 0)) return;
    this.latest.push({ workMs, normalMs });
    if (this.latest.length > PIECES) this.latest.shift();
    const work = this.latest.reduce((sum, piece) => sum + piece.workMs, 0);
    const normal = this.latest.reduce((sum, piece) => sum + piece.normalMs, 0);
    const now = Math.max(1, Math.floor((10 * ROOM * normal) / work) / 10);
    if (this.limit === undefined || now < this.limit || now >= this.limit + RISE) this.limit = now;
  }

  /** The speed to speak at when `asked` was asked for: never faster than this computer keeps up with, never touched at 1.0 or slower. */
  speedFor(asked: number): number {
    return asked <= 1 || this.limit === undefined ? asked : Math.min(asked, this.limit);
  }
}
