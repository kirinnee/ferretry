/**
 * A TASK IS NAMED BY ITS KIND (`B12`, `F412`, `I3`, `C9`), and every pattern in the product must take all of them. A pattern that takes only
 * `F` looks right, because most tasks are features, and then a bug or a chore silently gets no item, no key or no answer. Packages that may
 * not import the Board keep their own copy; this reads the sources of all of them, so a new kind, or an F-only pattern, turns it red.
 */
import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { CardIdSchema, RoundTripKeySchema, TASK_ID_PATTERN, TASK_KIND_PREFIX } from '../../contract/index.ts';

const PACKAGES = new URL('../../../../', import.meta.url).pathname;
const SKIPPED = ['tests', 'node_modules', 'dist', 'generated'];
const LETTERS = Object.values(TASK_KIND_PREFIX);

/** `F[1-9]`, `F[0-9]` or `F\d`, but not the end of a range such as `A-F`, or of a word. */
const ONLY_F = /(?<![A-Za-z0-9-])F(?:\[[01]-9\]|\\{1,2}d)/u;
/** A class of capital letters before a number: `[BFIC][1-9]`. */
const LETTER_CLASS = /\[([A-Z]{2,})\]\[[01]-9\]/gu;

const sources = (dir: string): readonly string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return SKIPPED.includes(entry.name) ? [] : sources(path);
    return /\.tsx?$/u.test(entry.name) ? [path] : [];
  });

const forgets = (text: string): boolean =>
  ONLY_F.test(text) ||
  [...text.matchAll(LETTER_CLASS)].some(
    ([, letters = '']) => letters.includes('F') && LETTERS.some(letter => !letters.includes(letter)),
  );

describe('every kind of task has a name every part can read', () => {
  test('no pattern in any package forgets a kind', () => {
    const files = sources(PACKAGES);
    expect(files.length).toBeGreaterThan(1000);
    expect(files.filter(file => forgets(readFileSync(file, 'utf8'))).map(file => relative(PACKAGES, file))).toEqual([]);
  });

  test('the check sees what it looks for', () => {
    for (const text of ['/^F[1-9][0-9]*$/u', "'loops.trip:F[1-9][0-9]*'", '/^&F\\d+$/', '/^[BFC][1-9]/u'])
      expect(forgets(text)).toBe(true);
    for (const text of ['/^[BFIC][1-9][0-9]{0,8}$/u', '/[0-9A-F]{4}/', 'IF[0]', '/^A[1-9][0-9]*$/u'])
      expect(forgets(text)).toBe(false);
  });

  test('the pattern reads letter for letter as it is stored in the schema hashes', () => {
    expect(TASK_ID_PATTERN.source).toBe('^[BFIC][1-9][0-9]{0,8}$');
    expect(TASK_ID_PATTERN.flags).toBe('u');
  });

  test('the board reads a task and a trip of every kind', () => {
    for (const letter of LETTERS) {
      expect(CardIdSchema.safeParse(`${letter}12`).success).toBe(true);
      expect(RoundTripKeySchema.safeParse(`loops.trip:${letter}12:g1:3`).success).toBe(true);
    }
    for (const key of ['loops.trip:X12:g1:3', 'loops.trip:F0:g1:3', 'loops.trip:F12:g0:3'])
      expect(RoundTripKeySchema.safeParse(key).success).toBe(false);
  });
});
