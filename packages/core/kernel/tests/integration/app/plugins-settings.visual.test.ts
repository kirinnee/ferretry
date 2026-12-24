/** Settings › Plugins on a phone, the approve path: turning off a plugin others need asks first, in words, with a Cancel and a confirm a thumb can hit. */
import { describe, expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/plugins-scene.tsx', from: import.meta.dir });

describe('Settings › Plugins (phone)', () => {
  it('asks before turning off a plugin another one needs, and its buttons are real touch targets', () =>
    scene.open({ width: 390, scheme: 'light' }, async (page, run) => {
      await run.goto('/?theme=studio-light&view=confirm');
      await page.waitForSelector('[data-scene-ready] *');
      await settled(page);
      const text = (await page.evaluate(() => document.body.innerText)).toLowerCase();
      for (const word of ['Turn off Voice and Speaker?', 'Turning it off turns Speaker off too.', 'Cancel'])
        expect(text, `the confirm step says "${word}"`).toContain(word.toLowerCase());
      const buttons = await page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>('[data-scene-ready] button')]
          .filter(button => /^(cancel|turn off)/i.test(button.textContent?.trim() ?? ''))
          .map(button => {
            const box = button.getBoundingClientRect();
            return {
              label: button.textContent?.trim(),
              height: box.height,
              inside: box.left >= 0 && box.right <= window.innerWidth,
            };
          }),
      );
      expect(buttons.length, 'a Cancel and a confirm').toBeGreaterThanOrEqual(2);
      for (const button of buttons) {
        expect(button.height, `${button.label} is a touch target`).toBeGreaterThanOrEqual(44);
        expect(button.inside, `${button.label} is inside the window`).toBe(true);
      }
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
      ).toBeLessThanOrEqual(0);
      expect(run.errors).toEqual([]);
    }));

  it('shows a held change with all that waits, who made it and a Confirm a thumb can hit, inside the window', () =>
    scene.open({ width: 390, scheme: 'light' }, async (page, run) => {
      await run.goto('/?theme=studio-light&view=held');
      await page.waitForSelector('[data-plugins-held] button');
      await settled(page);
      const panel = await page.evaluate(() => {
        const held = document.querySelector<HTMLElement>('[data-plugins-held]');
        const button = held?.querySelector('button')?.getBoundingClientRect();
        return {
          text: held?.innerText ?? '',
          height: button?.height ?? 0,
          inside: button !== undefined && button.left >= 0 && button.right <= window.innerWidth,
          sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        };
      });
      for (const word of ['turns work on', 'turns voice on', 'an earlier change whose maker is not known'])
        expect(panel.text, `the panel says "${word}"`).toContain(word);
      expect(panel.height).toBeGreaterThanOrEqual(44);
      expect(panel.inside).toBe(true);
      expect(panel.sideways).toBeLessThanOrEqual(0);
      expect(run.errors).toEqual([]);
    }));
});
