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
const block = (selector: string): string =>
  shell.match(new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\>]/gu, '\\$&')}\\s*\\{([^}]*)\\}`, 'u'))?.[1] ?? '';

describe('the connection lines', () => {
  it('hang from the top of the columns and take no height of their own', () => {
    expect(block('.fy-columns')).toContain('position: relative');
    const float = block('.fy-status-float');
    expect(float).toContain('position: absolute');
    expect(float).toMatch(/z-index:\s*61/u);
  });
  it('stand above the phone’s sheet and below its drawer', () => {
    const sheet = Number(/\.fy-overlay \{\s*z-index: (\d+)/u.exec(shell)?.[1]);
    const drawer = Number(
      /z-index:\s*(\d+)/u.exec(
        plain(readFileSync(resolve(repoRoot, 'packages/app/src/styles/drawer.css'), 'utf8')).match(
          /\.fy-drawer--overlay \{[^}]*\}/u,
        )?.[0] ?? '',
      )?.[1],
    );
    expect(sheet).toBe(60);
    expect(drawer).toBe(62);
  });
  it('draw nothing for a line that says nothing', () => {
    expect(shell).toMatch(/\.fy-status > \.fy-shell-line:empty,\s*\.fy-status-float > :empty \{\s*display: none;/u);
  });
});
