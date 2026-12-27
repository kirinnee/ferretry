import { beforeAll, describe, it, setDefaultTimeout } from 'bun:test';
import { mkdirSync } from 'node:fs';
import { settled, sharedChromium, visualScene } from '@ferretry/app/testing/browser';

setDefaultTimeout(120_000);
const scene = visualScene({ entry: 'fixtures/zz-onekey-scene.tsx', from: import.meta.dir });
const OUT = process.env.WALK_SHOTS ?? '/tmp/onekey';
let origin = '';
beforeAll(async () => {
  await sharedChromium();
  origin = scene.origin();
  mkdirSync(OUT, { recursive: true });
}, 200_000);

describe('one key field, dark', () => {
  for (const maker of ['minimax', 'deepseek', 'kimi', 'openrouter', 'zai-glm'])
    for (const width of [390, 1280])
      it(`${maker} at ${width}`, async () => {
        const browser = await sharedChromium();
        const phone = width < 700;
        const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 800 }, deviceScaleFactor: 1, hasTouch: phone, isMobile: phone, colorScheme: 'dark', locale: 'en-US' });
        const tab = await context.newPage();
        tab.on('pageerror', error => console.log(`ONEKEY|pageerror|${String(error.message).slice(0, 300)}`));
        await tab.goto(`${origin}/?theme=studio-dark`);
        await tab.waitForSelector(`[data-provider-tile="${maker}"]`, { timeout: 25_000 });
        await tab.click(`[data-provider-tile="${maker}"]`);
        await tab.waitForSelector('[data-quick-key-form], [data-add-login-form]', { timeout: 15_000 });
        await settled(tab, { within: 15_000 });
        await new Promise(done => setTimeout(done, 600));
        await tab.screenshot({ path: `${OUT}/${width}-dark-${maker}.jpg`, type: 'jpeg', quality: 72 });
        const fields = await tab.evaluate(() => document.querySelectorAll('input').length);
        console.log(`ONEKEY|${maker}|${width}|inputs=${fields}|${(await tab.evaluate(() => document.body.innerText)).replace(/\n+/g, ' / ').slice(0, 500)}`);
        await context.close();
      });
});
