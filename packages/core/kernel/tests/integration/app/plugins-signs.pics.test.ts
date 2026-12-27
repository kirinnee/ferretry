/** Throwaway: pictures of the Plugins page with signs (not for the feature branch). */
import { describe, expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/plugins-scene.tsx', from: import.meta.dir });
const dir = process.env.FY_PICS_DIR ?? '/tmp/pl1pics';

describe('Plugins page signs, pictures', () => {
  for (const width of [390, 1280] as const)
    for (const scheme of ['light', 'dark'] as const)
      it(`${width} ${scheme}`, () =>
        scene.open({ width, scheme }, async (page, run) => {
          await run.goto(`/?theme=studio-${scheme}&view=signs`);
          await page.waitForSelector('[data-scene-ready] *');
          await settled(page);
          const facts = await page.evaluate(() => ({
            tiles: [...document.querySelectorAll<HTMLElement>('[data-plugin-sign]')].map(t => ({
              kind: t.dataset.pluginSign,
              w: Math.round(t.getBoundingClientRect().width),
              h: Math.round(t.getBoundingClientRect().height),
              text: t.textContent,
            })),
            overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          }));
          console.log(`SIGNS ${width} ${scheme} ${JSON.stringify(facts)}`);
          await page.screenshot({ path: `${dir}/plugins-${width}-${scheme}.png`, fullPage: true });
          expect(facts.overflow).toBeLessThanOrEqual(0);
          expect(run.errors).toEqual([]);
        }));
});
