import { describe, expect, it } from 'bun:test';
import { KeyedMatcher, SLICE_BYTES } from '../../../../daemon/lib/secrets/keyed-matcher.ts';

/**
 * CORE-4 round 1b: the file verdict is COOPERATIVE. A file is viewed in slices of SLICE_BYTES, each reaching past its
 * end by the longest spelling of a value, and (round 2) the event loop is handed back wherever a budget of WORK has
 * passed, in the middle of a slice too. A value that straddles a slice boundary must still be found in every spelling
 * and alignment, and no single run on the main thread may be long.
 */

type Spelling = 'utf8' | 'utf16le' | 'utf16be';

/** A few offsets of a value across the boundary: on it, one and two bytes in (both UTF-16 alignments), the middle, one byte short. The exhaustive sweep is in `tests/perf`. */
const offsets = (length: number): number[] => [...new Set([0, 1, 2, length >> 1, (length >> 1) + 1, length - 1])];

const spell = (text: string, spelling: Spelling): Buffer =>
  spelling === 'utf16be' ? Buffer.from(text, 'utf16le').swap16() : Buffer.from(text, spelling);

/** The file: a filler that is not any value, SLICE_BYTES + a little more, and `bytes` written at `at`. */
const fileWith = (bytes: Buffer, at: number, size = SLICE_BYTES + 512): Buffer => {
  const file = Buffer.alloc(size, 0x79);
  bytes.copy(file, at);
  return file;
};

const SINGLE = 'slice-boundary-value-0123456789';
const LINES = 'slice-line-one-of-the-key\nslice-line-two-of-the-key\n';
const matcher = await KeyedMatcher.build(
  new Map([
    ['SINGLE', SINGLE],
    ['LINES', LINES],
  ]),
);

describe('the file verdict scans in slices and still finds a value across every boundary', () => {
  // [name, the text as it rests in the file, the spellings it is read in]
  const cases: [string, string, readonly Spelling[]][] = [
    ['SINGLE', SINGLE, ['utf8', 'utf16le', 'utf16be']],
    // The CRLF form of a value stored with LF (and no trailing break) is a form of its own.
    ['LINES', 'slice-line-one-of-the-key\r\nslice-line-two-of-the-key\r\n', ['utf8', 'utf16le', 'utf16be']],
    ['LINES', 'slice-line-one-of-the-key\nslice-line-two-of-the-key', ['utf8', 'utf16le', 'utf16be']],
  ];

  for (const [name, text, spellings] of cases)
    for (const spelling of spellings)
      it(`${name}: ${JSON.stringify(text.slice(0, 22))}… as ${spelling} straddling the boundary at a few byte offsets`, async () => {
        const bytes = spell(text, spelling);
        // k = 0 starts exactly on the boundary; k = 1..length-1 puts the boundary inside the value, so it starts at
        // SLICE_BYTES - k: both parities of the start offset (both UTF-16 alignments) are visited by the loop.
        for (const k of offsets(bytes.length)) {
          const file = fileWith(bytes, SLICE_BYTES - k);
          expect(await matcher.holds(file)).toBe(true);
          expect(await matcher.namesIn(file)).toContain(name);
        }
      });

  it('does not invent a match: the same file with the last byte of the value changed holds nothing', async () => {
    for (const spelling of ['utf8', 'utf16le', 'utf16be'] as const) {
      const bytes = spell(SINGLE.slice(0, -1) + 'X', spelling);
      for (const k of offsets(bytes.length)) expect(await matcher.holds(fileWith(bytes, SLICE_BYTES - k))).toBe(false);
    }
  });

  it('finds a value that starts in a later slice, and one at the very end of a file of several slices', async () => {
    const bytes = spell(SINGLE, 'utf16be');
    const size = 3 * SLICE_BYTES + 100;
    expect(await matcher.holds(fileWith(bytes, 2 * SLICE_BYTES - 7, size))).toBe(true);
    expect(await matcher.holds(fileWith(bytes, size - bytes.length, size))).toBe(true);
    expect(await matcher.holds(fileWith(bytes, size - bytes.length + 1, size))).toBe(false);
  });

  it('reaches past the end of a slice by the LONGEST value, however long it is', async () => {
    const long = `long-${'abcdefghij'.repeat(4000)}`; // 40,005 characters: 80 KB in UTF-16, more than one overlap of a short value
    const both = await KeyedMatcher.build(new Map([['LONG', long]]));
    for (const spelling of ['utf8', 'utf16le', 'utf16be'] as const) {
      const bytes = spell(long, spelling);
      for (const k of [1, 2, 3, 1000, bytes.length - 1])
        expect(await both.holds(fileWith(bytes, SLICE_BYTES - k, SLICE_BYTES + bytes.length + 64))).toBe(true);
    }
  });

  it('finds a value spelled with a character above U+007F in UTF-8 across the boundary', async () => {
    const value = 'ключ-🔐-slice-value';
    const both = await KeyedMatcher.build(new Map([['UNI', value]]));
    const bytes = Buffer.from(value, 'utf8');
    for (const k of offsets(bytes.length))
      expect(await both.namesIn(fileWith(bytes, SLICE_BYTES - k))).toEqual(['UNI']);
  });
});
