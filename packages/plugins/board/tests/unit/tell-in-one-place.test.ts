/**
 * THE BOARD USES ASKS' `tell` IN ONE PLACE (lizzette's condition for `board` among the plugins that may type into a ferret, PR 4744):
 * `daemon/spec-wiring.ts` tells the lead of the task the owner answered, and nothing else in this package reaches Asks' `tell`. A second
 * caller (another file, a new line to another ferret) turns this red until it is looked at. Every name is invented.
 */

import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = new URL('../../', import.meta.url).pathname;
const THE_PLACE = 'daemon/spec-wiring.ts';
/** The ways to reach Asks' `tell`: a member read off the Asks api, a Pick of it, or a destructuring of it. */
const REACHES_ASKS_TELL = [
  /\basks\??\.tell\b/u,
  /\bPick<\s*AsksApiV2\s*,[^>]*'tell'/u,
  /\{[^}]*\btell\b[^}]*\}\s*=\s*[\w.?]*asks\b/iu,
] as const;

const sources = (dir: string): readonly string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'tests' || entry.name === 'node_modules' ? [] : sources(path);
    return /\.(?:ts|tsx)$/u.test(entry.name) ? [path] : [];
  });

describe('Asks’ tell inside the board package', () => {
  test('only daemon/spec-wiring.ts reaches it', () => {
    const files = sources(ROOT);
    expect(files.length).toBeGreaterThan(100);
    const reaching = files
      .filter(file => REACHES_ASKS_TELL.some(pattern => pattern.test(readFileSync(file, 'utf8'))))
      .map(file => relative(ROOT, file))
      .sort();
    expect(reaching).toEqual([THE_PLACE]);
  });

  test('and it tells exactly once there (any call of tell, whatever it is named), with the task’s lead', () => {
    const text = readFileSync(join(ROOT, THE_PLACE), 'utf8');
    expect(text.match(/\btell\(/gu)).toHaveLength(1);
    expect(text).toContain('await tell(lead, line, sendIdOf(event))');
  });
});
