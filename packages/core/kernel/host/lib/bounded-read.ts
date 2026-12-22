const TOO_BIG = 'a scratch file read is a regular file of at most 1 MiB';

/**
 * Reads `read`'s source until it ends and returns what it gave, refusing at the first byte past `max`. It asks for at
 * most `max + 1 - total` bytes each time, so a source that keeps growing is never read further than one byte over the
 * limit: the size seen before the read decides nothing.
 */
export function readBounded(read: (target: Uint8Array) => number, max: number): Uint8Array {
  const chunks: Uint8Array[] = [];
  const buffer = new Uint8Array(65_536);
  let total = 0;
  for (;;) {
    const count = read(buffer.subarray(0, Math.min(buffer.length, max + 1 - total)));
    if (count <= 0) break;
    total += count;
    if (total > max) throw new Error(TOO_BIG);
    chunks.push(buffer.slice(0, count));
  }
  return Buffer.concat(chunks);
}

/** The first buffer a growing read offers: a `/proc` file is usually a few hundred bytes, so the common case costs one page. */
const FIRST_BUFFER_BYTES = 4096;

/**
 * Reads `read`'s source (each call fills the front of the target it is given and answers how many bytes it put there; `0`
 * ends) into a buffer that STARTS SMALL and doubles, and answers `undefined` at the first byte past `max`. The buffer never
 * grows past `max + 1`, so a source that never ends is asked for no more than one byte over the limit.
 */
export async function readGrown(
  read: (target: Uint8Array) => Promise<number>,
  max: number,
): Promise<Uint8Array | undefined> {
  let buffer = new Uint8Array(Math.min(FIRST_BUFFER_BYTES, max + 1));
  let length = 0;
  for (;;) {
    if (length === buffer.length) {
      const next = new Uint8Array(Math.min(buffer.length * 2, max + 1));
      next.set(buffer);
      buffer = next;
    }
    const count = await read(buffer.subarray(length));
    if (count <= 0) return buffer.slice(0, length);
    length += count;
    if (length > max) return undefined;
  }
}
