/**
 * THE SLOW-CONNECTION DETECTOR ON THE RIG (F9008): does the app's automatic link mode turn on only when the link is slow?
 *
 *   FY_LINK_MODE=1            turns it on (about 20 minutes; `task test:realworld` skips it unless asked)
 *   FY_LINK_MODE_GOOD_MS      how long the good link is watched (default 600000: ten minutes)
 *
 * Good link: the clean link, with one daemon restart as the browser sees one (every socket cut, the machine away 5 s), and one
 * page freeze (the page frozen 60 s, as a laptop's background tab can be). The mode must never turn on.
 * Slow link: the rig's profile A (800 ms round trip). The mode must turn on within about 30 s of measured slow round trips;
 * then the link is made clean again and the mode must turn off within about 2 minutes.
 *
 * The mode is read from Settings › This device › Connection, whose status line (`[data-link-mode-status]`) says whether the
 * device is saving data now. The drops the app logged are printed with their close codes, so a false "on" names its cause.
 * Sandbox rules are `world.ts`'s; the pairing code is never logged.
 */
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import type { BrowserContext, Page } from 'playwright-core';
import { CLEAN, PROFILE_A } from '../../../../../scripts/test/shaper/index.ts';
import { readDropsSince, scrubbed } from './phone.ts';
import { type World, startWorld } from './world.ts';
import { pageSettled } from '../../support/browser/index.ts';

setDefaultTimeout(60 * 60_000);

const enabled = process.env.FY_LINK_MODE === '1';
const GOOD_MS = Number(process.env.FY_LINK_MODE_GOOD_MS ?? '600000');
const log = (line: string): void => void process.stderr.write(`${new Date().toISOString()} [link-mode] ${line}\n`);
const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));
const seconds = (ms: number): string => `${Math.round(ms / 1000)} s`;

/** Whether the device is saving data now, from the Connection panel's own status line; `undefined` while it is not drawn. */
const saving = async (page: Page): Promise<boolean | undefined> =>
  await page
    .evaluate(() => {
      const line = document.querySelector('[data-link-mode-status]')?.textContent;
      return line === undefined || line === null ? undefined : /^Saving data/u.test(line.trim());
    })
    .catch(() => undefined);

/** Pairs a fresh phone over the clean link, then opens the device's Connection settings, where the mode is shown. */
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
    // Paired: the app leaves the pair page (for the machine's setup, or after a passkey offer a person declines).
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

describe.skipIf(!enabled)('the slow-connection detector on the rig', () => {
  beforeAll(async () => {
    process.env.FY_BROWSER_LOOPBACK_ONLY = '1';
    world = await startWorld({ seed: 20261211, board: false });
  }, 600_000);
  afterAll(async () => {
    await world?.stop();
  });

  test('a good link never turns it on, through a restart and a frozen page', async () => {
    world.setProfile(CLEAN);
    const { context, page } = await pairedSettings(world);
    const since = Date.now();
    const cdp = await context.newCDPSession(page);
    const steps = [
      {
        at: 120_000,
        run: async () => {
          log('daemon restart, as the browser sees one: every socket cut, the machine away 5 s');
          world.blackout();
          await sleep(5_000);
          world.endBlackout();
        },
      },
      {
        at: 300_000,
        run: async () => {
          log('page frozen 60 s (a background tab on a laptop)');
          await cdp.send('Page.setWebLifecycleState', { state: 'frozen' });
          await sleep(60_000);
          await cdp.send('Page.setWebLifecycleState', { state: 'active' });
        },
      },
    ];
    const started = performance.now();
    let firstOn: number | undefined;
    while (performance.now() - started < GOOD_MS) {
      const elapsed = performance.now() - started;
      while (steps[0] !== undefined && steps[0].at <= elapsed) await (steps.shift() as (typeof steps)[0]).run();
      if (firstOn === undefined && (await saving(page)) === true) {
        firstOn = performance.now() - started;
        log(`saving data turned ON at ${seconds(firstOn)}`);
      }
      await sleep(1000);
    }
    const drops = await readDropsSince(page, since);
    log(
      `GOOD LINK, ${seconds(GOOD_MS)}: ${firstOn === undefined ? 'never turned on' : `turned on at ${seconds(firstOn)}`}; ` +
        `${drops.length} drops logged${drops.length === 0 ? '' : `: ${drops.map(drop => `${drop.code} ${drop.purpose} at ${seconds(drop.at - since)}`).join(', ')}`}`,
    );
    await context.close();
    expect(firstOn).toBeUndefined();
  });

  test('a slow link turns it on within about 30 s, and a recovered one turns it off within about 2 minutes', async () => {
    world.setProfile(CLEAN);
    const { context, page } = await pairedSettings(world);
    world.setProfile(PROFILE_A);
    const slowFrom = performance.now();
    log(`SLOW LINK: ${PROFILE_A.rttMs} ms round trip from now`);
    let onAfter: number | undefined;
    while (performance.now() - slowFrom < 180_000) {
      if ((await saving(page)) === true) {
        onAfter = performance.now() - slowFrom;
        break;
      }
      await sleep(1000);
    }
    log(`SLOW LINK: saving data ${onAfter === undefined ? 'NEVER on within 180 s' : `on after ${seconds(onAfter)}`}`);
    world.setProfile(CLEAN);
    const recover = performance.now();
    let offAfter: number | undefined;
    while (performance.now() - recover < 300_000) {
      if ((await saving(page)) === false) {
        offAfter = performance.now() - recover;
        break;
      }
      await sleep(1000);
    }
    log(
      `RECOVERED: saving data ${offAfter === undefined ? 'NEVER off within 300 s' : `off after ${seconds(offAfter)}`}`,
    );
    await context.close();
    expect(onAfter).toBeDefined();
    expect(onAfter as number).toBeLessThanOrEqual(60_000);
    expect(offAfter).toBeDefined();
    expect(offAfter as number).toBeLessThanOrEqual(150_000);
  });
});
