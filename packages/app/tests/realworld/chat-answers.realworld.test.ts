/**
 * THE ANSWERS ON THE CHAT'S MESSAGE BOX, in a real browser over the real app and the fake machine (`fixtures/mobile-scene.tsx?asks=1&cards=tonight`):
 * they stand right over the box, as wide as it and high enough for a finger; one press answers; the caret and the words in the box stay. At 390 with
 * the height a phone has left over its keyboard, and at 1280, in Paint, dark and light. Set FY_CHATANSWERS_SHOTS_DIR to keep pictures. Made-up words only.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import type { Page } from 'playwright-core';
import { settled, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(120_000);
const scene = visualScene({
  entry: new URL('../integration/fixtures/mobile-scene.tsx', import.meta.url).pathname,
  shots: 'CHATANSWERS',
});
const SIZES = [
  { width: 390, height: 480 },
  { width: 1280, height: 800 },
] as const;
const WORDS = 'And please water the tomatoes';

const measure = (page: Page) =>
  page.evaluate(() => {
    const rect = (element: Element | null) => {
      const { left, right, top, bottom, width, height } = (element as Element).getBoundingClientRect();
      return { left, right, top, bottom, width, height };
    };
    const title = document.querySelector('.fy-chat-answers__title') as HTMLElement;
    return {
      title: rect(title),
      titleLine: Number.parseFloat(getComputedStyle(title).fontSize) * 2,
      buttons: [...document.querySelectorAll('[data-chat-answers] [data-answer]')].map(rect),
      box: rect(document.querySelector('.fy-composer')),
      screen: { width: window.innerWidth, height: window.innerHeight, scrolls: document.documentElement.scrollWidth },
    };
  });
// The box is the live editor, or the plain text field where that one is not drawn.
const field = (page: Page) => page.locator('.fy-composer-input-layer :is(textarea, .fy-live-editor)').first();
const words = (page: Page): Promise<string> =>
  field(page).evaluate(each =>
    (each instanceof HTMLTextAreaElement ? each.value : (each as HTMLElement).innerText).trim(),
  );
const open = async (page: Page, run: { goto: (path: string) => Promise<void> }, kind: string, scheme: string) => {
  await run.goto(
    `/d/ws/ferrets/zoe/chat?asks=1&cards=${kind}&theme=studio-${scheme}&style=paint&palette=watercolour&mode=${scheme}`,
  );
  await page.waitForSelector('[data-chat-answers] [data-answer]', { timeout: 60_000 });
  await page.waitForSelector('[data-chat-answers] [data-fresh]', { state: 'detached' });
  await settled(page, { within: 30_000 });
};

describe('the answers on the chat’s message box', () => {
  for (const scheme of ['dark', 'light'] as const)
    for (const size of SIZES)
      it(`${size.width} px, ${scheme}: on the box, and one press answers while the words and the caret stay`, () =>
        scene.open({ ...size, scheme }, async (page, run) => {
          const name = `${size.width}-${scheme}`;
          await open(page, run, 'tonight', scheme);
          await run.shot(page, `${name}-0-empty`);
          await field(page).click();
          await page.keyboard.type(WORDS);
          await page.waitForSelector('[data-box-stays="words"]');
          await run.shot(page, `${name}-1-words`);
          const at = await measure(page);
          expect(at.buttons).toHaveLength(2);
          for (const button of at.buttons) {
            expect(button.height, 'a finger’s height').toBeGreaterThanOrEqual(43.5);
            expect(button.width, 'equal parts').toBeCloseTo(at.buttons[0]?.width ?? 0, 0);
            expect(button.top, 'under the question').toBeGreaterThanOrEqual(at.title.bottom);
            expect(at.box.top - button.bottom, 'right on the box, and clear of it').toBeGreaterThanOrEqual(7);
            expect(at.box.top - button.bottom).toBeLessThanOrEqual(16);
          }
          expect(at.buttons[0]?.left, 'the box’s left edge').toBeCloseTo(at.box.left, 0);
          expect(at.buttons[1]?.right, 'the box’s right edge').toBeCloseTo(at.box.right, 0);
          expect(at.title.height, 'the question is one line').toBeLessThan(at.titleLine);
          expect(at.box.bottom, 'the box is whole on the screen').toBeLessThanOrEqual(at.screen.height);
          expect(at.screen.scrolls, 'nothing runs out to the side').toBeLessThanOrEqual(at.screen.width);
          await page.locator('[data-answer="choice-0"]').click();
          await page.waitForSelector('[data-chat-answers]', { state: 'detached' });
          expect(await words(page), 'the words stay').toBe(WORDS);
          expect(await field(page).evaluate(each => each.contains(document.activeElement)), 'and the caret').toBe(true);
          await settled(page, { within: 30_000 });
          await run.shot(page, `${name}-2-answered`);
          expect(new URL(page.url()).pathname, 'nothing was opened').toMatch(/\/ferrets\/zoe\/chat$/u);
          expect(run.errors).toEqual([]);
        }));

  it('390 px: long answers stand under each other, and the box stays whole on the screen', () =>
    scene.open({ ...SIZES[0], scheme: 'dark' }, async (page, run) => {
      await open(page, run, 'tonight-long', 'dark');
      await run.shot(page, '390-dark-3-long');
      const at = await measure(page);
      expect(at.buttons).toHaveLength(3);
      expect(at.buttons[1]?.top ?? 0).toBeGreaterThan(at.buttons[0]?.bottom ?? 0);
      expect(at.box.bottom).toBeLessThanOrEqual(at.screen.height);
      expect(at.title.top, 'the question is on the screen').toBeGreaterThanOrEqual(0);
      expect(
        await page.locator('[data-chat-answers-details]').innerText(),
        'one of them is explained in the item',
      ).toBe('Details');
    }));

  it('390 px, refused: the buttons are back under the reason, and the words are where they were', () =>
    scene.open({ ...SIZES[0], scheme: 'light' }, async (page, run) => {
      await open(page, run, 'tonight-refused', 'light');
      await field(page).click();
      await page.keyboard.type(WORDS);
      await page.locator('[data-answer="choice-1"]').click();
      await page.waitForSelector('[data-chat-answers-refused]');
      await page.waitForSelector('[data-chat-answers] [data-answer]');
      await settled(page, { within: 30_000 });
      await run.shot(page, '390-light-4-refused');
      expect(await page.locator('[data-chat-answers-refused] span').innerText()).toContain('was not taken');
      expect(await page.locator('[data-chat-answers] [data-answer]:not(:disabled)').count()).toBe(2);
      expect(await words(page)).toBe(WORDS);
    }));

  for (const [height, kind, typed] of [
    [480, 'tonight-long', ''],
    [
      420,
      'tonight',
      `${WORDS}, and the beans, and the peas behind the shed, and then close the door of the invented greenhouse`,
    ],
  ] as const)
    it(`390 x ${height}, ${kind}, a file in the box: Send stays on the screen, the answers fold and come back`, () =>
      scene.open({ width: 390, height, scheme: 'dark' }, async (page, run) => {
        await open(page, run, kind, 'dark');
        const folded = page.locator('.fy-chat-answers__part[data-folded]');
        expect(await folded.count(), 'an empty box and the answers fit').toBe(0);
        await page
          .locator('.fy-composer input[type="file"]')
          .first()
          .setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('made-up notes') });
        await field(page).click();
        await page.keyboard.type(typed);
        await folded.waitFor({ state: 'attached' });
        await settled(page, { within: 30_000 });
        await run.shot(page, `390-dark-5-file-${height}`);
        const send = await page.locator('[data-composer-send]').boundingBox();
        expect((send?.y ?? height) + (send?.height ?? 0), 'Send is whole on the screen').toBeLessThanOrEqual(height);
        expect(await page.locator('[data-chat-answers] [data-answer]').first().isVisible()).toBe(false);
        expect(await page.locator('[data-chat-answers-details]').innerText()).toBe('Answer');
        // The keyboard closes: there is room for both.
        await page.setViewportSize({ width: 390, height: 844 });
        await folded.waitFor({ state: 'detached' });
        expect(await page.locator('[data-chat-answers] [data-answer]').first().isVisible()).toBe(true);
      }));

  for (const width of [390, 360] as const)
    it(`${String(width)} px, two files with short names: each chip is as wide as its words need, 230 to 320, and none is cut`, () =>
      scene.open({ width, height: 844, scheme: 'dark' }, async (page, run) => {
        await open(page, run, 'tonight', 'dark');
        await page
          .locator('.fy-composer input[type="file"]')
          .first()
          .setInputFiles({ name: 'a.txt', mimeType: 'text/plain', buffer: Buffer.from('made-up') });
        await page
          .locator('.fy-composer input[type="file"]')
          .first()
          .setInputFiles({ name: 'b.txt', mimeType: 'text/plain', buffer: Buffer.from('made-up too') });
        const chips = page.locator('form.fy-composer ul > li');
        await chips.nth(1).waitFor({ state: 'attached' });
        await settled(page, { within: 30_000 });
        const widths = await chips.evaluateAll(each => each.map(chip => chip.getBoundingClientRect().width));
        expect(widths, 'both files have a chip').toHaveLength(2);
        for (const each of widths) {
          expect(each, 'at least as wide as on a short name before').toBeGreaterThanOrEqual(229.5);
          expect(each, 'never wider than 320, nor than the screen less its margins').toBeLessThanOrEqual(
            Math.min(320, width - 32) + 0.5,
          );
        }
        // A short name does not take the whole 320: that is what keeps the second one near.
        expect(Math.min(...widths), 'a short name is not stretched to the most').toBeLessThan(320 - 1);
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
          'no sideways scroll',
        ).toBe(true);
      }));

  it('Agenda switched off while the page is open: the answers go, and the box stays', () =>
    scene.open({ ...SIZES[0], scheme: 'dark' }, async (page, run) => {
      await open(page, run, 'tonight', 'dark');
      await page.evaluate(() => (window as unknown as { __switchAgenda: (on: boolean) => void }).__switchAgenda(false));
      await page.waitForSelector('[data-chat-answers]', { state: 'detached' });
      await settled(page, { within: 30_000 });
      expect(await field(page).isVisible()).toBe(true);
      expect(await page.locator('[data-dock-place="chat-answers"]').innerHTML(), 'its place is empty').toBe('');
    }));
});
