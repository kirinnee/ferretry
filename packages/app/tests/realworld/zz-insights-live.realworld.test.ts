/** PROOF, NOT COMMITTED: how many lines the running line takes at 390 in every state, in the page's own CSS, with the largest numbers. */
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import type { Page } from 'playwright-core';
import { runningNowLine, type RunningCounts, type RunningNow } from '../../../plugins/usage/app/features/analytics/running-now.ts';
import { startWorld, type World } from './bad-network/world.ts';
import { pageSettled } from '../support/browser/index.ts';

setDefaultTimeout(900_000);
const say = (line: string): void => console.log(`SCENE ${line}`);
let world: World;
let page: Page;

beforeAll(async () => {
  world = await startWorld({ seed: 11, talk: true, board: false });
  const target = await world.pairTarget();
  const phone = await world.phone();
  page = phone.page;
  await page.goto(target.url);
  await page.evaluate(fragment => {
    window.location.hash = fragment;
  }, target.fragment);
  await pageSettled(page);
  await page.getByRole('button', { name: 'Connect' }).click();
  const offer = page.locator('[data-first-passkey-offer]');
  await offer.or(page.locator('[data-paired-toast]')).first().waitFor({ timeout: 60_000 });
  if (await offer.isVisible()) await page.getByRole('button', { name: 'Not now' }).click({ timeout: 10_000 });
  await page.locator('[data-paired-toast]').waitFor({ timeout: 60_000 });
});
afterAll(async () => {
  await world?.stop();
});

const counts = (i: number, b: number, r: number, n: number): RunningCounts => ({
  counting: 1,
  plain: [],
  names: ['this machine'],
  running: i + b + r + n,
  counted: i + b + r,
  notCounted: n,
  outside: b + r,
  before: b,
  ending: 0,
});
const nowOf = (ferrets: number, usdMicros: number | null, atLeastCost: boolean): RunningNow => ({ ferrets, atLeastFerrets: false, usdMicros, atLeastCost, silent: [] });

describe('threshold', () => {
  test('chars per two lines', async () => {
    const samples = [
      '2 ferrets running: 1 in the numbers below, 1 started before this period. At least ~$1,234.56 so far.',
      '99 ferrets running: 40 in the numbers below, 30 started before this period, 10 more not in the numbers, 19 not counted yet.',
      'Mmmmmm mmmmm mmm mmmmmmm mm mmm mmmm mmmmmmm mmmmmm mmmm mmmmm mmmmmm mmm mmmmmmm mmmm mmmmm.',
    ];
    for (const width of [390, 360, 320]) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto(`${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/insights`);
      await new Promise(resolve => setTimeout(resolve, 3_000));
      await page.waitForSelector('[data-analytics-running]', { timeout: 120_000 });
      const lh = await page.evaluate(() => parseFloat(getComputedStyle(document.querySelector('[data-analytics-running]') as HTMLElement).lineHeight));
      const w = await page.evaluate(() => Math.round((document.querySelector('[data-analytics-running]') as HTMLElement).getBoundingClientRect().width));
      let maxFit = 0;
      for (const sample of samples.slice(0, 2)) {
        for (let n = 40; n <= Math.min(sample.length, 130); n += 1) {
          const lines = await page.evaluate(([t, l]) => {
            const el = document.querySelector('[data-analytics-running]') as HTMLElement;
            el.textContent = t as string;
            return Math.round(el.getBoundingClientRect().height / (l as number));
          }, [sample.slice(0, n), lh]);
          if (lines <= 2) maxFit = Math.max(maxFit, n); else break;
        }
        say('THR width ' + String(width) + ' (line ' + String(w) + ' px): longest prefix in 2 lines of ' + sample.slice(0, 20) + '... = ' + String(maxFit) + ' chars');
        maxFit = 0;
      }
    }
    expect(true).toBe(true);
  });
});
