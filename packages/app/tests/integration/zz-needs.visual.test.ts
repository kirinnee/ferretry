import { it, setDefaultTimeout } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { settled, sharedChromium, visualScene } from '../support/browser/index.ts';
setDefaultTimeout(400_000);
const host = visualScene({ entry: new URL('./fixtures/zz-paint-scene.tsx', import.meta.url).pathname });
const OUT = process.env.FY_NEEDS_OUT ?? '/home/kirin/runs/ppneeds';
it('needs-you row, diamond and working dot', async () => {
  await mkdir(OUT, { recursive: true });
  const browser = await sharedChromium();
  for (const mode of ['light', 'dark'] as const)
    for (const width of [390, 1280]) {
      const ctx = await browser.newContext({
        viewport: { width, height: 844 },
        deviceScaleFactor: 2,
        colorScheme: mode,
      });
      const tab = await ctx.newPage();
      await tab.goto(`${host.origin()}/d/ws/ferrets?style=paint&palette=watercolour&mode=${mode}`);
      await tab.waitForSelector('[data-sbar-needs-you]');
      await settled(tab, { within: 30_000 });
      await tab.waitForTimeout(500);
      const shots: string[] = [];
      for (const variant of ['diamond', 'dot']) {
        if (variant === 'dot')
          await tab.evaluate(() => {
            const m = document.querySelector('[data-sbar-needs-you] [role="img"] > span') as HTMLElement;
            m.style.rotate = 'none';
            m.style.borderRadius = '50%';
            m.style.background = 'var(--warn)';
            m.style.borderColor = 'var(--warn-border)';
          });
        const box = await tab.evaluate(() => {
          const a = (document.querySelector('[data-sbar-needs-you-group]') ??
            document.querySelector('[data-sbar-needs-you]')) as HTMLElement;
          const c = document.querySelector('.fy-sbar__session[aria-current]') as HTMLElement | null;
          const r1 = a.getBoundingClientRect();
          const r2 = c?.getBoundingClientRect() ?? r1;
          return {
            x: Math.max(0, Math.min(r1.x, r2.x) - 6),
            y: Math.max(0, r1.y - 6),
            w: Math.max(r1.width, r2.width) + 12,
            h: Math.max(r2.bottom, r1.bottom) - r1.y + 12,
          };
        });
        shots.push(
          (
            await tab.screenshot({
              clip: { x: box.x, y: box.y, width: Math.min(box.w, width - box.x), height: box.h },
              type: 'png',
            })
          ).toString('base64'),
        );
      }
      const webp = await tab.evaluate(async (pair: string[]) => {
        const imgs = await Promise.all(
          pair.map(async s => {
            const i = new Image();
            i.src = `data:image/png;base64,${s}`;
            await i.decode();
            return i;
          }),
        );
        const cv = document.createElement('canvas');
        cv.width = Math.max(...imgs.map(i => i.width));
        cv.height = imgs.reduce((a, i) => a + i.height + 6, 0);
        const x = cv.getContext('2d') as CanvasRenderingContext2D;
        x.fillStyle = '#888';
        x.fillRect(0, 0, cv.width, cv.height);
        let y = 0;
        for (const i of imgs) {
          x.drawImage(i, 0, y);
          y += i.height + 6;
        }
        return cv.toDataURL('image/webp', 0.9).split(',')[1] as string;
      }, shots);
      await writeFile(`${OUT}/needs-${mode}-${width}.webp`, Buffer.from(webp, 'base64'));
      await ctx.close();
    }
});
