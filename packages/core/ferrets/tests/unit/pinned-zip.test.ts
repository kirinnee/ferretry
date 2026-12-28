import { describe, expect, test } from 'bun:test';
import { oneFileOfZip } from '../../contract/pinned-zip.ts';
import { zipOf } from '../../contract/testing/index.ts';

const FILE = 0o100755;
const program = new TextEncoder().encode('#!/bin/sh\necho hello\n'.repeat(500));
const MOST = 1_000_000;
const text = (bytes: Uint8Array | undefined) => (bytes === undefined ? undefined : new TextDecoder().decode(bytes));

describe('one file out of a zip', () => {
  test('the named file among others, deflated or stored, with a comment behind the archive', async () => {
    for (const stored of [false, true]) {
      const zip = await zipOf(
        [
          { name: 'a/LICENSE', bytes: new TextEncoder().encode('words'), mode: 0o100644 },
          { name: 'a/bin/gh', bytes: program, mode: FILE, stored },
        ],
        'made up',
      );
      expect(text(await oneFileOfZip(zip, 'a/bin/gh', MOST))).toBe(text(program));
    }
  });

  test('a zip that lies inside a larger buffer is read from its own start', async () => {
    const zip = await zipOf([{ name: 'gh', bytes: program, mode: FILE }]);
    const larger = new Uint8Array(zip.length + 7);
    larger.set(zip, 7);
    expect(text(await oneFileOfZip(larger.subarray(7), 'gh', MOST))).toBe(text(program));
  });

  test('exactly one plain file: none, two of the name, a link, a folder, a locked one, an empty or a too large one are no file', async () => {
    const one = { name: 'gh', bytes: program, mode: FILE };
    for (const files of [
      [{ ...one, name: 'other' }],
      [one, one],
      [{ ...one, mode: 0o120777 }],
      [{ ...one, mode: 0o040755 }],
      [{ ...one, flags: 1 }],
      [{ ...one, bytes: new Uint8Array() }],
    ])
      expect(await oneFileOfZip(await zipOf(files), 'gh', MOST)).toBeUndefined();
    expect(await oneFileOfZip(await zipOf([one]), 'gh', program.length - 1)).toBeUndefined();
  });

  test('bytes that are no zip, a cut one and one whose file is broken are no file, and nothing throws', async () => {
    const zip = await zipOf([{ name: 'gh', bytes: program, mode: FILE }]);
    expect(await oneFileOfZip(new Uint8Array(), 'gh', MOST)).toBeUndefined();
    expect(await oneFileOfZip(program, 'gh', MOST)).toBeUndefined();
    expect(await oneFileOfZip(zip.subarray(0, zip.length - 30), 'gh', MOST)).toBeUndefined();
    const broken = zip.slice();
    broken.fill(0xff, 34, 60);
    expect(await oneFileOfZip(broken, 'gh', MOST)).toBeUndefined();
  });
});
