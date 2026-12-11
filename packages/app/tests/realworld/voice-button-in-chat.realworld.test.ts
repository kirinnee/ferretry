/**
 * THE VOICE-MODE BUTTON IS DRAWN in a fresh install's ferret chat, at 390 px (a phone: touch) and 1280 px (a desktop).
 *
 * The real signed app and a real sandbox daemon (own temp home, loopback, ephemeral ports, relay off, fetch refused). The
 * built-in layouts list `composer.tools` by name, and a slot a layout lists draws only what it lists, so a panel left out of
 * that list is never drawn (the voice button was). Then the button is pressed: the sandbox machine has no speech installed
 * and cannot download any, so the proof of "it works end to end" here is that the press asks the machine and the page says
 * plainly why voice mode did not start. (Starting, hearing a spoken line and ending are proved against a fake machine in
 * `packages/plugins/voice/tests/integration/app/voice-mode-panel.visual.test.ts`.)
 *
 * Set `FY_VOICE_BUTTON_SHOTS_DIR` to keep the pictures.
 */
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import type { Page } from 'playwright-core';
import { chatUrl } from './bad-network/chat.ts';
import { startWorld, type World } from './bad-network/world.ts';

setDefaultTimeout(600_000);

const shots = process.env.FY_VOICE_BUTTON_SHOTS_DIR ?? '';
let world: World;
let page: Page;
let context: Awaited<ReturnType<World['phone']>>['context'];

beforeAll(async () => {
  if (shots !== '') await mkdir(shots, { recursive: true });
  world = await startWorld({ seed: 11, talk: true, board: false });
  const target = await world.pairTarget();
  ({ context, page } = await world.phone());
  await page.goto(target.url);
  // The code goes in AFTER, in the page: no tool echoes it, and it is never logged or screenshotted.
  await page.evaluate(fragment => {
    window.location.hash = fragment;
  }, target.fragment);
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
  { name: '1280', width: 1280, height: 800, touch: false },
] as const;

describe('the voice-mode button in a fresh ferret chat', () => {
  for (const size of sizes) {
    test(`at ${size.name} px it is drawn, a 44 px target, and pressing it says what the machine answered`, async () => {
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
      const button = page.locator('[data-voice-mode-start]');
      await button.waitFor({ state: 'visible', timeout: 30_000 });
      expect(await button.count()).toBe(1);
      expect(await button.getAttribute('aria-label')).toBe('Start voice mode');
      // The icon always; the word only on a roomy row (a phone's row, <= 420px, hides it: it cut off the reply placeholder).
      const wordWidth = (await button.locator('.fy-voice-talk-word').boundingBox())?.width ?? 0;
      if (size.touch) expect(wordWidth).toBeLessThanOrEqual(2);
      else expect(wordWidth).toBeGreaterThan(10);
      expect((await button.locator('svg').boundingBox())?.width ?? 0).toBeGreaterThan(8);
      const box = await button.boundingBox();
      expect(box?.height).toBeGreaterThanOrEqual(44);
      expect(box?.width).toBeGreaterThanOrEqual(44);
      // Inside the viewport, and the page does not scroll sideways.
      expect((box?.x ?? -1) + (box?.width ?? 0)).toBeLessThanOrEqual(size.width);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      if (shots !== '') await page.screenshot({ path: `${shots}/composer-${size.name}.png` });
      // The press: the machine is asked, and with no speech installed the page says so above the composer.
      await button.dispatchEvent('click');
      const notice = page.locator('[data-voice-mode-notice]');
      await notice.waitFor({ state: 'visible', timeout: 30_000 });
      expect((await notice.innerText()).toLowerCase()).toContain('speech');
      // And the way out: one button that installs the speech on that machine.
      const install = page.locator('[data-voice-install]');
      await install.waitFor({ state: 'visible' });
      expect((await install.boundingBox())?.height).toBeGreaterThanOrEqual(44);
      if (shots !== '') await page.screenshot({ path: `${shots}/pressed-${size.name}.png` });
    });
  }
});
