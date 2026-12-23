import { it, setDefaultTimeout } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import type { Page } from 'playwright-core';
import { settled, sharedChromium, visualScene } from '../support/browser/index.ts';
setDefaultTimeout(400_000);
const host = visualScene({ entry: new URL('./fixtures/zz-paint-scene.tsx', import.meta.url).pathname });
const OUT = '/home/kirin/runs/ppring';
const CASES: { page: string; path: string; ready: string; items: [string, string][] }[] = [
  {
    page: 'list',
    path: '/d/ws/ferrets',
    ready: '[data-sbar-session]',
    items: [
      ['chosen-row', '.fy-sbar__session[aria-current]'],
      ['needs-you-row', '.fy-sbar__session[data-sbar-needs-you]:not([aria-current])'],
      ['plain-row', '.fy-sbar__session:not([aria-current]):not([data-sbar-needs-you])'],
      ['seg-pressed', '.fy-sbar__seg[aria-pressed="true"]'],
      ['seg-other', '.fy-sbar__seg[aria-pressed="false"]'],
      ['new-ferret', '.kt-btn[data-variant="primary"]'],
    ],
  },
  {
    page: 'chat',
    path: '/d/ws/ferrets/mika/chat',
    ready: '[data-composer-send]',
    items: [
      ['send', '.fy-composer-send'],
      [
        'composer-field',
        '.fy-composer-row textarea, .fy-composer-row [contenteditable="true"], .fy-composer-row input',
      ],
    ],
  },
];
const flat = async (tab: Page, sel: string) => tab.locator(sel).first();
it('ring', async () => {
  await mkdir(OUT, { recursive: true });
  const browser = await sharedChromium();
  for (const mode of ['light', 'dark'] as const)
    for (const c of CASES) {
      const ctx = await browser.newContext({
        viewport: { width: 390, height: 844 },
        deviceScaleFactor: 2,
        colorScheme: mode,
      });
      const tab = await ctx.newPage();
      await tab.goto(`${host.origin()}${c.path}?style=paint&palette=watercolour&mode=${mode}`);
      await tab.waitForSelector(c.ready);
      await settled(tab, { within: 30_000 });
      await tab.waitForTimeout(800);
      for (const [name, sel] of c.items) {
        const el = await flat(tab, sel);
        if ((await el.count()) === 0) {
          console.log(`RING ${mode} ${c.page} ${name}: not found`);
          continue;
        }
        await el.scrollIntoViewIfNeeded();
        await tab.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
        await tab.waitForTimeout(120);
        const box = await el.boundingBox();
        if (!box) continue;
        const clip = {
          x: Math.max(0, box.x - 10),
          y: Math.max(0, box.y - 10),
          width: Math.min(390 - Math.max(0, box.x - 10), box.width + 20),
          height: box.height + 20,
        };
        const before = (await tab.screenshot({ clip, type: 'png' })).toString('base64');
        await tab.keyboard.press('Shift');
        await el.focus();
        await tab.waitForTimeout(150);
        const after = (await tab.screenshot({ clip, type: 'png' })).toString('base64');
        await tab.screenshot({ clip, path: `${OUT}/${c.page}-${name}-${mode}.png`, type: 'png' });
        const info = await tab.evaluate(
          async ({ a, b }) => {
            const load = async (s: string) => {
              const i = new Image();
              i.src = `data:image/png;base64,${s}`;
              await i.decode();
              const cv = document.createElement('canvas');
              cv.width = i.width;
              cv.height = i.height;
              const x = cv.getContext('2d')!;
              x.drawImage(i, 0, 0);
              return x.getImageData(0, 0, i.width, i.height).data;
            };
            const da = await load(a);
            const db = await load(b);
            let n = 0;
            for (let k = 0; k < da.length; k += 4)
              if (
                Math.abs((da[k] ?? 0) - (db[k] ?? 0)) +
                  Math.abs((da[k + 1] ?? 0) - (db[k + 1] ?? 0)) +
                  Math.abs((da[k + 2] ?? 0) - (db[k + 2] ?? 0)) >
                60
              )
                n += 1;
            const e = document.activeElement as HTMLElement;
            const s = getComputedStyle(e);
            return `diffpx=${n} of ${da.length / 4} outline=${s.outlineStyle}/${s.outlineWidth} shadow=${s.boxShadow.slice(0, 60)} fv=${e.matches(':focus-visible')}`;
          },
          { a: before, b: after },
        );
        console.log(`RING ${mode} ${c.page} ${name}: ${info}`);
      }
      await ctx.close();
    }
});
