import { describe, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';
const scene = visualScene({ entry: 'fixtures/express-scene.tsx', from: import.meta.dir, shots: 'EXPICS' });
describe('probe', () => {
  it('foot', () =>
    scene.open({ width: 1280, height: 720, mode: 'light' as const }, async (page, run) => {
      await page.setViewportSize({ width: 1280, height: 720 });
      await run.goto('/?theme=watercolour-light&case=foot');
      await page.waitForSelector('[data-scene-ready]');
      await page.waitForTimeout(900);
      await settled(page);
      const m = await page.evaluate(() => {
        const out: string[] = [];
        const pick = (sel: string) =>
          document.querySelectorAll(sel).forEach(e => {
            const r = e.getBoundingClientRect();
            const cs = getComputedStyle(e);
            out.push(`${sel} ${(e as HTMLElement).dataset?.expressGo ?? ''} top=${Math.round(r.top)} h=${Math.round(r.height)} bottom=${Math.round(r.bottom)} pad=${cs.paddingTop}/${cs.paddingBottom} gap=${cs.rowGap} mt=${cs.marginTop}`);
          });
        for (const s of ['.fy-spf__bar, [data-step-bar]', '.fy-spf__stage', '.fy-spf__page', '.fy-spf__head', '.fy-spf__line', '.fy-spf__main', '.fy-spf__body', '[data-express-installing]', '.fy-ex-choices', '.fy-ex-choices > *', '.fy-ex-choices button', '.fy-spf__footer']) pick(s);
        return out;
      });
      console.log('PROBE\n' + m.join('\n'));
    }));
});
