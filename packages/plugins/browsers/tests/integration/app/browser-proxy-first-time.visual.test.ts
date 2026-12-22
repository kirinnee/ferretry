/**
 * First-time credentialed proxy, as a person sees it (docs/browser-proxy.md › Browser proxy): with a proxy address and a
 * sign-in typed and nothing saved yet, "Test proxy" says the sign-in cannot be tried before it is saved, and "Save and
 * test" saves it held for the owner. Both states are drawn at a phone (390 px) and a desktop (1280 px) width, light and
 * dark, with no horizontal overflow. Set `FY_BROWSER_PROXY_SHOTS_DIR` to keep the captures; every name is fake.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { cells, sharedChromium } from '@ferretry/app/testing/browser';
import type { Browser, Page } from 'playwright-core';
import { type ServedScene, sceneContext, serveScene, THEMES } from '../../support/app/scene-page.ts';

setDefaultTimeout(60_000);
const shotsDir = process.env.FY_BROWSER_PROXY_SHOTS_DIR ?? '';
const WIDTHS = [
  { name: 'phone', width: 390, height: 844 },
  { name: 'desktop', width: 1_280, height: 800 },
] as const;

let browser: Browser;
let served: ServedScene;

beforeAll(async () => {
  served = await serveScene(import.meta.dir, 'fixtures/browser-settings-scene.tsx', 'browser-proxy-first-time');
  browser = await sharedChromium();
  if (shotsDir !== '') await mkdir(shotsDir, { recursive: true });
}, 180_000);

afterAll(async () => {
  await served?.stop();
});

const fill = async (page: Page, selector: string, value: string): Promise<void> => {
  await page.waitForSelector(selector, { state: 'visible' });
  await page.fill(selector, value);
};

describe('Replacing a stored proxy password visual contract', () => {
  for (const { viewport, scheme: theme } of cells(
    WIDTHS.flatMap(each => THEMES.map(scheme => ({ viewport: each, width: each.width, scheme }))),
  ))
    it(`${viewport.name} ${theme}: says why the stored password is not replaced here, and what to run instead`, async () => {
      const context = await sceneContext(browser, served.origin, viewport, theme);
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(8_000);
        await page.goto(`${served.origin}/?theme=studio-${theme}&scene=proxy-replace`);
        await page.waitForSelector('[data-browser-proxy-credential-replace="password"]', { state: 'visible' });
        await page.click('[data-browser-proxy-credential-replace="password"]');
        await fill(page, '[data-browser-proxy-credential-value="password"]', 'synthetic-proxy-pass-0303');
        await page.click('[data-browser-proxy-save-panel] [data-change-submit]');
        await page.waitForSelector('[data-browser-proxy-credential-problem="password"]', { state: 'visible' });
        const height = await page.evaluate<number>("document.querySelector('[data-scene]').scrollHeight");
        await page.setViewportSize({ width: viewport.width, height: Math.max(viewport.height, height) });
        if (shotsDir !== '')
          await page.screenshot({
            animations: 'disabled',
            path: join(shotsDir, `browser-proxy-replace-refused-${viewport.name}-${theme}.png`),
          });
        expect(
          await page.evaluate<number>('document.documentElement.scrollWidth - window.innerWidth'),
        ).toBeLessThanOrEqual(0);
      } finally {
        await context.close();
      }
    });
});

describe('First-time credentialed proxy visual contract', () => {
  for (const { viewport, scheme: theme } of cells(
    WIDTHS.flatMap(each => THEMES.map(scheme => ({ viewport: each, width: each.width, scheme }))),
  ))
    it(`${viewport.name} ${theme}: says a new sign-in cannot be tried first, then that the saved proxy is held`, async () => {
      const context = await sceneContext(browser, served.origin, viewport, theme);
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(8_000);
        await page.goto(`${served.origin}/?theme=studio-${theme}&scene=proxy-first-time`);
        await fill(page, '[data-browser-proxy-url]', 'http://proxy.example.test:8080');
        await fill(page, '[data-browser-proxy-credential-value="username"]', 'synthetic-proxy-user-0301');
        await fill(page, '[data-browser-proxy-credential-value="password"]', 'synthetic-proxy-pass-0302');
        const shoot = async (state: string): Promise<number> => {
          const height = await page.evaluate<number>("document.querySelector('[data-scene]').scrollHeight");
          await page.setViewportSize({ width: viewport.width, height: Math.max(viewport.height, height) });
          if (shotsDir !== '')
            await page.screenshot({
              animations: 'disabled',
              path: join(shotsDir, `browser-proxy-first-time-${state}-${viewport.name}-${theme}.png`),
            });
          return await page.evaluate<number>('document.documentElement.scrollWidth - window.innerWidth');
        };

        await page.click('[data-browser-proxy-test]');
        await page.waitForSelector('text=which the saved settings do not name yet', { state: 'visible' });
        expect(await shoot('test-refused')).toBeLessThanOrEqual(0);

        await page.click('[data-browser-proxy-save-panel] [data-change-submit]');
        await page.waitForSelector('[data-setup-note="browser-proxy-held"]', { state: 'visible' });
        expect(await shoot('save-held')).toBeLessThanOrEqual(0);
      } finally {
        await context.close();
      }
    });
});
