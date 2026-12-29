import { pipeline } from 'node:stream/promises';
import { createInflateRaw } from 'node:zlib';

/**
 * ONE FILE OUT OF A PYTHON WHEEL, which is a zip, WHILE IT ARRIVES. The daemon downloads the official `mediapipe` wheel and takes the one
 * native library it needs out of it: no zip tool is assumed on the machine, neither the wheel nor the library is ever held whole, and nothing
 * but that one file is written. The archive is read front to back, from one entry's own header to the next, so only what a wheel is made of
 * is understood (stored or deflated entries whose sizes stand before their bytes; no encryption, no ZIP64): anything else is refused rather
 * than guessed at. Whether the wheel and the library are the pinned ones is the caller's to check.
 */

const LOCAL_SIGNATURE = 0x04034b50;
const LOCAL_FIXED = 30;
const STORED = 0;
const DEFLATED = 8;
/** Entry flags this reader does not take: encrypted (1), and sizes that stand only behind the bytes (8). */
const FLAGS_REFUSED = 0b1001;
/** A size that stands elsewhere: ZIP64. */
const ELSEWHERE = 0xffffffff;
/** How much is unpacked at a time: what the bulk lane writes at a time. */
const UNPACKED_BYTES = 64 * 1024;

/** The archive is not a zip this reader can use. */
export class WheelError extends Error {
  constructor(sentence: string) {
    super(sentence);
    this.name = 'WheelError';
  }
}

const broken = (): WheelError => new WheelError('The download is a broken zip file.');
const notTaken = (): WheelError => new WheelError('The download is a zip this reader does not take.');

/** Reads a stream of chunks as if it were one run of bytes, without joining the chunks. */
function cursorOf(source: AsyncIterable<Uint8Array>) {
  const chunks = source[Symbol.asyncIterator]();
  let rest: Uint8Array = new Uint8Array(0);
  /** At most `most` bytes, a view of the chunk they came in; `undefined` at the end of the stream. */
  const next = async (most: number): Promise<Uint8Array | undefined> => {
    while (rest.byteLength === 0) {
      const got = await chunks.next();
      if (got.done === true) return undefined;
      rest = got.value;
    }
    const part = rest.subarray(0, most);
    rest = rest.subarray(part.byteLength);
    return part;
  };
  /** The next `bytes` bytes, part by part; a stream that ends before them is a broken archive. */
  async function* run(bytes: number): AsyncGenerator<Uint8Array> {
    for (let left = bytes; left > 0; ) {
      const part = await next(left);
      if (part === undefined) throw broken();
      left -= part.byteLength;
      yield part;
    }
  }
  return {
    next,
    run,
    /** The next `bytes` bytes in one piece (a header or a name), or `undefined` when the stream ends before them. */
    take: async (bytes: number): Promise<Uint8Array<ArrayBuffer> | undefined> => {
      const out = new Uint8Array(bytes);
      for (let at = 0; at < bytes; ) {
        const part = await next(bytes - at);
        if (part === undefined) return undefined;
        out.set(part, at);
        at += part.byteLength;
      }
      return out;
    },
    skip: async (bytes: number): Promise<void> => {
      for await (const _ of run(bytes));
    },
    /** Lets the stream go. Never awaited: a read that still waits on the server would hold whoever stops up. */
    end: (): void => {
      void Promise.resolve(chunks.return?.()).catch(() => undefined);
    },
  };
}

async function* inflated(packed: AsyncIterable<Uint8Array>): AsyncGenerator<Uint8Array> {
  const inflate = createInflateRaw({ chunkSize: UNPACKED_BYTES });
  const fed = pipeline(packed, inflate);
  fed.catch(() => undefined);
  try {
    for await (const part of inflate) yield part as Uint8Array;
    await fed;
  } catch (thrown) {
    // What ended the stream first is the reason: the network's own error, or bytes that do not inflate.
    const reason: unknown = await fed.then(
      () => thrown,
      (error: unknown) => error,
    );
    if (reason instanceof Error && 'code' in reason && String(reason.code).startsWith('Z_')) throw broken();
    throw reason;
  }
}

/**
 * The unpacked bytes of the entry called `name`, as they come. The archive is read TO ITS END before this ends, so whoever counts or hashes
 * the chunks of `zip` has seen every one of them by then. Throws {@link WheelError} when there is no such entry, or when it is not exactly the
 * size the archive says.
 */
export async function* entryOf(zip: AsyncIterable<Uint8Array>, name: string): AsyncGenerator<Uint8Array> {
  const cursor = cursorOf(zip);
  try {
    for (let first = true; ; first = false) {
      const fixed = await cursor.take(LOCAL_FIXED);
      const head = fixed === undefined ? undefined : new DataView(fixed.buffer);
      if (head === undefined || head.getUint32(0, true) !== LOCAL_SIGNATURE)
        throw new WheelError(first ? 'The download is not a zip file.' : 'The download does not hold the file.');
      const packed = head.getUint32(18, true);
      const size = head.getUint32(22, true);
      if ((head.getUint16(6, true) & FLAGS_REFUSED) !== 0 || packed === ELSEWHERE || size === ELSEWHERE)
        throw notTaken();
      const named = await cursor.take(head.getUint16(26, true));
      if (named === undefined) throw broken();
      await cursor.skip(head.getUint16(28, true));
      if (new TextDecoder().decode(named) !== name) {
        await cursor.skip(packed);
        continue;
      }
      const method = head.getUint16(8, true);
      if (method !== STORED && method !== DEFLATED) throw notTaken();
      let made = 0;
      for await (const part of method === STORED ? cursor.run(packed) : inflated(cursor.run(packed))) {
        made += part.byteLength;
        if (made > size) throw broken();
        yield part;
      }
      if (made !== size) throw broken();
      while ((await cursor.next(Number.POSITIVE_INFINITY)) !== undefined);
      return;
    }
  } finally {
    cursor.end();
  }
}
