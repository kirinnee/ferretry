/**
 * EVERY SCREEN OF THE APP IS ROUND-SAFE (owner ask &B210, 2026-11-25: "for high rounded, we need to take that into consideration
 * when writing"; PR 2559 review: the matrix had to reach the whole route inventory, not three pages). The REAL `App` over every
 * shipped plugin's own app half (`fixtures/mobile-scene.tsx`, one fake machine, no daemon, no network) draws each route below at a
 * phone (390) and a desktop (1440), light and dark, in the default look (Studio) and in the two roundest looks (Gen Z: pill controls
 * and stacked colour shadows; Neumorphism: the widest radii and the most padding), and asserts the geometric rule of
 * `tests/support/browser/round-safe.ts`: no content, not even a part of it, leaves the inner rounded rectangle of the box it sits in.
 *
 * The routes: the machine's home, the standalone Settings (this device), every place the nav holds (Ferrets, Chat, Agenda, Board,
 * Projects, PRs & CI, Sharing, Lessons, Insights, Warden), the machine's own settings, and the pairing page. A route is listed in
 * `ROUTES`; what cannot be drawn here is listed in `NOT_DRAWN` with the reason, so no gap is silent. (Every settings TAB is `round-safe-settings.visual.test.ts`; "Your daemons" and its notice are
 * `daemons-round-safe.visual.test.ts`; the pair page's own states are `pair-round-safe.visual.test.ts`; the full-page machine
 * stops are `round-safe-machine-stop.visual.test.ts`.)
 *
 * `FY_ROUND_SAFE_ONLY=<route>,…` narrows the routes; `FY_ROUND_SAFE_LOOKS=genz,studio` narrows the looks;
 * `FY_ROUND_SAFE_SHOTS_DIR` keeps `<look>-<viewport>-<scheme>-<route>.png`.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import type { PaletteId, StyleId, ThemePreferenceStore } from '../../src/theme/preferences.ts';
import { cells, describeRoundMisses, roundSafeMisses, settled, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(120_000);

const only = (process.env.FY_ROUND_SAFE_ONLY ?? '').split(',').filter(Boolean);
const onlyLooks = (process.env.FY_ROUND_SAFE_LOOKS ?? '').split(',').filter(Boolean);
const scene = visualScene({
  entry: new URL('./fixtures/mobile-scene.tsx', import.meta.url).pathname,
  server: true,
  shots: 'ROUND_SAFE',
});

/** Every route the fake machine draws, and what proves it has drawn (not the loading line, not an error). */
export const ROUTES = [
  { name: 'daemon-home', path: '/d/ws', ready: '[data-home-tile]' },
  { name: 'look-and-feel-settings', path: '/d/ws/settings/appearance', ready: '[data-palette-chips]' },
  { name: 'this-device-settings', path: '/d/ws/settings/device', ready: '[data-setting-row="Cached data"]' },
  { name: 'ferrets', path: '/d/ws/ferrets', ready: '[data-sbar-session]' },
  { name: 'chat', path: '/d/ws/ferrets/zoe/chat', ready: '[data-composer-send]' },
  { name: 'agenda', path: '/d/ws/agenda', ready: '.fy-main' },
  { name: 'board', path: '/d/ws/board', ready: '.fy-main' },
  { name: 'projects', path: '/d/ws/projects', ready: '.fy-main' },
  { name: 'pulls', path: '/d/ws/pulls', ready: '.fy-main' },
  { name: 'sharing', path: '/d/ws/sharing', ready: '.fy-main' },
  { name: 'lessons', path: '/d/ws/lessons', ready: '.fy-main' },
  { name: 'insights', path: '/d/ws/insights', ready: '.fy-main' },
  { name: 'warden', path: '/d/ws/warden', ready: '.fy-main' },
  { name: 'machine-settings', path: '/d/ws/settings', ready: '.fy-page' },
  { name: 'pair', path: '/pair', ready: '.fy-main' },
] as const;

/**
 * What this harness cannot draw, so no gap is silent. The fake machine has no GitHub read, no CI and no first-run state; each is
 * held by another test or stated here.
 */
export const NOT_DRAWN = [
  {
    route: '/d/ws/pulls (rows), /d/ws/pulls/:project/:repo/:number, …/runs/:runId',
    why: 'the fake machine has no GitHub read: the list draws its "could not read your pull requests" card (judged); the PR rows, the PR page and the CI run page have no data to draw',
  },
  {
    route: '/d/ws/sharing/:tab (other than Subscriptions)',
    why: 'the fake machine holds no catalogs: the Subscriptions tab and its empty state are judged; the other tabs are not drawn',
  },
  {
    route: '/onboarding, /setup, /d/ws/onboarding/setup',
    why: 'they need the onboarding scene (an empty paired list, a machine that pairs): round-safe-first-run.visual.test.ts walks them',
  },
] as const;

const LOOKS = [
  // The sample takes the first phone-light and the first desktop-dark row below: the two roundest looks lead, one each.
  { style: 'genz', palette: 'vaporwave' },
  { style: 'neumorphism', palette: 'afterglow' },
  { style: 'studio', palette: 'studio' },
].filter(look => onlyLooks.length === 0 || onlyLooks.includes(look.style));
const VIEWPORTS = [
  { name: '390', width: 390, height: 844 },
  { name: '1440', width: 1_440, height: 1_000 },
] as const;

const MATRIX = LOOKS.flatMap(look =>
  VIEWPORTS.flatMap(viewport =>
    (['light', 'dark'] as const).map(scheme => ({
      ...viewport,
      look,
      scheme,
      name: `${look.style} ${viewport.name} ${scheme}`,
    })),
  ),
);
// The first rows of the matrix are the sample, so the second sampled row wears the second look.
const lead = MATRIX.filter(row => row.look === LOOKS[0]);
const second = MATRIX.filter(row => row.look === (LOOKS[1] ?? LOOKS[0]));
const ordered = [
  ...lead.filter(row => row.width === 390 && row.scheme === 'light'),
  ...second.filter(row => row.width === 1_440 && row.scheme === 'dark'),
  ...MATRIX,
].filter((row, at, all) => all.findIndex(other => other.name === row.name) === at);

const ROUTE_LIST = ROUTES.filter(route => only.length === 0 || only.includes(route.name));

for (const viewport of VIEWPORTS) {
  const here = cells(ordered, { sample: ['look'] }).filter(row => row.width === viewport.width);
  if (here.length === 0) continue;
  // One page for this width, reused by every cell and route of it.
  describe(`round-safe routes at ${viewport.name}`, () => {
    let loaded = false;
    const live = scene.page(here[0] as (typeof here)[number]);
    for (const cell of here) {
      describe(`round-safe routes: ${cell.name}`, () => {
        for (const route of ROUTE_LIST) {
          it(route.name, async () => {
            const { page, run } = await live.get();
            await page.emulateMedia({ colorScheme: cell.scheme, reducedMotion: 'reduce' });
            const joiner = route.path.includes('?') ? '&' : '?';
            if (!loaded) {
              // The app loads ONCE for this width (its first paint is the one cost); every route and look after it is a live switch.
              await run.goto(
                `${route.path}${joiner}theme=${cell.look.palette}-${cell.scheme}&style=${cell.look.style}&palette=${cell.look.palette}&mode=${cell.scheme}`,
              );
              loaded = true;
            } else {
              const before = await page.evaluate(() => document.getElementById('root')?.innerText ?? '');
              // The look, the scheme and the route change on the live app, as the picker and a link do.
              await page.evaluate(
                ({ path, look, mode }) => {
                  const themes = (window as unknown as { __fyThemes: ThemePreferenceStore }).__fyThemes;
                  themes.setStyle(look.style as StyleId);
                  themes.setPalette(look.palette as PaletteId);
                  themes.setMode(mode);
                  window.history.pushState({}, '', path);
                  window.dispatchEvent(new PopStateEvent('popstate'));
                },
                { path: route.path, look: cell.look, mode: cell.scheme },
              );
              // The ready line alone could still be the OLD route's ('.fy-main' is on every page): the page must also have
              // changed what it says, so a route that has not drawn yet is never judged as the one before it.
              await page.waitForFunction(
                ({ ready, was }) =>
                  document.querySelector(ready) !== null && (document.getElementById('root')?.innerText ?? '') !== was,
                { ready: route.ready, was: before },
                { timeout: 30_000 },
              );
            }
            try {
              await page.waitForSelector(route.ready, { timeout: 30_000 });
            } catch (error) {
              throw new Error(`${route.path} did not draw ${route.ready}: ${String(error)}\n${run.errors.join('\n')}`);
            }
            await settled(page);
            expect(await page.evaluate(() => document.documentElement.getAttribute('data-style'))).toBe(
              cell.look.style,
            );
            await run.shot(page, `${cell.look.style}-${cell.name.split(' ')[1]}-${cell.scheme}-${route.name}`, {
              fullPage: true,
            });
            console.log(
              'COUNT ' +
                JSON.stringify({
                  id: `${cell.look.style} ${cell.name.split(' ')[1]} ${cell.scheme} ${route.name}`,
                  ...(await page.evaluate(() => ({
                    t: document.body.innerText.length,
                    e: document.body.querySelectorAll('*').length,
                  }))),
                }),
            );
            const misses = await roundSafeMisses(page);
            expect(misses, `\n${describeRoundMisses(misses)}`).toEqual([]);
          });
        }
      });
    }
  });
}
