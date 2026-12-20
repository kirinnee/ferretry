import type { HeldPipeRecord } from '../../../contract/held-pipes.ts';

export interface CursorStep {
  readonly records: readonly HeldPipeRecord[];
  /** Complete lines only; oversize records never appear here. */
  readonly bytes: Uint8Array;
  readonly offset: number;
  readonly tooLong: boolean;
}

/** Cuts whole records retaining at most maxLine bytes, even without a newline. The limit excludes the newline. */
export class LineCursor {
  #offset: number;
  #length = 0;
  #buffer = new Uint8Array(0);

  constructor(
    offset: number,
    private readonly maxLine: number,
  ) {
    if (!Number.isSafeInteger(offset) || offset < 0) throw new Error('a file offset is a whole number, never negative');
    if (!Number.isSafeInteger(maxLine) || maxLine < 1) throw new Error('a line bound must be positive');
    this.#offset = offset;
  }

  get offset(): number {
    return this.#offset;
  }
  get held(): number {
    return this.#length <= this.maxLine ? this.#length : 0;
  }

  push(piece: Uint8Array): CursorStep {
    const records: HeldPipeRecord[] = [];
    let from = 0;
    while (from < piece.length) {
      const newline = piece.indexOf(10, from);
      const end = newline < 0 ? piece.length : newline;
      this.#length += end - from;
      if (this.#length <= this.maxLine) {
        if (this.#buffer.length < this.#length) {
          const buffer = new Uint8Array(Math.min(this.maxLine, Math.max(this.#length, 1024, this.#buffer.length * 2)));
          buffer.set(this.#buffer);
          this.#buffer = buffer;
        }
        this.#buffer.set(piece.subarray(from, end), this.#length - (end - from));
      } else this.#buffer = new Uint8Array(0);
      if (newline < 0) break;
      const offset = this.#offset + this.#length + 1;
      if (this.#length > this.maxLine) records.push({ kind: 'oversize', from: this.#offset, offset });
      else {
        const bytes = new Uint8Array(this.#length + 1);
        bytes.set(this.#buffer.subarray(0, this.#length));
        bytes[this.#length] = 10;
        records.push({ kind: 'lines', bytes, offset });
      }
      this.#offset = offset;
      this.#length = 0;
      from = end + 1;
    }
    const lines = records.filter(
      (record): record is Extract<HeldPipeRecord, { kind: 'lines' }> => record.kind === 'lines',
    );
    const bytes = new Uint8Array(lines.reduce((sum, record) => sum + record.bytes.length, 0));
    let at = 0;
    for (const line of lines) {
      bytes.set(line.bytes, at);
      at += line.bytes.length;
    }
    return {
      records,
      bytes,
      offset: this.#offset,
      tooLong: this.#length > this.maxLine || records.some(record => record.kind === 'oversize'),
    };
  }
}
