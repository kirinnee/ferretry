// PROBE (not for a PR): webps of the static Get started page, FY_FIRSTRUN_SHOTS=<dir>.
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { sharedChromium } from '../support/browser/index.ts';

setDefaultTimeout(120_000);
const dir = process.env.FY_FIRSTRUN_SHOTS ?? '';
const file = new URL('../../../plugins/onboarding/app/get-started/index.html', import.meta.url).pathname;

describe.skipIf(dir === '')('get started page pictures', () => {
  it('takes 4 pictures', async () => {
    const html = (await readFile(file, 'utf8')).replaceAll('%FY_RELEASE_VERSION%', '0.0.0');
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: async request => {
        const path = new URL(request.url).pathname;
        if (path.startsWith('/landing/') || path.startsWith('/icons/')) {
          const file = Bun.file(new URL(`../../public${path}`, import.meta.url).pathname);
          return (await file.exists()) ? new Response(file) : new Response('', { status: 404 });
        }
        return new Response(html, { headers: { 'content-type': 'text/html' } });
      },
    });
    try {
      await mkdir(dir, { recursive: true });
      const browser = await sharedChromium();
      let n = 0;
      for (const [width, height, mode] of [
        [390, 844, 'light'],
        [1280, 800, 'light'],
        [390, 844, 'dark'],
        [1280, 800, 'dark'],
      ] as const) {
        const phone = width < 600;
        const context = await browser.newContext({
          viewport: { width, height },
          colorScheme: mode,
          deviceScaleFactor: phone ? 2 : 1,
          hasTouch: phone,
          isMobile: phone,
        });
        await context.route('**/*', async route =>
          new URL(route.request().url()).origin === server.url.origin ? await route.continue() : await route.abort(),
        );
        void 0;
        const tab = await context.newPage();
        await tab.goto(server.url.href);
        await tab.waitForTimeout(800);
        const broken = await tab.evaluate(() =>
          [...document.images].filter(i => !i.complete || i.naturalWidth === 0).map(i => i.src),
        );
        console.log(`BROKEN ${width} ${mode}: ${JSON.stringify(broken)}`);
        n += 1;
        const png = (await tab.screenshot({ type: 'png', fullPage: true })).toString('base64');
        const probe = await context.newPage();
        const webp = await probe.evaluate(async source => {
          const image = new Image();
          image.src = `data:image/png;base64,${source}`;
          await image.decode();
          const canvas = document.createElement('canvas');
          canvas.width = image.width;
          canvas.height = image.height;
          canvas.getContext('2d')?.drawImage(image, 0, 0);
          const blob: Blob = await new Promise(done => canvas.toBlob(b => done(b as Blob), 'image/webp', 0.8));
          const bytes = new Uint8Array(await blob.arrayBuffer());
          let text = '';
          for (const byte of bytes) text += String.fromCharCode(byte);
          return btoa(text);
        }, png);
        await writeFile(`${dir}/getstarted-${width}-${mode}-${n}.webp`, Buffer.from(webp, 'base64'));
        await context.close();
      }
      expect(n).toBe(4);
    } finally {
      server.stop(true);
    }
  });
});
