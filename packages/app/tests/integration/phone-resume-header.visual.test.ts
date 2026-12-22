/**
 * A STOPPED FERRET'S "Resume" IS NEVER HIDDEN UNDER "Modes" ON A PHONE (&B224 follow-up, found at 390px on the test install:
 * "Resume" half hidden under the Modes button). In a real browser over the REAL app (`fixtures/mobile-scene.tsx`), on the chat
 * page of two stopped ferrets, one with a short title (`piper`) and one with a long one (`quill`), at 320, 390 and 430px and at
 * 1280px, light and dark:
 *
 *  - the Resume button lies wholly to the left of the Modes button (no overlap) and wholly inside the window;
 *  - the header's toolbar line is fully visible: its content is no wider than the line (nothing to scroll sideways), and the
 *    page itself has no sideways scroll.
 *
 * `FY_PHONE_RESUME_SHOTS_DIR=<dir>` keeps `<ferret>-<width>-<scheme>.png` (local evidence for the PR, never committed).
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { Browser } from 'playwright-core';
import { cells, sceneServerCommand, settled, sharedChromium } from '../support/browser/index.ts';

setDefaultTimeout(120_000);

const shotsDir = process.env.FY_PHONE_RESUME_SHOTS_DIR ?? '';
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
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error('the scene server did not start')), 120_000)),
  ]);
  origin = (JSON.parse(new TextDecoder().decode(first.value).trim().split('\n')[0] as string) as { origin: string })
    .origin;
  if (shotsDir !== '') await mkdir(shotsDir, { recursive: true });
}, 300_000);

afterAll(() => {
  server?.kill();
});

const FERRETS = ['piper', 'quill'] as const;
const WIDTHS = [320, 390, 430, 1_280] as const;
/** Every width x scheme row (the narrowest first: the sample takes the first phone-light); `cells` runs one phone-light and one desktop-dark of them (all eight under FY_VISUAL_GRID=full). */
const GRID = cells(WIDTHS.flatMap(width => (['light', 'dark'] as const).map(scheme => ({ width, scheme }))));

describe('a stopped ferret header keeps Resume clear of Modes', () => {
  for (const ferret of FERRETS)
    for (const { width, scheme } of GRID)
      it(`${ferret} at ${width}px, ${scheme}`, async () => {
        const phone = width < 768;
        const context = await browser.newContext({
          viewport: { width, height: 844 },
          deviceScaleFactor: phone ? 2 : 1,
          hasTouch: phone,
          isMobile: phone,
          colorScheme: scheme,
        });
        try {
          const tab = await context.newPage();
          await tab.goto(`${origin}/d/ws/ferrets/${ferret}/chat?theme=studio-${scheme}`, { timeout: 120_000 });
          await tab.waitForSelector('[data-ferret-start]', { timeout: 60_000 });
          await tab.waitForSelector('[data-modes-trigger]', { timeout: 60_000 });
          await settled(tab);
          if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `${ferret}-${width}-${scheme}.png`) });
          const m = await tab.evaluate(() => {
            const rect = (selector: string) => {
              const box = (document.querySelector(selector) as HTMLElement).getBoundingClientRect();
              return { left: box.left, right: box.right };
            };
            const line = document.querySelector('.fy-slot[data-slot="ferret.toolbar"]') as HTMLElement;
            return {
              resume: rect('[data-ferret-start]'),
              modes: rect('[data-modes-trigger]'),
              lineClient: line.clientWidth,
              lineScroll: line.scrollWidth,
              pageClient: document.documentElement.clientWidth,
              pageScroll: document.documentElement.scrollWidth,
            };
          });
          expect(m.resume.right, 'Resume ends before Modes begins').toBeLessThanOrEqual(m.modes.left);
          expect(m.resume.left, 'Resume starts inside the window').toBeGreaterThanOrEqual(0);
          expect(m.lineScroll, 'the header line has nothing to scroll sideways').toBeLessThanOrEqual(m.lineClient + 1);
          expect(m.pageScroll, 'the page does not scroll sideways').toBeLessThanOrEqual(m.pageClient);
        } finally {
          await context.close();
        }
      });
});
