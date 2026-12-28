/**
 * The key-beside-its-word rule is linear in the length of a text: the ratio of the time at 256 KiB to the time at 64 KiB
 * (a 4x input) must stay under 8 (linear is 4, quadratic is 16). Only the ratio is held, never a wall-clock bound.
 *
 * Fake only: the shapes are runs of key-like text and are none.
 */
import { describe, expect, test } from 'bun:test';
import { findKeysBesideWords, keyBesideWordRanges, shownWords } from '../../src/credential-words/index.ts';
import { ratioOf } from '../../testing/linear-time.ts';

const KIB = 1024;
const SMALL = 64 * KIB;
const LARGE = 256 * KIB;
const MAX_RATIO = 8;

const SHAPES: readonly (readonly [string, (size: number) => string])[] = [
  [
    'bearer after bearer',
    size => 'Authorization: Bearer Zk3pQ9vLm2Xa7TrB '.repeat(Math.ceil(size / 36)).slice(0, size),
  ],
  ['a key header and nothing after it', size => 'X-Api-Key:'.repeat(Math.ceil(size / 10)).slice(0, size)],
  ['a long name run with no separator', size => 'ACME_SERVICE_TOKEN'.repeat(Math.ceil(size / 18)).slice(0, size)],
  ['a name, then a long run of blanks', size => `ACME_TOKEN${' '.repeat(size)}`.slice(0, size)],
  ['query keys with no end', size => '?token='.repeat(Math.ceil(size / 7)).slice(0, size)],
  ['one value that never ends', size => `token=${'Ab1'.repeat(Math.ceil(size / 3))}`.slice(0, size)],
  ['basic-auth users of curl', size => 'curl -u a:Zk3pQ9vLm2Xa7TrB; '.repeat(Math.ceil(size / 28)).slice(0, size)],
  ['basic-auth users with no program', size => '; -u a:Zk3pQ9vLm2Xa7TrB'.repeat(Math.ceil(size / 23)).slice(0, size)],
  ['a name chain', size => 'a=b='.repeat(Math.ceil(size / 4)).slice(0, size)],
];

describe('a key beside its word is read in linear time at 256 KiB', () => {
  for (const [label, make] of SHAPES) {
    test(`the ranges are linear on ${label}`, () => {
      const small = make(SMALL);
      const large = make(LARGE);
      const ratio = ratioOf(
        () => keyBesideWordRanges(large),
        () => keyBesideWordRanges(small),
      );
      expect(ratio).toBeLessThan(MAX_RATIO);
    });

    test(`the write rule and the mask are linear on ${label}`, () => {
      const small = make(SMALL);
      const large = make(LARGE);
      const written = ratioOf(
        () => findKeysBesideWords({ args: [large, large] }),
        () => findKeysBesideWords({ args: [small, small] }),
      );
      const shown = ratioOf(
        () => shownWords([large]),
        () => shownWords([small]),
      );
      expect(written).toBeLessThan(MAX_RATIO);
      expect(shown).toBeLessThan(MAX_RATIO);
    });
  }
});
