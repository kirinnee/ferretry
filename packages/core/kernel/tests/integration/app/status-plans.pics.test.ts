/** Throwaway pictures of StatusPlans (not for a feature branch). */
import { describe, expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/status-plans-scene.tsx', from: import.meta.dir });
const dir = process.env.FY_PICS_DIR ?? '/tmp/stpics';
const tag = process.env.FY_PICS_TAG ?? 'x';

describe('Status plans pictures', () => {
  for (const width of [390, 1280] as const)
    for (const scheme of ['dark', 'light'] as const)
      for (const view of ['weighed', 'weighed-open', 'unknown'] as const)
        it(`${width} ${scheme} ${view}`, () =>
          scene.open({ width, scheme }, async (page, run) => {
            await run.goto(`/?theme=studio-${scheme}&view=${view === 'unknown' ? 'unknown' : 'weighed'}`);
            await page.waitForSelector('[data-scene-ready] *');
            if (view === 'weighed-open') await page.click('[data-status-info]');
            await settled(page);
            const geo = await page.evaluate(() => {
              const li = document.querySelector('.fy-status__plan') as HTMLElement;
              const box = (sel: string) => {
                const el = li.querySelector(sel) as HTMLElement | null;
                if (el === null) return null;
                const r = el.getBoundingClientRect();
                return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
              };
              return {
                name: box('.fy-status__plan-name'),
                track: box('.fy-status__track'),
                num: box('.fy-status__plan-num'),
                how: box('.fy-status__plan-how'),
                info: box('[data-status-info]'),
              };
            });
            console.log(`GEO ${tag} ${width} ${scheme} ${view} ${JSON.stringify(geo)}`);
            await page.screenshot({ path: `${dir}/${tag}-${width}-${scheme}-${view}.png`, fullPage: true });
            expect(run.errors).toEqual([]);
          }));
});
