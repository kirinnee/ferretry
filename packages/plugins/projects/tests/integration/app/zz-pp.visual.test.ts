/** THROWAWAY: the project page's head at 390 / 1280, light and dark. FY_PP_SHOTS_DIR */
import { describe, it, setDefaultTimeout } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

setDefaultTimeout(120_000);
const scene = visualScene({ entry: 'fixtures/project-page-scene.tsx', from: import.meta.dir, shots: 'PP' });
describe('pp', () => {
  for (const [w, h] of [[390, 844], [344, 800], [1280, 800]] as const)
    for (const mode of ['light', 'dark'] as const)
      for (const q of ['tab=board', 'tab=ci&needs=failed']) 
        it(`${w} ${mode} ${q}`, () =>
          scene.open({ width: w, height: h, scheme: mode }, async (page, run) => {
            await run.goto(`/?theme=studio-${mode}&${q}`);
            await page.waitForSelector('[data-project-head]', { timeout: 30_000 });
            await settled(page);
            const r = await page.evaluate(() => [...document.querySelectorAll('[data-project-head] button, [data-project-head] [role=tab]')].map(b => { const x = b.getBoundingClientRect(); return `${(b.getAttribute('aria-label') ?? b.textContent ?? '').trim().slice(0, 18)}@${Math.round(x.left)},${Math.round(x.top)} ${Math.round(x.width)}x${Math.round(x.height)}`; }));
            process.stdout.write(`PP ${w} ${mode} ${q} ${JSON.stringify(r)}\n`);
            await run.shot(page, `pp-${w}-${mode}-${q.slice(0, 7)}`);
          }));
});
