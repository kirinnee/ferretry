import { describe, expect, it } from 'bun:test';
import { KeyedMatcher, SLICE_BYTES } from '../../../../daemon/lib/secrets/keyed-matcher.ts';

/**
 * CORE-4: the EXHAUSTIVE slice-boundary sweep. The unit tier (`tests/unit/daemon/secrets/keyed-matcher-slices.test.ts`)
 * checks a handful of offsets per spelling; this tier places a value at EVERY byte offset across the 1 MiB boundary
 * (k = 0..length-1), in UTF-8, UTF-16 LE and BE (both alignments come from the offset parity), for both verdicts. It
 * allocates a slice-sized file per offset, which is why it is not a unit test.
 */

type Spelling = 'utf8' | 'utf16le' | 'utf16be';

const spell = (text: string, spelling: Spelling): Buffer =>
  spelling === 'utf16be' ? Buffer.from(text, 'utf16le').swap16() : Buffer.from(text, spelling);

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

describe('the file verdict finds a value across the boundary at EVERY byte offset', () => {
  const cases: [string, string, readonly Spelling[]][] = [
    ['SINGLE', SINGLE, ['utf8', 'utf16le', 'utf16be']],
    ['LINES', 'slice-line-one-of-the-key\r\nslice-line-two-of-the-key\r\n', ['utf8', 'utf16le', 'utf16be']],
    ['LINES', 'slice-line-one-of-the-key\nslice-line-two-of-the-key', ['utf8', 'utf16le', 'utf16be']],
  ];

  for (const [name, text, spellings] of cases)
    for (const spelling of spellings)
      it(`${name}: ${JSON.stringify(text.slice(0, 22))}… as ${spelling}`, async () => {
        const bytes = spell(text, spelling);
        for (let k = 0; k < bytes.length; k++) {
          const file = fileWith(bytes, SLICE_BYTES - k);
          expect(await matcher.holds(file)).toBe(true);
          expect(await matcher.namesIn(file)).toContain(name);
        }
      }, 120_000);

  it('a changed last byte holds nothing at any offset', async () => {
    for (const spelling of ['utf8', 'utf16le', 'utf16be'] as const) {
      const bytes = spell(SINGLE.slice(0, -1) + 'X', spelling);
      for (let k = 0; k < bytes.length; k++) expect(await matcher.holds(fileWith(bytes, SLICE_BYTES - k))).toBe(false);
    }
  }, 120_000);

  it('a character above U+007F in UTF-8 is found at every offset', async () => {
    const value = 'ключ-🔐-slice-value';
    const both = await KeyedMatcher.build(new Map([['UNI', value]]));
    const bytes = Buffer.from(value, 'utf8');
    for (let k = 0; k < bytes.length; k++)
      expect(await both.namesIn(fileWith(bytes, SLICE_BYTES - k))).toEqual(['UNI']);
  }, 120_000);
});
