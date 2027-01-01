import type { RedactionScope } from '@ferretry/kernel/contract';
import type { Piece } from '../../contract/index.ts';

/** The most one read hands out of one stream. The vault's own check takes no more than 64 KiB at once. */
export const READ_MAX_BYTES = 48 * 1024;

/** One stream of a run, whole: the worker sends no more than 4 MiB. */
export class StreamKept {
  readonly #chunks: Uint8Array[] = [];
  size = 0;

  add(bytes: Uint8Array): void {
    this.#chunks.push(bytes);
    this.size += bytes.length;
  }

  slice(from: number, most: number): Uint8Array {
    const to = Math.min(this.size, from + most);
    if (to <= from) return new Uint8Array();
    const out = new Uint8Array(to - from);
    let at = 0;
    for (const chunk of this.#chunks) {
      const start = Math.max(from - at, 0);
      const end = Math.min(to - at, chunk.length);
      if (start < end) out.set(chunk.subarray(start, end), at + start - from);
      at += chunk.length;
      if (at >= to) break;
    }
    return out;
  }
}

/** How many bytes at the end are the beginning of a sign that is not whole yet (at most three). */
function cutSign(bytes: Uint8Array): number {
  for (let back = 1; back <= Math.min(3, bytes.length); back += 1) {
    const byte = bytes[bytes.length - back] as number;
    if (byte < 0x80) return 0;
    if (byte >= 0xc0) return back < (byte >= 0xf0 ? 4 : byte >= 0xe0 ? 3 : 2) ? back : 0;
  }
  return 0;
}

const strict = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const textOf = (bytes: Uint8Array): string | undefined => {
  try {
    return strict.decode(bytes);
  } catch {
    return undefined;
  }
};

/** Something the ferret may not be shown stands in output that is no text, where it can not be hidden. */
export class HoldsSecret extends Error {}

/**
 * The next part of one stream as a ferret may read it. What a worker printed is a stranger's text, and a password that is stored here may
 * stand in it all the same (the same database, on both computers), so it is hidden as in every other text a ferret reads. What could be the
 * beginning of a stored value waits for the next read while more may come.
 */
export async function nextPiece(
  stream: StreamKept,
  fd: 1 | 2,
  from: number,
  whole: boolean,
  redaction: <T>(fn: (scope: RedactionScope) => T | Promise<T>) => Promise<T>,
): Promise<{ readonly piece?: Piece; readonly next: number }> {
  const bytes = stream.slice(from, READ_MAX_BYTES);
  if (bytes.length === 0) return { next: from };
  const last = whole && from + bytes.length >= stream.size;
  const upTo = last ? bytes : bytes.subarray(0, bytes.length - cutSign(bytes));
  const text = textOf(upTo);
  return await redaction(async scope => {
    if (text === undefined) {
      if ((await scope.secretNamesIn?.(bytes))?.length !== 0) throw new HoldsSecret();
      return { piece: { fd, b64: Buffer.from(bytes).toString('base64') }, next: from + bytes.length };
    }
    const held = last ? 0 : (scope.heldBack?.(text) ?? 0);
    // A held part as long as the whole read would stand still for ever: a stored value is never that long.
    const shown = held < text.length ? text.slice(0, text.length - held) : '';
    if (shown === '') return { next: from };
    const masked = scope.textAsync === undefined ? scope.text(shown) : await scope.textAsync(shown);
    return { piece: { fd, text: masked }, next: from + Buffer.byteLength(shown) };
  });
}
