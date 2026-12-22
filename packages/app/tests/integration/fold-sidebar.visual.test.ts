/**
 * THE SIDE BAR AND SETTINGS AT THE WIDTHS AROUND THE PHONE LINE (owner, 17 Dec, an unfolded Fold about 750px wide: "on fold, the
 * left side bar still shows no ferret", Settings rows with no titles), in a real browser over the REAL app and the real Ferrets
 * plugin on one fake machine (`fixtures/mobile-scene.tsx`); no daemon, no network.
 *
 * What the screenshot was: below 768px the drawer is the phone's overlay, 320px wide over a scrim. The Settings rows are
 * left-aligned, so the drawer covers every title and only the chevrons at the right edge show. The drawer's list, meanwhile, drew
 * NOTHING while its read was outstanding (the loading state was the thin top bar, which the test-instance banner covers), so a
 * slow read looked exactly like "no ferrets". Pinned at 390, 750, 880, 980 and 1280, light and dark:
 *
 *  - the drawer's list holds every ferret once it has read;
 *  - while the read is outstanding the drawer's list SAYS it is reading (visible words, after the one 300 ms gate), never blank;
 *  - Settings' list shows its titles (a phone's menu shut; the wide list; or 768's picker), covered by nothing.
 *
 * Set `FY_MOBILE_SHOTS_DIR` to keep `<width>-<mode>-<case>.png`.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { cells, sceneServerCommand, sharedChromium } from '../support/browser/index.ts';

setDefaultTimeout(90_000);

const shotsDir = process.env.FY_MOBILE_SHOTS_DIR ?? '';
const scene = new URL('./fixtures/mobile-scene.tsx', import.meta.url).pathname;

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
  // Vite transforms the module graph on the first load; pay for it here, not in the first case.
  const warm = await browser.newContext({ viewport: { width: 1_440, height: 900 } });
  try {
    const page = await warm.newPage();
    await page.goto(`${origin}/d/ws/projects?theme=studio-light`, { timeout: 180_000 });
    await page.waitForSelector('.fy-main', { timeout: 180_000 });
  } finally {
    await warm.close();
  }
  if (shotsDir !== '') await mkdir(shotsDir, { recursive: true });
}, 400_000);

afterAll(() => {
  server?.kill();
});

/** The fold width first: the sample takes the first desktop-dark row, and 880 is the width that breaks. */
const WIDTHS = [390, 880, 750, 980, 1_280] as const;
const MODES = ['light', 'dark'] as const;
/** Every width x scheme row; `cells` runs one phone-light and one desktop-dark of them (all ten under FY_VISUAL_GRID=full). */
const GRID = cells(WIDTHS.flatMap(width => MODES.map(mode => ({ width, mode }))));
const PHONE_LINE = 768;

const open = async (width: number, mode: 'light' | 'dark', path: string, menu: boolean) => {
  const phone = width < PHONE_LINE;
  const context = await browser.newContext({
    viewport: { width, height: 900 },
    deviceScaleFactor: phone ? 2 : 1,
    hasTouch: phone,
    isMobile: phone,
    colorScheme: mode,
  });
  const tab = await context.newPage();
  tab.setDefaultTimeout(20_000);
  await tab.goto(`${origin}${path}${path.includes('?') ? '&' : '?'}theme=studio-${mode}`);
  await tab.waitForSelector('.fy-main');
  if (phone && menu) {
    await tab.click('button[aria-label^="Menu"]');
    await tab.waitForSelector('.fy-drawer--overlay');
  }
  return { tab, close: async () => await context.close() };
};

const shot = async (tab: Page, width: number, mode: string, name: string): Promise<void> => {
  if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `${width}-${mode}-${name}.png`) });
};

/** What the drawer's list slot holds and shows, in one read. */
const listOf = async (tab: Page) =>
  await tab.evaluate(() => {
    const visible = (node: Element): boolean => {
      const box = node.getBoundingClientRect();
      const style = getComputedStyle(node);
      return box.width > 0 && box.height > 0 && style.visibility !== 'hidden' && Number(style.opacity) > 0.5;
    };
    const slot = document.querySelector('.fy-drawer__list');
    const reading = [...document.querySelectorAll('.fy-drawer__list [data-loading="page"]')].filter(visible);
    return {
      slot: slot !== null,
      rows: [...document.querySelectorAll('.fy-drawer [data-sbar-session]')].filter(visible).length,
      reading: reading.map(node => (node.textContent ?? '').trim()),
    };
  });

describe('the drawer lists the ferrets, or says it is reading them, at every width', () => {
  for (const { width, mode } of GRID) {
    it(`${width} ${mode}: every ferret is a row once the list has read`, async () => {
      const { tab, close } = await open(width, mode, '/d/ws/settings', true);
      try {
        await tab.waitForSelector('.fy-drawer [data-sbar-session]');
        await shot(tab, width, mode, 'drawer-list');
        const seen = await listOf(tab);
        expect(seen.slot, 'the list slot is drawn').toBe(true);
        expect(seen.rows, 'the fake machine has three running ferrets').toBeGreaterThanOrEqual(3);
      } finally {
        await close();
      }
    });

    it(`${width} ${mode}: a slow read is SAID in the drawer, never an empty drawer`, async () => {
      const { tab, close } = await open(width, mode, '/d/ws/settings?holdFerrets=6000', true);
      try {
        // Past the one 300 ms gate and its fade (the loader reads as painted), well inside the 6 s hold. Not `settled`: held loading on purpose.
        await tab.waitForSelector('.fy-drawer__list [data-loading="page"]', { timeout: 5_000 });
        await tab.waitForFunction(() =>
          [...document.querySelectorAll('.fy-drawer__list [data-loading="page"]')].some(node => {
            const box = node.getBoundingClientRect();
            const style = getComputedStyle(node);
            return box.width > 0 && box.height > 0 && style.visibility !== 'hidden' && Number(style.opacity) > 0.5;
          }),
        );
        await shot(tab, width, mode, 'drawer-reading');
        const seen = await listOf(tab);
        expect(seen.slot, 'the list slot is drawn').toBe(true);
        expect(seen.rows, 'no row has arrived yet').toBe(0);
        expect(seen.reading.join(' '), 'the drawer says what it waits for').toContain('Reading ferrets');
      } finally {
        await close();
      }
    });
  }
});

describe('Settings shows its titles at every width (the phone menu shut: an open one covers the left of the page)', () => {
  for (const { width, mode } of GRID)
    it(`${width} ${mode}: the settings list's titles are on screen and covered by nothing`, async () => {
      const { tab, close } = await open(width, mode, '/d/ws/settings', false);
      try {
        await tab.waitForSelector('.fy-settings-nav');
        await shot(tab, width, mode, 'settings');
        const titles = await tab.evaluate(() => {
          const nodes = [...document.querySelectorAll<HTMLElement>('.fy-tab-group__title, .fy-tab-group .fy-tab')];
          return nodes
            .filter(node => {
              const box = node.getBoundingClientRect();
              if (box.width === 0 || box.height === 0) return false;
              const top = document.elementFromPoint(box.left + 12, box.top + box.height / 2);
              return top !== null && node.contains(top);
            })
            .map(node => (node.textContent ?? '').trim())
            .filter(text => text !== '');
        });
        expect(titles.length, 'titled rows are visible').toBeGreaterThanOrEqual(4);
        expect(titles).toContain('Look and feel');
      } finally {
        await close();
      }
    });
});
