import { beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdirSync } from 'node:fs';
import { settled, sharedChromium, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(240_000);
const scene = new URL('./fixtures/mobile-scene.tsx', import.meta.url).pathname;
const sceneHost = visualScene({ entry: scene });
const OUT = process.env.WALK_SHOTS ?? '/tmp/status-built';
let origin = '';
beforeAll(async () => {
  await sharedChromium();
  origin = sceneHost.origin();
  mkdirSync(OUT, { recursive: true });
}, 400_000);

describe('the built Status page and the phone dock', () => {
  for (const width of [344, 1280]) {
    it(`status at ${width}, light, and the dock`, async () => {
      const browser = await sharedChromium();
      const phone = width < 700;
      const context = await browser.newContext({
        viewport: { width, height: phone ? 844 : 900 },
        deviceScaleFactor: 1,
        hasTouch: phone,
        isMobile: phone,
        colorScheme: 'light',
      });
      const tab = await context.newPage();
      tab.setDefaultTimeout(30_000);
      await tab.goto(`${origin}/d/ws/status?look=default`);
      await tab.waitForSelector('[data-status]', { timeout: 60_000 });
      await settled(tab, { within: 30_000 });
      await new Promise(done => setTimeout(done, 1500));
      console.log(`STATUSLOOK|${width}|${(await tab.evaluate(() => document.body.innerText)).replace(/\n+/g, ' / ').slice(0, 1400)}`);
      await tab.screenshot({ path: `${OUT}/${width}-status-light.jpg`, type: 'jpeg', quality: 60, fullPage: true });
      const sizes = await tab.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
      console.log(`LOOK|${width}|scroll ${sizes[0]} of ${sizes[1]}`);
      expect(sizes[0]).toBeLessThanOrEqual(sizes[1] ?? 0);
      await context.close();
    });
  }
});
