import { beforeAll, describe, it, setDefaultTimeout } from 'bun:test';
import { mkdirSync } from 'node:fs';
import { settled, sharedChromium, visualScene } from '@ferretry/app/testing/browser';

setDefaultTimeout(120_000);
const scene = visualScene({ entry: 'fixtures/zz-badge-scene.tsx', from: import.meta.dir });
const OUT = process.env.WALK_SHOTS ?? '/tmp/badge';
let origin = '';
beforeAll(async () => {
  await sharedChromium();
  origin = scene.origin();
  mkdirSync(OUT, { recursive: true });
}, 200_000);

describe('the Test badge and the shared variable', () => {
  for (const spent of ['nothing', 'one-token'])
    for (const width of [390, 1280])
      it(`${spent} at ${width}`, async () => {
        const browser = await sharedChromium();
        const phone = width < 700;
        const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 800 }, deviceScaleFactor: 1, hasTouch: phone, isMobile: phone, colorScheme: 'dark', locale: 'en-US' });
        const tab = await context.newPage();
        tab.on('pageerror', error => console.log(`BADGE|pageerror|${String(error.message).slice(0, 300)}`));
        await tab.goto(`${origin}/?theme=studio-dark&spent=${spent}`);
        await tab.waitForSelector('[data-login-test-run]', { timeout: 25_000 });
        await tab.click('[data-login-test-run]');
        if (spent === 'one-token') await tab.click('[data-login-test-send]');
        await tab.waitForSelector('[data-login-test-result="ok"]', { timeout: 15_000 });
        await settled(tab, { within: 15_000 });
        await new Promise(done => setTimeout(done, 400));
        await tab.screenshot({ path: `${OUT}/${width}-${spent}.jpg`, type: 'jpeg', quality: 72 });
        const box = await tab.evaluate(() => {
          const result = document.querySelector('[data-login-test-result="ok"]') as HTMLElement;
          const badge = result.querySelector('.kt-badge__text') as HTMLElement;
          return { text: result.innerText.replace(/\n+/g, ' | '), badgeClipped: badge.scrollWidth > badge.clientWidth, rows: [...document.querySelectorAll('[data-login-variable]')].map(row => (row as HTMLElement).innerText.replace(/\n+/g, ' ')) };
        });
        console.log(`BADGE|${spent}|${width}|${JSON.stringify(box)}`);
        await context.close();
      });
});
