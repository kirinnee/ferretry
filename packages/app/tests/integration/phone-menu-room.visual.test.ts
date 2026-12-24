/**
 * A FERRET'S OWN PAGES LEAVE ROOM FOR THE SHELL'S MENU BUTTON AT A PHONE'S WIDTH (Thursday 24 Dec 2026, from a morning walk at 390:
 * on "Move to another login" the menu button lay exactly on the page's own icon), in a real browser over the REAL app
 * (`fixtures/mobile-scene.tsx`, one fake machine, every name made up).
 *
 * On a ferret's route the phone draws no title bar: ONE button (`.fy-chat-menu`) hangs over the start of the page's first row and the
 * page leaves room for it (`--chat-menu-w`, `--chat-head-h`). A page that draws its own head there (Move, Add skills) must do the
 * same, or its first icon, title or button sits under the finger's target. For each such page, light, dark and Paint (a fresh
 * browser's own look): nothing the page draws in its first row crosses the menu button's box.
 */
import { beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import type { Browser } from 'playwright-core';
import { settled, sharedChromium, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(120_000);

const scene = new URL('./fixtures/mobile-scene.tsx', import.meta.url).pathname;
const sceneHost = visualScene({ entry: scene });

let browser: Browser;
let origin = '';

beforeAll(async () => {
  browser = await sharedChromium();
  origin = sceneHost.origin();
}, 400_000);

/** The pages a ferret's route opens that draw their own head (the chat itself keeps room through its own toolbar). */
const PAGES = [
  { name: 'move', path: '/d/ws/ferrets/zoe/move', ready: '[data-move-page]' },
  { name: 'add-skills', path: '/d/ws/ferrets/zoe/add-skills', ready: '[data-add-skills-page]' },
] as const;

const LOOKS = [
  { name: 'light', query: 'theme=studio-light', scheme: 'light' as const },
  { name: 'dark', query: 'theme=studio-dark', scheme: 'dark' as const },
  { name: 'paint', query: 'look=default', scheme: 'light' as const },
];

describe('a ferret’s own pages leave room for the menu button at 390', () => {
  for (const look of LOOKS)
    for (const page of PAGES)
      it.concurrent(`${page.name}: nothing in the first row lies under the menu button (${look.name})`, async () => {
        const context = await browser.newContext({
          viewport: { width: 390, height: 844 },
          deviceScaleFactor: 2,
          hasTouch: true,
          isMobile: true,
          colorScheme: look.scheme,
        });
        const tab = await context.newPage();
        tab.setDefaultTimeout(20_000);
        try {
          await tab.goto(`${origin}${page.path}?${look.query}`);
          await tab.waitForSelector(page.ready, { timeout: 30_000 });
          await tab.waitForSelector('.fy-chat-menu', { timeout: 30_000 });
          await settled(tab, { within: 30_000 });
          const covered = await tab.evaluate(() => {
            const menu = document.querySelector('.fy-chat-menu');
            if (menu === null) return ['no menu button'];
            const box = menu.getBoundingClientRect();
            const main = document.querySelector('[data-slot="main"]') ?? document.body;
            const ink = main.querySelectorAll('svg, h1, h2, p, button, a, input, select, [role="button"]');
            const found: string[] = [];
            for (const node of Array.from(ink)) {
              if (node === menu || menu.contains(node) || node.contains(menu)) continue;
              const r = node.getBoundingClientRect();
              if (r.width === 0 || r.height === 0) continue;
              const across = Math.min(r.right, box.right) - Math.max(r.left, box.left);
              const down = Math.min(r.bottom, box.bottom) - Math.max(r.top, box.top);
              if (across > 1 && down > 1) {
                found.push(
                  `${node.tagName.toLowerCase()} ${(node.textContent ?? '').trim().slice(0, 24)} at ${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}x${Math.round(r.height)} over the button at ${Math.round(box.left)},${Math.round(box.top)} ${Math.round(box.width)}x${Math.round(box.height)}`,
                );
              }
            }
            return found;
          });
          expect(covered.join(' | '), 'what lies under the menu button').toBe('');
        } finally {
          await context.close();
        }
      });
});

/** `FY_MENU_ROOM_SHOTS_DIR=<dir>` keeps `<width>-<look>-<page>.png` (2x) of each page, for a person to look at. */
const shotsDir = process.env.FY_MENU_ROOM_SHOTS_DIR ?? '';
describe.skipIf(shotsDir === '')('pictures of the ferret’s own pages', () => {
  for (const width of [390, 1280])
    for (const look of LOOKS)
      for (const page of PAGES)
        it.concurrent(`${page.name} at ${width} (${look.name})`, async () => {
          const context = await browser.newContext({
            viewport: { width, height: 844 },
            deviceScaleFactor: 2,
            hasTouch: width < 768,
            isMobile: width < 768,
            colorScheme: look.scheme,
          });
          const tab = await context.newPage();
          tab.setDefaultTimeout(20_000);
          try {
            await tab.goto(`${origin}${page.path}?${look.query}`);
            await tab.waitForSelector(page.ready, { timeout: 30_000 });
            await settled(tab, { within: 30_000 });
            await tab.screenshot({ path: `${shotsDir}/${width}-${look.name}-${page.name}.png` });
          } finally {
            await context.close();
          }
        });
});
