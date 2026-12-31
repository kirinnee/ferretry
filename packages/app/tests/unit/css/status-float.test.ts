/**
 * THE CONNECTION LINES TAKE NO ROOM: the dead-computer bar and the offline line hang over the top of the page (`.fy-status-float`), so a line that
 * comes or goes moves nothing under it; they stand above an open item's sheet (z 60 on a phone) and below the drawer (62); a line that says nothing
 * draws nothing (an empty one was 13 px of padding and rule under the phone's own line).
 */
import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const repoRoot = resolve(import.meta.dir, '../../../../..');
const plain = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//gu, '');
const shell = plain(readFileSync(resolve(repoRoot, 'packages/app/src/styles/shell.css'), 'utf8'));
/** Every rule of one selector, joined (a selector may have a rule here and another further down). */
const rules = (selector: string): string => {
  const lines = shell.split('\n');
  const found: string[] = [];
  for (let at = 0; at < lines.length; at += 1) {
    if (lines[at] !== `${selector} {`) continue;
    const end = lines.indexOf('}', at);
    found.push(lines.slice(at + 1, end).join('\n'));
  }
  return found.join('\n');
};

describe('the connection lines', () => {
  it('hang from the top of the columns and take no height of their own', () => {
    expect(rules('.fy-columns')).toContain('position: relative');
    const float = rules('.fy-status-float');
    expect(float).toContain('position: absolute');
    expect(float).toMatch(/z-index:\s*61/u);
  });
  it('stand above the phone’s sheet and below its drawer', () => {
    const overlay = plain(readFileSync(resolve(repoRoot, 'packages/app/src/styles/overlay-screen.css'), 'utf8'));
    expect(overlay).toMatch(/@media \(max-width: 767\.98px\) \{[\s\S]*?\.fy-overlay \{\s*z-index: 60;/u);
    const drawer = plain(readFileSync(resolve(repoRoot, 'packages/app/src/styles/drawer.css'), 'utf8'));
    expect(drawer).toMatch(/\.fy-drawer--overlay \{[^}]*z-index: 62;/u);
  });
  it('stand in a strip whose class no other sheet of the app draws (a grid of that name put 14 px over every page)', async () => {
    const sheets: string[] = [];
    for (const where of ['packages/app/src', 'packages/plugins/*/app', 'packages/core/*/app'])
      for await (const file of new Bun.Glob(`${where}/**/*.css`).scan({ cwd: repoRoot })) sheets.push(file);
    expect(sheets.length, 'the sheets of the app were read').toBeGreaterThan(100);
    const others = sheets.filter(
      file =>
        file !== 'packages/app/src/styles/shell.css' &&
        /\.fy-status(?![\w-])/u.test(plain(readFileSync(resolve(repoRoot, file), 'utf8'))),
    );
    expect(others).toEqual([]);
  });
  it('draw nothing for a line that says nothing', () => {
    expect(shell).toMatch(/\.fy-status > \.fy-shell-line:empty,\s*\.fy-status-float > :empty \{\s*display: none;/u);
  });
});
