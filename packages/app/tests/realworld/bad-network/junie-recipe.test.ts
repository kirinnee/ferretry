/**
 * THE JUNIE RECIPE ON THE RIG: seven seconds on the settings page, then four cycles back to back of "offline 4 s, then
 * online but throttled 6 s (1500 ms latency, 20 kB/s)", the throttle never lifted; the drops the app logged and whether the
 * slow-link icon showed after cycle four. `FY_RECIPE=1` turns it on; `FY_RECIPE_RUNS` sets how many runs (default 5).
 */
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import type { BrowserContext, Page } from 'playwright-core';
import { CLEAN } from '../../../../../scripts/test/shaper/index.ts';
import { readDropsSince, scrubbed } from './phone.ts';
import { type World, startWorld } from './world.ts';
import { pageSettled } from '../../support/browser/index.ts';

setDefaultTimeout(30 * 60_000);
const enabled = process.env.FY_RECIPE === '1';
const RUNS = Number(process.env.FY_RECIPE_RUNS ?? '5');
const log = (line: string): void => void process.stderr.write(`${new Date().toISOString()} [recipe] ${line}\n`);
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

let world: World;
describe.skipIf(!enabled)('the junie recipe', () => {
  beforeAll(async () => {
    process.env.FY_BROWSER_LOOPBACK_ONLY = '1';
    world = await startWorld({ seed: 20261211, board: false });
  }, 600_000);
  afterAll(async () => {
    await world?.stop();
  });

  /** The machine's own settings page, where the header says Online or Offline. */
  const machineState = async (page: Page): Promise<string> =>
    (await page
      .locator('.fy-settings-machine__state')
      .first()
      .getAttribute('data-online')
      .catch(() => null)) ?? '?';
  const icon = async (page: Page): Promise<boolean> => (await page.locator('[data-link-indicator]').count()) > 0;

  for (let run = 1; run <= RUNS; run += 1)
    test(`run ${String(run)}: a fresh profile shows no icon after four cuts; a second go on the same profile does`, async () => {
      world.setProfile(CLEAN);
      const { context, page } = await pairedSettings(world);
      const since = Date.now();
      const cdp = await context.newCDPSession(page);
      await cdp.send('Network.enable');
      const machine = `${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/settings`;
      // Every socket the page opens and when it ends: whether it ever tries again, and how long each try lasts.
      const t0 = performance.now();
      const at = (): string => ((performance.now() - t0) / 1000).toFixed(1);
      page.on('websocket', socket => {
        const opened = at();
        socket.on('close', () =>
          log(`socket ${socket.url().replace(/\/\/[^/]+/u, '//host')} opened ${opened} s, closed ${at()} s`),
        );
      });
      const recipe = async (): Promise<void> => {
        await page.goto(machine);
        await page.locator('.fy-settings-machine__state').first().waitFor({ timeout: 60_000 });
        await sleep(7_000);
        for (let cycle = 1; cycle <= 4; cycle += 1) {
          await cdp.send('Network.emulateNetworkConditions', {
            offline: true,
            latency: 0,
            downloadThroughput: -1,
            uploadThroughput: -1,
          });
          await sleep(4_000);
          await cdp.send('Network.emulateNetworkConditions', {
            offline: false,
            latency: 1_500,
            downloadThroughput: 20_000,
            uploadThroughput: 20_000,
          });
          await sleep(6_000);
        }
      };
      await recipe();
      const firstIcon = await icon(page);
      const header = await machineState(page);
      const drops = await readDropsSince(page, since);
      const spread =
        drops.length === 0 ? 0 : Math.max(...drops.map(drop => drop.at)) - Math.min(...drops.map(drop => drop.at));
      log(
        `run ${String(run)}: icon ${String(firstIcon)}, header online=${header}; ${String(drops.length)} drops spread over ${(spread / 1000).toFixed(1)} s: ${drops.map(drop => `${String(drop.code)} ${drop.purpose} at ${((drop.at - since) / 1000).toFixed(1)} s`).join(', ')}`,
      );

      // The throttle is NOT lifted: how long, after the four cycles, until the slow-link icon shows on its own.
      const stillSlow = performance.now();
      let slowOn: number | undefined;
      while (performance.now() - stillSlow < 45_000) {
        if (await icon(page)) {
          slowOn = performance.now() - stillSlow;
          break;
        }
        await sleep(500);
      }
      log(
        `run ${String(run)}: throttle still on after the four cycles: icon ${slowOn === undefined ? 'NEVER within 45 s' : `after ${(slowOn / 1000).toFixed(1)} s`}`,
      );

      // Same profile, same four cuts: the earlier outage is in the stored drop log, so this is the second outage.
      await recipe();
      const secondIcon = await icon(page);
      log(`run ${String(run)}: second go on the same profile: icon ${String(secondIcon)}`);
      await context.close();

      // Pinned: four cuts in 40 s on a fresh profile are ONE outage (every drop within 15 s of the first), so no icon;
      // the second go makes two outages in five minutes, so the icon shows.
      expect(spread).toBeLessThanOrEqual(15_000);
      expect(firstIcon).toBe(false);
      expect(secondIcon).toBe(true);
    });
});
