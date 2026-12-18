/**
 * CFG-LEAK (ii) the text of an instructions or hooks file (`content`) is cut and netted in linear time to 256 KiB.
 * What is withheld is tests/unit/daemon/net-component-text.test.ts; this file holds only the time. Fake values only.
 */
import { describe, it } from 'bun:test';
import should from 'should';
import { ratioOf } from '@ferretry/std/testing/linear-time';
import { shownFor } from '../../unit/daemon/redact-support.ts';

const LONG40 = 'Zk3pQ9vXw2LmN7rTHy8cBt4Fg6SdJ1uEqW5eR0tY';

/** `size` characters of items that all differ: the text a person writes, whose lines are never one line over again. */
const distinct = (size: number, item: (index: number) => string): string => {
  const parts: string[] = [];
  for (let length = 0, index = 0; length < size; index += 1) {
    const part = item(index);
    parts.push(part);
    length += part.length;
  }
  return parts.join('');
};

describe('CFG-LEAK (ii) the netted text of a component file is linear', () => {
  // One test per shape. The timeout is the shape's local time (0.6, 5.7 and 1.2 s for the first three, in the order
  // below; the shapes whose lines all differ take what many short lines do) with at least four times the headroom; it
  // is a margin for a loaded runner, not a speed claim. A text that repeats one line is the cheap case for any reader
  // that remembers lines, so each repeating shape has one whose lines all differ: that is the cost of a real file.
  const shapes: readonly (readonly [string, (size: number) => string, number])[] = [
    ['one very long line', size => `key: ${'a1B2'.repeat(size / 4)}`, 10_000],
    ['many short lines', size => 'ab\n'.repeat(size / 3), 30_000],
    ['many lines each holding a long value', size => `key: ${LONG40}\n`.repeat(Math.ceil(size / 47)), 15_000],
    ['many short lines that all differ', size => distinct(size, index => `l${index}\n`), 30_000],
    ['many lines of a key and its value that all differ', size => distinct(size, i => `key${i}: v${i}\n`), 15_000],
    [
      'many lines of a flag and its value that all differ',
      size => distinct(size, i => `use --opt${i} v${i}\n`),
      30_000,
    ],
  ];
  for (const [name, make, timeoutMs] of shapes) {
    it(
      `should stay linear to 256 KiB on a very long line, many short lines and many lines of one key: ${name}`,
      () => {
        // Arrange
        shownFor(make(16 * 1024));
        const small = make(128 * 1024);
        const large = make(256 * 1024);

        // Act: the ratio of 256 to 128 KiB stays under 3 (a quadratic rule would give about 4).
        const ratio = ratioOf(
          () => shownFor(large),
          () => shownFor(small),
          { floorMs: 1 },
        );

        // Assert
        should(ratio).be.below(3, name);
      },
      timeoutMs,
    );
  }
});
