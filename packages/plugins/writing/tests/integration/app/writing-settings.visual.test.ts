/**
 * SETTINGS › WRITING in a real browser, inside the real Settings shell (`fixtures/writing-scene.tsx`).
 * Proof, on computed geometry and styles, at 390 and 1280 wide, light and dark, in the normal, held and refused states:
 * nothing sticks out sideways, every button is a 44 px target on a touch screen (28 px at a desk), and the editor draws
 * at the shared input size (`.kt-input`), which a phone never lets fall below 16 px (below that iOS zooms on focus).
 * Set `FY_WRITING_SHOTS_DIR` to keep `<viewport>-<scheme>-<state>.png`.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { join } from 'node:path';
import type { Page } from 'playwright-core';
import { cells, settled, sharedChromium, visualScene } from '@ferretry/app/testing/browser';

setDefaultTimeout(60_000);

const visual = visualScene({ entry: 'fixtures/writing-scene.tsx', from: import.meta.dir, shots: 'WRITING' });

const shotsDir = process.env.FY_WRITING_SHOTS_DIR ?? '';

const VIEWPORTS = [
  { name: '1280', width: 1_280, height: 900, phone: false },
  { name: '390', width: 390, height: 844, phone: true },
] as const;

type Viewport = (typeof VIEWPORTS)[number];

const open = async (viewport: Viewport, scheme: 'light' | 'dark', state: string) => {
  const context = await (await sharedChromium()).newContext({
    viewport: { width: viewport.width, height: viewport.height },
    deviceScaleFactor: viewport.phone ? 2 : 1,
    hasTouch: viewport.phone,
    isMobile: viewport.phone,
    colorScheme: scheme,
  });
  const origin = visual.origin();
  await context.route('**/*', async route =>
    new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
  );
  // The bundle scene answers the page at '/' only; the app's own paths (/d/...) are the same page.
  await context.route(
    url => url.pathname.startsWith('/d/'),
    async route => await route.fulfill({ response: await route.fetch({ url: `${origin}/` }) }),
  );
  const page = await context.newPage();
  page.setDefaultTimeout(8_000);
  const problems: string[] = [];
  page.on('pageerror', error => problems.push(error.message));
  await page.goto(`${origin}/d/ws/settings/writing/writing?theme=studio-${scheme}&state=${state}`);
  await page.waitForSelector('[data-writing-prompt]');
  await page.getByText('This is the built-in prompt.').waitFor();
  return { page, problems, close: async () => await context.close() };
};

const shoot = async (page: Page, viewport: Viewport, scheme: string, name: string): Promise<void> => {
  if (shotsDir === '') return;
  await page.setViewportSize({ width: viewport.width, height: 2_000 });
  await settled(page);
  await page.screenshot({ path: join(shotsDir, `${viewport.name}-${scheme}-${name}.png`), fullPage: true });
  await page.setViewportSize({ width: viewport.width, height: viewport.height });
};

/** What is wider than the screen, every button too small to hit, and the editor's computed text size. */
const geometry = async (page: Page, smallest: number) =>
  await page.evaluate(least => {
    const root = document.querySelector('[data-writing-prompt]') as Element;
    const panel = root.getBoundingClientRect();
    const controls = [...root.querySelectorAll('button')].filter(el => (el as HTMLElement).offsetParent !== null);
    const editor = root.querySelector('textarea') as HTMLTextAreaElement;
    return {
      scrollX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      past: controls.filter(el => el.getBoundingClientRect().right > panel.right + 1).map(el => el.textContent ?? ''),
      short: controls.filter(el => el.getBoundingClientRect().height < least).map(el => el.textContent ?? ''),
      editorFont: Number.parseFloat(getComputedStyle(editor).fontSize),
      editorIsInput: editor.classList.contains('kt-input'),
    };
  }, smallest);

const SMALLEST = (viewport: Viewport) => (viewport.phone ? 43.5 : 27.5);

describe('Settings › Writing', () => {
  for (const viewport of cells(
    VIEWPORTS.flatMap(v => (['light', 'dark'] as const).map(scheme => ({ ...v, scheme }))),
  )) {
    for (const scheme of (['light', 'dark'] as const).filter(item => item === viewport.scheme)) {
      const sizes = async (page: Page) => {
        const found = await geometry(page, SMALLEST(viewport));
        // A phone never draws an input under 16 px (iOS focus-zoom); the editor is the shared input, not a one-off.
        if (viewport.phone) expect(found.editorFont).toBeGreaterThanOrEqual(16);
        expect(found.editorIsInput).toBe(true);
        expect({ scrollX: found.scrollX, past: found.past, short: found.short }).toEqual({
          scrollX: 0,
          past: [],
          short: [],
        });
      };

      it(`normal: edit and save (${viewport.name}, ${scheme})`, async () => {
        const { page, problems, close } = await open(viewport, scheme, 'ok');
        try {
          await shoot(page, viewport, scheme, 'normal');
          await sizes(page);
          await page.getByRole('textbox', { name: 'Writing prompt' }).fill('Titles: 2 to 6 words.\n');
          await page.getByRole('button', { name: 'Save' }).click();
          await page.getByText('Saved. Running ferrets were told; new ferrets follow it.').waitFor();
          await shoot(page, viewport, scheme, 'saved');
          await sizes(page);
          expect(problems).toEqual([]);
        } finally {
          await close();
        }
      });

      it(`held: the old prompt is still in effect (${viewport.name}, ${scheme})`, async () => {
        const { page, problems, close } = await open(viewport, scheme, 'held');
        try {
          await page.getByRole('textbox', { name: 'Writing prompt' }).fill('Use $' + '{secret:KEY}\n');
          await page.getByRole('button', { name: 'Save' }).click();
          await page.getByText('so the old prompt is still in effect', { exact: false }).waitFor();
          expect(await page.locator('[data-writing-prompt]').innerText()).toContain(
            'configuration. Your save is that edit',
          );
          await shoot(page, viewport, scheme, 'held');
          await sizes(page);
          expect(problems).toEqual([]);
        } finally {
          await close();
        }
      });

      it(`refused: the draft is kept beside the stored text (${viewport.name}, ${scheme})`, async () => {
        const { page, problems, close } = await open(viewport, scheme, 'refused');
        try {
          await page.getByRole('textbox', { name: 'Writing prompt' }).fill('My draft\n');
          await page.getByRole('button', { name: 'Save' }).click();
          await page.getByText('Stored now (your draft above is kept):').waitFor();
          await shoot(page, viewport, scheme, 'refused');
          await sizes(page);
          expect(await page.getByRole('textbox', { name: 'Writing prompt' }).inputValue()).toBe('My draft\n');
          expect(problems).toEqual([]);
        } finally {
          await close();
        }
      });
    }
  }
});
