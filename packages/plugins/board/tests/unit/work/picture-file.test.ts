/** What a picture file is, and whether all of it is there. A browser calls a cut picture drawn, so it is asked for before a design is taken. */
import { describe, expect, test } from 'bun:test';
import { pictureFault, pictureTypeOf } from '../../../contract/index.ts';
import { PNG } from '../../support/design-world.ts';

const CUT = 'is cut off or damaged: make it again';
const file = (base64: string): Uint8Array => new Uint8Array(Buffer.from(base64, 'base64'));
const text = (words: string): Uint8Array => new TextEncoder().encode(words);
const joined = (...parts: readonly (Uint8Array | readonly number[])[]): Uint8Array =>
  Uint8Array.from(parts.flatMap(part => [...part]));
/** Made by real encoders, one point each. */
const JPEG = file(
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDABALDA4MChAODQ4SERATGCgaGBYWGDEjJR0oOjM9PDkzODdASFxOQERXRTc4UG1RV19iZ2hnPk1xeXBkeFxlZ2P/2wBDARESEhgVGC8aGi9jQjhCY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2P/wAARCAABAAEDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwC3RRRXy58af//Z',
);
const GIF = file('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7');
const WEBP = file(
  'UklGRlYAAABXRUJQVlA4WAoAAAAQAAAAAAAAAAAAQUxQSAIAAAAAf1ZQOCAuAAAA0AEAnQEqAQABAALATCWgAnS6AfgAA7AA/t1Ef/PzO7cX9Vv/r0fz0fz0f44QAA==',
);
/** The same photo with a small picture of itself in its head, as phones write it. */
const PHOTO = joined(JPEG.subarray(0, 2), [0xff, 0xe1, (JPEG.length + 2) >> 8, (JPEG.length + 2) & 0xff], JPEG, JPEG.subarray(2));
const riff = (...parts: readonly (Uint8Array | readonly number[])[]): Uint8Array => {
  const body = joined(text('WEBP'), ...parts);
  return joined(text('RIFF'), [body.length & 0xff, body.length >> 8, 0, 0], body);
};

test('a picture is known by its first bytes', () => {
  expect(pictureTypeOf(PNG)).toBe('png');
  expect(pictureTypeOf(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe('jpeg');
  expect(pictureTypeOf(text('GIF89a'))).toBe('gif');
  expect(pictureTypeOf(text('RIFF1234WEBP'))).toBe('webp');
  expect(pictureTypeOf(text('RIFF1234WAVE'))).toBeUndefined();
  expect(pictureTypeOf(text('\uFEFF<?xml version="1.0"?>\n<!-- a -->\n<svg xmlns="x">'))).toBe('svg');
  expect(pictureTypeOf(text('<svg/>'))).toBe('svg');
  expect(pictureTypeOf(text('<!DOCTYPE html><svg>'))).toBeUndefined();
  expect(pictureFault(text(''))).toContain('use png, jpeg, webp, gif or svg');
});

describe('all of it is there', () => {
  const whole = { png: PNG, jpeg: JPEG, 'a photo with a small one in its head': PHOTO, gif: GIF, webp: WEBP };
  for (const [name, bytes] of Object.entries(whole))
    test(`${name}: whole it goes, cut at any byte it does not`, () => {
      expect(pictureFault(bytes)).toBeUndefined();
      const taken = Array.from({ length: bytes.length - 1 }, (_, at) => at + 1).filter(
        size => pictureFault(bytes.subarray(0, size)) === undefined,
      );
      expect(taken).toEqual([]);
    });
  test('one byte changed anywhere in a PNG is seen', () => {
    const missed = Array.from(PNG, (_, at) => at).filter(
      at => pictureFault(PNG.with(at, (PNG[at] ?? 0) ^ 1)) === undefined,
    );
    expect(missed).toEqual([]);
  });
  test('what stands behind the end is nobody’s business', () => {
    for (const bytes of [PNG, JPEG, GIF, WEBP]) expect(pictureFault(joined(bytes, [1, 2, 3]))).toBeUndefined();
  });
  test('an SVG is text: it stands on its page by its letters when it cannot be drawn', () => {
    expect(pictureFault(text('<svg><path d="M0'))).toBeUndefined();
  });
  test('a file with an end and no picture in it', () => {
    const empty = joined(PNG.subarray(0, 33), PNG.subarray(PNG.length - 12));
    expect(pictureFault(empty)).toBe(CUT);
    expect(pictureFault(joined(PNG.subarray(0, 8), PNG.subarray(33)))).toBe(CUT); // no head
    expect(pictureFault(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]))).toBe(CUT);
    expect(pictureFault(joined(GIF.subarray(0, 13), [0, 0, 0, 0, 0, 0, 0x3b]))).toBe(CUT);
    expect(pictureFault(riff(text('EXIF'), [2, 0, 0, 0, 1, 2]))).toBe(CUT);
  });
});

describe('a length is the file’s own word', () => {
  test('one that runs past the end, or stands still, ends the look', () => {
    expect(pictureFault(joined(PNG.subarray(0, 8), [0xff, 0xff, 0xff, 0xff], PNG.subarray(12)))).toBe(CUT);
    for (const size of [0, 1, 0xffff])
      expect(pictureFault(joined([0xff, 0xd8, 0xff, 0xe1, size >> 8, size & 0xff], JPEG.subarray(2)))).toBe(CUT);
    expect(pictureFault(riff(text('VP8 '), [0xff, 0xff, 0xff, 0xff], new Uint8Array(20)))).toBe(CUT);
    expect(pictureFault(joined(GIF.subarray(0, 13), new Uint8Array(6), [0x21, 0xf9, 0xff, 1]))).toBe(CUT);
    expect(pictureFault(joined(GIF.subarray(0, 13), new Uint8Array(6), [0x2c, 0, 0]))).toBe(CUT);
    expect(pictureFault(text('GIF89a'))).toBe(CUT);
  });
  test('an odd last part of a WebP may leave its filling byte out', () => {
    expect(pictureFault(riff(text('VP8 '), [3, 0, 0, 0, 1, 2, 3]))).toBeUndefined();
    expect(pictureFault(riff(text('VP8 '), [3, 0, 0, 0, 1, 2, 3, 0]))).toBeUndefined();
    expect(pictureFault(riff(text('ALPH'), [1, 0, 0, 0, 1, 0], text('VP8L'), [2, 0, 0, 0, 1, 2]))).toBeUndefined();
  });
  test('a JPEG: filling bytes, marks without a length, and bytes that belong to no part', () => {
    const scan = [0xff, 0xda, 0, 2];
    expect(pictureFault(joined([0xff, 0xd8, 0xff, 0xff, 0x01], scan, [7, 0xff, 0, 0xff, 0xd0, 7, 0xff, 0xd9]))).toBeUndefined();
    expect(pictureFault(joined([0xff, 0xd8, 0xff, 0xe0, 0, 2, 7], scan, [0xff, 0xd9]))).toBe(CUT);
  });
});
