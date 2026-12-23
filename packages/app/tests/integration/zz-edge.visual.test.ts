import { it, setDefaultTimeout } from 'bun:test';
import { settled, sharedChromium, visualScene } from '../support/browser/index.ts';
setDefaultTimeout(600_000);
const host = visualScene({ entry: new URL('./fixtures/zz-paint-scene.tsx', import.meta.url).pathname });
const PALETTES = [
  'afterglow',
  'aurora',
  'briefing',
  'contrast',
  'geist',
  'hacker',
  'mesh',
  'mission',
  'neo',
  'studio',
  'vaporwave',
  'vintage',
  'watercolour',
];
const INKS = [42, 50, 55, 60, 65, 70];
it('composer rest edge against paper and page', async () => {
  const browser = await sharedChromium();
  for (const mode of ['light', 'dark'] as const) {
    const ctx = await browser.newContext({
      viewport: { width: 1280, height: 844 },
      deviceScaleFactor: 1,
      colorScheme: mode,
    });
    const tab = await ctx.newPage();
    await tab.goto(`${host.origin()}/d/ws/ferrets/mika/chat?style=paint&palette=watercolour&mode=${mode}`);
    await tab.waitForSelector('.fy-composer-row');
    await settled(tab, { within: 30_000 });
    await tab.addStyleTag({ content: '*{transition:none!important;animation:none!important}' });
    await tab.evaluate(() => {
      const s = document.createElement('style');
      s.id = 'ink';
      document.head.append(s);
      (document.activeElement as HTMLElement | null)?.blur();
    });
    for (const palette of PALETTES) {
      await tab.evaluate(p => {
        document.documentElement.dataset.palette = p;
      }, palette);
      for (const ink of INKS) {
        await tab.evaluate(i => {
          (document.getElementById('ink') as HTMLStyleElement).textContent =
            `.fy-composer-row{--pp-ink: color-mix(in srgb, var(--accent) ${i}%, var(--surface))!important}`;
        }, ink);
        await tab.evaluate(() => new Promise<void>(d => requestAnimationFrame(() => requestAnimationFrame(() => d()))));
        const box = await tab.evaluate(() => {
          const r = document.querySelector('.fy-composer-row')!.getBoundingClientRect();
          return { x: r.x, y: r.y, w: r.width, h: r.height };
        });
        const clip = {
          x: Math.round(box.x),
          y: Math.round(box.y) - 8,
          width: Math.round(box.w),
          height: Math.round(box.h) + 16,
        };
        const png = (await tab.screenshot({ clip, type: 'png' })).toString('base64');
        const res = await tab.evaluate(
          async ({ png, h }) => {
            const i = new Image();
            i.src = `data:image/png;base64,${png}`;
            await i.decode();
            const cv = document.createElement('canvas');
            cv.width = i.width;
            cv.height = i.height;
            const x = cv.getContext('2d') as CanvasRenderingContext2D;
            x.drawImage(i, 0, 0);
            const px = (xx: number, y: number) => x.getImageData(xx, y, 1, 1).data;
            const lum = (c: ArrayLike<number>) => {
              const f = (v: number) => {
                const s = v / 255;
                return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
              };
              return 0.2126 * f(c[0] as number) + 0.7152 * f(c[1] as number) + 0.0722 * f(c[2] as number);
            };
            const ratio = (a: number, b: number) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
            const W = i.width;
            const x0 = Math.round(W * 0.2),
              x1 = Math.round(W * 0.8);
            const band = (yTop: number, yBot: number, x2a: number, x2b: number) => {
              let r = 0,
                g = 0,
                b = 0,
                n = 0;
              for (let yy = yTop; yy < yBot; yy += 1)
                for (let xx = x2a; xx < x2b; xx += 1) {
                  const d = px(xx, yy);
                  r += d[0] as number;
                  g += d[1] as number;
                  b += d[2] as number;
                  n += 1;
                }
              return [r / n, g / n, b / n];
            };
            // box top edge at y=8 (clip started 8px above), 3px wide; paper 6px inside; page 4px above
            const edgeTop = band(8, 11, x0, x1),
              edgeBot = band(8 + h - 3, 8 + h, x0, x1);
            const paper = band(8 + 6, 8 + 8, x0, x1),
              paperB = band(8 + h - 8, 8 + h - 6, x0, x1);
            const pageT = band(2, 5, x0, x1),
              pageB = band(8 + h + 3, 8 + h + 6, x0, x1);
            // darkest window of 40px along the top edge
            let worstWin = 99;
            for (let xs = x0; xs + 40 <= x1; xs += 20) {
              const w = band(8, 11, xs, xs + 40);
              worstWin = Math.min(worstWin, ratio(lum(w), lum(paper)), ratio(lum(w), lum(pageT)));
            }
            const r = (a: number[], b: number[]) => Math.round(ratio(lum(a), lum(b)) * 100) / 100;
            return {
              vsPaper: Math.min(r(edgeTop, paper), r(edgeBot, paperB)),
              vsPage: Math.min(r(edgeTop, pageT), r(edgeBot, pageB)),
              worstWindow: Math.round(worstWin * 100) / 100,
            };
          },
          { png, h: Math.round(box.h) },
        );
        console.log(
          `EDGE ${mode} ${palette} ink${ink}: vsPaper ${res.vsPaper} vsPage ${res.vsPage} worst40px ${res.worstWindow}`,
        );
      }
    }
    await ctx.close();
  }
});
