import { inflateRawSync } from 'node:zlib';

/**
 * ONE FILE OUT OF A PYTHON WHEEL, which is a zip. The daemon downloads the official `mediapipe` wheel (its size and SHA-256 are
 * pinned and checked BEFORE this reads a byte of it) and takes the one native library it needs out of it: no zip tool is
 * assumed on the machine, and nothing is written but that one file. Only what a wheel is made of is understood (stored or
 * deflated entries; no encryption, no ZIP64): anything else is refused rather than guessed at.
 */

const END_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
const END_FIXED = 22;
/** The comment after the end record is at most this long, so the end record is found in this much of the tail. */
const END_SEARCH = END_FIXED + 0xffff;

/** The archive is not a zip this reader can use. */
export class WheelError extends Error {
  constructor(sentence: string) {
    super(sentence);
    this.name = 'WheelError';
  }
}

/** The names of an archive's entries, and where each is; the entry's bytes are inflated only when asked for. */
function entriesOf(zip: Uint8Array): ReadonlyMap<string, { method: number; size: number; packed: number; at: number }> {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  let end = -1;
  for (let at = zip.byteLength - END_FIXED; at >= Math.max(0, zip.byteLength - END_SEARCH); at -= 1) {
    if (view.getUint32(at, true) === END_SIGNATURE) {
      end = at;
      break;
    }
  }
  if (end < 0) throw new WheelError('The download is not a zip file.');
  const count = view.getUint16(end + 10, true);
  const start = view.getUint32(end + 16, true);
  if (count === 0xffff || start === 0xffffffff)
    throw new WheelError('The download is a zip this reader does not take.');
  const out = new Map<string, { method: number; size: number; packed: number; at: number }>();
  const decoder = new TextDecoder();
  let at = start;
  for (let index = 0; index < count; index += 1) {
    if (at + 46 > zip.byteLength || view.getUint32(at, true) !== CENTRAL_SIGNATURE)
      throw new WheelError('The download is a broken zip file.');
    const flags = view.getUint16(at + 8, true);
    const nameLength = view.getUint16(at + 28, true);
    const extraLength = view.getUint16(at + 30, true);
    const commentLength = view.getUint16(at + 32, true);
    if ((flags & 1) !== 0) throw new WheelError('The download is an encrypted zip file.');
    const name = decoder.decode(zip.subarray(at + 46, at + 46 + nameLength));
    out.set(name, {
      method: view.getUint16(at + 10, true),
      packed: view.getUint32(at + 20, true),
      size: view.getUint32(at + 24, true),
      at: view.getUint32(at + 42, true),
    });
    at += 46 + nameLength + extraLength + commentLength;
  }
  return out;
}

/**
 * The bytes of the entry called `name`, or `undefined` when the archive has none by that name. The result is exactly the size
 * the archive says it is, or this throws {@link WheelError}: a zip that lies about a size is not read on.
 */
export function readZipEntry(zip: Uint8Array, name: string): Uint8Array | undefined {
  const entry = entriesOf(zip).get(name);
  if (entry === undefined) return undefined;
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  if (entry.at + 30 > zip.byteLength || view.getUint32(entry.at, true) !== LOCAL_SIGNATURE)
    throw new WheelError('The download is a broken zip file.');
  const data = entry.at + 30 + view.getUint16(entry.at + 26, true) + view.getUint16(entry.at + 28, true);
  if (data + entry.packed > zip.byteLength) throw new WheelError('The download is a broken zip file.');
  const packed = zip.subarray(data, data + entry.packed);
  let bytes: Uint8Array;
  if (entry.method === 0) bytes = packed;
  else if (entry.method === 8) {
    try {
      bytes = new Uint8Array(inflateRawSync(packed, { maxOutputLength: entry.size }));
    } catch {
      throw new WheelError('The download is a broken zip file.');
    }
  } else throw new WheelError('The download is a zip this reader does not take.');
  if (bytes.byteLength !== entry.size) throw new WheelError('The download is a broken zip file.');
  return bytes;
}

/** The names of every entry, for a test or a person finding the one to pin. */
export function zipNames(zip: Uint8Array): readonly string[] {
  return [...entriesOf(zip).keys()];
}
