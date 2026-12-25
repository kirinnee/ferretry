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
const measure = async (page: import('playwright-core').Page, ms: number) =>
  page.evaluate(
    duration =>
      new Promise<{ frames: number; avg: number; p95: number; max: number; over33: number }>(done => {
        const stamps: number[] = [];
        const tick = (t: number) => {
          stamps.push(t);
          if (t - stamps[0]! < duration) requestAnimationFrame(tick);
          else {
            const d = stamps.slice(1).map((v, i) => v - stamps[i]!).sort((a, b) => a - b);
            done({ frames: stamps.length, avg: d.reduce((a, b) => a + b, 0) / d.length, p95: d[Math.floor(d.length * 0.95)]!, max: d[d.length - 1]!, over33: d.filter(v => v > 33.4).length });
          }
        };
        requestAnimationFrame(tick);
      }),
    ms,
  );

describe('motion cost', () => {
  for (const [label, throttle] of [['phone 4x slower CPU', 4], ['phone 6x slower CPU', 6]] as const)
    it(label, async () => {
      const browser = await sharedChromium();
      const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
      const page = await context.newPage();
      const cdp = await context.newCDPSession(page);
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: throttle });
      await page.goto(`${origin}/?stay`);
      await page.waitForTimeout(1500);
      const result: Record<string, unknown> = {};
      result.hero = await measure(page, 4000);
      await page.locator('.swarm .stage').scrollIntoViewIfNeeded();
      await page.waitForTimeout(500);
      result.swarm = await measure(page, 6000);
      await page.locator('.ans').first().scrollIntoViewIfNeeded();
      await page.waitForTimeout(500);
      result.devices = await measure(page, 4000);
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.waitForTimeout(400);
      // a storm of taps on the big ferret while measuring
      const run = measure(page, 3000);
      for (let i = 0; i < 12; i += 1) { await page.mouse.click(195, 300).catch(() => undefined); await page.waitForTimeout(200); }
      result.taps = await run;
      const animations = await page.evaluate(() => document.getAnimations().length);
      console.log('MOTION ' + label + ' ' + JSON.stringify(result) + ' liveAnimations=' + animations);
      await context.close();
      expect(true).toBe(true);
    });
});
