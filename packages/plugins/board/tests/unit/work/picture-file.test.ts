import { describe, expect, test } from 'bun:test';
import { pictureFault, pictureTypeOf } from '../../../contract/index.ts';
import { PNG } from '../../support/design-world.ts';

const CUT = 'this picture is cut off or damaged: make it again';
const text = (words: string): Uint8Array => new TextEncoder().encode(words);
const joined = (...parts: readonly (readonly number[] | Uint8Array)[]): Uint8Array =>
  new Uint8Array(parts.flatMap(part => [...part]));
/** One part of a JPEG behind its mark: its length counts itself. */
const part = (mark: number, data: readonly number[]): readonly number[] => [
  0xff,
  mark,
  (data.length + 2) >> 8,
  (data.length + 2) & 0xff,
  ...data,
];
const END = [0xff, 0xd9];
/** As a camera writes it: a small preview in front, whole with its own end mark, then the picture in two passes. */
const JPEG = joined(
  [0xff, 0xd8],
  part(0xe1, [...text('Exif'), 0xff, 0xd8, 0xff, 0xda, 0, 2, 7, ...END]),
  part(0xc2, [8, 0, 1, 0, 1, 1]),
  part(0xda, [1, 1, 0]),
  [1, 2, 0xff, 0x00, 3, 0xff, 0xd0, 4],
  part(0xc4, [0, 1]),
  [0xff],
  part(0xda, [1, 1, 0]),
  [5, 6],
  END,
);
const GIF = new Uint8Array(Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64'));
const WEBP = joined(text('RIFF'), [18, 0, 0, 0], text('WEBPVP8L'), [6, 0, 0, 0, 0x2f, 0, 0, 0, 0, 0]);
const KINDS = { png: PNG, jpeg: JPEG, gif: GIF, webp: WEBP };

describe('a picture file', () => {
  test('is known by its first bytes, never by a name', () => {
    const of = (words: string) => pictureTypeOf(text(words));
    for (const [kind, bytes] of Object.entries(KINDS)) expect(pictureTypeOf(bytes)).toBe(kind as never);
    expect(of('RIFF1234WAVE')).toBeUndefined();
    expect(of('\uFEFF<?xml version="1.0"?>\n<!-- a -->\n<svg xmlns="x">')).toBe('svg');
    expect(of('<!DOCTYPE html><svg>')).toBeUndefined();
    expect(of('')).toBeUndefined();
    expect(pictureFault(text('a bed'))).toContain('no picture a design can show');
  });
  test.each(Object.entries(KINDS))(
    '%s: whole it goes, also with more behind its end; cut anywhere it does not',
    (_kind, bytes) => {
      expect(pictureFault(bytes)).toBeUndefined();
      expect(pictureFault(joined(bytes, [0, 0]))).toBeUndefined();
      const taken = Array.from({ length: bytes.length }, (_, length) => length).filter(
        length => pictureFault(bytes.subarray(0, length)) === undefined,
      );
      expect(taken).toEqual([]);
      expect(pictureFault(bytes.subarray(0, bytes.length - 1))).toBe(CUT);
    },
  );
  test('a png with one byte changed is damaged, wherever it is', () => {
    for (let at = 8; at < PNG.length; at += 1) {
      const changed = PNG.slice();
      changed[at] = (changed[at] ?? 0) ^ 1;
      expect(pictureFault(changed)).toBe(CUT);
    }
  });
  test('one with an end and no picture in it, or with parts nobody knows, is not whole', () => {
    expect(pictureFault(joined(PNG.subarray(0, 33), PNG.subarray(-12)))).toBe(CUT);
    expect(pictureFault(joined([0xff, 0xd8], part(0xe0, [1]), END))).toBe(CUT);
    expect(pictureFault(joined([0xff, 0xd8], part(0xe0, [1]), [7, 7, 7, 7]))).toBe(CUT);
    expect(pictureFault(joined(PNG.subarray(0, 8), PNG.subarray(33)))).toBe(CUT);
    expect(pictureFault(joined(text('RIFF'), [14, 0, 0, 0], text('WEBPEXIF'), [1, 0, 0, 0, 7, 0]))).toBe(CUT);
    expect(pictureFault(WEBP.map((byte, at) => (at === 16 ? 7 : byte)))).toBe(CUT);
    expect(pictureFault(joined(GIF.subarray(0, 19), [0x3b]))).toBe(CUT);
    expect(pictureFault(joined(GIF.subarray(0, 19), [0x07, 0x3b]))).toBe(CUT);
  });
  test('it is read where it stands, also in the middle of a larger piece of memory', () => {
    expect(pictureFault(joined([9, 9, 9], PNG).subarray(3))).toBeUndefined();
  });
  test('an svg is taken: one that is not whole is not drawn, and its text stands there', () => {
    expect(pictureFault(text('<svg xmlns="http://www.w3.org/2000/svg"><path d="M0'))).toBeUndefined();
  });
});
