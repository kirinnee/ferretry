/**
 * F-101 in a real browser: the project page lists its repositories and clones another one into the project. The REAL detail
 * page over a scripted daemon (fake names, no network), at 390 and 1440, light and dark, in the default look (Studio) and in
 * the two roundest looks (Gen Z, Neumorphism), asserting the round-safe rule and no sideways scroll in each state.
 *
 *   list      two repositories held, the form ready
 *   none      none held yet
 *   bad       an address git must not be handed: the warning, the button off
 *   busy      a clone under way: the button says so, the field is off
 *   refused   the daemon refused: its sentence quoted, the address kept
 *   cloned    the clone answered: the new repository is in the list and the field is empty
 *
 * Set `FY_PROJECT_REPOS_SHOTS_DIR` to keep `<look>-<viewport>-<scheme>-<state>.png`.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { Page } from 'playwright-core';
import { cells, describeRoundMisses, roundSafeMisses, settled, visualScene } from '@ferretry/app/testing/browser';

setDefaultTimeout(120_000);

const shotsDir = process.env.FY_PROJECT_REPOS_SHOTS_DIR ?? '';
if (shotsDir !== '') await mkdir(shotsDir, { recursive: true });
const scene = visualScene({
  entry: 'fixtures/project-repos-scene.tsx',
  from: import.meta.dir,
  context: { reducedMotion: 'reduce' },
});

const LOOKS = [
  { style: 'studio', palette: 'studio' },
  { style: 'genz', palette: 'vaporwave' },
  { style: 'neumorphism', palette: 'afterglow' },
] as const;
const VIEWPORTS = [
  { name: '390', width: 390, height: 844, phone: true },
  { name: '1440', width: 1_440, height: 900, phone: false },
] as const;
const URL_OK = 'https://github.com/fake-org/cloned.git';
const type = async (page: Page, value: string) => await page.fill('[data-project-clone-url]', value);

const STATES: readonly { name: string; query: string; act?: (page: Page) => Promise<void>; waitFor: string }[] = [
  { name: 'list', query: 'repos=2', waitFor: '[data-project-repo="docs"]' },
  { name: 'none', query: 'repos=0', waitFor: '[data-project-repos="none"]' },
  {
    name: 'bad',
    query: 'repos=2',
    act: async page => await type(page, 'ext::sh -c x'),
    waitFor: '[data-project-clone-submit][disabled]',
  },
  {
    name: 'busy',
    query: 'repos=2&clone=slow',
    act: async page => {
      await type(page, URL_OK);
      await page.click('[data-project-clone-submit]');
    },
    waitFor: '[data-project-clone-url][disabled]',
  },
  {
    name: 'refused',
    query: 'repos=2&clone=refused',
    act: async page => {
      await type(page, URL_OK);
      await page.click('[data-project-clone-submit]');
    },
    waitFor: '[data-project-clone-refused]',
  },
  {
    name: 'credentials',
    query: 'repos=2',
    act: async page => await type(page, 'https://fixture-user:fixture-secret@example.invalid/repo.git'),
    waitFor: '[data-project-clone-refused]',
  },
  {
    name: 'local',
    query: 'repos=2',
    act: async page => await type(page, 'file:///synthetic/outside/repo.git'),
    waitFor: '[data-project-clone-submit][disabled]',
  },
  {
    name: 'cloned',
    query: 'repos=2&clone=ok',
    act: async page => {
      await type(page, URL_OK);
      await page.click('[data-project-clone-submit]');
    },
    waitFor: '[data-project-repo="cloned"]',
  },
];

/**
 * One row per look x viewport x scheme. The sample (`cells`) takes the FIRST phone-light and the FIRST desktop-dark row: the two
 * roundest looks lead, one each (Gen Z on the phone, Neumorphism on the desktop); `FY_VISUAL_GRID=full` (nightly) runs every look.
 * Every STATE runs in every sampled cell.
 */
const roundest = (style: string) => LOOKS.find(look => look.style === style) as (typeof LOOKS)[number];
const GRID = [
  { look: roundest('genz'), viewport: VIEWPORTS[0], scheme: 'light' as const },
  { look: roundest('neumorphism'), viewport: VIEWPORTS[1], scheme: 'dark' as const },
  ...LOOKS.flatMap(look =>
    VIEWPORTS.flatMap(viewport => (['light', 'dark'] as const).map(scheme => ({ look, viewport, scheme }))),
  ),
]
  .filter(
    (row, at, all) =>
      all.findIndex(o => o.look === row.look && o.viewport === row.viewport && o.scheme === row.scheme) === at,
  )
  .map(row => ({ ...row, width: row.viewport.width }));

for (const { look, viewport, scheme } of cells(GRID, { sample: ['look'] }))
  describe(`project repositories: ${look.style} ${viewport.name} ${scheme}`, () => {
    for (const state of STATES)
      it(state.name, () =>
        scene.open({ width: viewport.width, height: viewport.height, scheme }, async (page, run) => {
          await run.goto(`/?theme=${look.palette}-${scheme}&${state.query}`);
          await page.evaluate(style => document.documentElement.setAttribute('data-style', style), look.style);
          await page.waitForSelector('[data-project-clone-url]');
          await page.evaluate(async () => await document.fonts.ready);
          await state.act?.(page);
          await page.waitForSelector(state.waitFor);
          await settled(page);
          await page.locator('[data-project-repos]').scrollIntoViewIfNeeded();
          if (shotsDir !== '') {
            await page.screenshot({
              path: join(shotsDir, `${look.style}-${viewport.name}-${scheme}-${state.name}.png`),
              fullPage: true,
            });
            await page.locator('[data-project-repos]').screenshot({
              path: join(shotsDir, `${look.style}-${viewport.name}-${scheme}-${state.name}-form.png`),
            });
          }
          const misses = await roundSafeMisses(page);
          expect(misses, `\n${describeRoundMisses(misses)}`).toEqual([]);
          const overflow = await page.evaluate(
            () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
          );
          expect(overflow, 'the page never scrolls sideways').toBeLessThanOrEqual(0);
          if (state.name === 'cloned')
            expect(await page.inputValue('[data-project-clone-url]'), 'the address is cleared').toBe('');
          if (state.name === 'refused')
            expect(await page.inputValue('[data-project-clone-url]'), 'the address is kept').toBe(URL_OK);
          if (state.name === 'credentials') {
            expect(await page.inputValue('[data-project-clone-url]')).toBe('');
            expect(await page.locator('[data-project-clone-refused]').innerText()).toContain('Accounts and secrets');
            expect(await page.content()).not.toContain('fixture-secret');
            expect(await page.locator('[data-project-clone-submit]').isDisabled()).toBe(true);
          }
        }),
      );
  });
