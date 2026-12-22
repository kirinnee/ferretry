/**
 * "Copy settings to…" in a real browser (Projects design, "Same project elsewhere"): the REAL dialog, the "waiting for you"
 * card and the project row over a scripted daemon (fake names, no network), at 390 and 1280, light and dark, in the default look
 * (Studio) and in the two roundest looks (Gen Z, Neumorphism), asserting the round-safe rule and no sideways scroll.
 *
 *   dialog   pick a machine (one is away); what goes; what is left out and why; the account is not copied
 *   sent     the same after Send: "It waits there for you to confirm."
 *   waiting  the other machine's card: who it is from, the changes line by line, Apply and Discard
 *   row      a project row with its machine chips and the "Copy settings to…" button
 *
 * Set `FY_COPY_SETTINGS_SHOTS_DIR` to keep `<look>-<viewport>-<scheme>-<state>.png`.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { Page } from 'playwright-core';
import { cells, describeRoundMisses, roundSafeMisses, settled, visualScene } from '@ferretry/app/testing/browser';

setDefaultTimeout(120_000);

const shotsDir = process.env.FY_COPY_SETTINGS_SHOTS_DIR ?? '';
if (shotsDir !== '') await mkdir(shotsDir, { recursive: true });
const scene = visualScene({
  entry: 'fixtures/copy-settings-scene.tsx',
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
  { name: '1280', width: 1_280, height: 900, phone: false },
] as const;

const STATES: readonly {
  name: string;
  query: string;
  act?: (page: Page) => Promise<void>;
  waitFor: string;
  check: (page: Page) => Promise<void>;
}[] = [
  {
    name: 'invalid',
    query: 'view=invalid',
    act: async page => {
      await page.waitForSelector('[data-copy-settings-left-out]');
      await page.click('[data-copy-settings-target="box"] input');
    },
    waitFor: '[data-copy-settings-left-out]',
    check: async page => {
      expect(await page.locator('[data-copy-settings-left-out]').innerText()).toContain('project settings schema');
      expect(await page.locator('[data-copy-settings-file]').innerText()).toBe('Loop and review rules');
      expect(await page.locator('[data-copy-settings-send]').isDisabled()).toBe(false);
      expect(await page.locator('[data-copy-settings-sheet]').innerText()).not.toContain('Reading');
    },
  },
  {
    name: 'malformed',
    query: 'view=malformed',
    waitFor: '[data-settings-proposal-file-error]',
    check: async page => {
      expect(await page.locator('[data-settings-proposal] h2').innerText()).toContain('waiting for you');
      expect(await page.locator('[data-settings-proposal-file="projects"]').innerText()).toContain('Cannot apply');
      expect(await page.locator('[data-settings-proposal-file="loop-projects"]').innerText()).toContain('rounds: 2');
      expect(await page.locator('[data-settings-proposal-read-again]').isEnabled()).toBe(true);
      expect(await page.locator('[data-settings-proposal-discard]').isEnabled()).toBe(true);
      expect(await page.locator('[data-settings-proposal-apply]').innerText()).toBe('Apply available files');
    },
  },
  {
    name: 'refused',
    query: 'view=refused',
    act: async page => {
      await page.waitForSelector('[data-settings-proposal-apply]');
      await page.click('[data-settings-proposal-apply]');
    },
    waitFor: '[data-settings-proposal] [role="status"]',
    check: async page => {
      expect(await page.locator('[data-settings-proposal]').innerText()).toContain(
        'The file changed since it was read.',
      );
      expect(await page.locator('[data-settings-proposal-read-again]').innerText()).toBe('Read again');
      expect(await page.locator('[data-diff="del"]').allTextContents()).not.toContain('- setup:');
    },
  },
  {
    name: 'dialog',
    query: 'view=dialog',
    waitFor: '[data-copy-settings-left-out]',
    check: async page => {
      expect(await page.locator('[data-copy-settings-target]').count()).toBe(3);
      expect(await page.locator('[data-copy-settings-target="tablet"]').innerText()).toContain(
        'tablet is not answering',
      );
      expect(await page.locator('[data-copy-settings-file]').count()).toBe(1);
      expect(await page.locator('[data-copy-settings-left-out]').innerText()).toContain('Loop and review rules');
      expect(await page.locator('[data-copy-settings-sheet]').innerText()).not.toContain('ghp_');
      expect(await page.locator('[data-copy-settings-send]').isDisabled(), 'no machine chosen yet').toBe(true);
    },
  },
  {
    name: 'sent',
    query: 'view=dialog',
    act: async page => {
      await page.waitForSelector('[data-copy-settings-file]');
      await page.click('[data-copy-settings-target="box"] input');
      await page.click('[data-copy-settings-send]');
    },
    waitFor: '[data-copy-settings-sent]',
    check: async page => {
      expect(await page.locator('[data-copy-settings-sent]').innerText()).toContain('Sent to box.');
    },
  },
  {
    name: 'waiting',
    query: 'view=waiting',
    waitFor: '[data-settings-proposal-file]',
    check: async page => {
      expect(await page.locator('[data-settings-proposal] h2').innerText()).toBe(
        'Settings from laptop, waiting for you',
      );
      expect(await page.locator('[data-diff="add"]').count()).toBeGreaterThan(0);
      expect(await page.locator('[data-settings-proposal-apply]').count()).toBe(1);
      expect(await page.locator('[data-settings-proposal-discard]').count()).toBe(1);
    },
  },
  {
    name: 'row',
    query: 'view=row',
    waitFor: '[data-copy-settings-row]',
    check: async page => {
      expect(await page.locator('[data-machine-chip]').count()).toBe(3);
      const box = await page.locator('[data-copy-settings-row]').boundingBox();
      expect(box?.height ?? 0, 'a tap target').toBeGreaterThanOrEqual(36);
    },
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
  describe(`copy settings: ${look.style} ${viewport.name} ${scheme}`, () => {
    for (const state of STATES)
      it(state.name, () =>
        scene.open({ width: viewport.width, height: viewport.height, scheme }, async (page, run) => {
          await run.goto(`/?theme=${look.palette}-${scheme}&${state.query}`);
          await page.evaluate(style => document.documentElement.setAttribute('data-style', style), look.style);
          await page.waitForSelector('[data-scene-ready]');
          await page.evaluate(async () => await document.fonts.ready);
          await state.act?.(page);
          await page.waitForSelector(state.waitFor);
          await settled(page);
          if (shotsDir !== '')
            await page.screenshot({
              path: join(shotsDir, `${look.style}-${viewport.name}-${scheme}-${state.name}.png`),
              fullPage: true,
            });
          await state.check(page);
          const misses = await roundSafeMisses(page);
          expect(misses, `\n${describeRoundMisses(misses)}`).toEqual([]);
          const overflow = await page.evaluate(
            () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
          );
          expect(overflow, 'the page never scrolls sideways').toBeLessThanOrEqual(0);
        }),
      );
  });
