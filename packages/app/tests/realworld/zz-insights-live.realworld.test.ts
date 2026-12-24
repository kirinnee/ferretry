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

const SHOTS = process.env.SHOT_DIR ?? '/tmp/word-shots';
describe('pictures at 390', () => {
  test('states of the running line', async () => {
    await page.setViewportSize({ width: 390, height: 780 });
    await page.goto(`${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/insights`);
    await new Promise(resolve => setTimeout(resolve, 3_000));
    await page.waitForSelector('[data-analytics-running]', { timeout: 120_000 });
    const states: [string, RunningCounts, number | null, boolean][] = [
      ['1 started before this period', counts(0, 1, 0, 0), 120_000, false],
      ['2 both in the numbers', counts(2, 0, 0, 0), 120_000, false],
      ['1 not counted yet, cost unknown', counts(0, 0, 0, 1), null, false],
      ['3 one in, one before, one not counted, 9.99', counts(1, 1, 0, 1), 9_990_000, false],
      ['3 one in, one before, one not counted, 10.00', counts(1, 1, 0, 1), 10_000_000, false],
      ['99 mixed, at least 1234.56', counts(40, 30, 10, 19), 1_234_560_000, true],
      ['99 all in, 1234.56', counts(99, 0, 0, 0), 1_234_560_000, false],
    ];
    let n = 0;
    for (const [label, c, micros, atLeast] of states) {
      const text = runningNowLine(nowOf(c.running, micros, atLeast), 1, c);
      const box = await page.evaluate(t => {
        const el = document.querySelector('[data-analytics-running]') as HTMLElement;
        el.textContent = t;
        const r = el.getBoundingClientRect();
        const next = el.nextElementSibling?.getBoundingClientRect().top ?? -1;
        return { top: Math.round(r.top + window.scrollY), height: Math.round(r.height * 10) / 10, nextTop: Math.round(next + window.scrollY) };
      }, text);
      n += 1;
      say('WORDS shot ' + String(n) + ' [' + label + '] ' + String(text.length) + ' chars, line height ' + String(box.height) + ' px, next block top ' + String(box.nextTop) + ': ' + text);
      await page.screenshot({ path: SHOTS + '/state-' + String(n) + '.png', clip: { x: 0, y: Math.max(0, box.top - 50), width: 390, height: box.height + 130 } });
    }
    expect(true).toBe(true);
  });
});
