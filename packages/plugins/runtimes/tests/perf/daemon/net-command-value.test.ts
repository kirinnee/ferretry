/**
 * CFG-LEAK (ii) fix 3 (I): the one rule for an MCP server's `command` stays linear to 256 KiB. What it shows and
 * withholds is tests/unit/daemon/net-command-value.test.ts; this file holds only the time. Fake values only.
 */
import { describe, it } from 'bun:test';
import should from 'should';
import { ratioOf } from '@ferretry/std/testing/linear-time';
import { commandWithheld } from '../../../daemon/lib/service/command-line.ts';

const V = 'Zk3pQ9vXw2LmN7rT';

/** `size` characters of items that all differ: a command whose words are never one word over again. */
const distinct = (size: number, item: (index: number) => string): string => {
  const parts: string[] = [];
  for (let length = 0, index = 0; length < size; index += 1) {
    const part = item(index);
    parts.push(part);
    length += part.length;
  }
  return parts.join('');
};

describe('CFG-LEAK (ii) fix 3 (I): the command rule is linear', () => {
  // One test per shape. The timeout is the shape's local time (words 1.5 s, pointers 3.6 s, header pairs 1.8 s; the
  // shapes whose words all differ take what the same shape repeated does) with at least four times the headroom; it is
  // a margin for a loaded runner, not a speed claim. A command that repeats one word is the cheap case for any reader
  // that remembers words, so each repeating shape has one whose words all differ: that is the cost of a real command.
  const shapes: readonly (readonly [string, (size: number) => string, number])[] = [
    ['a long command of words', size => `srv ${'ab '.repeat(size / 3)}`, 15_000],
    ['a long command of pointers', size => `env ${'K=$K '.repeat(size / 5)}srv`, 20_000],
    ['a long command of words that each open a document', size => `srv ${'{a '.repeat(size / 3)}`, 15_000],
    ['a long command of header pairs', size => `curl ${`-H "X: ${V}" `.repeat(size / 24)}`, 15_000],
    ['a long command of words that all differ', size => `srv ${distinct(size, index => `w${index} `)}`, 15_000],
    ['a long command of pointers that all differ', size => `env ${distinct(size, i => `K${i}=$K${i} `)}srv`, 20_000],
    [
      'a long command of words that each open a different document',
      size => `srv ${distinct(size, index => `{a${index} `)}`,
      15_000,
    ],
    [
      'a long command of header pairs that all differ',
      size => `curl ${distinct(size, index => `-H "X${index}: ${V}" `)}`,
      15_000,
    ],
  ];
  for (const [name, make, timeoutMs] of shapes) {
    it(
      `should stay linear to 256 KiB on a long command of blanks and words and of pointers: ${name}`,
      () => {
        // Act: the ratio of 256 to 128 KiB stays under 3 (a quadratic rule would give about 4).
        const ratio = ratioOf(
          () => commandWithheld(make(256 * 1024)),
          () => commandWithheld(make(128 * 1024)),
        );

        // Assert
        should(ratio).be.below(3, name);
      },
      timeoutMs,
    );
  }
});
