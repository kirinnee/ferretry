/**
 * A SLOW BUT CONNECTED LINK ON THE RIG (profile C: 1500 ms round trip, 20 kB/s, never lifted): the slow-link icon must show
 * within about 30 s, and go within about 2 minutes once the link is good. No drop is involved: the link never cuts.
 * `FY_SLOW_CONNECTED=1` turns it on; `FY_SLOW_CONNECTED_RUNS` sets the runs (default 3).
 */
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import type { BrowserContext, Page } from 'playwright-core';
import { CLEAN, type LinkProfile } from '../../../../../scripts/test/shaper/index.ts';
import { readDropsSince, scrubbed } from './phone.ts';
import { type World, startWorld } from './world.ts';
import { pageSettled } from '../../support/browser/index.ts';

setDefaultTimeout(30 * 60_000);
const enabled = process.env.FY_SLOW_CONNECTED === '1';
const RUNS = Number(process.env.FY_SLOW_CONNECTED_RUNS ?? '3');
/** Profile C: what the owner's recipe throttles to (1500 ms latency, 20 kB/s = 160 kbit/s), with no loss. */
const PROFILE_C: LinkProfile = { name: 'C', rttMs: 1_500, kbps: 160, loss: 0 };
const log = (line: string): void => void process.stderr.write(`${new Date().toISOString()} [slow-connected] ${line}\n`);
const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

const pairedSettings = async (world: World): Promise<{ readonly context: BrowserContext; readonly page: Page }> => {
  const target = await world.pairTarget();
  try {
    const { context, page } = await world.phone();
    await page.goto(target.url);
    await page.evaluate(fragment => {
      window.location.hash = fragment;
    }, target.fragment);
    await pageSettled(page);
    await page.getByRole('button', { name: 'Connect' }).click();
    const offer = page.locator('[data-first-passkey-offer]');
    await page
      .waitForURL(url => !url.pathname.startsWith('/pair'), { timeout: 60_000 })
      .catch(async () => {
        if (await offer.isVisible()) await page.getByRole('button', { name: 'Not now' }).click();
        await page.waitForURL(url => !url.pathname.startsWith('/pair'), { timeout: 60_000 });
      });
    await page.goto(`${world.siteOrigin}/settings`);
    await page.locator('[data-link-mode-status]').waitFor({ timeout: 60_000 });
    return { context, page };
  } catch (error) {
    throw new Error(`pairing the phone failed: ${scrubbed(error, [target.fragment, target.code]).split('\n')[0]}`);
  }
};

/** Whether the device is saving data now, from the status line; `undefined` when the page cannot say (never read as "off"). */
const iconShown = async (page: Page): Promise<boolean | undefined> =>
  await page
    .evaluate(() => /^Saving data/u.test(document.querySelector('[data-link-mode-status]')?.textContent?.trim() ?? ''))
    .catch(() => undefined);

let world: World;
describe.skipIf(!enabled)('a slow but connected link', () => {
  beforeAll(async () => {
    process.env.FY_BROWSER_LOOPBACK_ONLY = '1';
    world = await startWorld({ seed: 20261211, board: false });
  }, 600_000);
  afterAll(async () => {
    await world?.stop();
  });

  for (let run = 1; run <= RUNS; run += 1)
    test(`run ${String(run)}: profile C turns the mode on within about 30 s, and a good link turns it off within about 2 minutes`, async () => {
      world.setProfile(CLEAN);
      const { context, page } = await pairedSettings(world);
      const since = Date.now();
      await sleep(7_000);
      world.setProfile(PROFILE_C);
      const slowFrom = performance.now();
      let on: number | undefined;
      while (performance.now() - slowFrom < 120_000) {
        if ((await iconShown(page)) === true) {
          on = performance.now() - slowFrom;
          break;
        }
        await sleep(500);
      }
      log(
        `run ${String(run)}: profile C: saving data ${on === undefined ? 'NEVER on within 120 s' : `on after ${(on / 1000).toFixed(1)} s`}`,
      );
      world.setProfile(CLEAN);
      const goodFrom = performance.now();
      let off: number | undefined;
      while (performance.now() - goodFrom < 240_000) {
        if ((await iconShown(page)) === false) {
          off = performance.now() - goodFrom;
          break;
        }
        await sleep(500);
      }
      const drops = await readDropsSince(page, since);
      log(
        `run ${String(run)}: good link: saving data ${off === undefined ? 'NEVER off within 240 s' : `off after ${(off / 1000).toFixed(1)} s`}; ${String(drops.length)} drops`,
      );
      await context.close();
      expect(on).toBeDefined();
      expect(on as number).toBeLessThanOrEqual(45_000);
      expect(off).toBeDefined();
      expect(off as number).toBeLessThanOrEqual(150_000);
    });
});
