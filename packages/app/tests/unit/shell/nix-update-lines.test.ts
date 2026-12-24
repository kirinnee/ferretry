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
      // Anywhere else only a comment (it explains, it does not show) may name it, never a string or a template.
      expect(/^\s*(\/\/|\*|\/\*)/u.test(hit.text), `${hit.file}:${hit.line}: ${hit.text.trim()}`).toBe(true);
    }
  }
});
