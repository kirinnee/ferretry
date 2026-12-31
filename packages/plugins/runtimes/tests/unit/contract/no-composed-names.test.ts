/**
 * THE OLD COMPOSED NAME MUST NOT COME BACK ("Claude · Claude.ai sign-in", "Claude · signed in on this machine", "Codex · API key"): the way of
 * signing in inside a name reads as an order to sign in on a login that works. A runtime
 * and its login are named by `runtime-words.ts` and nothing else.
 *
 * What it looks for, in the product source of every package (tests, comments and docs are not read):
 *   1. the names of the functions that built the old name (`runtimeDisplayName`, `loginDisplayName`, `runtimeAccounts…`, the two
 *      `…NameSource` types), so an old caller put back is named at once rather than failing later as a missing import;
 *   2. a string that puts the WAY OF SIGNING IN inside a name: a tool word, a separator, then "signed in on this machine", "…sign-in" or
 *      "API key". "Claude · sam" is a right name and is not looked for: the separator is not the finding, the sign-in way is.
 *
 * What it cannot see: words split over two constants or built from pieces at run time ("Claude" + " · " + way). The unit rows of
 * `runtime-words.test.ts` and the screens' own rows cover those by the name a screen actually shows.
 */
import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const OLD_FUNCTIONS =
  /\b(runtimeDisplayName|loginDisplayName|runtimeAccounts|runtimeAccountsFrom|RuntimeAccounts|LoginNameSource|RuntimeNameSource|LoginAccountSource)\b/u;
const WAY_IN_A_NAME =
  /\b(?:Claude|Codex|ChatGPT)(?:\.ai)?(?: ·| —| \(|,|:)? (?:signed in on this machine|Claude\.ai sign-in|ChatGPT sign-in|API key)\b/u;

/** One finding per offending line: `path:line what`. Comment lines are not read. */
export const composedNameFindings = (files: ReadonlyMap<string, string>): readonly string[] =>
  [...files].flatMap(([path, text]) =>
    text.split('\n').flatMap((line, at) => {
      const trimmed = line.trim();
      if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) return [];
      const found = OLD_FUNCTIONS.exec(line)?.[0] ?? WAY_IN_A_NAME.exec(line)?.[0];
      return found === undefined ? [] : [`${path}:${String(at + 1)} ${found}`];
    }),
  );

const REPO = join(import.meta.dir, '../../../../../..');

/** Every product source file: a package's app, contract, daemon, cli and worker halves, not its tests, fixtures, docs or node_modules. */
const productSource = (): ReadonlyMap<string, string> => {
  const files = new Map<string, string>();
  for (const path of new Bun.Glob('packages/**/*.{ts,tsx}').scanSync({ cwd: REPO })) {
    if (/(^|\/)(node_modules|tests|testing|generated|dist)\//u.test(path)) continue;
    files.set(path, readFileSync(join(REPO, path), 'utf8'));
  }
  return files;
};

describe('the old composed runtime name stays gone', () => {
  it('sees a way of signing in inside a name, and an old caller, but not a right name', () => {
    const rows: readonly (readonly [string, boolean])[] = [
      ["const name = 'Claude · signed in on this machine';", true],
      ["label: 'Claude · Claude.ai sign-in',", true],
      ['label: `Codex · ChatGPT sign-in`,', true],
      ["const name = 'Claude · API key';", true],
      ['const name = runtimeDisplayName(runtime, runtimes);', true],
      ["import { runtimeAccountsFrom } from '@ferretry/plugin-runtimes/contract';", true],
      ["const name = 'Claude · sam';", false],
      ["const name = 'Claude 2';", false],
      ["const name = 'ChatGPT';", false],
      ["throw new Error('Antigravity is not signed in on this machine; press Sign in');", false],
      ['// the old name was "Claude · signed in on this machine"', false],
      [' * ("Claude.ai sign-in", "Claude · API key")', false],
    ];
    for (const [line, bad] of rows) expect(composedNameFindings(new Map([['x.ts', line]])).length > 0, line).toBe(bad);
  });

  it('finds nothing in the product source of any package', () => {
    expect(composedNameFindings(productSource())).toEqual([]);
  });
});
