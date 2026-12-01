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
