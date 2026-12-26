/** THROWAWAY (never merged): website segment 2 pictures of real app pieces, made-up data, 390/1280, light/dark, 2x. */
import { describe, expect, it } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const OUT = process.env.FY_SITE2_DIR ?? '/tmp/site2';
const scene = visualScene({ entry: 'fixtures/zz-s2-move.tsx', from: import.meta.dir, shots: 'SITE2', context: { deviceScaleFactor: 2 } });
const PIECES: readonly { piece: string; name: string; wait: string; sel: string }[] = [{ piece: 'x', name: 'login-switch-move', wait: 'Move the ferret to another login', sel: '[data-shot="login-switch-move"]' }];

describe('site2 move', () => {
  for (const p of PIECES)
    for (const width of [390, 1280] as const)
      for (const scheme of ['light', 'dark'] as const)
        it(`${p.name} ${width} ${scheme}`, () =>
          scene.open({ width, scheme }, async (page, run) => {
            await mkdir(OUT, { recursive: true });
            await run.goto(`/?piece=${p.piece}&theme=studio-${scheme}`);
            await page.waitForSelector(p.sel, { timeout: 30_000 });
            await page.getByText(p.wait, { exact: false }).first().waitFor({ timeout: 30_000 });
            await settled(page, { within: 20_000 });
            await page.waitForTimeout(600);
            const target = page.locator(p.sel).first();
            const sideways = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
            console.log(`SHOT ${p.name}-${width}-${scheme} box ${JSON.stringify(await target.boundingBox())} sideways ${sideways} errors ${run.errors.length}`);
            await target.screenshot({ path: join(OUT, `${p.name}-${width}-${scheme}.png`) });
            expect(run.errors).toEqual([]);
          }));
});
