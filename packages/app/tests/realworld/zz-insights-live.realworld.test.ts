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

describe('words at 390', () => {
  test('every state of the running line', async () => {
    for (const width of [390, 360]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto(`${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/insights`);
    await new Promise(resolve => setTimeout(resolve, 3_000));
    await page.waitForSelector('[data-analytics-running]', { timeout: 120_000 });
    const lineHeight = await page.evaluate(() => parseFloat(getComputedStyle(document.querySelector('[data-analytics-running]') as HTMLElement).lineHeight));
    say(`WORDS line height ${String(lineHeight)} px, width ${String(await page.evaluate(() => Math.round((document.querySelector('[data-analytics-running]') as HTMLElement).getBoundingClientRect().width)))} px`);
    const costs: [string, number | null, boolean][] = [
      ['$0.12', 120_000, false],
      ['$9.99', 9_990_000, false],
      ['$10.00', 10_000_000, false],
      ['At least $1,234.56', 1_234_560_000, true],
      ['unknown', null, false],
    ];
    let worst = 0;
    let ones = 0;
    const oneExamples: string[] = [];
    let bad = 0;
    let total = 0;
    for (const R of [1, 2, 3, 99]) {
      const states: [string, number, number, number, number][] = [];
      states.push(['all in', R, 0, 0, 0]);
      states.push(['all before', 0, R, 0, 0]);
      states.push(['all not counted', 0, 0, 0, R]);
      if (R >= 2) {
        states.push(['in+before', R - 1, 1, 0, 0]);
        states.push(['in+notcounted', R - 1, 0, 0, 1]);
        states.push(['before+notcounted', 0, R - 1, 0, 1]);
        states.push(['rest only', 0, 0, R, 0]);
      }
      if (R >= 3) {
        states.push(['in+before+notcounted', R - 2, 1, 0, 1]);
        states.push(['in+before+rest+notcounted', R - 3 >= 0 ? R - 3 : 0, 1, 1, 1].slice(0, 5) as [string, number, number, number, number]);
      }
      if (R === 99) states.push(['mix 40/30/10/19', 40, 30, 10, 19]);
      for (const [label, i, b, r, n] of states) {
        for (const [costLabel, micros, atLeast] of costs) {
          const text = runningNowLine(nowOf(i + b + r + n, micros, atLeast), 1, counts(i, b, r, n));
          const height = await page.evaluate(t => {
            const el = document.querySelector('[data-analytics-running]') as HTMLElement;
            el.textContent = t;
            return Math.round(el.getBoundingClientRect().height * 10) / 10;
          }, text);
          const lines = Math.round(height / lineHeight);
          total += 1;
          worst = Math.max(worst, lines);
          if (lines < 2) { ones += 1; if (oneExamples.length < 4) oneExamples.push(text); }
          if (lines > 2) {
            bad += 1;
            say(`WORDS ${String(lines)} lines (${String(text.length)} chars) R=${String(R)} ${label} / ${costLabel}: ${text}`);
          }
        }
      }
    }
    say(`WORDS width ${String(width)}: ${String(total)} states measured, worst ${String(worst)} lines, over two lines: ${String(bad)}, ONE line only: ${String(ones)} ${oneExamples.join(" | ")}`);
    }
    const sample = [
      runningNowLine(nowOf(1, 120_000, false), 1, counts(0, 1, 0, 0)),
      runningNowLine(nowOf(2, 120_000, false), 1, counts(2, 0, 0, 0)),
      runningNowLine(nowOf(99, 1_234_560_000, true), 1, counts(40, 30, 10, 19)),
      runningNowLine(nowOf(1, null, false), 1, counts(0, 0, 0, 1)),
    ];
    for (const line of sample) say(`WORDS sample (${String(line.length)} chars): ${line}`);
    expect(true).toBe(true);
  });
});
