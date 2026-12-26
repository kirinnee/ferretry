/** THROWAWAY (never merged): the pictures of the quota view, invented data, whole pages (no sticky bar over the card). */
import { describe, it, setDefaultTimeout } from 'bun:test';
import { join } from 'node:path';
import type { Page } from 'playwright-core';
import { settled, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(120_000);
const scene = visualScene({
  entry: new URL('./fixtures/mobile-scene.tsx', import.meta.url).pathname,
  shots: 'QUOTA',
});
const DIR = process.env.FY_QUOTA_SHOTS_DIR ?? '';
interface Cell {
  readonly width: number;
  readonly scheme: 'light' | 'dark';
  readonly look: 'paint' | 'flat';
}
const url = (path: string, state: string, cell: Cell): string =>
  `${path}?logins=${state}&${cell.look === 'paint' ? `style=paint&palette=watercolour&mode=${cell.scheme}` : `theme=studio-${cell.scheme}`}`;

/** The whole page in one piece: the window grows to the page, so nothing sticky lies over anything. */
const whole = async (page: Page, shot: string): Promise<void> => {
  const height = await page.evaluate(() => Math.max(document.documentElement.scrollHeight, document.body.scrollHeight));
  const size = page.viewportSize();
  if (size !== null) await page.setViewportSize({ width: size.width, height: Math.min(height + 40, 6000) });
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(DIR, `${shot}.png`) });
};
const card = async (page: Page, shot: string): Promise<void> => {
  await whole(page, `${shot}-whole`);
  await page.locator('section[aria-label="What is left"]').first().screenshot({ path: join(DIR, `${shot}-card.png`) });
};

const C390L: Cell = { width: 390, scheme: 'light', look: 'paint' };
const C390D: Cell = { width: 390, scheme: 'dark', look: 'paint' };
const C1280L: Cell = { width: 1280, scheme: 'light', look: 'paint' };
const C1280D: Cell = { width: 1280, scheme: 'dark', look: 'paint' };

describe('quota pictures 4', () => {
  for (const [label, cell] of [['390-light', C390L], ['390-dark', C390D]] as const)
    it(`1 busy ${label}`, () =>
      scene.open(cell, async (page, run) => {
        await run.goto(url('/d/ws', 'busy', cell));
        await page.waitForSelector('.fy-together__num', { timeout: 60_000 });
        await settled(page);
        await card(page, `p1-busy-${label}`);
      }));

  it('2 open and long at 390', () =>
    scene.open(C390L, async (page, run) => {
      await run.goto(url('/d/ws', 'busy', C390L));
      await page.waitForSelector('.fy-together__num', { timeout: 60_000 });
      await page.locator('.fy-together__more').click();
      await page.getByRole('button', { name: /^Show all \d+$/ }).click();
      await settled(page);
      await card(page, 'p2-open-390-light');
    }));
  it('2 long at 390', () =>
    scene.open(C390L, async (page, run) => {
      await run.goto(url('/d/ws', 'long', C390L));
      await page.waitForSelector('.fy-together__num', { timeout: 60_000 });
      await page.getByRole('button', { name: /^Show all \d+$/ }).click();
      await settled(page);
      await card(page, 'p2-long-390-light');
    }));

  for (const [label, cell] of [['1280-light', C1280L], ['1280-dark', C1280D]] as const) {
    it(`3 Home ${label}`, () =>
      scene.open(cell, async (page, run) => {
        await run.goto(url('/d/ws', 'busy', cell));
        await page.waitForSelector('.fy-together__num', { timeout: 60_000 });
        await settled(page);
        await whole(page, `p3-home-${label}`);
      }));
    it(`3 Insights ${label}`, () =>
      scene.open(cell, async (page, run) => {
        await run.goto(url('/d/ws/insights', 'busy', cell));
        await page.waitForSelector('.fy-together__num', { timeout: 60_000 });
        await settled(page);
        await whole(page, `p3-insights-${label}`);
      }));
  }

  for (const [label, cell] of [['390-light', C390L], ['1280-dark', C1280D]] as const)
    it(`4 the three dots open ${label}`, () =>
      scene.open(cell, async (page, run) => {
        await run.goto(url('/d/ws/ferrets', 'busy', cell));
        await page.waitForSelector('[data-sbar-options]', { timeout: 60_000 });
        await page.locator('[data-sbar-options]').first().click();
        await page.waitForSelector('[data-context-menu]');
        await settled(page);
        await page.screenshot({ path: join(DIR, `p4-menu-${label}.png`) });
      }));

  for (const [state, tag] of [['none', 'unknown'], ['host64', 'one-known']] as const)
    for (const [name, path] of [['home', '/d/ws'], ['insights', '/d/ws/insights']] as const)
      it(`6 ${tag}, ${name} at 390`, () =>
        scene.open(C390L, async (page, run) => {
          await run.goto(url(path, state, C390L));
          await page.waitForSelector('.fy-together', { timeout: 60_000 });
          await settled(page);
          const box = page.locator(name === 'home' ? '.fy-together' : '[data-quota-together]').first();
          console.log(`NONE ${tag} ${name} ${JSON.stringify(await box.textContent())}`);
          await (name === 'home' ? box.locator('xpath=..') : box).screenshot({ path: join(DIR, `p6-${tag}-${name}-390.png`) });
        }));

  // THROWAWAY: Check now at 390, before / while / after / no number, Home and Insights.
  for (const [name, path] of [['home', '/d/ws'], ['insights', '/d/ws/insights']] as const) {
    const pick = (page: Page) =>
      name === 'home' ? page.locator('section[aria-label="What is left"]').first() : page.locator('[data-quota-together]').first();
    it(`7 check ${name} number`, () =>
      scene.open(C390L, async (page, run) => {
        await run.goto(`${url(path, 'none', C390L)}&checkAfter=slow`);
        await page.waitForSelector('.fy-together__check', { timeout: 60_000 });
        await settled(page);
        await pick(page).screenshot({ path: join(DIR, `p7-${name}-1-before.png`) });
        await page.locator('.fy-together__check').first().click();
        await page.waitForFunction(() => document.querySelector('.fy-together__check')?.textContent === 'Checking…', null, { timeout: 10_000 });
        await pick(page).screenshot({ path: join(DIR, `p7-${name}-2-while.png`) });
        await page.waitForSelector('.fy-together__num', { timeout: 30_000 });
        await settled(page);
        console.log(`CHECKAFTER ${name} ${JSON.stringify(await pick(page).textContent())}`);
        await pick(page).screenshot({ path: join(DIR, `p7-${name}-3-after.png`) });
      }));
    it(`7 check ${name} no number`, () =>
      scene.open(C390L, async (page, run) => {
        await run.goto(`${url(path, 'none', C390L)}&checkAfter=none`);
        await page.waitForSelector('.fy-together__check', { timeout: 60_000 });
        await page.locator('.fy-together__check').first().click();
        await page.waitForSelector('[data-check-said]', { timeout: 30_000 });
        await settled(page);
        console.log(`CHECKNONE ${name} ${JSON.stringify(await pick(page).textContent())}`);
        await pick(page).screenshot({ path: join(DIR, `p7-${name}-4-nonumber.png`) });
      }));
  }
  for (const [name, path] of [['home', '/d/ws'], ['insights', '/d/ws/insights']] as const)
    it(`8 signed out ${name}`, () =>
      scene.open(C390L, async (page, run) => {
        await run.goto(`${url(path, 'noneout', C390L)}&checkAfter=none`);
        await page.waitForSelector('.fy-together__check', { timeout: 60_000 });
        await settled(page);
        const box = name === 'home' ? page.locator('section[aria-label="What is left"]').first() : page.locator('[data-quota-together]').first();
        await box.screenshot({ path: join(DIR, `p8-${name}-1-signedout.png`) });
        await page.locator('.fy-together__check').first().click();
        await page.waitForSelector('[data-check-said]', { timeout: 30_000 });
        await settled(page);
        await box.screenshot({ path: join(DIR, `p8-${name}-2-after.png`) });
      }));
  for (const [state, tag] of [['host64', 'onename'], ['twolong', 'twonames']] as const)
    for (const [cname, cell] of [['390', C390L], ['1280', C1280L]] as const)
      for (const [name, path] of [['home', '/d/ws'], ['insights', '/d/ws/insights']] as const)
        it(`9 names ${tag} ${name} at ${cname}`, () =>
          scene.open(cell, async (page, run) => {
            await run.goto(url(path, state, cell));
            await page.waitForSelector('.fy-together__rows', { timeout: 60_000 });
            await settled(page);
            const box = page.locator(name === 'home' ? '.fy-together' : '[data-quota-together]').first();
            await (name === 'home' ? box.locator('xpath=..') : box).screenshot({ path: join(DIR, `p9-${tag}-${name}-${cname}.png`) });
          }));
  for (const [state, tag] of [['host64', 'onename'], ['twolong', 'twonames']] as const)
    it(`10 each login ${tag} at 390`, () =>
      scene.open(C390L, async (page, run) => {
        await run.goto(url('/d/ws/insights', state, C390L));
        await page.waitForSelector('.fy-together__rows-head', { timeout: 60_000 });
        await settled(page);
        await whole(page, `p10-${tag}-insights-whole-390`);
        const at = await page.locator('.fy-together__rows-head').first().boundingBox();
        const size = page.viewportSize();
        if (at !== null && size !== null)
          await page.screenshot({ path: join(DIR, `p10-${tag}-eachlogin-390.png`), fullPage: true, clip: { x: 0, y: Math.max(0, at.y - 10), width: size.width, height: 360 } });
      }));
  it('5 Insights at 390 right after the tap', () =>
    scene.open(C390L, async (page, run) => {
      await run.goto(url('/d/ws/ferrets', 'busy', C390L));
      await page.waitForSelector('[data-sbar-options]', { timeout: 60_000 });
      await page.locator('[data-sbar-options]').first().click();
      await page.getByRole('menuitem', { name: 'What is left' }).click();
      await page.waitForSelector('.fy-together__num', { timeout: 30_000 });
      await settled(page);
      const where = await page.evaluate(() => {
        const num = document.querySelector('.fy-together__num')?.getBoundingClientRect();
        return { path: location.pathname, numTop: num?.top, numBottom: num?.bottom, height: window.innerHeight, scrollY: window.scrollY };
      });
      console.log(`AFTERTAP ${JSON.stringify(where)}`);
      await page.screenshot({ path: join(DIR, 'p5-insights-after-tap-390.png') });
    }));
});
