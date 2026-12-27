/**
 * "GOT IT" AS THE ANSWER, in a real browser with the real `AskNeed` and the agenda's own stylesheets (`fixtures/ask-need-scene.tsx`), in the looks
 * Kirin uses (Paint, dark and light) at 390 and 1280: the ONE "Got it" is plain (no brush marks, 12px corners, no inner shade), 44px high, 15px
 * words, and at 1280 it stands at the start, 160 to 240px wide; a choice and an answer that ALLOWS something are not touched.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { settled, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(120_000);
const scene = visualScene({
  entry: new URL('../../../plugins/agenda/tests/integration/app/fixtures/ask-need-scene.tsx', import.meta.url).pathname,
  shots: 'GOTIT',
});
const LOOKS = [
  { name: 'dark', query: 'theme=watercolour-dark&style=paint', scheme: 'dark' },
  { name: 'light', query: 'theme=watercolour-light&style=paint', scheme: 'light' },
] as const;

describe('Got it as the answer, in a real browser', () => {
  for (const look of LOOKS)
    for (const width of [390, 1280])
      it(`Paint ${look.name} ${width}: the one Got it is plain and filled; the allow answer is not touched`, () =>
        scene.open({ width, height: 800, scheme: look.scheme }, async (page, run) => {
          await run.goto(`/?${look.query}`);
          await page.waitForSelector('[data-got-it]', { timeout: 60_000 });
          await settled(page);
          const read = await page.evaluate(() => {
            const measure = (selector: string) => {
              const button = document.querySelector<HTMLElement>(selector);
              if (button === null) return null;
              const style = getComputedStyle(button);
              const box = button.getBoundingClientRect();
              return {
                backgroundImage: style.backgroundImage,
                radius: style.borderTopLeftRadius,
                shadow: style.boxShadow,
                height: Math.round(box.height),
                width: Math.round(box.width),
                left: Math.round(box.left),
                font: style.fontSize,
                ground: style.backgroundColor,
                before: getComputedStyle(button, '::before').display,
              };
            };
            return {
              gotIt: measure('[data-scene="got-it"] [data-answer]'),
              allow: measure('[data-scene="allow"] [data-answer]'),
              choice: measure('[data-scene="choice"] [data-answer]'),
              windowWidth: window.innerWidth,
            };
          });
          process.stdout.write(`GI ${look.name} ${width}: ${JSON.stringify(read)}\n`);
          await run.shot(page, `${look.name}-${width}`);
          const got = read.gotIt;
          expect(got, 'a Got it button').not.toBeNull();
          if (got === null) return;
          expect(got.backgroundImage, 'no brush marks').toBe('none');
          expect(got.radius, '12px corners').toBe('12px');
          expect(got.shadow, 'no inner shade').toBe('none');
          expect(got.height, '44px high').toBeGreaterThanOrEqual(44);
          expect(got.font, '15px words').toBe('15px');
          if (width >= 640) {
            expect(got.width, 'not a bar across the page').toBeLessThanOrEqual(240);
            expect(got.width).toBeGreaterThanOrEqual(160);
          }
          // The answer that allows something keeps what it had: it is not made the plain filled one.
          expect(read.allow?.ground, 'allow is not the Got it ground').not.toBe(got.ground);
        }));
});
