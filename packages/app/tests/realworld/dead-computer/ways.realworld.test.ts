/**
 * A COMPUTER THAT DOES NOT ANSWER NEVER BLOCKS THE APP (card F14225), proved in a real Chromium over a real daemon, at 390 and
 * 1280. The owner, Dec 25: "the app should not be blocked when the only daemon doesn't work. it should give us route to remove it
 * (go to settings and remove it). it should allow us to see other daemon, or pair other daemons".
 *
 * One paired computer ("Maple") is made dead in each of the ways a computer dies (`rig.ts` `breakIt`: a stopped, b no way to it,
 * c1 this device removed there, c2 another machine at the address, d answers nothing), and the
 * app is opened on it. Within `LIMIT_MS` the page must say which computer, and hold the three ways on (try again, another computer
 * or pairing one, remove). Remove must ask once, say it is this device only, forget the pairing, and — it was the last one — end
 * on the pairing page. With a second, living computer ("Birch"): the app offers it, it works, and Settings lists both with their
 * state. RED on the base before this change: there is no Remove and no way to pair another one from any of these pages.
 *
 * Off unless `FY_DEAD_PROOF=1` (it pairs a browser per case). Loopback only; every name is invented.
 *
 *   FY_DEAD_PROOF=1 [FY_DEAD_ONLY=a,d] [FY_DEAD_VPS=390] FY_DEAD_OUT=<folder> \
 *     bun test --config=bunfig.realworld.toml --timeout 3000000 packages/app/tests/realworld/dead-computer/ways.realworld.test.ts
 */
import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdirSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BrowserContext, Page } from 'playwright-core';
import { realDaemonRegistry } from '../../../../../scripts/test/two-release/real-release.ts';
import { sharedChromium } from '../../support/browser/index.ts';
import { buildSite, serveSite } from '../bad-network/site.ts';
import { type Computer, VIEWPORTS, type Vp, boot, breakIt, pair, sleep } from './rig.ts';

setDefaultTimeout(30 * 60_000);

const on = process.env.FY_DEAD_PROOF === '1';
/** How long after the page is opened the three ways must stand: the grace (5 s) and one more. */
const LIMIT_MS = 15_000;

// e (a version that does not fit) is the unit group's: this daemon is built from the app's own sources, so only its version
// string can differ, and the app stops only for a differing core contract, which a real daemon of these sources cannot show.
const CASES: readonly { readonly key: string; readonly silent: boolean }[] = [
  { key: 'a', silent: true },
  { key: 'b', silent: true },
  { key: 'c1', silent: false },
  { key: 'c2', silent: false },
  { key: 'd', silent: true },
];

/** Waits until the page holds `selector` and it is on screen; returns how long it took, or `undefined` at the cap. */
const standing = async (page: Page, selector: string, capMs: number): Promise<number | undefined> => {
  const started = performance.now();
  while (performance.now() - started < capMs) {
    const shown = await page
      .evaluate(query => {
        const el = document.querySelector(query);
        if (el === null) return false;
        const box = el.getBoundingClientRect();
        return box.width > 0 && box.height > 0;
      }, selector)
      .catch(() => false);
    if (shown) return Math.round(performance.now() - started);
    await sleep(200);
  }
  return undefined;
};

const texts = (page: Page, selector: string): Promise<string[]> =>
  page.$$eval(selector, nodes => nodes.map(node => (node.textContent ?? '').replace(/\s+/gu, ' ').trim()));

describe.skipIf(!on)('a computer that does not answer never blocks the app', () => {
  const out = process.env.FY_DEAD_OUT ?? join(tmpdir(), `dead-ways-${process.pid}`);
  const only = (process.env.FY_DEAD_ONLY ?? '').split(',').filter(key => key !== '');
  const vps = (process.env.FY_DEAD_VPS ?? '390,1280').split(',') as Vp[];
  mkdirSync(out, { recursive: true });
  let registry: Awaited<ReturnType<typeof realDaemonRegistry>>;
  let built: Awaited<ReturnType<typeof buildSite>>;
  let site: ReturnType<typeof serveSite>;
  let siteOrigin = '';

  const world = async () => {
    if (site === undefined) {
      registry = await realDaemonRegistry();
      built = await buildSite('off');
      site = serveSite(built.files);
      siteOrigin = `http://127.0.0.1:${site.port}`;
    }
  };

  /** A browser that holds the pairings and is closed again; the app is opened on `/app/` afterwards. */
  const paired = async (vp: Vp, computers: readonly Computer[]): Promise<{ context: BrowserContext; page: Page }> => {
    const browser = await sharedChromium();
    const context = await browser.newContext({ ...VIEWPORTS[vp], serviceWorkers: 'allow' });
    const setup = await context.newPage();
    for (const computer of computers) await pair(siteOrigin, setup, computer, out);
    await setup.close();
    return { context, page: await context.newPage() };
  };

  const lastOnes: Computer[] = [];
  const stopAll = async (): Promise<void> => {
    for (const computer of lastOnes.splice(0)) {
      computer.shaper.stop();
      await computer.daemon.stop().catch(() => undefined);
    }
  };

  for (const entry of CASES) {
    for (const vp of vps) {
      if (only.length > 0 && !only.includes(entry.key)) continue;
      test(`${entry.key} at ${vp}: the page says which computer, holds the three ways on, and Remove ends on the pairing page`, async () => {
        await world();
        const maple = await boot({ name: 'Maple', version: '5.0.0', registry });
        lastOnes.push(maple);
        const { context, page } = await paired(vp, [maple]);
        try {
          const dead = await breakIt(entry.key, maple, registry);
          lastOnes.push(dead);
          await page.goto(`${siteOrigin}/app/`);
          // THE THREE WAYS stand within the limit.
          const took = await standing(page, '[data-dead-ways]', LIMIT_MS);
          await page.screenshot({ path: join(out, `proof-${entry.key}-${vp}.png`) });
          expect(
            took,
            `no way on within ${LIMIT_MS} ms; the page said: ${(await texts(page, 'main')).join(' ').slice(0, 200)}`,
          ).toBeDefined();
          const buttons = await texts(page, '[data-dead-ways] button, [data-dead-ways] a, main button');
          expect(buttons.some(words => /^(Try again|Reload|Look now|Pair again)$/u.test(words))).toBe(true);
          expect(buttons).toContain('Pair another computer');
          expect(buttons).toContain('Remove this computer');
          // The bar over a kept page is a row of the strip, outside main: both are read.
          const words = (await texts(page, 'main, [data-dead-bar]')).join(' ');
          expect(words).toContain('Maple');
          if (entry.silent) expect(words).toMatch(/since/u);
          // A bar over a kept page is a row of the strip, never a block that fills the screen (the message box stays reachable).
          const bar = await page.evaluate(
            () => document.querySelector('[data-dead-bar]')?.getBoundingClientRect().height ?? 0,
          );
          const screen = await page.evaluate(() => window.innerHeight);
          expect(bar).toBeLessThanOrEqual(screen * 0.4);
          // Nothing runs past the screen's edge (390 and 1280 alike).
          const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
          expect(overflow).toBeLessThanOrEqual(0);
          // REMOVE: asked once, in plain words, this device only; then the pairing page.
          await page.getByRole('button', { name: 'Remove this computer' }).click();
          const ask = await texts(page, '[data-remove-ask]');
          expect(ask.join(' ')).toContain('This device forgets Maple');
          expect(ask.join(' ')).toContain('still lists this device');
          await page.screenshot({ path: join(out, `proof-${entry.key}-${vp}-ask.png`) });
          await page.locator('[data-remove-confirm]').click();
          await page.waitForURL(url => url.pathname === '/pair', { timeout: 15_000 });
        } finally {
          await context.close().catch(() => undefined);
          await stopAll();
        }
      });
    }
  }

  for (const key of ['a', 'd']) {
    for (const vp of vps) {
      if (only.length > 0 && !only.includes(`two-${key}`)) continue;
      test(`two computers, ${key} at ${vp}: the living one is offered and works fully, Settings lists both and removes the dead one`, async () => {
        await world();
        const birch = await boot({ name: 'Birch', version: '5.0.0', registry });
        const maple = await boot({ name: 'Maple', version: '5.0.0', registry });
        lastOnes.push(birch, maple);
        // Maple is paired last, so it is the one the app opens on.
        const { context, page } = await paired(vp, [birch, maple]);
        try {
          await breakIt(key, maple, registry);
          await page.goto(`${siteOrigin}/app/`);
          expect(await standing(page, '[data-dead-ways]', LIMIT_MS)).toBeDefined();
          await page.screenshot({ path: join(out, `proof-two-${key}-${vp}.png`) });
          // The living computer is offered by name, and opens at once.
          await page.getByRole('button', { name: 'Open Birch' }).click();
          await page.waitForURL(url => url.pathname.startsWith(`/d/${encodeURIComponent(birch.id)}`), {
            timeout: 10_000,
          });
          await sleep(3000);
          expect((await texts(page, 'main')).join(' ')).toContain('Birch');
          expect(await page.locator('[data-machine-stop]').count()).toBe(0);
          expect(await page.locator('[data-dead-bar]').count()).toBe(0);
          // Settings opens with the dead one still there, lists both with their state, and removes it.
          await page.goto(`${siteOrigin}/settings`);
          expect(await standing(page, '[data-computers]', 10_000)).toBeDefined();
          const rows = await texts(page, '[data-computer]');
          expect(rows.length).toBe(2);
          const mapleRow = rows.find(row => row.includes('Maple')) ?? '';
          expect(mapleRow).toMatch(/Not answering since|Turned this device away|Connecting/u);
          await page.screenshot({ path: join(out, `proof-two-${key}-${vp}-settings.png`) });
          await page.getByRole('button', { name: 'Remove Maple' }).click();
          await page.locator('[data-remove-confirm]').click();
          await sleep(1500);
          expect((await texts(page, '[data-computer]')).length).toBeLessThanOrEqual(1);
        } finally {
          await context.close().catch(() => undefined);
          await stopAll();
        }
      });
    }
  }

  test('clean-up', async () => {
    if (site !== undefined) {
      await site.stop();
      await rm(built.work, { recursive: true, force: true });
    }
  });
});
