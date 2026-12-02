import { describe, expect, test } from 'bun:test';
import { zip } from '../../support/daemon/zip.ts';
import { readZipEntry, WheelError, zipNames } from '../../../daemon/lib/native/wheel.ts';

const bytes = (text: string) => new TextEncoder().encode(text);

describe('one entry out of a wheel', () => {
  const wheel = zip([
    { name: 'mediapipe/__init__.py', bytes: bytes('# a module') },
    { name: 'mediapipe/tasks/c/libmediapipe.so', bytes: bytes('the library '.repeat(500)), deflate: true },
  ]);

  test('reads a stored entry and a deflated one, by exact name', () => {
    expect(new TextDecoder().decode(readZipEntry(wheel, 'mediapipe/__init__.py'))).toBe('# a module');
    expect(readZipEntry(wheel, 'mediapipe/tasks/c/libmediapipe.so')?.byteLength).toBe(6000);
    expect(zipNames(wheel)).toEqual(['mediapipe/__init__.py', 'mediapipe/tasks/c/libmediapipe.so']);
  });

  test('an entry that is not there is undefined, not another one', () => {
    expect(readZipEntry(wheel, 'mediapipe/tasks/c/libmediapipe.dll')).toBeUndefined();
    expect(readZipEntry(wheel, 'libmediapipe.so')).toBeUndefined();
  });

  test('refuses what is not a zip, and an entry whose size is a lie', () => {
    expect(() => readZipEntry(bytes('not a zip at all'), 'x')).toThrow(WheelError);
    const lying = zip([{ name: 'a', bytes: bytes('abcd'), deflate: true, lie: 10 }]);
    expect(() => readZipEntry(lying, 'a')).toThrow(WheelError);
  });
});

/** A copy of `wheel` with one header field changed: `at` says where the end record, the first central entry and its local header are. */
function patched(
  wheel: Uint8Array,
  edit: (view: DataView, at: { end: number; central: number; local: number }) => void,
): Uint8Array {
  const copy = wheel.slice();
  const view = new DataView(copy.buffer);
  const end = copy.byteLength - 22;
  const central = view.getUint32(end + 16, true);
  edit(view, { end, central, local: view.getUint32(central + 42, true) });
  return copy;
}

describe('what a wheel reader will not guess at', () => {
  const wheel = zip([{ name: 'a', bytes: bytes('abcdabcdabcdabcd'), deflate: true }]);

  test('a ZIP64 archive is refused, not read wrongly', () => {
    const big = patched(wheel, (view, at) => view.setUint16(at.end + 10, 0xffff, true));
    expect(() => readZipEntry(big, 'a')).toThrow(WheelError);
  });

  test('a central directory that is cut or overwritten is a broken zip', () => {
    const broken = patched(wheel, (view, at) => view.setUint32(at.central, 0, true));
    expect(() => readZipEntry(broken, 'a')).toThrow('broken zip');
  });

  test('an entry whose local header is not where the directory says is a broken zip, and one that is not stored or deflated is refused', () => {
    const moved = patched(wheel, (view, at) => view.setUint32(at.local, 0, true));
    expect(() => readZipEntry(moved, 'a')).toThrow('broken zip');
    const method = patched(wheel, (view, at) => view.setUint16(at.central + 10, 99, true));
    expect(() => readZipEntry(method, 'a')).toThrow('does not take');
  });

  test('deflated bytes that do not inflate are a broken zip, not a crash', () => {
    const garbled = patched(wheel, (view, at) => {
      // The packed bytes sit after the local header (30 bytes) and the one-letter name.
      for (let index = 0; index < 4; index += 1) view.setUint8(at.local + 31 + index, 0xff);
    });
    expect(() => readZipEntry(garbled, 'a')).toThrow('broken zip');
  });
});
