import { it, setDefaultTimeout } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import type { Page } from 'playwright-core';
import { settled, sharedChromium, visualScene } from '../support/browser/index.ts';
setDefaultTimeout(400_000);
const host = visualScene({ entry: new URL('./fixtures/zz-paint-scene.tsx', import.meta.url).pathname });
const OUT = process.env.FY_COMPOSER_OUT ?? '/home/kirin/runs/ppcomposer';
const SEL = '.fy-composer-row';
const readBox = (tab: Page) =>
  tab.evaluate(sel => {
    const e = document.querySelector(sel) as HTMLElement;
    const s = getComputedStyle(e);
    const r = e.getBoundingClientRect();
    return `w=${Math.round(r.width)} h=${Math.round(r.height)} border=${s.borderTopWidth} ${s.borderTopColor} outline=${s.outlineStyle}/${s.outlineWidth}/${s.outlineColor}`;
  }, SEL);
it('composer rest and focus, colour and grey; plain look', async () => {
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
      await tab.goto(`${host.origin()}/d/ws/ferrets/mika/chat?style=paint&palette=watercolour&mode=${mode}`);
      await tab.waitForSelector(SEL);
      await settled(tab, { within: 30_000 });
      await tab.waitForTimeout(600);
      const cdp = await ctx.newCDPSession(tab);
      for (const vision of ['none', 'achromatopsia'] as const) {
        await cdp.send('Emulation.setEmulatedVisionDeficiency', { type: vision });
        const shots: string[] = [];
        for (const state of ['rest', 'focus'] as const) {
          await tab.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
          if (state === 'focus') {
            await tab
              .locator('.fy-composer-input-layer textarea, .fy-composer-input-layer [contenteditable]')
              .first()
              .focus({ timeout: 10_000 });
          }
          await tab.waitForTimeout(200);
          const box = (await tab.locator(SEL).first().boundingBox()) as {
            x: number;
            y: number;
            width: number;
            height: number;
          };
          const clip = {
            x: Math.max(0, box.x - 8),
            y: box.y - 8,
            width: Math.min(width - Math.max(0, box.x - 8), box.width + 16),
            height: box.height + 16,
          };
          shots.push((await tab.screenshot({ clip, type: 'png' })).toString('base64'));
          console.log(`COMPOSER ${mode} ${width} ${vision} ${state}: ${await readBox(tab)}`);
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
        await writeFile(
          `${OUT}/composer-${mode}-${width}-${vision === 'none' ? 'colour' : 'grey'}.webp`,
          Buffer.from(webp, 'base64'),
        );
      }
      await cdp.send('Emulation.setEmulatedVisionDeficiency', { type: 'none' });
      await ctx.close();
    }
  // the plain looks, measured: border width and focus colour with forced colours / more contrast
  for (const plain of [{ forcedColors: 'active' as const }, { contrast: 'more' as const }]) {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 844 }, colorScheme: 'light', ...plain });
    const tab = await ctx.newPage();
    await tab.goto(`${host.origin()}/d/ws/ferrets/mika/chat?style=paint&palette=watercolour&mode=light`);
    await tab.waitForSelector(SEL);
    await settled(tab, { within: 30_000 });
    await tab.waitForTimeout(400);
    console.log(`COMPOSER plain ${JSON.stringify(plain)} rest: ${await readBox(tab)}`);
    await tab
      .locator('.fy-composer-input-layer textarea, .fy-composer-input-layer [contenteditable]')
      .first()
      .focus({ timeout: 10_000 });
    await tab.waitForTimeout(200);
    console.log(`COMPOSER plain ${JSON.stringify(plain)} focus: ${await readBox(tab)}`);
    await tab.screenshot({
      path: `${OUT}/composer-plain-${Object.keys(plain)[0]}-focus.png`,
      clip: { x: 280, y: 700, width: 1000, height: 100 },
    });
    await ctx.close();
  }
});
