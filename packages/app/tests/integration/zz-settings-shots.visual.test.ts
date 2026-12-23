// PROBE (not for a PR): Paint pictures of Look and feel, This device and Projects, FY_FIRSTRUN_SHOTS=<dir>.
import { beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import type { Browser } from 'playwright-core';
import { settled, sharedChromium, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(200_000);
const dir = process.env.FY_FIRSTRUN_SHOTS ?? '';
const sceneHost = visualScene({ entry: new URL('./fixtures/mobile-scene.tsx', import.meta.url).pathname });
let browser: Browser;
let origin = '';
beforeAll(async () => {
  browser = await sharedChromium();
  origin = sceneHost.origin();
}, 400_000);

const PAGES = [
  { name: 'look-and-feel', path: '/d/ws/settings/appearance', ready: '[data-palette-chips]' },
  { name: 'this-device', path: '/d/ws/settings/device', ready: '[data-setting-row="Cached data"]' },
  { name: 'projects', path: '/d/ws/projects', ready: '.fy-main' },
] as const;

describe.skipIf(dir === '')('settings pictures', () => {
  for (const width of [390, 1280])
    for (const mode of ['light', 'dark'] as const)
      for (const page of PAGES)
        it.concurrent(`${page.name} ${width} ${mode}`, async () => {
          await mkdir(dir, { recursive: true });
          const context = await browser.newContext({
            viewport: { width, height: 844 },
            deviceScaleFactor: width < 600 ? 2 : 1,
            colorScheme: mode,
            hasTouch: width < 600,
          });
          const tab = await context.newPage();
          try {
            await tab.goto(`${origin}${page.path}?style=paint&palette=watercolour&mode=${mode}`);
            await tab.waitForSelector(page.ready, { timeout: 60_000 });
            await settled(tab, { within: 30_000 });
            await tab.waitForTimeout(600);
            const png = (await tab.screenshot({ type: 'png' })).toString('base64');
            const probe = await context.newPage();
            const webp = await probe.evaluate(async source => {
              const image = new Image();
              image.src = `data:image/png;base64,${source}`;
              await image.decode();
              const canvas = document.createElement('canvas');
              canvas.width = image.width;
              canvas.height = image.height;
              canvas.getContext('2d')?.drawImage(image, 0, 0);
              const blob: Blob = await new Promise(done => canvas.toBlob(b => done(b as Blob), 'image/webp', 0.82));
              const bytes = new Uint8Array(await blob.arrayBuffer());
              let text = '';
              for (const byte of bytes) text += String.fromCharCode(byte);
              return btoa(text);
            }, png);
            await writeFile(`${dir}/settings-${width}-${mode}-${page.name}.webp`, Buffer.from(webp, 'base64'));
            expect(webp.length).toBeGreaterThan(100);
          } finally {
            await context.close();
          }
        });
});
