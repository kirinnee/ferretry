/**
 * WHERE A READER OF A GROWING FILE STANDS. A file the child appends to is read in pieces that end anywhere, so a piece is held
 * until its line is whole: only bytes up to the LAST newline are ever handed on, and the offset counts only those. A reader that
 * restarts from the offset it was last given therefore never sees half a line and never loses or repeats a whole one (spike S1,
 * strategy C: 0 lost, 0 duplicated in 50 kills; reading to the end of what arrived lost 13 and repeated 2).
 *
 * Pure: bytes in, whole lines out. It holds at most `maxPartial` bytes of an unfinished line. A longer one is DROPPED and said so
 * (`tooLong`): the child is writing something that is not a line of ours, and the caller decides what that means. The dropped bytes
 * still count in the offset, so it stays true to the file's own position.
 */
export interface CursorStep {
  /** The whole lines this piece completed (empty when none), each ending in a newline. */
  readonly bytes: Uint8Array;
  /** The offset just after everything handed on or dropped. */
  readonly offset: number;
  /** An unfinished line grew past the bound and was dropped. */
  readonly tooLong: boolean;
}

const NEWLINE = 0x0a;
const NOTHING = new Uint8Array(0);

export class LineCursor {
  #offset: number;
  #partial: Uint8Array = NOTHING;

  /** `offset` is the byte of the file the first piece starts at. */
  constructor(
    offset: number,
    private readonly maxPartial: number,
  ) {
    if (!Number.isSafeInteger(offset) || offset < 0) throw new Error('a file offset is a whole number, never negative');
    this.#offset = offset;
  }

  /** The offset just after the last whole line handed on: where a restarted reader must begin. */
  get offset(): number {
    return this.#offset;
  }

  /** How many bytes of an unfinished line are held. */
  get held(): number {
    return this.#partial.byteLength;
  }

  push(piece: Uint8Array): CursorStep {
    const all = new Uint8Array(this.#partial.byteLength + piece.byteLength);
    all.set(this.#partial, 0);
    all.set(piece, this.#partial.byteLength);
    const end = all.lastIndexOf(NEWLINE) + 1;
    const rest = all.subarray(end);
    const tooLong = rest.byteLength > this.maxPartial;
    this.#partial = tooLong ? NOTHING : rest.slice();
    this.#offset += end + (tooLong ? rest.byteLength : 0);
    return { bytes: end === 0 ? NOTHING : all.slice(0, end), offset: this.#offset, tooLong };
  }
}
