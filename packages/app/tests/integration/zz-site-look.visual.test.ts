/** SCRATCH: the first screen at the three reference windows, light and dark, plus a full-height strip of the hero. */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { sharedChromium } from '@ferretry/app/testing/browser';
setDefaultTimeout(240_000);
const appDir = resolve(import.meta.dir, '..', '..');
const out = process.env.FY_SITE_SHOTS_DIR ?? '/tmp/site-shots';
mkdirSync(out, { recursive: true });
const types: Record<string, string> = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.woff2': 'font/woff2', '.png': 'image/png' };
const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: request => {
  const path = new URL(request.url).pathname;
  if (path === '/' || path === '/index.html') return new Response(readFileSync(join(appDir, 'index.html'), 'utf8').replaceAll('%FY_RELEASE_VERSION%', '5.0').replaceAll('%FY_REPO_URL%', 'https://example.test/repo'), { headers: { 'content-type': 'text/html' } });
  const file = join(appDir, 'public', path);
  if (existsSync(file) && file.startsWith(join(appDir, 'public'))) return new Response(Bun.file(file), { headers: { 'content-type': types[path.slice(path.lastIndexOf('.'))] ?? 'application/octet-stream' } });
  return new Response('no', { status: 404 });
} });
describe('hero', () => {
  for (const [w, h] of [[390, 660], [690, 640], [1280, 720], [320, 568]] as const)
    for (const scheme of ['light', 'dark'] as const)
      it(`${w}x${h} ${scheme}`, async () => {
        const browser = await sharedChromium();
        const ctx = await browser.newContext({ viewport: { width: w, height: h }, colorScheme: scheme, deviceScaleFactor: 1 });
        const page = await ctx.newPage();
        await page.goto(server.url.origin + '/');
        await page.waitForTimeout(6500);
        await Bun.write(join(out, `hero-${w}x${h}-${scheme}.jpg`), await page.screenshot({ type: 'jpeg', quality: 80 }));
        await page.evaluate(() => window.scrollTo(0, 0));
        const total = await page.evaluate(() => (document.querySelector('.hero') as HTMLElement).offsetHeight);
        await page.setViewportSize({ width: w, height: Math.min(total, 1600) });
        await page.waitForTimeout(300);
        await Bun.write(join(out, `hero-full-${w}-${scheme}.jpg`), await page.screenshot({ type: 'jpeg', quality: 80 }));
        await ctx.close();
        expect(total).toBeGreaterThan(300);
      });
});
