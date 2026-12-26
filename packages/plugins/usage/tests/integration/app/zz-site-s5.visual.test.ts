/** THROWAWAY (website pictures): segment 5 probe, every fold of every usage page, real pages, invented data. */
import { describe, it } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const OUT = process.env.FY_TRIAL_DIR ?? '/tmp/trial';
const scene = visualScene({ entry: 'fixtures/folds-scene.tsx', from: import.meta.dir });
const PAGES = ['time', 'calls', 'pack', 'context', 'insights'] as const;

describe('probe', () => {
  for (const [width, scheme] of [[390, 'light'], [1280, 'light']] as const)
    for (const name of PAGES)
      it(`${name} ${width}`, () =>
        scene.open({ width, height: 3200, scheme }, async (page, run) => {
          await mkdir(OUT, { recursive: true });
          await run.goto(`/?page=${name === 'calls' || name === 'pack' ? 'time' : name}&theme=studio-${scheme}`);
          if (name === 'calls' || name === 'pack') {
            await page.waitForSelector('[data-time-panel]');
            await page.getByRole('radio', { name: name === 'calls' ? 'Calls' : 'Pack' }).click();
          }
          await page.waitForSelector('[data-fold-controls]');
          await settled(page);
          await page.locator('[data-fold-open-all]').click();
          await settled(page);
          await page.waitForTimeout(800);
          const folds = await page.evaluate(() =>
            [...document.querySelectorAll<HTMLElement>('[data-fold]')].map(el => ({ id: el.getAttribute('data-fold') ?? '', h: Math.round(el.getBoundingClientRect().height), w: Math.round(el.getBoundingClientRect().width), top: Math.round(el.getBoundingClientRect().top) })),
          );
          console.log(`FOLDS ${name} ${width}: ${JSON.stringify(folds)}`);
          const main = page.locator('main');
          await writeFile(join(OUT, `p-${name}-${width}-whole.png`), await main.screenshot());
          for (const f of folds) {
            if (f.h < 40 || f.h > 3000) continue;
            await writeFile(join(OUT, `p-${name}-${width}-${f.id.replace(/[^a-z0-9]+/gi, '_')}.png`), await page.locator(`[data-fold="${f.id}"]`).first().screenshot());
          }
          console.log(`ERRORS ${name} ${width}: ${JSON.stringify(run.errors)}`);
        }));
});
