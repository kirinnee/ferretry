/**
 * THE PHONE TAB in a real browser over fake data (`fixtures/phone-scene.tsx`), 390 and 1280, light and dark: the phone is drawn at
 * its own shape (the picture's aspect ratio), centred, inside the tab; the controls are the kind's own and sit in one row above
 * it (folded into one ⋯ menu on a phone); the page never scrolls sideways; the machine's name is under the title; a refused
 * list says so in a sentence; an ended stream says why. Set `FY_PHONE_TAB_SHOTS_DIR` to keep `<variant>-<case>.jpg` (fake data only).
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(60_000);

const here = import.meta.dir;
const shotsDir = process.env.FY_PHONE_TAB_SHOTS_DIR ?? '';
let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-phone-tab-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', resolve(here, 'fixtures/phone-scene.tsx')],
    { cwd: here, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the phone tab scene did not build (${code}):\n${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(manifest.css, 'utf8');
  const js = await readFile(manifest.js, 'utf8');
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request =>
      new URL(request.url).pathname === '/app.js'
        ? new Response(js, { headers: { 'content-type': 'text/javascript' } })
        : new Response(page, { headers: { 'content-type': 'text/html' } }),
  });
  browser = await sharedChromium();
  if (shotsDir !== '') await mkdir(shotsDir, { recursive: true });
}, 180_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const VARIANTS = [
  { name: '1280-light', width: 1_280, height: 800, phone: false, scheme: 'light' },
  { name: '1280-dark', width: 1_280, height: 800, phone: false, scheme: 'dark' },
  { name: '390-light', width: 390, height: 844, phone: true, scheme: 'light' },
  { name: '390-dark', width: 390, height: 844, phone: true, scheme: 'dark' },
] as const;
type Variant = (typeof VARIANTS)[number];

const open = async (variant: Variant, query: string, wait = '[data-phone-glass]') => {
  const context = await browser.newContext({
    viewport: { width: variant.width, height: variant.height },
    colorScheme: variant.scheme,
    hasTouch: variant.phone,
    isMobile: variant.phone,
    deviceScaleFactor: variant.phone ? 2 : 1,
  });
  const tab = await context.newPage();
  await tab.goto(`${server?.url.origin ?? ''}/?theme=studio-${variant.scheme}&${query}`);
  await tab.waitForSelector(wait);
  await tab.evaluate(async () => await document.fonts.ready);
  return { tab, close: async () => await context.close() };
};
const shot = async (tab: Page, variant: Variant, name: string): Promise<void> => {
  if (shotsDir !== '')
    await tab.screenshot({
      path: join(shotsDir, `${variant.name}-${name}.jpg`),
      type: 'jpeg',
      quality: 40,
      scale: 'css',
    });
};

/** A button the phone cannot press is grey with its reason in words, and the empty panel says what to do (one more look inside an existing case: a real Chrome case is dear). */
const greyAndEmpty = async (variant: Variant): Promise<void> => {
  const live = await open(variant, 'kind=android&holder=person');
  try {
    if (variant.phone) await live.tab.getByRole('button', { name: 'Phone controls' }).click();
    const rotate = live.tab.getByRole('button', { name: 'Rotate' });
    expect(await rotate.isDisabled()).toBe(true);
    const why = (await rotate.getAttribute('title')) ?? '';
    expect(why).toMatch(/Rotate is not built yet/);
    expect(why).not.toMatch(/`|adb|driver/i);
    if (variant.phone) {
      // The menu shows Rotate greyed; it is closed again so it does not cover the explanation below the toolbar.
      await shot(live.tab, variant, 'grey-menu');
      await live.tab.getByRole('button', { name: 'Phone controls' }).click();
    }
    await live.tab.getByText('Why are some buttons grey?').click();
    await shot(live.tab, variant, 'grey');
  } finally {
    await live.close();
  }
  const empty = await open(variant, 'empty=1', '[data-phones-state="empty"]');
  try {
    const words = (await empty.tab.locator('[data-phones-state="empty"]').textContent()) ?? '';
    expect(words).toContain('No phones yet');
    expect(words).toContain('start the worker (fyw run) again');
    expect(words).not.toMatch(/`|within about ten seconds/);
    expect(
      await empty.tab.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
    ).toBeLessThanOrEqual(0);
    await shot(empty.tab, variant, 'empty');
  } finally {
    await empty.close();
  }
};

describe('the phone tab', () => {
  for (const variant of VARIANTS) {
    it.concurrent(`${variant.name}: the phone is at its own shape, centred, with its machine under the title`, async () => {
      const { tab, close } = await open(variant, 'kind=android');
      try {
        await tab.waitForSelector('[data-phone-glass] img');
        const facts = await tab.evaluate(() => {
          const glass = (document.querySelector('[data-phone-glass]') as HTMLElement).getBoundingClientRect();
          const pane = (document.querySelector('[data-phone-screen]') as HTMLElement).getBoundingClientRect();
          return {
            ratio: glass.width / glass.height,
            centre: Math.abs(glass.left + glass.width / 2 - (pane.left + pane.width / 2)),
            inside:
              glass.left >= pane.left - 0.5 && glass.right <= pane.right + 0.5 && glass.bottom <= pane.bottom + 0.5,
            overflow: document.documentElement.scrollWidth - window.innerWidth,
            machine: document.querySelector('[data-phone-machine]')?.textContent ?? '',
            title: document.querySelector('[data-phone-screen] h2')?.textContent ?? '',
          };
        });
        expect(facts.ratio, 'the picture’s own shape (360 × 720)').toBeCloseTo(0.5, 1);
        expect(facts.centre, 'centred in its tab').toBeLessThanOrEqual(1);
        expect(facts.inside).toBe(true);
        expect(facts.overflow, 'no sideways page scroll').toBeLessThanOrEqual(0);
        expect(facts.machine).toBe('Android VM 1 · Android');
        expect(facts.title).toBe('Pixel 8 (emulator)');
        await shot(tab, variant, 'android');
      } finally {
        await close();
      }
    });

    it.concurrent(`${variant.name}: ${variant.phone ? 'the controls fold into one ⋯ menu' : 'the controls sit in one row'}, Take over frees them`, async () => {
      const { tab, close } = await open(variant, 'kind=android');
      try {
        const row = tab.locator('[data-phone-toolbar]');
        if (variant.phone) {
          expect(await row.getByRole('button', { name: 'Back', exact: true }).isVisible()).toBe(false);
          await row.getByRole('button', { name: 'Phone controls' }).click();
          await tab.waitForSelector('[data-phone-menu]');
          expect(await tab.locator('[data-phone-menu] button').allTextContents()).toEqual([
            'Back',
            'Home',
            'Recents',
            'Rotate',
          ]);
          await shot(tab, variant, 'menu');
          await row.getByRole('button', { name: 'Phone controls' }).click();
        } else {
          expect((await row.locator('button').allTextContents()).filter(Boolean)).toEqual([
            'Back',
            'Home',
            'Recents',
            'Rotate',
            'Take over',
          ]);
          expect(await row.getByRole('button', { name: 'Home' }).isDisabled()).toBe(true);
        }
        await tab.locator('[data-phone-take-over]').click();
        await tab.waitForSelector('[data-phone-hand-back]');
        await tab.waitForSelector('[data-phone-glass][data-driving]');
        if (!variant.phone) expect(await row.getByRole('button', { name: 'Home' }).isDisabled()).toBe(false);
        const box = await tab.locator('[data-phone-take-over], [data-phone-hand-back]').boundingBox();
        expect(box?.height ?? 0).toBeGreaterThanOrEqual(variant.phone ? 43.5 : 28);
        await shot(tab, variant, 'driving');
      } finally {
        await close();
      }
      await greyAndEmpty(variant);
    });

    it.concurrent(`${variant.name}: an iPhone has Home, Side button, Rotate, Shake and a Watch its Crown and side button`, async () => {
      const ios = await open(variant, 'kind=ios&holder=person');
      try {
        if (variant.phone) await ios.tab.getByRole('button', { name: 'Phone controls' }).click();
        const where = variant.phone ? '[data-phone-menu] button' : '[data-phone-toolbar] button';
        expect((await ios.tab.locator(where).allTextContents()).filter(Boolean)).toEqual(
          variant.phone
            ? ['Home', 'Side button', 'Rotate', 'Shake']
            : ['Home', 'Side button', 'Rotate', 'Shake', 'Hand back'],
        );
        await shot(ios.tab, variant, 'ios');
      } finally {
        await ios.close();
      }
      const watch = await open(variant, 'kind=watchos&holder=person');
      try {
        if (variant.phone) await watch.tab.getByRole('button', { name: 'Phone controls' }).click();
        const where = variant.phone ? '[data-phone-menu] button' : '[data-phone-toolbar] button';
        expect((await watch.tab.locator(where).allTextContents()).filter(Boolean)).toEqual(
          variant.phone ? ['Crown', 'Side button'] : ['Crown', 'Side button', 'Hand back'],
        );
        await shot(watch.tab, variant, 'watch');
      } finally {
        await watch.close();
      }
    });

    it.concurrent(`${variant.name}: no device grant and a dropped stream each say why, in a sentence`, async () => {
      const refused = await open(variant, 'refused=1', '[data-phones-state]');
      try {
        expect(await refused.tab.locator('body').textContent()).toContain('"device" grant');
        await shot(refused.tab, variant, 'refused');
      } finally {
        await refused.close();
      }
      const ended = await open(variant, 'ended=1', '[data-phone-ended]');
      try {
        expect(await ended.tab.locator('[data-phone-ended]').textContent()).toContain('The worker disconnected.');
        expect(await ended.tab.getByRole('button', { name: 'Try again' }).isVisible()).toBe(true);
        await shot(ended.tab, variant, 'ended');
      } finally {
        await ended.close();
      }
    });
  }
});
