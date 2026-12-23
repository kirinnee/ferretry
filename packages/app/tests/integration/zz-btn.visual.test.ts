import { it, setDefaultTimeout } from 'bun:test';
import { settled, sharedChromium, visualScene } from '../support/browser/index.ts';
setDefaultTimeout(240_000);
const host = visualScene({ entry: new URL('./fixtures/zz-paint-scene.tsx', import.meta.url).pathname });
it('btn', async () => {
  const browser = await sharedChromium();
  for (const mode of ['dark', 'light'] as const) {
    const ctx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 3,
      colorScheme: mode,
    });
    const tab = await ctx.newPage();
    await tab.goto(`${host.origin()}/d/ws/settings/device?style=paint&palette=watercolour&mode=${mode}&dialog=1`);
    await tab.waitForSelector('[role="dialog"]');
    await settled(tab, { within: 30_000 });
    await tab.waitForTimeout(600);
    const info = await tab.evaluate(() => {
      const b = document.querySelector<HTMLElement>('[role="dialog"] .kt-btn[data-variant="primary"]');
      if (!b) return 'none';
      const s = getComputedStyle(b);
      return `color=${s.color} bgcolor=${s.backgroundColor} shadow=${s.boxShadow} imgs=${s.backgroundImage.slice(0, 120)}`;
    });
    console.log(`BTN ${mode} ${info}`);
    const box = await tab.locator('[role="dialog"] .kt-btn[data-variant="primary"]').boundingBox();
    if (box)
      await tab.screenshot({
        path: `/home/kirin/runs/ppbtn-${mode}.jpg`,
        type: 'jpeg',
        quality: 90,
        clip: {
          x: Math.max(0, box.x - 20),
          y: Math.max(0, box.y - 12),
          width: Math.min(390, box.width + 40),
          height: box.height + 24,
        },
      });
    await ctx.close();
  }
});
