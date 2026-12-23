/** Throwaway: pictures for the two-small PR (never committed to the PR branch). */
import { beforeAll, describe, it, setDefaultTimeout } from 'bun:test';
import { mkdirSync } from 'node:fs';
import type { Browser } from 'playwright-core';
import { settled, sharedChromium, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(180_000);
const scene = new URL('./fixtures/mobile-scene.tsx', import.meta.url).pathname;
const dir = process.env.TWOSMALL_DIR ?? '/tmp/two-small-shots';
mkdirSync(dir, { recursive: true });
let browser: Browser;
let origin = '';
const host = visualScene({ entry: scene });
beforeAll(async () => {
  browser = await sharedChromium();
  origin = host.origin();
}, 400_000);

const open = async (width: number, height: number, theme: 'light' | 'dark', path: string, ready: string) => {
  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: 2,
    hasTouch: width < 600,
    isMobile: width < 600,
    colorScheme: theme,
  });
  const tab = await context.newPage();
  tab.setDefaultTimeout(30_000);
  await tab.goto(`${origin}${path}${path.includes('?') ? '&' : '?'}theme=studio-${theme}`);
  await tab.waitForSelector(ready, { timeout: 40_000 });
  await settled(tab, { within: 30_000 });
  return { tab, close: async () => await context.close() };
};

describe('two small faults, pictures', () => {
  for (const theme of ['light', 'dark'] as const) {
    it.concurrent(`bar 390 ${theme}`, async () => {
      const { tab, close } = await open(390, 844, theme, '/d/ws/agenda', '.fy-main');
      try {
        await tab.click('button[aria-label="Menu"]');
        await tab.waitForSelector('.fy-drawer--overlay');
        await settled(tab, { within: 10_000 });
        await tab.screenshot({ path: `${dir}/bar-390-${theme}.png` });
        await tab.locator('nav[data-nav="dock"]').screenshot({ path: `${dir}/bar-390-${theme}-dock.png` });
      } finally {
        await close();
      }
    });
    it.concurrent(`bar 1280 ${theme}`, async () => {
      const { tab, close } = await open(1280, 800, theme, '/d/ws/agenda', '.fy-main');
      try {
        await tab.screenshot({ path: `${dir}/bar-1280-${theme}.png` });
        await tab.locator('nav[data-nav="dock"]').screenshot({ path: `${dir}/bar-1280-${theme}-dock.png` });
      } finally {
        await close();
      }
    });
    for (const [width, height] of [
      [390, 844],
      [1280, 800],
    ] as const)
      it.concurrent(`chat ${width} ${theme}`, async () => {
        const { tab, close } = await open(width, height, theme, '/d/ws/ferrets/zoe/chat', '[data-composer-send]');
        try {
          await tab.waitForSelector('.fy-message-pack', { timeout: 40_000 });
          await settled(tab, { within: 10_000 });
          const cards = tab.locator('.fy-message-pack');
          await cards.last().scrollIntoViewIfNeeded();
          await tab.screenshot({ path: `${dir}/chat-${width}-${theme}.png` });
          for (let at = 0; at < (await cards.count()); at += 1)
            await cards.nth(at).screenshot({ path: `${dir}/card-${width}-${theme}-${String(at + 1)}.png` });
        } finally {
          await close();
        }
      });
  }
});
