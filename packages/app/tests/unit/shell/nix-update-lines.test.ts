import { expect, test } from 'bun:test';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

/**
 * NO SCREEN OR SHOWN TEXT GIVES `nix profile upgrade` FOR THE REAL ENTRY WITHOUT THE COPY. The line that updates a Nix profile entry
 * is one string (`nixUpdateWithCopy`, `packages/std/src/install-lines.ts`); a second spelling anywhere in the sources, with the entry
 * `v5` or with a refreshed upgrade, would let a person update with no copy of their data. This reads the SOURCES (not one constant):
 * every non-test source file of the repository's packages, line by line.
 */

const repository = join(import.meta.dir, '../../../../..');
const OWNER = 'packages/std/src/install-lines.ts';

const sources = (directory: string): string[] =>
  readdirSync(directory).flatMap(name => {
    if (name === 'node_modules' || name === 'tests' || name === 'dist' || name.startsWith('.')) return [];
    const path = join(directory, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.(ts|tsx|css|html)$/u.test(name) && !/\.test\./u.test(name) ? [path] : [];
  });

/** The lines of the sources that name a Nix profile upgrade of the real entry or a refreshed one. */
const shown = (): { file: string; line: number; text: string }[] =>
  sources(join(repository, 'packages')).flatMap(path =>
    readFileSync(path, 'utf8')
      .split('\n')
      .flatMap((text, index) =>
        /nix profile upgrade/u.test(text) && /(--refresh|\bv5\b)/u.test(text)
          ? [{ file: relative(repository, path), line: index + 1, text }]
          : [],
      ),
  );

test('a shown nix profile upgrade of the real entry always has the copy before it, and is spelled in one file', () => {
  const found = shown();
  // A positive control: the one spelling is found, so the search is not blind.
  expect(found.some(hit => hit.file === OWNER)).toBe(true);
  for (const hit of found) {
    if (hit.file === OWNER) {
      expect(hit.text.indexOf('cp -a'), `${hit.file}:${hit.line}`).toBeGreaterThanOrEqual(0);
      expect(hit.text.indexOf('cp -a'), `${hit.file}:${hit.line}`).toBeLessThan(
        hit.text.indexOf('nix profile upgrade'),
      );
    } else {
      // Anywhere else only a comment (it explains, it does not show) may name it, or steps in WORDS that say the copy first
      // (the page's fallback for an entry name the line cannot hold); never a ready line without the copy.
      const comment = /^\s*(\/\/|\*|\/\*)/u.test(hit.text);
      const copyFirst =
        hit.text.includes('copy the folder') &&
        hit.text.indexOf('copy the folder') < hit.text.indexOf('nix profile upgrade');
      expect(comment || copyFirst, `${hit.file}:${hit.line}: ${hit.text.trim()}`).toBe(true);
    }
  }
});

/**
 * THE ONE ALLOWED EXCEPTION: `packages/plugins/updates/contract/install.ts`, the `nix-profile` plan's step `nix profile upgrade <element>`. It
 * is data of a `kind: 'self'` plan, which is neither shown (the CLI and the app print `fy update` for a self plan and list steps only for a
 * plan that is not self) nor run (the updater runs its own upgrade). This test goes red the day that plan stops being `self`, or a
 * second such line appears there, because then the line could be shown without the copy.
 */
test('the nix-profile step of the update plan stays the one unshown exception', () => {
  const file = 'packages/plugins/updates/contract/install.ts';
  const lines = readFileSync(join(repository, file), 'utf8').split('\n');
  const steps = lines.flatMap((text, index) => (/command: `nix profile upgrade \$\{/u.test(text) ? [index] : []));
  expect(steps).toHaveLength(1);
  const at = steps[0] ?? 0;
  const around = lines.slice(Math.max(0, at - 3), at + 1).join('\n');
  expect(around).toContain("case 'nix-profile'");
  expect(around).toContain("kind: 'self'");
});
