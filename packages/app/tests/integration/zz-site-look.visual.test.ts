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
  for (let y = 0; y < height; y += 350) {
    await page.evaluate(top => window.scrollTo(0, top), y);
    await page.waitForTimeout(90);
  }
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(500);
};

const cells = [1440, 1280, 768, 390].flatMap(width => (['light', 'dark'] as const).map(scheme => ({ width, scheme })));
describe('site look', () => {
  for (const { width, scheme } of cells)
    for (const route of ['/', '/get-started/'])
      it(`${route} ${width} ${scheme}`, async () => {
        const browser = await sharedChromium();
        const context = await browser.newContext({ viewport: { width, height: width < 800 ? 844 : 900 }, colorScheme: scheme, deviceScaleFactor: 1, hasTouch: width < 800 });
        const page = await context.newPage();
        const errors: string[] = [];
        page.on('pageerror', e => errors.push(e.message));
        page.on('console', m => m.type() === 'error' && errors.push(m.text()));
        await page.goto(`${origin}${route}?stay`);
        await page.waitForTimeout(1200);
        if (route === '/') {
          await slowScroll(page);
          await page.evaluate(() => document.querySelector('.swarm .stage')?.classList.remove('run')); await page.evaluate(() => document.querySelectorAll('.sc').forEach(e => e.classList.add('run'))); await page.waitForTimeout(5500);
        }
        const name = `${route === '/' ? 'home' : 'start'}-${width}-${scheme}`;
        if (route === '/' && (true)) {
          const total = await page.evaluate(() => document.documentElement.scrollHeight);
          const step = width >= 1280 ? 1400 : 1700;
          for (let y = 0, i = 1; y < total; y += step, i += 1)
            await page.screenshot({ path: join(out, `slice-${width}-${scheme}-${String(i).padStart(2, '0')}.jpg`), fullPage: true, clip: { x: 0, y, width, height: Math.min(step, total - y) }, type: 'jpeg', quality: 72 });
        }
        await page.evaluate(() => document.querySelectorAll('.rows section.pair').forEach((e, i) => e.setAttribute('data-sec', 'pair' + i)));
        await page.screenshot({ path: join(out, `${name}.jpg`), fullPage: true, type: 'jpeg', quality: 62 });
        if (route === '/') {
          // The swarm story at three moments.
          const stage = page.locator('.swarm .stage');
          await stage.scrollIntoViewIfNeeded();
          await page.waitForTimeout(400);
          for (const [label, ms] of [['a', 3200], ['b', 5500], ['c', 10200]] as const) {
            if (label === 'a') await page.evaluate(() => { const s = document.querySelector('.swarm .stage'); s?.classList.remove('run'); void (s as HTMLElement | null)?.offsetWidth; s?.classList.add('run'); });
            await page.waitForTimeout(label === 'a' ? ms : ms - (label === 'b' ? 3200 : 5500));
            await page.locator('.swarm').screenshot({ path: join(out, `swarm-${width}-${scheme}-${label}.jpg`), type: 'jpeg', quality: 70 });
          }
        }
        expect(errors.filter(e => !/net::ERR|Failed to load resource/.test(e))).toEqual([]);
        await context.close();
      });

  it('a click on the big ferret answers, by mouse and keyboard; reduced motion shows only the bubble', async () => {
    const browser = await sharedChromium();
    for (const reduced of [false, true]) {
      const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: reduced ? 'reduce' : 'no-preference' });
      const page = await context.newPage();
      await page.goto(`${origin}/?stay`);
      await page.waitForTimeout(2500);
      const big = page.locator('.pop[data-big]');
      await big.click({ position: { x: 150, y: 120 } });
      await page.waitForTimeout(250);
      await page.screenshot({ path: join(out, `click-${reduced ? 'reduced' : 'motion'}-mouse.jpg`), type: 'jpeg', quality: 70 });
      expect(await page.locator('.fy-say').count()).toBeGreaterThan(0);
      await big.focus();
      await page.keyboard.press('Enter');
      await page.waitForTimeout(150);
      expect(await page.locator('.fy-say').count()).toBeGreaterThan(1);
      // The buttons still work under a ferret.
      const links = await page.evaluate(() => [...document.querySelectorAll('.hero .cta a, header a')].map(a => { const r = a.getBoundingClientRect(); const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return a.contains(hit); }));
      expect(links.every(Boolean)).toBe(true);
      await context.close();
    }
  });
});
