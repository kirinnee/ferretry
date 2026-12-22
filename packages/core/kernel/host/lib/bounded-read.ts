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
