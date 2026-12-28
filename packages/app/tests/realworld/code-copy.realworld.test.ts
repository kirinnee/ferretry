/**
 * COPY ON A BLOCK OF CODE, in a real browser over the real app and the fake machine (`fixtures/mobile-scene.tsx?code=1`), in the chat and on a topic's page:
 * at 390 the button always shows and is 44 px to touch; at 1280 it shows while the block is pointed at or it has the focus; it copies the text exactly.
 * Set FY_CODE_SHOTS_DIR to keep pictures. Made-up words only.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { settled, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(180_000);
const scene = visualScene({
  entry: new URL('../integration/fixtures/mobile-scene.tsx', import.meta.url).pathname,
  shots: 'CODE',
});

/** Durian's own sheet, which only the Vite build makes: with it the block looks as it does in the app. It goes FIRST, as there. */
const durianCss = async (): Promise<string> => {
  const plugin = createRequire(new URL('../../../plugins/conversation/package.json', import.meta.url));
  const root = dirname(plugin.resolve('durian-hypermedia/package.json'));
  const { buildCss } = (await import(join(root, 'scripts/build-css.ts'))) as { buildCss: () => string };
  return buildCss();
};

const CODE =
  'export const expired = (savedAt: number, now: number): boolean =>\n  now - savedAt > EIGHT_HOURS_IN_MILLISECONDS; // both in ms';
const PLACES = [
  { name: 'chat', path: '/d/ws/ferrets/zoe/chat?code=1&' },
  { name: 'topic', path: '/d/ws/topic/A7?topic=1&code=1&tab=page:status&' },
] as const;

describe('Copy on a block of code', () => {
  for (const scheme of ['dark', 'light'] as const)
    for (const width of [390, 1280])
      for (const place of PLACES)
        it(`${place.name} at ${width} px, ${scheme}`, () =>
          scene.open(
            { width, height: 900, scheme },
            async (page, run) => {
              const phone = width === 390;
              await run.goto(`${place.path}theme=watercolour-${scheme}&style=paint&palette=watercolour&mode=${scheme}`);
              const button = page.locator('.code-block > .fy-code-copy');
              await button.waitFor({ state: 'attached', timeout: 60_000 });
              await page.evaluate(
                css => {
                  const sheet = document.createElement('style');
                  sheet.textContent = css;
                  document.head.prepend(sheet);
                },
                await durianCss(),
              );
              await button.scrollIntoViewIfNeeded();
              await settled(page, { within: 30_000 });
              const shows = () => button.evaluate(node => Number(getComputedStyle(node).opacity));
              expect(await shows()).toBe(phone ? 1 : 0);
              await run.shot(page, `${place.name}-rest-${width}-${scheme}`);
              const { box, label, block } = await button.evaluate(node => {
                const rect = (each: Element | null | undefined) => each?.getBoundingClientRect().toJSON() as DOMRect;
                const parent = node.parentElement;
                return { box: rect(node), label: rect(parent?.querySelector('.code-lang')), block: rect(parent) };
              });
              expect(box.right, 'in the corner').toBeLessThanOrEqual(block.right);
              expect(block.right - box.right).toBeLessThan(16);
              expect(box.top - block.top).toBeLessThan(16);
              expect(label.right, "the language's name stands before the button").toBeLessThanOrEqual(box.left + 14);
              if (phone) {
                expect(box.width).toBeGreaterThanOrEqual(44);
                expect(box.height).toBeGreaterThanOrEqual(44);
                const clear = await button.evaluate(node => {
                  const code = node.parentElement?.querySelector('pre');
                  if (code == null) return false;
                  code.scrollLeft = code.scrollWidth;
                  const words = document.createRange();
                  words.selectNodeContents(code.querySelector('code') ?? code);
                  const ends = [...words.getClientRects()].filter(line => line.width > 0).map(line => line.right);
                  const free = code.querySelector('code')?.lastChild === null || code.scrollLeft > 0;
                  const text = [...(code.querySelector('code')?.childNodes ?? [])].map(child => {
                    const part = document.createRange();
                    part.selectNodeContents(child);
                    return part.getBoundingClientRect().right;
                  });
                  code.scrollLeft = 0;
                  return free && ends.length > 0 && Math.max(...text) <= node.getBoundingClientRect().left + 1;
                });
                expect(clear, 'the longest line can be scrolled out from under the button').toBe(true);
                await button.tap();
              } else {
                await button.focus();
                await page.keyboard.press('Shift+Tab');
                await page.keyboard.press('Tab');
                await expectSoon(shows, 1);
                await button.evaluate(node => (node as HTMLElement).blur());
                await page.locator('.code-block').hover();
                await expectSoon(shows, 1);
                await run.shot(page, `${place.name}-pointed-${width}-${scheme}`);
                await button.click();
              }
              await page.waitForSelector('.fy-code-copy[data-code-copy="copied"]');
              await run.shot(page, `${place.name}-copied-${width}-${scheme}`);
              expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(CODE);
              expect(run.errors).toEqual([]);
            },
            { context: { permissions: ['clipboard-read', 'clipboard-write'] } },
          ));
});

const expectSoon = async (read: () => Promise<number>, wanted: number): Promise<void> => {
  const end = Date.now() + 5_000;
  while ((await read()) !== wanted && Date.now() < end) await new Promise(done => setTimeout(done, 50));
  expect(await read()).toBe(wanted);
};
