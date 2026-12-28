import { expect, test } from 'bun:test';
import { interleavedBest } from '@ferretry/std/testing/linear-time';
import { letterForLetter } from '../../../contract/index.ts';

/** An approved text may hold one line of 100 KB, and it is written out on the page as well as in the daemon. */
test('one line of 100,000 signs is written out in a moment, whatever the signs are', () => {
  for (const sign of ['[', '|', '`', '*', ' ', '\\', '> ', '**a ', '[a](', '|-', ':', '`a``b', ' _', '- ', '-', '\t']) {
    // Under a line with a pipe, where it could also be the second line of a table.
    const line = (length: number) => `a | b\n${sign.repeat(length / sign.length)}x`;
    const { large } = interleavedBest(
      () => letterForLetter(line(100_000)),
      () => letterForLetter(line(25_000)),
      { rounds: 3 },
    );
    expect([sign, large < 250]).toEqual([sign, true]);
  }
});

test('an address with a long run of dots or brackets behind it is written out in a moment', () => {
  for (const sign of ['.', ')', '~'])
    for (const end of ['', 'x']) {
      const line = (length: number) => `https://x${sign.repeat(length)}${end}`;
      const { large } = interleavedBest(
        () => letterForLetter(line(60_000)),
        () => letterForLetter(line(15_000)),
        { rounds: 3 },
      );
      expect([sign, end, large < 250]).toEqual([sign, end, true]);
    }
});
