import { describe, expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/filter-scene.tsx', from: import.meta.dir, shots: 'NEEDS' });
describe('the switch Needs you', () => {
  for (const [width, scheme, theme] of [
    [390, 'light', 'studio-light'],
    [390, 'dark', 'studio-dark'],
    [320, 'light', 'studio-light'],
    [1280, 'light', 'studio-light'],
  ] as const)
    it(`${width} ${scheme}`, () =>
      scene.open({ width, scheme }, async (page, run) => {
        await run.goto(`/?theme=${theme}`);
        await page.waitForSelector('[role="switch"]');
        await settled(page);
        const facts = await page.evaluate(() => {
          const tile = document.querySelector('[role="switch"]') as HTMLElement;
          const words = [...tile.querySelectorAll('span')].find(s => s.textContent?.startsWith('A plan') && s.children.length === 0) as HTMLElement;
          return {
            sideways: document.documentElement.scrollWidth > window.innerWidth,
            tile: tile.getBoundingClientRect().height,
            words: words.getBoundingClientRect().height,
            clipped: words.scrollWidth > words.clientWidth + 1,
            text: words.textContent,
          };
        });
        console.log('FACTS', width, scheme, JSON.stringify(facts));
        await run.shot(page, `needs-${width}-${scheme}`);
        expect(facts.sideways).toBe(false);
        expect(facts.clipped).toBe(false);
        expect(run.errors).toEqual([]);
      }));
});
