import { expect, test } from 'bun:test';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { NIX_UPDATE_SCRIPT_COMMIT, nixUpdateWithCopy } from '@ferretry/std';

/**
 * NO SHOWN TEXT GIVES A BARE `nix profile upgrade`. The line that updates a Nix profile entry is one string (`nixUpdateWithCopy`,
 * `packages/std/src/install-lines.ts`): the short call of the script at one fixed commit, which makes the copy itself. A second spelling
 * anywhere in shown text, for the entry `v5`, a refreshed upgrade, `--all`, an entry from a variable or any other, would let a person
 * update with no copy of their data.
 *
 * This reads the SOURCES (not one constant): EVERY line naming `nix profile upgrade` in the non-test text files of `packages/`, in
 * `INSTALLATION.md` and in `scripts/release/install.sh`. A hit passes only as: a comment (it explains, it shows nothing), steps in
 * WORDS that say the copy first, or a NAMED entry of the allow-list below, each with the true reason. The one line itself holds no such
 * words (the script has them), so `install-lines.ts` has no exception at all.
 * NOT seen: a command built as an array (`['nix', 'profile', 'upgrade', 'v5']`) or split over two lines.
 * NOT scanned: `docs/` (prose; `docs/updating.md` owns the update line and its examples carry the copy) and `*.test.*` / `tests/` (they
 * quote the bad forms on purpose).
 */

const repository = join(import.meta.dir, '../../../../..');
const OWNER = 'packages/std/src/install-lines.ts';
/** The one line: the script at a fixed 40-character commit, the word `update` (or `back`) and the entry. */
const SCRIPT_LINE =
  /^bash <\(curl [^)]*\/kirinnee\/ferretry\/[0-9a-f]{40}\/scripts\/release\/nix-update\.sh\) update v5$/u;

/** A line that may name `nix profile upgrade` WITHOUT the copy before it, and why that is true. Each must match exactly once. */
const ALLOWED: readonly { readonly file: string; readonly contains: string; readonly reason: string }[] = [
  {
    file: 'packages/plugins/updates/contract/install.ts',
    contains: 'steps: [{ command: nixLine(`profile upgrade ${method.element}`) }, restart]',
    reason:
      'the nix-profile plan is `kind: self` data: never run (the updater runs its own upgrade) and no screen lists its steps, but `fy update check --json` and `fy daemon update --check --json` print it',
  },
  {
    file: 'packages/cli/src/lib/update/updater.ts',
    contains: 'failedCommand(nixLine(`profile upgrade ${method.element}`)',
    reason:
      'the report of the command the updater itself ran and that failed, with its error: a sentence about what happened, not a line to paste',
  },
  {
    file: 'INSTALLATION.md',
    contains: 'or `nix profile upgrade`, restarts the daemon',
    reason: 'prose naming what `fy daemon update` runs for a Nix install, not a line to paste',
  },
];

/** A shown upgrade: the bare words, or the one helper that writes the long form (`nixLine('profile upgrade ...')`). */
const UPGRADE = /nix\s+profile\s+upgrade|nixLine\(\s*[`'"]profile\s+upgrade/u;

const TEXT = /\.(ts|tsx|css|html|sh|md|json|ya?ml|txt)$/u;

const files = (directory: string): string[] =>
  readdirSync(directory).flatMap(name => {
    if (name === 'node_modules' || name === 'tests' || name === 'dist' || name.startsWith('.')) return [];
    const path = join(directory, name);
    if (statSync(path).isDirectory()) return files(path);
    return TEXT.test(name) && !/\.test\./u.test(name) ? [path] : [];
  });

type Hit = { readonly file: string; readonly line: number; readonly text: string };

const hitsIn = (file: string, content: string): Hit[] =>
  content.split('\n').flatMap((text, index) => (UPGRADE.test(text) ? [{ file, line: index + 1, text }] : []));

/** Why a hit is NOT allowed, or `null` when it is. Pure: the same rule judges the real sources and the bad samples below. */
const problemWith = (hit: Hit): string | null => {
  const text = hit.text;
  if (/^\s*(\/\/|\*|\/\*|#|<!--)/u.test(text)) return null;
  if (text.includes('copy the folder') && text.indexOf('copy the folder') < text.search(UPGRADE)) return null;
  if (ALLOWED.some(entry => entry.file === hit.file && text.includes(entry.contains))) return null;
  return `${hit.file}:${hit.line}: a shown nix profile upgrade with no copy before it: ${text.trim()}`;
};

const scanned = (): Hit[] => {
  const paths = [
    ...files(join(repository, 'packages')),
    join(repository, 'INSTALLATION.md'),
    join(repository, 'scripts/release/install.sh'),
  ].filter(path => existsSync(path));
  return paths.flatMap(path => hitsIn(relative(repository, path), readFileSync(path, 'utf8')));
};

test('every nix profile upgrade in shown text has the copy before it, or is a named exception', () => {
  const found = scanned();
  // A positive control: the search is not blind (the allow-list below must each be found), and the one line is the script call.
  expect(found.length).toBeGreaterThanOrEqual(ALLOWED.length);
  expect(nixUpdateWithCopy('v5')).toMatch(SCRIPT_LINE);
  expect(found.filter(hit => problemWith(hit) !== null).map(problemWith)).toEqual([]);
  // The allow-list is true today: every entry matches exactly one line, so a stale entry (or a second line) is red.
  for (const entry of ALLOWED) {
    const matches = found.filter(hit => hit.file === entry.file && hit.text.includes(entry.contains));
    expect(matches, `${entry.file}: ${entry.reason}`).toHaveLength(1);
  }
});

test('the check turns red on the bad forms: every entry, a variable, --all, a refresh, a page string', () => {
  const bad: readonly string[] = [
    "const line = 'nix profile upgrade --refresh v5; fy daemon restart';",
    'const line = `nix profile upgrade ${REAL_ENTRY}`;',
    'const line = `nix profile upgrade --refresh ${entry} && fy daemon restart`;',
    "command: 'nix profile upgrade --all',",
    '<code>nix  profile   upgrade v5</code>',
    '  nix profile upgrade --refresh v5 && fy daemon restart',
    'const line = `nix profile upgrade ${REAL_ENTRY} && fy daemon restart`;',
    'steps: [{ command: `nix profile upgrade ${method.element}` }, restart],',
    "const line = 'nix profile upgrade ferretry';",
    "const line = 'nix profile upgrade preview';",
  ];
  for (const text of bad) {
    const hit = hitsIn('packages/app/src/shell/some-page.tsx', text)[0];
    expect(hit, text).toBeDefined();
    expect(problemWith(hit as Hit), text).not.toBeNull();
  }
  // The same words in a comment, or with the copy first, or the owner's line, pass.
  expect(
    problemWith({ file: 'packages/app/src/x.ts', line: 1, text: ' * `nix profile upgrade` is spelled once' }),
  ).toBeNull();
  expect(
    problemWith({
      file: 'packages/app/src/x.ts',
      line: 1,
      text: 'Run these: fy daemon stop, copy the folder ~/.ferretry, then nix profile upgrade --refresh v5',
    }),
  ).toBeNull();
  // The one line's own file has no exception: the old long line, and any bare upgrade there, is red.
  expect(
    problemWith({
      file: OWNER,
      line: 1,
      text: 'fy daemon stop && cp -a ~/.ferretry ~/b && nix profile upgrade --refresh v5; fy daemon restart',
    }),
  ).not.toBeNull();
  expect(problemWith({ file: OWNER, line: 1, text: 'nix profile upgrade --refresh v5' })).not.toBeNull();
  // An exception names its file: the same text in another file is not covered.
  expect(problemWith({ file: 'packages/app/src/x.ts', line: 1, text: ALLOWED[0]?.contains ?? '' })).not.toBeNull();
});

/**
 * THE NAMED EXCEPTION IN THE UPDATE PLAN: `packages/plugins/updates/contract/install.ts`, the `nix-profile` plan's step
 * `nix profile upgrade <element>`. It is data of a `kind: 'self'` plan, which no screen lists (the CLI and the app print `fy update`
 * for a self plan and list steps only for a plan that is not self) and nobody runs (the updater runs its own upgrade) — but the JSON
 * of `fy update check --json` and `fy daemon update --check --json` prints it. This test goes red the day that plan stops being
 * `self`, or a second such line appears there, because then a screen could show it without the copy.
 */
test('the nix-profile step of the update plan stays the one exception, in a self plan', () => {
  const file = 'packages/plugins/updates/contract/install.ts';
  const lines = readFileSync(join(repository, file), 'utf8').split('\n');
  const steps = lines.flatMap((text, index) => (/command: nixLine\(`profile upgrade \$\{/u.test(text) ? [index] : []));
  expect(steps).toHaveLength(1);
  const at = steps[0] ?? 0;
  const around = lines.slice(Math.max(0, at - 3), at + 1).join('\n');
  expect(around).toContain("case 'nix-profile'");
  expect(around).toContain("kind: 'self'");
});

/** The commit in the line is a real one: forty zeros (the stand-in) would hand out a line that only gives a 404. */
test('the commit in the update line is not the stand-in of zeros', () => {
  expect(NIX_UPDATE_SCRIPT_COMMIT).toMatch(/^[0-9a-f]{40}$/u);
  expect(NIX_UPDATE_SCRIPT_COMMIT).not.toMatch(/^0+$/u);
  expect(nixUpdateWithCopy('v5')).toContain(`/${NIX_UPDATE_SCRIPT_COMMIT}/scripts/release/nix-update.sh`);
});
