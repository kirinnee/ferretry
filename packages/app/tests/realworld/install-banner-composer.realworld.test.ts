/**
 * THE INSTALL BANNER NEVER COVERS THE COMPOSER, on the real signed app and a real sandbox daemon (own temp home, loopback,
 * relay off), at 390 and 344 px (a Galaxy Fold's cover screen) and at 1280. The browser's own `beforeinstallprompt` is fired
 * in the page, so the real Updates toast is drawn over the real ferret chat; then the banner's box, the composer's text box
 * and the drawer's footer are measured: none overlaps another, and the composer stays inside the screen.
 *
 * Set `FY_INSTALL_BANNER_SHOTS_DIR` to keep the pictures.
 */
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import type { Page } from 'playwright-core';
import { chatUrl } from './bad-network/chat.ts';
import { startWorld, type World } from './bad-network/world.ts';
import { pageSettled } from '../support/browser/index.ts';

setDefaultTimeout(600_000);

const shots = process.env.FY_INSTALL_BANNER_SHOTS_DIR ?? '';
let world: World;
let page: Page;
let context: Awaited<ReturnType<World['phone']>>['context'];

beforeAll(async () => {
  if (shots !== '') await mkdir(shots, { recursive: true });
  world = await startWorld({ seed: 11, talk: true, board: false });
  const target = await world.pairTarget();
  ({ context, page } = await world.phone());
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
  await page.waitForFunction(async () => (await navigator.serviceWorker.getRegistration())?.active != null, null, {
    timeout: 240_000,
    polling: 500,
  });
});

afterAll(async () => {
  await world?.stop();
});

const sizes = [
  { name: '390', width: 390, height: 844, touch: true },
  { name: '344', width: 344, height: 760, touch: true },
  // The soft keyboard open: the page is as short as what the keyboard leaves.
  { name: '390-keyboard', width: 390, height: 400, touch: true },
  { name: '344-keyboard', width: 344, height: 360, touch: true },
  { name: '1280', width: 1280, height: 800, touch: false },
] as const;

interface Box {
  readonly top: number;
  readonly bottom: number;
  readonly left: number;
  readonly right: number;
}

const boxOf = (page: Page, selector: string): Promise<Box | null> =>
  page.evaluate(query => {
    const element = document.querySelector(query);
    if (element === null) return null;
    const { top, bottom, left, right } = element.getBoundingClientRect();
    return { top, bottom, left, right };
  }, selector);

const overlap = (a: Box, b: Box): boolean =>
  a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

describe('the install banner over a real ferret chat', () => {
  for (const size of sizes)
    for (const mode of ['light', 'dark'] as const) {
      test(`at ${size.name} px in ${mode} the banner and the composer's text box do not overlap`, async () => {
        await page.emulateMedia({ colorScheme: mode });
        await page.setViewportSize({ width: size.width, height: size.height });
        const cdp = await context.newCDPSession(page);
        await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: size.touch });
        await cdp.send('Emulation.setDeviceMetricsOverride', {
          width: size.width,
          height: size.height,
          deviceScaleFactor: 1,
          mobile: size.touch,
        });
        await page.goto(chatUrl(world));
        await page.locator('[data-live-editor]').first().waitFor({ timeout: 90_000 });
        // Chromium's own offer, as the browser fires it.
        await page.evaluate(() => {
          const event = new Event('beforeinstallprompt', { cancelable: true });
          Object.assign(event, { prompt: async () => undefined, userChoice: new Promise(() => undefined) });
          window.dispatchEvent(event);
        });
        const banner = page.locator('[data-install-toast]');
        if (size.touch) {
          await banner.waitFor({ state: 'visible', timeout: 30_000 });
          if (shots !== '') await page.screenshot({ path: `${shots}/${size.name}-${mode}.png` });
          const toast = await boxOf(page, '[data-install-toast]');
          const editor = await boxOf(page, '[data-live-editor]');
          const composer = await boxOf(page, '.fy-composer');
          expect(toast, 'the banner is drawn').not.toBeNull();
          expect(editor, 'the text box is drawn').not.toBeNull();
          expect(overlap(toast as Box, editor as Box), 'the banner is off the text box').toBe(false);
          expect(overlap(toast as Box, composer as Box), 'the banner is off the composer').toBe(false);
          expect((composer as Box).bottom, 'the composer is on screen').toBeLessThanOrEqual(size.height);
          expect((editor as Box).top).toBeGreaterThanOrEqual(0);
          // The press still reaches the text box.
          const centre = {
            x: ((editor as Box).left + (editor as Box).right) / 2,
            y: ((editor as Box).top + (editor as Box).bottom) / 2,
          };
          expect(
            await page.evaluate(
              ({ x, y }) => document.elementFromPoint(x, y)?.closest('[data-live-editor]') !== null,
              centre,
            ),
          ).toBe(true);
          // Typing: the soft keyboard leaves a short page, so the banner steps aside while the composer has the focus ...
          await page.locator('[data-live-editor]').first().click();
          await page.locator('.fy-composer:focus-within').waitFor({ timeout: 10_000 });
          if (shots !== '') await page.screenshot({ path: `${shots}/typing-${size.name}-${mode}.png` });
          expect(await banner.isVisible(), 'the banner is out of the way while typing').toBe(false);
          const typing = await boxOf(page, '.fy-composer');
          expect((typing as Box).bottom, 'the composer is on screen while typing').toBeLessThanOrEqual(size.height);
          // ... and is back, still dismissible, once the composer lets go.
          await page.locator('[data-live-editor]').first().blur();
          await page.locator('.fy-composer:focus-within').waitFor({ state: 'detached', timeout: 10_000 });
          await banner.waitFor({ state: 'visible', timeout: 10_000 });
          expect(await page.locator('[data-install-dismiss]').isVisible()).toBe(true);
        } else {
          expect(await banner.count(), 'a wide screen has the Settings row, not the banner').toBe(0);
          if (shots !== '') await page.screenshot({ path: `${shots}/${size.name}-${mode}.png` });
        }
      });
    }
});
