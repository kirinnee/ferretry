import { it, setDefaultTimeout } from 'bun:test';
import { settled, sharedChromium, visualScene } from '../support/browser/index.ts';
setDefaultTimeout(600_000);
const host = visualScene({ entry: new URL('./fixtures/mobile-scene.tsx', import.meta.url).pathname });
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
const TOKENS = ['ok', 'warn', 'err', 'pend', 'accent'];
it('status marks against the Needs-you ground', async () => {
  const browser = await sharedChromium();
  for (const mode of ['dark', 'light'] as const)
    for (const width of [390, 1280]) {
      const ctx = await browser.newContext({
        viewport: { width, height: 844 },
        deviceScaleFactor: 1,
        colorScheme: mode,
      });
      const tab = await ctx.newPage();
      await tab.goto(`${host.origin()}/d/ws/ferrets?style=paint&palette=watercolour&mode=${mode}`);
      await tab.waitForSelector('[data-sbar-session]');
      await settled(tab, { within: 30_000 });
      await tab.addStyleTag({ content: '*{transition:none!important;animation:none!important}' });
      for (const palette of PALETTES) {
        await tab.evaluate(p => {
          document.documentElement.dataset.palette = p;
        }, palette);
        await tab.evaluate(() => new Promise<void>(d => requestAnimationFrame(() => requestAnimationFrame(() => d()))));
        const out: Record<string, number> = {};
        for (const kind of ['needs', 'ordinary']) {
          const sel =
            kind === 'needs'
              ? '.fy-sbar__session[data-sbar-needs-you]:not([aria-current])'
              : '.fy-sbar__session:not([data-sbar-needs-you]):not([aria-current])';
          const info = await tab.evaluate(s => {
            const row = document.querySelector(s) as HTMLElement | null;
            const mark = row?.querySelector('[role="img"]') as HTMLElement | null;
            if (!row || !mark) return null;
            row.scrollIntoView({ block: 'center' });
            mark.style.visibility = 'hidden';
            const r = mark.getBoundingClientRect();
            return { x: r.x, y: r.y, w: r.width, h: r.height };
          }, sel);
          if (!info) {
            out[kind] = Number.NaN;
            continue;
          }
          const png = (
            await tab.screenshot({
              clip: { x: Math.max(0, info.x), y: info.y, width: Math.max(2, info.w), height: Math.max(2, info.h) },
              type: 'png',
            })
          ).toString('base64');
          out[kind] = await tab.evaluate(
            async ({ png, tokens }) => {
              const i = new Image();
              i.src = `data:image/png;base64,${png}`;
              await i.decode();
              const cv = document.createElement('canvas');
              cv.width = i.width;
              cv.height = i.height;
              const x = cv.getContext('2d') as CanvasRenderingContext2D;
              x.drawImage(i, 0, 0);
              const d = x.getImageData(0, 0, i.width, i.height).data;
              let r = 0,
                g = 0,
                b = 0;
              const n = d.length / 4;
              for (let k = 0; k < d.length; k += 4) {
                r += d[k] ?? 0;
                g += d[k + 1] ?? 0;
                b += d[k + 2] ?? 0;
              }
              const ground = [r / n, g / n, b / n];
              const lum = (c: number[]) => {
                const f = (v: number) => {
                  const s = v / 255;
                  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
                };
                return 0.2126 * f(c[0] as number) + 0.7152 * f(c[1] as number) + 0.0722 * f(c[2] as number);
              };
              let worst = 99;
              for (const t of tokens) {
                const p = document.createElement('div');
                p.style.backgroundColor = `var(--${t})`;
                document.body.append(p);
                const m = /rgba?\(([^)]+)\)/u.exec(getComputedStyle(p).backgroundColor);
                p.remove();
                if (!m) continue;
                const c = (m[1] as string)
                  .split(/[ ,/]+/u)
                  .slice(0, 3)
                  .map(Number);
                const a = lum(c),
                  bb = lum(ground);
                const ratio = (Math.max(a, bb) + 0.05) / (Math.min(a, bb) + 0.05);
                if (ratio < worst) worst = ratio;
              }
              document.querySelectorAll<HTMLElement>('[role="img"]').forEach(e => {
                e.style.visibility = '';
              });
              return Math.round(worst * 100) / 100;
            },
            { png, tokens: TOKENS },
          );
        }
        console.log(
          `MARK ${mode} ${width} ${palette}: needs-you worst token ${out.needs} | ordinary row ${out.ordinary}`,
        );
      }
      await ctx.close();
    }
});
