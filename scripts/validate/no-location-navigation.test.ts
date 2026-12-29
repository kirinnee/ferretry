import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

/**
 * A PAGE LOAD IS NEVER AN ORDINARY WAY TO MOVE IN THE APP. `location.assign(...)`, `location.replace(...)`, `location.reload()`,
 * a write to `location.href` and `window.open(..., '_self')` load a new document: the app starts again, every value in memory
 * is gone and a voice call in progress dies. Inside the app a move goes through the shell's router
 * (`useOptionalRouter().navigate`). The Helpers page once did `location.assign('/ferret/<id>')` — an address that is no page
 * of the app — and reloaded the whole app on every press.
 *
 * So each page load in the product's browser halves (the app shell, each core piece's app half and each plugin's app half) is
 * listed here, file by file with HOW MANY places and why each is one. A new place, in a listed file too, fails this test
 * until somebody writes why it must be a page load. (A plain `<a href>` to one of our own pages is the shell's in-app link
 * handler's to route, not this test's.)
 *
 * WHAT IT DOES NOT SEE (a line count, not a proof): `globalThis.location =`, `document.location =`, a line break after `href =`,
 * `location.assign.bind(...)`, `open(f(x), '_self')`, `history.go(0)`, and a second place on the SAME line. It also goes red on a
 * comment that spells `location.assign(`, and it counts places, not reasons: a listed fallback flipped to run WITH a router passes.
 */
const root = join(import.meta.dir, '../..');

interface PageLoad {
  /** How many places in the file load a page. */
  readonly places: number;
  readonly reason: string;
}

/** File → its page loads. Keep each line true: an entry whose file no longer loads one is refused too. */
const PAGE_LOADS: Readonly<Record<string, PageLoad>> = {
  'packages/plugins/access/app/pair-page.tsx': {
    places: 1,
    reason:
      'a finished pairing leaves for a NEW document on purpose: the document a pairing link opened is a pairing screen for as long as it lives',
  },
  'packages/plugins/browsers/app/lib/link-provision.ts': {
    places: 1,
    reason: 'handing an external link to the real browser (installed iOS app): the address is not a page of this app',
  },
  'packages/app/src/ui/sign-in-line.tsx': {
    places: 1,
    reason:
      'the sign-in page of another company goes into the NEW window taken at the press, never into this page: the app stays where it is',
  },
  'packages/app/src/shell/long-wait.tsx': {
    places: 1,
    reason:
      'a view whose code never came: a second import() is answered with the first promise, so only a new document asks again; made only by the person\'s press on "Try again"',
  },
  'packages/app/src/shell/machine-stop-page.tsx': {
    places: 1,
    reason:
      'the stop page\'s "Reload" asks the network again after a machine stopped answering: a fresh document is the point; so does an update pressed on that page, once it is done',
  },
  'packages/app/src/shell/updates-behind.tsx': {
    places: 1,
    reason:
      'Settings > Updates of a computer older than the app: once the press has taken the new version a fresh document is the point, as on the stop page',
  },
  'packages/app/src/shell/behind-bar.tsx': {
    places: 1,
    reason:
      'the press "Reload" where this app is older than the computer: only a new document runs the newer app; nothing loads by itself there, so a call ends only by that press',
  },
  'packages/app/src/shell/newer-app.ts': {
    places: 1,
    reason:
      'a machine newer than this app: a new document is the only way to run the new app, made once per app and only when a load is seen to bring it',
  },
  'packages/plugins/conversation/app/lazy-piece.tsx': {
    places: 1,
    reason:
      'the one way to ask the network again for a chunk whose import already failed; unsent drafts are saved first',
  },
  'packages/plugins/packs/app/lib/ferret-link.ts': {
    places: 1,
    reason: 'only where no router is mounted (a harness or a test draws the panel alone); with a router it navigates',
  },
  'packages/plugins/relocate/app/slots/move-machine-row.tsx': {
    places: 1,
    reason: 'only where no router is mounted (a harness); with a router the other machine opens without a reload',
  },
};

const PATTERN = String.raw`location\.(assign|replace|reload)\(|location\.href[[:space:]]*=[^=]|window\.location[[:space:]]*=[^=]|open\([^)]*['"]_self['"]`;

/** File → how many lines of it load a page. */
const placesByFile = (): Readonly<Record<string, number>> => {
  const result = spawnSync(
    'git',
    [
      'grep',
      '-c',
      '-E',
      PATTERN,
      '--',
      ':(glob)packages/app/src/**/*.ts',
      ':(glob)packages/app/src/**/*.tsx',
      ':(glob)packages/core/*/app/**/*.ts',
      ':(glob)packages/core/*/app/**/*.tsx',
      ':(glob)packages/plugins/*/app/**/*.ts',
      ':(glob)packages/plugins/*/app/**/*.tsx',
    ],
    { cwd: root, encoding: 'utf8' },
  );
  // git grep exits 1 for "no match"; anything else is a broken search, which must not read as "clean".
  expect([0, 1]).toContain(result.status ?? -1);
  const found: Record<string, number> = {};
  for (const line of result.stdout.split('\n')) {
    const at = line.lastIndexOf(':');
    if (at > 0) found[line.slice(0, at)] = Number(line.slice(at + 1));
  }
  return found;
};

describe('page loads in the app’s browser halves', () => {
  test('every place is named with its reason, and every name still loads one', () => {
    const named = Object.fromEntries(Object.entries(PAGE_LOADS).map(([file, load]) => [file, load.places]));
    expect(placesByFile()).toEqual(named);
  });

  test('each reason is a sentence, not a placeholder', () => {
    for (const load of Object.values(PAGE_LOADS)) expect(load.reason.length).toBeGreaterThan(30);
  });
});
