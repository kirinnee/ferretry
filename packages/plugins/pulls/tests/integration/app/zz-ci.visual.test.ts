/** THROWAWAY (never merged): pictures of the project CI tab. FY_CI39_SHOTS_DIR keeps them. */
import { describe, it, setDefaultTimeout } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

setDefaultTimeout(120_000);
const scene = visualScene({ entry: 'fixtures/zz-ci-scene.tsx', from: import.meta.dir, shots: 'CI39' });
describe('ci tab walk', () => {
  for (const width of [390, 1280] as const)
    for (const mode of ['light', 'dark'] as const)
      it(`${width} ${mode}`, () =>
        scene.open({ width, height: width === 390 ? 844 : 800, scheme: mode }, async (page, run) => {
          await run.goto(`/?theme=studio-${mode}`);
          await page.waitForSelector('[data-project-runs]', { timeout: 30_000 });
          await settled(page);
          const read = await page.evaluate(() => {
            const sel = [...document.querySelectorAll<HTMLElement>('[data-project-runs] select, [data-project-runs] button[aria-haspopup], [data-project-runs] [role="combobox"]')];
            const top = document.querySelector('[data-project-runs]')?.getBoundingClientRect();
            return { menus: sel.map(s => { const r = s.getBoundingClientRect(); return `${s.tagName}:${Math.round(r.left)},${Math.round(r.top)},${Math.round(r.width)}x${Math.round(r.height)}`; }), box: top ? `${Math.round(top.width)}x${Math.round(top.height)}` : null, sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth };
          });
          process.stdout.write(`CI39 ${width} ${mode} ${JSON.stringify(read)}\n`);
          await run.shot(page, `ci-${width}-${mode}`, { fullPage: true });
          process.stdout.write(`CI39 errors ${JSON.stringify(run.errors)}\n`);
        }));
});
