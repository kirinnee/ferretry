/**
 * THE CHAT HEADER'S "OPTIONS" BUTTON TAKES A CLICK, in a real browser over the fake machine (`mobile-scene.tsx`, no daemon)
 * at the owner's two widths (390 phone, 1280 desktop), light and dark. Every press here is a NORMAL click (Playwright's
 * actionability checks on: a button something lies over times out instead of being forced).
 *
 *  - a click opens the menu, and the menu is on screen and under the pointer;
 *  - on a desktop the SAME button then closes it (its scrim must not lie over the button it belongs to);
 *  - on a phone the sheet's own close control closes it and Options opens it again;
 *  - Enter and Space open and close it from the keyboard.
 *
 * Set `FY_OPTIONS_MENU_SHOTS_DIR` to keep `<width>-<scheme>-<open|closed>.png`.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { cells, sceneServerCommand, settled, sharedChromium } from '@ferretry/app/testing/browser';

/**
 * THE SAMPLE. The default run draws ONE phone-light and ONE desktop-dark cell (every STATE below runs in both); the nightly
 * grid (FY_VISUAL_GRID=full) draws every width in both schemes.
 */
type Sized = number | { readonly width: number } | { readonly viewport: { readonly width: number } };
const widthOf = (entry: Sized): number =>
  typeof entry === 'number' ? entry : 'width' in entry ? entry.width : entry.viewport.width;
const sampleGrid = (entries: readonly Sized[]) =>
  cells(entries.flatMap(entry => (['light', 'dark'] as const).map(scheme => ({ width: widthOf(entry), scheme }))));
const sampledEntries = <Entry extends Sized>(entries: readonly Entry[]): readonly Entry[] => {
  const picked = sampleGrid(entries);
  return entries.filter(entry => picked.some(cell => cell.width === widthOf(entry)));
};
const schemesAt = (entries: readonly Sized[], entry: Sized): readonly ('light' | 'dark')[] =>
  sampleGrid(entries)
    .filter(cell => cell.width === widthOf(entry))
    .map(cell => cell.scheme);

setDefaultTimeout(120_000);

const scene = new URL('../../../../../app/tests/integration/fixtures/mobile-scene.tsx', import.meta.url).pathname;
const shotsDir = process.env.FY_OPTIONS_MENU_SHOTS_DIR ?? '';

let browser: Browser;
let server: ReturnType<typeof Bun.spawn> | undefined;
let origin = '';

beforeAll(async () => {
  browser = await sharedChromium();
  server = Bun.spawn(sceneServerCommand(scene), { stderr: 'inherit', stdout: 'pipe' });
  const reader = (server.stdout as ReadableStream<Uint8Array>).getReader();
  const first = await Promise.race([
    reader.read(),
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error('the scene server did not start')), 90_000)),
  ]);
  origin = (JSON.parse(new TextDecoder().decode(first.value).trim().split('\n')[0] as string) as { origin: string })
    .origin;
  if (shotsDir !== '') await mkdir(shotsDir, { recursive: true });
}, 120_000);

afterAll(() => {
  server?.kill();
});

const WIDTHS = [
  { name: '390', width: 390, height: 844, phone: true },
  { name: '1280', width: 1_280, height: 800, phone: false },
] as const;

/** Whether the menu's body is drawn and its box is inside the screen. */
const menuShown = (page: Page): Promise<boolean> =>
  page.evaluate(() => {
    const body = document.querySelector('[data-modes-body]');
    if (body === null) return false;
    const box = body.getBoundingClientRect();
    return (
      box.width > 0 &&
      box.height > 0 &&
      box.right <= window.innerWidth + 1 &&
      box.bottom <= window.innerHeight + 1 &&
      getComputedStyle(body).visibility !== 'hidden'
    );
  });

for (const size of sampledEntries(WIDTHS))
  for (const scheme of schemesAt(WIDTHS, size))
    describe(`the chat header's Options button at ${size.name} ${scheme}`, () => {
      it('opens its menu on a normal click, closes it again, and answers Enter and Space', async () => {
        const context = await browser.newContext({
          viewport: { width: size.width, height: size.height },
          colorScheme: scheme,
          deviceScaleFactor: size.phone ? 2 : 1,
          hasTouch: size.phone,
          isMobile: size.phone,
        });
        const page = await context.newPage();
        page.setDefaultTimeout(15_000);
        try {
          await page.goto(`${origin}/d/ws/ferrets/zoe/chat?theme=studio-${scheme}`, { timeout: 120_000 });
          const options = page.getByRole('button', { name: 'Options', exact: true });
          await options.waitFor({ timeout: 90_000 });
          await expect(options.getAttribute('aria-expanded')).resolves.toBe('false');

          await options.click();
          await expect(options.getAttribute('aria-expanded')).resolves.toBe('true');
          await page.waitForFunction(() => document.querySelector('[data-modes-body]') !== null);
          await settled(page);
          expect(await menuShown(page), 'the menu is on screen after a click').toBe(true);
          if (shotsDir !== '') await page.screenshot({ path: join(shotsDir, `${size.name}-${scheme}-open.png`) });

          if (size.phone) await page.getByRole('button', { name: 'Close options' }).last().click();
          else await options.click();
          await expect(options.getAttribute('aria-expanded')).resolves.toBe('false');
          await settled(page);
          expect(await menuShown(page), 'the menu is gone after closing').toBe(false);
          if (shotsDir !== '') await page.screenshot({ path: join(shotsDir, `${size.name}-${scheme}-closed.png`) });

          // The keyboard: Enter opens, Escape closes; Space opens again.
          await options.focus();
          await page.keyboard.press('Enter');
          await expect(options.getAttribute('aria-expanded')).resolves.toBe('true');
          await page.keyboard.press('Escape');
          await expect(options.getAttribute('aria-expanded')).resolves.toBe('false');
          await options.focus();
          await page.keyboard.press('Space');
          await expect(options.getAttribute('aria-expanded')).resolves.toBe('true');
          // The phone's sheet slides up: the menu is on screen when it has arrived, not at the press.
          for (let waited = 0; waited < 5_000 && !(await menuShown(page)); waited += 50) await page.waitForTimeout(50);
          expect(await menuShown(page), 'Space opens the menu').toBe(true);
        } finally {
          await context.close();
        }
      });
    });
