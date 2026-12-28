/**
 * ONE FILE OUT OF A PINNED ZIP. GitHub's own `gh` for a Mac comes as a `.zip`, and no `tar` reads one from its standard input: the sizes stand
 * at the END of the archive. The caller has compared the archive with its pinned size and SHA-256 before, so this reads bytes that are known;
 * it still takes exactly one named regular file and refuses everything it does not know.
 */
const END_OF_DIRECTORY = 0x06054b50;
const DIRECTORY_ENTRY = 0x02014b50;
const LOCAL_ENTRY = 0x04034b50;
/** The end record is 22 bytes, and a comment of at most 65535 may follow it. */
const END_BYTES = 22;
const MAX_COMMENT = 65_535;
const ENCRYPTED = 1;
const STORED = 0;
const DEFLATED = 8;
/** The file kind in a Unix mode; an archive made elsewhere has none (0). */
const REGULAR = 0o10;

/** Everything the stream gives, as long as it is exactly `size` bytes. */
async function exactly(stream: ReadableStream<Uint8Array>, size: number): Promise<Uint8Array | undefined> {
  const out = new Uint8Array(size);
  let at = 0;
  for await (const chunk of stream as unknown as AsyncIterable<Uint8Array>) {
    if (at + chunk.byteLength > size) return undefined;
    out.set(chunk, at);
    at += chunk.byteLength;
  }
  return at === size ? out : undefined;
}

/** The bytes of the one regular file named exactly `member`; `undefined` when there is not exactly one, or it is no plain file of at most `most` bytes. */
export async function oneFileOfZip(archive: Uint8Array, member: string, most: number): Promise<Uint8Array | undefined> {
  const view = new DataView(archive.buffer, archive.byteOffset, archive.byteLength);
  try {
    let end = archive.byteLength - END_BYTES;
    const lowest = Math.max(0, end - MAX_COMMENT);
    while (end >= lowest && view.getUint32(end, true) !== END_OF_DIRECTORY) end -= 1;
    if (end < lowest) return undefined;
    let at = view.getUint32(end + 16, true);
    const names = new TextDecoder('utf-8', { fatal: true });
    let found: number | undefined;
    for (let left = view.getUint16(end + 10, true); left > 0; left -= 1) {
      if (view.getUint32(at, true) !== DIRECTORY_ENTRY) return undefined;
      const nameBytes = view.getUint16(at + 28, true);
      if (names.decode(archive.subarray(at + 46, at + 46 + nameBytes)) === member) {
        if (found !== undefined) return undefined;
        found = at;
      }
      at += 46 + nameBytes + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
    }
    if (found === undefined) return undefined;
    const method = view.getUint16(found + 10, true);
    const packed = view.getUint32(found + 20, true);
    const size = view.getUint32(found + 24, true);
    const kind = view.getUint32(found + 38, true) >>> 28;
    const local = view.getUint32(found + 42, true);
    if ((view.getUint16(found + 8, true) & ENCRYPTED) !== 0 || (kind !== 0 && kind !== REGULAR)) return undefined;
    if (size === 0 || size > most || view.getUint32(local, true) !== LOCAL_ENTRY) return undefined;
    const from = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    const bytes = archive.subarray(from, from + packed);
    if (bytes.byteLength !== packed) return undefined;
    if (method === STORED) return packed === size ? bytes : undefined;
    if (method !== DEFLATED) return undefined;
    const inflated = new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return await exactly(inflated as ReadableStream<Uint8Array>, size);
  } catch {
    // Offsets that lead out of the archive, a name that is no text, a broken stream: no file.
    return undefined;
  }
}
