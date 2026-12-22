/**
 * F-120/F-121 in a real browser: the project page lists the branches and worktrees of its repositories and offers to
 * adopt a stray checkout. The REAL detail page over a scripted daemon (fake names, no network), at 390 and 1440, light and
 * dark, in the default look (Studio) and in the two roundest looks (Gen Z, Neumorphism), asserting the round-safe rule and
 * no sideways scroll in each state.
 *
 *   list      two repositories held: both repositories' branches, one offer for the stray checkout
 *   adopted   the offer pressed: the checkout reads as adopted and the offer is gone
 *   failed    one repository could not be read: said beside its name, the other still listed
 *   none      no repository held: said, with nothing to list
 *   own       no saved repositories but the project's recorded common directory: its worktrees listed (MUST 1)
 *   blocked   a detached and a missing stray checkout: the reason, never an Adopt button the daemon would refuse (SHOULD 3)
 *
 * Set `FY_PROJECT_WORKTREES_SHOTS_DIR` to keep `<look>-<viewport>-<scheme>-<state>.png`.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { Page } from 'playwright-core';
import { cells, describeRoundMisses, roundSafeMisses, settled, visualScene } from '@ferretry/app/testing/browser';

setDefaultTimeout(120_000);

const shotsDir = process.env.FY_PROJECT_WORKTREES_SHOTS_DIR ?? '';
if (shotsDir !== '') await mkdir(shotsDir, { recursive: true });
const scene = visualScene({
  entry: 'fixtures/project-worktrees-scene.tsx',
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
const STRAY = '/home/fake/old-docs-checkout';

const STATES: readonly {
  name: string;
  query: string;
  act?: (page: Page) => Promise<void>;
  waitFor: string;
  check: (page: Page) => Promise<void>;
}[] = [
  {
    name: 'scoped-move',
    query: 'worktrees=move-scoped',
    waitFor: '[data-project-worktree-move]',
    check: async page => {
      expect(await page.locator('[data-project-worktree-move]').count()).toBe(1);
    },
  },
  {
    name: 'scoped-move-sheet',
    query: 'worktrees=move-scoped',
    waitFor: '[data-project-worktree-move-sheet]',
    act: async page => {
      await page.locator('[data-project-worktree-move]').click();
    },
    check: async page => {
      expect(await page.locator('[role="dialog"]').innerText()).toContain('Move this worktree?');
    },
  },
  {
    name: 'move-row',
    query: 'repos=2&worktrees=move',
    waitFor: '[data-project-worktree-move]',
    check: async page => {
      expect(await page.locator('[data-project-worktree-move]').count()).toBe(1);
      expect(await page.locator('[data-project-worktree-no-move]').count()).toBe(3);
    },
  },
  {
    name: 'move-sheet',
    query: 'repos=2&worktrees=move',
    act: async page => {
      await page.locator('[data-project-worktree-move]').click();
    },
    waitFor: '[data-project-worktree-move-sheet]',
    check: async page => {
      expect(await page.locator('[role="dialog"]').innerText()).toContain('/work/trees/site-nav');
      expect(await page.locator('[role="dialog"]').innerText()).toContain('/home/fake/.ferretry-worktrees/');
      expect(await page.locator('[data-project-worktree="/work/trees/site-nav"]').count()).toBe(1);
    },
  },
  {
    name: 'list',
    query: 'repos=2',
    waitFor: '[data-project-worktree-state="ready"] >> nth=1',
    check: async page => {
      expect(await page.locator('[data-project-worktree]').count(), 'both repositories’ worktrees').toBe(4);
      expect(await page.locator('[data-project-worktree-offer]').count(), 'one offer, for the stray checkout').toBe(1);
      expect(await page.locator(`[data-project-worktree-offer="${STRAY}"]`).count()).toBe(1);
    },
  },
  {
    name: 'adopted',
    query: 'repos=2',
    act: async page => {
      await page.waitForSelector('[data-project-worktree-adopt]');
      await page.click('[data-project-worktree-adopt]');
    },
    waitFor: `[data-project-worktree="${STRAY}"][data-project-worktree-tracked="adopted"]`,
    check: async page => {
      expect(await page.locator('[data-project-worktree-offer]').count(), 'the offer is gone').toBe(0);
    },
  },
  {
    name: 'failed',
    query: 'repos=2&worktrees=failed',
    waitFor: '[data-project-worktree-state="failed"]',
    check: async page => {
      expect(await page.locator('[data-project-worktree-state="failed"]').innerText()).toContain(
        'not a git common directory',
      );
      expect(await page.locator('[data-project-worktree="/work/trees/site-nav"]').count()).toBe(1);
    },
  },
  {
    name: 'own',
    query: 'repos=0&git=1',
    waitFor: '[data-project-worktree-state="ready"]',
    check: async page => {
      expect(await page.locator('[data-project-worktrees="none"]').count()).toBe(0);
      expect(await page.locator('[data-project-worktree]').count(), 'the one repository' + "'s worktrees'").toBe(2);
    },
  },
  {
    name: 'blocked',
    query: 'repos=2&worktrees=blocked',
    waitFor: '[data-project-worktree-no-adopt]',
    check: async page => {
      expect(await page.locator('[data-project-worktree-no-adopt]').count(), 'a reason for each').toBe(2);
      expect(await page.locator('[data-project-worktree-adopt]').count(), 'only the ordinary stray is offered').toBe(1);
    },
  },
  { name: 'none', query: 'repos=0', waitFor: '[data-project-worktrees="none"]', check: async () => undefined },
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
  describe(`project worktrees: ${look.style} ${viewport.name} ${scheme}`, () => {
    for (const state of STATES)
      it(state.name, () =>
        scene.open({ width: viewport.width, height: viewport.height, scheme }, async (page, run) => {
          await run.goto(`/?theme=${look.palette}-${scheme}&${state.query}`);
          await page.evaluate(style => document.documentElement.setAttribute('data-style', style), look.style);
          await page.waitForSelector('[data-project-worktrees]');
          await page.evaluate(async () => await document.fonts.ready);
          await state.act?.(page);
          await page.waitForSelector(state.waitFor);
          await settled(page);
          if (!state.name.endsWith('move-sheet'))
            await page.locator('[data-project-worktrees]').scrollIntoViewIfNeeded();
          if (shotsDir !== '') {
            await page.screenshot({
              path: join(shotsDir, `${look.style}-${viewport.name}-${scheme}-${state.name}.png`),
              fullPage: true,
            });
            await page
              .locator(state.name.endsWith('move-sheet') ? '[role="dialog"]' : '[data-project-worktrees]')
              .screenshot({
                path: join(shotsDir, `${look.style}-${viewport.name}-${scheme}-${state.name}-panel.png`),
              });
          }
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
