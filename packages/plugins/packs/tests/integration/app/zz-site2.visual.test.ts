/** THROWAWAY (never merged): website segment 2 pictures: real app pieces over made-up data, 390 and 1280, light and dark, at 2x. */
import { describe, expect, it } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const OUT = process.env.FY_SITE2_DIR ?? '/tmp/site2';
const scene = visualScene({ entry: 'fixtures/zz-site2-scene.tsx', from: import.meta.dir, shots: 'SITE2', context: { deviceScaleFactor: 2 } });

const PIECES = [
  { piece: 'prompt', name: 'pack-model-prompt', wait: 'claude-opus-5-5', sel: '[data-shot="pack-model-prompt"]' },
  { piece: 'choice', name: 'pack-model-choice', wait: 'Who picks the model', sel: '[data-pack-settings] > :nth-child(2)' },
  { piece: 'move', name: 'login-switch-move', wait: 'Move the ferret to another login', sel: '[data-shot="login-switch-move"]' },
  { piece: 'warden', name: 'warden-overview', wait: 'Kai', sel: '[data-shot="warden-overview"]' },
  { piece: 'system', name: 'limits-system', wait: 'nora', sel: '[data-shot="limits-system"]' },
  { piece: 'budgets', name: 'limits-budgets', wait: 'Nova', sel: '[data-shot="limits-budgets"]' },
] as const;

describe('website segment 2, real pieces', () => {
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
            const info = await page.evaluate(() => ({ sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth }));
            const box = await target.boundingBox();
            console.log(`SHOT ${p.name}-${width}-${scheme} box ${JSON.stringify(box)} sideways ${info.sideways} errors ${run.errors.length}`);
            await target.screenshot({ path: join(OUT, `${p.name}-${width}-${scheme}.png`) });
            expect(run.errors).toEqual([]);
          }));
});
