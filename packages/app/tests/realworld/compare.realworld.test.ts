// A probe, never part of a build that ships: how long does a chat take to open with NO look, on the base and on ours, side by side.
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test';
import type { BrowserContext, Page } from 'playwright-core';
import { chatUrl } from './bad-network/chat.ts';
import { startWorld, type World } from './bad-network/world.ts';
import { pageSettled } from '../support/browser/index.ts';

setDefaultTimeout(1_500_000);
const say = (what: string, value: unknown): void => console.log(`COMPARE ${what}: ${JSON.stringify(value)}`);
const load = async (): Promise<string> => (await Bun.file('/proc/loadavg').text()).split(' ').slice(0, 3).join(' ');
/** The base stands twice: how far its two copies lie apart is what this measurement can not see. */
const DISTS = [
  ['base', process.env.FY_DIST_BASE ?? ''],
  ['ours', process.env.FY_DIST_OURS ?? ''],
  ['base again', process.env.FY_DIST_BASE ?? ''],
] as const;
const worlds: { name: string; world: World }[] = [];

beforeAll(async () => {
  for (const [name, dist] of DISTS) {
    if (dist === '') throw new Error(`no built app for ${name}`);
    process.env.FY_BAD_NETWORK_DIST = dist;
    worlds.push({ name, world: await startWorld({ board: false, seed: 11, talk: true, daemonBinary: process.env.FY_FACE_FYD ?? '' }) });
  }
});
afterAll(async () => {
  for (const { world } of worlds) await world.stop();
});

const pair = async (world: World, page: Page): Promise<void> => {
  const target = await world.pairTarget();
  await page.goto(target.url);
  await page.evaluate(fragment => {
    window.location.hash = fragment;
  }, target.fragment);
  await pageSettled(page, 60_000);
  await page.getByRole('button', { name: 'Connect' }).click();
  const offer = page.locator('[data-first-passkey-offer]');
  await offer.or(page.locator('[data-paired-toast]')).first().waitFor({ timeout: 90_000 });
  if (await offer.isVisible()) await page.getByRole('button', { name: 'Not now' }).click({ timeout: 10_000 });
  await page.locator('[data-paired-toast]').waitFor({ timeout: 60_000 });
};
const middle = (all: readonly number[], at = 0.5): number => [...all].sort((a, b) => a - b)[Math.min(all.length - 1, Math.floor(all.length * at))] ?? Number.NaN;

for (const [name, width, height, touch] of [['1280', 1280, 800, false], ['390', 390, 844, true]] as const)
  test(`fifty loads each, in turns, at ${name}`, async () => {
    const own: { context: BrowserContext; name: string; page: Page; took: number[]; world: World }[] = [];
    for (const one of worlds) {
      const phone = await one.world.phone();
      let { context, page } = phone;
      if (!touch) {
        const browser = context.browser();
        if (browser === null) throw new Error('no browser');
        await context.close();
        context = await browser.newContext({ serviceWorkers: 'allow', viewport: { height, width } });
        page = await context.newPage();
      } else await page.setViewportSize({ height, width });
      await pair(one.world, page);
      own.push({ context, name: one.name, page, took: [], world: one.world });
    }
    const open = async (one: (typeof own)[number]): Promise<number> => {
      await one.page.bringToFront();
      const began = performance.now();
      await one.page.goto(chatUrl(one.world));
      await one.page.locator('[data-live-editor]').first().waitFor({ timeout: 60_000 });
      return performance.now() - began;
    };
    // Five loads each that do not count: the files come in and the worker takes over.
    for (let turn = 0; turn < 5; turn += 1) for (const one of own) await open(one);
    say(`${name} load before`, await load());
    // Every order in turn, so that none is always the first after another.
    const orders = [[0, 1, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0], [0, 2, 1], [1, 0, 2]] as const;
    for (let turn = 0; turn < 50; turn += 1)
      for (const at of orders[turn % orders.length] as readonly number[]) {
        const one = own[at] as (typeof own)[number];
        one.took.push(await open(one));
        // The page that was loaded goes quiet before the next one starts.
        await one.page.waitForTimeout(300);
      }
    say(`${name} load after`, await load());
    const base = own[0] as (typeof own)[number];
    for (const one of own) {
      const apart = one.took.map((ms, turn) => ms - (base.took[turn] as number));
      const weight = await one.page.evaluate(() => {
        const all = performance.getEntriesByType('resource') as PerformanceResourceTiming[];
        return { bytes: all.reduce((sum, file) => sum + file.decodedBodySize, 0), files: all.length };
      });
      say(`${name} ${one.name}`, { apartFromBaseMiddle: Math.round(middle(apart)), loads: one.took.length, middle: Math.round(middle(one.took)), ninetieth: Math.round(middle(one.took, 0.9)), slowest: Math.round(Math.max(...one.took)), ...weight });
      say(`${name} ${one.name} all`, one.took.map(ms => Math.round(ms)));
    }
    for (const one of own) await one.context.close();
    expect(own.every(one => one.took.length === 50)).toBe(true);
  });
