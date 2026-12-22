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
