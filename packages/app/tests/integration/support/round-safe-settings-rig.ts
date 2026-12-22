/**
 * THE ROUND-SAFE SETTINGS SWEEP'S RIG, shared by the blocking file (`integration/round-safe-settings.visual.test.ts`: the two roundest
 * looks on a phone, light) and the full matrix (`realworld/round-safe-settings.visual.test.ts`: every look, both sizes, both schemes),
 * the "Moving a matrix" shape of docs/standards/testing. Each file calls {@link registerRoundSafeSettings} with the part it runs.
 *
 * EVERY SETTINGS TAB IS ROUND-SAFE (owner ask &B210, 2026-11-25: "for high rounded, we need to take that into consideration when
 * writing"). The REAL settings shell draws every tab of every shipped plugin (`fixtures/settings-shell-scene.tsx` over
 * `fixtures/settings-sweep-register.ts`, one fake machine) at a phone (390) and a desktop (1440), light and dark, in the default
 * look (Studio) and in the two roundest looks (Gen Z: pill controls and stacked colour shadows; Neumorphism: the widest radii and
 * the most padding), and asserts the geometric rule of `tests/support/browser/round-safe.ts`: no content leaves the inner
 * rounded rectangle of the box it sits in. The rule itself is the theme's (`styles/tokens/base-style.css`, "ROUND-SAFE GEOMETRY");
 * this is what keeps it true for the next tab somebody writes.
 *
 * `FY_ROUND_SAFE_ONLY=<plugin>[/<tab>],…` narrows the tabs; `FY_ROUND_SAFE_LOOKS=genz,studio` narrows the looks;
 * `FY_ROUND_SAFE_SHOTS_DIR` keeps `<look>-<viewport>-<scheme>-<plugin>-<tab>.png`.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { generated } from '../../../src/generated/surfaces.ts';
import { describeRoundMisses, roundSafeMisses, settled, visualScene } from '../../support/browser/index.ts';

/** `palette` is each look's own default palette, so a look is drawn as its picker would draw it. */
const ALL_LOOKS = [
  { style: 'studio', palette: 'studio' },
  { style: 'genz', palette: 'vaporwave' },
  { style: 'neumorphism', palette: 'afterglow' },
] as const;
const ALL_VIEWPORTS = [
  { name: '390', width: 390, height: 844, phone: true },
  { name: '1440', width: 1_440, height: 1_000, phone: false },
] as const;

/** The part of the matrix one file runs: which looks, which sizes, which colour schemes. */
export interface RoundSafeMatrix {
  readonly looks: readonly (typeof ALL_LOOKS)[number]['style'][];
  readonly viewports: readonly (typeof ALL_VIEWPORTS)[number]['name'][];
  readonly schemes: readonly ('light' | 'dark')[];
}

export function registerRoundSafeSettings(matrix: RoundSafeMatrix): void {
  setDefaultTimeout(120_000);
  const only = (process.env.FY_ROUND_SAFE_ONLY ?? '').split(',').filter(Boolean);
  const onlyLooks = (process.env.FY_ROUND_SAFE_LOOKS ?? '').split(',').filter(Boolean);
  const scene = visualScene({
    entry: new URL('../fixtures/round-safe-settings-entry.tsx', import.meta.url).pathname,
    shots: 'ROUND_SAFE',
    context: { timezoneId: 'America/Los_Angeles', locale: 'en-US', reducedMotion: 'reduce' },
  });

  const looks = ALL_LOOKS.filter(
    look => matrix.looks.includes(look.style) && (onlyLooks.length === 0 || onlyLooks.includes(look.style)),
  );
  const viewports = ALL_VIEWPORTS.filter(viewport => matrix.viewports.includes(viewport.name));
  const tabs = generated.surfaces
    .flatMap(entry => (entry.manifest.ui?.settings ?? []).map(tab => ({ plugin: entry.id, tab: tab.id })))
    .filter(item => only.length === 0 || only.includes(item.plugin) || only.includes(`${item.plugin}/${item.tab}`));

  // Each file hands this rig the part of the matrix it runs, so there is no sample to take here (`cells()` would drop a look that
  // is a risk of its own); what is saved is the app's load: ONE page per size and scheme, and every look and tab after the first is a
  // live switch (the look is two attributes on the root, the tab a route change), as a person moves between tabs.
  for (const viewport of viewports) {
    for (const scheme of matrix.schemes) {
      describe(`round-safe settings: ${viewport.name} ${scheme}`, () => {
        const live = scene.page({ width: viewport.width, height: viewport.height, scheme });
        let loaded = false;
        for (const look of looks) {
          describe(`${look.style}`, () => {
            for (const { plugin, tab } of tabs) {
              it.serial(`${plugin}/${tab}`, async () => {
                const { page, run } = await live.get();
                const path = `/d/ws/settings/${plugin}/${tab}`;
                const theme = `${look.palette}-${scheme}`;
                if (!loaded) {
                  await run.goto(`${path}?theme=${theme}`);
                  loaded = true;
                } else {
                  const before = await page.evaluate(() => document.getElementById('root')?.innerText ?? '');
                  const there = new URL(page.url()).pathname === path;
                  await page.evaluate(
                    ({ to, nextTheme }) => {
                      document.documentElement.dataset.theme = nextTheme;
                      window.history.pushState({}, '', to);
                      window.dispatchEvent(new PopStateEvent('popstate'));
                    },
                    { to: path, nextTheme: theme },
                  );
                  // A tab draws its own title, so the page must say something new before it is judged as this tab's.
                  if (!there)
                    await page.waitForFunction(
                      was => (document.getElementById('root')?.innerText ?? '') !== was,
                      before,
                      { timeout: 20_000 },
                    );
                }
                await page.evaluate(style => document.documentElement.setAttribute('data-style', style), look.style);
                await page.waitForSelector('.fy-settings-page', { timeout: 20_000 });
                await settled(page);
                await run.shot(page, `${look.style}-${viewport.name}-${scheme}-${plugin}-${tab}`, { fullPage: true });
                const misses = await roundSafeMisses(page);
                expect(misses, `\n${describeRoundMisses(misses)}`).toEqual([]);
              });
            }
          });
        }
      });
    }
  }
}
