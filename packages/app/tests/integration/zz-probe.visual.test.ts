import { it, setDefaultTimeout } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { sharedChromium } from '../support/browser/index.ts';
setDefaultTimeout(120_000);
const appDir = resolve(import.meta.dir, '../..');
const types: Record<string, string> = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.woff2': 'font/woff2', '.png': 'image/png' };
const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: request => {
  const path = new URL(request.url).pathname;
  if (path === '/' || path === '/index.html') return new Response(readFileSync(join(appDir, 'index.html'), 'utf8').replaceAll('%FY_RELEASE_VERSION%', '5.0').replaceAll('%FY_REPO_URL%', 'https://example.test/repo'), { headers: { 'content-type': 'text/html' } });
  const file = join(appDir, 'public', path);
  if (existsSync(file)) return new Response(Bun.file(file), { headers: { 'content-type': types[path.slice(path.lastIndexOf('.'))] ?? 'application/octet-stream' } });
  return new Response('no', { status: 404 });
} });
it('probe', async () => {
  const browser = await sharedChromium();
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, reducedMotion: 'reduce' });
  const page = await context.newPage();
  await page.goto(`${server.url.origin}/`);
  await page.waitForLoadState('load');
  await page.waitForTimeout(400);
  for (let i = 0; i < 3; i++) {
    await page.locator('#remote .names [role=tab]').nth(i).click();
    await page.evaluate(() => document.getElementById('remote')?.scrollIntoView());
    await page.waitForTimeout(300);
    const r = await page.evaluate(() => { const p = document.getElementById('remote') as HTMLElement; const cs = getComputedStyle(p); return { minH: cs.minHeight, h: p.getBoundingClientRect().height, inner: window.innerHeight, snap: getComputedStyle(document.documentElement).scrollSnapType, css: Array.from(document.styleSheets).map(s => s.href?.split('/').pop()).join(',') }; });
    process.stdout.write(`PROBE ${i} ${JSON.stringify(r)}\n`);
  }
  server.stop(true);
});
