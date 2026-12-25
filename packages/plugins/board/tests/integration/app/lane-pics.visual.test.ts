import { expect, it } from 'bun:test';
import { mkdirSync } from 'node:fs';
import { settled, visualScene } from '@ferretry/app/testing/browser';
const scene = visualScene({ entry: 'fixtures/lane-scene.tsx', from: import.meta.dir });
const OUT = process.env.PICS ?? '/tmp/pics';
mkdirSync(OUT, { recursive: true });
for (const width of [390])
  for (const scheme of ['light', 'dark'] as const)
    for (const [name, query] of [['one', ''], ['two', '&two=1'], ['away', '&away=1&at=doing'], ['fail', '&away=1&fail=1']] as const)
      it(`${width} ${scheme} ${name}`, () =>
        scene.open({ width, scheme }, async (page, run) => {
          await run.goto(`/?theme=studio-${scheme}${query}`);
          await page.waitForSelector(width < 700 ? '[role="tablist"]' : '.fy-board__views');
          await settled(page);
          await page.screenshot({ path: `${OUT}/${width}-${scheme}-${name}.png` });
          expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
        }));
