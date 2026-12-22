/** Reads a source to its end, whatever its size (what a scratch read did before it was bounded). */
export function readBounded(read: (target: Uint8Array) => number, _max: number): Uint8Array {
  const chunks: Uint8Array[] = [];
  const buffer = new Uint8Array(65_536);
  for (let count = read(buffer); count > 0; count = read(buffer)) chunks.push(buffer.slice(0, count));
  return Buffer.concat(chunks);
}
