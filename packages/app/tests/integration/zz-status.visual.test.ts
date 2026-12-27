import { beforeAll, describe, it, setDefaultTimeout } from 'bun:test';
import { mkdirSync } from 'node:fs';
import { settled, sharedChromium, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(240_000);
const scene = new URL('./fixtures/mobile-scene.tsx', import.meta.url).pathname;
const sceneHost = visualScene({ entry: scene });
const OUT = process.env.WALK_SHOTS ?? '/tmp/status-built';
const NOW = new Date('2026-12-26T21:00:00Z');
let origin = '';
beforeAll(async () => {
  await sharedChromium();
  origin = sceneHost.origin();
  mkdirSync(OUT, { recursive: true });
}, 400_000);

describe('the built Status page, fixed clock', () => {
  for (const scheme of ['light'] as const)
    for (const width of [344, 1280]) {
      it(`status at ${width}, ${scheme}`, async () => {
        const browser = await sharedChromium();
        const phone = width < 700;
        const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 900 }, deviceScaleFactor: 1, hasTouch: phone, isMobile: phone, colorScheme: scheme, timezoneId: 'America/Los_Angeles', locale: 'en-US' });
        await context.clock.setFixedTime(NOW);
        const tab = await context.newPage();
        tab.setDefaultTimeout(30_000);
        tab.on('pageerror', error => console.log(`STATUSLOOK|pageerror|${String(error.message).slice(0, 300)}`));
        await tab.goto(`${origin}/d/ws/status?look=default`);
        await tab.waitForSelector('[data-status]', { timeout: 25_000 }).catch(async error => { console.log(`STATUSLOOK|nopage|${(await tab.evaluate(() => document.body.innerText)).replace(/\n+/g, ' / ').slice(0, 700)}`); throw error; });
        await settled(tab, { within: 30_000 });
        await new Promise(done => setTimeout(done, 1500));
        await tab.screenshot({ path: `${OUT}/${width}-${scheme}-status-top.jpg`, type: 'jpeg', quality: 70 });
        await tab.evaluate(() => { for (const el of Array.from(document.querySelectorAll('*'))) if (el.scrollHeight > el.clientHeight + 20) el.scrollTop = el.scrollHeight; window.scrollTo(0, document.body.scrollHeight); });
        await new Promise(done => setTimeout(done, 800));
        await tab.screenshot({ path: `${OUT}/${width}-${scheme}-status-end.jpg`, type: 'jpeg', quality: 70 });
        console.log(`STATUSLOOK|${width}|${scheme}|${(await tab.evaluate(() => document.body.innerText)).replace(/\n+/g, ' / ').slice(0, 900)}`);
        await context.close();
      });
    }
});
