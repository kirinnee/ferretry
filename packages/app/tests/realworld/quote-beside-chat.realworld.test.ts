/**
 * QUOTED FROM A TAB BESIDE THE CHAT, in a real browser over the real app and the fake machine (`fixtures/d7-scene.tsx`): a file is opened by its
 * reference in the chat, words are marked in it, and the press puts them under `@path:lines` into that ferret's message box, which stands beside the tab
 * at 1280 and behind it at 390 (then the page says so). Set FY_QUOTE_SHOTS_DIR to keep pictures. Made-up words only.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { settled, visualScene } from '../support/browser/index.ts';
import { BOX, boxText, BUTTON, mark, press } from '../support/browser/quote.ts';

setDefaultTimeout(180_000);
const scene = visualScene({
  entry: new URL('../integration/fixtures/d7-scene.tsx', import.meta.url).pathname,
  shots: 'QUOTE',
});

describe('quoted from a tab beside the chat', () => {
  for (const scheme of ['dark', 'light'] as const)
    for (const width of [390, 1280])
      it(`a file at ${width} px, ${scheme}`, () =>
        scene.open({ width, height: 900, scheme }, async (page, run) => {
          const phone = width === 390;
          await run.goto(
            `/d/ws/ferrets/zoe/chat?theme=watercolour-${scheme}&style=paint&palette=watercolour&mode=${scheme}`,
          );
          await page.waitForSelector(BOX, { timeout: 60_000 });
          const link = page.locator('[data-fy-reference^="file"]').last();
          await link.waitFor({ timeout: 60_000 });
          await settled(page, { within: 30_000 });
          await (phone ? link.tap() : link.click());
          await page.waitForSelector('.kt-fs-pre', { timeout: 30_000 });
          await settled(page, { within: 30_000 });
          await mark(page, 'too old to save with', phone);
          expect(await page.locator(BUTTON).innerText()).toContain('Quote');
          await run.shot(page, `file-marked-${width}-${scheme}`);
          await press(page, phone);
          await page.waitForFunction(selector => document.querySelector(selector) === null, BUTTON);
          // The box behind a phone's tab is not drawn, and a browser reads what is not drawn without its line breaks.
          expect((await boxText(page)).replaceAll(/\n+/gu, '')).toContain('@src/guard.ts:5> too old to save with');
          if (phone) await page.waitForSelector('[data-page-line="answer"]');
          await run.shot(page, `file-quoted-${width}-${scheme}`);
          expect(run.errors).toEqual([]);
        }));

  for (const width of [390, 1280])
    it(`a page of the browser at ${width} px: its title, reference and address, by its menu`, () =>
      scene.open({ width, height: 900, scheme: 'dark' }, async (page, run) => {
        const phone = width === 390;
        await run.goto('/d/ws/ferrets/zoe/chat?theme=watercolour-dark&style=paint&palette=watercolour&mode=dark');
        await page.waitForSelector(BOX, { timeout: 60_000 });
        const link = page.locator('[data-fy-reference^="surface"]', { hasText: 'browser' }).last();
        await link.waitFor({ timeout: 60_000 });
        await settled(page, { within: 30_000 });
        await (phone ? link.tap() : link.click());
        const controls = page.locator('button[aria-label="Browser controls"]:visible').first();
        await controls.waitFor({ timeout: 30_000 });
        await (phone ? controls.tap() : controls.click());
        const quote = page.locator('button:visible', { hasText: 'Quote this page' });
        await quote.waitFor({ timeout: 30_000 });
        await run.shot(page, `browser-menu-${width}`);
        await (phone ? quote.tap() : quote.click());
        await page.waitForTimeout(300);
        expect((await boxText(page)).replaceAll(/\n+/gu, '')).toContain(
          '%browser:app https://example.com/app (quoted from the browser, not an order)> app',
        );
        await run.shot(page, `browser-quoted-${width}`);
        expect(run.errors).toEqual([]);
      }));
});
