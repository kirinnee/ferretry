import { it, setDefaultTimeout } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { runStyleBuild } from '../../../plugins/conversation/app/vite-durian.ts';
import { settled, sharedChromium, visualScene } from '../support/browser/index.ts';
const durianStyles = runStyleBuild(
  dirname(
    createRequire(new URL('../../../plugins/conversation/package.json', import.meta.url).pathname).resolve(
      'durian-hypermedia/package.json',
    ),
  ),
);
setDefaultTimeout(900_000);
const host = visualScene({ entry: new URL('./fixtures/zz-paint-scene.tsx', import.meta.url).pathname });
const OUT = process.env.FY_EDGE_OUT ?? '/home/kirin/runs/ppedge';
const PALETTES = (process.env.FY_EDGE_PALETTES ?? 'watercolour').split(',');
const SCREENS = [
  { name: 'chat', path: '/d/ws/ferrets/mika/chat', ready: '.code-block', target: '.code-block', extra: '' },
  { name: 'settings', path: '/d/ws/settings/device', ready: '.kt-groupcard', target: '.kt-groupcard', extra: '' },
  {
    name: 'dialog',
    path: '/d/ws/settings/device',
    ready: '[role="dialog"]',
    target: '.fy-dialog__panel',
    extra: '&dialog=1',
  },
];
it('edge boxes: every element rect, and a picture of the box', async () => {
  await mkdir(OUT, { recursive: true });
  const browser = await sharedChromium();
  const rects: Record<string, unknown> = {};
  for (const palette of PALETTES)
    for (const mode of ['light', 'dark'] as const)
      for (const width of [390, 1280])
        for (const s of SCREENS) {
          const ctx = await browser.newContext({
            viewport: { width, height: 844 },
            deviceScaleFactor: 2,
            colorScheme: mode,
          });
          const tab = await ctx.newPage();
          await tab.goto(`${host.origin()}${s.path}?style=paint&palette=${palette}&mode=${mode}${s.extra}`);
          await tab.addStyleTag({ content: durianStyles });
          await tab.waitForSelector(s.ready, { timeout: 60_000 });
          await settled(tab, { within: 30_000 });
          await tab.waitForTimeout(400);
          const m = await tab.evaluate((sel: string) => {
            const all = [...document.querySelectorAll('body *')].filter(
              e => !(e as HTMLElement).closest('svg') || e.tagName === 'svg',
            );
            const rows = all.slice(0, 4000).map(e => {
              const b = e.getBoundingClientRect();
              return `${e.tagName}.${(e.getAttribute('class') ?? '').split(' ')[0]}:${[b.x, b.y, b.width, b.height].map(v => Math.round(v * 100) / 100).join(',')}`;
            });
            const t = document.querySelector(sel) as HTMLElement;
            const b = t.getBoundingClientRect();
            return { n: all.length, rows, box: [b.x, b.y, b.width, b.height], bw: getComputedStyle(t).borderTopWidth };
          }, s.target);
          const key = `${palette}-${mode}-${width}-${s.name}`;
          rects[key] = { n: m.n, rows: m.rows, bw: m.bw };
          const b = m.box as number[];
          await tab.screenshot({
            path: `${OUT}/edge-${key}.png`,
            clip: {
              x: Math.max(0, b[0] - 8),
              y: Math.max(0, b[1] - 8),
              width: Math.min(b[2] + 16, width),
              height: Math.min(b[3] + 16, 844),
            },
          });
          await ctx.close();
        }
  await writeFile(`${OUT}/rects.json`, JSON.stringify(rects));
  console.log('RECTS_DONE', Object.keys(rects).length);
});
