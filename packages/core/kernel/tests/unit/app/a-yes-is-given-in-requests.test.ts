/**
 * NO APP TEXT SENDS A PERSON TO A SETTINGS PAGE TO SAY YES. A change that waits is decided in the Requests window, and a page draws
 * `<WaitsForYourOk>`, whose Decide opens it. "This file has a mistake, correct it in Settings › Files" is no yes and stays; so do the
 * terminal's own words. The tracked files are read by name (`git ls-files`), never by walking folders.
 */
import { describe, expect, it } from 'bun:test';

const ROOT = new URL('../../../../../../', import.meta.url).pathname;

/** The pages that still do, by name. A page that is cured leaves this list in the same commit; nothing may join it. */
const STILL_OPEN = [
  'packages/core/kernel/app/config-files/held-set-request.tsx',
  'packages/plugins/projects/app/features/settings-copy/proposal-card.tsx',
  'packages/plugins/warden/app/features/warden/warden-config-card.tsx',
  'packages/plugins/writing/app/settings.tsx',
];

const PLACE = /(?:Settings › (?:Files|Config files|Configuration files)|the Files panel)/u;
const YES = /\b(?:allow(?:ed)?|approve|confirm|waits|waiting|held|yes)\b/iu;

/** The texts of a source that name the files page: each is what stands between two quotes, tags or braces, comments left out. */
const textsNamingThePlace = (source: string): readonly string[] =>
  source
    .replace(/\/\*[\s\S]*?\*\//gu, '')
    .replace(/^\s*\/\/.*$/gmu, '')
    .split(/['"`<>{}]/u)
    .filter(text => PLACE.test(text));

const sendsForAYes = (source: string): boolean => textsNamingThePlace(source).some(text => YES.test(text));

describe('a yes is given in the Requests window', () => {
  it('knows a sentence that sends away for a yes from one that sends to mend a file', () => {
    expect(sendsForAYes("const a = 'It waits for you. Look at it in Settings › Files first.';")).toBe(true);
    expect(sendsForAYes('<Button>\n  Confirm it in Settings › Files\n</Button>')).toBe(true);
    expect(sendsForAYes("const a = 'usage.yaml has a mistake. Correct it in Settings › Files.';")).toBe(false);
    expect(sendsForAYes('/** Allow it in Settings › Files. */\nconst a = 1;')).toBe(false);
  });

  it('no page of the app sends a person to a settings page to say it', async () => {
    const listed = Bun.spawnSync(
      [
        'git',
        'ls-files',
        '--',
        'packages/app/src',
        'packages/core/*/app/*',
        'packages/core/*/contract/*',
        'packages/plugins/*/app/*',
        'packages/plugins/*/contract/*',
      ],
      { cwd: ROOT },
    );
    const files = listed.stdout
      .toString()
      .split('\n')
      .filter(file => /\.tsx?$/u.test(file) && !/\/tests?\/|\.test\./u.test(file));
    // Not an empty answer read as "all is well".
    expect(files.length).toBeGreaterThan(500);
    const sending: string[] = [];
    for (const file of files) if (sendsForAYes(await Bun.file(`${ROOT}${file}`).text())) sending.push(file);
    expect(sending.toSorted()).toEqual(STILL_OPEN);
  });
});
