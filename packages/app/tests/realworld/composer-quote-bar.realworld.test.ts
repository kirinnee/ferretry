/**
 * THE MESSAGE BOX WRITES MARKDOWN AS VERSION 4 DID, measured in a real browser over the real app (`fixtures/mobile-scene.tsx`, ferret "zoe").
 * In the default Markdown style the signs stay, faint, AND the look is there: a quote has its bar while its ">" is still written, a heading
 * is big while its "#" is still written. What is sent stays the typed text letter for letter. The new line is the key the box takes for it: Enter on
 * a touch phone (390), where Shift+Enter SENDS, and Shift+Enter on the big screen. Set FY_QUOTEBAR_SHOTS_DIR to keep pictures.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { settled, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(120_000);
const scene = visualScene({
  entry: new URL('../integration/fixtures/mobile-scene.tsx', import.meta.url).pathname,
  shots: 'QUOTEBAR',
});

const CELLS = [
  { name: '390', width: 390, height: 844, newline: 'Enter' },
  { name: '1280', width: 1280, height: 800, newline: 'Shift+Enter' },
] as const;

describe('the message box in Markdown style keeps the signs and draws the look (version 4)', () => {
  for (const cell of CELLS)
    it(`${cell.name}: a quote has its bar and its ">" , a heading is big and keeps its "#"`, () =>
      scene.open({ width: cell.width, height: cell.height, scheme: 'dark' }, async (page, run) => {
        await run.goto('/d/ws/ferrets/zoe/chat?theme=studio-dark&style=paint&palette=watercolour&mode=dark');
        await page.waitForSelector('[data-composer-send]', { timeout: 60_000 });
        await settled(page);
        const field = page.locator('.fy-composer-input-layer .fy-live-editor');
        await field.click();
        await page.keyboard.type('> a quoted line');
        await page.keyboard.press(cell.newline);
        await page.keyboard.press(cell.newline);
        await page.keyboard.type('# a big heading');
        await page.waitForSelector('.fy-composer-input-layer .fy-live-editor [data-block="quote"]', {
          timeout: 10_000,
        });
        await page.waitForSelector('.fy-composer-input-layer .fy-live-editor [data-block="h1"]', { timeout: 10_000 });
        await settled(page);
        await run.shot(page, `quote-${cell.name}`);

        const seen = await page.evaluate(() => {
          const editor = document.querySelector<HTMLElement>('.fy-composer-input-layer .fy-live-editor');
          const quote = editor?.querySelector<HTMLElement>('[data-block="quote"]');
          const head = editor?.querySelector<HTMLElement>('[data-block="h1"]');
          const sign = quote?.querySelector<HTMLElement>('[data-md-marker="quote"]');
          const body = quote;
          return {
            bar: quote === null || quote === undefined ? null : getComputedStyle(quote).borderLeftWidth,
            sign: sign?.textContent ?? null,
            signShown: sign === null || sign === undefined ? false : getComputedStyle(sign).display !== 'none',
            headSize: head === null || head === undefined ? 0 : Number.parseFloat(getComputedStyle(head).fontSize),
            baseSize: body === null || body === undefined ? 0 : Number.parseFloat(getComputedStyle(body).fontSize),
            headSign: head?.textContent?.startsWith('#') ?? false,
            lines: [...(editor?.querySelectorAll('[data-line]') ?? [])].map(line => line.textContent ?? ''),
          };
        });
        process.stdout.write(`QUOTEBAR ${cell.name}: ${JSON.stringify(seen)}\n`);
        expect(
          seen.bar,
          'the quote is drawn (a null is no quote: nothing was typed, or it was sent away)',
        ).not.toBeNull();
        expect(Number.parseFloat(seen.bar ?? '0'), 'the quote has its bar').toBeGreaterThan(0);
        expect(seen.sign, 'the ">" is still written').toContain('>');
        expect(seen.signShown, 'the ">" is still shown').toBe(true);
        expect(seen.headSign, 'the "#" is still written').toBe(true);
        expect(seen.headSize, 'the heading is big').toBeGreaterThan(seen.baseSize);
        expect(seen.lines, 'the typed text stands letter for letter, line by line').toEqual([
          '> a quoted line',
          '',
          '# a big heading',
        ]);
      }));
});
