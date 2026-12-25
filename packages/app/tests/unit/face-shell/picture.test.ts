/** The size of a picture, read from its first bytes. The files here are only those bytes: nothing unpacks them. */
import { describe, test } from 'bun:test';
import should from 'should';
import { pixelsOf } from '../../../scripts/face-shell/picture.ts';

const source = (...parts: (string | readonly number[])[]): string =>
  `data:image/png;base64,${Buffer.concat(parts.map(part => (typeof part === 'string' ? Buffer.from(part, 'latin1') : Buffer.from(part)))).toString('base64')}`;
const PNG = [[0x89], 'PNG\r\n\x1a\n', [0, 0, 0, 13], 'IHDR', [0, 1, 0, 0, 0, 0, 0, 3]] as const;
const size = [0, 0, 0, 0];

describe('the pixels of a built-in picture', () => {
  test('should be read from every kind the list allows', () => {
    for (const [name, picture, pixels] of [
      ['png', source(...PNG), 65_536 * 3],
      ['jpeg', source([0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 1, 0xff, 0xc2, 0, 11, 8, 2, 0, 1, 4]), 512 * 260],
      ['webp', source('RIFF', size, 'WEBPVP8 ', size, [0, 0, 0, 0x9d, 1, 0x2a, 0x20, 1, 0x10, 0]), 288 * 16],
      ['webp without loss', source('RIFF', size, 'WEBPVP8L', size, [0x2f, 0xff, 0xc3, 0x01, 0]), 1_024 * 8],
      ['long webp', source('RIFF', size, 'WEBPVP8X', size, [0, 0, 0, 0, 9, 0, 0, 4, 0, 0]), 50],
    ] as const)
      should(pixelsOf(picture)).equal(pixels, name);
  });

  test('should be nothing for a picture that moves, or that cannot be read', () => {
    for (const picture of [
      source(...PNG, 'acTL'),
      source('RIFF', size, 'WEBPVP8X', size, [2, 0, 0, 0, 9, 0, 0, 4, 0, 0]),
      source([0xff, 0xd8, 0xff, 0xc4, 0, 2]),
      // Extra bytes before a marker, which browsers skip: read as one, they lead to a made-up size.
      source([0xff, 0xd8, 0xff, 0xff, 0xe0, 0, 4, 1, 1, 0xff, 0xc0, 0, 11, 8, 0, 1, 0, 1]),
      source('GIF89a'),
      'data:image/png;base64,=',
      'data:image/png;base64,',
    ])
      should(pixelsOf(picture)).be.null();
  });
});
