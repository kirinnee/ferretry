/**
 * THE REPOSITORY-WIDE UNIT TESTS: unit tests that live in ONE package but read EVERY file of the repository (a sweep of `packages/**`, a rule
 * about every source file, every manifest, every comment). A change ANYWHERE can turn one red, so the preflight runs them on every diff, not only
 * when their own package changed (PR 4668's package rule cannot see them: the file that breaks them is in another package; on train E's head
 * `packages/core/asks/tests/unit/ask-reference-sigil.test.ts` was red by a comment in plugins/onboarding and the READY check said green).
 *
 * The list is `config/repo-wide-unit-tests.txt` (one path a line, `#` comments). It is NOT a pattern the preflight guesses at run time: a test
 * (`repo-wide-unit.test.ts`) keeps it true both ways, by the detector below. A new sweeping test is red until it is listed, and a listed file that no
 * longer sweeps is red until it is taken off.
 */
import { readFileSync } from 'node:fs';

export const REPO_WIDE_LIST = 'config/repo-wide-unit-tests.txt';

/** A directory walk: `readdir`, a `Glob`, or `git ls-files`. */
const WALKS = /readdir|\bGlob\b|ls-files/u;
/** A path that climbs to the repository or the packages folder: `../` four times or more (also `'../../../..'`). */
const CLIMBS = /\.\.(?:\/\.\.){3,}/u;

/** Whether a unit test's text reads the whole repository: it names `packages/**`, or it walks directories from four or more folders up. */
export const readsEveryFile = (text: string): boolean =>
  text.includes('packages/**') || (WALKS.test(text) && CLIMBS.test(text));

/** The paths of a list file: blank lines and `#` comments dropped, the rest trimmed and sorted. */
export const parseList = (text: string): string[] =>
  text
    .split('\n')
    .map(line => line.replace(/#.*$/u, '').trim())
    .filter(line => line !== '')
    .sort();

/** The listed paths of the checked-in file; a missing or empty file is an error (a preflight must never run no sweep by accident). */
export const readList = (path: string = REPO_WIDE_LIST): string[] => {
  const list = parseList(readFileSync(path, 'utf8'));
  if (list.length === 0) throw new Error(`${path} lists no test: the repository-wide unit tests would not run`);
  return list;
};
