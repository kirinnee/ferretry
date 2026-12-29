/**
 * THE BOARD USES ASKS' `tell` IN ONE PLACE (lizzette's condition for `board` among the plugins that may type into a ferret, PR 4744):
 * `daemon/tell-lead.ts` tells the lead of the task the owner answered, and nothing else in this package reaches Asks' `tell`. Who asks it to is
 * listed here by file: the answer to a design or a plan, and a line that waited for a stopped ferret. A second place, or another file that uses it, turns this red until
 * it is looked at. Every name is invented.
 */

import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = new URL('../../', import.meta.url).pathname;
const THE_PLACE = 'daemon/tell-lead.ts';
/** The files that may ask for a line: the answer to a design, the answer to a plan, and the wiring of the waiting lines. */
const ASK_FOR_IT = [
  'daemon/design-wiring.ts',
  'daemon/lead-lines-wiring.ts',
  'daemon/spec-wiring.ts',
  'daemon/yes-starts.ts',
];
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
  test('only daemon/tell-lead.ts reaches it, and only the four that follow an answer of the owner use that', () => {
    const files = sources(ROOT);
    expect(files.length).toBeGreaterThan(100);
    const reaching = files
      .filter(file => REACHES_ASKS_TELL.some(pattern => pattern.test(readFileSync(file, 'utf8'))))
      .map(file => relative(ROOT, file))
      .sort();
    expect(reaching).toEqual([THE_PLACE]);
    const using = files
      .filter(file => /tell-lead\.ts'/u.test(readFileSync(file, 'utf8')))
      .map(file => relative(ROOT, file))
      .sort();
    expect(using).toEqual(ASK_FOR_IT);
  });

  test('and it tells exactly once there (any call of tell, whatever it is named), with the task’s lead', () => {
    const text = readFileSync(join(ROOT, THE_PLACE), 'utf8');
    expect(text.match(/\btell\(/gu)).toHaveLength(1);
    expect(text).toContain('await tell(lead, line, sendId)');
  });
});
