import { describe, expect, test } from 'bun:test';
import { isPicturePath, MAX_PICTURE_PIXELS, readPicture } from '../../src/picture-bytes.ts';
import { HOSTILE } from './picture-bytes-hostile.ts';

const ascii = (text: string): number[] => [...text].map(letter => letter.charCodeAt(0));
const two = (value: number): number[] => [value >> 8, value & 0xff];
const four = (value: number): number[] => [...two(Math.floor(value / 65_536)), ...two(value % 65_536)];
const low = (value: number, count: number): number[] =>
  Array.from({ length: count }, (_, at) => Math.floor(value / 256 ** at) % 256);
const rest = (count: number): number[] => Array.from({ length: count }, () => 0);

const png = (width: number, height: number): Uint8Array =>
  Uint8Array.from([
    0x89,
    ...ascii('PNG'),
    13,
    10,
    26,
    10,
    ...four(13),
    ...ascii('IHDR'),
    ...four(width),
    ...four(height),
    ...rest(9),
  ]);
const gif = (width: number, height: number): Uint8Array =>
  Uint8Array.from([...ascii('GIF89a'), ...low(width, 2), ...low(height, 2), ...rest(9)]);
const jpeg = (width: number, height: number): Uint8Array =>
  Uint8Array.from([
    ...[0xff, 0xd8, 0xff, 0xe0, ...two(16), ...rest(14)],
    // A part that holds what looks like a frame header: it is stepped over, not searched.
    ...[0xff, 0xe1, ...two(12), 0xff, 0xc0, ...two(9), 8, ...two(1), ...two(1), 0],
    ...[0xff, 0xff, 0xc2, ...two(17), 8, ...two(height), ...two(width), ...rest(12)],
  ]);
const webp = (kind: string, body: readonly number[]): Uint8Array =>
  Uint8Array.from([...ascii('RIFF'), ...four(0), ...ascii('WEBP'), ...ascii(kind), ...four(0), ...body, ...rest(12)]);
const text = (written: string): Uint8Array => new TextEncoder().encode(written);
const base64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64');

describe('what a file is, by its own bytes', () => {
  test('each of the five kinds, with the size it is drawn at', () => {
    const lossless = [0x2f, ...low(640 - 1 + (480 - 1) * 16_384, 4)];
    for (const [type, bytes] of [
      ['image/png', png(640, 480)],
      ['image/gif', gif(640, 480)],
      ['image/jpeg', jpeg(640, 480)],
      ['image/webp', webp('VP8X', [...rest(4), ...low(639, 3), ...low(479, 3)])],
      ['image/webp', webp('VP8L', lossless)],
      ['image/webp', webp('VP8 ', [...rest(3), 0x9d, 0x01, 0x2a, ...low(640, 2), ...low(480, 2)])],
      [
        'image/svg+xml',
        text('<?xml version="1.0"?>\n<!-- a boat -->\n<svg width="640" height=\'480px\'><path/></svg>'),
      ],
    ] as const)
      expect(readPicture(bytes), type).toEqual({ kind: 'picture', type, width: 640, height: 480 });
  });

  test('a drawing with no size of its own is a picture; the browser fits it', () => {
    expect(readPicture(text('\uFEFF<svg viewBox="0 0 9 9" width="100%" height="2em"/>'))).toEqual({
      kind: 'picture',
      type: 'image/svg+xml',
    });
  });

  test('anything else is not a picture, whatever its name says', () => {
    for (const bytes of [
      new Uint8Array(0),
      text('API_KEY=made-up'),
      text('<html><svg></svg></html>'),
      text('<svgs>'),
      text('<!DOCTYPE svg [<!ENTITY a "<image/>">]><svg>&a;</svg>'),
      // The list of names hidden behind something that reads as a drawing.
      text('<!DOCTYPE svg [<!--><svg --><!ENTITY a "aaaa">]><svg>&a;</svg>'),
      png(0, 10),
      png(10, 10).slice(0, 20),
      Uint8Array.from([0xff, 0xd8, 0xff, 0xda, ...rest(20)]),
      Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, ...rest(20)]),
      webp('VP8L', [0x11, ...rest(8)]),
      webp('ALPH', rest(8)),
    ])
      expect(readPicture(bytes)).toEqual({ kind: 'unknown' });
  });

  test('a small file that unfolds to a huge picture is not drawn, one written into a drawing neither', () => {
    expect(readPicture(png(8_000, 5_000))).toMatchObject({ kind: 'picture', width: 8_000 });
    expect(8_000 * 5_000).toBe(MAX_PICTURE_PIXELS);
    const huge = { kind: 'too_large_to_draw' } as const;
    expect(readPicture(png(8_001, 5_000))).toEqual(huge);
    expect(readPicture(jpeg(65_535, 65_535))).toEqual(huge);
    expect(readPicture(text('<svg width="99999" height="99999"/>'))).toEqual(huge);
    const inside = `<svg><image href="data:image/png;base64,${base64(png(50_000, 50_000))}"/></svg>`;
    expect(readPicture(text(inside))).toEqual(huge);
    // Many that fit alone do not fit together.
    const some = `<image href="data:image/png;base64,${base64(png(6_000, 3_000))}"/>`;
    expect(readPicture(text(`<svg>${some}${some}</svg>`)).kind).toBe('picture');
    expect(readPicture(text(`<svg>${some}${some}${some}</svg>`))).toEqual(huge);
  });

  test('a picture written into a drawing is found however its address is spelled, and one that does not say its size is not drawn', () => {
    const drawn = (address: string): string => readPicture(text(`<svg><image href="${address}"/></svg>`)).kind;
    const large = base64(png(50_000, 50_000));
    for (const address of [
      `d&#97;ta:im&#x61;ge/png;base64,${large}`,
      `da&#10;ta:image/png;base64,${large}`,
      `DATA:text/plain;charset=x;base64,${large}`,
      `data:image/png;a='${'b'.repeat(3_000)}';base64,${large}`,
      `data:;base64,%${large.charCodeAt(0).toString(16)}${large.slice(1)}`,
      `data:image/gif,${[...gif(65_000, 65_000)].map(byte => `%${byte.toString(16).padStart(2, '0')}`).join('')}`,
    ])
      expect(drawn(address), address.slice(0, 40)).toBe('too_large_to_draw');
    const style = `<svg><style>p{background:url(\\64 ata:image/png;base64,${large})}</style></svg>`;
    expect(readPicture(text(style)).kind).toBe('too_large_to_draw');
    for (const inner of ['<svg xmlns="x"/>', 'BM and more', `${String.fromCharCode(0x89)}PNG and no size`])
      expect(drawn(`data:image/png;base64,${btoa(inner)}`), inner).toBe('unknown');
    for (const inner of [`%3Csvg width='1'/%3E`, '&lt;svg/>', '&#60;!-- far --&#62;&#60;svg/>', '%20%20%3Cx:svg/%3E'])
      expect(drawn(`data:image/svg+xml,${inner}`), inner).toBe('unknown');
    // What is no picture counts nothing: a font, and words.
    expect(drawn(`data:font/woff2;base64,${btoa('wOF2 and its letters')}`)).toBe('picture');
    expect(readPicture(text('<svg><title>The data: tides, by hour &#8217;</title></svg>')).kind).toBe('picture');
    expect(drawn(`data:image/png;base64,${base64(png(10, 10))}`)).toBe('picture');
  });

  // How long five megabytes of them take is measured in `tests/perf/picture-bytes.test.ts`.
  test('addresses and numbers that lead nowhere are no picture, and a drawing with more files in it than are looked at is not drawn', () => {
    for (const piece of HOSTILE)
      expect(readPicture(text(`<svg>${piece.repeat(1_000)}</svg>`)).kind, piece).toBe('picture');
    const files = (count: number) => readPicture(text(`<svg>${'<a href="data:,"/>'.repeat(count)}</svg>`)).kind;
    expect(files(500)).toBe('picture');
    expect(files(501)).toBe('unknown');
  });

  test('a part of a larger memory is read from where it begins', () => {
    const around = new Uint8Array(200);
    around.set(png(3, 4), 50);
    expect(readPicture(around.subarray(50, 90))).toMatchObject({ width: 3, height: 4 });
  });
});

test('a picture is offered by the end of its name, in any case', () => {
  expect(['a.png', 'x/B.JPG', 'c.jpeg', 'd.gif', 'e.webp', 'f.svg'].every(isPicturePath)).toBe(true);
  expect(['png', 'a.png.txt', 'a.avif', 'a.svgz', 'a.md'].some(isPicturePath)).toBe(false);
});
