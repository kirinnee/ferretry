import { expect, it } from 'bun:test';
import { mkdirSync } from 'node:fs';
import { settled, visualScene } from '@ferretry/app/testing/browser';
const scene = visualScene({ entry: 'fixtures/kept-scene.tsx', from: import.meta.dir });
const OUT = process.env.PICS ?? '/tmp/pics';
mkdirSync(OUT, { recursive: true });
for (const width of [390, 1280])
  for (const scheme of ['light', 'dark'] as const)
    for (const state of ['waiting', 'failed'])
      it(`${width} ${scheme} ${state}`, () =>
        scene.open({ width, scheme }, async (page, run) => {
          await run.goto(`/?theme=studio-${scheme}&state=${state}`);
          await page.waitForSelector('[data-stale-mark]');
          if (state === 'failed') await page.waitForFunction(() => document.body.textContent?.includes('did not answer'));
          await settled(page);
          await page.screenshot({ path: `${OUT}/${width}-${scheme}-${state}.png` });
          expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
        }));
