import { describe, expect, test } from 'bun:test';
import { entryOf, WheelError } from '../../../daemon/lib/native/wheel.ts';
import { zip } from '../../support/daemon/zip.ts';

const bytes = (text: string) => new TextEncoder().encode(text);
const LIBRARY = 'mediapipe/tasks/c/libmediapipe.so';

/** `whole` as a network hands it over, `size` bytes at a time; `seen` counts what was asked for, `ended` whether the stream was let go. */
function arriving(whole: Uint8Array, size: number) {
  const state = { seen: 0, ended: false };
  const chunks = (async function* () {
    try {
      for (let at = 0; at < whole.byteLength; at += size) {
        const chunk = whole.slice(at, at + size);
        state.seen += chunk.byteLength;
        yield chunk;
      }
    } finally {
      state.ended = true;
    }
  })();
  return { chunks, state };
}

/** Everything the entry gives, as one run of bytes. */
async function read(whole: Uint8Array, name: string, size = 7): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  for await (const part of entryOf(arriving(whole, size).chunks, name)) parts.push(part.slice());
  return new Uint8Array(Buffer.concat(parts));
}

describe('one entry out of a wheel while it arrives', () => {
  const library = bytes('the library '.repeat(500));
  const wheel = zip([
    { name: 'mediapipe/__init__.py', bytes: bytes('# a module') },
    { name: LIBRARY, bytes: library, deflate: true },
    { name: 'mediapipe/last.txt', bytes: bytes('behind it') },
  ]);

  test.each([1, 7, 64, 100_000])(
    'reads a stored entry and a deflated one by exact name, %i bytes at a time',
    async size => {
      expect(await read(wheel, 'mediapipe/__init__.py', size)).toEqual(bytes('# a module'));
      expect(await read(wheel, LIBRARY, size)).toEqual(library);
      expect(await read(wheel, 'mediapipe/last.txt', size)).toEqual(bytes('behind it'));
    },
  );

  test('the wheel is read to its end before the entry ends, so its own sum can be taken on the way', async () => {
    const { chunks, state } = arriving(wheel, 7);
    for await (const _ of entryOf(chunks, 'mediapipe/__init__.py'));
    expect(state).toEqual({ seen: wheel.byteLength, ended: true });
  });

  test('whoever stops in the middle lets the download go', async () => {
    const { chunks, state } = arriving(wheel, 7);
    for await (const _ of entryOf(chunks, LIBRARY)) break;
    for (let turns = 0; turns < 50 && !state.ended; turns += 1) await Promise.resolve();
    expect(state.ended).toBe(true);
    expect(state.seen).toBeLessThanOrEqual(wheel.byteLength);
  });

  test('a network that drops inside the entry is its own error, not a broken zip', async () => {
    const down = new Error('the network dropped');
    const dropping = (async function* () {
      yield wheel.slice(0, 120);
      throw down;
    })();
    const reading = (async () => {
      for await (const _ of entryOf(dropping, LIBRARY));
    })();
    await expect(reading).rejects.toBe(down);
  });

  test('an entry that is not there is refused, not another one', async () => {
    await expect(read(wheel, 'mediapipe/tasks/c/libmediapipe.dll')).rejects.toThrow('does not hold the file');
    await expect(read(wheel, 'libmediapipe.so')).rejects.toBeInstanceOf(WheelError);
  });
});

/** A copy of `wheel` whose first entry's own header has one field changed. */
function patched(wheel: Uint8Array, edit: (view: DataView) => void): Uint8Array {
  const copy = wheel.slice();
  edit(new DataView(copy.buffer));
  return copy;
}

describe('what a wheel reader will not guess at', () => {
  const wheel = zip([{ name: 'a', bytes: bytes('abcdabcdabcdabcd'), deflate: true }]);

  test('what is not a zip, or ends in the middle of one', async () => {
    await expect(read(bytes('not a zip at all, though it is long enough'), 'a')).rejects.toThrow('not a zip file');
    await expect(read(bytes('short'), 'a')).rejects.toThrow('not a zip file');
    for (const length of [30, 33]) await expect(read(wheel.slice(0, length), 'a')).rejects.toThrow('broken zip');
  });

  test('an entry whose size is a lie, in either direction', async () => {
    const more = zip([{ name: 'a', bytes: bytes('abcd'), deflate: true, lie: 10 }]);
    const less = zip([{ name: 'a', bytes: bytes('abcd'), deflate: true, lie: -1 }]);
    for (const lying of [more, less]) await expect(read(lying, 'a')).rejects.toThrow('broken zip');
  });

  test('an encrypted entry, sizes that stand behind the bytes, ZIP64 and another packing are refused, not read wrongly', async () => {
    const edits: ((view: DataView) => void)[] = [
      view => view.setUint16(6, 1, true),
      view => view.setUint16(6, 8, true),
      view => view.setUint32(18, 0xffffffff, true),
      view => view.setUint32(22, 0xffffffff, true),
      view => view.setUint16(8, 99, true),
    ];
    for (const edit of edits) await expect(read(patched(wheel, edit), 'a')).rejects.toThrow('does not take');
  });

  test('deflated bytes that do not inflate are a broken zip, not a crash', async () => {
    // The packed bytes sit after the entry's header (30 bytes) and its one-letter name.
    const garbled = patched(wheel, view => {
      for (let index = 0; index < 4; index += 1) view.setUint8(31 + index, 0xff);
    });
    await expect(read(garbled, 'a')).rejects.toThrow('broken zip');
  });
});
