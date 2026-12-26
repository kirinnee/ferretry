/** SCRATCH (never committed): looks at the landing page and the get-started page in real Chrome, at four widths, light and dark. */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdirSync, readFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(240_000);
const appDir = resolve(import.meta.dir, '..', '..');
const out = process.env.FY_SITE_SHOTS_DIR ?? '/tmp/site-shots';
mkdirSync(out, { recursive: true });
const getStarted = resolve(appDir, '..', 'plugins', 'onboarding', 'app', 'get-started', 'index.html');

const types: Record<string, string> = {
  '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.webp': 'image/webp',
  '.woff2': 'font/woff2', '.png': 'image/png',
};
const server = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  fetch: request => {
    const path = new URL(request.url).pathname;
    const stamp = (text: string) => text.replaceAll('%FY_RELEASE_VERSION%', '5.0').replaceAll('%FY_REPO_URL%', 'https://example.test/repo');
    if (path === '/' || path === '/index.html')
      return new Response(stamp(readFileSync(join(appDir, 'index.html'), 'utf8')), { headers: { 'content-type': 'text/html' } });
    if (path === '/get-started/' || path === '/get-started')
      return new Response(stamp(readFileSync(getStarted, 'utf8')), { headers: { 'content-type': 'text/html' } });
    const file = join(appDir, 'public', path);
    if (existsSync(file) && file.startsWith(join(appDir, 'public')))
      return new Response(Bun.file(file), { headers: { 'content-type': types[path.slice(path.lastIndexOf('.'))] ?? 'application/octet-stream' } });
    return new Response('no', { status: 404 });
  },
});
const origin = server.url.origin;

const slowScroll = async (page: import('playwright-core').Page) => {
  const height = await page.evaluate(() => document.documentElement.scrollHeight);
  for (let y = 0; y < height; y += 400) {
    await page.evaluate(top => window.scrollTo(0, top), y);
    await page.waitForTimeout(70);
  }
  await page.evaluate(() => window.scrollTo(0, 0));
};
const cells = [1440, 1280, 768, 390].flatMap(width => (['light', 'dark'] as const).map(scheme => ({ width, scheme })));
describe('eight points look', () => {
  for (const { width, scheme } of cells)
    it(`/ ${width} ${scheme}`, async () => {
      const browser = await sharedChromium();
      const context = await browser.newContext({ viewport: { width, height: width < 800 ? 844 : 900 }, colorScheme: scheme, deviceScaleFactor: 1, hasTouch: width < 800, reducedMotion: 'reduce' });
      const page = await context.newPage();
      const errors: string[] = [];
      page.on('pageerror', e => errors.push(e.message));
      await page.goto(`${origin}/?stay`);
      await page.waitForTimeout(800);
      await slowScroll(page);
      await page.waitForTimeout(600);
      const total = await page.evaluate(() => document.documentElement.scrollHeight);
      const step = width >= 1280 ? 1300 : 1500;
      for (let y = 0, i = 1; y < total; y += step, i += 1)
        await page.screenshot({ path: join(out, `slice-${width}-${scheme}-${String(i).padStart(2, '0')}.jpg`), fullPage: true, clip: { x: 0, y, width, height: Math.min(step, total - y) }, type: 'jpeg', quality: 72 });
      expect(errors).toEqual([]);
      await context.close();
    });
  for (const width of [390, 1280])
    it(`fan ${width}`, async () => {
      const browser = await sharedChromium();
      const context = await browser.newContext({ viewport: { width, height: 900 }, deviceScaleFactor: 1 });
      const page = await context.newPage();
      await page.goto(`${origin}/?stay`);
      await page.waitForTimeout(800);
      await page.locator('.fan').scrollIntoViewIfNeeded();
      await page.evaluate(() => { const s = document.querySelector('.fan'); s?.classList.remove('run'); void (s as HTMLElement | null)?.offsetWidth; s?.classList.add('run'); });
      let t = 0;
      for (const [label, at] of [['a', 3000], ['b', 7800], ['c', 12000]] as const) {
        await page.waitForTimeout(at - t); t = at;
        await page.locator('.fan').screenshot({ path: join(out, `fan-${width}-${label}.jpg`), type: 'jpeg', quality: 72 });
      }
      await context.close();
    });
});
