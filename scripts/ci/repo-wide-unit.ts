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
import { dirname, join, normalize } from 'node:path';

export const REPO_WIDE_LIST = 'config/repo-wide-unit-tests.txt';

/** A directory walk: `readdir`, a `Glob`, or `git ls-files`. */
const WALKS = /readdir|\bGlob\b|ls-files/u;
/** A path that climbs to the repository or the packages folder: `../` four times or more (also `'../../../..'`). */
const CLIMBS = /\.\.(?:\/\.\.){3,}/u;

/** Whether a unit test's text reads the whole repository: it names `packages/**`, or it walks directories from four or more folders up. */
export const readsEveryFile = (text: string): boolean =>
  text.includes('packages/**') || (WALKS.test(text) && CLIMBS.test(text));

/** A relative import (`from './x.ts'`, `import('../x.ts')`, `require('./x')`): its specifier. */
const RELATIVE_IMPORT = /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*)['"](\.{1,2}\/[^'"]+)['"]/gu;
/** A helper a test leans on lives in a folder of tests, testing code or repository scripts. */
const HELPER_FOLDER = /(?:^|\/)(?:tests|testing|scripts)\//u;
/**
 * Helpers that read every package of the workspace by NAME, whatever their text looks like: `scripts/gen/lib/workspace.ts` is the one view of the workspace
 * (every package.json and manifest, through a `Bun.Glob` of the root's workspaces), and about 55 unit tests lean on it (all of packages/core/gate/tests/unit, and more).
 */
export const SWEEP_HELPERS: ReadonlySet<string> = new Set(['scripts/gen/lib/workspace.ts']);

/** How many imports deep a sweep is looked for in helpers (the test, its helper, the helper's helper). */
export const HELPER_DEPTH = 2;

/**
 * Whether a unit test reads every file of the repository, by itself OR through a helper it imports (a `tests/support/` file, a `testing/` kit, a
 * `scripts/` library, one or two steps away): a sweep that sits in a helper turns every test that uses it red by a change anywhere (daven, PR 4678:
 * `notice-raisers.test.ts` walks through `tests/support/notice-raisers.ts`; about 50 gate tests read every manifest through `scripts/gen/lib/workspace.ts`).
 * `read` returns a file's text, or undefined when it is not there.
 */
export const reachesEveryFile = (
  file: string,
  read: (path: string) => string | undefined,
  depth: number = HELPER_DEPTH,
): boolean => {
  const seen = new Set<string>();
  const visit = (path: string, left: number): boolean => {
    if (seen.has(path)) return false;
    seen.add(path);
    if (SWEEP_HELPERS.has(path)) return true;
    const text = read(path);
    if (text === undefined) return false;
    if (readsEveryFile(text)) return true;
    if (left === 0) return false;
    for (const match of text.matchAll(RELATIVE_IMPORT)) {
      const next = normalize(join(dirname(path), match[1] ?? ''));
      if (HELPER_FOLDER.test(next) && visit(next, left - 1)) return true;
    }
    return false;
  };
  return visit(file, depth);
};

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
