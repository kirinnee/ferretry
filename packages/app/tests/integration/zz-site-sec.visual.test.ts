/** SCRATCH (never committed): the new sections as pictures, light and dark, 1280 and 390. */
import { describe, it, setDefaultTimeout } from 'bun:test';
import { mkdirSync, readFileSync, existsSync } from 'node:fs';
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
const cells = [1280, 390].flatMap(width => (['light', 'dark'] as const).map(scheme => ({ width, scheme })));
describe('sections', () => {
  for (const { width, scheme } of cells)
    it(`${width} ${scheme}`, async () => {
      const browser = await sharedChromium();
      const context = await browser.newContext({ viewport: { width, height: width < 800 ? 844 : 900 }, colorScheme: scheme, deviceScaleFactor: 1, hasTouch: width < 800 });
      const page = await context.newPage();
      await page.goto(`${server.url.origin}/?stay`);
      await page.addStyleTag({ content: '.skip, .skip-link, .persistent-start { display: none !important; }' });
      await page.waitForTimeout(800);
      const height = await page.evaluate(() => document.documentElement.scrollHeight);
      for (let y = 0; y < height; y += 400) { await page.evaluate(top => window.scrollTo(0, top), y); await page.waitForTimeout(60); }
      await page.evaluate(() => document.querySelectorAll('.sc, .u-flow, .u-pack').forEach(e => e.classList.add('run')));
      await page.waitForTimeout(2200);
      for (const [name, sel] of [['logos', '.logos'], ['seg1', '#agents'], ['seg2', '#pack'], ['seg3', '#remote'], ['seg4', '#safe'], ['seg5', '#observe'], ['seg6', '#change'], ['seg7', '#share'], ['seg8', '#long']] as const)
        await page.locator(sel).screenshot({ path: join(out, `sec-${name}-${width}-${scheme}.jpg`), type: 'jpeg', quality: 45, animations: 'disabled' });
      await context.close();
    });
});
